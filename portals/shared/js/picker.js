// Custom-ray picker (design-2 §7.4): pick two endpoints in the 3D view or type them, see the ray's geometry, submit it.
// The math functions are pure (node-testable); attachPicker builds the controls and, when a 3D viewer is given,
// the picking plane, the draggable handles and the preview ray. Positions are physical kpc relative to the galaxy
// centre, box axes (tngsight.geometry.make_endpoints conventions).
export const R_MAX = 395, L_MIN = 20, L_MAX = 800;

const isVec3 = p => p != null && typeof p.length === "number" && p.length >= 3
  && typeof p[0] === "number" && Number.isFinite(p[0])
  && typeof p[1] === "number" && Number.isFinite(p[1])
  && typeof p[2] === "number" && Number.isFinite(p[2]);
const isFiniteVec3 = p => Array.isArray(p) && p.length === 3 && isVec3(p);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const norm = a => Math.hypot(a[0], a[1], a[2]);

/* intersection of the ray origin + t*dir (t ≥ 0) with the plane dot(normal, x) = d; null if parallel or behind */
export function rayPlane(origin, dir, normal, d = 0) {
  if (!isVec3(origin) || !isVec3(dir) || !isVec3(normal) || !Number.isFinite(d)) return null;
  const den = dot(normal, dir); if (!Number.isFinite(den) || Math.abs(den) < 1e-12) return null;
  const t = (d - dot(normal, origin)) / den; if (!Number.isFinite(t) || !(t >= 0)) return null;
  const out = [origin[0] + t * dir[0], origin[1] + t * dir[1], origin[2] + t * dir[2]];
  return isVec3(out) ? out : null;
}
export function clampRadius(p, rmax = R_MAX) {
  if (!isVec3(p)) return [0, 0, 0];
  const rm = Number.isFinite(rmax) && rmax >= 0 ? rmax : R_MAX;
  if (rm === 0) return [0, 0, 0];
  const r = norm(p); if (!Number.isFinite(r) || !(r > rm)) return [p[0], p[1], p[2]];
  const s = rm / r; return [p[0] * s, p[1] * s, p[2] * s];
}
/* §4.1: length, closest-approach b of the infinite line, b of the segment, angle to the disk normal */
export function lineMetrics(p0, p1, Lhat = [0, 0, 1]) {
  if (!isVec3(p0) || !isVec3(p1)) {
    return {length: 0, b: 0, b_segment: 0, angle_deg: 0, closest: [0, 0, 0], n_los: [0, 0, 0], t_star: 0};
  }
  const d = sub(p1, p0), L = norm(d);
  if (!(L > 0) || !Number.isFinite(L)) {
    const r0 = norm(p0);
    return {length: 0, b: r0, b_segment: r0, angle_deg: 0, closest: [p0[0], p0[1], p0[2]], n_los: [0, 0, 0], t_star: 0};
  }
  const n = [d[0] / L, d[1] / L, d[2] / L], t = -dot(p0, n);
  const closest = [p0[0] + t * n[0], p0[1] + t * n[1], p0[2] + t * n[2]], b = norm(closest);
  const b_segment = t >= 0 && t <= L ? b : Math.min(norm(p0), norm(p1));
  let angle_deg = 0;
  if (isVec3(Lhat)) {
    const ln = norm(Lhat);
    if (ln > 0 && Number.isFinite(ln)) angle_deg = Math.acos(Math.min(1, Math.abs(dot(n, Lhat) / ln))) * 180 / Math.PI;
  }
  return {length: L, b, b_segment, angle_deg, closest, n_los: n, t_star: t};
}
/* Python round(): half-to-even on the binary value (x - floor(x) is exact for |x| < 2^52) */
export function roundHalfEven(x) {
  if (!Number.isFinite(x)) return 0;
  const f = Math.floor(x), r = x - f;
  return (r > 0.5 ? f + 1 : r < 0.5 ? f : (f % 2 === 0 ? f : f + 1)) + 0;
}
export const tenths = p => Array.isArray(p) ? p.map(x => {
  const s = 10 * x;
  return Number.isFinite(s) ? roundHalfEven(s) + 0 : s;
}) : [];
export function canonical(p) { return tenths(p).map(t => t / 10 + 0); }
async function sha1hex(s) {
  const c = globalThis.crypto?.subtle; if (!c) throw new Error("crypto.subtle unavailable");
  const h = new Uint8Array(await c.digest("SHA-1", new TextEncoder().encode(s)));
  return Array.from(h, b => b.toString(16).padStart(2, "0")).join("");
}
export const idString = (p0, p1) => `${tenths(p0).join(",")};${tenths(p1).join(",")}`;
export async function customId(p0, p1) { return "cust_" + (await sha1hex(idString(p0, p1))).slice(0, 10); }
/* same checks and messages as tngsight.geometry.canonicalize_endpoints, on the quantised values */
export function validate(p0, p1, Lhat = [0, 0, 1], opts = R_MAX, lmax = L_MAX) {
  let rMax = R_MAX, lMin = L_MIN, lMax = L_MAX;
  if (opts && typeof opts === "object") {
    if (Number.isFinite(opts.rMax) && opts.rMax >= 0) rMax = opts.rMax;
    if (Number.isFinite(opts.lMin) && opts.lMin >= 0) lMin = opts.lMin;
    if (Number.isFinite(opts.lMax) && opts.lMax >= 0) lMax = opts.lMax;
  } else {
    if (Number.isFinite(opts) && opts >= 0) rMax = opts;
    if (Number.isFinite(lmax) && lmax >= 0) lMax = lmax;
  }
  const errors = [];
  for (const [name, p] of [["p0_kpc", p0], ["p1_kpc", p1]])
    if (!isFiniteVec3(p)) errors.push(`${name} must be 3 finite numbers`);
  if (errors.length) return {ok: false, errors, metrics: null};
  const q0 = canonical(p0), q1 = canonical(p1);
  for (const [name, q] of [["p0_kpc", q0], ["p1_kpc", q1]]) { const r = Math.hypot(q[0], q[1], q[2]);
    if (r > rMax) errors.push(`${name}: |p| = ${r.toFixed(1)} kpc exceeds ${rMax} kpc`); }
  const L = Math.hypot(q1[0] - q0[0], q1[1] - q0[1], q1[2] - q0[2]);
  if (!(L >= lMin && L <= lMax)) errors.push(`length ${L.toFixed(1)} kpc outside [${lMin}, ${lMax}] kpc`);
  return {ok: !errors.length, errors, metrics: Number.isFinite(L) && L > 0 ? lineMetrics(q0, q1, Lhat) : null, p0: q0, p1: q1};
}

