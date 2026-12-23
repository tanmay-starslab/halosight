// Galaxy / volume picker of the Multiphase ISM & Mixing Layer Explorer (galaxy-sample spec, web contract):
// the page's volume index (CFG.galaxies), the URL state g=<id>, where a volume's pack lives, and the glass popover
// #gxy-pop (search, sort by M*, SFR, M200c or id, filter by simulation suite, tips).

const esc = s => String(s).replace(/[&<>"']/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"}[c]));
const ID_OK = /^(?:\d{1,9}|[A-Za-z][A-Za-z0-9_]{1,63})$/;
export const normId = x => (/^\d{1,9}$/.test(String(x ?? "")) ? +x : String(x ?? ""));

/* Every volume is a real simulation output listed in data/galaxies.json: its entry carries sim, simKey, family, code,
   physics, time_label and paper. Nothing here guesses a simulation from an id. */
export const inferSim = e => (e && e.sim ? String(e.sim) : "");
export const inferSimKey = e => (e && e.simKey ? String(e.simKey) : "ism");

/* per-simulation picker text, filled from the index entries (registerSim), so a new family needs no code here */
const GENERIC_META = {label: "ISM simulation", shortLabel: "ISM simulation", title: "ISM simulations", groupTitle: "ISM simulations",
  msg: "Interstellar medium simulation volumes", tip: "Show this simulation", topTip: "Switch simulation", tag: "ISM", tagTip: "ISM simulation volume",
  sub: "Simulation volume", credit: "Simulation: see Data and methods"};
export const SIM_META = {ism: GENERIC_META};
/* a "LicenseRef-..." entry marks a publisher that states no licence: say so in words (terms are in the credits) */
export const licenceWord = e => (e && e.license ? (/^LicenseRef-/.test(e.license) ? "no licence stated upstream" : String(e.license)) : "");
export const SIM_ORDER = [];
function registerSim(e) {
  const sk = e.simKey; if (!sk || sk === "ism" || SIM_META[sk]) return;
  const fam = String(e.family || e.sim || sk), sub = [e.code, e.physics].filter(Boolean).join(", ");
  SIM_META[sk] = {label: fam, shortLabel: fam, title: "ISM simulations", groupTitle: sub ? `${fam} (${e.code || sub})` : fam, msg: sub ? `${fam}: ${sub}` : fam,
    tip: `Show only ${fam}`, topTip: `Switch to ${fam}`, tag: fam, tagTip: sub || fam, sub: sub || "Simulation volume",
    credit: `Simulation: ${e.paper || fam}${e.license ? ` (${licenceWord(e)})` : ""}`};
  SIM_ORDER.push(sk);
}
export const galNoun = () => "Volume";
export const galWord = (e, id) => `Volume ${id ?? e?.id ?? ""}`.trim();
export const galShortLabel = e => (e?.label ? String(e.label) : String(e?.id ?? e ?? ""));

/* ---------------- index ---------------- */
/* -> {default, base, vizBase, list, byId} or null when the config lists fewer than two usable galaxies */
export function galaxyIndex(cfg) {
  const G = cfg && cfg.galaxies;
  if (!G || !Array.isArray(G.list)) return null;
  const list = G.list.filter(e => e && ID_OK.test(String(e.id))).map(e => {
    const id = normId(e.id);
    const sim = inferSim({...e, id});
    const simKey = inferSimKey({...e, id, sim});
    return {...e, id, sim, simKey};
  });
  list.forEach(registerSim);
  const byId = new Map(list.map(e => [e.id, e]));
  const def = normId(G.default);
  if (byId.size < 2 || !byId.has(def)) return null;
  const base = typeof G.base === "string" && G.base ? G.base.replace(/\/?$/, "/") : "data/gal/";
  return {default: def, base, vizBase: typeof G.viz_base === "string" && G.viz_base.includes("{id}") ? G.viz_base : null, list, byId};
}

/* sim=<key> in a URL: a registered simulation key, else "" */
export const normSimKey = s => { const v = String(s || "").trim().toLowerCase(); return SIM_META[v] && v !== "ism" ? v : ""; };

/* g=<id> from the hash (wins) or the query; null when absent or malformed.
   When gix (index) is given as the 2nd or 3rd argument, also supports #sim=ism (picks first matching volume if g= is omitted). */