/* ---------------- UI ---------------- */
export function attachPicker(viewer, root, app) {
  const safeApp = app && typeof app === "object" ? app : {};
  const doc = (root && root.ownerDocument) || (typeof document !== "undefined" ? document : null);
  if (!root || !doc || typeof root.appendChild !== "function") {
    return {enter() {}, exit() {}, setEndpoints: async () => null, getEndpoints: () => ({p0: null, p1: null, id: null}), destroy() {}};
  }
  const cfg = safeApp.config || {}, frame = (viewer && viewer.frame) || cfg.frame || {};
  const Lhat = frame.Lhat || [0, 0, 1];
  const RM = Number.isFinite(cfg.custom?.r_max_kpc) && cfg.custom.r_max_kpc >= 0 ? cfg.custom.r_max_kpc : R_MAX;
  const LMIN = Number.isFinite(cfg.custom?.l_min_kpc) && cfg.custom.l_min_kpc >= 0 ? cfg.custom.l_min_kpc : L_MIN;
  const LMAX = Number.isFinite(cfg.custom?.l_max_kpc) && cfg.custom.l_max_kpc >= 0 ? cfg.custom.l_max_kpc : L_MAX;
  const h = (tag, attrs = {}, ...kids) => { const el = doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) if (k === "text") el.textContent = v; else el.setAttribute(k, v);
    for (const c of kids) el.appendChild(typeof c === "string" ? doc.createTextNode(c) : c); return el; };
  const inp = (id, lab) => h("label", {class: "pk-in"}, h("span", {text: lab}),
    h("input", {id, type: "number", step: "0.1", min: String(-RM), max: String(RM), inputmode: "decimal", "aria-label": id.replace("pk-", "").replace("-", " ") + " [kpc]",
      "data-tooltip": `${lab} of the ${id.includes("p0") ? "start" : "end"} point, kpc from the galaxy center`}));
  const bMode = h("button", {type: "button", class: "btn", id: "pk-mode", "aria-pressed": "false", text: "Pick ray", "data-tooltip": "Click two points in 3D to set a ray (Esc stops)"});
  const bUse = h("button", {type: "button", class: "btn", id: "pk-use", text: "Use selected sightline", "data-tooltip": "Copy the current sightline's endpoints into the form"});
  const bClear = h("button", {type: "button", class: "btn", id: "pk-clear", text: "Clear", "data-tooltip": "Clear both endpoints"});
  const SUB_TIP = "Cast this ray on the sightline server and compute its spectra";
  const SUB_LABEL = "Generate this ray";
  const bSub = h("button", {type: "submit", class: "btn primary", id: "pk-submit", text: SUB_LABEL, "data-tooltip": SUB_TIP});
  const read = h("div", {class: "readouts pk-read", id: "pk-read"});
  const live = h("p", {class: "msg", id: "pk-live", "aria-live": "polite"});
  const msg = h("p", {class: "msg", id: "pk-msg", "aria-live": "polite"});
  const form = h("form", {class: "pk", id: "pk-form", novalidate: ""},
    h("div", {class: "row"}, bMode, bUse, bClear),
    h("p", {class: "hint", id: "pk-hint", text: viewer ? "Click two points (Esc stops) or type endpoints in kpc." :
      "Type the ray's endpoints in kpc from the galaxy center (simulation box axes)."}),
    h("fieldset", {}, h("legend", {class: "label", text: "start p0 [kpc]"}), h("div", {class: "pk-xyz"}, inp("pk-p0-x", "x"), inp("pk-p0-y", "y"), inp("pk-p0-z", "z"))),
    h("fieldset", {}, h("legend", {class: "label", text: "end p1 [kpc]"}), h("div", {class: "pk-xyz"}, inp("pk-p1-x", "x"), inp("pk-p1-y", "y"), inp("pk-p1-z", "z"))),
    read, h("div", {class: "row"}, bSub), live, msg);
  root.appendChild(form);
  const fld = (w, a) => form.querySelector(`#pk-${w}-${a}`);
  let P = {p0: null, p1: null}, mode = false, plane = null, drag = null, lastId = null, myJob = null, destroyed = false;
  const f1 = x => (Number.isFinite(x) ? (Math.abs(x) < 0.05 ? 0 : x) : 0).toFixed(1);

  function stateOf() { try { return safeApp.getState?.() || {}; } catch { return {}; } }
  function api() { return stateOf().api; }
  function writeInputs() { for (const w of ["p0", "p1"]) ["x", "y", "z"].forEach((a, i) => { const el = fld(w, a); if (el) el.value = P[w] ? f1(P[w][i]) : ""; }); }
  function readInputs() { const g = w => { const v = ["x", "y", "z"].map(a => { const el = fld(w, a); return el ? el.value.trim() : ""; }); return v.some(s => s === "") ? null : v.map(Number); };
    P.p0 = g("p0"); P.p1 = g("p1"); }
  /* final: a sequence token, so a slower refresh (it awaits customId) that started for an older input state cannot finish
     after a newer one and overwrite its readout and message; the stale call still returns its own validation result */
  let refreshSeq = 0;
  async function refresh(announce) {
    if (destroyed) return null;
    const seq = ++refreshSeq;
    const v = P.p0 && P.p1 ? validate(P.p0, P.p1, Lhat, {rMax: RM, lMin: LMIN, lMax: LMAX}) : null, m = v && v.metrics, rows = [];
    if (m) { rows.push(["L", `${m.length.toFixed(1)} kpc`], ["b", `${m.b.toFixed(1)} kpc`]);
      if (Math.abs(m.b_segment - m.b) > 0.05) rows.push(["b (segment)", `${m.b_segment.toFixed(1)} kpc`]);
      rows.push(["θ to disk normal", `${m.angle_deg.toFixed(1)}°`]); }
    let id = null; if (v && v.ok) { try { id = await customId(v.p0, v.p1); } catch { id = null; } rows.push(["id", id || "—"]); }
    if (destroyed || seq !== refreshSeq) return v;
    read.textContent = ""; for (const [k, val] of rows) read.appendChild(h("div", {}, h("b", {text: k}), h("span", {class: "num", text: val})));
    const st = stateOf(), online = !!api() || !!safeApp.config?.viz;
    bSub.disabled = !(v && v.ok) || !online || !!st.job;
    bSub.dataset.tooltip = !online ? "Needs a sightline server; none is online" : v && !v.ok ? "Fix the endpoints first; the message below says why" : SUB_TIP;
    if (v && !v.ok) setMsg(v.errors.join("; "), "bad");
    else if (!online) setMsg("Generating needs a sightline server; none is online.", "");
    else if (msg.dataset.kind === "val" || msg.dataset.kind === "off" || msg.dataset.kind === "use") setMsg("", "");
    lastId = id;
    if (announce) live.textContent = m ? `Ray ${v.ok ? id : "(invalid)"}: length ${m.length.toFixed(1)} kpc, b ${m.b.toFixed(1)} kpc, ${m.angle_deg.toFixed(1)}° from the disk normal.` :
      P.p0 ? "Start point set; pick the end point." : "";
    draw(); return v;
  }
  function setMsg(t, cls, kind) { msg.textContent = t; msg.className = "msg " + (cls || ""); msg.dataset.kind = kind || (cls === "bad" ? "val" : t ? "off" : ""); }
  function setEndpoints(p0, p1, announce = true) {
    P.p0 = Array.isArray(p0) ? [...p0] : null; P.p1 = Array.isArray(p1) ? [...p1] : null;
    writeInputs(); return refresh(announce);
  }
  const snap = p => { let c = canonical(clampRadius(p, RM)); if (c.length === 3 && norm(c) > RM) c = canonical(clampRadius(p, Math.max(0, RM - 0.06))); return c; };

  /* ---- 3D: plane disc, handles, preview ---- */
  const T = viewer && viewer.THREE, G = {};
  if (T) {
    G.group = new T.Group(); G.group.renderOrder = 5; viewer.scene?.add(G.group);
    G.disc = new T.Mesh(new T.CircleGeometry(RM, 96), new T.MeshBasicMaterial({color: 0x6da7ec, transparent: true, opacity: 0.10, side: T.DoubleSide, depthWrite: false, depthTest: false}));
    G.ring = new T.LineLoop(new T.BufferGeometry().setFromPoints(Array.from({length: 128}, (_, i) => new T.Vector3(RM * Math.cos(i / 64 * Math.PI), RM * Math.sin(i / 64 * Math.PI), 0))),
      new T.LineBasicMaterial({color: 0x6da7ec, transparent: true, opacity: 0.6, depthTest: false}));
    G.disc.add(G.ring); G.disc.visible = false; G.group.add(G.disc);
    const hm = c => new T.Mesh(new T.SphereGeometry(10, 20, 14), new T.MeshBasicMaterial({color: c, depthTest: false, transparent: true, opacity: 0.95}));
    G.h0 = hm(0x2bb673); G.h1 = hm(0xf08f2a); G.h0.visible = G.h1.visible = false; G.group.add(G.h0, G.h1);
    G.line = new T.Line(new T.BufferGeometry().setFromPoints([new T.Vector3(), new T.Vector3()]), new T.LineDashedMaterial({color: 0xf08f2a, dashSize: 12, gapSize: 7, depthTest: false, transparent: true}));
    G.line.visible = false; G.group.add(G.line);
    G.cone = new T.Mesh(new T.ConeGeometry(6, 18, 16), new T.MeshBasicMaterial({color: 0xf08f2a, depthTest: false, transparent: true}));
    G.cone.visible = false; G.group.add(G.cone);
    for (const o of [G.disc, G.ring, G.h0, G.h1, G.line, G.cone]) o.renderOrder = 10;
    /* fix-ui FE-14: handles, cone and dashes keep a constant screen size (kpc per CSS px at each object's distance), so
       they do not fill the stage in the ±25 kpc close views */
    const kpcPerPx = (cam, p) => {
      if (!cam || !p) return 1;
      const h = Math.max(1, viewer.canvas?.clientHeight || 600);
      if (cam.isOrthographicCamera || !Number.isFinite(cam.fov)) {
        return Math.abs((cam.top ?? 1) - (cam.bottom ?? -1)) / (Math.max(1e-6, cam.zoom || 1) * h);
      }
      return 2 * cam.position.distanceTo(p) * Math.tan(cam.fov * Math.PI / 360) / h;
    };
    const fix = (o, px) => { o.onBeforeRender = (r, sc, cam) => { o.scale.setScalar(Math.max(1e-3, px * kpcPerPx(cam, o.position) / 10)); o.updateMatrixWorld(true); }; };
    fix(G.h0, 7); fix(G.h1, 7); for (const o of [G.h0, G.h1, G.cone, G.line]) o.frustumCulled = false;
    G.cone.onBeforeRender = (r, sc, cam) => { if (!P.p0 || !P.p1 || !isVec3(P.p0) || !isVec3(P.p1)) return;
      const delta = sub(P.p1, P.p0), dLen = norm(delta); if (!(dLen > 0) || !Number.isFinite(dLen)) return;
      const k = kpcPerPx(cam, new T.Vector3(...P.p1)), d = new T.Vector3(...delta).normalize();
      G.cone.scale.setScalar(Math.max(1e-3, 0.8 * k)); G.cone.position.set(...P.p1).addScaledVector(d, -9 * 0.8 * k); G.cone.updateMatrixWorld(true); };
    G.line.onBeforeRender = (r, sc, cam) => { if (!viewer.controls?.target) return; const k = Math.max(1e-4, kpcPerPx(cam, viewer.controls.target)); G.line.material.dashSize = 9 * k; G.line.material.gapSize = 6 * k; };
  }
  function draw() { if (!T || !G.h0 || !G.h1 || !G.line || !G.cone) return;
    const V = p => new T.Vector3(p[0], p[1], p[2]);
    const has0 = isVec3(P.p0), has1 = isVec3(P.p1);
    G.h0.visible = has0; if (has0) G.h0.position.copy(V(P.p0)); G.h1.visible = has1; if (has1) G.h1.position.copy(V(P.p1));
    const both = !!(has0 && has1 && norm(sub(P.p1, P.p0)) > 0); G.line.visible = G.cone.visible = both;
    if (both) { G.line.geometry.setFromPoints([V(P.p0), V(P.p1)]); G.line.computeLineDistances();
      const d = V(sub(P.p1, P.p0)).normalize(); G.cone.position.copy(V(P.p1)).addScaledVector(d, -9); G.cone.quaternion.setFromUnitVectors(new T.Vector3(0, 1, 0), d); }
    viewer.render?.(); }
  function px(ev) {
    const r = viewer?.canvas && typeof viewer.canvas.getBoundingClientRect === "function" ? viewer.canvas.getBoundingClientRect() : null;
    if (!ev || !r || !Number.isFinite(r.width) || !Number.isFinite(r.height)) return {x: 0, y: 0, w: 0, h: 0};
    return {x: ev.clientX - r.left, y: ev.clientY - r.top, w: r.width, h: r.height};
  }
  function worldRay(ev) {
    const p = px(ev); if (!(p.w > 0) || !(p.h > 0) || !viewer?.camera) return null;
    const rc = new T.Raycaster(); rc.setFromCamera(new T.Vector2(p.x / p.w * 2 - 1, -(p.y / p.h) * 2 + 1), viewer.camera);
    return [rc.ray.origin.toArray(), rc.ray.direction.toArray()];
  }
  function screenOf(p) {
    if (!isVec3(p) || !viewer?.canvas || !viewer?.camera || typeof viewer.canvas.getBoundingClientRect !== "function") return null;
    const r = viewer.canvas.getBoundingClientRect(); if (!(r.width > 0) || !(r.height > 0)) return null;
    const v = new T.Vector3(...p).project(viewer.camera);
    return v.z > 1 ? null : {x: (v.x + 1) / 2 * r.width, y: (1 - v.y) / 2 * r.height};
  }
  function hitHandle(ev) {
    if (!ev) return null;
    const p = px(ev), rad = ev.pointerType === "touch" ? 24 : 12; let best = null, bd = rad;
    for (const w of ["p0", "p1"]) { if (!P[w]) continue; const s = screenOf(P[w]); if (!s) continue; const d = Math.hypot(s.x - p.x, s.y - p.y); if (d <= bd) { bd = d; best = w; } }
    return best;
  }
  function ensurePickerCursorStyle() {
    if (typeof document === "undefined" || !document.head || document.getElementById("cgs-picker-cursor-styles")) return;
    const st = document.createElement("style");
    st.id = "cgs-picker-cursor-styles";
    st.textContent = '[data-cursor="crosshair"]{cursor:crosshair}';
    document.head.appendChild(st);
  }
  function enter() { if (!T || mode || destroyed || !viewer.camera) return; mode = true; viewer.picking = true;
    ensurePickerCursorStyle();
    const n = new T.Vector3(); viewer.camera.getWorldDirection(n); plane = n.toArray();
    if (G.disc) { G.disc.quaternion.setFromUnitVectors(new T.Vector3(0, 0, 1), n); G.disc.visible = true; }
    bMode.setAttribute("aria-pressed", "true"); bMode.textContent = "Picking… (Esc to stop)";
    if (viewer.canvas) { viewer.canvas.style.cursor = ""; if (viewer.canvas.dataset) viewer.canvas.dataset.cursor = "crosshair"; }
    viewer.hooks?.onCursorChange?.("crosshair");
    live.textContent = P.p0 && P.p1 ? "Pick mode: drag a handle to move an endpoint." : "Pick mode: click the start point."; draw(); }
  function exit() { if (!mode) return; mode = false; if (viewer) viewer.picking = false; drag = null; if (G.disc) G.disc.visible = false;
    if (viewer?.controls) viewer.controls.enabled = true;
    bMode.setAttribute("aria-pressed", "false"); bMode.textContent = "Pick ray";
    if (viewer?.canvas) { viewer.canvas.style.cursor = ""; if (viewer.canvas.dataset) delete viewer.canvas.dataset.cursor; }
    viewer?.hooks?.onCursorChange?.(null);
    live.textContent = "Pick mode off."; draw(); }
  let down = null;
  const onDown = ev => { if (!ev || !mode || ev.button > 0) return; const w = hitHandle(ev);
    if (w && P.p0 && P.p1) { drag = {w, id: ev.pointerId}; if (viewer.controls) viewer.controls.enabled = false; ev.stopPropagation?.(); ev.preventDefault?.();
      try { viewer.canvas?.setPointerCapture?.(ev.pointerId); } catch {} return; }
    if (Number.isFinite(ev.clientX) && Number.isFinite(ev.clientY)) down = {x: ev.clientX, y: ev.clientY, t: performance.now()}; };
  const onMove = ev => { if (!ev || !drag || ev.pointerId !== drag.id || !P[drag.w] || !plane) return; ev.preventDefault?.();
    const ray = worldRay(ev); if (!ray) return;
    const [o, d] = ray, q = rayPlane(o, d, plane, dot(plane, P[drag.w])); if (!q) return;
    P[drag.w] = snap(q); writeInputs(); refresh(false); };
  const onUp = ev => { if (!ev) return;
    if (drag && ev.pointerId === drag.id) { drag = null; if (viewer.controls) viewer.controls.enabled = true; refresh(true); ev.stopPropagation?.(); return; }
    if (!mode || !down) return;
    const moved = Number.isFinite(ev.clientX) && Number.isFinite(ev.clientY) ? Math.hypot(ev.clientX - down.x, ev.clientY - down.y) : Infinity;
    const dt = performance.now() - down.t; down = null;
    if (moved >= (ev.pointerType === "touch" ? 6 : 5) || dt > 600) return;
    const ray = worldRay(ev); if (!ray) return;
    const [o, d] = ray, q = rayPlane(o, d, plane, 0); if (!q) return;
    if (!P.p0 || (P.p0 && P.p1)) { if (P.p0 && P.p1) return; P.p0 = snap(q); } else P.p1 = snap(q);
    writeInputs(); refresh(true); if (P.p1) live.textContent += " Drag the handles to adjust, then Generate."; };
  const onGlobal = typeof addEventListener === "function" ? addEventListener : null;
  const offGlobal = typeof removeEventListener === "function" ? removeEventListener : null;
  if (T) {
    viewer.el?.addEventListener?.("pointerdown", onDown, true);
    onGlobal?.("pointermove", onMove, {passive: false});
    onGlobal?.("pointerup", onUp, true);
    if (viewer.hooks) { viewer.hooks.togglePick = () => (mode ? exit() : enter()); viewer.hooks.exitPick = exit; }
  } else { bMode.disabled = true; bMode.dataset.tooltip = "Needs the 3D view (WebGL2); type the endpoints instead"; }
  bMode.addEventListener("click", () => (mode ? exit() : enter()));
  const onKey = ev => { if (ev.key === "Escape" && mode) exit(); };
  onGlobal?.("keydown", onKey);
  bClear.addEventListener("click", () => { if (msg.dataset.kind !== "job") setMsg("", ""); setEndpoints(null, null); live.textContent = mode ? "Cleared; click the start point." : "Endpoints cleared."; });
  bUse.addEventListener("click", () => { const st = stateOf(), e = st.id && safeApp.entry?.(st.id);
    if (!e) { setMsg("Select a sightline first.", "bad", "use"); return; }
    if (!Array.isArray(e.p0) || !Array.isArray(e.p1)) { setMsg(`${e.id} has no stored endpoints, so it cannot be copied into the form.`, "bad", "use"); return; }
    if (msg.dataset.kind === "use") setMsg("", ""); setEndpoints(e.p0, e.p1); });
  for (const w of ["p0", "p1"]) for (const a of ["x", "y", "z"]) { const el = fld(w, a);
    if (!el) continue;
    el.addEventListener("input", () => { if (msg.dataset.kind === "use") setMsg("", ""); readInputs(); refresh(false); }); el.addEventListener("change", () => refresh(true)); }
  form.addEventListener("submit", async ev => { ev?.preventDefault?.(); readInputs(); const v = await refresh(false);
    if (destroyed || !v || !v.ok || bSub.disabled) return;
    bSub.disabled = true; bSub.textContent = SUB_LABEL; setMsg("Submitting…", "", "job");
    let r = null;
    try { r = await safeApp.submitCustom?.({p0_kpc: v.p0, p1_kpc: v.p1}); }
    catch (err) { r = {status: "error", message: String(err && err.message || err)}; }
    if (destroyed) return;
    if (r && r.status === "ready") setMsg(`Loaded ${r.id} (already computed); its spectra are in the Spectra tab.`, "good", "job");
    else if (r && r.status === "queued" && r.casting) { myJob = r.id; startCasting(r.id, r.hosted); }
    else if (r && r.status === "queued") { myJob = r.id; setMsg(`Queued ${r.id}${r.position ? " at position " + r.position : ""}; progress is shown under New sightline and the spectra open when ready.`, "", "job"); }
    else setMsg((r && r.message) || "submission failed", "bad", "job");
    refresh(false); });
  /* In-app cast: no job server, so show elapsed seconds (a cold hosted cast fetches the gas cells first) instead of a made-up percentage. */
  let tick = null;
  const stopCasting = () => { if (tick !== null) { clearInterval(tick); tick = null; } };
  function startCasting(id, hosted) { stopCasting(); const t0 = Date.now(), pre = hosted ? "Fetching gas cells and casting" : "Casting";
    const say = () => setMsg(`${pre} ${id}, ${Math.floor((Date.now() - t0) / 1000)} s`, "", "job"); say(); tick = setInterval(say, 1000); }
  const onDone = ev => { const d = ev?.detail || {}; if (!myJob || d.id !== myJob) { refresh(false); return; } myJob = null; stopCasting();
    setMsg(`Generated ${d.id}${d.message ? ", " + d.message : ""}.`, "good", "job"); safeApp.select?.(d.id, {source: "job"}); safeApp.showTab?.("spectra"); refresh(false); };
  const onErr = ev => { const d = ev?.detail || {}; if (myJob && d.id === myJob) { myJob = null; stopCasting();
    if (d.cells === "procedural") { setMsg(`${d.id}: ${d.message}`, "", "job"); if (d.retry) bSub.textContent = "Retry this ray"; } /* shown, but not simulation data: not a failure */
    else { setMsg("Generation failed: " + (d.message || "unknown error"), "bad", "job"); bSub.textContent = "Retry this ray"; } } refresh(false); };
  const onAny = () => refresh(false);
  onGlobal?.("tng:done", onDone); onGlobal?.("tng:error", onErr); onGlobal?.("tng:catalog", onAny); onGlobal?.("tng:backend", onAny);
  refresh(false);
  return {enter, exit, setEndpoints: (a, b) => setEndpoints(a, b), getEndpoints: () => ({p0: P.p0 && [...P.p0], p1: P.p1 && [...P.p1], id: lastId}),
    destroy() { if (destroyed) return; destroyed = true; exit(); stopCasting();
      if (typeof removeEventListener === "function") removeEventListener("keydown", onKey);
      offGlobal?.("tng:done", onDone); offGlobal?.("tng:error", onErr); offGlobal?.("tng:catalog", onAny);
      offGlobal?.("tng:backend", onAny); if (T) { viewer.el?.removeEventListener?.("pointerdown", onDown, true); offGlobal?.("pointermove", onMove);
        offGlobal?.("pointerup", onUp, true);
        if (viewer.hooks) { delete viewer.hooks.togglePick; delete viewer.hooks.exitPick; }
        for (const o of [G.disc, G.ring, G.h0, G.h1, G.line, G.cone]) {
          o?.geometry?.dispose?.();
          if (Array.isArray(o?.material)) o.material.forEach(m => m?.dispose?.());
          else o?.material?.dispose?.();
        }
        if (G.group) viewer.scene?.remove?.(G.group); } form.remove(); }};
}