export function parseGalaxy(hash = "", search = "", gix = null) {
  let index = gix, srch = search;
  if (search && typeof search === "object" && Array.isArray(search.list)) { index = search; srch = ""; }
  for (const s of [String(hash).replace(/^#/, ""), String(srch).replace(/^\?/, "")]) {
    const p = new URLSearchParams(s), g = p.get("g"), sim = normSimKey(p.get("sim"));
    if (g != null && ID_OK.test(g.trim())) return normId(g.trim());
    if (sim && index && Array.isArray(index.list)) {
      const hit = index.list.find(e => e.simKey === sim);
      if (hit) return hit.id;
    }
  }
  return null;
}
/* the galaxy to show: the URL's when the index has it, else the default */
export function resolveGalaxy(index, hash, search) {
  if (!index) return null;
  const g = parseGalaxy(hash, search, index);
  return g != null && index.byId.has(g) ? g : index.default;
}
/* the g=<id> the URL asks for when the index does not list it (a typo, a galaxy outside the sample or not published
   yet), else null: the page then says it shows the default galaxy instead (review2_ux S2) */
export function unlistedGalaxy(index, hash, search) {
  if (!index) return null;
  const g = parseGalaxy(hash, search);
  return g != null && !index.byId.has(g) ? g : null;
}
/* the hash prefix for a galaxy: "" for the default (URLs of the default galaxy are unchanged), else "g=<id>&" (or "sim=<simKey>&g=<id>&" for non-default simulations) */
export const galaxyHashPart = (index, id) => {
  if (!index || id == null || id === index.default) return "";
  const e = index.byId && index.byId.get(normId(id));
  const sk = e && e.simKey;
  return sk && sk !== "ism" ? `sim=${sk}&g=${id}&` : `g=${id}&`;
};

/* where a galaxy's data lives. legacy = the page's own config for the default galaxy (catalog_url, bin_dir,
   components_url, viz). -> {id, legacy, catalog_url, bin_dir, components_url, galaxy_url, viz} */
/* entry.base: absolute https URL or relative path ending in "/" (no scheme other than https; no "..") */
export function packBase(e) {
  const v = e && typeof e.base === "string" ? e.base : "";
  if (!v || !v.endsWith("/") || v.includes("..")) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(v) && !/^https:\/\//i.test(v)) return null;
  return v;
}

export function packFor(index, id, legacy) {
  if (!index || id === index.default || !index.byId.has(id)) {
    return {id: index ? index.default : null, legacy: true, catalog_url: legacy.catalog_url, bin_dir: legacy.bin_dir,
      components_url: legacy.components_url, galaxy_url: null, viz: legacy.viz || null};
  }
  const e = index.byId.get(id), b = packBase(e) || index.base + id + "/";
  const viz = e.viz ? {manifest_url: b + "viz/manifest_v2.json", base: (e.viz_base || index.vizBase) ? (e.viz_base || index.vizBase).split("{id}").join(String(id)) : b + "viz/",
    fallback_base: null, dataset: null} : null;
  const lib = e.n > 0;   /* real cell bundles ship no precomputed sightline library: no catalogue, components or galaxy.json to fetch */
  return {id, legacy: false, catalog_url: lib ? b + "catalog.json" : null, bin_dir: b + "s/", components_url: lib ? b + "components.json" : null,
    galaxy_url: lib ? b + "galaxy.json" : null, viz};
}

/* ---------------- formatting ---------------- */
export const lg = x => (Number.isFinite(+x) && +x > 0 ? (Math.log10(+x)).toFixed(2) : "–");
export const fmtSfr = x => (!Number.isFinite(+x) || x === null ? "–" : +x >= 10 ? String(Math.round(+x)) : +x >= 0.1 ? (+x).toFixed(1) : +x > 0 ? (+x).toFixed(2) : "0");
export const kindWord = e => (e.central === true ? "central" : e.central === false ? "satellite" : "");
/* the spectra source of an index entry or a catalogue's spectra_source block: "sbi" | "trident" | "" (unknown) */
export const srcOf = x => { const v = String((x && (x.src ?? x.source)) || "").toLowerCase(); return v.startsWith("sbi") ? "sbi" : v === "trident" ? "trident" : ""; };
export const SRC_WORD = {sbi: "THOR spectra", trident: "Trident spectra"};
/* the compact properties of a galaxy (an index entry) for the chat's tools and page snapshot */
export function galaxySummary(e) {
  if (!e) return null;
  const L = x => (Number.isFinite(+x) && +x > 0 ? +Math.log10(+x).toFixed(2) : null), s = srcOf(e);
  return {id: normId(e.id), sim: inferSim(e), logMstar: L(e.Mstar), logM200c: L(e.M200c), R200c_kpc: Number.isFinite(+e.R200c) && +e.R200c > 0 ? +e.R200c : null,
    SFR: e.SFR == null || !Number.isFinite(+e.SFR) ? null : +(+e.SFR).toPrecision(3), central: typeof e.central === "boolean" ? e.central : null,
    gas_poor: !!e.gas_poor, spectra: s === "sbi" ? "THOR" : s === "trident" ? "Trident" : null, n_sightlines: Number.isFinite(+e.n) && e.n !== null ? +e.n : null,
    has_3d: !!e.viz};
}
const simBadgeName = e => {
  const sk = inferSimKey(e);
  return SIM_META[sk]?.tag || inferSim(e);
};
export const fmtBox = pc => { const v = +pc; return !Number.isFinite(v) || v <= 0 ? "–" : v >= 1000 ? `${+(v / 1000).toPrecision(3)} kpc` : `${+v.toPrecision(3)} pc`; };
export const fmtCells = n => (Number.isFinite(+n) && +n > 0 ? (+n).toLocaleString("en-US") : "–");
/* what the volume is, in the release's own terms: family, code, physics, time, box, cells, paper, licence */
export const galaxyFacts = e => [e.family, e.code, e.physics, e.time_label, e.box_size_pc ? `box ${fmtBox(e.box_size_pc)}` : "",
  e.num_cells ? `${fmtCells(e.num_cells)} cells` : "", e.paper, licenceWord(e)].filter(Boolean);
export function galaxyAria(e) {
  if (!e) return "";
  return [galWord(e), ...galaxyFacts(e), e.n ? `${e.n} sightlines` : "", e.viz ? "" : "no 3D data"].filter(Boolean).join(", ");
}
export function galaxyTip(e) {
  if (!e) return "Pick a simulation volume";
  return galaxyAria(e);
}

/* ---------------- sort and search ---------------- */
export const SORTS = {box_size_pc: "box size", num_cells: "cell count", time_myr: "simulation time", id: "volume id"};
/* stable sort; missing values last in either direction */
export function sortGalaxies(list, key = "box_size_pc", dir = 1) {
  const v = e => (key === "id" ? e.id : Number.isFinite(+e[key]) && e[key] !== null ? +e[key] : null);
  return list.map((e, i) => [e, i]).sort(([a, i], [b, j]) => {
    const x = v(a), y = v(b);
    if (x === null || y === null) return x === null && y === null ? i - j : x === null ? 1 : -1;
    if (key === "id") {
      const nx = typeof x === "number", ny = typeof y === "number";
      if (nx && ny) return (x - y) * dir || i - j;
      if (nx !== ny) return (nx ? -1 : 1) * dir;
      const cmp = String(x).localeCompare(String(y), undefined, {numeric: true});
      return cmp * dir || i - j;
    }
    return (x - y) * dir || i - j;
  }).map(([e]) => e);
}
const CMP = /^(m\*|mstar|ms|sfr|m200c?|mh)(<=|>=|<|>|=)(-?\d+(?:\.\d+)?)$/;
export function matchGalaxy(e, q) {
  const terms = String(q || "").toLowerCase().replace(/\s*(<=|>=|<|>|=)\s*/g, "$1").split(/\s+/).filter(Boolean);
  const sk = inferSimKey(e);
  return terms.every(t => {
    if (/^\d+$/.test(t)) return String(e.id).startsWith(t);
    const m = t.match(CMP);
    if (m) {
      const k = m[1].startsWith("sfr") ? "SFR" : m[1].startsWith("m2") || m[1] === "mh" ? "M200c" : "Mstar";
      const x = k === "SFR" ? (e.SFR == null ? NaN : +e.SFR) : +lg(e[k]), y = +m[3];
      if (!Number.isFinite(x)) return false;
      return {"<": x < y, ">": x > y, "<=": x <= y, ">=": x >= y, "=": Math.abs(x - y) < 0.005}[m[2]];
    }
    if (t === "sim:all") return true;
    if (t.startsWith("sim:")) {
      const want = normSimKey(t.slice(4));
      return want ? sk === want : false;
    }
    if (t === "central" || t === "cen" || t === "centrals") return e.central === true;
    if (t === "satellite" || t === "sat" || t === "satellites") return e.central === false;
    if (t === "mw") return e.mw === true;
    if (t === "m31") return e.m31 === true;
    if (t === "3d") return !!e.viz;
    if (t === "gas-poor" || t === "poor") return e.gas_poor === true;
    if (t === "sbi" || t === "trident") return srcOf(e) === t;
    const hay = `${e.id || ""} ${e.label || ""} ${e.sim || ""}`.toLowerCase();
    return hay.includes(t);
  });
}
export function filterGalaxies(list, q = "", filter = "all", sim = "all") {
  const sk = sim === "all" || !sim ? "all" : (normSimKey(sim) || sim);
  return (list || []).filter(e => {
    const esk = inferSimKey(e);
    if (sk !== "all" && esk !== sk) return false;
    if (filter === "central" && e.central !== true) return false;
    if (filter === "satellite" && e.central !== false) return false;
    return matchGalaxy(e, q);
  });
}

/* ---------------- popover ---------------- */
const MAX_ROWS = 400;
const COLS = [["id", "id", "Volume id; click to sort"], ["box_size_pc", "box", "Box size; click to sort, again to reverse"],
  ["num_cells", "cells", "Gas cells in the hosted bundle; click to sort, again to reverse"], ["time_myr", "time", "Simulation time, snapshot or redshift as released; click to sort by time in Myr, again to reverse"]];
function simTagHtml(e) {
  const sk = inferSimKey(e);
  const m = SIM_META[sk];
  const label = m ? m.tag : inferSim(e);
  const tip = m ? m.tagTip : "Hydrodynamic simulation volume";
  return `<span class="tag" data-tip="${esc(tip)}">${esc(label)}</span>`;
}
function tags(e) {
  const t = [];
  const st = simTagHtml(e);
  if (st) t.push(st);
  if (e.central === false) t.push('<span class="tag" data-tip="A satellite: not the central galaxy of its halo">sat</span>');
  if (e.m31 === true) t.push('<span class="tag" data-tip="M31-like in the sample definition">M31</span>');
  else if (e.mw === true) t.push('<span class="tag" data-tip="Milky Way-like stratified disk patch">MW</span>');
  if (e.gas_poor === true) t.push('<span class="tag" data-tip="Little cold gas: expect weak low-ion absorption">gas-poor</span>');
  if (!e.viz) t.push('<span class="tag dim" data-tip="No 3D data published for this volume yet">no 3D</span>');
  return t.join("");
}
/* the current volume's card: id, kind and its numbers (two spaces between fields in the text form, no dot separators) */
export function galaxyCard(e) {
  if (!e) return "";
  const kv = (k, v, tip) => `<span class="pv" data-tip="${esc(tip)}"><i>${k}</i>${esc(v)}</span>`;
  return `<span class="gxid">${esc(galWord(e))}</span>${simTagHtml(e)}` +
    kv("box", fmtBox(e.box_size_pc), "Box size") + kv("cells", fmtCells(e.num_cells), "Gas cells in the hosted bundle") +
    (e.time_label ? kv("time", e.time_label, "Simulation time or snapshot, as released") : "") +
    (e.code ? kv("code", e.code, [e.physics, e.paper, licenceWord(e)].filter(Boolean).join(", ")) : "");
}

/* ---------------- sightline matching across volumes (review2_ux S1) ---------------- */
const orientWord = e => (e && e.orientation) || "random";
export function nearestSightline(entries, cur, rhoCur, R200c) {
  const R = +R200c, lib = (entries || []).filter(e => e && e.orientation && e.orientation !== "custom" && e.source !== "generated" && Number.isFinite(+e.b_kpc));
  if (!lib.length || !cur || !(R > 0) || !Number.isFinite(+rhoCur)) return null;
  const az0 = +cur.azimuth_deg || 0, w0 = orientWord(cur);
  let best = null, bd = Infinity;
  for (const e of lib) {
    const daz = Math.abs(((+e.azimuth_deg || 0) - az0 + 540) % 360 - 180);
    const d = (orientWord(e) === w0 ? 0 : 100) + Math.abs(+e.b_kpc / R - rhoCur) / 0.05 + daz / 30;
    if (d < bd || (d === bd && String(e.id) < String(best.id))) { bd = d; best = e; }
  }
  return best;
}
export function defaultSightline(entries, R200c, rho = 0.25) {
  const R = +R200c, lib = (entries || []).filter(e => e && e.orientation && e.orientation !== "custom" && e.source !== "generated" && Number.isFinite(+e.b_kpc));
  if (!lib.length || !(R > 0)) return null;
  const pref = lib.filter(e => e.orientation === "random"), pool = pref.length ? pref : lib;
  const key = e => [Math.round(Math.abs(+e.b_kpc / R - rho) / 0.025), Number.isFinite(+e.rank) && e.rank !== null ? +e.rank : 1e9, String(e.id)];
  return pool.slice().sort((a, b) => { const x = key(a), y = key(b); return x[0] - y[0] || x[1] - y[1] || (x[2] < y[2] ? -1 : x[2] > y[2] ? 1 : 0); })[0];
}

/* els: {pop, cur, search, filter, head, list, count}; opts: {index, current() -> id, onPick(id)} */
export function createGalaxyPicker(els, opts) {
  let view = [], hl = -1, sort = {key: "box_size_pc", dir: 1}, simFilter = "all";
  const shown = () => view.slice(0, MAX_ROWS);
  const allList = opts.index.list || [];
  const counts = {};
  for (const sk of SIM_ORDER) counts[sk] = 0;
  for (const e of allList) {
    const sk = inferSimKey(e);
    counts[sk] = (counts[sk] || 0) + 1;
  }
  const activeSimKeys = SIM_ORDER.filter(sk => counts[sk] > 0);
  const sims = new Set(activeSimKeys);
  const multiSim = sims.size > 1;
  let simBar = els.pop ? els.pop.querySelector("#gxy-sim") : null;
  if (multiSim && els.pop && !simBar) {
    simBar = document.createElement("select");
    simBar.id = "gxy-sim";
    simBar.setAttribute("aria-label", "Simulation filter");
    simBar.dataset.tip = "Filter volumes by simulation regime";
    const items = [
      ["all", `all sims (${allList.length})`],
      ...activeSimKeys.map(sk => [sk, `${SIM_META[sk].label} (${counts[sk]})`])
    ];
    simBar.innerHTML = items.map(([v, lab]) => `<option value="${v}">${esc(lab)}</option>`).join("");
    const fl = els.pop.querySelector(".fl"), filt = els.pop.querySelector("#gxy-filter");
    if (fl && filt) fl.insertBefore(simBar, filt);
    else if (fl) fl.appendChild(simBar);
    else els.pop.prepend(simBar);
  }
  const msgEl = els.pop ? els.pop.querySelector(".galf .msg") : null;
  function updateMsg() {
    if (!msgEl) return;
    if (!multiSim) {
      const onlySk = activeSimKeys[0] || "ism";
      msgEl.textContent = SIM_META[onlySk]?.msg || SIM_META.ism.msg;
      return;
    }
    msgEl.textContent = simFilter !== "all" && SIM_META[simFilter]
      ? SIM_META[simFilter].msg
      : "Real ISM simulation volumes; see Data and methods for each paper and licence";
  }
  els.head.innerHTML = COLS.map(([k, lab, tip]) => `<button type="button" class="gxs" data-sort="${k}" data-tip="${esc(tip)}" aria-sort="none">${lab}<b aria-hidden="true"></b></button>`).join("") + "<span></span>";
  function row(e, i, cur) {
    const idHtml = multiSim ? `<i class="gxn">${esc(galNoun(e))} </i>${esc(e.id)}` : esc(e.id);
    return `<li role="option" id="gxy-opt-${i}" data-id="${esc(e.id)}" aria-selected="${e.id === cur}" aria-label="${esc(galaxyAria(e))}" data-tip="${esc(galaxyTip(e))}"${i === hl ? ' class="hl"' : ""}>` +
      `<span class="gxid">${idHtml}</span><span class="num">${fmtBox(e.box_size_pc)}</span><span class="num">${fmtCells(e.num_cells)}</span><span class="num">${esc(e.time_label || "–")}</span><span class="gxt">${tags(e)}</span></li>`;
  }
  function render() {
    const f = els.filter.value, all = opts.index.list, cur = opts.current();
    const filtered = filterGalaxies(all, els.search.value, f, simFilter);
    if (multiSim && simFilter === "all") {
      const curE = opts.index.byId.get(cur), curSk = curE ? inferSimKey(curE) : (activeSimKeys[0] || "ism");
      const order = [curSk, ...activeSimKeys.filter(sk => sk !== curSk)];
      const groups = order.map(sk => [
        SIM_META[sk]?.groupTitle || sk,
        sortGalaxies(filtered.filter(e => inferSimKey(e) === sk), sort.key, sort.dir)
      ]);
      view = groups.flatMap(([, g]) => g);
      if (hl >= shown().length) hl = shown().length - 1;
      let idx = 0;
      const htmlParts = [];
      for (const [title, g] of groups) {
        if (!g.length) continue;
        htmlParts.push(`<li class="gxy-sec" role="presentation"><span>${esc(title)}</span><b>${g.length}</b></li>`);
        for (const e of g) {
          if (idx >= MAX_ROWS) break;
          htmlParts.push(row(e, idx++, cur));
        }
      }
      els.list.innerHTML = htmlParts.length ? htmlParts.join("")
        : '<li class="empty" role="presentation">No match<button type="button" class="lk" data-act="clear" data-tip="Clear the search and the filter">clear</button></li>';
    } else {
      view = sortGalaxies(filtered, sort.key, sort.dir);
      if (hl >= shown().length) hl = shown().length - 1;
      els.list.innerHTML = view.length ? shown().map((e, i) => row(e, i, cur)).join("")
        : '<li class="empty" role="presentation">No match<button type="button" class="lk" data-act="clear" data-tip="Clear the search and the filter">clear</button></li>';
    }
    els.count.textContent = `${view.length} of ${all.length}`;
    updateMsg();
    for (const b of els.head.querySelectorAll("[data-sort]")) { const on = b.dataset.sort === sort.key;
      b.setAttribute("aria-sort", on ? (sort.dir > 0 ? "ascending" : "descending") : "none"); b.querySelector("b").textContent = on ? (sort.dir > 0 ? "↑" : "↓") : ""; }
    els.cur.innerHTML = galaxyCard(opts.index.byId.get(cur));
    if (hl >= 0) els.search.setAttribute("aria-activedescendant", `gxy-opt-${hl}`); else els.search.removeAttribute("aria-activedescendant");
  }
  function setSort(key) { sort = sort.key === key ? {key, dir: -sort.dir} : {key, dir: key === "id" ? 1 : -1}; hl = -1; render(); }
  function setSim(s) {
    const k = s === "all" ? "all" : (normSimKey(s) || s);
    simFilter = (k === "all" || SIM_ORDER.includes(k)) ? k : "all";
    if (simBar) simBar.value = simFilter;
    hl = -1; render();
  }
  function clear() { els.search.value = ""; els.filter.value = "all"; setSim("all"); els.search.focus(); }
  if (simBar) simBar.addEventListener("change", ev => { if (ev.target) setSim(ev.target.value); });
  els.head.addEventListener("click", ev => { const b = ev.target.closest("[data-sort]"); if (b) setSort(b.dataset.sort); });
  els.list.addEventListener("click", ev => { if (ev.target.closest('[data-act="clear"]')) { setTimeout(clear); return; }
    const li = ev.target.closest("li[data-id]"); if (li) opts.onPick(normId(li.dataset.id)); });
  els.search.addEventListener("input", () => { hl = -1; render(); });
  els.filter.addEventListener("change", () => { hl = -1; render(); });
  els.search.addEventListener("keydown", ev => {
    const n = shown().length;
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") { ev.preventDefault(); if (!n) return;
      const d = ev.key === "ArrowDown" ? 1 : -1, cur = shown().findIndex(e => e.id === opts.current());
      hl = hl >= 0 ? (hl + d + n) % n : cur >= 0 ? (cur + d + n) % n : d > 0 ? 0 : n - 1; render();
      els.list.querySelector("li.hl")?.scrollIntoView({block: "nearest"}); }
    else if (ev.key === "Enter") { ev.preventDefault(); const e = shown()[hl >= 0 ? hl : 0]; if (e) opts.onPick(e.id); } });
  return {render, clear, setSort, setSim, get sim() { return simFilter; }, get sort() { return {...sort}; }, get visible() { return view; },
    onOpen() { hl = -1; render(); const sel = els.list.querySelector('li[aria-selected="true"]');
      if (sel) els.list.scrollTop = Math.max(0, sel.offsetTop - (els.list.clientHeight - sel.offsetHeight) / 2); }};
}
export const mountGalaxyPicker = createGalaxyPicker;
