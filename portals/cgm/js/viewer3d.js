// 3D viewer v3 for the TNG50 page (Phase-2b design §5, Phase-3 design §6.2 C13): deposited gas cubes (L0 ±400, L1 ±100,
// L2 ±25 kpc) and true-colour stellar cubes (S0-S2) ray-marched in one pass (raymarch.js). Default render = integral (a
// column map from any angle); volume mode = emission/absorption. Nested LOD with fade-in, GPU budget + LRU, on-demand
// rendering, every catalogued sightline as a line, click-to-select, presets, optional guides, HTML scale bar, fullscreen.
// three.js is imported lazily through the page's importmap, so the pure exports also run in node.
// Scene units: physical kpc, origin = galaxy centre, box axes; the cube mesh carries the disk-frame rotation.
//
// ---- Page API (Phase 3) ------------------------------------------------------------------------------------------------
// One engine per page (one WebGL context, one set of GPU cubes). It is shown either on the full square stage of the 3D tab
// or in a small square thumbnail on the Spectra tab; the same canvas moves between the two hosts, so the cubes loaded for
// one are never fetched or uploaded again for the other.
//
//   mount(root, app, opts) -> Promise<viewer>        the full stage (resolves once the first field is shown)
//       root: #v3d-root. If it sits inside the page's square #v3d-stage, the canvas fills it; otherwise the viewer builds
//             its own layout inside root (a square .v3d-sq stage beside a 300 px control column, below it under 1024 px).
//       opts.controls: element for the grouped control column (default #v3d-controls, else the built layout's column).
//             The viewer puts its cards there first (#v3-ctl: Field, View, Layers, Mode, Pick ray); a #picker-root found in
//             the column or the page moves into the Pick ray card (else one is created there) for picker.attachPicker.
//       opts.viz (default app.config.viz), opts.species (first field), opts.manifest / opts.webgl2 (tests).
//   mountThumb(host, app, opts) -> Promise<thumb>    the Spectra-tab thumbnail
//       host: a positioned, square element (e.g. button#v3d-mini, aspect-ratio 1/1). The canvas fills it. Low cost: thumb
//             frames use THUMB.spv steps per voxel, no stars or fine levels unless already resident, no refine passes; a
//             slow turn about the disk normal (opts.spin, default true; off with prefers-reduced-motion) runs at THUMB.fps
//             only while the host is on screen and the page is visible. No orbit, keys or picking in the thumbnail.
//       opts.onOpen(): called on a click of the host (e.g. () => app.showTab("3d")); omit it to handle the click yourself.
//       opts.tags (default true): the field tag and the "3D" tag at the bottom of the thumbnail; false if the page draws its own.
//       thumb = {viewer, host, get active(), setSpin(bool), dispose()}  (dispose detaches the thumbnail only)
//   Docking is automatic: the canvas goes to the full stage whenever that is on screen, else to the thumbnail when that is
//   on screen (IntersectionObserver). viewer.dock("full" | "thumb" | "auto") overrides it; viewer.docked reads it.
//   current() -> the engine promise or null. speciesList (vizdata.js) is the pure species-menu model.
//   viewer keeps the v2 surface: setSpecies(k) -> Promise<bool> (false, no exception, for a species whose cubes are not
//   built: viewer.loadError = {key, message}), setPreset, setMode, setStars, setGuides, setTransfer, setLines, select,
//   toggleFullscreen, levels, gpuBytes, bench, render, resize, dispose, hooks, stats, species, wanted, mode, message.
//   vel3d: setSpecies also takes the velocity views vlos, vr, vphi, vmag, sigmalos (vizdata VEL_VIEWS; false with a manifest
//   that has no gas.vectors). setWeight(k) picks their weight (nH or an ion with cubes; viewer.weight reads it),
//   setTransfer({W, opacity, cmap}) their window (±W km/s, 0..W for vmag and sigmalos); viewer.velocity = {V, units, frame} or null.
// ------------------------------------------------------------------------------------------------------------------------
import {initLiquidSeg} from "./liquidtabs.js";   /* CSS-only liquid drop behind the Field and Render mode rows */
import {lut, cssGradient, NAMES as CMAPS, VEL_NAMES} from "./colormaps.js";
import {VOL_KEYS, ION_KEYS, decodeU8, gunzipIfNeeded, loadManifestV2, viewPlan, speciesList, multiMessengerList, ismFieldList, MU_ZERO,
  VEL_KEYS, VEL_COMP_KEYS, velocityInfo, velocityList, packVelocity,
  initFastVizWasm, wasm_cast_cube_ray, wasm_synthesize_voigt_12ions, wasm_decode_lut_volume} from "./vizdata.js";
import {TEMET_KEYS, isTemetKey, temetList, temetFieldMeta, computeTemetCube} from "./temet.js";
import {CLOUDY_LINES, CLOUDY_DEFAULT_LINE, CLOUDY_EPS_MIN, CLOUDY_EPS_MAX, CLOUDY_EPS_REF,
  isCloudyLine, cloudyLineMeta, cloudySbOffset, loadCloudyLut, computeCloudyEmissivityCube} from "./cloudy_emissivity.js";
import {makeMaterial, applyEmissionMode, macroMax, packMacro, lodWindow, strictPatch} from "./raymarch.js";
import {planDetail, bricksFromMeta, makeLru, needsRebuild} from "./hybrid_zoom.js";
import {makeLoader, HostError, fetchText, imageData} from "./vizload.js";
import {LOD_STAGE_INSTANT_PRIOR, generateInstantHaloPrior, formatLodStatusDescriptor, lodProgressState,
  createLodQueue} from "../../shared/js/progressive_lod.js";
import {MOVING_LADDER, pickMovingRung, createMovingGovernor,
  createAdaptiveQualityController} from "../../shared/js/adaptiveQuality.js";
import {renderQualityMode} from "../../shared/js/renderQuality.js";
import {probeRenderEnv} from "../../shared/js/renderInfo.js";
import {preset as tfPreset, encodeTF, decodeTF, sanitizeTF, buildTF, tfUniforms, defaultWRef, histogram2D, GMAX_DEFAULT, THOR, NELSON16, TF_W, TF_H} from "./tf.js";
import {createTfEditor, histCodes, histWindow} from "./tfeditor.js";
import {installUnifiedTooltip} from "./unifiedTooltip.js";
import {sfx} from "./uisound.js";
import {buildExportCube} from "./renderStudioCompat.js";

export {VOL_KEYS, decodeU8, gunzipIfNeeded, speciesList, velocityList, TEMET_KEYS, temetList, computeTemetCube,
  CLOUDY_LINES, cloudyLineMeta, cloudySbOffset, computeCloudyEmissivityCube,
  initFastVizWasm, wasm_cast_cube_ray, wasm_synthesize_voigt_12ions, wasm_decode_lut_volume,
  MOVING_LADDER, pickMovingRung, createMovingGovernor};

/* ---- ux4 pivot: the orbit centre (OrbitControls target), scene kpc. Default the galaxy centre; the user moves it by
   double-clicking the stage (densest sample of the current field along the ray), to the selected sightline (closest
   approach to the galaxy) or to typed kpc; the stage chip / key C brings it back. Kept in the URL as ?pv=x,y,z (the
   page's hash writes keep the search part). Pure helpers below run in node (tests/js/pivot_unit.mjs). ---- */
export const PIVOT = {eps: 0.5, max: 400};               // off-centre beyond eps kpc; typed / URL values clamped to ±max
const r1 = x => { const v = Math.round(x * 10) / 10; return Object.is(v, -0) ? 0 : v; };
export const offCentre = p => !!p && Math.hypot(p[0], p[1], p[2]) > PIVOT.eps;
/* "x,y,z" (kpc) -> [x, y, z] clamped to ±PIVOT.max, or null (absent, malformed, or at the centre) */
export function parsePivot(s, maxPivot = PIVOT.max) {
  const lim = Number.isFinite(maxPivot) && maxPivot > 0 ? maxPivot : PIVOT.max;
  const t = String(s ?? "").split(",").map(x => x.trim());
  if (t.length !== 3 || t.some(x => x === "")) return null;
  const p = t.map(Number); if (!p.every(Number.isFinite)) return null;
  const q = p.map(x => r1(Math.max(-lim, Math.min(lim, x)))); return offCentre(q) ? q : null;
}
/* [x, y, z] -> "x,y,z" to 0.1 kpc; "" at the centre */
export const formatPivot = p => (offCentre(p) ? p.map(r1).join(",") : "");
const r2 = x => { const v = Math.round(x * 100) / 100; return Object.is(v, -0) ? 0 : v; };
/* "px,py,pz,ux,uy,uz" -> {p: [px, py, pz], u: [ux, uy, uz]} or null */
export function parseCam(s, maxCoord = 5600) {
  const lim = Number.isFinite(maxCoord) && maxCoord > 0 ? maxCoord : 5600;
  const t = String(s ?? "").split(",").map(x => x.trim());
  if (t.length !== 6 || t.some(x => x === "")) return null;
  const v = t.map(Number); if (!v.every(Number.isFinite)) return null;
  const p = v.slice(0, 3).map(x => Math.max(-lim, Math.min(lim, x))), u = v.slice(3, 6);
  const uLen = Math.hypot(u[0], u[1], u[2]); if (uLen < 1e-6) return null;
  return {p: p.map(r2), u: u.map(x => r2(x / uLen))};
}
export const formatCam = (p, u) => (p && u ? [...p.slice(0, 3), ...u.slice(0, 3)].map(r2).join(",") : "");
/* a sightline's pivot: its closest approach to the galaxy centre, clamped to the segment p0-p1 (the midpoint if it is
   degenerate) */
export function rayPivot(p0, p1) {
  const d = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]], L2 = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
  const s = L2 > 1e-12 ? Math.max(0, Math.min(1, -(p0[0] * d[0] + p0[1] * d[1] + p0[2] * d[2]) / L2)) : 0.5;
  return [p0[0] + s * d[0], p0[1] + s * d[1], p0[2] + s * d[2]];
}
/* point where the ray o + s d (s > 0) meets the plane through t with normal n; null when parallel or behind */
export function planePoint(o, d, t, n) {
  const dn = d[0] * n[0] + d[1] * n[1] + d[2] * n[2]; if (Math.abs(dn) < 1e-9) return null;
  const s = ((t[0] - o[0]) * n[0] + (t[1] - o[1]) * n[1] + (t[2] - o[2]) * n[2]) / dn;
  return s > 0 ? [o[0] + s * d[0], o[1] + s * d[1], o[2] + s * d[2]] : null;
}
/* densest sample along the ray o + s d (s >= 0, disk-frame kpc, d unit) through nested byte cubes
   cubes: [{data: Uint8Array m³ (x fastest), m, half}] finest first (each sample reads the finest cube containing it,
   nearest voxel, steps of half a voxel of that cube). Codes are monotonic in the field's log value, 0 = no gas.
   -> {p: [x, y, z], q} at the first maximum (nearest the camera), or null when no code reaches qmin */
export function pickAlongRay(o, d, cubes, qmin = 1) {
  const cs = (cubes || []).filter(c => c && c.data && c.m > 0 && c.half > 0); if (!cs.length) return null;
  const H = Math.max(...cs.map(c => c.half));
  let t0 = 0, t1 = Infinity;
  for (let a = 0; a < 3; a++) {
    if (Math.abs(d[a]) < 1e-12) { if (Math.abs(o[a]) > H) return null; continue; }
    let u = (-H - o[a]) / d[a], v = (H - o[a]) / d[a]; if (u > v) [u, v] = [v, u];
    t0 = Math.max(t0, u); t1 = Math.min(t1, v); }
  if (!(t1 > t0)) return null;
  let best = null, bq = qmin - 1;
  for (let t = t0, guard = 0; t <= t1 && guard < 20000; guard++) {
    const x = o[0] + t * d[0], y = o[1] + t * d[1], z = o[2] + t * d[2];
    const c = cs.find(k => Math.abs(x) <= k.half && Math.abs(y) <= k.half && Math.abs(z) <= k.half) || cs[cs.length - 1];
    const f = c.m / (2 * c.half), ix = v => Math.max(0, Math.min(c.m - 1, Math.floor((v + c.half) * f)));
    const q = c.data[ix(x) + c.m * (ix(y) + c.m * ix(z))];
    if (q > bq) { bq = q; best = {p: [x, y, z], q}; }
    t += 0.5 / f; }
  return best;
}

/* ---- moving-frame FPS & quality governor (shared in portals/shared/js/adaptiveQuality.js) ---- */
/* fix-ui V8: no literal underscores; COL_HTML is the colour-bar title with real subscripts (plain text elsewhere) */
const COL_HTML = {nH: "N<sub>H</sub>", T: "⟨T⟩ (n<sub>H</sub>-weighted)", Z: "⟨Z⟩ (n<sub>H</sub>-weighted)",
  Pth: "⟨P<sub>th</sub> / k<sub>B</sub>⟩ (n<sub>H</sub>-weighted)", K: "⟨K⟩ (n<sub>H</sub>-weighted)",
  EM: "∫ n<sub>H</sub>² T<sup>1/2</sup> dl", tcool: "⟨t<sub>cool</sub>⟩ (n<sub>H</sub>-weighted)", Mach: "⟨Mach⟩ (n<sub>H</sub>-weighted)",
  Bmag: "⟨|B|⟩ (n<sub>H</sub>-weighted)", PlasmaBeta: "⟨β = P<sub>th</sub>/P<sub>B</sub>⟩",
  ComptonY: "⟨dy/dl⟩ (tSZ)", Ksz: "⟨n<sub>e</sub> v<sub>los</sub>⟩ (kSZ)",
  H2: "N<sub>H2</sub> (BR06)", SFR: "⟨SFR/V⟩ (n<sub>H</sub>-weighted)"};
const COL_TXT = {nH: "NH", T: "⟨T⟩ (nH-weighted)", Z: "⟨Z⟩ (nH-weighted)",
  Pth: "⟨Pth/kB⟩ (nH-weighted)", K: "⟨K⟩ (nH-weighted)", EM: "EM", tcool: "⟨tcool⟩ (nH-weighted)", Mach: "⟨Mach⟩ (nH-weighted)",
  Bmag: "⟨|B|⟩ (nH-weighted)", PlasmaBeta: "⟨Plasma β⟩", ComptonY: "⟨Compton-y⟩", Ksz: "⟨kSZ⟩",
  H2: "NH2", SFR: "⟨SFR/V⟩"};
const VOL_HTML = {nH: "n<sub>H</sub>", Pth: "P<sub>th</sub> / k<sub>B</sub>", K: "K", EM: "n<sub>H</sub>² T<sup>1/2</sup>", tcool: "t<sub>cool</sub>", Mach: "Mach",
  Bmag: "|B|", PlasmaBeta: "Plasma β", ComptonY: "dy/dl (tSZ)", Ksz: "n<sub>e</sub> v<sub>los</sub> (kSZ)",
  H2: "n<sub>H2</sub>", SFR: "SFR / V"};
const isIon = k => ION_KEYS.includes(k);
/* vel3d: the five velocity views (vizdata VEL_VIEWS). Default window ±VEL_W km/s (0..VEL_W for |v| and σ_los), the
   slider from VEL_WMIN to the encoding's V; the weight is n_H unless the Weight control names an ion */
const isVel = k => VEL_KEYS.includes(k);
const VEL_W = 200, VEL_WMIN = 10;
/* Phase 3 thumbnail: steps per voxel, frame rate of the slow turn, its speed, refine frames when still */
const THUMB = {spv: 0.6, fps: 12, degPerSec: 5, acc: 2};
const GAS_L_DEF = ["L0", "L1", "L2"], STAR_L_DEF = ["S0", "S1", "S2"];
const BYTES = {gas: 256 ** 3, stars: 4 * 256 ** 3, vel: 4 * 256 ** 3};
const BG = "#05070b";
/* tune1 display defaults (integral mode), applied over the manifest's proj windows: a lower n_H floor keeps the outer
   CGM visible in wide views, and a Z floor of −2 keeps the low-metallicity inflow out of the clip (tune1.md) */
/* tune2: H I lo 16.5 (was 13.5) and O VI lo 14.0 (was 13.8), so isolated single-cell discs of the outer CGM fall into the
   soft floor instead of dominating the ion maps */
/* tune3: Z [−1.1, 0.25] (the 2–98 % range of the projected n_H-weighted mean at L0/L1; was [−2.0, 0.5]); O VI lo 13.6
   (was 14.0) so the diffuse halo is not cut into islands */
/* tune4: the ion windows follow the populated range of the projected columns (2–99.9 % at L0/L1, colpct.py): C III
   [14.0, 17.5] (was the manifest's [11.3, 18.6], 7 dex: almost uniform teal), H I [17.3, 21.5] (the disk at ≥ 20.5 now
   reaches the top of the LUT and the 17–18 halo sits low), O VI hi 15.2 (was 15.6; p99.9 of the columns is 15.2–15.3) */
const WIN_DEFAULT = {nH: {lo: 18.4}, Z: {lo: -1.1, hi: 0.25}, HI: {lo: 17.3, hi: 21.5}, OVI: {lo: 13.6, hi: 15.2}, CIII: {lo: 14.0, hi: 17.5}};
/* tune3: per-field soft floor width (dex below the window low; raymarch uFadeDex, default 1) — the ions fade out over
   more dex, so cloud edges are soft instead of a hard rim at the window low */
const FADE_DEX = {HI: 2.0, OVI: 1.5, CIII: 1.5};
const fadeDex = k => FADE_DEX[k] ?? (isIon(k) ? 1.5 : 1.0);   // Phase 3: the new ions fade like O VI / C III
/* tune3: default colour maps over the manifest's (Z: cividis was a low-contrast grey-olive on the dark stage) */
const CMAP_DEFAULT = {Z: "viridis"};
/* tune3 volume mode: kappa = VOL.k * opacity² per kpc, emitted colour × VOL.gain, default opacity VOL.opacity */
const VOL = {k: 1.6, gain: 1.8, opacity: 0.6};
/* tune3 composite (raymarch uCompMode 1): bright starlight (max channel 0.4 → 0.9) attenuates the gas layer, then the stars
   screen over it; the tune1 hue-replacement (mode 0, 0.04 → 0.45) tinted the faint envelope olive over the gas */
const STAR_COMP = {mode: 1, occ: [0.4, 0.9], floor: 0.035, core: 0.92, halo: 0.12};   // floor: the stellar envelope fades out below it (raymarch uStarFloor)
/* tune3: thinner (was 2.5 px), and dimmed where it passes over the galaxy (see selMat) */
/* tune4: thinner and fainter again (1.25 px, α 0.6), and the fade over the galaxy is stronger and wider (to 0.15 / 0.06
   within 25 → 90 kpc of the centre), so it never outshines the disk in the default view or the presets */
const SEL_PX = 1.25, SEL_ALPHA = 0.6, SEL_GAL = {r0: 25, r1: 90, front: 0.15, back: 0.06};
/* tune2 footprint LOD (raymarch.js lodLevel): a gas level is used while its voxel spans ≥ LOD_C.gas drawing-buffer pixels,
   a star level while it spans ≥ LOD_C.stars (the star kernel floor is 1 voxel, the gas floor 2) */
/* tune3: the ions use L2 only from 4 px per voxel (was 1.5): their L1 cubes are smoothed more strongly than L2, and at
   intermediate zoom the ±25 kpc box otherwise shows as a square of finer, speckled texture inside the smoother L1 field */
/* tune4: with the lighter ion prefilter the levels carry the same texture, so the ions go back to L2 from 2 px per voxel */
/* tf3d: no gas field is prefiltered any more (SMOOTH), so the ions switch levels at the same footprint as n_H; at 2 px
   per voxel H I was drawn from the next coarser level than n_H at the same zoom, which made it look blobbier */
const LOD_C = {gas: 1.0, stars: 0.75, field: {}};
const lodField = k => (k && LOD_C.field[k]) || LOD_C.gas;
/* tune2 near fade (raymarch.js uNear), as fractions of the camera–target distance */
const NEAR = [0.35, 0.6];
/* tune2: a narrower field of view (was 40°) puts the default camera outside the r = 400 kpc data sphere at the same
   framing, so the projection is close to the orthographic column map and near cells are not magnified */
const FOV = 22;
/* tune2 star display defaults over the manifest's (Q 8, μ0 21.5): μ0 22.3 maps a 0.8 mag fainter surface brightness to
   full scale (a brighter disk), and a saturation boost of 1.3 about the channel mean */
const STAR_DEFAULT = {mu0: 22.3, sat: 1.3};
/* tune4 zoom-dependent star brightness: the effective μ0 is μ0 + dmag[0] at hVis ≤ h[0] rising to μ0 + dmag[1] at hVis ≥ h[1]
   (smoothstep), so the stellar disk reads over the bright gas core in the default ±100 kpc view and the faint thick-disk
   envelope does not swell the disk in close views; the occlusion range of the composite follows (occ → occWide) */
const STAR_ZOOM = {h: [12, 90], dmag: [-0.5, 1.5], occWide: [0.08, 0.25]};
/* fix-ui V1: in close views (hVis ≤ STAR_ZOOM.h[0]) the composite dims the gas under the stars much more (occ from a lower
   starlight level, STAR_CLOSE.occ, and the whole gas layer × STAR_CLOSE.gasW); both relax to the tune4 values in wide views */
const STAR_CLOSE = {occ: [0.06, 0.4], gasW: 0.55};
/* tune2 display prefilter of the ion cubes: [1,2,1]/4 passes per axis (σ = sqrt(passes/2) voxels), run in a worker after
   the sha256 check, so single cells with a high ion fraction read as gas rather than as separate kernel discs, and
   single star particles (young blue specks, old-star Poisson grain) as a smooth surface brightness */
/* tune3: stronger ion passes (σ ≈ 1–2.2 voxels at L1) so H I / O VI read as continuous gas rather than kernel discs, and
   one pass on the L2 n_H / T / Z cubes, which removes the trilinear creases (stair-steps) of the 0.2 kpc grid at deep zoom */
/* tune4: much lighter (the tune3 passes blurred the ion maps to 1–2 kpc mush, and the stars and the L2 gas out of focus):
   ions 1 pass per level (O VI 2/4/2: its cell-to-cell ion-fraction scatter reads as pebbles otherwise), no pass on n_H / T / Z (the half-voxel steps and the 8-frame accumulation already
   remove the L2 creases), stars 2/2/1 (S2: σ 0.7 voxel removes the single-particle grain and keeps the thin disk; S0/S1 carry only the diffuse
   envelope and halo along the line of sight, where 2 passes remove the blocky mottling of their 0.8–3 kpc voxels) */
/* tf (H I check): every gas field is drawn raw, at the deposited resolution, like n_H. The ion passes widened each sub-voxel
   cloud from the 2 Δ deposit kernel (σ 0.55 voxel) to σ 0.89 voxel, merged the H I islands of the L0 face-on map from 143
   to 81 and moved the columns by a median 0.16 dex; the 2 Δ deposit floor already keeps the footprints round, so raw shows
   no tiles. Star cubes also use 0 passes so S0..S4 stay crisp and unblurred. */
const SMOOTH = {stars: [0, 0, 0, 0, 0]};   // passes per level 0..4 (stars: S0-S4, raw unblurred); gas fields: none
const smoothPasses = k => SMOOTH[k] || null;
let smoothW = null, smoothN = 0; const smoothP = new Map();
function smoothAsync(q, n, vmin, vmax, passes, ch = 1) {
  try { if (!smoothW) { smoothW = new Worker(new URL("./smooth_worker.js", import.meta.url), {type: "module"});
      smoothW.onmessage = ev => { const p = smoothP.get(ev.data.id); smoothP.delete(ev.data.id); if (p) ev.data.error ? p[1](Object.assign(new Error(ev.data.error), {q: ev.data.q})) : p[0](ev.data.q); };
      smoothW.onerror = () => { for (const [, p] of smoothP) p[1](new Error("smoothing worker failed")); smoothP.clear(); smoothW = null; }; }
    const id = ++smoothN; return new Promise((res, rej) => { smoothP.set(id, [res, rej]); smoothW.postMessage({id, q, n, vmin, vmax, passes, ch}, [q.buffer]); });
  } catch { return Promise.resolve(q); } }   // fix-ui FE-10: no worker -> show the cube unsmoothed rather than block the main thread for seconds

export function webgl2Available() {
  try { const c = document.createElement("canvas"); return !!(globalThis.WebGL2RenderingContext && c.getContext("webgl2")); } catch { return false; }
}

const CSS = `.v3d{position:relative;width:100%;height:100%;min-width:0;
  --s-panel:#0c1016;--s-ink:#e9eef4;--s-ink2:#b3bdc9;--s-rule:#2f3844;--s-accent:#7db2f0;--s-fit:#f39a5c;--s-bad:#ff8a8a;--lib-line:#8d97a6;
  --s-mat:color-mix(in srgb,#0c1016 74%,transparent);--s-blur:blur(24px) saturate(1.5);--s-edge:rgba(200,215,240,.16);--s-hi:inset 0 1px 0 rgba(255,255,255,.10)}
.v3d-stage{position:relative;width:100%;height:100%;touch-action:none;color-scheme:dark;background:${BG};color:var(--s-ink);overflow:hidden}
.v3d-stage{background:#05070b}.v3d-stage canvas{display:block;width:100%;height:100%;outline:none;background:#05070b}
.v3d.v3d-gl-off .v3d-stage canvas{visibility:hidden}
.v3d-stage canvas:focus-visible{outline:2px solid var(--s-accent);outline-offset:-2px}
#v3d-stage{position:relative}
#v3d-stage .v3d:not(.v3d-thumb):not(.v3d-fs){position:absolute;inset:0}
.v3d-ov{position:absolute;font-size:12.5px;color:var(--s-ink2);pointer-events:none;background:var(--s-mat);border-radius:var(--r-s,10px);
  box-shadow:inset 0 0 0 1px var(--s-edge),var(--s-hi),0 6px 20px rgba(0,0,0,.30);backdrop-filter:var(--s-blur);-webkit-backdrop-filter:var(--s-blur)}
.v3d-msg{left:12px;top:10px;max-width:min(560px,calc(100% - 24px));padding:4px 8px;overflow-wrap:anywhere;color:var(--s-ink)}
.v3d-msg:empty{display:none}.v3d-msg.bad{color:var(--s-bad);background:${BG};z-index:2}.v3d-msg small{display:block;color:var(--s-ink2);font:11px var(--mono,ui-monospace,monospace)}
.v3d-lod-hud{position:absolute;top:12px;right:164px;z-index:4;display:inline-flex;align-items:center;gap:7px;padding:4px 9px;border-radius:8px;background:rgba(15,19,27,.82);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);border:1px solid rgba(255,255,255,.12);color:rgba(232,236,242,.90);font:500 11px/1.2 var(--sans,system-ui,sans-serif);letter-spacing:.01em;pointer-events:auto;transition:opacity 280ms ease,transform 220ms ease}
.v3d-lod-hud[hidden]{display:none}
.v3d-lod-hud[data-settled="true"]{opacity:.56}
.v3d-lod-hud[data-settled="true"]:hover{opacity:.95}
.v3d-lod-dot{width:6px;height:6px;border-radius:50%;background:#d9a441;flex-shrink:0}
.v3d-lod-hud[data-stage="full_256"] .v3d-lod-dot{background:#4ade80}
.v3d-lod-hud[data-stage="partial"] .v3d-lod-dot{background:#94a3b8}
.v3d-lod-bar{width:38px;height:3px;border-radius:99px;background:rgba(255,255,255,.14);overflow:hidden;flex-shrink:0}
.v3d-lod-bar>i{display:block;height:100%;width:12%;background:#d9a441;border-radius:99px;transition:width 180ms ease}
.v3d-lod-hud[data-settled="true"] .v3d-lod-bar{display:none}
.v3d:not(.v3d-thumb):has(.v3d-lod-hud:not([hidden])) .v3d-msg{max-width:max(50%,min(560px,calc(100% - 360px)))}
.v3d-thumb .v3d-lod-hud,.v3d.v3d-suppress-lod-hud .v3d-lod-hud{display:none!important}
.v3d-tr{position:absolute;right:10px;top:10px;display:none;gap:6px;z-index:3}
.v3d-tr button{background:linear-gradient(180deg,rgba(255,255,255,.10),rgba(255,255,255,0) 70%),var(--s-mat);color:var(--s-ink);border:1px solid var(--s-edge);border-radius:var(--r-s,10px);font-size:12.5px;padding:4px 10px;cursor:pointer;
  box-shadow:var(--s-hi),0 4px 14px rgba(0,0,0,.28);backdrop-filter:var(--s-blur);-webkit-backdrop-filter:var(--s-blur)}
.v3d-tr button:hover{background:linear-gradient(180deg,rgba(255,255,255,.16),rgba(255,255,255,.04)),var(--s-mat)}
.v3d-tr button:active{background:var(--s-mat);box-shadow:inset 0 1px 2px rgba(0,0,0,.35)}
.v3d-tr button:focus-visible{outline:2px solid var(--s-accent);outline-offset:1px}
.v3d:fullscreen .v3d-tr,.v3d.v3d-fs .v3d-tr{display:flex}
/* final: no focus ring from the viewer's own programmatic focus (entering / leaving fullscreen); Tab or a pointer brings it back */
.v3d.v3d-pf .v3d-stage canvas:focus-visible,.v3d.v3d-pf .v3d-tr button:focus-visible,.v3d.v3d-pf #v3-fs:focus-visible{outline:none}
.v3d-leg{left:12px;bottom:10px;width:min(280px,58%);font:11px var(--mono,ui-monospace,monospace);padding:5px 8px}
.v3d-leg .bar{height:10px;border-radius:2px;border:1px solid var(--s-rule)}
.v3d-leg .ticks{position:relative;height:14px}.v3d-leg .ticks span{position:absolute;transform:translateX(-50%);top:1px}
.v3d-leg .ttl{font:500 11.5px var(--sans,system-ui,sans-serif);color:var(--s-ink);margin-bottom:3px}
.v3d-leg .st{margin-top:4px;font:11px var(--sans,system-ui,sans-serif);pointer-events:auto;cursor:help}.v3d-leg .st i{display:inline-block;width:46px;height:8px;border-radius:2px;vertical-align:middle;margin-right:6px;background:linear-gradient(90deg,#4d6fd0,#fff4e6,#ffb347)}
.v3d-scale{left:50%;bottom:12px;transform:translateX(-50%);font:11px var(--mono,ui-monospace,monospace);text-align:center;padding:3px 8px}
.v3d-scale i{display:block;height:6px;border:1.5px solid var(--s-ink2);border-top:0;margin:0 auto 2px}
/* vel3d: the words at the two ends of a diverging velocity bar */
.v3d-leg .ends{display:flex;justify-content:space-between;gap:8px;font:11px var(--sans,system-ui,sans-serif);color:var(--s-ink2);margin-top:1px}
.v3d-leg .ends[hidden]{display:none}
.v3d-leg .off{margin-top:4px;font:11px var(--sans,system-ui,sans-serif);color:var(--s-ink2)}
.v3d-leg .gd{margin-top:4px;font:11px var(--sans,system-ui,sans-serif);color:var(--s-ink2)}.v3d-leg .gd i{display:inline-block;width:18px;height:0;border-top:2px solid #d9c38c;vertical-align:middle;margin-right:6px}
.v3d-tt{display:none}
/* credits ID badge: bottom-right of the full stage (the bottom-right lines key moves up above it); stacked in a narrow stage */
.v3d-id{position:absolute;right:10px;bottom:10px;z-index:3;display:inline-flex;align-items:baseline;gap:8px;padding:5px 10px;cursor:pointer;
  font:500 12px/1.25 var(--sans,system-ui,sans-serif);color:var(--s-ink);border:1px solid var(--s-edge);border-radius:var(--r-s,10px);
  background:linear-gradient(180deg,rgba(255,255,255,.10),rgba(255,255,255,0) 70%),var(--s-mat);box-shadow:var(--s-hi),0 4px 14px rgba(0,0,0,.28);
  backdrop-filter:var(--s-blur);-webkit-backdrop-filter:var(--s-blur)}
.v3d-id[hidden]{display:none}
.v3d-id .s,.v3d-id .z{color:var(--s-ink2);font-weight:400}
.v3d-id .g{font-family:var(--mono,ui-monospace,monospace);font-size:11.5px}
.v3d-id:hover{background:linear-gradient(180deg,rgba(255,255,255,.16),rgba(255,255,255,.04)),var(--s-mat)}
.v3d-id:focus-visible{outline:2px solid var(--s-accent);outline-offset:2px}
.v3d-thumb .v3d-id,.v3d:fullscreen .v3d-id,.v3d.v3d-fs .v3d-id{display:none}   /* the credits dialog lives outside a fullscreen stage */
/* Phase 3 thumbnail (mountThumb): the canvas fills the host, no overlays but a field tag and a 3D tag */
.v3d.v3d-thumb{position:absolute;inset:0;border-radius:inherit;overflow:hidden}
.v3d-thumb .v3d-stage{cursor:pointer;touch-action:auto;border-radius:inherit}
.v3d-thumb .v3d-tr,.v3d-thumb .v3d-leg,.v3d-thumb .v3d-doppler-leg,.v3d-thumb .v3d-scale{display:none}
.v3d-thumb .v3d-msg{left:8px;top:8px;max-width:calc(100% - 16px);font-size:10.5px;padding:3px 6px}.v3d-thumb .v3d-msg small{display:none}
.v3d-thumb .v3d-tt{display:flex;position:absolute;left:10px;right:10px;bottom:10px;justify-content:space-between;align-items:center;pointer-events:none;font:500 10.5px var(--mono,ui-monospace,monospace)}
.v3d-tt span{background:rgba(8,10,18,.58);backdrop-filter:blur(14px) saturate(1.5);-webkit-backdrop-filter:blur(14px) saturate(1.5);padding:3px 8px;border-radius:7px;color:#f1ecff;box-shadow:inset 0 0 0 1px var(--s-edge),var(--s-hi)}
.v3d-tt span:empty{display:none}
.v3d-notags .v3d-tt{display:none!important}
/* the layout the viewer builds when the page gives no square #v3d-stage (§6.2 C13: square, a fraction of the width, centred,
   controls beside it at ≥ 1024 px and below it otherwise) */
.v3d-layout{display:flex;justify-content:center;align-items:flex-start;gap:16px;padding:12px 0;min-width:0}
.v3d-layout>.v3d-sq{position:relative;flex:none;aspect-ratio:1/1;width:min(calc(60 * var(--vw, 1vw)),calc(calc(100 * var(--vh, 1vh)) - 120px),900px);width:min(calc(60 * var(--vw, 1vw)),calc(calc(100 * var(--vh, 1vh)) - 120px),900px);border-radius:var(--r-m,16px);overflow:hidden;
  border:var(--mat-edge,1px solid var(--gline,rgba(160,175,220,.14)));background:${BG};box-shadow:var(--mat-shadow,0 18px 50px rgba(0,0,0,.4))}
.v3d-layout>.v3d-side{width:300px;flex:none;min-width:0}
@media (max-width:1023px){.v3d-layout{flex-direction:column;align-items:center}.v3d-layout>.v3d-sq{width:min(100%,calc(calc(100 * var(--vh, 1vh)) - 140px),900px);width:min(100%,calc(calc(100 * var(--vh, 1vh)) - 140px),900px)}
  .v3d-layout>.v3d-side{width:min(100%,560px)}}
/* the grouped control column (B look, A's explicit labels); page tokens with dark fallbacks */
.v3c{display:flex;flex-direction:column;gap:12px;min-width:0;font:13px/1.4 var(--sans,system-ui,sans-serif);color:var(--ink,#eef0f7)}
.v3c[hidden]{display:none}
/* ux/3d-layout: the two card columns and the tab strip are the page's to lay out (page.css); here (fullscreen panel, the
   built layout) the columns are transparent and the strip is hidden. A card that does not apply stays in place, dimmed */
.v3c-body,.v3c-col{display:contents}.v3c-tabbar,.v3c-head{display:none}
.v3c-off>:not(h2){opacity:.4}
.v3c-hint{float:right;font:500 10px var(--mono,ui-monospace,monospace);letter-spacing:.04em;text-transform:none;color:var(--faint,#7a83a0)}
.v3c-card:not(.v3c-off) .v3c-hint{visibility:hidden}
.v3c-card[data-group=field] .v3c-row{height:28px}   /* the log rows and the velocity rows swap two for two: same height */
.v3c{--cg-hi:var(--mat-highlight,inset 0 1px 0 rgba(255,255,255,.12));--cg-thin:var(--mat-thin,rgba(127,127,160,.10));--cg-edge:var(--mat-edge-c,var(--gline,rgba(160,175,220,.14)));
  --cg-sheen:var(--mat-fill,linear-gradient(180deg,rgba(255,255,255,.09),rgba(255,255,255,0) 70%));--cg-sheen-h:var(--mat-fill-hover,linear-gradient(180deg,rgba(255,255,255,.16),rgba(255,255,255,.04)));
  --cg-press:var(--mat-press,linear-gradient(180deg,rgba(0,0,0,.14),rgba(0,0,0,.06)));--cg-gloss:var(--mat-gloss,linear-gradient(180deg,rgba(255,255,255,.24),rgba(255,255,255,0) 55%));
  --cg-tint:var(--mat-tint,rgba(127,127,160,.08));--cg-well:var(--mat-well,rgba(127,127,160,.12));--cg-raised:var(--mat-raised,var(--glass2,rgba(30,36,56,.72)))}
.v3c-card{background:var(--mat-regular,var(--glass,rgba(22,27,42,.62)));border:1px solid var(--cg-edge);border-radius:var(--r-m,16px);padding:11px 12px 12px;
  box-shadow:var(--cg-hi),var(--mat-shadow-s,0 1px 2px rgba(0,0,0,.18));
  backdrop-filter:var(--mat-blur-regular,blur(24px) saturate(1.8));-webkit-backdrop-filter:var(--mat-blur-regular,blur(24px) saturate(1.8));min-width:0}
.v3c-card>h2{margin:0 0 9px;font:500 10px var(--mono,ui-monospace,monospace);letter-spacing:.14em;text-transform:uppercase;color:var(--muted,#98a0b8)}
.v3c .k{display:block;font:500 10px var(--mono,ui-monospace,monospace);color:var(--faint,#7a83a0);margin:2px 0 5px}
.v3c-seg{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));padding:3px;border-radius:var(--r-s,10px);background:var(--cg-well);box-shadow:inset 0 0 0 1px var(--cg-edge),inset 0 1px 2px rgba(0,0,0,.12);gap:2px;margin-bottom:8px}
.v3c-seg.two{grid-template-columns:1fr 1fr}
.v3c-seg label,.v3c-ions label{position:relative;cursor:pointer;min-width:0}
.v3c-seg input,.v3c-ions input{position:absolute;opacity:0;inset:0;margin:0;cursor:inherit}
.v3c-seg span{display:flex;align-items:center;justify-content:center;height:26px;padding:0 8px;font:500 11.5px var(--mono,ui-monospace,monospace);color:var(--muted,#98a0b8);border-radius:7px;white-space:nowrap}
.v3c-seg label:hover input:not(:checked):not(:disabled)+span{background:var(--cg-tint)}
.v3c-seg input:checked+span{background:var(--cg-raised);color:var(--ink,#eef0f7);box-shadow:var(--cg-hi),inset 0 0 0 1px var(--accent,#8fa8ff),0 2px 8px rgba(0,0,0,.18)}
.v3c-ions{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:4px;margin-bottom:8px}
.v3c-ion{--c:var(--icd)}
@media (prefers-color-scheme:light){:root:not([data-theme="dark"]) .v3c-ion{--c:var(--ic)}}
:root[data-theme="light"] .v3c-ion{--c:var(--ic)}
.v3d .v3c-ion{--c:var(--icd)}
.v3c-ions span{display:flex;align-items:center;gap:6px;height:28px;padding:0 7px;border:1px solid var(--cg-edge);border-radius:8px;font-size:11.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;background:var(--cg-tint);box-shadow:var(--cg-hi)}
.v3c-ions i{width:8px;height:8px;border-radius:50%;background:var(--c);flex:none}
.v3c-ions input:checked+span{border-color:var(--c);background:linear-gradient(var(--hl,rgba(143,168,255,.16)),var(--hl,rgba(143,168,255,.16))),var(--cg-raised)}
.v3c-ions input:disabled+span,.v3c-seg input:disabled+span{opacity:.42;cursor:not-allowed}
.v3c-ions input:disabled+span i{background:none;border:1px solid var(--c)}
.v3c-ions label:has(input:disabled),.v3c-seg label:has(input:disabled){cursor:not-allowed}
.v3c-seg input:focus-visible+span,.v3c-ions input:focus-visible+span{outline:2px solid var(--accent,#8fa8ff);outline-offset:1px}
.v3c-row[hidden]{display:none}
.v3c-seg.vel{grid-template-columns:repeat(5,minmax(0,1fr))}.v3c-seg.vel span{padding:0 2px}
.v3c-seg.vel span{display:block;text-align:center;line-height:26px}.v3c-seg.vel sub{font-size:.8em;line-height:0;vertical-align:-.3em}
.v3c-seg.mm{grid-template-columns:minmax(0,.65fr) minmax(0,1.3fr) minmax(0,1.4fr) minmax(0,.75fr)}.v3c-seg.mm span{padding:0 3px;font-size:10.5px;display:block;text-align:center;line-height:26px;overflow:hidden;text-overflow:ellipsis}
.v3c-row{display:grid;grid-template-columns:62px minmax(0,1fr) 44px;align-items:center;gap:8px;min-height:26px}
.v3c-row>label,.v3c-row>.lab{font:500 11px var(--mono,ui-monospace,monospace);color:var(--muted,#98a0b8);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.v3c-row>.lab:only-child{grid-column:1/-1}
.v3c-row output{font:500 11px var(--mono,ui-monospace,monospace);text-align:right;color:var(--ink,#eef0f7)}
/* orbit speed: the label gets its own width and the value sits in a small box, so "orbit speed" and "30°/s" are never cut */
.v3c-row.v3c-speed{grid-template-columns:auto minmax(0,1fr) auto}
.v3c-btns+.v3c-speed{margin-top:8px}   /* air between the preset buttons and the orbit rows */
.v3c-speed select{grid-column:2/4}
.v3c-speed label{font-size:11px;white-space:nowrap}
.v3c-speed output{font-size:10.5px;padding:2px 6px;border-radius:6px;border:1px solid var(--cg-edge,rgba(255,255,255,.18));min-width:3.6em;text-align:center}
.v3c-row input[type=range]{width:100%;min-width:0;margin:0}
.v3c-row select:focus-visible{outline:2px solid var(--accent,#8fa8ff);outline-offset:-2px}   /* focus ring inside the box: never over the row above */
.v3c-row select{grid-column:2/4;min-width:0;width:100%;height:28px;border:1px solid var(--cg-edge);border-radius:8px;background-color:var(--cg-well);color:inherit;font:inherit;font-size:12px;padding:0 6px}
.v3c-row input[type=checkbox]{margin:0 6px 0 0;vertical-align:middle}
.v3c-btns{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:5px}
.v3c-btn{height:30px;border:1px solid var(--bline,var(--cg-edge));background:var(--cg-sheen),var(--cg-thin);box-shadow:var(--cg-hi),var(--mat-shadow-s,0 1px 2px rgba(0,0,0,.12));border-radius:8px;cursor:pointer;font:inherit;font-size:12px;color:var(--muted,#98a0b8);padding:0 4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.v3c-btn:hover{background:var(--cg-sheen-h),var(--cg-thin);color:var(--ink,#eef0f7)}
.v3c-btn:active,.v3c #picker-root button:active:not(:disabled){background:var(--cg-press),var(--cg-thin);box-shadow:inset 0 1px 2px rgba(0,0,0,.18)}
.v3c-btn:focus-visible{outline:2px solid var(--accent,#8fa8ff);outline-offset:1px}
.v3c-btn[aria-pressed=true]{background:linear-gradient(var(--hl,rgba(143,168,255,.16)),var(--hl,rgba(143,168,255,.16))),var(--cg-sheen),var(--cg-thin);border-color:var(--accent,#8fa8ff);color:var(--ink,#eef0f7)}
.v3c-wide{display:flex;align-items:center;justify-content:center;gap:7px;width:100%;margin-top:6px}
.v3c-wide svg{width:14px;height:14px;flex:none}
.v3c-pair{display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-top:6px}
.v3c-pair .v3c-wide{margin-top:0;min-width:0}
.v3c-pair .v3c-wide span{overflow:hidden;text-overflow:ellipsis}
.v3c-pair .v3c-wide{height:32px}   /* Hands-free and Fullscreen: 32 px targets on desktop, 44 px on touch */
@media (pointer:coarse){.v3c-pair .v3c-wide{height:44px}}
.v3d-fsb{position:absolute;top:10px;right:10px;z-index:3;display:grid;place-items:center;width:28px;height:28px;padding:0;border:1px solid var(--s-edge,rgba(200,215,240,.16));border-radius:50%;cursor:pointer;color:var(--s-ink,#e9eef4);
  background:linear-gradient(180deg,rgba(255,255,255,.12),rgba(255,255,255,0) 70%),var(--s-mat,rgba(12,16,22,.74));box-shadow:var(--s-hi,inset 0 1px 0 rgba(255,255,255,.10)),0 4px 14px rgba(0,0,0,.30);
  backdrop-filter:var(--s-blur,blur(24px) saturate(1.5));-webkit-backdrop-filter:var(--s-blur,blur(24px) saturate(1.5))}
.v3d-fsb::after{content:"";position:absolute;inset:-8px}
.v3d-fsb svg{width:14px;height:14px}
.v3d-fsb:focus-visible{outline:2px solid var(--s-accent,#7db2f0);outline-offset:2px}
.v3d:fullscreen .v3d-fsb,.v3d.v3d-fs .v3d-fsb{top:48px}
.v3d-thumb .v3d-fsb{display:none}
.v3d-svb{right:44px}
.v3d-save-pop{position:absolute;top:46px;right:10px;z-index:12;width:min(284px,calc(100% - 20px));padding:11px 12px 12px;border:1px solid var(--s-edge,rgba(200,215,240,.16));border-radius:var(--r-m,16px);
  background:var(--mat-thick,color-mix(in srgb,#0c1016 88%,transparent));backdrop-filter:var(--mat-blur-thick,blur(40px) saturate(1.8));-webkit-backdrop-filter:var(--mat-blur-thick,blur(40px) saturate(1.8));
  box-shadow:var(--s-hi,inset 0 1px 0 rgba(255,255,255,.10)),0 20px 50px rgba(0,0,0,.55);color:var(--s-ink,#e9eef4);font:12.5px/1.4 var(--sans,system-ui,sans-serif);color-scheme:dark}
.v3d:fullscreen .v3d-save-pop,.v3d.v3d-fs .v3d-save-pop{top:84px}
.v3d-save-pop[hidden],.v3d-thumb .v3d-save-pop{display:none}
.v3d-save-pop h3{margin:0 0 8px;font:600 11px var(--mono,ui-monospace,monospace);letter-spacing:.12em;text-transform:uppercase;color:var(--s-ink2,#b3bdc9)}
.v3d-save-pop .k{display:block;font:500 10px var(--mono,ui-monospace,monospace);color:var(--s-ink2,#b3bdc9);margin:6px 0 4px}
.v3d-save-pop .v3s-checks{display:grid;grid-template-columns:1fr 1fr;gap:4px 10px;margin:6px 0 9px;font-size:12px;color:var(--s-ink,#e9eef4)}
.v3d-save-pop .v3s-checks label{display:inline-flex;align-items:center;gap:6px;cursor:pointer}
.v3d-save-pop .v3s-dl{display:grid;grid-template-columns:1fr 1fr;gap:5px;margin-top:4px}
.v3d-save-pop .v3s-dl .v3c-btn{height:29px;color:var(--s-ink,#e9eef4);border-color:var(--s-edge,rgba(200,215,240,.22));background:linear-gradient(180deg,rgba(255,255,255,.11),rgba(255,255,255,.03))}
.v3d-save-pop .v3s-dl .v3c-btn.pri{grid-column:1/-1;background:linear-gradient(180deg,rgba(255,255,255,.24),rgba(255,255,255,0) 60%),var(--s-accent,#7db2f0);border-color:var(--s-accent,#7db2f0);color:#080c14;font-weight:600}
.v3c-sw{display:flex;flex-wrap:wrap;gap:4px 14px;margin-top:6px;font-size:12px;color:var(--muted,#98a0b8)}
.v3c-sw label{display:inline-flex;align-items:center;gap:6px;cursor:pointer}.v3c-sw input{margin:0}
.v3c details{margin-top:2px}.v3c summary{cursor:pointer;font:500 11px var(--mono,ui-monospace,monospace);color:var(--muted,#98a0b8);padding:3px 0}
.v3c-lod{font:10.5px/1.45 var(--mono,ui-monospace,monospace);color:var(--muted,#98a0b8);white-space:pre-line;overflow-wrap:anywhere;padding:0 4px}
.v3c-lod:empty{display:none}
.v3d-leg .v3d-tag{display:inline-block;margin-left:5px;padding:1px 5px;border-radius:4px;font:500 9.5px/1.3 var(--mono,ui-monospace,monospace);background:rgba(143,168,255,.16);color:var(--s-accent,#8fa8ff);border:1px solid rgba(143,168,255,.28);vertical-align:1px}
.v3tf[hidden]{display:none}.v3tf-plot{margin:2px 0 8px;min-width:0}
.v3tf-plot canvas{display:block;width:100%;height:104px;border-radius:8px;background:var(--cg-well);box-shadow:inset 0 0 0 1px var(--cg-edge);cursor:crosshair;touch-action:none}
.v3tf-plot canvas:focus-visible{outline:2px solid var(--accent,#8fa8ff);outline-offset:1px}
.v3tf-ax{display:flex;justify-content:space-between;gap:6px;margin-top:2px;font:10.5px var(--mono,ui-monospace,monospace);color:var(--faint,#7a83a0)}
.v3tf-ax .u{color:var(--muted,#98a0b8);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.v3tf-bands{display:grid;grid-template-columns:30px repeat(3,minmax(0,1fr));gap:5px;margin:6px 0 4px}
.v3tf-bands input[type=color]{width:30px;height:30px;padding:2px;border:1px solid var(--cg-edge);border-radius:8px;background:var(--cg-well);cursor:pointer}
.v3tf-bands input[type=color]:disabled,.v3tf .v3c-btn:disabled,.v3tf input[type=range]:disabled,.v3c-row input[type=range]:disabled,.v3c-row select:disabled{opacity:.42;cursor:not-allowed}
.v3tf .v3c-row>label .gam{font:italic 13px/1 Georgia,"Times New Roman",serif}
.v3tf #v3-tf-g-o{white-space:nowrap;font-size:10px}
.v3tf-g{display:grid;grid-template-columns:1fr 1fr;gap:6px;min-width:0}.v3tf-g input{width:100%;min-width:0;margin:0}
/* ux4 pivot: View card "centre" row (galaxy | ray) and the kpc expander (x y z go) */
.v3c-range-row{grid-template-columns:62px minmax(0,1fr)}
.v3c-range-btns{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:4px}
.v3c-range-btns .v3c-btn{height:26px;font-size:11.5px;padding:0 3px}
.v3c-proj-row{margin-top:8px}.v3c-proj-row>.v3c-proj-btns{grid-column:2/4;display:grid;grid-template-columns:1fr 1fr;gap:5px}
.v3c-proj-btns .v3c-btn{height:27px}
.v3c-pvrow{margin-top:8px}.v3c-pvrow>.v3c-pvb{grid-column:2/4;grid-template-columns:1fr 1fr}
.v3c-pvxyz{grid-template-columns:repeat(3,minmax(0,1fr)) 44px;margin-top:4px}
.v3c-pvxyz input{height:28px;border:1px solid var(--cg-edge);border-radius:8px;background:var(--cg-well);color:inherit;font:12px var(--mono,ui-monospace,monospace);padding:0 6px}
.v3c-pvxyz input:focus-visible{outline:2px solid var(--accent,#8fa8ff);outline-offset:1px}
.v3c #picker-root .pk{margin:0}
.v3c #picker-root button{height:28px;border:1px solid var(--bline,var(--cg-edge));background:var(--cg-sheen),var(--cg-thin);box-shadow:var(--cg-hi),var(--mat-shadow-s,0 1px 2px rgba(0,0,0,.12));border-radius:8px;padding:0 9px;cursor:pointer;color:var(--ink,#eef0f7);font:inherit;font-size:12px}
.v3c #picker-root button:hover:not(:disabled){background:var(--cg-sheen-h),var(--cg-thin)}
.v3c #picker-root button[aria-pressed=true]{border-color:var(--accent,#8fa8ff);background:linear-gradient(var(--hl,rgba(143,168,255,.16)),var(--hl,rgba(143,168,255,.16))),var(--cg-sheen),var(--cg-thin)}
.v3c #picker-root button.primary{background:var(--cg-gloss),var(--accent,#8fa8ff);border-color:var(--accent,#8fa8ff);color:var(--accent-ink,#0a0d18);font-weight:600;
  box-shadow:inset 0 1px 0 rgba(255,255,255,.35),0 4px 14px -4px var(--accent-glow,rgba(110,140,255,.45))}
.v3c #picker-root button.primary:hover:not(:disabled){filter:brightness(1.08);background:var(--cg-gloss),var(--accent,#8fa8ff)}.v3c #picker-root button:disabled{opacity:.5;cursor:not-allowed}
.v3c #picker-root input[type=number]{height:26px;border:1px solid var(--cg-edge);background:var(--cg-well);border-radius:7px;padding:0 5px;color:inherit;font:inherit;font-size:12px}
.v3c #picker-root .row{display:flex;flex-wrap:wrap;gap:5px;margin-bottom:6px}
.v3c #picker-root .pk-xyz{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:4px}
.v3c #picker-root .pk-in{display:flex;align-items:center;gap:4px;min-width:0}.v3c #picker-root .pk-in input{width:100%;min-width:0}
.v3c #picker-root fieldset{border:0;margin:0 0 6px;padding:0;min-width:0}.v3c #picker-root legend{font:500 10px var(--mono,ui-monospace,monospace);color:var(--faint,#7a83a0);padding:0;margin-bottom:3px}
.v3c #picker-root .hint,.v3c #picker-root .msg{font-size:11.5px;color:var(--muted,#98a0b8);margin:4px 0}
/* fullscreen: the control column moves onto the stage as a closable panel (dark, whatever the page theme) */
.v3d:fullscreen{position:fixed;inset:0;z-index:1000;background:${BG};width:calc(100 * var(--vw, 1vw));height:calc(100 * var(--vh, 1vh))}
/* fix-ui FE-08: the CSS fallback (iPhone Safari has no element Fullscreen API) uses the dynamic viewport */
.v3d.v3d-fs{position:fixed;inset:0;z-index:1000;background:${BG};width:auto;height:calc(100 * var(--vh, 1vh));height:calc(100dvh / var(--uiz, 1))}
.v3d .v3c{position:absolute;top:52px;right:10px;bottom:10px;width:min(340px,calc(90 * var(--vw, 1vw)));overflow:auto;z-index:5;padding:10px;border:1px solid var(--s-edge);border-radius:var(--r-l,22px);
  background:color-mix(in srgb,#0c1016 80%,transparent);backdrop-filter:blur(40px) saturate(1.6);-webkit-backdrop-filter:blur(40px) saturate(1.6);box-shadow:var(--s-hi),0 24px 60px rgba(0,0,0,.5);
  color-scheme:dark;--ink:#eef0f7;--muted:#98a0b8;--faint:#7a83a0;--gline:rgba(160,175,220,.16);
  --glass:rgba(22,27,42,.7);--glass2:rgba(40,46,70,.9);--hl:rgba(143,168,255,.16);--accent:#8fa8ff;--accent-ink:#0a0d18;color:var(--ink);
  --bline:rgba(175,190,235,.30);--accent-glow:rgba(110,140,255,.45);--cg-thin:rgba(40,47,72,.40);--cg-edge:rgba(200,215,240,.14);--cg-hi:inset 0 1px 0 rgba(255,255,255,.08);
  --cg-sheen:linear-gradient(180deg,rgba(255,255,255,.11),rgba(255,255,255,.035));--cg-sheen-h:linear-gradient(180deg,rgba(255,255,255,.18),rgba(255,255,255,.07));
  --cg-press:linear-gradient(180deg,rgba(0,0,0,.26),rgba(0,0,0,.16));--cg-tint:rgba(255,255,255,.045);--cg-well:rgba(0,0,0,.26);--cg-raised:rgba(255,255,255,.13)}
/* nested glass inside the fullscreen panel: tint and edge only, no second backdrop blur */
.v3d .v3c-card{background:var(--cg-tint);box-shadow:var(--cg-hi);backdrop-filter:none;-webkit-backdrop-filter:none}
@media (min-width:520px){.v3d.v3d-panel .v3d-fsb,.v3d.v3d-panel .v3d-pv{right:calc(min(340px,calc(90 * var(--vw, 1vw))) + 20px)}.v3d.v3d-panel .v3d-svb{right:calc(min(340px,calc(90 * var(--vw, 1vw))) + 54px)}.v3d.v3d-panel .v3d-orb{right:calc(min(340px,calc(90 * var(--vw, 1vw))) + 88px)}}
body.v3d-noscroll{overflow:hidden}
.v3d-sr{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}
/* Phase 3: the stage is a square fraction of the page (614 px at a 1024 px viewport), so the narrow-stage rule keys on the
   stage width too: under 720 px of stage the scale bar leaves the bottom row it would share with the colour bar */
.v3d{container-type:inline-size}
@container (max-width:719px){.v3d-scale{left:12px;top:12px;bottom:auto;transform:none}.v3d-msg{top:48px}.v3d-lod-hud{top:48px;right:10px}.v3d:has(.v3d-lod-hud:not([hidden])) .v3d-pv{top:82px}.v3d:not(.v3d-thumb):has(.v3d-lod-hud:not([hidden])) .v3d-msg{max-width:max(50%,calc(100% - 200px))}
  .v3d-id{flex-direction:column;align-items:flex-end;gap:0;padding:4px 8px;font-size:11px}.v3d-id .g{font-size:11px}}
@container (max-width:479px){.v3d .v3d-leg{width:min(220px,calc(100% - 150px))}}   /* phones: the colour key stops 12 px short of the ID badge */
@media (max-width:720px){.v3d-msg{max-width:calc(100% - 24px);top:48px}.v3d-lod-hud{top:48px;right:10px}.v3d:has(.v3d-lod-hud:not([hidden])) .v3d-pv{top:82px}.v3d:not(.v3d-thumb):has(.v3d-lod-hud:not([hidden])) .v3d-msg{max-width:max(50%,calc(100% - 200px))}.v3d-leg{width:min(220px,62%)}
  /* tune3: the scale bar moves to the top-left corner on narrow screens, so it never shares a row with the colour bar */
  .v3d-scale{left:12px;top:12px;bottom:auto;transform:none}
  /* fix-ui V9: in fullscreen with the settings panel open, the panel is opaque and the colour bar under it is hidden */
  .v3d.v3d-panel .v3c{background:#0c1016}.v3d.v3d-panel .v3d-leg{visibility:hidden}}
/* glass fallbacks: no backdrop blur or reduced transparency -> near-opaque fills; more contrast -> stronger edges */
@supports not ((backdrop-filter:blur(1px)) or (-webkit-backdrop-filter:blur(1px))){.v3d{--s-mat:color-mix(in srgb,#0c1016 90%,transparent)}.v3c-card{background:var(--mat-regular-o,var(--glass2,rgba(30,36,56,.94)))}.v3d .v3c{background:#0c1016}}
@media (prefers-reduced-transparency:reduce){.v3d{--s-mat:color-mix(in srgb,#0c1016 92%,transparent);--s-blur:none}.v3c-card{background:var(--mat-regular-o,var(--glass2,rgba(30,36,56,.94)));backdrop-filter:none;-webkit-backdrop-filter:none}
  .v3d .v3c{background:#0c1016;backdrop-filter:none;-webkit-backdrop-filter:none}.v3d-tt span{background:rgba(8,10,18,.9);backdrop-filter:none;-webkit-backdrop-filter:none}}
@media (prefers-contrast:more){.v3d{--s-edge:rgba(220,230,250,.5)}.v3c{--cg-edge:var(--mat-edge-hc,var(--muted,#98a0b8))}}`;

const pretty = u => String(u || "").replace("cm^-6", "cm⁻⁶").replace("cm^-5", "cm⁻⁵").replace("cm^-3", "cm⁻³").replace("cm^-2", "cm⁻²").replace("cm^2", "cm²").replace("kpc^-1", "kpc⁻¹").replace("K^1/2", "K¹ᐟ²").replace("uG", "μG").replace("Zsun", "Z☉");
/* "mobile" = the constrained GPU profile (192 MB texture budget, pixel ratio 1, no stars, serial loads). Width alone missed
   large tablets (Galaxy Tab S8 Ultra, iPad Pro: desktop-width screens, mobile-browser GPU memory limits), which then lost the
   WebGL context. A touch-only device, a mobile/tablet browser, a reported device memory <= 4 GB, or a context loss earlier
   in this session (sessionStorage) all select it; ?gpu=full forces the desktop profile, ?gpu=lite the constrained one.
   perf R5: with the page's device tier (html[data-tier], js/tier.js, which folds in all of the above) it is every tier
   below high, and the low tier adds pixel ratio 0.75, a 128 MB budget and gas only (lowTier). */
const LITE_KEY = "tng50.gpuLite";
/* ?tier=low|mid|high forces the device tier (also when the page has no tier gate, as in the unified 3D stage; the desktop app passes its Settings choice this way) */
const urlTier = () => { try { const q = new URLSearchParams(location.search).get("tier"); return /^(low|mid|high)$/.test(q || "") ? q : null; } catch { return null; } };
const RQ = urlTier() ? "auto" : renderQualityMode();   /* auto | full | low-power, read once per page load; an explicit ?tier= (the desktop 3D Quality Tier setting) wins over it */
const pageTier = () => document.documentElement.dataset.tier || urlTier();
const tierWhy = () => document.documentElement.dataset.tierWhy || (urlTier() ? "?tier= override" : "no page gate: device signals");
/* a recent repeated context loss (see onCtxLost): a timestamp that expires after 15 min, so one bad moment does not pin the whole session; "1" is a hand-set force flag */
const liteMark = v => v === "1" || Date.now() - Number(v) < 9e5;
const recentLoss = () => { try { return !!window.tngLost || liteMark(sessionStorage.getItem(LITE_KEY)); } catch { return !!window.tngLost; } };
const isMobile = () => {
  try { const q = new URLSearchParams(location.search).get("gpu"); if (q === "full") return false; if (q === "lite") return true; } catch { /* no URL */ }
  if (RQ === "full") return false; if (RQ === "low-power") return true;   // Settings > Rendering; Full is the Atlas profile, no tier gate and no sticky lite
  if (pageTier()) return pageTier() !== "high";
  if (recentLoss()) return true;
  if (window.self === window.top && matchMedia("(max-width: 720px)").matches) return true;
  if (matchMedia("(pointer: coarse)").matches && !matchMedia("(any-pointer: fine)").matches) return true;
  if (navigator.userAgentData?.mobile) return true;
  if (/Android|iPhone|iPad|iPod|Mobile|Silk|Kindle/i.test(navigator.userAgent || "")) return true;
  if (/Macintosh/.test(navigator.userAgent || "") && (navigator.maxTouchPoints || 0) > 1) return true;   // iPadOS reports a Mac
  if ((navigator.deviceMemory ?? 8) <= 4) return true;
  return false;
};
const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const median = a => { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : NaN; };
const mb = b => (b / 1e6).toFixed(b > 1e7 ? 0 : 1) + " MB";

function stub(msg, frame) {
  const no = () => {}, made = [];
  const note = (host, text, cls) => { const p = document.createElement("p"); p.className = cls; p.textContent = text; host.appendChild(p); made.push(p); return p; };
  const v = {webgl2: false, message: msg, frame, hooks: {}, setSpecies: async () => false, setPreset: () => false, setTransfer: no, setLines: no, select: no,
    refreshLines: no, resize: no, render: no, setMode: () => false, setStars: no, setGuides: no, toggleFullscreen: async () => false, dock: () => false, docked: null,
    setDepthBounds: () => [0, 1], setProjectionMode: () => "persp", setFov: () => FOV, setColorbarAutoRange: () => ({}),
    depthBounds: [0, 1], projectionMode: "persp", fov: FOV, hVis: () => 100,
    levels: () => ({gas: {}, stars: {}}), gpuBytes: () => 0, stats: {},
    getSceneSnapshot: () => ({}), applySceneSnapshot: async () => false,
    exportPNG: async () => null, exportSVG: async () => null, exportPDF: async () => null, exportHTML: async () => null, exportJSON: async () => null,
    _attachFull(root) { const p = note(root, msg, "msg bad v3d-fallback"); p.style.padding = "18px 14px"; },
    _attachThumb(host) { const p = note(host, "3D needs WebGL2", "v3d-fallback"); p.style.cssText = "margin:0;padding:10px;font:11px var(--mono,monospace);opacity:.7";
      return {viewer: v, host, active: false, setSpin: no, dispose: () => p.remove()}; },
    _start: async () => false,
    dispose() { made.forEach(p => p.remove()); ENGINE = null; }};
  return v;
}

let ENGINE = null;   // Promise<viewer>: the one engine of this page (see the API note at the top)
export function current() { return ENGINE; }
function engine(app, opts) { if (!ENGINE) ENGINE = create(app, opts).catch(x => { ENGINE = null; throw x; }); return ENGINE; }
export async function mount(root, app, opts = {}) {
  installUnifiedTooltip(); const v = await engine(app, opts); v._attachFull(root, opts); await v._start(opts.species); return v;
}
export async function mountThumb(host, app, opts = {}) {
  const v = await engine(app, opts), t = v._attachThumb(host, opts); v._start(opts.species).catch(() => {}); return t;
}

async function create(app, opts = {}) {
  initFastVizWasm().catch(() => {});
  if (!document.getElementById("v3d-css")) { const st = document.createElement("style"); st.id = "v3d-css"; st.textContent = CSS; document.head.appendChild(st); }
  const cfg = app.config || {}, G = cfg.galaxy || {}, F0 = cfg.frame || {};
  const viz = opts.viz === undefined ? (cfg.viz ?? null) : opts.viz;
  const frame = {Lhat: F0.Lhat || G.Lhat, xhat: F0.xhat || G.xhat, yhat: F0.yhat || G.yhat, R200c: F0.R200c_kpc || G.R200c_kpc || 246.35};
  if (!(opts.webgl2 ?? webgl2Available()))
    return stub("3D view needs WebGL2, which this browser does not provide. The Spectra tab and the numeric ray form still work.", frame);
  let T, OrbitControls;
  try { T = await import("three"); ({OrbitControls} = await import("three/addons/controls/OrbitControls.js")); }
  catch (x) { return stub(`Could not load three.js ${cfg.three || ""} from cdn.jsdelivr.net (${x.message}). The Spectra tab and the numeric ray form still work.`, frame); }
  /* final: the manifest fetch has a timeout (vizload fetchText); a ?viz= override host that times out or refuses is reported
     as unreachable at once, instead of falling through to the committed manifest and then stalling on every cube */
  let manifest = opts.manifest || null, manErr = null, hostDown = null;
  if (viz && !manifest) {
    for (const u of [viz.manifest_override, viz.manifest_url].filter(Boolean)) {
      try { manifest = await loadManifestV2(new URL(u, location.href).href, {fetchText, timeoutMs: opts.manifestTimeoutMs ?? 10000}); manErr = null; break; }
      catch (x) { manErr ||= x.message;
        if (u === viz.manifest_override && x.network) { try { hostDown = new URL(u, location.href).host; } catch { hostDown = "the data host"; } break; } } } }
  if (manifest?.galaxy) { for (const k of ["Lhat", "xhat", "yhat"]) if (manifest.galaxy[k]) frame[k] = manifest.galaxy[k]; if (manifest.galaxy.R200c_kpc) frame.R200c = manifest.galaxy.R200c_kpc; }
  frame.Lhat ||= [0, 0, 1]; frame.xhat ||= [1, 0, 0]; frame.yhat ||= [0, 1, 0];
  const V3 = a => new T.Vector3(a[0], a[1], a[2]);
  const Lv = V3(frame.Lhat).normalize(), Xv = V3(frame.xhat).normalize(), Yv = V3(frame.yhat).normalize();
  T.ColorManagement.enabled = false;                       // LUT and CSS colours are sRGB values: pass them straight through
  const mobile = isMobile(), lowTier = RQ === "low-power" || (mobile && pageTier() === "low"), deviceMemory = navigator.deviceMemory ?? 8;

  /* ---- DOM: the stage (el, moved between the full host and the thumbnail) and the control column (ctlBox) ---- */
  const MM_SPEC = multiMessengerList(manifest);
  const ISM_SPEC = ismFieldList(manifest);
  const SPEC = [...speciesList(cfg.ions, manifest), ...temetList(manifest), ...MM_SPEC, ...ISM_SPEC, ...velocityList(manifest)], specOf = k => SPEC.find(x => x.key === k);
  const VELI = velocityInfo(manifest);   // vel3d: null with an old manifest (the Velocity buttons are then disabled)
  { const vc = document.getElementById("methods-vcap"); if (vc && VELI?.V) vc.textContent = `±${Math.round(VELI.V)} km/s`; }   // the methods text names the clip from the manifest
  const el = document.createElement("div"); el.className = "v3d" + (opts.suppressLodHud || cfg.suppressLodHud ? " v3d-suppress-lod-hud" : "");
  el.innerHTML = `<div class="v3d-stage"><canvas tabindex="0" role="img" aria-label="3D view"></canvas>
    <div class="v3d-ov v3d-msg"></div><div class="v3d-sr" id="v3-live" role="status" aria-live="polite"></div>
    <div class="v3d-lod-hud" id="v3-lod-hud" data-stage="idle" data-settled="false" data-tooltip="Progressive 3D volume resolution status" hidden><span class="v3d-lod-dot" aria-hidden="true"></span><span class="v3d-lod-lbl">Loading</span><span class="v3d-lod-bar" aria-hidden="true"><i></i></span></div>
    <button type="button" class="v3d-orb" id="v3-orbit" aria-pressed="false" aria-label="Orbit" data-tip="Slowly turn the galaxy: tilt it if face-on, else spin it"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M13.5 8A5.5 5.5 0 1 1 8 2.5"/><path d="M8 .8 10.2 2.5 8 4.2"/></svg><span>orbit</span></button>
    <button type="button" class="v3d-fsb v3d-svb" id="v3-save-stage" data-testid="v3-save-stage" aria-haspopup="dialog" aria-controls="v3-save-pop" aria-expanded="false" aria-label="Save 3D figure" data-tip="Save 3D figure or interactive snapshot"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.2v7.6M4.8 6.8 8 10l3.2-3.2M2.8 13.2h10.4"/></svg></button>
    <button type="button" class="v3d-fsb" id="v3-fs-stage" data-testid="v3-fs-stage" aria-pressed="false" aria-label="Fullscreen" data-tip="Fullscreen (Shift+F)"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4"/></svg></button>
    <button type="button" class="v3d-pv" id="v3-pivot" hidden aria-label="Re-centre on the galaxy" data-tip="Orbit centre moved; return to the galaxy (C)"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><circle cx="8" cy="8" r="2.2"/><path d="M8 1.5v3M8 11.5v3M1.5 8h3M11.5 8h3"/></svg><span>re-centre</span></button>
    <div class="v3d-tr"><button type="button" id="v3-ctl-toggle" aria-expanded="true" aria-controls="v3-ctl" data-tip="Show or hide the 3D settings">Controls</button><button type="button" id="v3-fs-exit" data-tip="Back to the page (Esc)">Exit fullscreen</button></div>
    <div class="v3d-ov v3d-scale" aria-hidden="true"><i></i><span>100 kpc</span></div>
    <div class="v3d-ov v3d-leg" hidden><div class="ttl"></div><div class="bar"></div><div class="ticks"></div><div class="ends" hidden><span></span><span></span></div><div class="st" hidden><i></i><span></span></div><div class="off" hidden>stars off (Layers)</div><div class="gd" hidden></div></div>
    <div class="v3d-ov v3d-doppler-leg" id="v3-doppler-leg" aria-hidden="true" hidden><div class="v3d-doppler-bar"></div><div class="v3d-doppler-ticks"><span class="v3d-doppler-lo">−250</span><span class="v3d-doppler-mid">v<sub>los</sub> [km/s]</span><span class="v3d-doppler-hi">+250</span></div></div>
    <div class="v3d-tt" aria-hidden="true"><span class="f"></span><span>3D</span></div>
    <button type="button" class="v3d-id" id="v3-id" data-testid="v3d-id" aria-controls="pop-licence" aria-expanded="false" aria-haspopup="dialog" data-tip="Data and credits" hidden><span class="s"></span><span class="g"></span><span class="z"></span></button></div>
    <div class="v3d-save-pop" id="v3-save-pop" role="dialog" aria-label="Save 3D view" hidden>
      <h3>Save 3D figure</h3>
      <span class="k">Stage resolution</span>
      <div class="v3c-seg" role="radiogroup" aria-label="Export resolution">
        <label><input type="radio" name="v3-exp-res" value="1" data-tip="Standard stage render resolution"><span>1×</span></label>
        <label><input type="radio" name="v3-exp-res" value="2" checked data-tip="High resolution stage render"><span>2×</span></label>
        <label><input type="radio" name="v3-exp-res" value="4" data-tip="Print resolution stage render"><span>4×</span></label>
      </div>
      <span class="k">Figure frame</span>
      <div class="v3c-seg two" role="radiogroup" aria-label="Export frame theme">
        <label><input type="radio" name="v3-exp-bg" value="white" checked data-tip="White journal margin with black Computer Modern text"><span>Journal white</span></label>
        <label><input type="radio" name="v3-exp-bg" value="dark" data-tip="Dark cosmic margin with light Computer Modern text"><span>Dark</span></label>
      </div>
      <span class="k">Publication elements</span>
      <div class="v3s-checks">
        <label><input type="checkbox" id="v3-exp-stamp" checked data-tip="Show simulation, snapshot, ID, redshift, stellar and halo mass">Galaxy info</label>
        <label><input type="checkbox" id="v3-exp-cap" checked data-tip="Include centered figure caption below the plot">Figure caption</label>
        <label><input type="checkbox" id="v3-exp-leg" checked data-tip="Include vertical colour bar with LaTeX units">Vertical bar</label>
        <label><input type="checkbox" id="v3-exp-scale" checked data-tip="Include physical length scale bar">Scale bar</label>
        <label><input type="checkbox" id="v3-exp-lines" data-tip="Include sightlines and sightline legend">Sightlines</label>
      </div>
      <div class="v3s-dl">
        <button type="button" class="v3c-btn pri" id="v3-dl-pdf" data-tip="Download vector publication PDF with Computer Modern axes">Publication PDF</button>
        <button type="button" class="v3c-btn" id="v3-dl-png" data-tip="Download 400 dpi publication figure PNG">400 dpi PNG</button>
        <button type="button" class="v3c-btn" id="v3-dl-html" data-tip="Download offline interactive HTML sightline figure card">Interactive HTML</button>
      </div>
    </div>`;
  const escH = t => String(t).replace(/[&<>"]/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;"})[c]);
  /* tips: one line per field button; speciesUnits() adds what is drawn and its unit, a disabled button gives the reason */
  const GAS_TIP = {nH: "Hydrogen number density nH", T: "Gas temperature, nH-weighted", Z: "Gas metallicity, nH-weighted"};
  const GAS_COL = {nH: "Hydrogen column density N_H", T: "nH-weighted mean temperature along each ray", Z: "nH-weighted mean metallicity along each ray"};
  const TEMET_TIP = {Pth: "Thermal pressure Pth / kB from nH and T",
    K: "Adiabatic entropy K from T and electron density",
    EM: "X-ray and cooling emission measure nH^2 T^(1/2)",
    tcool: "Radiative cooling time from Wiersma cooling curve",
    Mach: "Thermal Mach number |v| divided by sound speed"};
  const TEMET_COL = {Pth: "nH-weighted mean thermal pressure along each ray",
    K: "nH-weighted mean adiabatic entropy along each ray",
    EM: "Projected X-ray and cooling emission measure along each ray",
    tcool: "nH-weighted mean radiative cooling time along each ray",
    Mach: "nH-weighted mean thermal Mach number along each ray"};
  const VEL_TIP = {vlos: "Velocity along the camera ray; positive recedes from you",
    vr: "Radial velocity about the galaxy centre; positive is outflow",
    vphi: "Rotation about the disk normal; positive co-rotates with the disk",
    vmag: "Speed of the mean gas velocity in each voxel",
    sigmalos: "Velocity spread between voxels along the ray, no thermal motion"};
  const MM_TIP = {Bmag: "Magnetic field magnitude |B| in microgauss",
    PlasmaBeta: "Thermal-to-magnetic pressure ratio β = Pth / PB",
    ComptonY: "Thermal Sunyaev-Zel'dovich Compton-y rate dy/dl",
    Ksz: "Kinetic Sunyaev-Zel'dovich electron momentum density n_e v_los",
    H2: "Molecular hydrogen number density n_H2 via Blitz & Rosolowsky (2006) pressure partitioning",
    SFR: "Star formation rate volume density SFR/V in Msun yr^-1 kpc^-3"};
  const fieldTip = (x, m, u) => { if (!x.available) return x.reason || "not available";
    if (x.group === "vel") return VEL_TIP[x.key] || x.long;
    if (x.group === "mm" || x.group === "ism") { const base = MM_TIP[x.key] || x.long; return u ? `${base}, ${pretty(u)}` : base; }
    if (x.group === "temet") {
      if (!u) return TEMET_TIP[x.key] || x.long;
      const nm = m === "integral" ? (TEMET_COL[x.key] || x.long) : m === "emission" ? `${x.spoken} surface brightness` : (TEMET_TIP[x.key] || x.long);
      return u ? `${nm}, ${pretty(u)}` : nm; }
    const gas = x.group === "gas";
    if (!u) return gas ? GAS_TIP[x.key] || x.long : `${x.label} ions`;
    const name = m === "integral" ? (gas ? GAS_COL[x.key] || x.long : `${x.label} column density`)
      : m === "emission" ? (gas ? `${x.label} surface brightness` : `${x.label} emission surface brightness`)
      : (gas ? GAS_TIP[x.key] || x.long : `${x.label} number density`);
    return `${name}, ${pretty(u)}`; };
  const radio = (x, name) => `<label${x.group === "ion" ? ` class="v3c-ion" style="--ic:${x.color};--icd:${x.color_dark}"` : ""}>` +
    `<input type="radio" name="${name}" value="${x.key}" data-testid="v3-species-${x.key}"${x.available ? "" : " disabled"} aria-label="${escH(x.spoken || x.label)}" data-tip="${escH(fieldTip(x))}">` +
    `<span>${x.group === "ion" ? "<i></i>" : ""}${x.group === "vel" || x.group === "temet" || x.group === "mm" || x.group === "ism" ? x.html : escH(x.label)}</span></label>`;   // vel/temet/mm/ism html: our own constant (vizdata)
  const ctlBox = document.createElement("div"); ctlBox.className = "v3c"; ctlBox.id = "v3-ctl"; ctlBox.setAttribute("role", "group"); ctlBox.setAttribute("aria-label", "3D view settings");
  /* ux/3d-layout: fixed card places. Column A holds Field, View, Layers; column B holds Mode, Transfer function, Pick ray, so
     what opens with Volume sits below the clicked button. The page lays the columns out (page.css); data-tab names each
     card's tab in the one-column tab layouts, whose strip (.v3c-tabbar) stays hidden elsewhere and in fullscreen */
  const TABS = [["field", "Field"], ["view", "View"], ["layers", "Layers"], ["pick", "Pick"]];
  ctlBox.dataset.tab = "field";
  /* phone sheet (page.css <= 820 px): .v3c-head is its drag handle (app.js), with the Done button; hidden elsewhere */
  ctlBox.innerHTML = `<div class="v3c-head"><button type="button" class="grab" aria-label="Resize the 3D settings" data-tip="Drag or tap to resize the 3D settings sheet"></button><span class="gl">3D settings</span>
      <button type="button" class="v3c-btn v3c-done" data-tip="Close the 3D settings">Done</button></div>
    <div class="v3c-tabbar"><div class="v3c-seg v3c-tabs" role="radiogroup" aria-label="Settings group">${TABS.map(([k, t], i) =>
      `<label><input type="radio" name="v3-tab" value="${k}" data-tab="${k}" data-tip="Show ${t.toLowerCase()} controls"${i ? "" : " checked"}><span>${t}</span></label>`).join("")}</div></div>
    <div class="v3c-body"><div class="v3c-col" data-col="a"><section class="v3c-card" data-group="field" data-tab="field"><h2>Field</h2>
      <div id="v3-species" role="radiogroup" aria-label="Field"><span class="k">Gas</span><div class="v3c-seg">${SPEC.filter(x => x.group === "gas").map(x => radio(x, "v3-species")).join("")}</div>
        <span class="k">Ions</span><div class="v3c-ions">${SPEC.filter(x => x.group === "ion").map(x => radio(x, "v3-species")).join("")}</div>
        <span class="k">TEMET</span><div class="v3c-seg vel">${SPEC.filter(x => x.group === "temet").map(x => radio(x, "v3-species")).join("")}</div>${MM_SPEC.length ? `
        <span class="k">Multi-Messenger</span><div class="v3c-seg mm">${MM_SPEC.map(x => radio(x, "v3-species")).join("")}</div>` : ""}${ISM_SPEC.length ? `
        <span class="k">Molecular &amp; SFR</span><div class="v3c-seg two">${ISM_SPEC.map(x => radio(x, "v3-species")).join("")}</div>` : ""}
        <span class="k">Velocity</span><div class="v3c-seg vel">${SPEC.filter(x => x.group === "vel").map(x => radio(x, "v3-species")).join("")}</div></div>
      <div class="v3c-row" id="v3-lo-row"><label for="v3-lo">low</label><input id="v3-lo" type="range" step="0.1" data-tip="Bottom of the colour scale, log10 of the field"><output id="v3-lo-o" for="v3-lo"></output></div>
      <div class="v3c-row" id="v3-hi-row"><label for="v3-hi">high</label><input id="v3-hi" type="range" step="0.1" data-tip="Top of the colour scale, log10 of the field"><output id="v3-hi-o" for="v3-hi"></output></div>
      <div class="v3c-row v3c-range-row" id="v3-range-row"><span class="lab">range</span><div class="v3c-range-btns"><button type="button" class="v3c-btn" id="v3-range-auto" data-v3d-range-auto aria-pressed="false" data-tip="Auto-range colour scale from active scalar volume percentiles">Auto</button><button type="button" class="v3c-btn" id="v3-range-sigmaclip" data-v3d-range-sigmaclip aria-pressed="false" data-tip="Iterative 3-sigma clipped colour scale bounds">3σ Clip</button><button type="button" class="v3c-btn" id="v3-range-smooth" data-v3d-range-smooth aria-pressed="false" data-tip="Smooth EMA auto-range (instantly snaps when active field changes)">Smooth</button></div></div>
      <div class="v3c-row" id="v3-vw-row" hidden><label for="v3-vw">window</label><input id="v3-vw" type="range" step="10" data-tip="Velocity range of the colour scale, km/s; beyond it colours saturate"><output id="v3-vw-o" for="v3-vw"></output></div>
      <div class="v3c-row" id="v3-weight-row" hidden><label for="v3-weight">weight</label><select id="v3-weight" data-tip="Density that weights the velocities: all gas or one ion"></select></div>
      <div class="v3c-row" id="v3-cmap-row"><label for="v3-cmap">colours</label><select id="v3-cmap" data-tip="Colour map of the field"></select></div></section>
    <section class="v3c-card" data-group="view" data-tab="view"><h2>View</h2>
      <div class="v3c-btns presets"><button type="button" class="v3c-btn" data-p="face-on" data-tip="Look down the disk normal (F)">Face-on</button><button type="button" class="v3c-btn" data-p="edge-on" data-tip="Look at the disk from its side (E)">Edge-on</button>
        <button type="button" class="v3c-btn" data-p="sightline" data-tip="Look along the selected sightline, as its spectrum sees it (A)">Along ray</button><button type="button" class="v3c-btn" data-p="reset" data-tip="Default camera view (R)">Reset</button></div>
      <div class="v3c-row v3c-speed"><label for="v3-orbit-axis">orbit axis</label><select id="v3-orbit-axis" data-testid="v3-orbit-axis" data-tip="Axis the orbit turns around"><option value="auto">auto</option><option value="spin">rotation axis</option><option value="major">major axis</option><option value="minor">minor axis</option></select></div>
      <div class="v3c-row v3c-speed"><label for="v3-orbit-speed">orbit speed</label><input id="v3-orbit-speed" data-testid="v3-orbit-speed" type="range" min="0" max="45" step="1" value="20" data-tip="How fast the orbit turns (degrees per second)"><output id="v3-orbit-speed-o">20°/s</output></div>
      <div class="v3c-row v3c-proj-row" id="v3-proj-row"><span class="lab">camera</span><div class="v3c-proj-btns"><button type="button" class="v3c-btn" id="v3-proj-persp" data-v3d-proj="persp" aria-pressed="true" data-tip="Perspective camera projection">Persp</button><button type="button" class="v3c-btn" id="v3-proj-ortho" data-v3d-proj="ortho" aria-pressed="false" data-tip="Zero-parallax orthographic camera projection">Ortho</button></div></div>
      <div class="v3c-row" id="v3-fov-row"><label for="v3-fov">FOV</label><input id="v3-fov" data-v3d-fov type="range" min="15" max="90" step="1" value="${FOV}" data-tip="Perspective vertical field of view (15 to 90 degrees)"><output id="v3-fov-o" for="v3-fov">${FOV}°</output></div>
      <div class="v3c-row" id="v3-depth-near-row"><label for="v3-depth-near">near</label><input id="v3-depth-near" data-v3d-depth-near type="range" min="0" max="0.99" step="0.01" value="0" data-tip="Near depth-slab clip fraction along ray (0% to 99%)"><output id="v3-depth-near-o" for="v3-depth-near">0%</output></div>
      <div class="v3c-row" id="v3-depth-far-row"><label for="v3-depth-far">far</label><input id="v3-depth-far" data-v3d-depth-far type="range" min="0.01" max="1" step="0.01" value="1" data-tip="Far depth-slab clip fraction along ray (1% to 100%)"><output id="v3-depth-far-o" for="v3-depth-far">100%</output></div>
      <div class="v3c-pair"><button type="button" class="v3c-btn v3c-wide" id="v3-fs" aria-pressed="false" data-tip="Fill the screen with the 3D view (Shift+F)"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4"/></svg><span>Fullscreen</span></button>
      ${(t => `<button type="button" class="v3c-btn v3c-wide" id="v3-head" data-testid="v3-head" aria-pressed="false" data-tip="${t ? "Head, hands or tilt." : "Head steers, hands act."} Your camera video stays on your device."><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.5 8.5V3.6a1.1 1.1 0 0 1 2.2 0V7.5M7.7 7V2.6a1.1 1.1 0 0 1 2.2 0V7.3M9.9 7.3V3.6a1.1 1.1 0 0 1 2.2 0v5.6c0 3-1.9 5.3-4.6 5.3-2 0-3.1-1-4.2-2.7L2 9.4a1.1 1.1 0 0 1 1.8-1.2l1.7 1.7"/></svg><span>Hands-free</span></button>`)(matchMedia("(pointer: coarse)").matches && !matchMedia("(any-pointer: fine)").matches)}</div>
      <div class="v3c-pair v3c-save-row"><button type="button" class="v3c-btn v3c-wide" id="v3-save-open" aria-haspopup="dialog" aria-controls="v3-save-pop" aria-expanded="false" data-tip="Save publication PNG, vector SVG or PDF, or HTML snapshot"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.2v7.6M4.8 6.8 8 10l3.2-3.2M2.8 13.2h10.4"/></svg><span>Save view</span></button>
      <button type="button" class="v3c-btn v3c-wide" id="v3-copy-link" data-tip="Copy a link to this exact 3D camera view"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M6.6 9.4 9.4 6.6"/><path d="M7.4 4.6 8.6 3.4a2.6 2.6 0 0 1 3.7 3.7l-1.2 1.2M8.6 11.4l-1.2 1.2a2.6 2.6 0 0 1-3.7-3.7l1.2-1.2"/></svg><span>Copy link</span></button></div>
      <div class="v3c-row v3c-pvrow" id="v3-pv-row"><span class="lab">centre</span><div class="v3c-btns v3c-pvb"><button type="button" class="v3c-btn" id="v3-pv-gal" aria-pressed="true" data-tip="Orbit about the galaxy centre (C); double-click elsewhere to move">galaxy</button><button type="button" class="v3c-btn" id="v3-pv-ray" aria-pressed="false" data-tip="Orbit about the selected sightline's closest point">ray</button></div></div>
      <details id="v3-pv-more"><summary data-tip="Type an orbit centre in kpc, galaxy box axes">kpc</summary><form class="v3tf-g v3c-pvxyz" id="v3-pv-form"><input id="v3-pv-x" type="number" step="1" min="-400" max="400" aria-label="centre x, kpc" placeholder="x" data-tip="x in kpc from the galaxy centre"><input id="v3-pv-y" type="number" step="1" min="-400" max="400" aria-label="centre y, kpc" placeholder="y" data-tip="y in kpc from the galaxy centre"><input id="v3-pv-z" type="number" step="1" min="-400" max="400" aria-label="centre z, kpc" placeholder="z" data-tip="z in kpc from the galaxy centre"><button type="submit" class="v3c-btn" data-tip="Move the orbit centre there">go</button></form></details></section>
    <section class="v3c-card" data-group="layers" data-tab="layers"><h2>Layers</h2>
      <div class="v3c-row"><label for="v3-gasmix">gas</label><input id="v3-gasmix" type="range" min="0" max="1" step="0.05" data-tip="Strength of the gas layer; 0 hides it"><output id="v3-gasmix-o" for="v3-gasmix"></output></div>
      <div class="v3c-row"><label class="lab"><input type="checkbox" id="v3-stars" data-tip="Starlight as a g, r, i colour composite, asinh stretched">stars</label><input id="v3-starmix" type="range" min="0" max="1" step="0.05" aria-label="star layer" data-tip="Strength of the star layer"><output id="v3-starmix-o" for="v3-starmix"></output></div>
      <div class="v3c-row"><label class="lab"><input type="checkbox" id="v3-dust" checked data-tip="Attenuate starlight through cold dust lanes along the ray">dust lanes</label></div>
      <div class="v3c-row"><label for="v3-dust-law">dust law</label><select id="v3-dust-law" data-tip="Dust radiative transfer law: SKIRT, Temet MW, Calzetti, CCM89, or Pei"><option value="skirt">SKIRT (THEMIS + HG)</option><option value="temet">Temet MW (Cardelli+89)</option><option value="calzetti">Calzetti+00 starburst</option><option value="cardelli">Milky Way (CCM89)</option><option value="pei">FIRE Studio (Pei+92)</option></select></div>
      <details><summary>star brightness</summary><div class="v3c-row"><label for="v3-mu0">μ₀ base</label><input id="v3-mu0" type="range" min="17" max="26" step="0.1" data-tip="Asinh stretch level, mag/arcsec²; higher shows fainter starlight"><output id="v3-mu0-o" for="v3-mu0"></output></div></details>
      <div class="v3c-row"><label for="v3-lines">lines</label><select id="v3-lines" data-tip="Which sightlines to draw in 3D"><option value="selected">selected only</option><option value="showcase">highlights + your rays</option><option value="all">all</option><option value="none" selected>none</option></select></div>
      <div class="v3c-sw"><label><input type="checkbox" id="v3-guides" data-tip="Draw the R200c ring and the disk normal">guides</label><label><input type="checkbox" id="v3-scale" checked data-tip="Show a length scale in kpc">scale bar</label><label id="v3-hz-wrap" hidden><input type="checkbox" id="v3-hz" checked data-tip="Compute zoomed-in regions from the native simulation cells">native detail on zoom</label></div></section></div>
    <div class="v3c-col" data-col="b"><section class="v3c-card" data-group="mode" data-tab="view"><h2>Mode</h2>
      <div id="v3-mode" class="v3c-seg" role="radiogroup" aria-label="Render mode"><label><input type="radio" name="v3-mode" value="integral" data-testid="v3-mode-integral" data-tip="Projected map: column or weighted mean along each ray"><span>integral</span></label>
        <label><input type="radio" name="v3-mode" value="emission" data-testid="v3-mode-emission" data-tip="CLOUDY c17.03 line emission surface brightness along each ray"><span>emission</span></label>
        <label><input type="radio" name="v3-mode" value="volume" data-testid="v3-mode-volume" data-tip="Ray-marched emission and absorption through a transfer function"><span>volume</span></label></div>
      <div class="v3c-row" id="v3-emis-row" hidden><label for="v3-emis-line">line</label><select id="v3-emis-line" data-testid="v3-emis-line" data-tip="CLOUDY c17.03 emission line for surface brightness map">${CLOUDY_LINES.map(l => `<option value="${l.id}">${escH(l.label)} (${l.band})</option>`).join("")}</select></div>
      <div class="v3c-row"><label for="v3-op">opacity</label><input id="v3-op" type="range" min="0" max="1" step="0.01" data-tip="Overall opacity of the volume rendering; volume mode only"><output id="v3-op-o" for="v3-op"></output></div></section>
    <section class="v3c-card" data-group="pick" data-tab="pick"><h2>Pick ray</h2><div class="v3c-pick"></div></section></div></div>
    <div class="v3c-lod" id="v3-lod" aria-hidden="true"></div>`;
  const liquidSegHandles = [];
  ctlBox.querySelectorAll(".v3c-seg").forEach(g => { const h = initLiquidSeg(g); if (h) liquidSegHandles.push(h); });
  el.querySelectorAll(".v3c-seg").forEach(g => { const h = initLiquidSeg(g); if (h) liquidSegHandles.push(h); });
  const q = s => el.querySelector(s) || ctlBox.querySelector(s), canvas = q("canvas"), stage = q(".v3d-stage"), msgEl = q(".v3d-msg");
  /* tune1 F1: the page's range style fills the track up to --pc; keep it at each slider's value (set from code and on input) */
  const fillRanges = () => { for (const i of ctlBox.querySelectorAll('input[type=range]')) { const a = i.min === "" ? 0 : +i.min, b = i.max === "" ? 100 : +i.max;
    i.style.setProperty("--pc", (b > a ? Math.min(100, Math.max(0, (+i.value - a) / (b - a) * 100)) : 0).toFixed(2) + "%"); } };
  ctlBox.addEventListener("input", ev => { if (ev.target.type === "range") fillRanges(); });
  const markSpecies = k => { for (const i of ctlBox.querySelectorAll('input[name="v3-species"]')) i.checked = i.value === k; };
  const markMode = m => { for (const i of ctlBox.querySelectorAll('input[name="v3-mode"]')) i.checked = i.value === m; };
  /* tf3d: the Transfer function card (tfeditor.js) follows the Mode card; shown in volume mode for the scalar fields */
  const tfEd = createTfEditor({onChange: (st, info) => onTfEdit(st, info)});
  ctlBox.querySelector('[data-group="mode"]').after(tfEd.el);
  /* always in place (no reflow when the mode changes): inert and dimmed outside volume mode, with a small hint */
  tfEd.el.hidden = false; tfEd.el.inert = true; tfEd.el.dataset.tab = "view"; tfEd.el.classList.add("v3c-off");
  tfEd.el.querySelector("h2").insertAdjacentHTML("beforeend", '<span class="v3c-hint" aria-hidden="true">volume</span>');
  ctlBox.querySelector(".v3c-tabs").addEventListener("change", ev => { ctlBox.dataset.tab = ev.target.value; });
  ctlBox.querySelector(".v3c-done").addEventListener("click", () => document.getElementById("controls-open")?.click());
  let docked = null, spinRaf = 0, fullHost = null, thumbHost = null;   // Phase 3 docking state (see "docking" below)
  /* stage message; `transient` ones (a hint about the current selection or preset) are cleared by the next selection or preset */
  /* fix-ui FE-11: the stage message is not a live region (download progress rewrites it 5× a second); state changes are
     announced through #v3-live instead, deduplicated and at most one every 2 s. FE-05: progress messages are tagged
     (data-prog) so a superseded load can clear its own "loading …" text */
  const liveEl = q("#v3-live"); let liveT = 0, liveNext = null, liveAt = 0;
  function announce(t) { if (!t || t === liveEl.textContent && !liveNext) return; liveNext = t; if (liveT) return;
    const go = () => { liveT = 0; if (liveNext && liveNext !== liveEl.textContent) liveEl.textContent = liveNext; liveNext = null; liveAt = performance.now(); };
    const wait = Math.max(0, 2000 - (performance.now() - liveAt)); if (wait) liveT = setTimeout(go, wait); else go(); }
  const say = (t, bad, transient = false, small = "", prog = false) => { msgEl.textContent = t || ""; if (small) { const s = document.createElement("small"); s.textContent = small; msgEl.appendChild(s); }
    const fullTip = t ? (small ? `${t} — ${small}` : t) : "";
    if (fullTip) { msgEl.dataset.tip = fullTip; } else { delete msgEl.dataset.tip; }
    msgEl.className = "v3d-ov v3d-msg" + (bad ? " bad" : ""); msgEl.dataset.transient = t && transient ? "1" : ""; msgEl.dataset.prog = t && prog ? "1" : "";
    if (t && !prog) announce(t);
    /* final: while an error stands on a stage with no gas data, the sightlines are not drawn (they crossed the message) */
    const nd = !!(t && bad && !species); if (nd !== noDataMsg) { noDataMsg = nd; try { refreshLines(); } catch { /* lines not set up yet */ } } };
  let noDataMsg = false;
  const clearProg = () => { if (msgEl.dataset.prog) say(""); };
  const clearTransient = () => { if (msgEl.dataset.transient) say(""); };
  const NO_ENDPOINTS = id => `${id} has no stored endpoints, so it cannot be drawn in 3D.`;

  /* ---- renderer, camera, controls ---- */
  /* fix-ui FE-09: MSAA only on low-DPR screens (the volume is drawn into accRT and blitted, so MSAA helps only the lines,
     and on a DPR ≥ 1.5 screen its multisampled backbuffer is large while the aliasing is hardly visible); the pixel ratio
     is re-read on resize / DPR change, and exact frames drop to exactPR when they measure slower than EXACT_MS */
  const AA = (devicePixelRatio || 1) < 1.5;
  const renderer = new T.WebGLRenderer({canvas, antialias: AA, alpha: false, preserveDrawingBuffer: true, powerPreference: "high-performance"});
  renderer.outputColorSpace = T.LinearSRGBColorSpace; renderer.setClearColor(new T.Color(BG), 1);
  const gl0 = renderer.getContext?.(), dbg0 = gl0?.getExtension?.("WEBGL_debug_renderer_info");
  const isSoftGL = /SwiftShader|llvmpipe|softpipe|lavapipe|Software|Basic Render Driver/i.test(String((dbg0 ? gl0.getParameter(dbg0.UNMASKED_RENDERER_WEBGL) : gl0?.getParameter?.(gl0.RENDERER)) || ""));
  try { if (window.parent !== window) window.parent.postMessage({type: "cgs:gpu-tier", tier: pageTier() || (mobile ? "mid" : "high"), why: tierWhy(), mobile, softGL: isSoftGL, dpr: devicePixelRatio || 1,
    renderer: String((dbg0 ? gl0.getParameter(dbg0.UNMASKED_RENDERER_WEBGL) : gl0?.getParameter?.(gl0.RENDERER)) || "")}, "*"); } catch { /* no parent */ }
  /* the page's CSS zoom on <html> (112 % on large screens) stretches the canvas: render that many more pixels so the 3D view
     stays sharp; desktop allows native HiDPI up to 2.0 (phones 1.0) so embedded zoom:1 viewports match full Retina crispness */
  const cssZoom = () => parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
  let prCap = Infinity;
  const baseMaxRung = lowTier ? 1 : MOVING_LADDER.length - 1;
  const adaptiveCtl = createAdaptiveQualityController({baseMaxRung});
  const calcPR = () => {
    const base = Math.min(prCap, Math.min(devicePixelRatio || 1, isSoftGL ? 0.5 : lowTier ? 0.75 : RQ === "full" ? 2.0 : mobile ? 1.0 : 2.0) * (isSoftGL ? 1 : cssZoom()));
    const dprCap = adaptiveCtl.getDprCap();
    return dprCap !== null ? Math.min(base, dprCap) : base;
  };
  let PR = calcPR(), exactPR = PR, accMax = isSoftGL ? 1 : 8;
  const movGov = createMovingGovernor({start: lowTier ? 0 : mobile ? 2 : 3, max: baseMaxRung});
  let movingPR = Math.min(PR * movGov.rung.scale, exactPR), movingSpv = movGov.rung.spv, movingShade = movGov.rung.shade;
  const EXACT_MS = 140;
  const CAL_EXACT_PX = 3.2e6;
  renderer.setPixelRatio(PR);
  let GAS_L = ["L0", "L1", "L2", "L3", "L4"].filter(L => manifest?.levels?.[L]); if (!GAS_L.length) GAS_L = GAS_L_DEF;
  let STAR_L = ["S0", "S1", "S2", "S3", "S4"].filter(L => manifest?.levels?.[L]); if (!STAR_L.length) STAR_L = STAR_L_DEF;
  const H0 = manifest?.levels?.L0?.half_kpc ?? (Number.isFinite(app?.halfKpc) && app.halfKpc > 0 ? app.halfKpc : 400);
  const boxScale = H0 / 400;
  const finestHalf = Math.min(...["L0", "L1", "L2", "L3", "L4"].map(L => manifest?.levels?.[L]?.half_kpc ?? ({L0: 400, L1: 100, L2: 25, L3: 6.25, L4: 1.5}[L] * boxScale)).filter(x => Number.isFinite(x) && x > 0), H0);
  const camNear = H0 === 400 ? (manifest?.levels?.L3 ? 0.05 : 0.5) : Math.max(1e-7, 1e-4 * finestHalf);
  const camFar = H0 === 400 ? 20000 : Math.max(50 * H0, 20000);
  const scene = new T.Scene(), volScene = new T.Scene();
  const perspCam = new T.PerspectiveCamera(FOV, 1, camNear, camFar);
  const orthoCam = new T.OrthographicCamera(-100, 100, 100, -100, -camFar, camFar);
  let camera = perspCam, projMode = "persp", curFov = FOV, depthBounds = [0, 1];
  const controls = new OrbitControls(camera, canvas); controls.enableDamping = false;
  controls.minDistance = H0 === 400 ? (manifest?.levels?.L4 ? 0.4 : manifest?.levels?.L3 ? 1.5 : 15) : Math.max(1e-4, 0.25 * finestHalf);
  controls.maxDistance = H0 === 400 ? 5600 : 14 * H0;
  controls.minPolarAngle = 0.02; controls.maxPolarAngle = Math.PI - 0.02;
  controls.minZoom = 0.05; controls.maxZoom = 200;
  controls.zoomSpeed = 1.2; controls.keys = {};
  const syncPerspectiveNearPlane = () => {
    const dist = Math.max(1e-4, perspCam.position.distanceTo(controls.target));
    const farLimit = Math.max(1e-4, (perspCam.far || 20000) * 1e-4);
    const nextNear = Math.min(camNear, Math.max(1e-4, Math.min(farLimit, dist * 1e-3)));
    if (Math.abs(perspCam.near - nextNear) > Math.max(1e-6, nextNear * 0.05)) {
      perspCam.near = nextNear;
      perspCam.updateProjectionMatrix();
    }
  };
  const nCube = manifest ? (manifest.levels.L1?.n || manifest.levels.L0?.n || 256) : 256;
  /* Wavelength-dependent A_lambda/A_V at SDSS (i, r, g) = (0.748, 0.617, 0.469) um; pinned to ui/src/data/catalog.ts (#1604):
     - skirt:    Jones+17 (A&A 602, A46) / Camps & Baes 2020 THEMIS 3-band WebGL effective approx + HG scattering
     - temet:    Cardelli+89 (ApJ 345, 245, R_V=3.1) via Schlegel+98 (ApJ 500, 525, Table 6) + HG scattering
     - calzetti: Calzetti+00 (ApJ 533, 682, Eq. 4, R_V=4.05); effective attenuation curve (scat=0 avoids double-counting)
     - cardelli: Cardelli+89 (R_V=3.1) via Schlegel+98 Table 6 (pure extinction, scat=0)
     - pei:      Pei (1992, ApJ 395, 130, Eq. 20 & Table 4 MW, R_V=3.08), xi(lambda)/xi(0.55 um) */
  const DUST_LAWS = {
    skirt:    {vec: [0.58, 0.78, 1.15], scat: 0.45, label: "SKIRT (THEMIS + HG scattering)"},
    temet:    {vec: [0.673, 0.887, 1.224], scat: 0.25, label: "Temet MW (Cardelli+89 + scattering)"},
    calzetti: {vec: [0.694, 0.880, 1.176], scat: 0.00, label: "Calzetti+00 starburst"},
    cardelli: {vec: [0.673, 0.887, 1.224], scat: 0.00, label: "Cardelli+89 Milky Way"},
    pei:      {vec: [0.658, 0.863, 1.202], scat: 0.00, label: "FIRE Studio (Pei+92)"}
  };
  const RM = makeMaterial(T, {n: nCube}), U = RM.uniforms;
  RM.uniforms.uEmisOffset = {value: cloudySbOffset(0)};
  RM.uniforms.uDust = {value: 1.0};
  /* #1436: 1 once the object's star cubes carry deposited dust (any level, or a cgs-core stars_gri vizpack, which never
     writes the a = 255 sentinel). A level without dust codes means "no dust there": like the IGM and ISM viewers, dustDiskKv
     draws no analytic disk for objects without deposited dust (a fixed 22 kpc sheet is not a measurement) */
  RM.uniforms.uDustObj = {value: String(manifest?.generator?.stars || "").startsWith("cgs-core.stars_gri") ? 1 : 0};
  RM.uniforms.uDustVec = {value: new T.Vector3(...DUST_LAWS.skirt.vec)};
  RM.uniforms.uDustScat = {value: DUST_LAWS.skirt.scat};
  RM.uniforms.uStarCrisp = {value: 1.0};
  RM.uniforms.uStarBloom = {value: 0.0};
  RM.uniforms.uGasIsNH = {value: 1};
  RM.uniforms.uL1Half = {value: 100};
  /* every shader patch target must exist, or a patch would be dropped silently */
  const mustHave = t => { if (!RM.material.fragmentShader.includes(t)) throw new Error(`raymarch.js patch target missing: ${t}`); return t; };
  RM.material.fragmentShader = strictPatch(applyEmissionMode(RM.material.fragmentShader))
    .replace("in vec3 vPos;", "uniform float uDust, uDustScat, uStarCrisp, uStarBloom; uniform int uGasIsNH; uniform vec3 uDustVec; uniform int uDustObj; in vec3 vPos;")
    .replace(`vec3 gradAt(vec3 p, int l) {
  vec3 t = p / (2.0 * hl(l)) + 0.5; float e = 1.0 / uN, s = 0.5 * (uGasRange.y - uGasRange.x) / 254.0;
  s *= uL1Half / hl(l);
  return s * vec3(qAt(t + vec3(e, 0.0, 0.0), l) - qAt(t - vec3(e, 0.0, 0.0), l), qAt(t + vec3(0.0, e, 0.0), l) - qAt(t - vec3(0.0, e, 0.0), l),
                  qAt(t + vec3(0.0, 0.0, e), l) - qAt(t - vec3(0.0, 0.0, e), l)); }`,
      `vec3 gradAt(vec3 p, int l) {
  if (l == 0 && length(p) + 2.5 * hl(0) / uN > uMask0) return vec3(0.0);
  vec3 t = p / (2.0 * hl(l)) + 0.5; float e = 1.0 / uN, s = 0.5 * (uGasRange.y - uGasRange.x) / 254.0;
  s *= uL1Half / hl(l);
  float qxp = qAt(t + vec3(e, 0.0, 0.0), l), qxm = qAt(t - vec3(e, 0.0, 0.0), l);
  float qyp = qAt(t + vec3(0.0, e, 0.0), l), qym = qAt(t - vec3(0.0, e, 0.0), l);
  float qzp = qAt(t + vec3(0.0, 0.0, e), l), qzm = qAt(t - vec3(0.0, 0.0, e), l);
  if (min(min(min(qxp, qxm), min(qyp, qym)), min(qzp, qzm)) < 1.0) return vec3(0.0);
  return s * vec3(qxp - qxm, qyp - qym, qzp - qzm); }`)
    .replace("float fp = uPxAng * max(length(pm - o), 1.0), mg = 1.0, mw = 1.0, ms = 1.0;",
      "float fp = uPxAng * max(length(o), 1.0), mg = 1.0, mw = 1.0, ms = 1.0;")
    .replace("vec3 starAt(vec3 p, int l) {", `float decDust(float q) { return q < 0.5 || q >= 254.5 ? 0.0 : exp2(LOG2_10 * (-4.5 + (q - 1.0) * 6.0 / 253.0)); }
float exactDust(sampler3D s, vec3 p, float h) {
  vec3 g = (p / (2.0 * h) + 0.5) * uN - 0.5, i0 = floor(g), f = g - i0; ivec3 b = ivec3(i0), hi = ivec3(int(uN) - 1); float v = 0.0; bool hasSentinel = false;
  for (int c = 0; c < 8; c++) { ivec3 o = ivec3(c & 1, (c >> 1) & 1, (c >> 2) & 1); vec3 w = mix(1.0 - f, f, vec3(o));
    float q = floor(texelFetch(s, clamp(b + o, ivec3(0), hi), 0).a * 255.0 + 0.5);
    if (q >= 254.5) hasSentinel = true;
    v += w.x * w.y * w.z * decDust(q); }
  return hasSentinel ? -1.0 : v; }
float starDustAt(vec3 p, int l) {
  if (l == 0 && length(p) > uMask0) return 0.0;
  float h = hl(l);
  vec3 u = p / (2.0 * h) + 0.5;
  float d = 0.5 / uN;
  if (any(lessThan(u, vec3(d))) || any(greaterThan(u, vec3(1.0 - d)))) return 0.0;
  if (uExact == 1) return l == 0 ? exactDust(uStar0, p, h) : l == 1 ? exactDust(uStar1, p, h) : exactDust(uStar2, p, h);
  float sa = (l == 0 ? texture(uStar0, u).a : l == 1 ? texture(uStar1, u).a : texture(uStar2, u).a);
  if (sa * 255.0 >= 254.5) return -1.0;
  return decDust(sa * 255.0); }
float dustDiskKv(vec3 p, vec3 sv, float gv, float kvRaw) {
  if (kvRaw >= 0.0) return kvRaw;
  if (uDustObj == 1) return 0.0;
  return 0.0;
}
vec3 starAt(vec3 p, int l) {`)
    .replace(mustHave("vec3 starVal(vec3 p, int l) { vec3 v = starAt(p, l); float f = hv(uStarHave, l);\n  if (f < 0.999) { int c = pick(uStarHave, p, l); v = mix(c >= 0 ? starAt(p, c) : vec3(0.0), v, f); } return v; }"),
      `vec3 starVal(vec3 p, int l) { vec3 v = starAt(p, l); float f = hv(uStarHave, l);
  if (f < 0.999) { int c = pick(uStarHave, p, l); v = mix(c >= 0 ? starAt(p, c) : vec3(0.0), v, f); } return v; }
float starDustVal(vec3 p, int l) {
  float v = starDustAt(p, l), f = hv(uStarHave, l);
  if (f < 0.999) {
    int c = pick(uStarHave, p, l);
    float vc = c >= 0 ? starDustAt(p, c) : 0.0;
    if (v < 0.0) return vc < 0.0 ? -1.0 : vc * (1.0 - f);
    if (vc < 0.0) return v * f;
    v = mix(vc, v, f);
  }
  return v; }`)
    .replace("if (uStarKnee > 0.0 && m > uStarKnee) { float k = uStarKnee, r = 1.0 - k; c *= (k + r * (1.0 - exp(-(m - k) / r))) / m; }\n  else if (m > 1.0) c /= m;",
      "if (m > 0.70) c *= (0.70 + 0.30 * (1.0 - exp(-(m - 0.70) / 0.45))) / m;")
    .replace("vec3 sumS = vec3(0.0), C = vec3(0.0);", "vec3 sumS = vec3(0.0), sumS0 = vec3(0.0), transS = vec3(1.0), C = vec3(0.0);")
    .replace("if (ls >= 0) { vec3 sv = starVal(p, ls); if (cs >= 0) sv = mix(starVal(p, cs), sv, ms); sumS += sv * hw; }",
      `if (ls >= 0) { vec3 sv = starVal(p, ls); if (cs >= 0) sv = mix(starVal(p, cs), sv, mix(0.885, 1.0, ms));
        sumS0 += sv * hw;
        if (uDust > 0.0 && uStarHave != vec3(0.0)) {
          float sa = starDustVal(p, ls); if (cs >= 0 && sa >= 0.0) { float sc2 = starDustVal(p, cs); if (sc2 >= 0.0) sa = mix(sc2, sa, mix(0.885, 1.0, ms)); }
          float gv = lg >= 0 && uGasIsNH == 1 ? gasVal(p, lg) : (lw >= 0 ? wVal(p, lw) : 0.0);
          float kV = dustDiskKv(p, sv, gv, sa);
          if (kV > 0.0) {
            vec3 tau = uDust * kV * hw * uDustVec;
            vec3 att = exp(-tau);
            float pl = length(p);
            float cosTh = dot(pl > 1e-5 ? p / pl : vec3(0.0, 0.0, 1.0), d);
            float hg = uDustScat * 0.22 * (1.0 - 0.30) / pow(max(1.0 + 0.30 - 1.10 * cosTh, 0.15), 1.5);
            vec3 src = sv * (1.0 + min(hg, 0.35) * exp(-0.8 * tau) * vec3(0.75, 0.92, 1.18));
            vec3 dustPhi = mix((1.0 - att) / max(tau, vec3(1e-4)), 1.0 - 0.5 * tau, vec3(lessThan(tau, vec3(1e-4))));
            sumS += transS * src * hw * dustPhi;
            transS *= att;
          } else { sumS += transS * sv * hw; }
        } else { sumS += sv * hw; } }`)
    .replace("vec3 star = starOn ? uStarMix * lupton(sumS) : vec3(0.0);",
      `vec3 star0 = starOn ? uStarMix * lupton(sumS0) : vec3(0.0);
  vec3 star = starOn ? uStarMix * lupton(sumS) : vec3(0.0);`)
    .replace("if (starOn && uStarFloor > 0.0) { float s0 = max(star.r, max(star.g, star.b)); star *= smoothstep(uStarFloor, 3.0 * uStarFloor, s0); }",
      `if (starOn && uStarFloor > 0.0) { float s0 = max(star.r, max(star.g, star.b)); star *= smoothstep(uStarFloor, 3.0 * uStarFloor, s0); }
  if (starOn && uStarCrisp != 1.0) {
    float sMax = max(star.r, max(star.g, star.b));
    float crispGain = clamp(uStarCrisp, 0.2, 2.5);
    if (sMax > 1e-4) {
      float lift = pow(clamp(sMax, 0.0, 1.0), mix(1.0, 0.82, clamp(crispGain - 1.0, -0.5, 1.0)));
      star = clamp(star * (lift / sMax), 0.0, 1.0);
    }
  }
  if (starOn && uStarBloom > 0.0) {
    vec3 hi = max(star - vec3(0.52), vec3(0.0));
    star = min(vec3(1.0), star + pow(hi, vec3(1.5)) * (0.45 * uStarBloom));
  }`)
    .replace("float sm = max(star.r, max(star.g, star.b)), occ = uStarOcc * smoothstep(uOccRange.x, uOccRange.y, sm);",
      "float sm = max(star.r, max(star.g, star.b)), sm0raw = max(star0.r, max(star0.g, star0.b)), sm0 = sm0raw, occ = uStarOcc * smoothstep(uOccRange.x, uOccRange.y, max(sm, sm0)), s0Tot = sumS0.r + sumS0.g + sumS0.b, rawDustT = (starOn && uDust > 0.0 && s0Tot > 1e-30) ? clamp((sumS.r + sumS.g + sumS.b) / s0Tot, 0.0, 1.0) : 1.0, dustT = rawDustT;")
    .replace("vec3 g = mix(uBg, gas, gm * (starOn ? uGasW : 1.0) * (1.0 - occ));",
      "vec3 g = lightBg ? mix(uBg, gas, gm * (starOn ? uGasW : 1.0) * (1.0 - occ)) * (starOn ? dustT : 1.0) : mix(uBg, gas, gm * (starOn ? uGasW * dustT : 1.0) * (1.0 - occ));").src;
  U.uClipMin = {value: new T.Vector3(-1, -1, -1)};
  U.uClipMax = {value: new T.Vector3(1, 1, 1)};
  RM.material.fragmentShader = strictPatch(RM.material.fragmentShader)
    .replace("uniform vec2 uDepthBounds;", "uniform vec2 uDepthBounds; uniform vec3 uClipMin, uClipMax;")
    .replace("vec2 tb = slab(o, d, uHalf.x); float t0 = max(tb.x, 0.0), t1 = tb.y;",
      `vec2 tb = slab(o, d, uHalf.x);
  vec3 cDir = mix(d, vec3(1e-12), lessThan(abs(d), vec3(1e-12)));
  vec3 cInv = 1.0 / cDir, cA = (uClipMin * uBoxHalf - o) * cInv, cB = (uClipMax * uBoxHalf - o) * cInv;
  vec3 cLo = min(cA, cB), cHi = max(cA, cB);
  float t0 = max(max(tb.x, max(max(cLo.x, cLo.y), cLo.z)), 0.0), t1 = min(tb.y, min(min(cHi.x, cHi.y), cHi.z));`).src;
  /* hybrid zoom: one RG8 detail cube (R = field, G = weight, hosted log10-u8 encoding) over the box uDetC +- uDetH. Inside
     that box each segment is marched with the detail voxel as its step and the hosted value is mixed toward the detail one
     with weight uDetHave (300 ms fade) times an edge feather. uDetHave = 0 leaves every sample exactly as before. */
  U.uDet = {value: RM.empty1}; U.uDetC = {value: new T.Vector3(0, 0, 0)}; U.uDetH = {value: 1}; U.uDetN = {value: 64}; U.uDetHave = {value: 0};
  U.uDetW = {value: 0};
  RM.material.fragmentShader = strictPatch(RM.material.fragmentShader)
    .replace("uniform sampler3D uMacro; uniform int uMacN;", "uniform sampler3D uMacro; uniform int uMacN; uniform sampler3D uDet; uniform vec3 uDetC; uniform float uDetH, uDetN, uDetHave; uniform int uDetW;")
    .replace("vec2 slab(vec3 o, vec3 d, float h) {", `float detF(vec3 p) { return uDetHave * (1.0 - smoothstep(0.85 * uDetH, uDetH, linf(p - uDetC))); }
float detAt(vec3 p, int ch, vec2 r) {
  vec3 g = ((p - uDetC) / (2.0 * uDetH) + 0.5) * uDetN - 0.5, i0 = floor(g), f = g - i0; ivec3 b = ivec3(i0), hi = ivec3(int(uDetN) - 1); float v = 0.0;
  for (int c = 0; c < 8; c++) { ivec3 o = ivec3(c & 1, (c >> 1) & 1, (c >> 2) & 1); vec3 w = mix(1.0 - f, f, vec3(o)); vec4 t = texelFetch(uDet, clamp(b + o, ivec3(0), hi), 0);
    v += w.x * w.y * w.z * dec(floor((ch == 0 ? t.r : t.g) * 255.0 + 0.5), r); }
  return v; }
vec2 slab(vec3 o, vec3 d, float h) {`)
    .replace("    int k0 = 0;\n", `    vec2 dsl = uDetHave > 0.0 && !velMode ? slab(o - uDetC, d, uDetH) : vec2(1.0, 0.0);
    float dA = clamp(dsl.x, ta, ta + tl), dB = clamp(dsl.y, dA, ta + tl); bool detSeg = dB - dA > 1e-5;
    float taS = ta, tlS = tl, hS = h; int nS = n;
    for (int sub = 0; sub < 3; sub++) {
    if (sub > 0 && !detSeg) break;
    bool inDet = detSeg && sub == 1;
    float ta = detSeg ? (sub == 0 ? taS : sub == 1 ? dA : dB) : taS, tl = detSeg ? (sub == 0 ? dA - taS : sub == 1 ? dB - dA : taS + tlS - dB) : tlS;
    if (tl <= 1e-5) continue;
    float dts = inDet ? min(dt, 2.0 * uDetH / uDetN / uSpv) : dt;
    int n = detSeg ? max(1, int(ceil(tl / dts))) : nS; float h = detSeg ? tl / float(n) : hS;
    int k0 = 0;
`)
    .replace("bool skipOk = uMacN > 0 && uMode == 1", "bool skipOk = !inDet && uMacN > 0 && uMode == 1")
    .replace("float v = gasVal(p, lg); if (cg >= 0) v = mix(gasVal(p, cg), v, mg);",
      "float v = gasVal(p, lg); if (cg >= 0) v = mix(gasVal(p, cg), v, mg); if (inDet) { float df = detF(p); if (df > 0.0) v = mix(v, detAt(p, 0, uGasRange), df); }")
    .replace("if (lw >= 0 && cw >= 0) w = mix(wVal(p, cw), w, mw);",
      "if (lw >= 0 && cw >= 0) w = mix(wVal(p, cw), w, mw); if (inDet && uDetW == 1) { float df = detF(p); if (df > 0.0) w = mix(w, detAt(p, 1, uWRange), df); }")
    .replace("  vec3 gas = vec3(0.0);\n", "  }\n  vec3 gas = vec3(0.0);\n").src;   /* closes the sub-segment loop */
  const half = lv => manifest?.levels?.[lv]?.half_kpc ?? ({L0: 400, L1: 100, L2: 25, L3: 6.25, L4: 1.5, S0: 400, S1: 100, S2: 25, S3: 6.25, S4: 1.5}[lv] * boxScale);
  const mask0 = () => {
    const m = manifest?.levels?.L0?.r_mask_kpc;
    return m === null ? 1e9 : (Number.isFinite(m) && m > 0 ? m : (half("L0") === 400 && m === undefined ? 400 : 1e9));
  };
  U.uHalf.value.set(half("L0"), half("L1"), half("L2")); U.uBoxHalf.value = half("L0"); U.uL1Half.value = half("L1"); U.uMask0.value = mask0();
  U.uBg.value.set(5 / 255, 7 / 255, 11 / 255);
  const volMesh = new T.Mesh(new T.BoxGeometry(2 * half("L0"), 2 * half("L0"), 2 * half("L0")), RM.material);
  volMesh.matrixAutoUpdate = false; volMesh.matrix.makeBasis(Xv, Yv, Lv); volMesh.updateMatrixWorld(true); volMesh.renderOrder = 0; volMesh.frustumCulled = false;
  volMesh.visible = !!manifest; volScene.add(volMesh);
  /* tune2: progressive refine. The exact frame is drawn into an accumulation target; while the view is still, up to
     ACC_N more frames with a sub-pixel raster offset and a new ray jitter are blended in as a running mean, then the
     target is copied to the canvas and the lines are drawn over it. Moving frames still go straight to the canvas. */
  const accType = renderer.extensions.has("EXT_color_buffer_float") || renderer.extensions.has("EXT_color_buffer_half_float") ? T.HalfFloatType : T.UnsignedByteType;
  const accRT = new T.WebGLRenderTarget(1, 1, {type: accType, format: T.RGBAFormat, depthBuffer: false, stencilBuffer: false,
    minFilter: T.NearestFilter, magFilter: T.NearestFilter, generateMipmaps: false});
  const moveRT = new T.WebGLRenderTarget(1, 1, {type: accType, format: T.RGBAFormat, depthBuffer: false, stencilBuffer: false,
    minFilter: T.LinearFilter, magFilter: T.LinearFilter, generateMipmaps: false});
  const blitScene = new T.Scene(), blitCam = new T.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const blitMat = new T.ShaderMaterial({
    uniforms: {
      uTex: {value: accRT.texture},
      uExposure: {value: 1.0},
      uContrast: {value: 1.0},
      uSaturation: {value: 1.0},
      uToneMode: {value: 0},
      uBloomStr: {value: 0.0},
      uBloomThr: {value: 0.72},
      uTexel: {value: new T.Vector2(1 / 512, 1 / 512)},
    },
    depthTest: false,
    depthWrite: false,
    vertexShader: `out vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
    fragmentShader: `uniform sampler2D uTex;
uniform float uExposure, uContrast, uSaturation, uBloomStr, uBloomThr;
uniform int uToneMode;
uniform vec2 uTexel;
in vec2 vUv;
out vec4 o;
vec3 acesFilm(vec3 x) {
  const float a = 2.51, b = 0.03, c = 2.43, d = 0.59, e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}
vec3 bloomTap(vec2 uv) {
  vec3 c = texture(uTex, clamp(uv, vec2(0.0), vec2(1.0))).rgb;
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  return c * smoothstep(uBloomThr, uBloomThr + 0.25, l);
}
void main() {
  vec3 col = texture(uTex, vUv).rgb;
  if (uBloomStr > 0.005) {
    vec2 t1 = uTexel * 2.5, t2 = uTexel * 5.5;
    vec3 glow = (
      bloomTap(vUv + vec2( t1.x,  0.0)) + bloomTap(vUv + vec2(-t1.x,  0.0)) +
      bloomTap(vUv + vec2( 0.0,  t1.y)) + bloomTap(vUv + vec2( 0.0, -t1.y)) +
      bloomTap(vUv + vec2( t2.x,  t2.y)) + bloomTap(vUv + vec2(-t2.x,  t2.y)) +
      bloomTap(vUv + vec2( t2.x, -t2.y)) + bloomTap(vUv + vec2(-t2.x, -t2.y))
    ) * 0.125;
    col += glow * (uBloomStr * 0.65);
  }
  col *= uExposure;
  if (uToneMode == 2) col = acesFilm(col);
  else if (uToneMode == 1) col = col / (vec3(1.0) + col);
  col = (col - 0.5) * uContrast + 0.5;
  float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
  col = mix(vec3(luma), col, uSaturation);
  o = vec4(clamp(col, 0.0, 1.0), 1.0);
}`,
    glslVersion: T.GLSL3,
  });
  const blitGeom = new T.PlaneGeometry(2, 2);
  blitScene.add(new T.Mesh(blitGeom, blitMat));
  const ACC_N = 8, SUB = Array.from({length: ACC_N}, (_, i) => i ? [((0.5 + i * 0.7548776662) % 1) - 0.5, ((0.5 + i * 0.5698402910) % 1) - 0.5] : [0, 0]);   // R2 sequence, px

  /* ---- guides: camera-facing R200c ring + L arrow (default off) ---- */
  const guides = new T.Group(); guides.visible = false; scene.add(guides);
  const ringPts = []; for (let i = 0; i <= 128; i++) { const t = i / 128 * 2 * Math.PI; ringPts.push(new T.Vector3(frame.R200c * Math.cos(t), frame.R200c * Math.sin(t), 0)); }
  /* fix-ui V5: one neutral guide colour (sand; no sightline category uses it), the ring drops to a round radius that fits
     when R200c is off-screen (the legend says which), and the arrow is shortened so its head stays in view */
  const GUIDE = 0xd9c38c;
  const ring = new T.Line(new T.BufferGeometry().setFromPoints(ringPts), new T.LineBasicMaterial({color: GUIDE, transparent: true, opacity: 0.5, depthTest: false}));
  const arrow = new T.ArrowHelper(Lv, new T.Vector3(), 150, GUIDE, 22, 11);
  arrow.children.forEach(c => { c.material.transparent = true; c.material.opacity = 0.6; c.material.depthTest = false; });
  guides.add(ring, arrow); [ring, ...arrow.children].forEach(o => (o.renderOrder = 2));

  /* ---- Render Studio 3D spatial overlays (virial wire sphere, coordinate triad, impact rings, velocity vectors) ---- */
  const studioOverlays = new T.Group(); scene.add(studioOverlays);
  const virialWireSphere = new T.LineSegments(
    new T.WireframeGeometry(new T.SphereGeometry(frame.R200c, 24, 14)),
    new T.LineBasicMaterial({color: 0xd9a441, transparent: true, opacity: 0.28, depthTest: false}),
  );
  virialWireSphere.visible = false; virialWireSphere.renderOrder = 2;
  studioOverlays.add(virialWireSphere);

  const triadGroup = new T.Group();
  const triadLen = Math.max(24, frame.R200c * 0.28);
  const triadX = new T.ArrowHelper(Xv, new T.Vector3(), triadLen, 0xf87171, triadLen * 0.18, triadLen * 0.09);
  const triadY = new T.ArrowHelper(Yv, new T.Vector3(), triadLen, 0x4ade80, triadLen * 0.18, triadLen * 0.09);
  const triadZ = new T.ArrowHelper(Lv, new T.Vector3(), triadLen, 0x60a5fa, triadLen * 0.18, triadLen * 0.09);
  [triadX, triadY, triadZ].forEach(a => { a.children.forEach(c => { c.material.transparent = true; c.material.opacity = 0.78; c.material.depthTest = false; c.renderOrder = 2; }); triadGroup.add(a); });
  triadGroup.visible = false;
  studioOverlays.add(triadGroup);

  const impactRingsGroup = new T.Group();
  for (const frac of [0.25, 0.5, 0.75, 1.0]) {
    const rKpc = frame.R200c * frac, pts = [];
    for (let i = 0; i <= 96; i++) {
      const th = (i / 96) * 2 * Math.PI;
      pts.push(new T.Vector3().addScaledVector(Xv, rKpc * Math.cos(th)).addScaledVector(Yv, rKpc * Math.sin(th)));
    }
    const rLine = new T.Line(
      new T.BufferGeometry().setFromPoints(pts),
      new T.LineBasicMaterial({color: 0x7dd3fc, transparent: true, opacity: frac === 1.0 ? 0.5 : 0.3, depthTest: false}),
    );
    rLine.renderOrder = 2;
    impactRingsGroup.add(rLine);
  }
  impactRingsGroup.visible = false;
  studioOverlays.add(impactRingsGroup);

  const velocityVectorsGroup = new T.Group();
  const vLen = Math.max(18, frame.R200c * 0.18);
  for (let i = 0; i < 8; i++) {
    const th = (i / 8) * 2 * Math.PI, r = frame.R200c * 0.36;
    const orig = new T.Vector3().addScaledVector(Xv, r * Math.cos(th)).addScaledVector(Yv, r * Math.sin(th));
    const tang = new T.Vector3().addScaledVector(Xv, -Math.sin(th)).addScaledVector(Yv, Math.cos(th)).normalize();
    const va = new T.ArrowHelper(tang, orig, vLen, 0x38bdf8, vLen * 0.28, vLen * 0.14);
    va.children.forEach(c => { c.material.transparent = true; c.material.opacity = 0.75; c.material.depthTest = false; c.renderOrder = 2; });
    velocityVectorsGroup.add(va);
  }
  for (const sign of [-1, 1]) {
    const orig = new T.Vector3().addScaledVector(Lv, sign * frame.R200c * 0.12);
    const dir = Lv.clone().multiplyScalar(sign);
    const va = new T.ArrowHelper(dir, orig, vLen * 1.45, 0xfb7185, vLen * 0.34, vLen * 0.16);
    va.children.forEach(c => { c.material.transparent = true; c.material.opacity = 0.8; c.material.depthTest = false; c.renderOrder = 2; });
    velocityVectorsGroup.add(va);
  }
  velocityVectorsGroup.visible = false;
  studioOverlays.add(velocityVectorsGroup);

  const vignetteOv = document.createElement("div");
  vignetteOv.className = "v3d-vignette-ov";
  vignetteOv.style.cssText = "position:absolute;inset:0;pointer-events:none;z-index:2;opacity:0;transition:opacity 120ms ease;";
  el.appendChild(vignetteOv);

  /* ---- sightlines: one LineSegments with per-vertex alpha ---- */
  const lineMat = new T.LineBasicMaterial({vertexColors: true, transparent: true, depthTest: false, depthWrite: false});
  const lines = new T.LineSegments(new T.BufferGeometry(), lineMat); lines.renderOrder = 3; scene.add(lines);
  let LINE_IDS = [], LINE_P = [], linesMode = "none", selId = null, nNoEnds = 0, selSuppressed = false;
  const selGroup = new T.Group(); scene.add(selGroup);
  /* tune1: the selected sightline is a fixed-width screen-space ribbon (SEL_PX CSS px) plus round end dots, not a
     world-space tube, so it never swells into a bar when it passes near the camera or through the view centre */
  /* tune3: the ribbon keeps its world position (perspective-correct varying) so each fragment knows how close its view ray
     passes to the galaxy centre (b) and whether it lies in front of or behind the centre; over the galaxy (b < r1 kpc)
     it fades to SEL_GAL.front (in front) or SEL_GAL.back (behind), so the line no longer hides the disk and bulge */
  const selU = {uRes: {value: new T.Vector2(1, 1)}, uPx: {value: SEL_PX}, uDot: {value: 7}, uCol: {value: new T.Color(0xe9eef4)}, uA: {value: SEL_ALPHA},
    uGal: {value: new T.Vector4(SEL_GAL.r0, SEL_GAL.r1, SEL_GAL.front, SEL_GAL.back)}};
  const GALF = `uniform vec4 uGal; float galFade(vec3 w) { vec3 r = w - cameraPosition; float L = length(r); if (L < 1e-6) return 1.0; vec3 d = r / L;
      float t = dot(-cameraPosition, d), b = length(cross(-cameraPosition, d)); float f = L > t ? uGal.w : uGal.z;
      return mix(f, 1.0, smoothstep(uGal.x, uGal.y, b)); }`;
  const selMat = new T.ShaderMaterial({uniforms: selU, transparent: true, depthTest: false, depthWrite: false,
    vertexShader: `attribute vec3 other; attribute float side; uniform vec2 uRes; uniform float uPx; out vec3 vW;
      void main() { mat4 M = projectionMatrix * modelViewMatrix; vec4 a = M * vec4(position, 1.0), b = M * vec4(other, 1.0);
        if (a.w <= 1e-3 && b.w <= 1e-3) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vW = position; return; }
        vec3 wa = (modelMatrix * vec4(position, 1.0)).xyz, wb = (modelMatrix * vec4(other, 1.0)).xyz;
        if (a.w <= 1e-3) { float f = (1e-3 - a.w) / (b.w - a.w); a = mix(a, b, f); wa = mix(wa, wb, f); }
        if (b.w <= 1e-3) { float f = (1e-3 - b.w) / (a.w - b.w); b = mix(b, a, f); }
        vec2 sa = a.xy / a.w * uRes, sb = b.xy / b.w * uRes, d = sb - sa; d = length(d) > 1e-6 ? normalize(d) : vec2(1.0, 0.0);
        vec2 off = vec2(-d.y, d.x) * side * uPx / uRes; vW = wa;
        gl_Position = vec4((a.xy / a.w + off) * a.w, 0.0, a.w); }`,
    fragmentShader: `uniform vec3 uCol; uniform float uA; in vec3 vW; ${GALF} out vec4 o; void main() { o = vec4(uCol, uA * galFade(vW)); }`, glslVersion: T.GLSL3});
  const dotMat = new T.ShaderMaterial({uniforms: selU, transparent: true, depthTest: false, depthWrite: false,
    vertexShader: `attribute float size; uniform float uDot; out float vF; ${GALF}
      void main() { vF = galFade((modelMatrix * vec4(position, 1.0)).xyz); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); gl_PointSize = uDot * size; }`,
    fragmentShader: `uniform vec3 uCol; uniform float uA; in float vF; out vec4 o; void main() { vec2 p = gl_PointCoord * 2.0 - 1.0; float r = dot(p, p); if (r > 1.0) discard;
      o = vec4(uCol, uA * vF * (1.0 - smoothstep(0.7, 1.0, r))); }`, glslVersion: T.GLSL3});
  function selGeometry(a, b) {         // one quad: 4 vertices, each with its own end, the other end and a side (±1)
    const g = new T.BufferGeometry(), P = [a, a, b, b], O = [b, b, a, a];
    g.setAttribute("position", new T.BufferAttribute(new Float32Array(P.flatMap(v => [v.x, v.y, v.z])), 3));
    g.setAttribute("other", new T.BufferAttribute(new Float32Array(O.flatMap(v => [v.x, v.y, v.z])), 3));
    g.setAttribute("side", new T.BufferAttribute(new Float32Array([1, -1, -1, 1]), 1));   // b's side flips: its "other" is a
    g.setIndex([0, 1, 2, 1, 3, 2]); return g;
  }
  const _selSize = new T.Vector2();
  function selUniforms() { renderer.getDrawingBufferSize(_selSize); const pr = renderer.getPixelRatio();
    selU.uRes.value.set(_selSize.x / 2, _selSize.y / 2); selU.uPx.value = SEL_PX * pr / 2; selU.uDot.value = 7 * pr; }
  const OPA = {lib: 0.14, gen: 0.35, cust: 0.55};
  const hasEnds = e => !!e && Array.isArray(e.p0) && Array.isArray(e.p1) && e.p0.length === 3 && e.p1.length === 3;
  function refreshLines() {
    const all = app.entries(); nNoEnds = all.filter(e => !hasEnds(e)).length;
    const es = all.filter(hasEnds).filter(e => linesMode === "all" || (linesMode === "showcase" && (e.star || +e.n_showcase_ions >= 1 || e.source === "generated"))
      || (linesMode === "selected" && e.id === selId));
    const pos = new Float32Array(es.length * 6), col = new Float32Array(es.length * 8);
    const C = {lib: new T.Color(0x8d97a6), gen: new T.Color(0x7db2f0), cust: new T.Color(0xf39a5c)};
    LINE_IDS = []; LINE_P = [];
    es.forEach((e, i) => { pos.set(e.p0, 6 * i); pos.set(e.p1, 6 * i + 3);
      const k = e.orientation === "custom" || e.kind === "endpoints" ? "cust" : e.source === "generated" ? "gen" : "lib", c = C[k];
      for (const v of [0, 4]) col.set([c.r, c.g, c.b, OPA[k]], 8 * i + v);
      LINE_IDS.push(e.id); LINE_P.push([e.p0, e.p1]); });
    lines.geometry.dispose(); const g = new T.BufferGeometry();
    g.setAttribute("position", new T.BufferAttribute(pos, 3)); g.setAttribute("color", new T.BufferAttribute(col, 4)); lines.geometry = g;
    lines.visible = linesMode !== "none" && es.length > 0 && !noDataMsg; select(selId, true); render();
  }
  function select(id, force) {
    if (id === selId && !force) return; const changed = (id || null) !== selId; selId = id || null;
    for (const c of [...selGroup.children]) { selGroup.remove(c); c.geometry.dispose(); }
    const e = selId && app.entry(selId);
    if (changed) { clearTransient(); if (e && !hasEnds(e)) say(NO_ENDPOINTS(e.id), false, true); }
    if (hasEnds(e)) { const a = V3(e.p0), b = V3(e.p1);
      const rib = new T.Mesh(selGeometry(a, b), selMat); rib.frustumCulled = false;
      const dg = new T.BufferGeometry(); dg.setAttribute("position", new T.BufferAttribute(new Float32Array([a.x, a.y, a.z, b.x, b.y, b.z]), 3));
      dg.setAttribute("size", new T.BufferAttribute(new Float32Array([0.8, 1.3]), 1));      // start dot smaller than the end dot
      const dots = new T.Points(dg, dotMat); dots.frustumCulled = false; selGroup.add(rib, dots); }
    selGroup.visible = linesMode !== "none" && !noDataMsg && !selSuppressed;
    if (changed && linesMode === "selected") { refreshLines(); return; }
    selGroup.children.forEach(c => (c.renderOrder = 4)); aria(); render();
    viewer?.hooks?.onSelect?.(selId, e || null);
  }
  function setSelectedRaySuppressed(suppressed) {
    selSuppressed = !!suppressed;
    selGroup.visible = linesMode !== "none" && !noDataMsg && !selSuppressed;
    render();
  }

  /* ---- state ---- */
  let species = null, wanted = null, mode = "integral", emisLine = CLOUDY_DEFAULT_LINE, loadTok = 0;
  const layer = {stars: !mobile && !!manifest?.stars, dust: true, dustLaw: "skirt", dustStrength: 1.0, gasMix: 0.85, starMix: 0.9, Q: manifest?.stars?.display?.Q ?? 8, mu0: STAR_DEFAULT.mu0, sat: STAR_DEFAULT.sat,
    starCrispness: 1.0, starPointSize: 1.0, starBloom: 0.0,
    balance: manifest?.stars?.display?.balance ?? [1, 1, 1]};
  const effectiveStarLodC = () => LOD_C.stars / Math.max(0.5, Math.min(2.0, layer.starCrispness / Math.max(0.5, layer.starPointSize)));
  const tf = {integral: {}, emission: {}, volume: {}};   // per mode, per species (or per CLOUDY line in emission mode): {lo, hi, opacity, cmap}
  /* tf3d: transfer-function (TF) volume mode, THOR (Byrohl & Nelson 2025) sec. 3.5.3: per field a tf.js state; a field
     with no state, or one equal to the "ramp" preset, draws the fixed ramp exactly as before (uTFOn = 0) */
  const tfs = {};
  const stats = {};
  const fld = k => (isTemetKey(k) ? temetFieldMeta(k, manifest) : manifest?.gas?.fields?.[k]), lab = k => specOf(k)?.spoken || specOf(k)?.label || k;   // vel3d: velocity views by their spoken names
  const weighted = k => fld(k)?.kind === "mass_weighted" || fld(k)?.proj?.kind === "weighted_mean";
  /* vel3d: a velocity view is shown when the vector is in the manifest; velW = the weight field (a density: nH or an ion
     with cubes), shared by the five views; the velocity window per view and mode lives in tf like any field's */
  const velView = k => specOf(k)?.group === "vel" ? specOf(k) : null;
  const canShow = k => (isTemetKey(k) ? !!fld(k)?.cubes : !!fld(k) && fld(k).kind !== "velocity") || (isVel(k) && !!VELI);
  const WEIGHTS = ["nH", ...ION_KEYS].filter(k => fld(k)?.cubes && fld(k).kind === "density");
  let velW = WEIGHTS[0] || "nH";
  /* boundW = the weight whose cubes are bound and drawn (uW*, uWRange, uWWin, legend); velW = the one requested. A Weight
     change loads velW while boundW stays drawn, then switches both at once, without a fade, once the new weight is resident
     at every level the old one is drawn at (setWeight), so the view does not drop levels (unless a new level fails) or
     draw new-weight cubes under the old weight's window */
  let boundW = velW;
  /* the gas-field key whose cubes a view draws with: the view's own (nH, T, ..., ions) or, for a velocity view, its weight */
  const wKey = k => (mode === "emission" ? null : isVel(k) ? boundW : emisKey(k) || (weighted(k) ? "nH" : null));   // tf3d: the TF emissivity weight when set
  function velTf(k, m = mode) { const v = velView(k), V = VELI?.V || 1000, W = Math.min(VEL_W, V);
    return tf[m][k] ||= {W, lo: v.signed ? -W : 0, hi: W, opacity: m === "volume" ? VOL.opacity : 0.5, cmap: v.signed ? VEL_NAMES.signed[0] : VEL_NAMES.unsigned[0]}; }
  /* σ_los has no volume rendering; CLOUDY c17.03 line emission requires nH and T cubes */
  const emisOk = () => !!(manifest?.gas?.fields?.nH?.cubes && manifest?.gas?.fields?.T?.cubes);
  const modeOk = (k, m) => !(k === "sigmalos" && m === "volume") && !(m === "emission" && !emisOk());
  function fieldTf(k, m = mode) {
    if (m === "emission") {
      const ln = cloudyLineMeta(emisLine);
      return tf.emission[ln.id] ||= {lo: ln.sb_range[0], hi: ln.sb_range[1], opacity: 0.5, cmap: CMAPS.includes(ln.cmap) ? ln.cmap : "magma"};
    }
    if (isVel(k)) return velTf(k, m);
    const f = fld(k), d = m === "integral" ? WIN_DEFAULT[k] || {} : {},
      w = m === "integral" ? [d.lo ?? f.proj.vmin, d.hi ?? f.proj.vmax] : f.vol_window;
    const cm = CMAP_DEFAULT[k] || f.cmap;
    return tf[m][k] ||= {lo: w[0], hi: w[1], opacity: m === "volume" ? VOL.opacity : 0.5, cmap: CMAPS.includes(cm) ? cm : "tng_dusk"}; }
  function winRange(k, m = mode) {
    if (m === "emission") { const [lo, hi] = cloudyLineMeta(emisLine).sb_range; return [Math.floor(lo - 3), Math.ceil(hi + 3)]; }
    const f = fld(k); if (m === "volume") return [f.vmin, f.vmax];
    return [Math.floor(Math.min(f.proj.vmin, f.vmin + (weighted(k) ? 0 : 19)) - 2), Math.ceil(f.proj.vmax + 1.5)]; }
  /* tf3d: the preset context of a field (its encoding range and current volume window), its state (default: the ramp
     preset over that window), whether TF mode is on for it, and the emissivity weight field (a density with cubes) */
  const tfCtx = k => { const f = fld(k), s = fieldTf(k, "volume"); return {field: k, vmin: f.vmin, vmax: f.vmax, volWin: [s.lo, s.hi]}; };
  const tfState = k => (tfs[k] ||= tfPreset("ramp", tfCtx(k)));
  const tfOk = k => !!k && !isVel(k) && !!fld(k) && fld(k).kind !== "velocity";
  const tfOn = (k = species) => mode === "volume" && tfOk(k) && !!tfs[k] && encodeTF(tfs[k], tfCtx(k)) !== "Pramp";
  const emisKey = (k = species) => { const e = tfOn(k) && tfs[k].emis; return e && WEIGHTS.includes(e) && tfs[k].gamma > 0 ? e : null; };

  /* ---- textures, LOD, GPU budget ---- */
  const loader = manifest && viz ? makeLoader({manifest, base: viz.base, fallbackBase: viz.fallback_base, cache: viz.cache !== false}) : null;
  const TEX = new Map(), PEND = new Map(), FADE = new Map(), PROG = new Map();   // PROG: key -> {got, total} bytes (tune2)   // key "gas|nH|L1" / "stars||S1" -> {tex, bytes, used, prior?}
  const suppressLodHud = Boolean(opts.suppressLodHud || cfg.suppressLodHud);
  let activeFieldAbort = null, lodHudState = null;
  const lodHudEl = q("#v3-lod-hud"), lodHudLbl = lodHudEl?.querySelector(".v3d-lod-lbl"), lodHudBar = lodHudEl?.querySelector(".v3d-lod-bar > i");
  const hasRealTex = key => TEX.has(key) && !TEX.get(key).prior;
  function updateLodHud(stage, opts = {}) {
    const desc = formatLodStatusDescriptor(stage, opts);
    /* the HUD is rewritten every 200 ms, so it is not a live region; a stage change is announced once through #v3-live */
    if (desc.stage !== lodHudState?.stage && desc.stage !== LOD_STAGE_INSTANT_PRIOR) announce(desc.detail);
    lodHudState = {...desc, field: opts.field || species || wanted || "nH"};
    if (lodHudEl) {
      if (suppressLodHud) {
        lodHudEl.hidden = true;
      } else {
        lodHudEl.hidden = false;
        lodHudEl.dataset.stage = desc.stage;
        lodHudEl.dataset.settled = String(Boolean(desc.settled));
        lodHudEl.setAttribute("data-tooltip", desc.tooltip);
        lodHudEl.dataset.tip = desc.tooltip;
        if (lodHudLbl) lodHudLbl.textContent = desc.label;
        if (lodHudBar) lodHudBar.style.width = `${Math.max(8, Math.round(desc.progress * 100))}%`;
      }
    }
    try { viewer?.hooks?.onLodStage?.({...lodHudState}); } catch { /* ignore hook errors */ }
  }
  /* no level to report (a failed first load): hide the HUD here and in the host, which also clears the embedded app's
     "loading" state that hides the stage message */
  function hideLodHud() {
    if (lodHudEl) lodHudEl.hidden = true;
    lodHudState = {stage: "idle", label: "", detail: "", tooltip: "", progress: 1, settled: true, field: species};
    try { viewer?.hooks?.onLodStage?.({...lodHudState}); } catch { /* ignore hook errors */ }
  }
  function seedInstantPrior(k, L) {
    if (!manifest || !k || isVel(k) || mode === "emission") return false;
    const gKey = keyOf("gas", k, L);
    const needGas = !TEX.has(gKey);
    const needWeight = Boolean(weighted(k) && k !== "nH" && fld("nH")?.cubes?.[L] && !TEX.has(keyOf("gas", "nH", L)));
    const sL = manifest.stars?.cubes?.S0 ? "S0" : manifest.stars?.cubes?.S1 ? "S1" : null;
    const sKey = sL ? keyOf("stars", "", sL) : null;
    const needStars = Boolean(layer.stars && sKey && !TEX.has(sKey));
    if (!needGas && !needWeight && !needStars) {
      if (TEX.get(gKey)?.prior) {
        TEX.get(gKey).used = performance.now();
        return true;
      }
      return false;
    }
    const prior = generateInstantHaloPrior({
      n: 32,
      field: k,
      scale: G.scale || cfg.scale || "CGM",
      datasetId: G.subhalo_id || G.sim || "default",
      includeStars: needStars,
    });
    if (needGas) {
      const r = {n: prior.n, kind: "gas", data: prior.gas};
      const tex = makeTex(r);
      tex.userData.prior = true;
      uploadTex3D(tex, r.data, r.n, false);
      TEX.set(gKey, {tex, bytes: r.data.length, used: performance.now(), format: "prior", ms: prior.generatedMs, prior: true, n: prior.n});
    }
    if (needWeight) {
      const wKeyNH = keyOf("gas", "nH", L);
      const wPrior = generateInstantHaloPrior({
        n: 32,
        field: "nH",
        scale: G.scale || cfg.scale || "CGM",
        datasetId: G.subhalo_id || G.sim || "default",
        includeStars: false,
      });
      const rw = {n: wPrior.n, kind: "gas", data: wPrior.gas};
      const wtex = makeTex(rw);
      wtex.userData.prior = true;
      uploadTex3D(wtex, rw.data, rw.n, false);
      TEX.set(wKeyNH, {tex: wtex, bytes: rw.data.length, used: performance.now(), format: "prior", ms: wPrior.generatedMs, prior: true, n: wPrior.n});
    }
    if (needStars && prior.stars && sKey) {
      const rs = {n: prior.n, kind: "stars", data: prior.stars};
      const stex = makeTex(rs);
      stex.userData.prior = true;
      uploadTex3D(stex, rs.data, rs.n, true);
      TEX.set(sKey, {tex: stex, bytes: rs.data.length, used: performance.now(), format: "prior", ms: prior.generatedMs, prior: true, n: prior.n});
    }
    return true;
  }
  function dropPriors() {
    for (const [key, it] of TEX) if (it.prior) { try { it.tex.dispose(); } catch { /* ignore */ } TEX.delete(key); }
  }
  function hasPriorBound() {
    for (const sl of [...SLOT.gas, ...SLOT.w, ...SLOT.stars]) {
      if (U[sl]?.value?.userData?.prior) return true;
    }
    return false;
  }
  function setTexReplacePrior(key, it) {
    const prev = TEX.get(key);
    if (prev?.prior && prev.tex && prev.tex !== it.tex) {
      for (const sl of [...SLOT.gas, ...SLOT.w, ...SLOT.stars, ...SLOT.vel]) {
        if (U[sl]?.value === prev.tex) U[sl].value = it.tex;
      }
      try { prev.tex.dispose(); } catch { /* ignore */ }
    }
    TEX.set(key, it);
  }
  let BUDGET = (lowTier ? 128 : mobile ? 192 : deviceMemory >= 8 ? 768 : 512) * 1e6;
  let hostErr = null, useMovingExact = true, calibrated = "";
  let movieH = 0;   // c5 movie: the offline frame height, so ratios() plans LOD for the movie buffer, not the stage
  const keyOf = (kind, k, L) => `${kind}|${k || ""}|${L}`;
  const hVis = () => projMode === "ortho"
    ? Math.max(1e-4, orthoCam.top / Math.max(orthoCam.zoom || 1, 1e-4))
    : camera.position.distanceTo(controls.target) * Math.tan(perspCam.fov * Math.PI / 360);
  /* final: footprint ratios of L1/L2/S1/S2 for viewPlan, as the shader's lodLevel computes them (voxel / (C * kpc per
     drawing-buffer pixel)), at the point of each level's box nearest the camera */
  function ratios(k) {
    const bufH = movieH || Math.max(1, (stage.clientHeight || 400) * exactPR), pxAng = 2 * Math.tan(perspCam.fov * Math.PI / 360) / bufH;
    const fpOrtho = (2 * hVis()) / bufH;
    const c = camera.position, cd = [c.dot(Xv), c.dot(Yv), c.dot(Lv)], cg = lodField(k), cs = effectiveStarLodC(), out = {};
    for (const [L, C] of [["L1", cg], ["L2", cg], ["L3", cg], ["L4", cg], ["S1", cs], ["S2", cs], ["S3", cs], ["S4", cs]]) {
      const hh = half(L), n = manifest?.levels?.[L]?.n || 256, d = Math.max(0.1, Math.hypot(...cd.map(x => x - Math.max(-hh, Math.min(hh, x)))));
      out[L] = (2 * hh / n) / (C * (projMode === "ortho" ? fpOrtho : pxAng * d)); }
    return out; }
  /* final (cold first load): the keys the current view uses, in load priority (vizdata.viewPlan): field L0 (+ nH weights for
     T / Z), L1, the star level, then L2 / S2 / S0 only when the view resolves them; other fields only once selected */
  function needed(k = wanted || species) {
    const plan = viewPlan({ratio: ratios(k), hVisKpc: hVis(), mobile, stars: layer.stars && !!manifest.stars,
      hasL3: !!manifest?.levels?.L3, hasL4: !!manifest?.levels?.L4,
      halfL0: half("L0"), halfL2: half("L2"), halfL3: half("L3")}), keys = [];
    for (const [kind, L] of plan.order) {
      if (kind === "gas") { if (!k && mode !== "emission") continue;
        if (mode === "emission") { keys.push(keyOf("cloudy", emisLine, L)); continue; }
        /* vel3d: a velocity view needs the packed velocity cube of the level ("vel||L") and its weight field */
        if (isVel(k)) { keys.push(keyOf("vel", "", L), keyOf("gas", velW, L)); continue; }
        keys.push(keyOf("gas", k, L)); if (weighted(k) && mode === "integral") keys.push(keyOf("gas", "nH", L));
        const ek = emisKey(k); if (ek && ek !== k) keys.push(keyOf("gas", ek, L)); }
      else if (manifest.stars?.cubes?.[L]) keys.push(keyOf("stars", "", L)); }
    /* lodWindow keeps S0 in slot 0 of a column once the window slides, so it is needed even where viewPlan skips it */
    if (layer.stars && manifest.stars?.cubes?.S0 && mode !== "volume" && calcWinIdx() > 0 && !keys.includes(keyOf("stars", "", "S0"))) keys.push(keyOf("stars", "", "S0"));
    let ks = keys.filter(x => { const [kind, kk, L] = x.split("|"); return kind === "stars" || (kind === "cloudy" ? !!(fld("nH")?.cubes?.[L] && fld("T")?.cubes?.[L]) : kind === "vel" ? VEL_COMP_KEYS.every(c => fld(c)?.cubes?.[L]) : fld(kk)?.cubes?.[L]); });
    /* Phase 3 thumbnail: only L0 / L1 of the field (and nH weights) are fetched for it; stars and finer levels are used only
       when the full stage already loaded them */
    if (docked === "thumb") ks = ks.filter(x => TEX.has(x) || /^(gas|vel|cloudy)\|.*\|L[01]$/.test(x));
    /* fix-ui FE-06: the needed set itself must fit the GPU budget (with the render targets): drop S0, then S4..S2, then L4..L2
       field (with its weights), then S1, until it does; evict() can only free what is not needed */
    const over = () => ks.reduce((a, x) => a + keyBytes(x), 0) + rtBytes() > BUDGET, dropped = [];
    const lGrp = L => mode === "emission" ? [keyOf("cloudy", emisLine, L)] : isVel(k) ? [keyOf("vel", "", L), keyOf("gas", velW, L)] : [keyOf("gas", k, L), keyOf("gas", "nH", L), keyOf("gas", emisKey(k) || "nH", L)];
    for (const grp of [[keyOf("stars", "", "S0")], [keyOf("stars", "", "S4")], lGrp("L4"), [keyOf("stars", "", "S3")], lGrp("L3"), [keyOf("stars", "", "S2")], lGrp("L2"), [keyOf("stars", "", "S1")]]) {
      if (!over()) break;
      const hit = ks.filter(x => grp.includes(x)); if (hit.length) { ks = ks.filter(x => !grp.includes(x)); dropped.push(...hit.map(x => x.split("|")[2])); } }
    budgetDropped = [...new Set(dropped)];
    return {keys: ks};
  }
  let budgetDropped = [];
  function keyBytes(key) { const [kind, kk, L] = key.split("|");
    if (kind === "vel") { const n = manifest.levels?.[L]?.n; return n ? 4 * n ** 3 : BYTES.vel; }
    if (kind === "cloudy") { const c = fld("nH")?.cubes?.[L]; return c?.raw_bytes ?? BYTES.gas; }
    const c = kind === "stars" ? manifest.stars?.cubes?.[L] : fld(kk)?.cubes?.[L]; return c?.raw_bytes ?? BYTES[kind]; }
  /* vel3d: the download size of a key (the three component cubes for "vel||L") */
  const dlBytes = key => { const [kind, kk, L] = key.split("|"), sum = c => c?.webp?.bytes?.reduce((a, b) => a + b, 0) ?? c?.gz?.bytes ?? c?.raw_bytes ?? 0;
    if (kind === "vel") return VEL_COMP_KEYS.reduce((a, c) => a + sum(fld(c)?.cubes?.[L]), 0);
    if (kind === "cloudy") { const deps = ["nH", "T", ...(manifest?.gas?.fields?.Z?.cubes?.[L] ? ["Z"] : [])];
      return deps.reduce((a, d) => a + sum(manifest?.gas?.fields?.[d]?.cubes?.[L]), 0); }
    if (kind === "gas" && isTemetKey(kk)) { const f = fld(kk), deps = [...(f?.deps || []), ...(f?.optDeps || []).filter(d => manifest?.gas?.fields?.[d]?.cubes?.[L])];
      return deps.reduce((a, d) => a + sum(manifest?.gas?.fields?.[d]?.cubes?.[L]), 0); }
    return sum(kind === "stars" ? manifest.stars?.cubes?.[L] : fld(kk)?.cubes?.[L]); };
  function rtBytes() { const v = new T.Vector2(); renderer.getDrawingBufferSize(v);
    const rtBpp = accType === T.HalfFloatType ? 8 : 4;
    const movePx = isSoftGL ? 0 : Math.max(moveRT.width * moveRT.height, Math.round(v.x * 0.85) * Math.round(v.y * 0.85));
    return v.x * v.y * (rtBpp + (AA ? 4 : 1) * 8) + movePx * rtBpp; }
  function half2(a, n) { const m = n >> 1, o = new Uint8Array(m * m * m); let j = 0;
    for (let z = 0; z < m; z++) for (let y = 0; y < m; y++) { const b = (2 * z * n + 2 * y) * n; for (let x = 0; x < m; x++) o[j++] = a[b + 2 * x]; }
    return o; }
  const TEX_SLAB = 64;
  function makeTex(r) {
    if (r.kind === "stars" && r.data) {
      const d = r.data; let hasDust = false;
      for (let i = 3; i < d.length; i += 4) if (d[i] > 0 && d[i] < 255) { hasDust = true; break; }
      if (hasDust) U.uDustObj.value = 1;
      for (let i = 3; i < d.length; i += 4) if (!hasDust || d[i] === 255) d[i] = hasDust ? 0 : 255;
    }
    const n = r.n, tex = new T.Data3DTexture(r.data, n, n, n);
    tex.format = r.kind === "stars" || r.kind === "vel" ? T.RGBAFormat : T.RedFormat; tex.type = T.UnsignedByteType; tex.minFilter = tex.magFilter = T.LinearFilter;
    tex.wrapS = tex.wrapT = tex.wrapR = T.ClampToEdgeWrapping; tex.unpackAlignment = 1; tex.generateMipmaps = false; tex.needsUpdate = true;
    if (r.kind !== "vel" && r.data) tex.userData.macro = macroMax(r.data, n, r.kind === "stars" ? 4 : 1);   // empty-space skipping (syncMacro)
    return tex;
  }
  function uploadTex3D(tex, data, n, rgba) {
    const gl = renderer.getContext?.(), c = rgba ? 4 : 1;
    if (gl && renderer.properties && data && data.length === n * n * n * c && n >= TEX_SLAB) {
      tex.image = {data: null, width: n, height: n, depth: n};
      tex.source.dataReady = false;
      renderer.initTexture?.(tex);
      const wt = renderer.properties.get(tex)?.__webglTexture;
      if (wt) {
        renderer.state.bindTexture(gl.TEXTURE_3D, wt);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        const fmt = rgba ? gl.RGBA : gl.RED, sliceBytes = n * n * c;
        for (let z0 = 0; z0 < n; z0 += TEX_SLAB) {
          const z1 = Math.min(n, z0 + TEX_SLAB);
          gl.texSubImage3D(gl.TEXTURE_3D, 0, 0, 0, z0, n, n, z1 - z0, fmt, gl.UNSIGNED_BYTE, data.subarray(z0 * sliceBytes, z1 * sliceBytes));
        }
        renderer.state.unbindTexture();
        tex.source.dataReady = true;
        if (ctxLost) tex.image.data = data;
        return;
      }
      tex.image.data = data;
      tex.source.dataReady = true;
    }
    renderer.initTexture?.(tex);
    if (!ctxLost) tex.image.data = null;
  }
  function getTex(key, prio = 1, signal = activeFieldAbort?.signal || null) {
    if (hasRealTex(key)) { TEX.get(key).used = performance.now(); return Promise.resolve(TEX.get(key)); }
    if (!loader) return Promise.reject(Object.assign(new Error("no 3D data host is configured"), {offline: true}));
    if (!PEND.has(key)) { const pend = (async () => { const [kind, k, L] = key.split("|");
      if (kind === "vel") return velTex(key, L, prio, signal);
      if (kind === "cloudy") return cloudyTex(key, k, L, prio, signal);
      if (kind === "gas" && isTemetKey(k)) return temetTex(key, k, L, prio, signal);
      const c = kind === "stars" ? manifest.stars.cubes[L] : fld(k).cubes[L], pr = {got: 0, total: c?.webp?.bytes?.reduce((a, b) => a + b, 0) ?? c?.gz?.bytes ?? c?.raw_bytes ?? 0}; PROG.set(key, pr);
      const r = await loader.load(kind, k || null, L, {prio, signal, onBytes: b => { pr.got += b; progressSoon(); }}).finally(() => { PROG.delete(key); progressSoon(); });
      if (disposed || signal?.aborted) throw Object.assign(new Error("viewer disposed"), {cancelled: true});
      const sk = kind === "stars" ? "stars" : k, np = smoothPasses(sk) ? smoothPasses(sk)[+L[1]] || 0 : 0;
      if (np) { const rg = kind === "stars" ? c : fld(k), q0 = r.data;
        let starAlpha = null;
        if (kind === "stars") { starAlpha = new Uint8Array(q0.length >> 2); for (let i = 0, j = 3; j < q0.length; i++, j += 4) starAlpha[i] = q0[j]; }
        try {
          r.data = await smoothAsync(q0, r.n, rg.vmin, rg.vmax, np, kind === "stars" ? 4 : 1);
          if (disposed || signal?.aborted) throw Object.assign(new Error("viewer disposed"), {cancelled: true});
          if (starAlpha) { for (let i = 0, j = 3; j < r.data.length; i++, j += 4) if (starAlpha[i] > 0 && starAlpha[i] < 255) r.data[j] = starAlpha[i]; }
          r.smoothed = np;
        } catch (err) { if (disposed || signal?.aborted) throw Object.assign(new Error("viewer disposed"), {cancelled: true}); if (err?.q?.byteLength) r.data = err.q; else if (q0.byteLength) r.data = q0; else throw err; } }
      if (disposed || signal?.aborted) throw Object.assign(new Error("viewer disposed"), {cancelled: true});
      const tex = makeTex(r);
      uploadTex3D(tex, r.data, r.n, kind === "stars");       // upload in z-slabs, then drop the byte array
      const it = {tex, bytes: r.data.length, used: performance.now(), format: r.format, ms: r.ms, fetchMs: r.fetchMs, decodeMs: r.decodeMs, base: r.base, n: r.n};
      /* tf3d: the TF editor's histograms come from the loaded cube (its bytes are dropped next): code counts of every level,
         and a half-resolution copy of L0 / L1 for the value x gradient histogram of the 2D editor (2 MB each) */
      if (kind === "gas") { try { it.codes = histCodes(r.data, 3); if (L !== "L2") it.sub = half2(r.data, r.n); } catch { /* histogram only */ } }
      setTexReplacePrior(key, it); stats.loads = (stats.loads || []).concat([{key, format: r.format, path: r.decodePath || r.format, ms: Math.round(r.ms), decodeMs: Math.round(r.decodeMs || 0), webpError: r.webpError, smoothed: r.smoothed || 0}]);
      if (r.inexact) { inexactKeys.add(key); lastLod = null; lodStatus(); }
      evict(); return it; })().finally(() => { if (PEND.get(key) === pend) PEND.delete(key); }); PEND.set(key, pend); }
    return PEND.get(key);
  }
  /* vel3d: the three component cubes of level L (fetched and hash-checked like any gas cube, never smoothed: a velocity
     prefilter would mix unweighted means) are packed on the CPU into one RGBA cube (vizdata.packVelocity) and uploaded
     as one texture; the component bytes are dropped once packed */
  let cmpPreloadingVel = false;
  async function velTex(key, L, prio, signal) {
    const pr = {got: 0, total: dlBytes(key)}; PROG.set(key, pr);
    let rs;
    try { rs = await Promise.all(VEL_COMP_KEYS.map(c => loader.load("gas", c, L, {prio, signal, onBytes: b => { pr.got += b; progressSoon(); }}))); }
    finally { PROG.delete(key); progressSoon(); }
    if (disposed || signal?.aborted) throw Object.assign(new Error("viewer disposed"), {cancelled: true});
    /* the user left the velocity views while this level downloaded: do not upload it (freeVel already ran). A velocity
       view still shown while another field loads keeps it (the user may come back) */
    if (!cmpPreloadingVel && !isVel(wanted) && !isVel(species)) throw Object.assign(new Error("velocity view left"), {cancelled: true});
    const r = {n: rs[0].n, kind: "vel", data: packVelocity(rs[0].data, rs[1].data, rs[2].data)};
    const tex = makeTex(r); uploadTex3D(tex, r.data, r.n, true);
    let subVel = null, subVelM = 0;
    try {
      const n0 = r.n, step = Math.max(1, n0 >> 6), m = Math.max(1, Math.floor(n0 / step));
      const buf = new Uint8Array(m * m * m * 4);
      let o = 0;
      for (let z = 0; z < m; z++) {
        const iz = Math.min(n0 - 1, z * step);
        for (let y = 0; y < m; y++) {
          const iy = Math.min(n0 - 1, y * step);
          for (let x = 0; x < m; x++) {
            const ix = Math.min(n0 - 1, x * step);
            const src = (ix + n0 * (iy + n0 * iz)) * 4;
            buf[o++] = r.data[src]; buf[o++] = r.data[src + 1]; buf[o++] = r.data[src + 2]; buf[o++] = r.data[src + 3];
          }
        }
      }
      subVel = buf; subVelM = m;
    } catch { /* optional fallback sampling cache */ }
    const it = {tex, bytes: r.data.length, used: performance.now(), format: rs.map(x => x.format).join(","), ms: Math.max(...rs.map(x => x.ms)), subVel, subVelM};
    TEX.set(key, it); stats.loads = (stats.loads || []).concat([{key, format: it.format, ms: Math.round(it.ms), decodeMs: 0, smoothed: 0}]);
    evict(); return it;
  }
  /* Zero-storage TEMET derived cube: fetch hosted dependency cubes via loader (CacheStorage-backed), synthesize Uint8Array
     in < 40 ms via LUTs, upload as a normal R8 3D texture, and cache in TEX LRU. */
  async function temetTex(key, k, L, prio, signal) {
    const f = fld(k), F = manifest.gas.fields;
    const deps = [...f.deps, ...(f.optDeps || []).filter(d => !!F[d]?.cubes?.[L])];
    const pr = {got: 0, total: dlBytes(key)}; PROG.set(key, pr);
    let rs;
    try { rs = await Promise.all(deps.map(d => loader.load("gas", d, L, {prio, signal, onBytes: b => { pr.got += b; progressSoon(); }}))); }
    finally { PROG.delete(key); progressSoon(); }
    if (disposed || signal?.aborted) throw Object.assign(new Error("viewer disposed"), {cancelled: true});
    const rawCubes = {}, ranges = {};
    deps.forEach((d, i) => { rawCubes[d] = rs[i].data; if (F[d]) ranges[d] = [F[d].vmin, F[d].vmax]; });
    if (VELI) ranges.velV = VELI.V;
    const syn = computeTemetCube(k, rawCubes, ranges);
    const n = rs[0].n, r = {n, kind: "gas", data: syn.data};
    const tex = makeTex(r); uploadTex3D(tex, r.data, n, false);
    const it = {tex, bytes: r.data.length, used: performance.now(), format: "derived", ms: Math.max(...rs.map(x => x.ms)) + syn.ms, decodeMs: syn.ms, n};
    try { it.codes = histCodes(r.data, 3); if (L !== "L2") it.sub = half2(r.data, n); } catch { /* histogram only */ }
    setTexReplacePrior(key, it); stats.loads = (stats.loads || []).concat([{key, format: "derived", ms: Math.round(it.ms), decodeMs: Math.round(syn.ms), smoothed: 0}]);
    evict(); return it;
  }
  /* CLOUDY c17.03 line emissivity cube: lazy-fetches data/cloudy_emissivity_z0.bin on first activation, synthesizes
     log10(epsilon [erg s^-1 cm^-3]) over [-48, -12] from hosted nH, T, and optional Z cubes via trilinear interpolation. */
  async function cloudyTex(key, lineId, L, prio, signal) {
    const F = manifest.gas.fields;
    const deps = ["nH", "T", ...(F.Z?.cubes?.[L] ? ["Z"] : [])];
    const pr = {got: 0, total: dlBytes(key)}; PROG.set(key, pr);
    let lutBytes, rs;
    try {
      [lutBytes, ...rs] = await Promise.all([
        loadCloudyLut(),
        ...deps.map(d => loader.load("gas", d, L, {prio, signal, onBytes: b => { pr.got += b; progressSoon(); }}))
      ]);
    } finally { PROG.delete(key); progressSoon(); }
    if (disposed || signal?.aborted) throw Object.assign(new Error("viewer disposed"), {cancelled: true});
    const rawCubes = {}, ranges = {};
    deps.forEach((d, i) => { rawCubes[d] = rs[i].data; if (F[d]) ranges[d] = [F[d].vmin, F[d].vmax]; });
    const syn = computeCloudyEmissivityCube(lineId, rawCubes, ranges, lutBytes);
    const n = rs[0].n, r = {n, kind: "gas", data: syn.data};
    const tex = makeTex(r); uploadTex3D(tex, r.data, n, false);
    const it = {tex, bytes: r.data.length, used: performance.now(), format: "cloudy", ms: Math.max(...rs.map(x => x.ms)) + syn.ms, decodeMs: syn.ms, n};
    try { it.codes = histCodes(r.data, 3); } catch { /* histogram only */ }
    setTexReplacePrior(key, it); stats.loads = (stats.loads || []).concat([{key, format: "cloudy", ms: Math.round(it.ms), decodeMs: Math.round(syn.ms), smoothed: 0}]);
    evict(); return it;
  }
  /* vel3d: leaving the velocity views frees their packed cubes (4 bytes per voxel, the largest gas textures) */
  function freeVel() { for (const [key, it] of [...TEX]) if (key.startsWith("vel|") && !isBound(key)) { it.tex.dispose(); TEX.delete(key); } }
  function evict() {
    let total = gpuBytes(); if (total <= BUDGET) return;
    const need = new Set(needed().keys), hv = hVis(), sScale = half("L0") / 400;
    const rank = key => { const [kind, k, L] = key.split("|");
      if (kind === "cloudy" && (mode !== "emission" || k !== emisLine)) return 0;
      if (kind === "gas" && k !== species && k !== wKey(species)) return 0;   // other fields first
      if (kind === "vel" && !isVel(species)) return 0;
      if ((L === "L4" || L === "S4") && hv > 25 * sScale) return 1;
      if ((L === "L3" || L === "S3") && hv > 60 * sScale) return 1;
      if ((L === "L2" || L === "S2") && hv > 150 * sScale) return 1; if (L === "S0" && hv < 60 * sScale) return 1; return 2; };
    const cand = [...TEX.keys()].filter(k => !need.has(k) && !isBound(k)).sort((a, b) => rank(a) - rank(b) || TEX.get(a).used - TEX.get(b).used);
    for (const k of cand) { if (total <= BUDGET) break; const it = TEX.get(k); it.tex.dispose(); TEX.delete(k); total -= it.bytes; }
  }
  const gpuBytes = () => [...TEX.values()].reduce((a, it) => a + it.bytes, 0);
  const SLOT = {gas: ["uGas0", "uGas1", "uGas2"], w: ["uW0", "uW1", "uW2"], stars: ["uStar0", "uStar1", "uStar2"], vel: ["uVel0", "uVel1", "uVel2"]};
  /* empty-space skipping: repack uMacro from the macroMax arrays of the bound gas and star textures whenever a binding changes */
  let macKey = new Array(6).fill(null), macTex = null, macDim = 0;
  const _macGas = [null, null, null], _macStars = [null, null, null];
  function syncMacro() {
    let changed = false;
    for (let i = 0; i < 3; i++) {
      const g = U[SLOT.gas[i]].value, s = U[SLOT.stars[i]].value;
      if (g !== macKey[i]) { macKey[i] = g; changed = true; }
      if (s !== macKey[i + 3]) { macKey[i + 3] = s; changed = true; }
    }
    if (!changed && macTex) return;
    const M = Math.ceil(nCube / 8), m3 = M * M * M;
    for (let i = 0; i < 3; i++) {
      const tg = macKey[i], ts = macKey[i + 3];
      _macGas[i] = tg?.userData?.macro?.length === m3 ? tg.userData.macro : null;
      _macStars[i] = ts?.userData?.macro?.length === m3 ? ts.userData.macro : null;
    }
    const packed = packMacro(_macGas, _macStars, M);
    if (macTex && macDim === M && macTex.image?.data?.length === packed.length) {
      macTex.image.data.set(packed);
      macTex.needsUpdate = true;
    } else {
      macTex?.dispose();
      macTex = new T.Data3DTexture(packed, M, M, 3 * M);
      macTex.format = T.RGFormat; macTex.type = T.UnsignedByteType; macTex.minFilter = macTex.magFilter = T.NearestFilter;
      macTex.unpackAlignment = 1; macTex.generateMipmaps = false; macTex.needsUpdate = true;
      macDim = M;
      U.uMacro.value = macTex; U.uMacN.value = M;
    }
  }
  volMesh.onBeforeRender = () => syncMacro();     // every path that draws the volume (frames, compare, export) sees current bindings
  const haveOf = slot => (slot === SLOT.gas ? U.uGasHave.value : slot === SLOT.w ? U.uWHave.value : slot === SLOT.vel ? U.uVelHave.value : U.uStarHave.value);
  let curWinIdx = 0, curWin = "L0,L1,L2";
  function calcWinIdx() {
    if (!manifest || (!species && mode !== "emission")) return 0;
    /* a column binds L0 outside slot 1 (lodWindow), so it slides only once the whole frame (half-diagonal, plus a panned
       target) fits inside the slot-1 box; else the frame edge would drop from L1/L2 to L0 */
    const hv = mode !== "volume" ? hVis() * Math.hypot(1, perspCam.aspect || 1) + controls.target.length() : hVis(), emis = mode === "emission", vel = !emis && isVel(species);
    const hasG = L => emis ? TEX.has(keyOf("cloudy", emisLine, L)) : TEX.has(vel ? keyOf("vel", "", L) : keyOf("gas", species, L)) && (!vel || TEX.has(keyOf("gas", boundW, L)));
    const th1 = (curWinIdx >= 1 ? 0.96 : 0.84) * half("L2");
    const th2 = (curWinIdx >= 2 ? 0.96 : 0.84) * half("L3");
    if (GAS_L.includes("L4") && hv <= th2 && hasG("L4") && hasG("L3")) return 2;
    if (GAS_L.includes("L3") && hv <= th1 && hasG("L3")) return 1;
    return 0;
  }
  const isBound = key => { const [kind, k, L] = key.split("|"), t = TEX.get(key)?.tex; if (!t) return false;
    if (kind === "stars") return SLOT.stars.some(s => U[s].value === t);
    if (kind === "vel") return SLOT.vel.some(s => U[s].value === t);
    return SLOT.gas.some(s => U[s].value === t) || SLOT.w.some(s => U[s].value === t); };
  /* bind every resident level of the current field (and weights, stars) in the active 3-level sliding window; new bindings
     fade in over 300 ms, except the weights of a Weight switch (wInstant) or a sliding-window shift (winChanged) */
  function bindAll(wInstant = false, skipRender = false) {
    if (disposed || !manifest) return;
    const winIdx = calcWinIdx(); curWinIdx = winIdx;
    /* a column (integral, emission) keeps L0/S0 in slot 0 so the ray is not cut to the window's box (lodWindow) */
    const gWin = lodWindow(winIdx, mode !== "volume"), sWin = lodWindow(winIdx, mode !== "volume", "S");
    const winChanged = gWin.join() !== curWin; curWin = gWin.join();
    U.uHalf.value.set(half(gWin[0]), half(gWin[1]), half(gWin[2]));
    U.uMask0.value = gWin[0] === "L0" ? mask0() : 1e9;
    if (U.uGasIsNH) U.uGasIsNH.value = (species === "nH" && mode !== "emission") ? 1 : 0;
    const now = performance.now(), fade = (slot, i, tex, ok) => { const cur = U[slot[i]].value;
      const haveVec = haveOf(slot), comp = ["x", "y", "z"][i];
      if (!ok) { U[slot[i]].value = slot === SLOT.stars || slot === SLOT.vel ? RM.empty4 : RM.empty1; haveVec[comp] = 0; FADE.delete(slot[i]); return; }
      if (cur !== tex) { U[slot[i]].value = tex; if (reduced() || isSoftGL || !FADE.has("init:" + slot[0]) || winChanged || (wInstant && slot === SLOT.w)) { haveVec[comp] = 1; FADE.delete(slot[i]); } else { haveVec[comp] = 0.001; FADE.set(slot[i], now); } } };
    const emis = mode === "emission", vel = !emis && isVel(species), wk = wKey(species);
    for (let i = 0; i < 3; i++) {
      const gL = gWin[i], sL = sWin[i];
      const g = emis ? TEX.get(keyOf("cloudy", emisLine, gL)) : species && !vel && TEX.get(keyOf("gas", species, gL)); fade(SLOT.gas, i, g?.tex, !!g);
      const w = !emis && species && wk && TEX.get(keyOf("gas", wk, gL)); fade(SLOT.w, i, w?.tex, !!w);
      const v = vel && TEX.get(keyOf("vel", "", gL)); fade(SLOT.vel, i, v?.tex, !!v);
      const s = layer.stars && TEX.get(keyOf("stars", "", sL)); fade(SLOT.stars, i, s?.tex, !!s);
    }
    for (const s of [SLOT.gas, SLOT.w, SLOT.vel, SLOT.stars]) FADE.set("init:" + s[0], 1);   // the first binding of a slot set is instant
    if (emis) {
      U.uGasRange.value.set(CLOUDY_EPS_MIN - CLOUDY_EPS_REF, CLOUDY_EPS_MAX - CLOUDY_EPS_REF);
      if (U.uEmisOffset) U.uEmisOffset.value = cloudySbOffset((app.config?.galaxy || G)?.redshift ?? 0);
    } else if (species && !vel) { const f = fld(species); U.uGasRange.value.set(f.vmin, f.vmax); }
    if (vel) U.uVelV.value = VELI.V;
    if (fld(wk || "nH")) U.uWRange.value.set(fld(wk || "nH").vmin, fld(wk || "nH").vmax);
    sWin.forEach((S, i) => { const c = manifest.stars?.cubes?.[S]; if (c) U["uStarRange" + i].value.set(c.vmin, c.vmax); });
    applyTfMode(); syncTfCard(true); lodStatus(); aria(); if (typeof hzSoon === "function") hzSoon(); if (!skipRender) render();
  }
  function stepFades(now) {
    let active = false;
    for (const [slot, t0] of FADE) { if (slot.startsWith("init:")) continue;
      const ss = [SLOT.gas, SLOT.w, SLOT.vel, SLOT.stars].find(s => s.includes(slot)), set = [ss, haveOf(ss)];
      const f = Math.min(1, (now - t0) / 300), comp = ["x", "y", "z"][set[0].indexOf(slot)]; set[1][comp] = Math.max(f, 0.001);
      if (f >= 1) FADE.delete(slot); else active = true; }
    return active;
  }
  /* vel3d: a velocity level is bound when both the packed cube and its weight are */
  const velSt = (st, L) => { const a = st("vel", "", L), b = st("gas", boundW, L); return a === "bound" && b === "bound" ? "bound" : a === "loading" || b === "loading" ? "loading" : "absent"; };
  function levels() {
    const st = (kind, k, L) => { const key = keyOf(kind, k, L); return hasRealTex(key) && isBound(key) ? "bound" : PEND.has(key) ? "loading" : "absent"; };
    return {gas: Object.fromEntries(GAS_L.map(L => [L, mode === "emission" ? st("cloudy", emisLine, L) : !species ? "absent" : isVel(species) ? velSt(st, L) : st("gas", species, L)])), stars: Object.fromEntries(STAR_L.map(S => [S, st("stars", "", S)]))};
  }
  /* tune2 download progress: the stage message while the first field level loads, the LOD line for the rest */
  let progT = 0, progMsg = null;
  function progressSoon() { if (!progT) progT = setTimeout(() => { progT = 0; lodStatus(); if (progMsg) progMsg(); }, 200); }
  const progOf = keys => keys.reduce((a, k) => { const p = PROG.get(k); return p ? [a[0] + p.got, a[1] + p.total] : a; }, [0, 0]);
  let lastLod = "";
  const inexactKeys = new Set();   /* cubes drawn from a WebP decode that failed the sha256 check and had no gzip copy */
  function lodStatus() {
    const lv = levels(), mark = s => (s === "bound" ? "✓" : s === "loading" ? "…" : "–");
    const activeLabel = mode === "emission" ? (cloudyLineMeta(emisLine)?.label || emisLine) : lab(species);
    /* Phase 3 (C12): one fact per line, no dot separators */
    let t = (species || mode === "emission") ? `gas ${activeLabel}  ${GAS_L.map(L => `${L} ${mark(lv.gas[L])}`).join("  ")}` + (layer.stars ? `\nstars  ${STAR_L.map(S => `${S} ${mark(lv.stars[S])}`).join("  ")}` : "\nstars off") +
      `\ngrid ${nCube}^3  GPU ${mb(gpuBytes())}` + (docked === "thumb" ? "  thumbnail" : `  ${movGov.rung.name}`) : "";
    if (t && inexactKeys.size) t += `\nINEXACT decode: ${[...inexactKeys].map(k => k.split("|").slice(1).join(" ")).join(", ")}`;
    const [g, tot] = progOf([...PROG.keys()]); if (t && budgetDropped.length) t += `\nGPU budget: ${budgetDropped.join(", ")} skipped`; if (t && tot) t += `\ndownloading ${mb(g)} of ${mb(tot)}`;
    if (t && HZ?.state === "loading") t += "\nnative detail …"; else if (t && HZ?.state === "shown" && HZ.cur) t += `\nnative detail ${HZ.cur.n}^3 ${HZ.cur.deposition}`;
    if (t !== lastLod) { q("#v3-lod").textContent = lastLod = t; }
    /* final: once the field is shown, a small progress note while the finer levels of the current view stream in */
    if ((species || mode === "emission") && (!wanted || wanted === species)) {
      const plan = lodQ.plan, failed = lodQ.failed;
      const own = mode === "emission" ? `cloudy|${emisLine}|` : isVel(species) ? "vel||" : `gas|${species}|`;
      const rest = plan.filter(x => !hasRealTex(x) && !failed.has(x));
      const tot2 = rest.reduce((a, x) => a + (PROG.get(x)?.total ?? dlBytes(x)), 0), got2 = rest.reduce((a, x) => a + (PROG.get(x)?.got ?? 0), 0);
      const realCount = plan.filter(x => hasRealTex(x)).length;
      const frac = tot2 > 0 ? Math.max(0, Math.min(0.98, got2 / tot2)) : (plan.length > 0 ? realCount / plan.length : 0.2);
      const hud = lodProgressState(plan.map(x => { const L = x.split("|")[2];
        return {level: L, n: manifest.levels?.[L]?.n ?? cubeOf(x)?.n ?? nCube, real: hasRealTex(x), failed: failed.has(x), own: x.startsWith(own)}; }), frac);
      if (hud) updateLodHud(hud.stage, {...hud.opts, fieldLabel: activeLabel, field: species});
      if (rest.length) {
        /* while only the placeholder is up, progMsg reports the first level's download instead */
        if (hud?.stage !== LOD_STAGE_INSTANT_PRIOR && (!msgEl.textContent || msgEl.dataset.prog)) {
          const lvls = [...new Set(rest.map(x => x.split("|")[2]))].join(", ");
          say(`${activeLabel} shown, loading ${lvls} for this view, ${mb(got2)} of ${mb(tot2)}`, false, false, "", true);
        }
      } else clearProg();
    }
  }
  const cubeOf = key => { const [kind, kk, L] = key.split("|"); return kind === "stars" ? manifest?.stars?.cubes?.[L] : manifest?.gas?.fields?.[kk]?.cubes?.[L]; };
  /* final (cold first load): one staged queue. `plan` = the keys the current view uses, in priority order; at most LOAD_PAR
     cubes download at once (the first-frame keys always start at once, with network priority 0), each finished cube is bound
     and drawn, and keys a newer plan no longer names are not started. ensure() resolves when the wanted field's first level
     (L0, plus its nH weights for T / Z) is bound. */
  const LOAD_PAR = mobile || deviceMemory < 4 ? 1 : 3;
  const lodQ = createLodQueue({par: LOAD_PAR, isReady: hasRealTex, isPending: key => PEND.has(key),
    isStopped: () => disposed || !loader,
    fetch: (key, prio) => getTex(key, prio, activeFieldAbort?.signal || null),
    onLoaded: key => { (stats.boundAt ||= {})[key] ??= Math.round(performance.now()); },
    onFailed: (key, x) => { if (x instanceof HostError) hostErr = x; },
    onSettled: () => bindAll()});
  const waitKey = key => lodQ.wait(key);
  async function ensure() {
    if (!manifest) return false;
    const k = wanted || species, {keys} = needed(k);
    const first = keys.find(x => x.startsWith(mode === "emission" ? `cloudy|${emisLine}|` : isVel(k) ? "vel||" : `gas|${k}|`));
    const wk = mode === "emission" ? null : isVel(k) ? velW : (weighted(k) && mode === "integral") ? "nH" : emisKey(k);
    const firstKeys = first ? [first, ...(wk ? [keyOf("gas", wk, first.split("|")[2])] : [])].filter(x => keys.includes(x)) : [];
    lodQ.setPlan(keys, firstKeys); lodStatus();
    await Promise.all(firstKeys.map(waitKey));
    return true;
  }
  /* fix-ui FE-06: WebGL context loss. three.js rebuilds its GL state on restore and re-uploads every texture that still
     has its bytes; the cubes dropped theirs after upload, so they are dropped here and requested again (from CacheStorage) */
  let ctxLost = false, losses = 0, restoreTimer = 0, gaveUp = false, disposed = false;
  const giveUp = () => {
    if (gaveUp || disposed) return; gaveUp = true; clearTimeout(restoreTimer);
    el.classList.add("v3d-gl-off");
    say("This device ran out of graphics memory for the 3D view. The spectra, sightlines and ray picking still work. Reload the page to try 3D again with lighter settings.", true);
    try { viewer?.hooks?.onGLOff?.(); } catch { /* none */ }
  };
  const onCtxLost = ev => {
    if (disposed) return;
    ev.preventDefault(); ctxLost = true; losses++;
    if (calPoll) { cancelAnimationFrame(calPoll); calPoll = 0; }
    clearCalQueries();
    /* one lost context on the high tier is restored lighter in place and not remembered (Safari drops contexts under memory
       pressure); a loss off the high tier, or a second loss in this load, marks the page lite, and a second one also the session (15 min) */
    const nLost = window.tngLostN = (window.tngLostN || 0) + 1;
    if (pageTier() !== "high" || nLost >= 2) {
      window.tngLost = true;
      if (nLost >= 2 && RQ !== "full") try { sessionStorage.setItem(LITE_KEY, String(Date.now())); } catch { /* private mode */ }
      window.tngTier?.apply();
    }
    if (losses >= 2) { giveUp(); return; }
    say("The 3D view ran short of graphics memory. Restoring it with lighter settings…", true);
    clearTimeout(restoreTimer); restoreTimer = setTimeout(giveUp, 4000); };
  const onCtxRestored = () => {
    if (disposed) return;
    ctxLost = false; clearTimeout(restoreTimer);
    if (gaveUp) return;
    /* lighter from here on: pixel ratio 1 or less, no stars, half the texture budget */
    BUDGET = Math.min(BUDGET, 128e6); layer.stars = false;
    prCap = Math.min(prCap, 1); PR = Math.min(PR, 1); exactPR = Math.min(exactPR, 1);
    syncMovingRung(); setPR(exactPR);
    for (const [key, it] of [...TEX]) if (!it.tex.image?.data) TEX.delete(key);
    for (const sl of [...SLOT.gas, ...SLOT.w]) U[sl].value = RM.empty1; for (const sl of [...SLOT.stars, ...SLOT.vel]) U[sl].value = RM.empty4;
    U.uGasHave.value.set(0, 0, 0); U.uWHave.value.set(0, 0, 0); U.uStarHave.value.set(0, 0, 0); U.uVelHave.value.set(0, 0, 0); FADE.clear();
    lastCmap = null; lastCmapSpecies = null; calibrated = ""; accK = 0;
    if (!manifest || !species) { say(""); render(); return; }
    bindAll(); applyTf();
    ensure().then(() => { bindAll(); say(""); }).catch(x => { if (x instanceof HostError) hostMessage(x); else say(`Could not restore the 3D view: ${x.message}`, true); }); };
  canvas.addEventListener("webglcontextlost", onCtxLost);
  canvas.addEventListener("webglcontextrestored", onCtxRestored);
  function hostMessage(x) {
    const host = x.host || "the data host";
    say(`The 3D data host (${host}) is unreachable. Sightlines, ray picking and the spectra still work.`, true, false, x.message.slice(0, 300));
  }
  async function setSpecies(k, sOpts = {}) {
    if (!manifest) { say(viz ? `3D data not available${manErr ? ` (${manErr})` : ""}. Sightlines, ray picking and the spectra still work.` : "3D data not published for this build. Sightlines, ray picking and the spectra still work.", false); return false; }
    if (!canShow(k)) { const x = specOf(k);   // Phase 3: an ion whose cubes are not built yet (or an unknown key): no exception
      viewer.loadError = {key: k, message: x ? x.reason || "not available" : `unknown field ${k}`};
      if (x) say(`${x.reason.charAt(0).toUpperCase()}${x.reason.slice(1)}.`, false, true); markSpecies(species); return false; }
    const vel = isVel(k), firstKey = L => (vel ? keyOf("vel", "", L) : keyOf("gas", k, L));
    /* back to the field still shown: re-plan its levels (another field's plan may have replaced them); a velocity view
       whose Weight changed meanwhile takes the full path, so the new weights load and are switched in */
    if (species === k && (hasRealTex(firstKey("L0")) || hasRealTex(firstKey("L1"))) && (!vel || boundW === velW)) {
      if (wanted !== k) { loadTok++; wanted = k; progMsg = null; clearProg(); ensure().catch(() => {}); } markSpecies(k); thumbLabel(); return true; }
    const tok = ++loadTok; wanted = k; markSpecies(k); viewer.loadError = null;
    /* Cancel any stale in-flight fetches from the previous field/snapshot */
    if (activeFieldAbort) { try { activeFieldAbort.abort(); } catch { /* ignore */ } }
    activeFieldAbort = new AbortController();
    /* σ_los has no volume rendering; non-emissivity fields have no emission SB view: switch to integral mode if incompatible */
    const toInteg = !modeOk(k, mode) && setMode("integral"), modeNote = toInteg ? (k === "sigmalos" ? ", integral mode: the dispersion has no volume view" : ", integral mode: this field has no emission view") : "";
    /* final: the first frame waits for L0 alone (the coarse, whole-halo level); L1 and the rest follow (ensure / pump) */
    const cubes = fld(vel ? "vx" : k).cubes, L1st = cubes.L0 ? "L0" : "L1";
    const k1 = firstKey(L1st), tot1 = dlBytes(k1);
    /* Wave 85A Frame 0: a procedural placeholder shape (a few ms, not simulation data) keeps the canvas from being blank
       until the first real level is bound; it is dropped on success and unbound on failure (finishUpgrade) */
    const prevSpecies = species;
    const seededPrior = !vel && mode !== "emission" && !hasRealTex(k1) && seedInstantPrior(k, L1st);
    if (seededPrior) {
      species = k;
      bindAll(true);
      syncTfInputs();
      applyTf();
      draw(true);
      updateLodHud(LOD_STAGE_INSTANT_PRIOR, {progress: 0.1, fieldLabel: lab(k), field: k});
    }
    say(`loading ${lab(k)} (${L1st}, ${mb(tot1)})${modeNote}…`, false, false, "", true); announce(`loading ${lab(k)}${modeNote}`);
    progMsg = () => { if (tok !== loadTok || (species === k && hasRealTex(k1))) { progMsg = null; return; } const p = PROG.get(k1);
      if (p) {
        const frac = p.total > 0 ? Math.min(0.95, p.got / p.total) : 0.25;
        if (seededPrior) updateLodHud(LOD_STAGE_INSTANT_PRIOR, {progress: frac, fieldLabel: lab(k), field: k});   // no placeholder: the HUD keeps the field still shown
        say(`loading ${lab(k)} (${L1st}), ${mb(p.got)} of ${mb(p.total)}…`, false, false, "", true);
      } else if (hasRealTex(k1) || PEND.has(k1)) say(`preparing ${lab(k)}…`, false, false, "", true); };
    const finishUpgrade = (async () => {
      try {
        const t0 = performance.now(); stats.speciesAt ??= Math.round(t0);
        /* a Weight change while this view loads re-plans without a new token and cancels this wait (its old weight key left
           the plan): wait again for the current plan rather than report a false failure */
        for (;;) { try { await ensure(); break; } catch (x) { if (!(x?.cancelled && tok === loadTok)) throw x; } }
        if (tok !== loadTok) return false;
        dropPriors();   // real data is in: no placeholder cube (stars or weights included) stays bound beside it
        species = k; if (vel) boundW = velW; bindAll(); if (!vel) freeVel(); syncTfInputs(); applyTf(); tfUrl();
        if (rangeState.auto || rangeState.sigmaClip) applyAutoRange({forceSnap: true});
        else { const fk = activeFieldKey(), sCur = fieldTf(species); rangeState.lastFieldKey = fk; rangeState.emaLo = sCur.lo; rangeState.emaHi = sCur.hi; }
        const gl = renderer.getContext(), t1 = performance.now(); draw(true); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
        stats.firstFrameMs = performance.now() - t1; stats.firstBindMs = t1 - t0; stats.firstFrameAt ??= Math.round(performance.now());
        if (toInteg) { const m = `${lab(k)} shown${modeNote}.`; say(m, false, true); setTimeout(() => { if (msgEl.textContent === m) say(""); }, 5000); } else say(""); announce(`${lab(k)} shown${modeNote}`); hostErr = null; lodStatus(); thumbLabel(); spinKick();
        setTimeout(() => { ensure().catch(() => {}); calibrate(); }, 0);
        return true;
      } catch (x) {
        if (tok !== loadTok || x?.cancelled) return false;
        progMsg = null; viewer.loadError = {key: k, message: x.message};
        /* the placeholder is never left on screen as if it were this field: unbind it, go back to the field shown before */
        const fakeShown = !!species && GAS_L.some(L => TEX.get(keyOf("gas", species, L))?.prior);
        dropPriors();
        if (fakeShown) {
          const realOf = sp => !!sp && GAS_L.some(L => hasRealTex(isVel(sp) ? keyOf("vel", "", L) : keyOf("gas", sp, L)));
          species = realOf(prevSpecies) ? prevSpecies : null;
          if (lodHudState?.stage === LOD_STAGE_INSTANT_PRIOR) hideLodHud();
          bindAll(); syncTfInputs(); applyTf();   // range, colour map and legend follow the field shown again
        } else bindAll();   // a dropped placeholder weight or star cube must not stay bound in its slot
        wanted = species; markSpecies(species || null);
        if (species) ensure().catch(() => {});   // re-plan the field still shown, so the HUD and queue follow its levels, not the failed ones
        if (x instanceof HostError) hostMessage(x);
        else say(`Could not load ${lab(k)}: ${String(x.message).replace(/\.?$/, ".")}` + (species ? ` Still showing ${lab(species)}.` : ""), true);
        return false;
      }
    })();
    if (seededPrior && sOpts.nonBlocking) {
      thumbLabel(); spinKick();
      return true;
    }
    return finishUpgrade;
  }
  /* fix-ui V8: the gas-field options carry the unit of what is drawn (a column in integral mode, a density in volume mode) */
  /* fix-ui V8 / Phase 3: each field button's tooltip names what is drawn and its unit (a column in integral mode) */
  function speciesUnits() { for (const i of ctlBox.querySelectorAll('input[name="v3-species"]')) { const f = fld(i.value), x = specOf(i.value); if (!f || !x) continue;
    const u = mode === "emission" ? "erg s^-1 cm^-2 arcsec^-2"
      : mode === "integral" && !weighted(i.value) ? (f.proj?.units || "cm^-2") : f.units;
    i.dataset.tip = fieldTip(x, mode, u); } }
  function setMode(m) { if (!["integral", "emission", "volume"].includes(m)) return false; if (m === mode) return true;
    if (!modeOk(wanted || species, m)) { markMode(mode); say(m === "emission" ? "Emission mode requires nH and T cubes." : "The line-of-sight dispersion is a property of the whole ray, so it has no volume view.", false, true); return false; }
    mode = m; markMode(m); speciesUnits();
    if (species || m === "emission") {
      syncTfInputs(); applyTf();
      if (m === "emission") {
        const ln = cloudyLineMeta(emisLine);
        const hasL0 = TEX.has(keyOf("cloudy", emisLine, "L0")) || TEX.has(keyOf("cloudy", emisLine, "L1"));
        if (!hasL0) say(`computing ${ln.label} emission (CLOUDY c17.03)…`, false, false, "", true);
        ensure().then(() => { if (mode === "emission") { bindAll(); applyTf(); if (rangeState.auto || rangeState.sigmaClip) applyAutoRange({forceSnap: true}); clearProg(); } })
          .catch(x => { if (!x?.cancelled) say(`Could not compute ${ln.label} emission: ${x.message}`, true); });
      } else {
        ensure().catch(() => {}); bindAll();
        if (rangeState.auto || rangeState.sigmaClip) applyAutoRange({forceSnap: true});
        if (m === "volume" && studioVolumeBounds && species && !isVel(species)) {
          const volPatch = {};
          if (Number.isFinite(studioVolumeBounds.lo)) volPatch.lo = studioVolumeBounds.lo;
          if (Number.isFinite(studioVolumeBounds.hi)) volPatch.hi = studioVolumeBounds.hi;
          if (Object.keys(volPatch).length > 0) setTransfer(volPatch);
        }
      }
    } else { syncVelUi(); aria(); render(); } tfUrl(); return true; }
  function setEmissionLine(lineId) {
    const ln = cloudyLineMeta(lineId);
    const changed = ln.id !== emisLine;
    emisLine = ln.id;
    const sel = q("#v3-emis-line"); if (sel) sel.value = emisLine;
    if (mode === "emission" && manifest) {
      if (changed) { syncTfInputs(); applyTf(); }
      const hasL0 = TEX.has(keyOf("cloudy", emisLine, "L0")) || TEX.has(keyOf("cloudy", emisLine, "L1"));
      if (!hasL0) say(`computing ${ln.label} emission (CLOUDY c17.03)…`, false, false, "", true);
      ensure().then(() => { if (mode === "emission" && emisLine === ln.id) { bindAll(); applyTf(); if (rangeState.auto || rangeState.sigmaClip) applyAutoRange({forceSnap: true}); clearProg(); announce(`${ln.label} emission shown`); } })
        .catch(x => { if (!x?.cancelled) say(`Could not compute ${ln.label} emission: ${x.message}`, true); });
      tfUrl();
    }
    return true;
  }
  function setStars(o = {}) {
    if (o.on !== undefined) layer.stars = !!o.on && !!manifest?.stars;
    if (o.dust !== undefined) layer.dust = !!o.dust;
    if (o.dustLaw && DUST_LAWS[o.dustLaw]) layer.dustLaw = o.dustLaw;
    const dustStr = o.dustStrength ?? o.dustOpacity;
    if (Number.isFinite(+dustStr) && dustStr !== null && dustStr !== undefined) {
      layer.dustStrength = Math.min(2.0, Math.max(0, +dustStr));
      studioDustStrength = layer.dustStrength;
    }
    const mixVal = o.mix ?? o.starMix;
    if (Number.isFinite(+mixVal) && mixVal !== null && mixVal !== undefined) layer.starMix = Math.min(1, Math.max(0, +mixVal));
    if (Number.isFinite(+o.Q) && o.Q) layer.Q = Math.min(40, Math.max(0.5, +o.Q));
    if (Number.isFinite(+o.sat) && o.sat !== null && o.sat !== undefined) layer.sat = Math.min(3, Math.max(0, +o.sat));
    const mu0Val = o.mu0 ?? o.starMu0;
    if (Number.isFinite(+mu0Val) && mu0Val) layer.mu0 = Math.min(28, Math.max(14, +mu0Val));
    if (Number.isFinite(+o.gasMix) && o.gasMix !== null && o.gasMix !== undefined) layer.gasMix = Math.min(1, Math.max(0, +o.gasMix));
    const crispVal = o.crispness ?? o.starCrispness;
    if (Number.isFinite(+crispVal) && crispVal !== null && crispVal !== undefined) layer.starCrispness = Math.min(2.5, Math.max(0.2, +crispVal));
    const ptVal = o.pointSize ?? o.starPointSize;
    if (Number.isFinite(+ptVal) && ptVal !== null && ptVal !== undefined) {
      layer.starPointSize = Math.min(3.0, Math.max(0.5, +ptVal));
      studioStarPointSize = layer.starPointSize;
    }
    const bloomVal = o.bloomStrength ?? o.starBloom;
    if (Number.isFinite(+bloomVal) && bloomVal !== null && bloomVal !== undefined) layer.starBloom = Math.min(1.5, Math.max(0, +bloomVal));
    q("#v3-stars").checked = layer.stars; if (q("#v3-dust")) q("#v3-dust").checked = layer.dust;
    if (q("#v3-dust-law")) q("#v3-dust-law").value = layer.dustLaw;
    q("#v3-starmix").value = layer.starMix; q("#v3-starmix-o").textContent = layer.starMix.toFixed(2);
    q("#v3-mu0").value = layer.mu0; q("#v3-mu0-o").textContent = layer.mu0.toFixed(1); q("#v3-gasmix").value = layer.gasMix; q("#v3-gasmix-o").textContent = layer.gasMix.toFixed(2); fillRanges();
    if (U.uDust) U.uDust.value = layer.dust ? layer.dustStrength : 0.0;
    if (U.uStarCrisp) U.uStarCrisp.value = layer.starCrispness;
    if (U.uStarBloom) U.uStarBloom.value = layer.starBloom;
    const dl = DUST_LAWS[layer.dustLaw] || DUST_LAWS.skirt;
    if (U.uDustVec) U.uDustVec.value.set(...dl.vec);
    if (U.uDustScat) U.uDustScat.value = dl.scat;
    /* tune2: no star request before the first gas field is wanted, so a cold first load fetches the gas L1 cube first */
    if (manifest && (species || wanted)) { ensure().catch(x => { if (x instanceof HostError) hostMessage(x); }); bindAll(); }
    legend(); aria(); render(); viewer?.hooks?.starsChanged?.(layer.stars);
    return {...layer};
  }
  function setGuides(o = {}) { if (o.ring !== undefined) guides.visible = !!o.ring; if (o.scale !== undefined) scaleOn = !!o.scale;
    q(".v3d-leg .gd").hidden = !guides.visible; if (guides.visible) { ringR = 0; guideFit(); }
    q("#v3-guides").checked = guides.visible; q("#v3-scale").checked = scaleOn; render(); return {ring: guides.visible, scale: scaleOn}; }
  let scaleOn = true;

  /* vel3d: the Field card's rows follow the view: low / high (log windows) for the gas and ion fields; the ±W window and
     the Weight control for the velocity views; the colour list offers the diverging map for signed views */
  let cmapSet = "";
  function syncVelUi() { const emis = mode === "emission", v = velView(species), vs = !emis && !!v;
    q("#v3-lo-row").hidden = q("#v3-hi-row").hidden = vs; q("#v3-vw-row").hidden = q("#v3-weight-row").hidden = !vs;
    const er = q("#v3-emis-row"), es = q("#v3-emis-line");
    if (er) er.hidden = !emis;
    if (es) { es.disabled = !manifest || !emisOk(); es.value = emisLine; }
    const want = !vs ? "field" : v.signed ? "signed" : "unsigned", names = want === "field" ? CMAPS : VEL_NAMES[want];
    if (cmapSet !== want) { const sel = q("#v3-cmap"); sel.textContent = ""; for (const c of names) { const o = document.createElement("option"); o.value = c; o.textContent = c; sel.appendChild(o); } cmapSet = want; }
    q("#v3-cmap").disabled = !manifest || names.length < 2; q("#v3-cmap-row").style.visibility = manifest && names.length < 2 ? "hidden" : "";   // a one-map list (signed views) is no choice: row hidden, its space kept
    for (const i of ctlBox.querySelectorAll('input[name="v3-mode"]')) { const off = !manifest || !modeOk(species, i.value); i.disabled = off;
      i.dataset.tip = off && manifest ? (i.value === "emission" ? "Emission mode requires nH and T cubes" : "Integral only: the dispersion belongs to the whole ray")
        : i.value === "integral" ? (vs ? `Weighted ${species === "sigmalos" ? "spread" : "mean"} velocity along each ray` : "Projected map: column or weighted mean along each ray")
        : i.value === "emission" ? "CLOUDY c17.03 line emission surface brightness along each ray"
        : vs ? "Colour from the velocity, opacity from the weight density" : "Ray-marched emission and absorption through a transfer function"; }
    if (!vs) return;
    const s = fieldTf(species), r = q("#v3-vw"); r.min = VEL_WMIN; r.max = Math.max(VEL_WMIN, Math.round(VELI.V)); r.value = s.W;
    q("#v3-vw-o").textContent = v.signed ? `±${Math.round(s.W)}` : `${Math.round(s.W)}`; r.setAttribute("aria-valuetext", `${v.signed ? "plus or minus " : "0 to "}${Math.round(s.W)} km/s`);
    const ws = q("#v3-weight"); if (ws.options.length !== WEIGHTS.length) { ws.textContent = "";
      for (const k of WEIGHTS) { const o = document.createElement("option"); o.value = k; o.textContent = k === "nH" ? "nH (all gas)" : lab(k); ws.appendChild(o); } }
    ws.value = velW; }
  function syncTfInputs() { if (!manifest || (!species && mode !== "emission")) return; syncVelUi();
    if (mode !== "emission" && isVel(species)) { const s = fieldTf(species); q("#v3-cmap").value = s.cmap; q("#v3-op").value = s.opacity; q("#v3-op-o").textContent = (+s.opacity).toFixed(2);
      q("#v3-op").disabled = mode !== "volume"; fillRanges(); syncTfCard(); return; }
    const s = fieldTf(species), [a, b] = winRange(species);
    for (const id of ["#v3-lo", "#v3-hi"]) { const i = q(id); i.min = a; i.max = b; }
    q("#v3-lo").value = s.lo; q("#v3-hi").value = s.hi; q("#v3-op").value = s.opacity; q("#v3-cmap").value = s.cmap;
    q("#v3-lo-o").textContent = (+s.lo).toFixed(1); q("#v3-hi-o").textContent = (+s.hi).toFixed(1); q("#v3-op-o").textContent = (+s.opacity).toFixed(2);
    q("#v3-op").disabled = mode !== "volume"; fillRanges(); syncTfCard(); }
  let lastCmap = null, lastCmapSpecies = null;
  function applyTf() { if (!manifest || (!species && mode !== "emission")) return; const emis = mode === "emission", s = fieldTf(species);
    U.uWin.value.set(s.lo, s.hi); U.uOpacity.value = +s.opacity; U.uMode.value = mode === "volume" ? 1 : emis ? 2 : 0; U.uKind.value = emis ? 0 : weighted(species) ? 1 : 0;
    if (emis && U.uEmisOffset) U.uEmisOffset.value = cloudySbOffset((app.config?.galaxy || G)?.redshift ?? 0);
    U.uFadeDex.value = emis ? 1.0 : fadeDex(species); U.uVolK.value = VOL.k; U.uVolGain.value = VOL.gain;
    /* vel3d: the view, and the weight's log window: its column floor (the field's own integral low) in integral mode, its
       volume window in volume mode; the soft floor fades like the weight field's own map */
    const v = emis ? null : velView(species); U.uVq.value = v ? v.q : 0;
    if (v) { const f = fld(boundW); U.uKind.value = 0; U.uFadeDex.value = fadeDex(boundW); U.uVolGain.value = 1;   // gain 1: the velocity LUT is already light; 1.8 clipped its hues toward white
      if (mode === "volume") U.uWWin.value.set(...f.vol_window); else { const lo = WIN_DEFAULT[boundW]?.lo ?? f.proj.vmin; U.uWWin.value.set(lo, Math.max(lo + 1, WIN_DEFAULT[boundW]?.hi ?? f.proj.vmax)); } }
    if (species !== lastCmapSpecies && lastCmap === "__studio_custom__") lastCmap = null;
    if (s.cmap !== lastCmap && (lastCmap !== "__studio_custom__" || !!v)) { RM.lutTex.image.data.set(lut(s.cmap)); RM.lutTex.needsUpdate = true; lastCmap = s.cmap; }
    lastCmapSpecies = species;
    applyTfMode(); legend(); aria(); render(); }
  /* ---- tf3d: transfer-function volume mode ----
     uTF = tf.js buildTF(state, colour map, state.win) (256 values x 64 gradient rows); the other uniforms from tfUniforms.
     Emission (raymarch.js): colour c and opacity from uTF at the colour field's log value (and gradient magnitude in 2D),
     times (w / w_ref)^gamma with w the emissivity field (bound as uW*) and log10 w_ref = a tenth of the way up its volume window
     (tf.js defaultWRef); uTFW stays 0 until a level of that field is bound, so the view never draws unweighted bands */
  const tfTex = RM.tfTex || (() => { const t = new T.DataTexture(new Uint8Array(TF_W * TF_H * 4), TF_W, TF_H, T.RGBAFormat, T.UnsignedByteType);
    t.minFilter = t.magFilter = T.LinearFilter; t.wrapS = t.wrapT = T.ClampToEdgeWrapping; t.needsUpdate = true; if (U.uTF) U.uTF.value = t; return t; })();
  let tfBaked = "", tfRow = null;
  let studioTf2d = null;
  let studioTf2dTex = null;
  function applyStudioTf2dUniforms() {
    if (!studioTf2d?.enabled || !U) return false;
    if (U.uTFOn) U.uTFOn.value = 1;
    if (U.uTF2D) U.uTF2D.value = 1;
    const volS = species ? fieldTf(species, "volume") : null;
    if (U.uTFWin) {
      if (volS && Number.isFinite(+volS.lo) && Number.isFinite(+volS.hi)) {
        U.uTFWin.value.set(+volS.lo, +volS.hi);
      } else if (U.uWin?.value) {
        U.uTFWin.value.set(U.uWin.value.x, U.uWin.value.y);
      }
    }
    if (U.uGradMax) U.uGradMax.value = studioTf2d.gradMax;
    if (U.uShade) U.uShade.value = studioTf2d.shade;
    if (U.uTFW) U.uTFW.value = 0;
    if (U.uGamma) U.uGamma.value = 0;
    return true;
  }
  function setTransferFunction2D(msg = {}) {
    const enabled = Boolean(msg && msg.enabled && msg.lut && msg.lut.rgba);
    if (!enabled) {
      studioTf2d = null;
      if (studioTf2dTex) {
        if (U.uTF && U.uTF.value === studioTf2dTex) U.uTF.value = tfTex;
        studioTf2dTex.dispose?.();
        studioTf2dTex = null;
      }
      tfBaked = "";
      applyTfMode();
      render();
      return { enabled: false, presetId: null };
    }
    const w = Math.max(2, Math.round(Number(msg.lut.valueBins) || TF_W));
    const h = Math.max(2, Math.round(Number(msg.lut.gradientBins) || TF_H));
    const raw = msg.lut.rgba instanceof Uint8Array ? msg.lut.rgba : new Uint8Array(msg.lut.rgba);
    const expected = w * h * 4;
    if (raw.length < expected) return { enabled: false, presetId: null };
    if (tfTex?.image?.data?.length === expected) {
      if (studioTf2dTex) {
        studioTf2dTex.dispose?.();
        studioTf2dTex = null;
      }
      tfTex.image.data.set(raw.subarray(0, expected));
      tfTex.needsUpdate = true;
      if (U.uTF && U.uTF.value !== tfTex) U.uTF.value = tfTex;
    } else if (T?.DataTexture) {
      if (studioTf2dTex) studioTf2dTex.dispose?.();
      studioTf2dTex = new T.DataTexture(new Uint8Array(raw.subarray(0, expected)), w, h, T.RGBAFormat, T.UnsignedByteType);
      studioTf2dTex.minFilter = studioTf2dTex.magFilter = T.LinearFilter;
      studioTf2dTex.wrapS = studioTf2dTex.wrapT = T.ClampToEdgeWrapping;
      studioTf2dTex.needsUpdate = true;
      if (U.uTF) U.uTF.value = studioTf2dTex;
    }
    const shading = msg.config?.shading || {};
    const gradEmph = Number.isFinite(+shading.gradientEmphasis) ? Math.max(0.25, Math.min(4.0, +shading.gradientEmphasis)) : 1.0;
    const gradMax = Math.max(0.08, Math.min(2.0, 0.5 / gradEmph));
    const diff = Number.isFinite(+shading.diffuse) ? Math.max(0, Math.min(1, +shading.diffuse)) : 0.62;
    const spec = Number.isFinite(+shading.specular) ? Math.max(0, Math.min(1, +shading.specular)) : 0.25;
    const shade = Math.max(0, Math.min(1, diff * 0.7 + spec * 0.5));
    studioTf2d = {
      enabled: true,
      presetId: typeof msg.presetId === "string" ? msg.presetId : "custom",
      gradMax,
      shade,
      width: w,
      height: h,
    };
    if (mode !== "volume" && (!species || modeOk(species, "volume"))) {
      setMode("volume");
    }
    applyStudioTf2dUniforms();
    render();
    return { enabled: true, presetId: studioTf2d.presetId, width: w, height: h };
  }
  function applyTfMode() { if (studioTf2d?.enabled) { applyStudioTf2dUniforms(); return; } const on = !!manifest && tfOn();
    if (U.uTFOn) U.uTFOn.value = on ? 1 : 0; if (!on) return;
    const st = tfs[species], f = fld(species), cm = fieldTf(species, "volume").cmap, key = encodeTF(st) + "|" + cm;
    if (key !== tfBaked) { const b = buildTF(st, lut(cm), st.win); tfTex.image.data.set(b); tfTex.needsUpdate = true; tfBaked = key;
      /* the legend row: row 0, or in 2D per value the gradient row of highest opacity (row 0 of a gradient-limited band is empty) */
      tfRow = b.slice(0, TF_W * 4); if (st.twoD) for (let i = 0; i < TF_W; i++) for (let j = 1; j < TF_H; j++) { const o = 4 * (j * TF_W + i); if (b[o + 3] > tfRow[4 * i + 3]) tfRow.set(b.subarray(o, o + 4), 4 * i); } }
    const ek = emisKey(), u = tfUniforms(st, {vmin: f.vmin, vmax: f.vmax, wRef: ek ? defaultWRef(fld(ek)) : 0});
    if (!ek || !GAS_L.some(L => isBound(keyOf("gas", ek, L)))) { u.uTFW = 0; u.uGamma = 0; }
    for (const [k, v] of Object.entries(u)) if (U[k]) { if (Array.isArray(v)) U[k].value.set(...v); else U[k].value = v; } }
  /* the card: shown in volume mode for a scalar field; histogram of the finest of L1 / L0 loaded (L1 = the inner
     +-100 kpc), recomputed only when the field, window or gradient scale changes (soft = from bindAll: skip if unchanged) */
  let tfCardKey = "", tfH2 = {key: "", h: null};
  const tfLevel = k => TEX.get(keyOf("gas", k, "L1"))?.codes ? TEX.get(keyOf("gas", k, "L1")) : TEX.get(keyOf("gas", k, "L0"));
  function tfHist2(k, st) { const it = tfLevel(k), n = it?.sub ? Math.round(Math.cbrt(it.sub.length)) : 0; if (!n) return null;
    const l0 = it === TEX.get(keyOf("gas", k, "L0")) && !TEX.get(keyOf("gas", k, "L1"))?.codes;
    const f = fld(k), gm = st.gmax || GMAX_DEFAULT, key = `${k}|${n}|${l0}|${st.win}|${gm}`;
    /* the shader's gradient is in dex per L1 voxel (raymarch.js gradAt). The copy has half the resolution: its central
       differences span two voxels, so gmax doubles on L1; an L0 voxel is 4 L1 voxels wide, so on L0 it is 8 gmax */
    if (tfH2.key !== key) tfH2 = {key, h: histogram2D(it.sub, n, f.vmin, f.vmax, st.win, (l0 ? 8 : 2) * gm, 128, 32, 1)};
    return tfH2.h; }
  /* fix UX3: while the TF is on and has no ramp (Iso, THOR, custom bands) the Field card's low / high edit the TF window
     (st.win: the editor's x axis and uTFWin, a zoom); the colours select is off when every band has its own colour */
  const tfWinMode = () => !!species && tfOn() && !tfs[species].ramp;
  function tfWinUi() { if (!manifest || !species) return;
    if (isVel(species)) { q("#v3-cmap").disabled = false; q("#v3-cmap").dataset.tip = "Colour map of the velocity"; return; }
    const tw = tfWinMode(), ts = tfs[species], s = fieldTf(species), lo = tw ? ts.win[0] : s.lo, hi = tw ? ts.win[1] : s.hi;
    q("#v3-lo").value = lo; q("#v3-hi").value = hi; q("#v3-lo-o").textContent = (+lo).toFixed(1); q("#v3-hi-o").textContent = (+hi).toFixed(1);
    q("#v3-lo").dataset.tip = tw ? "Low edge of the transfer-function window, log10" : "Bottom of the colour scale, log10 of the field";
    q("#v3-hi").dataset.tip = tw ? "High edge of the transfer-function window, log10" : "Top of the colour scale, log10 of the field";
    const fixed = tfOn() && !ts.ramp && ts.bands.length > 0 && ts.bands.every(b => b.rgb), c = q("#v3-cmap");
    c.disabled = !manifest || fixed; c.dataset.tip = fixed ? "Set by the transfer function: each band has its colour" : "Colour map of the field";
    fillRanges(); }
  function setTfWin(lo, hi) { const ts = tfs[species], f = fld(species); let [a, b] = ts.win;
    if (lo !== null) a = Math.max(f.vmin, Math.min(lo, b - 0.1)); if (hi !== null) b = Math.min(f.vmax, Math.max(hi, a + 0.1));
    ts.win = [+a.toFixed(3), +b.toFixed(3)]; ts.preset = "custom"; tfCardKey = "";
    syncTfCard(); applyTfMode(); legend(); aria(); render(); tfUrl(); }
  function syncTfCard(soft = false) { tfWinUi();
    const ok = !!manifest && !!species && tfOk(species), show = ok && mode === "volume";
    tfEd.el.inert = !show; tfEd.el.classList.toggle("v3c-off", !show); if (!ok) return;   // a velocity view keeps the last card, dimmed
    const st = tfState(species), f = fld(species), cm = fieldTf(species, "volume").cmap, it = tfLevel(species);
    const key = `${species}|${encodeTF(st)}|${cm}|${it ? (it.sub ? "s" : "c") + it.bytes : ""}|${WEIGHTS.join()}`;
    if (soft && key === tfCardKey) return; tfCardKey = key;
    tfEd.set(st, {vmin: f.vmin, vmax: f.vmax, codes: it?.codes || null, lut: lut(cm), field: lab(species), hist: it?.codes ? histWindow(it.codes, f.vmin, f.vmax, st.win[0], st.win[1], 128) : null,
      hist2: st.twoD ? tfHist2(species, st) : null, emis: WEIGHTS.map(k => ({value: k, label: k === "nH" ? "nH" : lab(k)}))}); }
  function onTfEdit(st, info) { if (!tfOk(species)) return;
    if (info.reason === "preset" || info.reason === "reset") { tfApplyPreset(info.reason === "reset" ? "ramp" : info.preset); return; }
    const was = emisKey(); tfs[species] = st; tfCardKey = "";
    /* the ramp's ends are the Field card's low / high (setTransfer moves the ramp from them): keep the two in step */
    if (st.ramp) { const s = fieldTf(species, "volume"), f = fld(species); s.lo = Math.max(f.vmin, Math.min(st.ramp.lo, f.vmax)); s.hi = Math.max(s.lo, Math.min(st.ramp.hi, f.vmax)); U.uWin.value.set(s.lo, s.hi); }
    tfWinUi();
    const f = fld(species), it = tfLevel(species);
    if (it?.codes) tfEd.set(st, {vmin: f.vmin, vmax: f.vmax, codes: it.codes, hist: histWindow(it.codes, f.vmin, f.vmax, st.win[0], st.win[1], 128), hist2: st.twoD ? tfHist2(species, st) : null});
    else if (st.twoD) { const h2 = tfHist2(species, st); if (h2) tfEd.set(st, {hist2: h2}); }
    applyTfMode(); legend(); aria(); render();
    if (emisKey() !== was) { ensure().catch(() => {}); bindAll(); }
    if (info.commit) { tfUrl(); announce(tfWords()); } }
  const tfWords = () => { const st = tfs[species]; if (!tfOn()) return "transfer function: default ramp";
    return `transfer function: ${st.preset && st.preset !== "custom" ? st.preset : "custom"}, ${st.bands.length} band${st.bands.length === 1 ? "" : "s"}${st.twoD ? ", 2D" : ""}${st.shade ? `, shading ${st.shade.toFixed(2)}` : ""}${emisKey() ? `, emission weighted by ${wName(emisKey())} to the power ${st.gamma}` : ""}`; };
  /* a preset for the current field; THOR's "Gas phases" and the Nelson+16 shells are T presets with n_H emissivity: they
     switch the field to T */
  function tfApplyPreset(name) {
    const FP = {thor: THOR, nelson16: NELSON16}[name];
    if (FP && species !== FP.field) { if (!tfOk(FP.field)) return false;
      tfs[FP.field] = tfPreset(name, tfCtx(FP.field));
      setSpecies(FP.field).then(ok => { if (ok) { syncTfCard(); tfUrl(); announce(tfWords()); } }); return true; }
    if (!tfOk(species)) return false;
    const was = emisKey(); tfs[species] = tfPreset(name, tfCtx(species)); tfCardKey = "";
    syncTfCard(); applyTfMode(); legend(); aria(); render(); if (emisKey() !== was) { ensure().catch(() => {}); bindAll(); }
    tfUrl(); announce(tfWords()); return true; }
  /* URL: ?tf=<field>~<tf.js encodeTF> while volume mode is on, and ?mode=emission&line=<id> in emission mode */
  function tfUrl() { try {
    const on = !!species && mode === "volume" && (tfOk(species) || isVel(species)), val = on ? species + "~" + (tfOk(species) ? encodeTF(tfState(species), tfCtx(species)) : "") : "";
    const parts = location.search.replace(/^\?/, "").split("&").filter(x => x && !x.startsWith("tf=") && !x.startsWith("mode=") && !x.startsWith("line="));
    if (val) parts.push("tf=" + val.replace(/~$/, ""));
    if (mode === "emission") { parts.push("mode=emission"); if (emisLine !== CLOUDY_DEFAULT_LINE) parts.push("line=" + encodeURIComponent(emisLine)); }
    const search = parts.length ? "?" + parts.join("&") : "";
    if (search !== location.search) history.replaceState(history.state, "", location.pathname + search + location.hash); } catch { /* sandboxed */ } }
  const tfBoot = (() => { try { const raw = location.search.replace(/^\?/, "").split("&").find(x => x.startsWith("tf="));
    if (!raw) return null; const v = decodeURIComponent(raw.slice(3)), i = v.indexOf("~");
    return {k: i > 0 ? v.slice(0, i) : v, enc: i > 0 ? v.slice(i + 1) : ""}; } catch { return null; } })();
  function setTransfer(o = {}) { if (!species && mode !== "emission") return;
    if (mode !== "emission" && isVel(species)) {   // vel3d: {W} (km/s, the symmetric window ±W, or 0..W), opacity, cmap from the view's list
      const v = velView(species), s = fieldTf(species), names = v.signed ? VEL_NAMES.signed : VEL_NAMES.unsigned;
      if (o.W !== undefined && o.W !== null && Number.isFinite(+o.W)) s.W = Math.min(Math.max(+o.W, VEL_WMIN), Math.max(VEL_WMIN, VELI.V));
      if (o.opacity !== undefined && o.opacity !== null && Number.isFinite(+o.opacity)) s.opacity = Math.min(Math.max(+o.opacity, 0), 1);
      if (o.cmap && names.includes(o.cmap)) { if (o.cmap !== s.cmap && lastCmap === "__studio_custom__") lastCmap = null; s.cmap = o.cmap; }
      s.lo = v.signed ? -s.W : 0; s.hi = s.W; syncTfInputs(); applyTf(); return; }
    const s = fieldTf(species), [a, b] = winRange(species);
    for (const k of ["lo", "hi", "opacity"]) if (o[k] !== undefined && o[k] !== null && Number.isFinite(+o[k])) s[k] = +o[k];
    s.lo = Math.min(Math.max(s.lo, a), b); s.hi = Math.min(Math.max(s.hi, a), b); s.opacity = Math.min(Math.max(s.opacity, 0), 1);
    if (o.cmap && CMAPS.includes(o.cmap)) { if (o.cmap !== s.cmap && lastCmap === "__studio_custom__") lastCmap = null; s.cmap = o.cmap; } if (s.lo > s.hi) [s.lo, s.hi] = [s.hi, s.lo];
    const minSpan = Math.min(0.05, Math.max(0, b - a));
    if (minSpan > 0 && s.hi - s.lo < minSpan) { s.hi = Math.min(b, s.lo + minSpan); if (s.hi - s.lo < minSpan) s.lo = Math.max(a, s.hi - minSpan); }
    /* tf3d: in volume mode the low / high window also moves the TF ramp (Default ramp, Clouds), so they keep working */
    const ts = mode === "volume" && tfs[species]; if (ts?.ramp) { const was = tfOn(); ts.ramp.lo = s.lo; ts.ramp.hi = s.hi; if (!was && ts.preset !== "ramp") ts.preset = "custom"; }
    syncTfInputs(); applyTf(); }
  /* vel3d: the weight field in words (legend, aria, Weight options) */
  const wName = (k, html) => (k === "nH" ? (html ? "n<sub>H</sub>" : "nH") : lab(k));
  function velLegend(L) { const v = velView(species), s = fieldTf(species), integ = mode === "integral";
    const what = species === "sigmalos" ? "dispersion along your view" : `⟨${v.html}⟩`;
    L.querySelector(".ttl").innerHTML = integ ? `${what}, ${wName(boundW, true)}-weighted [km/s]` : `${v.html} [km/s], volume, opacity ${wName(boundW, true)}`;
    L.querySelector(".bar").style.background = cssGradient(s.cmap);
    const tk = L.querySelector(".ticks"); tk.textContent = ""; const span = s.hi - s.lo || 1;
    const st = [10, 20, 25, 50, 100, 200, 250, 500, 1000].find(x => span / x <= 4.01) || 1000;
    for (let x = Math.ceil(s.lo / st - 1e-9) * st; x <= s.hi + 1e-9; x += st) { const sp = document.createElement("span");
      sp.style.left = Math.min(96, Math.max(4, 100 * (x - s.lo) / span)) + "%"; sp.textContent = (x < -1e-9 ? "−" : x > 1e-9 && v.signed ? "+" : "") + Math.round(Math.abs(x)); tk.appendChild(sp); }
    const ends = L.querySelector(".ends"); ends.hidden = !v.words;
    if (v.words) { ends.children[0].textContent = v.words[0]; ends.children[1].textContent = v.words[1]; } }
  /* vel3d: the Weight control: n_H (all gas) or an ion density; its cubes load like a field's, the view redraws once bound */
  function setWeight(k) { if (!WEIGHTS.includes(k)) return false; if (k === velW) return true; velW = k;
    if (species && isVel(species) && isVel(wanted || species)) { syncTfInputs(); const tok = loadTok;   // the old weights (boundW) stay bound and drawn until the new first level is
      say(`loading the ${wName(k)} weights…`, false, false, "", true);
      ensure().then(() => { if (tok !== loadTok || velW !== k) return;
          /* also wait for the new weight at every finer level the old one is drawn at (when the plan names it), so the
             switch keeps the view's levels; a level that fails or leaves the plan is not waited for */
          const more = GAS_L.filter(L => isBound(keyOf("gas", boundW, L)) && lodQ.plan.includes(keyOf("gas", k, L))).map(L => waitKey(keyOf("gas", k, L)).catch(() => {}));
          return Promise.all(more).then(() => { if (tok !== loadTok || velW !== k) return;
            boundW = k; bindAll(true); clearProg(); applyTf(); announce(`weighted by ${wName(k)}`); }); })
        .catch(x => { if (x.cancelled || velW !== k) return;
          velW = boundW; syncTfInputs(); ensure().catch(() => {});   // keep drawing the old weight
          if (x instanceof HostError) hostMessage(x); else say(`Could not load the ${wName(k)} weights: ${x.message}`, true); }); }
    else { if (!isVel(species)) boundW = k;   // a velocity view still shown while another field loads keeps boundW until setSpecies switches it
      if (q("#v3-weight")) q("#v3-weight").value = k; }
    return true; }
  function legend() { const L = q(".v3d-leg"); if (!manifest || (!species && mode !== "emission")) { L.hidden = true; return; }
    if (mode !== "emission" && isVel(species)) { L.hidden = false; velLegend(L); legendTail(L); return; }
    L.querySelector(".ends").hidden = true;
    const f = fld(species), s = fieldTf(species); L.hidden = false;
    const integ = mode === "integral", emis = mode === "emission";
    const units = emis ? "erg s^-1 cm^-2 arcsec^-2" : integ ? (weighted(species) ? f.units : (f.proj.units || "cm^-2")) : f.units;
    const esc = t => String(t).replace(/[&<>]/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;"})[c]);
    const uStr = units ? ` [${esc(pretty(units))}]` : "";
    const ln = emis ? cloudyLineMeta(emisLine) : null;
    L.querySelector(".ttl").innerHTML = emis ? `${esc(ln.label)} log₁₀ SB [erg s⁻¹ cm⁻² arcsec⁻²] <span class="v3d-tag">CLOUDY c17.03</span>`
      : integ ? `log₁₀ ${COL_HTML[species] || esc(COL_TXT[species] || `N(${lab(species)})`)}${uStr}`
      : `log₁₀ ${VOL_HTML[species] || esc(isIon(species) ? `n(${lab(species)})` : lab(species))}${uStr}, volume`;
    L.querySelector(".bar").style.background = cssGradient(s.cmap);
    /* tf3d: in TF mode the bar is the transfer function itself (colour at its opacity over the stage) over the TF window */
    let lo = s.lo, hi = s.hi;
    if (tfOn() && tfRow) { const w = tfs[species].win; lo = w[0]; hi = w[1]; const e = emisKey();
      L.querySelector(".ttl").innerHTML += `, transfer function${e ? `, emission ∝ ${wName(e, true)}${+tfs[species].gamma.toFixed(1) === 1 ? "" : `<sup>${+tfs[species].gamma.toFixed(1)}</sup>`}` : ""}`;
      const stops = []; for (let i = 0; i <= 32; i++) { const o = 4 * Math.round(i / 32 * (TF_W - 1)), a = tfRow[o + 3] / 255, mix = (c, b) => Math.round(b + (c - b) * Math.min(1, 1.6 * a));
        stops.push(`rgb(${mix(tfRow[o], 5)},${mix(tfRow[o + 1], 7)},${mix(tfRow[o + 2], 11)}) ${(100 * i / 32).toFixed(1)}%`); }
      L.querySelector(".bar").style.background = `linear-gradient(90deg,${stops.join(",")})`; }
    const tk = L.querySelector(".ticks"); tk.textContent = ""; const span = hi - lo || 1, st = span > 6 ? 2 : span > 2.5 ? 1 : span > 1.2 ? 0.5 : span > 0.5 ? 0.2 : 0.1;
    for (let v = Math.ceil(lo / st) * st; v <= hi + 1e-9; v += st) { const sp = document.createElement("span");
      sp.style.left = Math.min(96, Math.max(4, 100 * (v - lo) / span)) + "%"; sp.textContent = (v < -1e-9 ? "−" : "") + Math.abs(+v.toFixed(1)); tk.appendChild(sp); }
    legendTail(L); }
  function legendTail(L) {
    const stl = L.querySelector(".st"); stl.hidden = !layer.stars; L.querySelector(".off").hidden = layer.stars || !manifest.stars; lastMuTxt = ""; starLegend();
    /* final: with the gas layer at 0 the gas colour bar describes nothing on screen: hide it (and the legend, if stars are off too) */
    const gasOn = layer.gasMix > 0; for (const s2 of [".ttl", ".bar", ".ticks"]) L.querySelector(s2).hidden = !gasOn;
    if (!gasOn) { L.querySelector(".ends").hidden = true; L.querySelector(".off").hidden = true; if (!layer.stars) L.hidden = true; } }
  function aria() { const f = manifest && species ? fld(species) : null, s = f || (species && isVel(species)) || mode === "emission" ? fieldTf(species) : null, lv = levels();
    const fin = GAS_L.filter(L => lv.gas[L] === "bound").pop(), sfin = STAR_L.filter(S => lv.stars[S] === "bound").pop();
    const v = manifest && species && mode !== "emission" ? velView(species) : null;
    const what = mode === "emission" && s ? `: ${cloudyLineMeta(emisLine).label}, window ${s.lo.toFixed(1)} to ${s.hi.toFixed(1)} log erg s⁻¹ cm⁻² arcsec⁻² (CLOUDY c17.03)`
      : v ? `: ${v.long}, ${wName(boundW)}-weighted, window ${Math.round(s.lo)} to ${Math.round(s.hi)} km/s${v.words ? ` (${v.words[0]} to ${v.words[1]})` : ""}`
      : f ? `: ${lab(species)}, window ${s.lo.toFixed(1)} to ${s.hi.toFixed(1)} log ${pretty(mode === "integral" && !weighted(species) ? (f.proj?.units || "cm^-2") : f.units)}${tfOn() ? `; ${tfWords()}` : ""}` : "";
    const al = `3D view, ${mode} mode${what}` +
      `; stars ${layer.stars ? "on" : "off"}; finest level ${fin || "none"}${layer.stars ? `, stars ${sfin || "none"}` : ""}` +
      `; ${LINE_IDS.length} sightlines drawn${nNoEnds ? ` (${nNoEnds} more have no stored endpoints)` : ""}${selId ? `; selected ${selId}${hasEnds(app.entry(selId)) ? "" : " (not drawn: no stored endpoints)"}` : ""}.` +
      ` Arrow keys rotate, + and − zoom, F face-on, E edge-on, A along the selected sightline, R reset, C re-centre on the galaxy, double-click to orbit there, P pick a ray, M mode, S stars, G guides, Shift+F fullscreen.` +
      (offCentre(pivotArr()) ? ` Orbit centre ${pivotArr().map(fmtKpc).join(", ")} kpc.` : "");
    if (canvas.getAttribute("aria-label") !== al) canvas.setAttribute("aria-label", al); }

  /* ---- render on demand: moving frames (adaptive 60->30->24 fps ladder) then progressive exact refine frames ---- */
  let hostPaused = false;
  let rq = false, rqId = 0, moving = false, quietT = null, calResizeT = 0, frameNo = 0, curPR = PR, accK = 0, accT = 0, lastMoveRaf = 0, benching = false, cmpCapturing = false;
  function syncMovingRung(r = movGov.rung) {
    const fsScale = isFs() && r.scale > 0.85 ? 0.85 : r.scale;
    const rawMovePR = Math.min(PR * fsScale, exactPR);
    const iDprCap = adaptiveCtl.getInteractiveDprCap();
    const iSpvCap = adaptiveCtl.getInteractiveSpvCap();
    movingPR = iDprCap !== null ? Math.min(rawMovePR, iDprCap) : rawMovePR;
    movingSpv = iSpvCap !== null ? Math.min(r.spv, iSpvCap) : r.spv;
    movingShade = r.shade;
    if (!benching) useMovingExact = r.exact === 1;
  }
  function stepGov(now) {
    if (lastMoveRaf > 0) { const dt = now - lastMoveRaf; if (dt > 2 && dt < 250) syncMovingRung(movGov.push(dt)); }
    lastMoveRaf = now;
  }
  function render() { if (disposed) return; if (hostPaused) return; accK = 0; if (accT) { cancelAnimationFrame(accT); accT = 0; } if (rq) return; rq = true;
    rqId = requestAnimationFrame(now => { rq = false; rqId = 0; if (disposed) return; if (hostPaused) return; if (moving) stepGov(now); else lastMoveRaf = 0; draw(!moving); if (stepFades(now)) render(); else if (!moving) refineLater(); }); }
  /* tune2: progressive refine frames while the view is still (each blends 1/(k+1) into the accumulation target) */
  function refineLater() { if (disposed || accT) return; accT = requestAnimationFrame(() => { accT = 0;
    if (disposed || moving || rq || accK === 0 || accK >= Math.min(ACC_N, docked === "thumb" ? THUMB.acc : accMax) || spinRaf || document.hidden || hostPaused || ctxLost) return; draw(true, true); refineLater(); }); }
  function setPR(pr) { if (disposed || stage.clientWidth < 2 || stage.clientHeight < 2) return; if (Math.abs(pr - curPR) < 1e-6) return; curPR = pr; renderer.setPixelRatio(pr); renderer.setSize(stage.clientWidth, stage.clientHeight, false); }
  function motion() { if (disposed) return; syncPerspectiveNearPlane(); if (!moving) lastMoveRaf = 0; moving = true; clearTimeout(quietT); quietT = setTimeout(() => { moving = false; lastMoveRaf = 0; render(); }, 150); render(); }
  const accSize = new T.Vector2();
  const _vdScratch = new T.Vector3();
  let keepTF2D = 0, keepShade = 0;
  let studioQualitySpv = null;
  let studioVolumeBounds = null;
  let studioDustStrength = 1.0;
  let studioStarPointSize = 1.0;
  let studioPostFx = {
    exposure: 1.0, contrast: 1.0, saturation: 1.0, toneMapping: "linear",
    bloomStrength: 0.0, bloomThreshold: 0.72, vignette: 0.0, backdrop: "deep-space",
  };
  let lastSpv = null;
  function draw(exact = true, acc = false) {
    if (disposed) return;
    const drawT0 = viewer.hooks?.onDraw ? performance.now() : 0;
    if (manifest && (species || mode === "emission") && calcWinIdx() !== curWinIdx) bindAll(false, true);
    const th = docked === "thumb"; setPR(th ? PR : exactPR);
    if (!acc) accK = 0;
    /* tune3: half-voxel steps for exact frames in close views (L2), so the finest grid shows no step banding; moving frames
       scale resolution, ray steps, and 2D gradient fetches adaptively with the FPS governor and freeze uFrame so dither noise never boils */
    const zw = zoomW();
    const baseExactSpv = hVis() < 30 ? 2.0 : 1.0;
    const {exactSpv, moveSpv} = adaptiveCtl.computeEffectiveSpv({baseExactSpv, movingSpv, studioQualitySpv});
    const priorBound = hasPriorBound();
    lastSpv = {exact: exactSpv, moving: moveSpv};
    U.uSpv.value = th ? THUMB.spv : isSoftGL ? (cmpCapturing ? 0.12 : 0.22) : exact ? exactSpv : moveSpv; U.uStarFloor.value = STAR_COMP.floor; U.uCompMode.value = STAR_COMP.mode; U.uOccRange.value.set(STAR_CLOSE.occ[0] + (STAR_ZOOM.occWide[0] - STAR_CLOSE.occ[0]) * zw, STAR_CLOSE.occ[1] + (STAR_ZOOM.occWide[1] - STAR_CLOSE.occ[1]) * zw); U.uGasW.value = STAR_CLOSE.gasW + (1 - STAR_CLOSE.gasW) * zw; U.uExact.value = !isSoftGL && !priorBound && (exact || useMovingExact) ? 1 : 0;
    if (U.uGasIsNH) U.uGasIsNH.value = (species === "nH" && mode !== "emission") ? 1 : 0;
    if (U.uDust) U.uDust.value = layer.dust ? studioDustStrength : 0.0;
    if (U.uStarCrisp) U.uStarCrisp.value = layer.starCrispness;
    if (U.uStarBloom) U.uStarBloom.value = Math.max(layer.starBloom, Number.isFinite(+studioPostFx.bloomStrength) ? Math.max(0, Math.min(1.5, +studioPostFx.bloomStrength)) : 0);
    const trimGrad = !exact && !th && !benching && movingShade < 1 && U.uTFOn.value === 1;
    if (trimGrad) { keepTF2D = U.uTF2D.value; keepShade = U.uShade.value; if (movingShade <= 0) U.uTF2D.value = 0; U.uShade.value = keepShade * movingShade; }
    const c = camera.position; U.uCamDisk.value.set(c.dot(Xv), c.dot(Yv), c.dot(Lv)); if (exact) U.uFrame.value = (++frameNo) % 1024;
    if (U.uOrtho) U.uOrtho.value = projMode === "ortho" ? 1 : 0;
    if (U.uCamDir) { _vdScratch.subVectors(controls.target, c); if (_vdScratch.lengthSq() < 1e-8) _vdScratch.set(0, 0, -1); else _vdScratch.normalize(); U.uCamDir.value.set(_vdScratch.dot(Xv), _vdScratch.dot(Yv), _vdScratch.dot(Lv)); }
    if (U.uDepthBounds) U.uDepthBounds.value.set(depthBounds[0], depthBounds[1]);
    U.uGasMix.value = (species || mode === "emission") ? layer.gasMix : 0; U.uStarMix.value = layer.stars ? layer.starMix : 0;
    U.uStarQ.value = layer.Q; U.uStarSat.value = layer.sat; U.uStarS0.value = 10 ** (0.4 * (MU_ZERO - mu0Eff())); U.uStarBal.value.set(...layer.balance);
    if (guides.visible) guideFit();
    selUniforms();
    renderer.getDrawingBufferSize(accSize);
    const useMoveRT = !exact && !th && !isSoftGL && exactPR > 0 && movingPR < exactPR - 1e-4 && accSize.x > 1 && accSize.y > 1;
    const moveScale = useMoveRT ? Math.max(0.25, Math.min(1.0, movingPR / exactPR)) : 1.0;
    const volH = useMoveRT ? Math.max(1, Math.round(accSize.y * moveScale)) : accSize.y;
    U.uPxAng.value = projMode === "ortho" ? (2 * hVis()) / Math.max(volH, 1) : 2 * Math.tan(perspCam.fov * Math.PI / 360) / Math.max(volH, 1);
    U.uLodC.value.set(species ? lodField(species) : LOD_C.gas, Math.max(0.25, effectiveStarLodC()));
    const dT = camera.position.distanceTo(controls.target), nearD = (projMode === "ortho" || U.uMode.value !== 1) ? 0 : Math.min(dT * 0.12, 12.0);
    U.uNear.value.set(0.35 * nearD, nearD);
    const hasShaderPostFx =
      Math.abs(blitMat.uniforms.uExposure.value - 1) > 1e-3 ||
      Math.abs(blitMat.uniforms.uContrast.value - 1) > 1e-3 ||
      Math.abs(blitMat.uniforms.uSaturation.value - 1) > 1e-3 ||
      blitMat.uniforms.uToneMode.value !== 0 ||
      blitMat.uniforms.uBloomStr.value > 0.005;
    if (exact && !isSoftGL) {
      if (accRT.width !== accSize.x || accRT.height !== accSize.y) { accRT.setSize(accSize.x, accSize.y); accK = 0; }
      const k = accK, [sx, sy] = SUB[k % ACC_N]; U.uSub.value.set(2 * sx / accSize.x, 2 * sy / accSize.y); U.uAccW.value = 1 / (k + 1);
      renderer.setRenderTarget(accRT); if (k === 0) renderer.clear(true, false, false);
      renderer.autoClear = false; renderer.render(volScene, camera); renderer.setRenderTarget(null);
      blitMat.uniforms.uTex.value = accRT.texture;
      blitMat.uniforms.uTexel.value.set(1 / Math.max(1, accSize.x), 1 / Math.max(1, accSize.y));
      renderer.autoClear = true; renderer.render(blitScene, blitCam); accK = k + 1;
    } else if (useMoveRT || (hasShaderPostFx && accSize.x > 1 && accSize.y > 1)) {
      const mw = Math.max(1, Math.round(accSize.x * moveScale)), mh = volH;
      if (moveRT.width !== mw || moveRT.height !== mh) moveRT.setSize(mw, mh);
      U.uSub.value.set(0, 0); U.uAccW.value = 1;
      renderer.setRenderTarget(moveRT); renderer.autoClear = true; renderer.render(volScene, camera); renderer.setRenderTarget(null);
      blitMat.uniforms.uTex.value = moveRT.texture;
      blitMat.uniforms.uTexel.value.set(1 / Math.max(1, mw), 1 / Math.max(1, mh));
      renderer.autoClear = true; renderer.render(blitScene, blitCam);
      blitMat.uniforms.uTex.value = accRT.texture;
    } else { U.uSub.value.set(0, 0); U.uAccW.value = 1; renderer.autoClear = true; renderer.render(volScene, camera); }
    if (trimGrad) { U.uTF2D.value = keepTF2D; U.uShade.value = keepShade; }
    renderer.autoClear = false; renderer.render(scene, camera); renderer.autoClear = true; if (exact || !scaleW) scale();
    if (viewer.hooks?.onDraw) viewer.hooks.onDraw(performance.now() - drawT0, { exact, acc });
  }
  let ringR = 0;
  function guideFit() {
    ring.quaternion.copy(camera.quaternion);
    const aspect = (stage.clientWidth || 600) / Math.max(stage.clientHeight || 400, 1);
    const hv = hVis(), hh = hv * Math.min(aspect, 1);       // the smaller half-extent of the view at the target
    const r = frame.R200c <= 0.92 * hh ? frame.R200c : [200, 100, 50, 20, 10, 5, 2, 1, 0.5, 0.2, 0.1, 0.05].find(v => v <= 0.8 * hh) || 0.05;
    ring.scale.setScalar(r / frame.R200c);
    const len = Math.min(150, 0.7 * hv); arrow.setLength(len, 0.16 * len, 0.08 * len);
    if (r !== ringR) { ringR = r; const g = q(".v3d-leg .gd"), rTxt = r < 1 ? `${Math.round(r * 1000)} pc` : `${r} kpc`;
      g.innerHTML = r === frame.R200c ? `<i></i>guides: ring R<sub>200c</sub> = ${Math.round(r)} kpc<br><i></i>arrow: disk normal`
        : `<i></i>guides: ring ${rTxt} (R<sub>200c</sub> = ${Math.round(frame.R200c)} kpc is off-screen)<br><i></i>arrow: disk normal`; } }
  /* tune4: 0 in close views → 1 in wide views (STAR_ZOOM) */
  function zoomW() { const t = Math.min(1, Math.max(0, (hVis() - STAR_ZOOM.h[0]) / (STAR_ZOOM.h[1] - STAR_ZOOM.h[0]))); return t * t * (3 - 2 * t); }
  function mu0Eff() { return layer.mu0 + STAR_ZOOM.dmag[0] + (STAR_ZOOM.dmag[1] - STAR_ZOOM.dmag[0]) * zoomW(); }
  var lastMuTxt = "", scaleH = 0, scaleW = "", scaleL = 0, scaleHidden = null;   // var: legend() may run before this line is reached
  function starLegend() { const t = `g, r, i asinh stretch: Q ${layer.Q}, μ₀,eff ${mu0Eff().toFixed(1)} mag/″²`;   // short swatch label; full stretch in the tip
    if (t !== lastMuTxt) { const st = q(".v3d-leg .st"); st.querySelector("span").textContent = "Stars g r i"; st.dataset.tip = lastMuTxt = t; } }
  function scale() {   // a round length at the orbit target's distance, in CSS px
    const sc = q(".v3d-scale"), h = scaleH || (scaleH = stage.clientHeight || 400);
    const pxPerKpc = h / (2 * Math.max(hVis(), 1e-6));
    let best = [0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500].find(v => v * pxPerKpc >= 60) || 500;
    starLegend();
    if (scaleHidden !== !scaleOn) sc.hidden = scaleHidden = !scaleOn;
    const w = (best * pxPerKpc).toFixed(1) + "px"; if (w !== scaleW) sc.querySelector("i").style.width = scaleW = w;
    if (best !== scaleL) { scaleL = best; sc.querySelector("span").textContent = best < 1 ? `${Math.round(best * 1000)} pc` : `${best} kpc`; } }
  function resize() { if (disposed || stage.clientWidth < 2 || stage.clientHeight < 2) return;
    const p = calcPR(); scaleH = stage.clientHeight;
    if (Math.abs(p - PR) > 1e-6) { PR = exactPR = p; adaptiveCtl.clearCalibrationExactPR(); syncMovingRung(); calibrated = ""; }
    const w = stage.clientWidth, h = scaleH, aspect = w / Math.max(h, 1); curPR = exactPR; renderer.setPixelRatio(exactPR); renderer.setSize(w, h, false);
    perspCam.aspect = aspect; perspCam.updateProjectionMatrix();
    const oTop = orthoCam.top || 100; orthoCam.left = -oTop * aspect; orthoCam.right = oTop * aspect; orthoCam.updateProjectionMatrix();
    if (calibrated && species && docked === "full") { clearTimeout(calResizeT); calResizeT = setTimeout(calibrate, 250); }
    render(); }
  let dprMq = null; const onDpr = () => { watchDpr(); resize(); };
  function watchDpr() { try { dprMq?.removeEventListener("change", onDpr); dprMq = matchMedia(`(resolution: ${devicePixelRatio || 1}dppx)`); dprMq.addEventListener("change", onDpr); } catch { dprMq = null; } }
  watchDpr();
  const ro = new ResizeObserver(resize); ro.observe(stage);
  controls.addEventListener("change", motion);
  let lastH = 0, endT = 0;
  controls.addEventListener("end", () => { if (disposed) return; const h = hVis(); if (Math.abs(h - lastH) / Math.max(h, 0.05) > 0.02) { lastH = h;
    if (selId) select(selId, true); if (manifest && species) { bindAll(); clearTimeout(endT); endT = setTimeout(() => { if (!disposed && manifest && species) { ensure().catch(() => {}); bindAll(); } }, 140); } } });
  controls.addEventListener("end", () => hzSoon());

  /* ---- hybrid zoom (native detail on zoom): when the camera settles on a region where the hosted voxels are coarser than
     the native cells, request that region at native resolution from cgs-server (/api/hybrid-zoom, built from the raw cells
     with the exact kernel integral) and mix it over the hosted levels in the shader. Memory only: the bound texture plus a
     4-payload LRU; nothing is stored. Hidden when the meta endpoint does not answer (static site, other subhalos). */
  var HZ = {init: null, meta: null, bricks: [], on: false, cur: null, tex: null, abort: null, want: "", state: "", last: null, lru: makeLru(4), raf: 0, timer: 0};
  const hzDataset = () => String((app.config?.galaxy || G)?.subhalo_id ?? "");
  function hzInitOnce() {
    if (HZ.init) return HZ.init;
    HZ.init = (async () => {
      const id = hzDataset();
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return;
      try { const gl = renderer.getContext(); if (gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS) < 16) return; } catch { return; }
      try {
        const r = await fetch(`/api/hybrid-zoom/${id}/meta`);
        if (!r.ok || !(r.headers.get("content-type") || "").includes("json")) return;
        const m = await r.json(); if (!m?.available) return;
        HZ.meta = m; HZ.bricks = bricksFromMeta(m);
      } catch { return; }
      HZ.on = id === "488530";   /* pilot: default on for this subhalo only */
      const wrap = q("#v3-hz-wrap"), box = q("#v3-hz");
      if (wrap && box) { wrap.hidden = false; box.checked = HZ.on;
        box.addEventListener("change", ev => { HZ.on = ev.target.checked; if (HZ.on) hzPlan(); else hzLeave(); }); }
    })();
    return HZ.init;
  }
  /* the bound detail was built for another field or mode: drop it before the next frame instead of after the 250 ms
     debounce, so it is never decoded with the new field's range or mixed into emission */
  function hzDropStale() {
    if (!HZ.cur || (HZ.on && HZ.cur.field === species && mode !== "emission" && !isVel(species) && docked !== "thumb")) return;
    cancelAnimationFrame(HZ.raf); HZ.abort?.abort(); HZ.abort = null; HZ.want = ""; HZ.cur = null; HZ.state = "";
    U.uDetHave.value = 0; U.uDet.value = RM.empty1; HZ.tex?.dispose(); HZ.tex = null;
  }
  function hzSoon() { if (!HZ) return; hzDropStale(); clearTimeout(HZ.timer); HZ.timer = setTimeout(() => { if (!disposed) hzInitOnce().then(hzPlan); }, 250); }
  function hzFade(to, done) {
    cancelAnimationFrame(HZ.raf); const from = U.uDetHave.value, t0 = performance.now();
    const step = now => { const f = reduced() ? 1 : Math.min(1, (now - t0) / 300); U.uDetHave.value = from + (to - from) * f; render();
      if (f < 1) HZ.raf = requestAnimationFrame(step); else if (done) done(); };
    HZ.raf = requestAnimationFrame(step);
  }
  function hzLeave() {
    HZ.abort?.abort(); HZ.abort = null; HZ.want = "";
    if (!HZ.cur) { if (HZ.state) { HZ.state = ""; lodStatus(); } return; }
    HZ.cur = null; HZ.state = ""; lodStatus();
    hzFade(0, () => { if (HZ.cur) return; U.uDet.value = RM.empty1; HZ.tex?.dispose(); HZ.tex = null; render(); });
  }
  function hzBind(req, buf) {
    const n = req.n, tex = new T.Data3DTexture(new Uint8Array(buf), n, n, n);
    tex.format = T.RGFormat; tex.type = T.UnsignedByteType; tex.minFilter = tex.magFilter = T.NearestFilter; tex.unpackAlignment = 1; tex.needsUpdate = true;
    const same = HZ.cur && HZ.cur.half === req.half_kpc && HZ.cur.center.every((c, k) => c === req.center_kpc[k]);
    const old = HZ.tex; HZ.tex = tex; U.uDet.value = tex; old?.dispose();
    U.uDetC.value.set(...req.center_kpc); U.uDetH.value = req.half_kpc; U.uDetN.value = n; U.uDetW.value = req.weight ? 1 : 0;
    HZ.cur = {center: req.center_kpc, half: req.half_kpc, n, field: req.field, weight: req.weight, deposition: req.deposition};
    if (same) render();                          /* 64 -> 128 upgrade: same box and physics, no fade */
    else { U.uDetHave.value = 0; hzFade(1); }   /* a new region fades in over the hosted levels */
  }
  async function hzFetch(req, nTarget) {
    HZ.abort?.abort(); const ac = new AbortController(); HZ.abort = ac;
    /* ladder: centre-sampled 64^3 and target n first (well under a second), then the exact kernel integral at the target n,
       which replaces it in place (same box, same totals); an exact build over budget just leaves the fast one */
    const steps = [...new Set([Math.min(64, nTarget), nTarget])].map(n => [n, "fast"]).concat([[nTarget, "exact"]]);
    for (const [n, deposition] of steps) {
      const body = {...req, n, deposition, budget_ms: deposition === "fast" ? 8000 : 60000}, key = JSON.stringify(body);
      let buf = HZ.lru.get(key);
      if (!buf) {
        HZ.state = "loading"; lodStatus();
        try {
          const t0 = performance.now();
          const r = await fetch(`/api/hybrid-zoom/${hzDataset()}/brick`, {method: "POST", signal: ac.signal,
            headers: {"Content-Type": "application/json", Accept: "application/octet-stream"}, body: JSON.stringify(body)});
          if (!r.ok) { if (!ac.signal.aborted) { HZ.state = HZ.cur ? "shown" : ""; if (!HZ.cur) HZ.want = ""; lodStatus(); } return; }
          buf = await r.arrayBuffer();
          if (buf.byteLength !== 2 * n * n * n) throw new Error("hybrid zoom: bad brick size");
          HZ.last = {n, deposition, ms: Math.round(performance.now() - t0), serverMs: +r.headers.get("x-cgs-elapsed-ms"), fetchMs: +r.headers.get("x-cgs-fetch-ms"),
            cells: +r.headers.get("x-cgs-cells"), bytesRead: +r.headers.get("x-cgs-bytes-read")};
          HZ.lru.set(key, buf);
        } catch { if (!ac.signal.aborted) { HZ.state = HZ.cur ? "shown" : ""; HZ.want = ""; lodStatus(); } return; }
      }
      if (ac.signal.aborted) return;
      hzBind({...req, n}, buf);
    }
    if (HZ.abort === ac) HZ.abort = null;
    HZ.state = "shown"; lodStatus();
  }
  function hzPlan() {
    const f = HZ.meta?.fields?.find(x => x.name === species);
    if (!HZ.meta || !HZ.on || !manifest || !species || mode === "emission" || isVel(species) || docked === "thumb" || !f || f.kind === "velocity") { hzLeave(); return; }
    const t = controls.target, target = [t.dot(Xv), t.dot(Yv), t.dot(Lv)], hv = hVis();
    const levels = GAS_L.map(L => manifest.levels?.[L]).filter(Boolean).map(L => ({half: L.half_kpc, n: L.n}));
    const plan = planDetail({target, hv, pxKpc: (2 * hv) / Math.max(stage.clientHeight, 1), lodC: U.uLodC.value.x || 1, levels, bricks: HZ.bricks});
    if (!plan) { hzLeave(); return; }
    const wk = wKey(species), weight = wk && wk !== species && HZ.meta.fields.some(x => x.name === wk && x.kind !== "velocity") ? wk : wk === species ? wk : null;
    const req = {field: species, weight, center_kpc: plan.center, half_kpc: plan.half};
    const want = JSON.stringify({...req, n: plan.n});
    if (want === HZ.want) return;
    if (HZ.cur && !needsRebuild(HZ.cur, plan) && HZ.cur.field === req.field && HZ.cur.weight === req.weight && HZ.cur.n >= plan.n && !HZ.abort) return;
    HZ.want = want; hzFetch(req, plan.n);
  }

  /* moving-frame path (design §5.5): exact samples while moving if they reach 30 fps, else the hardware path */
  let calPoll = 0, calQueries = [];
  function clearCalQueries() {
    const g = renderer.getContext?.();
    if (g && calQueries.length) { for (const qy of calQueries) g.deleteQuery(qy); }
    calQueries = [];
  }
  function timeFrames(n, exact, movingExact) {
    const gl = renderer.getContext(), px = new Uint8Array(4), ts = [], keep = useMovingExact; useMovingExact = movingExact;
    for (let i = 0; i < n; i++) { const off = camera.position.clone().sub(controls.target).applyAxisAngle(camera.up, 2 * Math.PI / Math.max(n, 12));
      camera.position.copy(controls.target).add(off); camera.lookAt(controls.target);
      const t0 = performance.now(); draw(exact); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); ts.push(performance.now() - t0); }
    useMovingExact = keep; return ts;
  }
  function applyCalibration(t, te, pr0, bufPx) {
    if (bufPx > CAL_EXACT_PX && Number.isFinite(te)) {
      if (te > EXACT_MS) exactPR = Math.max(Math.min(PR, 1.25), Math.min(PR, pr0 * Math.sqrt(EXACT_MS / te)));
      accMax = te * (exactPR / pr0) ** 2 > 1.8 * EXACT_MS ? 4 : ACC_N;
      adaptiveCtl.recordCalibrationExactPR(te > EXACT_MS ? exactPR : null);
      Object.assign(stats.calibration = {moving_exact_ms: t, moving_path: t <= 1000 / 30 ? "exact" : "fast"}, {exact_ms: te, exact_pr: exactPR, refine_frames: accMax});
    } else {
      exactPR = PR; accMax = ACC_N; adaptiveCtl.clearCalibrationExactPR(); stats.calibration = {moving_exact_ms: t, moving_path: t <= 1000 / 30 ? "exact" : "fast"};
    }
    movGov.configure({targetMs: adaptiveCtl.getTargetMs(), max: adaptiveCtl.getMaxMovingRung(baseMaxRung)});
    movGov.reset(pickMovingRung(t, {lowTier, fs: isFs()})); syncMovingRung();
    Object.assign(stats.calibration, {moving_pr: movingPR, moving_spv: movingSpv, moving_rung: movGov.rung.name, governor: movGov.state()});
  }
  function calibrate() {
    if (disposed || docked !== "full" || isSoftGL) return;     // Phase 3: calibrated on the full stage only (dock() calls it)
    const bufPx = (stage.clientWidth || 600) * (stage.clientHeight || 400) * PR * PR, pr0 = exactPR;
    const sig = JSON.stringify(levels()) + (isFs() ? "|fs" : "") + `|px${Math.round(bufPx / 2e5)}`; if (!species || sig === calibrated) return; calibrated = sig;
    if (calPoll) { cancelAnimationFrame(calPoll); calPoll = 0; }
    clearCalQueries();
    const gl = renderer.getContext?.(), tq = gl?.getExtension?.("EXT_disjoint_timer_query_webgl2");
    const p0 = camera.position.clone();
    if (tq && gl.createQuery) {
      benching = true; movingPR = PR * 0.5; movingSpv = 0.5; movingShade = 1;
      const keep = useMovingExact; useMovingExact = true;
      const mQueries = [], eQueries = [], mCpu = [], eCpu = [];
      for (let i = 0; i < 5; i++) {
        const off = camera.position.clone().sub(controls.target).applyAxisAngle(camera.up, 2 * Math.PI / 12);
        camera.position.copy(controls.target).add(off); camera.lookAt(controls.target);
        const qy = gl.createQuery(), t0 = performance.now();
        gl.beginQuery(tq.TIME_ELAPSED_EXT, qy); draw(false); gl.endQuery(tq.TIME_ELAPSED_EXT);
        mQueries.push(qy); mCpu.push(performance.now() - t0);
      }
      if (bufPx > CAL_EXACT_PX) {
        for (let i = 0; i < 2; i++) {
          const off = camera.position.clone().sub(controls.target).applyAxisAngle(camera.up, 2 * Math.PI / 12);
          camera.position.copy(controls.target).add(off); camera.lookAt(controls.target);
          const qy = gl.createQuery(), t0 = performance.now();
          gl.beginQuery(tq.TIME_ELAPSED_EXT, qy); draw(true); gl.endQuery(tq.TIME_ELAPSED_EXT);
          eQueries.push(qy); eCpu.push(performance.now() - t0);
        }
      }
      useMovingExact = keep; benching = false;
      camera.position.copy(p0); camera.lookAt(controls.target); controls.update();
      applyCalibration(median(mCpu), bufPx > CAL_EXACT_PX ? median(eCpu) : NaN, pr0, bufPx);
      draw(true);
      const allQ = [...mQueries, ...eQueries], tStart = performance.now();
      calQueries = allQ;
      const poll = () => {
        calPoll = 0; if (disposed || ctxLost || calibrated !== sig) { clearCalQueries(); return; }
        const ready = allQ.every(qy => gl.getQueryParameter(qy, gl.QUERY_RESULT_AVAILABLE));
        if (!ready && performance.now() - tStart < 500) { calPoll = requestAnimationFrame(poll); return; }
        const dis = gl.getParameter(tq.GPU_DISJOINT_EXT);
        if (ready && !dis) {
          const tm = median(mQueries.map(qy => gl.getQueryParameter(qy, gl.QUERY_RESULT) / 1e6));
          const te = eQueries.length ? median(eQueries.map(qy => gl.getQueryParameter(qy, gl.QUERY_RESULT) / 1e6)) : NaN;
          if (tm > 0) { applyCalibration(tm, te, pr0, bufPx); if (!moving && !spinRaf) draw(true); }
        }
        clearCalQueries();
      };
      calPoll = requestAnimationFrame(poll);
      return;
    }
    benching = true; movingPR = PR * 0.5; movingSpv = 0.5; movingShade = 1;
    const t = median(timeFrames(5, false, true)); camera.position.copy(p0); camera.lookAt(controls.target); controls.update();
    /* fix-ui FE-09: on drawing buffers larger than CAL_EXACT_PX (fullscreen, high DPR) time two exact frames and
       scale the exact-frame pixel ratio so one costs about EXACT_MS; slow exact frames also get fewer refine frames */
    let te = NaN;
    if (bufPx > CAL_EXACT_PX) { te = median(timeFrames(2, true, true)); camera.position.copy(p0); camera.lookAt(controls.target); controls.update(); }
    benching = false;
    applyCalibration(t, te, pr0, bufPx);
    draw(true);
  }
  async function bench(n = 60) {
    const p0 = camera.position.clone(), r = {size: [canvas.width, canvas.height], pixelRatio: PR};
    benching = true; movingPR = Math.min(PR * 0.5, exactPR); movingSpv = 0.5; movingShade = 1;
    const ex = timeFrames(Math.max(5, Math.round(n / 4)), true, true);
    const mvE = timeFrames(n, false, true), mvF = timeFrames(n, false, false);
    benching = false; syncMovingRung();
    camera.position.copy(p0); camera.lookAt(controls.target); controls.update();
    Object.assign(r, {exact_ms_median: median(ex), moving_exact_ms_median: median(mvE), moving_fast_ms_median: median(mvF),
      moving_px: [Math.round(canvas.width * 0.5), Math.round(canvas.height * 0.5)], levels: levels(), gpu_bytes: gpuBytes()});
    r.moving_path = r.moving_exact_ms_median <= 1000 / 30 ? "exact" : "fast";
    r.ms_per_frame = r.moving_exact_ms_median; r.fps = 1000 / (r.moving_path === "exact" ? r.moving_exact_ms_median : r.moving_fast_ms_median);
    setPR(PR); draw(true); stats.bench = r; return r;
  }

  /* ---- presets ---- */
  let anim = 0;
  const DEF_D = H0 === 400 ? 520 : 520 * boxScale;            // tune2: was 420 at 40°; at 22° the field spans about ±100 kpc (the L1 box) vertically
  /* tune4: the default camera keeps 60° from the disk normal but sits at azimuth 60° from xhat (was 0°): the page's default
     sightline (edge_b100_a090, along xhat 100 kpc above the disk) then projects about 83 kpc from the centre instead of
     straight through the disk, and the disk is seen from the same inclination */
  const DEF_AZ = 60 * Math.PI / 180;
  const DEF_DIR = Lv.clone().multiplyScalar(0.5).addScaledVector(Xv, 0.866 * Math.cos(DEF_AZ)).addScaledVector(Yv, 0.866 * Math.sin(DEF_AZ)).normalize();
  const upFor = dir => { const u = Lv.clone().addScaledVector(dir, -Lv.dot(dir)); return u.length() > 1e-6 ? u.normalize() : Yv.clone(); };
  function slerpDir(d0, d1, t, fallbackAxis) {
    const dot = Math.max(-1, Math.min(1, d0.dot(d1)));
    if (dot > 0.9998) return d1.clone();
    if (dot < -0.9998) {
      let axis = new T.Vector3().crossVectors(d0, fallbackAxis);
      if (axis.lengthSq() < 1e-6) axis = new T.Vector3().crossVectors(d0, new T.Vector3(0, 1, 0));
      if (axis.lengthSq() < 1e-6) axis = new T.Vector3(1, 0, 0);
      axis.normalize();
      return d0.clone().applyAxisAngle(axis, Math.PI * t).normalize();
    }
    const omega = Math.acos(dot), sinO = Math.sin(omega);
    return d0.clone().multiplyScalar(Math.sin((1 - t) * omega) / sinO).addScaledVector(d1, Math.sin(t * omega) / sinO).normalize();
  }
  function goTo(pos, target, up) {
    const id = ++anim, p0 = camera.position.clone(), t0 = controls.target.clone(), u0 = camera.up.clone(), start = performance.now(), dur = reduced() ? 0 : 550;
    const off0 = p0.clone().sub(t0), off1 = pos.clone().sub(target);
    const r0 = Math.max(1e-3, off0.length()), r1 = Math.max(1e-3, off1.length());
    const d0 = off0.lengthSq() > 1e-8 ? off0.clone().normalize() : Lv.clone();
    const d1 = off1.lengthSq() > 1e-8 ? off1.clone().normalize() : Lv.clone();
    const step = now => { if (id !== anim) return; const f = dur ? Math.min(1, (now - start) / dur) : 1, e = f < 0.5 ? 2 * f * f : 1 - (-2 * f + 2) ** 2 / 2;
      const dir = slerpDir(d0, d1, e, Yv), r = r0 + (r1 - r0) * e;
      controls.target.lerpVectors(t0, target, e);
      camera.position.copy(controls.target).addScaledVector(dir, r);
      camera.up.lerpVectors(u0, up, e);
      if (camera.up.lengthSq() < 1e-8) {
        const ref = Math.abs(u0.x) < 0.9 ? new T.Vector3(1, 0, 0) : new T.Vector3(0, 1, 0);
        camera.up.crossVectors(u0, ref);
        if (camera.up.lengthSq() < 1e-8) camera.up.set(0, 1, 0);
        const viewDir = controls.target.clone().sub(camera.position);
        if (viewDir.lengthSq() > 1e-8) {
          viewDir.normalize();
          camera.up.addScaledVector(viewDir, -camera.up.dot(viewDir));
          if (camera.up.lengthSq() < 1e-8) camera.up.copy(e < 0.5 ? u0 : up);
        }
      }
      camera.up.normalize();
      syncPerspectiveNearPlane();
      camera.lookAt(controls.target); controls.update(); if (f < 1) requestAnimationFrame(step);
      else { clearTimeout(quietT); moving = false; render(); if (selId) select(selId, true); if (manifest && species) ensure().catch(() => {}); syncPivot(true); } };
    if (dur === 0) step(start); else requestAnimationFrame(step);
  }
  function setPreset(p) {
    /* ux4 pivot: face-on and edge-on turn about the current orbit centre; Reset also brings it back to the galaxy */
    const o = new T.Vector3(), c0 = controls.target.clone(), D = Math.min(4700 * boxScale, Math.max(110 * boxScale, camera.position.distanceTo(controls.target))); clearTransient(); viewer.presetError = null;
    if (p === "face-on") goTo(c0.clone().addScaledVector(Lv, D), c0, Yv.clone());
    else if (p === "edge-on") goTo(c0.clone().addScaledVector(Xv, D), c0, Lv.clone());
    else if (p === "sightline") { const e = selId && app.entry(selId);
      if (!hasEnds(e)) { viewer.presetError = e ? NO_ENDPOINTS(e.id) : "select a sightline first"; say(viewer.presetError, true, true); return false; }
      const a = V3(e.p0), b = V3(e.p1), n = b.clone().sub(a).normalize(), c = a.clone().addScaledVector(n, -a.dot(n));
      let side = c.length() > 1 * boxScale ? c.clone().normalize() : Lv.clone().sub(n.clone().multiplyScalar(Lv.dot(n)));
      if (side.length() < 1e-6) side = new T.Vector3(1, 0, 0).cross(n); side.normalize();
      let up = Lv.clone().sub(side.clone().multiplyScalar(Lv.dot(side))); if (up.length() < 1e-6) up = n.clone(); up.normalize();
      goTo(c.clone().addScaledVector(side, Math.max(D, 1100 * boxScale)), c, up); }
    else {
      if (orthoCam) {
        const aspect = (stage.clientWidth || 600) / Math.max(stage.clientHeight || 400, 1);
        const defHv = DEF_D * Math.tan(FOV * Math.PI / 360);
        orthoCam.top = defHv; orthoCam.bottom = -defHv; orthoCam.left = -defHv * aspect; orthoCam.right = defHv * aspect;
        orthoCam.zoom = 1; orthoCam.updateProjectionMatrix();
      }
      goTo(DEF_DIR.clone().multiplyScalar(DEF_D), o, upFor(DEF_DIR));
    }
    return true;
  }
  camera.position.copy(DEF_DIR.clone().multiplyScalar(DEF_D)); camera.up.copy(upFor(DEF_DIR)); camera.lookAt(0, 0, 0); controls.update(); lastH = hVis();

  /* ---- ux4 pivot (see PIVOT above): the orbit centre is controls.target. pivotTo slides camera and target together
     (same direction and distance), animated like the presets (instant under reduced motion). Right-drag panning and
     "Along ray" move it too; the chip and the View card follow whatever the target is. ---- */
  const pivotMax = Math.max(PIVOT.max, H0);
  const toDisk = v => [v.dot(Xv), v.dot(Yv), v.dot(Lv)];
  const fromDisk = a => Xv.clone().multiplyScalar(a[0]).addScaledVector(Yv, a[1]).addScaledVector(Lv, a[2]);
  function pivotArr() { return [controls.target.x, controls.target.y, controls.target.z]; }   // declarations: aria() reads them
  function fmtKpc(x) { return (x < 0 && Math.round(x) !== 0 ? "−" : "") + Math.abs(Math.round(x)); }
  function pivotTo(p, why = "") {
    const t = Array.isArray(p) ? V3(p) : p.clone ? p.clone() : new T.Vector3();
    if (t.length() > pivotMax * Math.sqrt(3)) t.setLength(pivotMax * Math.sqrt(3));
    const off = camera.position.clone().sub(controls.target); clearTransient();
    goTo(t.clone().add(off), t, camera.up.clone()); pivotWhy = why; return true;
  }
  const recentre = () => pivotTo([0, 0, 0], "galaxy");
  let pivotWhy = "", pivotShown = null, pivotUrlLast = null;
  /* chip, View-card state, kpc fields; url: also write ?pv= (on settle, not on every pan frame) */
  function syncPivot(url = false) {
    const p = pivotArr(), off = offCentre(p), chip = q("#v3-pivot");
    if (off !== pivotShown) { pivotShown = off; chip.hidden = !off || docked !== "full"; q("#v3-pv-gal").setAttribute("aria-pressed", String(!off)); aria(); }
    else if (chip.hidden !== (!off || docked !== "full")) chip.hidden = !off || docked !== "full";
    const e = selId && app.entry(selId), onRay = off && hasEnds(e) && V3(rayPivot(e.p0, e.p1)).distanceTo(controls.target) < 1;
    q("#v3-pv-ray").setAttribute("aria-pressed", String(!!onRay)); q("#v3-pv-ray").disabled = !hasEnds(e);
    if (!url) return;
    for (const [i, a] of ["x", "y", "z"].entries()) { const inp = q("#v3-pv-" + a); if (document.activeElement !== inp) inp.value = off ? String(Math.round(p[i])) : ""; }
    const val = formatPivot(p);
    if (val !== pivotUrlLast) { pivotUrlLast = val;
      if (pivotWhy) announce(off ? `Orbit centre ${p.map(x => fmtKpc(x)).join(", ")} kpc${pivotWhy === "ray" ? ", on the sightline" : ""}` : "Orbit centre back on the galaxy");
      try { const parts = location.search.replace(/^\?/, "").split("&").filter(x => x && !x.startsWith("pv="));
        if (val) parts.push("pv=" + val);
        const search = parts.length ? "?" + parts.join("&") : "";
        if (search !== location.search) history.replaceState(history.state, "", location.pathname + search + location.hash); } catch { /* sandboxed */ } }
    pivotWhy = "";
  }
  /* double-click: the densest sample of the shown field along the clicked ray (half-resolution L1 / L0 copies kept for
     the TF histograms; a velocity view reads its weight field), else the point on the plane through the current centre
     facing the camera */
  function pickPivot(cx, cy) {
    const r = canvas.getBoundingClientRect();
    let o, d;
    if (projMode === "ortho") {
      o = new T.Vector3((cx / r.width) * 2 - 1, 1 - (cy / r.height) * 2, -1).unproject(camera);
      d = camera.getWorldDirection(new T.Vector3()).normalize();
    } else {
      const ndc = new T.Vector3((cx / r.width) * 2 - 1, 1 - (cy / r.height) * 2, 0.5);
      o = camera.position.clone(); d = ndc.unproject(camera).sub(o).normalize();
    }
    const fk = species && (isVel(species) ? wKey(species) || "nH" : species);
    const cubes = fk ? ["L1", "L0"].map(L => { const it = TEX.get(keyOf("gas", fk, L)), m = (manifest?.levels?.[L]?.n || 256) >> 1;
      return it?.sub && it.sub.length === m * m * m ? {data: it.sub, m, half: half(L)} : null; }).filter(Boolean) : [];
    const hit = U.uGasMix.value > 0 ? pickAlongRay(toDisk(o), toDisk(d), cubes, 2) : null;
    if (hit) return fromDisk(hit.p);
    const n = camera.getWorldDirection(new T.Vector3()), pp = planePoint(o.toArray(), d.toArray(), pivotArr(), n.toArray());
    return pp ? V3(pp) : null;
  }
  function pivotToRay() { const e = selId && app.entry(selId);
    if (!hasEnds(e)) { say(e ? NO_ENDPOINTS(e.id) : "select a sightline first", true, true); return false; }
    return pivotTo(rayPivot(e.p0, e.p1), "ray"); }
  { const boot = (() => { try { const raw = location.search.replace(/^\?/, "").split("&").find(x => x.startsWith("pv="));
      return raw ? parsePivot(decodeURIComponent(raw.slice(3)), pivotMax) : null; } catch { return null; } })();
    if (boot) { const t = V3(boot); camera.position.copy(t).addScaledVector(DEF_DIR, DEF_D); controls.target.copy(t); camera.lookAt(t); controls.update(); pivotUrlLast = formatPivot(boot); }
    const camBoot = (() => { try { const raw = location.search.replace(/^\?/, "").split("&").find(x => x.startsWith("cam="));
      return raw ? parseCam(decodeURIComponent(raw.slice(4)), Math.max(5600, 14 * H0)) : null; } catch { return null; } })();
    if (camBoot) { camera.position.set(...camBoot.p); camera.up.set(...camBoot.u).normalize(); camera.lookAt(controls.target); controls.update(); syncPerspectiveNearPlane(); } }

  /* ---- picking a line: nearest within 8 px in screen space ---- */
  const viewer = {webgl2: true, THREE: T, get camera() { return camera; }, scene, renderer, controls, frame, canvas, el: stage, app, hooks: {}, picking: false, stats,
    lod: LOD_C, uniforms: U,
    hybridZoom: {get state() { return HZ.state; }, get box() { return HZ.cur; }, get last() { return HZ.last; }, get enabled() { return HZ.on; }, get available() { return !!HZ.meta; },
      plan: () => hzInitOnce().then(hzPlan), setEnabled(b) { HZ.on = !!b; const box = q("#v3-hz"); if (box) box.checked = HZ.on; if (HZ.on) hzPlan(); else hzLeave(); }},
    presetError: null, loadError: null, get manifest() { return manifest; }, get species() { return species; },
    get res() { const lv = levels(); return GAS_L.filter(L => lv.gas[L] === "bound").pop() || null; }, get wanted() { return wanted; },
    get mode() { return mode; }, get emissionLine() { return emisLine; }, setEmissionLine, get weight() { return velW; }, get weightBound() { return boundW; }, get velocity() { return VELI; }, get message() { return msgEl.textContent; }, get fullscreen() { return isFs(); }, get stars() { return layer.stars; },
    get depthBounds() { return [...depthBounds]; }, get projectionMode() { return projMode; }, get fov() { return curFov; },
    tune: {SMOOTH, WIN_DEFAULT, FADE_DEX, VOL, SEL_GAL, CMAP_DEFAULT, STAR_COMP, STAR_ZOOM, STAR_CLOSE, LOD_C}};
  function nearestLine(x, y, maxPx = 8) {
    const r = canvas.getBoundingClientRect(), v0 = new T.Vector3(), v1 = new T.Vector3(); let best = null, bd = maxPx;
    const zNear = -Math.max(camera.near || 1e-4, 1e-4);
    const clipAndProject = (p0, p1) => {
      v0.set(p0[0], p0[1], p0[2]).applyMatrix4(camera.matrixWorldInverse);
      v1.set(p1[0], p1[1], p1[2]).applyMatrix4(camera.matrixWorldInverse);
      if (projMode !== "ortho") {
        if (v0.z > zNear && v1.z > zNear) return null;
        if (v0.z > zNear) { const t = (zNear - v0.z) / (v1.z - v0.z); v0.lerp(v1, t); }
        else if (v1.z > zNear) { const t = (zNear - v1.z) / (v0.z - v1.z); v1.lerp(v0, t); }
      }
      v0.applyMatrix4(camera.projectionMatrix); v1.applyMatrix4(camera.projectionMatrix);
      return [[(v0.x + 1) / 2 * r.width, (1 - v0.y) / 2 * r.height], [(v1.x + 1) / 2 * r.width, (1 - v1.y) / 2 * r.height]];
    };
    if (!lines.visible) return null;
    LINE_P.forEach(([p0, p1], i) => { const seg = clipAndProject(p0, p1); if (!seg) return;
      const [a, b] = seg;
      const dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy, t = L2 ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / L2)) : 0;
      const d = Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy); if (d < bd) { bd = d; best = LINE_IDS[i]; } });
    return best;
  }
  let down = null;
  canvas.addEventListener("pointerdown", ev => { down = {x: ev.clientX, y: ev.clientY, t: performance.now()}; });
  canvas.addEventListener("pointerup", ev => { if (!down || viewer.picking || docked !== "full") { down = null; return; }
    const moved = Math.hypot(ev.clientX - down.x, ev.clientY - down.y), dt = performance.now() - down.t; down = null;
    if (moved >= (ev.pointerType === "touch" ? 6 : 5) || dt >= 400) return;
    const r = canvas.getBoundingClientRect(), id = nearestLine(ev.clientX - r.left, ev.clientY - r.top, ev.pointerType === "touch" ? 14 : 8);
    if (id) app.select(id, {source: "3d"}); });

  /* ---- fullscreen: Fullscreen API on .v3d (stage + controls), CSS fallback with its own Esc ---- */
  const fsEl = () => document.fullscreenElement || document.webkitFullscreenElement || null;
  let fallbackFs = false, fsExitAt = 0, fsScroll = null;   // fsScroll: page scroll saved on entering fullscreen (tune2)
  const isFs = () => fsEl() === el || fallbackFs;
  function fsChanged() {
    if (fallbackFs && fsEl() === el) { fallbackFs = false; el.classList.remove("v3d-fs"); document.body.classList.remove("v3d-noscroll"); removeEventListener("keydown", onFsKey, true); setInert(false); }
    const on = isFs(); if (!on) fsExitAt = performance.now();
    if (!on && fsScroll) { const [x, y] = fsScroll; fsScroll = null;   // back to where the page was (after the layout settles)
      requestAnimationFrame(() => requestAnimationFrame(() => scrollTo({left: x, top: y, behavior: "instant"}))); }
    q("#v3-fs span").textContent = on ? "Exit fullscreen" : "Fullscreen"; q("#v3-fs").setAttribute("aria-pressed", String(on));
    { const b = q("#v3-fs-stage"); b.setAttribute("aria-pressed", String(on)); b.setAttribute("aria-label", on ? "Exit fullscreen" : "Fullscreen"); b.dataset.tip = on ? "Exit fullscreen (Esc)" : "Fullscreen (Shift+F)";
      b.querySelector("path").setAttribute("d", on ? "M6 2v4H2M14 6h-4V2M10 14v-4h4M2 10h4v4" : "M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4"); }
    /* Phase 3: the control column lives beside the stage; in fullscreen it moves onto it as the closable panel, and back */
    if (on && ctlBox.parentNode !== el) { ctlHome = [ctlBox.parentNode, ctlBox.nextSibling]; el.appendChild(ctlBox); }
    else if (!on && ctlBox.parentNode === el) { const [pa, nx] = ctlHome || []; if (pa) pa.insertBefore(ctlBox, nx && nx.parentNode === pa ? nx : null); else ctlBox.remove(); ctlHome = null; }
    /* tune4: fullscreen opens with the settings panel collapsed (the Controls button shows it), and on exit the focus moves
       from the canvas to the Fullscreen button without a focus ring, so no outline is left around the stage */
    setPanel(on ? false : true); resize(); el.classList.add("v3d-pf");
    if (on) canvas.focus({preventScroll: true, focusVisible: false});   // keyboard ready, but no ring around the whole screen
    else if (document.activeElement === canvas || el.contains(document.activeElement)) { try { q("#v3-fs").focus({preventScroll: true, focusVisible: false}); } catch { canvas.blur(); } } }
  let ctlHome = null;
  function setPanel(open) { const c = ctlBox; c.hidden = isFs() ? !open : false; q("#v3-ctl-toggle").setAttribute("aria-expanded", String(!c.hidden));
    el.classList.toggle("v3d-panel", isFs() && !c.hidden); }
  /* fix-ui FE-08: while the CSS fallback covers the page, everything behind it is inert, so Tab stays inside the viewer */
  let inertEls = [];
  function setInert(on) {
    for (const e of inertEls) e.inert = false; inertEls = [];
    if (on) for (let n = el; n && n.parentElement && n !== document.body; n = n.parentElement)
      for (const sib of n.parentElement.children) if (sib !== n && !sib.inert && !["SCRIPT", "STYLE", "LINK"].includes(sib.tagName)) { sib.inert = true; inertEls.push(sib); } }
  const onFsKey = ev => { if (fallbackFs && ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); toggleFullscreen(false); } };
  async function toggleFullscreen(force) {
    const on = force === undefined ? !isFs() : !!force;
    if (on === isFs()) return on;
    if (on && docked !== "full") return false;          // Phase 3: never from the thumbnail
    if (on) {
      fsScroll = [scrollX, scrollY];
      // a requestFullscreen promise that never settles (seen in headless Edge) must not leave the button dead:
      // after 1.5 s without native fullscreen, use the CSS fallback (fsChanged drops it if native arrives later)
      try { if (el.requestFullscreen) { const ok = await Promise.race([el.requestFullscreen({navigationUI: "hide"}).then(() => true),
          new Promise(r => setTimeout(() => r(fsEl() === el), 1500))]); if (ok || fsEl() === el) return true; }
        if (el.webkitRequestFullscreen) { el.webkitRequestFullscreen(); await new Promise(r => setTimeout(r, 150)); if (fsEl() === el) return true; } } catch { /* no permission: fall back */ }
      fallbackFs = true; el.classList.add("v3d-fs"); document.body.classList.add("v3d-noscroll"); addEventListener("keydown", onFsKey, true); setInert(true); fsChanged(); return true;
    }
    if (fallbackFs) { fallbackFs = false; el.classList.remove("v3d-fs"); document.body.classList.remove("v3d-noscroll"); removeEventListener("keydown", onFsKey, true); setInert(false); fsChanged(); return false; }
    try { if (document.exitFullscreen) await document.exitFullscreen(); else document.webkitExitFullscreen?.(); } catch { /* already out */ }
    return false;
  }
  el.addEventListener("keydown", ev => { if (ev.key === "Tab") el.classList.remove("v3d-pf"); }, true);
  el.addEventListener("pointerdown", () => el.classList.remove("v3d-pf"), true);
  document.addEventListener("fullscreenchange", fsChanged); document.addEventListener("webkitfullscreenchange", fsChanged);
  q("#v3-fs").addEventListener("click", () => toggleFullscreen());
  q("#v3-fs-stage").addEventListener("click", () => toggleFullscreen());
  q("#v3-head").addEventListener("click", () => import("./headctl.js").then(H => H.toggle(viewer, q("#v3-head"))));   /* head, hand and tilt control, loaded on first use */
  q("#v3-fs-exit").addEventListener("click", () => toggleFullscreen(false));
  q("#v3-ctl-toggle").addEventListener("click", () => setPanel(ctlBox.hidden));

  /* ---- keyboard on the canvas ---- */
  const STUDIO_PASSTHROUGH_KEYS = new Set(["v", "t", "e", "p", "f", "[", "]", "\\"]);
  canvas.addEventListener("keydown", ev => {
    if (ev.ctrlKey || ev.metaKey || ev.altKey || ev.isComposing || docked !== "full") return;     // fix-ui FE-07: Cmd/Ctrl/Alt shortcuts stay the browser's
    const k = ev.key;
    let isEmbedded = false;
    try { isEmbedded = window.self !== window.top; } catch { isEmbedded = true; }
    if (isEmbedded) {
      const kl = typeof k === "string" ? k.toLowerCase() : "";
      if (k === "?" || (ev.shiftKey && ev.code === "Slash")) return;
      if (!ev.shiftKey && (STUDIO_PASSTHROUGH_KEYS.has(kl) || ev.code === "Backslash")) return;
      if (k === "Escape" && !viewer.picking) return;
    }
    const tgt = controls.target, off = camera.position.clone().sub(tgt), rot = (axis, deg) => { off.applyAxisAngle(axis, deg * Math.PI / 180); camera.position.copy(tgt).add(off); camera.lookAt(tgt); controls.update(); };
    const POLAR_EPS = 0.02;
    const upN = camera.up.clone(); if (upN.lengthSq() < 1e-12) upN.set(0, 1, 0); else upN.normalize();
    const right = new T.Vector3().crossVectors(off, upN);
    if (right.lengthSq() < 1e-10) { const ref = Math.abs(upN.x) < 0.9 ? new T.Vector3(1, 0, 0) : new T.Vector3(0, 0, 1); right.crossVectors(upN, ref); }
    right.normalize();
    const pitch = deg => { if (off.lengthSq() < 1e-12) return; const phi = off.angleTo(upN), targetPhi = Math.max(POLAR_EPS, Math.min(Math.PI - POLAR_EPS, phi - deg * Math.PI / 180)), delta = phi - targetPhi; if (Math.abs(delta) > 1e-7) rot(right, delta * 180 / Math.PI); };
    if (k === "ArrowLeft") rot(upN, -5); else if (k === "ArrowRight") rot(upN, 5);
    else if (k === "ArrowUp") pitch(-5); else if (k === "ArrowDown") pitch(5);
    else if (k === "+" || k === "=") { if (projMode === "ortho") { orthoCam.zoom = Math.min(200, (orthoCam.zoom || 1) * 1.15); orthoCam.updateProjectionMatrix(); } else { camera.position.copy(tgt).add(off.multiplyScalar(0.87)); } controls.update(); }
    else if (k === "-" || k === "_") { if (projMode === "ortho") { orthoCam.zoom = Math.max(0.05, (orthoCam.zoom || 1) * 0.87); orthoCam.updateProjectionMatrix(); } else { camera.position.copy(tgt).add(off.multiplyScalar(1.15)); } controls.update(); }
    else if ((k === "F" || k === "f") && ev.shiftKey) toggleFullscreen();
    else if (k === "f" || k === "F") { sfx("snap"); setPreset("face-on"); } else if (k === "e" || k === "E") { sfx("snap"); setPreset("edge-on"); }
    else if (k === "r" || k === "R") { sfx("snap"); setPreset("reset"); } else if (k === "a" || k === "A") { sfx("snap"); setPreset("sightline"); }
    else if (k === "m" || k === "M") setMode(mode === "integral" ? (modeOk(species, "emission") ? "emission" : "volume") : mode === "emission" ? "volume" : "integral");
    else if (k === "s" || k === "S") setStars({on: !layer.stars});
    else if (k === "g" || k === "G") setGuides({ring: !guides.visible});
    else if (k === "p" || k === "P") viewer.hooks.togglePick?.();
    else if ((k === "c" || k === "C") && !ev.shiftKey) recentre();
    else if ((k === "o" || k === "O") && !ev.shiftKey) { sfx(fullOrbit ? "pause" : "play"); setOrbit(!fullOrbit); }
    else if (k === "Escape") { if (fsEl() || performance.now() - fsExitAt < 400) return; viewer.hooks.exitPick?.(); }   // Esc that leaves fullscreen does not also leave pick mode
    else return;
    ev.preventDefault(); ev.stopPropagation(); render(); });

  /* ---- controls ---- */
  speciesUnits();
  for (const c of CMAPS) { const o = document.createElement("option"); o.value = c; o.textContent = c; q("#v3-cmap").appendChild(o); }
  for (const i of ctlBox.querySelectorAll('input[name="v3-mode"]')) i.disabled = !manifest;
  for (const id of ["#v3-lo", "#v3-hi", "#v3-op", "#v3-cmap", "#v3-gasmix", "#v3-starmix", "#v3-mu0", "#v3-stars", "#v3-dust", "#v3-dust-law", "#v3-vw", "#v3-weight", "#v3-emis-line"]) q(id).disabled = !manifest;
  if (!manifest?.stars) for (const id of ["#v3-stars", "#v3-starmix", "#v3-mu0", "#v3-dust", "#v3-dust-law"]) q(id).disabled = true;
  q("#v3-species").addEventListener("change", ev => { if (ev.target.name === "v3-species" && ev.target.checked) { sfx("select"); if (mode === "emission") setMode("integral"); setSpecies(ev.target.value); } });
  q("#v3-mode").addEventListener("change", ev => { if (ev.target.name === "v3-mode" && ev.target.checked) { sfx("select"); setMode(ev.target.value); } });
  q("#v3-emis-line").addEventListener("change", ev => { sfx("select"); setEmissionLine(ev.target.value); });
  /* ---- THOR-inspired Depth-Slab Slicing, Ortho/Persp + FOV, & Field-Smart Auto/3sigma/Smooth Colorbar ---- */
  const rangeState = {auto: false, sigmaClip: false, smooth: false, alpha: 0.20, lastFieldKey: "", emaLo: null, emaHi: null};
  const activeFieldKey = () => (mode === "emission" ? `emission:${emisLine}` : `${mode}:${species || ""}`);
  function syncRangeBtns() {
    q("[data-v3d-range-auto]")?.setAttribute("aria-pressed", String(rangeState.auto));
    q("[data-v3d-range-sigmaclip]")?.setAttribute("aria-pressed", String(rangeState.sigmaClip));
    q("[data-v3d-range-smooth]")?.setAttribute("aria-pressed", String(rangeState.smooth));
  }
  function activeScalarCodes() {
    if (!manifest) return null;
    if (mode === "emission") {
      for (const L of ["L1", "L0", "L2"]) {
        const it = TEX.get(keyOf("cloudy", emisLine, L));
        if (it?.codes) return {codes: it.codes, level: L};
      }
      return null;
    }
    if (!species || isVel(species)) return null;
    for (const L of ["L1", "L0", "L2"]) {
      const it = TEX.get(keyOf("gas", species, L));
      if (it?.codes) return {codes: it.codes, level: L};
    }
    return null;
  }
  function computeRangeFromCodes(codes, vmin, vmax, sigmaClip) {
    if (!codes || !(vmax > vmin)) return null;
    const step = (vmax - vmin) / 254;
    let total = 0;
    for (let qv = 1; qv < 256; qv++) total += codes[qv] || 0;
    if (!(total > 0)) return null;
    if (!sigmaClip) {
      const loT = total * 0.02, hiT = total * 0.985;
      let acc = 0, lo = vmin, hi = vmax, gotLo = false;
      for (let qv = 1; qv < 256; qv++) {
        const c = codes[qv] || 0; if (!c) continue;
        const v = vmin + (qv - 1) * step; acc += c;
        if (!gotLo && acc >= loT) { lo = v; gotLo = true; }
        if (acc >= hiT) { hi = v; break; }
      }
      return hi > lo + 0.15 ? [lo, hi] : [lo, lo + 0.25];
    }
    const active = new Uint8Array(256);
    for (let qv = 1; qv < 256; qv++) if (codes[qv] > 0) active[qv] = 1;
    let mu = 0, sd = 0;
    for (let iter = 0; iter < 5; iter++) {
      let wSum = 0, s1 = 0;
      for (let qv = 1; qv < 256; qv++) { if (!active[qv]) continue; const c = codes[qv]; wSum += c; s1 += c * (vmin + (qv - 1) * step); }
      if (!(wSum > 0)) break;
      mu = s1 / wSum;
      let s2 = 0;
      for (let qv = 1; qv < 256; qv++) { if (!active[qv]) continue; const dv = (vmin + (qv - 1) * step) - mu; s2 += codes[qv] * dv * dv; }
      sd = Math.sqrt(s2 / wSum);
      if (sd <= 1e-5) break;
      let dropped = 0;
      for (let qv = 1; qv < 256; qv++) { if (!active[qv]) continue; if (Math.abs((vmin + (qv - 1) * step) - mu) > 3.0 * sd) { active[qv] = 0; dropped++; } }
      if (!dropped) break;
    }
    let minV = vmax, maxV = vmin;
    for (let qv = 1; qv < 256; qv++) if (active[qv]) { const v = vmin + (qv - 1) * step; if (v < minV) minV = v; if (v > maxV) maxV = v; }
    const lo = Math.max(minV, mu - 3.0 * sd), hi = Math.min(maxV, mu + 3.0 * sd);
    return hi > lo + 0.15 ? [lo, hi] : [mu - 0.5, mu + 0.5];
  }
  function computeAutoTargetRange(useSigmaClip) {
    if (!manifest || (!species && mode !== "emission")) return null;
    if (mode !== "emission" && isVel(species)) {
      const V = VELI?.V || 1000, W = Math.round(Math.min(V, useSigmaClip ? VEL_W * 0.75 : VEL_W));
      return {velW: Math.max(VEL_WMIN, W)};
    }
    const [a, b] = winRange(species);
    const slabFrac = Math.max(0.05, depthBounds[1] - depthBounds[0]);
    const slabShift = (mode === "integral" && !weighted(species)) || mode === "emission" ? Math.log10(slabFrac) : 0;
    const sc = activeScalarCodes();
    let lo, hi;
    if (mode === "emission") {
      const s0 = fieldTf(species);
      if (sc) {
        const base = computeRangeFromCodes(sc.codes, U.uGasRange.value.x, U.uGasRange.value.y, useSigmaClip);
        if (base) { const shift = (0.5 * (s0.lo + s0.hi) - 0.5 * (base[0] + base[1])) + slabShift; lo = base[0] + shift; hi = base[1] + shift; }
      }
      if (!Number.isFinite(lo) || !Number.isFinite(hi)) { lo = s0.lo + slabShift; hi = s0.hi + slabShift; }
    } else {
      const f = fld(species); if (!f) return null;
      const raw = sc ? computeRangeFromCodes(sc.codes, f.vmin, f.vmax, useSigmaClip) : null;
      if (raw) {
        if (mode === "volume" || weighted(species)) { [lo, hi] = raw; }
        else {
          const projLo = f.proj?.vmin ?? (f.vmin + 21.5), projHi = f.proj?.vmax ?? (f.vmax + 21.5);
          const span = Math.max(0.4, projHi - projLo);
          const fSpan = Math.max(0.4, f.vmax - f.vmin);
          const qLo = Math.max(0, Math.min(0.22, ((raw[0] - f.vmin) / fSpan) * 0.35));
          const qHi = useSigmaClip ? 0.94 : 0.98;
          lo = projLo + qLo * span + slabShift;
          hi = projLo + qHi * span + slabShift;
        }
      } else { const s0 = fieldTf(species); lo = s0.lo + slabShift; hi = s0.hi + slabShift; }
    }
    lo = Math.max(a, Math.min(b - 0.2, lo));
    hi = Math.max(lo + 0.2, Math.min(b, hi));
    return {lo: +lo.toFixed(2), hi: +hi.toFixed(2)};
  }
  function applyAutoRange({forceSnap = false} = {}) {
    if (!manifest || (!species && mode !== "emission")) return null;
    const fk = activeFieldKey(), fieldChanged = fk !== rangeState.lastFieldKey;
    if (!rangeState.auto && !rangeState.sigmaClip) {
      if (fieldChanged) { const sCur = fieldTf(species); rangeState.lastFieldKey = fk; rangeState.emaLo = sCur.lo; rangeState.emaHi = sCur.hi; }
      return null;
    }
    const target = computeAutoTargetRange(rangeState.sigmaClip);
    if (!target) return null;
    if (target.velW !== undefined) {
      rangeState.lastFieldKey = fk;
      setTransfer({W: target.velW});
      return {W: target.velW, snapped: true};
    }
    const snap = fieldChanged || forceSnap || !rangeState.smooth || rangeState.emaLo === null || rangeState.emaHi === null;
    if (snap) { rangeState.emaLo = target.lo; rangeState.emaHi = target.hi; rangeState.lastFieldKey = fk; }
    else {
      const al = rangeState.alpha;
      rangeState.emaLo = +(rangeState.emaLo + al * (target.lo - rangeState.emaLo)).toFixed(2);
      rangeState.emaHi = +(rangeState.emaHi + al * (target.hi - rangeState.emaHi)).toFixed(2);
      if (rangeState.emaHi <= rangeState.emaLo + 0.1) rangeState.emaHi = +(rangeState.emaLo + 0.2).toFixed(2);
    }
    setTransfer({lo: rangeState.emaLo, hi: rangeState.emaHi});
    viewer?.hooks?.onColorbarAutoRangeChanged?.({...rangeState, lo: rangeState.emaLo, hi: rangeState.emaHi, snapped: snap, fieldKey: fk});
    return {lo: rangeState.emaLo, hi: rangeState.emaHi, snapped: snap};
  }
  function setColorbarAutoRange(opts = {}) {
    if (opts.auto !== undefined) { rangeState.auto = !!opts.auto; if (rangeState.auto) rangeState.sigmaClip = false; }
    if (opts.sigmaClip !== undefined) { rangeState.sigmaClip = !!opts.sigmaClip; if (rangeState.sigmaClip) rangeState.auto = false; }
    if (opts.smooth !== undefined) rangeState.smooth = !!opts.smooth;
    syncRangeBtns();
    if (rangeState.auto || rangeState.sigmaClip) applyAutoRange({forceSnap: Boolean(opts.snap)});
    else viewer?.hooks?.onColorbarAutoRangeChanged?.({...rangeState, fieldKey: activeFieldKey()});
    return {...rangeState};
  }
  function setProjectionMode(m) {
    const prevMode = projMode;
    const next = (m === "ortho" || m === "orthographic") ? "ortho" : "persp";
    const aspect = (stage.clientWidth || 600) / Math.max(stage.clientHeight || 400, 1);
    if (next !== projMode) {
      anim++;
      const hv = hVis();
      if (next === "ortho") {
        orthoCam.position.copy(perspCam.position); orthoCam.up.copy(perspCam.up).normalize();
        orthoCam.top = hv; orthoCam.bottom = -hv; orthoCam.left = -hv * aspect; orthoCam.right = hv * aspect;
        orthoCam.zoom = 1; orthoCam.lookAt(controls.target); orthoCam.updateProjectionMatrix();
        camera = orthoCam;
      } else {
        const dir = orthoCam.position.clone().sub(controls.target);
        if (dir.lengthSq() < 1e-8) dir.copy(DEF_DIR); else dir.normalize();
        const tanHalf = Math.tan(curFov * Math.PI / 360);
        const dMatch = Math.max(controls.minDistance, Math.min(controls.maxDistance, hv / Math.max(tanHalf, 1e-4)));
        perspCam.position.copy(controls.target).addScaledVector(dir, dMatch);
        perspCam.up.copy(orthoCam.up).normalize(); perspCam.fov = curFov; perspCam.aspect = aspect;
        perspCam.lookAt(controls.target); perspCam.updateProjectionMatrix();
        camera = perspCam;
      }
      projMode = next; controls.object = camera; controls.update();
    }
    q('[data-v3d-proj="persp"]')?.setAttribute("aria-pressed", String(projMode === "persp"));
    q('[data-v3d-proj="ortho"]')?.setAttribute("aria-pressed", String(projMode === "ortho"));
    const fovRow = q("#v3-fov-row"); if (fovRow) fovRow.style.opacity = projMode === "ortho" ? "0.55" : "";
    render();
    if (projMode !== prevMode) viewer?.hooks?.onProjectionChanged?.({mode: projMode, fov: curFov}); // hook only on a real change: the host echoes our state back and an unconditional hook loops forever
    return projMode;
  }
  function setFov(deg) {
    const v = Math.max(15, Math.min(90, Math.round(Number(deg) || FOV)));
    const fovChanged = v !== curFov;
    curFov = v; perspCam.fov = v; perspCam.updateProjectionMatrix();
    const elF = q("[data-v3d-fov]"), outF = q("#v3-fov-o");
    if (elF) elF.value = String(v);
    if (outF) outF.textContent = `${v}°`;
    fillRanges(); render();
    if (fovChanged) viewer?.hooks?.onProjectionChanged?.({mode: projMode, fov: curFov});
    return curFov;
  }
  function setDepthBounds(startFrac = 0, endFrac = 1) {
    let s = Number.isFinite(+startFrac) ? Math.max(0, Math.min(0.99, +startFrac)) : 0;
    let e = Number.isFinite(+endFrac) ? Math.max(0.01, Math.min(1, +endFrac)) : 1;
    if (e < s + 0.01) { e = Math.min(1, s + 0.01); s = Math.max(0, e - 0.01); }
    const prevBounds = depthBounds;
    depthBounds = [+(s.toFixed(3)), +(e.toFixed(3))];
    if (U.uDepthBounds) U.uDepthBounds.value.set(depthBounds[0], depthBounds[1]);
    const nEl = q("[data-v3d-depth-near]"), fEl = q("[data-v3d-depth-far]");
    const nOut = q("#v3-depth-near-o"), fOut = q("#v3-depth-far-o");
    if (nEl) nEl.value = String(depthBounds[0]);
    if (fEl) fEl.value = String(depthBounds[1]);
    if (nOut) nOut.textContent = `${Math.round(depthBounds[0] * 100)}%`;
    if (fOut) fOut.textContent = `${Math.round(depthBounds[1] * 100)}%`;
    fillRanges();
    if (rangeState.auto || rangeState.sigmaClip) applyAutoRange({forceSnap: false});
    render();
    if (depthBounds[0] !== prevBounds[0] || depthBounds[1] !== prevBounds[1]) viewer?.hooks?.onDepthBoundsChanged?.([...depthBounds]);
    return [...depthBounds];
  }
  {
    const qsBoot = new URLSearchParams(location.search);
    const fovBoot = Number(qsBoot.get("fov"));
    if (Number.isFinite(fovBoot) && fovBoot >= 15 && fovBoot <= 90) setFov(fovBoot);
    const projBoot = (qsBoot.get("proj") || "").trim().toLowerCase();
    if (projBoot === "ortho" || projBoot === "orthographic") {
      setProjectionMode("ortho");
      const otBoot = Number(qsBoot.get("ot"));
      if (Number.isFinite(otBoot) && otBoot > 0) {
        const aspect = (stage.clientWidth || 600) / Math.max(stage.clientHeight || 400, 1);
        orthoCam.top = otBoot; orthoCam.bottom = -otBoot; orthoCam.left = -otBoot * aspect; orthoCam.right = otBoot * aspect;
      }
      const ozBoot = Number(qsBoot.get("oz"));
      if (Number.isFinite(ozBoot) && ozBoot > 0) {
        orthoCam.zoom = Math.max(controls.minZoom || 0.05, Math.min(controls.maxZoom || 200, ozBoot));
      }
      orthoCam.updateProjectionMatrix();
      controls.update();
    }
  }

  q("#v3-lo").addEventListener("input", ev => { rangeState.auto = false; rangeState.sigmaClip = false; syncRangeBtns(); if (tfWinMode()) setTfWin(+ev.target.value, null); else { setTransfer({lo: Math.min(+ev.target.value, fieldTf(species).hi - 0.1)}); rangeState.emaLo = fieldTf(species).lo; } });
  q("#v3-hi").addEventListener("input", ev => { rangeState.auto = false; rangeState.sigmaClip = false; syncRangeBtns(); if (tfWinMode()) setTfWin(null, +ev.target.value); else { setTransfer({hi: Math.max(+ev.target.value, fieldTf(species).lo + 0.1)}); rangeState.emaHi = fieldTf(species).hi; } });
  q("[data-v3d-range-auto]")?.addEventListener("click", () => { sfx("select"); setColorbarAutoRange({auto: !rangeState.auto}); });
  q("[data-v3d-range-sigmaclip]")?.addEventListener("click", () => { sfx("select"); setColorbarAutoRange({sigmaClip: !rangeState.sigmaClip}); });
  q("[data-v3d-range-smooth]")?.addEventListener("click", () => { sfx("select"); setColorbarAutoRange({smooth: !rangeState.smooth}); });
  q('[data-v3d-proj="persp"]')?.addEventListener("click", () => { sfx("select"); setProjectionMode("persp"); });
  q('[data-v3d-proj="ortho"]')?.addEventListener("click", () => { sfx("select"); setProjectionMode("ortho"); });
  q("[data-v3d-fov]")?.addEventListener("input", ev => setFov(+ev.target.value));
  q("[data-v3d-depth-near]")?.addEventListener("input", ev => setDepthBounds(+ev.target.value, Math.max(+ev.target.value + 0.01, depthBounds[1])));
  q("[data-v3d-depth-far]")?.addEventListener("input", ev => setDepthBounds(Math.min(depthBounds[0], +ev.target.value - 0.01), +ev.target.value));
  q("#v3-op").addEventListener("input", ev => setTransfer({opacity: +ev.target.value}));
  q("#v3-cmap").addEventListener("change", ev => setTransfer({cmap: ev.target.value}));
  q("#v3-vw").addEventListener("input", ev => setTransfer({W: +ev.target.value}));
  q("#v3-weight").addEventListener("change", ev => setWeight(ev.target.value));
  q("#v3-gasmix").addEventListener("input", ev => setStars({gasMix: +ev.target.value}));
  q("#v3-starmix").addEventListener("input", ev => setStars({mix: +ev.target.value}));
  q("#v3-mu0").addEventListener("input", ev => setStars({mu0: +ev.target.value}));
  q("#v3-stars").addEventListener("change", ev => setStars({on: ev.target.checked}));
  q("#v3-dust").addEventListener("change", ev => setStars({dust: ev.target.checked}));
  q("#v3-dust-law").addEventListener("change", ev => setStars({dustLaw: ev.target.value}));
  q("#v3-guides").addEventListener("change", ev => setGuides({ring: ev.target.checked}));
  q("#v3-scale").addEventListener("change", ev => setGuides({scale: ev.target.checked}));
  q("#v3-lines").addEventListener("change", ev => setLines(ev.target.value));
  ctlBox.querySelectorAll(".presets [data-p]").forEach(b => b.addEventListener("click", () => { sfx("snap"); setPreset(b.dataset.p); }));
  /* ux4 pivot controls: stage chip, View card galaxy | ray, kpc form, double-click on the stage */
  q("#v3-pivot").addEventListener("click", () => { recentre(); canvas.focus({preventScroll: true}); });
  q("#v3-orbit").addEventListener("click", () => { sfx(fullOrbit ? "pause" : "play"); setOrbit(!fullOrbit); });
  q("#v3-orbit-axis").addEventListener("change", ev => { orbitAxis = ["auto", "spin", "major", "minor"].includes(ev.target.value) ? ev.target.value : "auto"; orbitAxisNow = null; orbitTip(); });
  q("#v3-orbit-speed").addEventListener("input", ev => { const raw = Number(ev.target.value), mag = Math.max(0, Math.min(45, Number.isFinite(raw) ? raw : 20)); orbitDeg = orbitDeg < 0 ? -mag : mag; q("#v3-orbit-speed-o").textContent = Math.round(mag) + "°/s"; });
  /* owner 2026-11-14: zooming, panning or turning the view no longer stops the orbit; only the stop button (or O) does */
  q("#v3-pv-gal").addEventListener("click", recentre);
  q("#v3-pv-ray").addEventListener("click", pivotToRay);
  q("#v3-pv-form").addEventListener("submit", ev => { ev.preventDefault();
    const v = ["x", "y", "z"].map(a => { const x = parseFloat(q("#v3-pv-" + a).value); return Number.isFinite(x) ? x : 0; });
    const p = parsePivot(v.join(",")); pivotTo(p || [0, 0, 0], p ? "typed" : "galaxy"); });
  canvas.addEventListener("dblclick", ev => { if (viewer.picking || docked !== "full") return; ev.preventDefault();
    const r = canvas.getBoundingClientRect(), p = pickPivot(ev.clientX - r.left, ev.clientY - r.top); if (p) pivotTo(p, "pick"); });
  controls.addEventListener("change", () => syncPivot());
  controls.addEventListener("end", () => syncPivot(true));
  function setLines(m) { if (!["selected", "showcase", "all", "none"].includes(m)) return; linesMode = m; q("#v3-lines").value = m;
    refreshLines();
    viewer?.hooks?.onLinesChanged?.(m); }

  const onSel = ev => { select(ev.detail?.id); syncPivot(); }, onCat = () => refreshLines();
  addEventListener("tng:select", onSel); addEventListener("tng:catalog", onCat);
  /* credits (2026-11): the stage's ID badge names the simulation, the subhalo and the redshift (separate spans, no separator
     characters); a click or Enter opens the page's Data and credits dialog (app.openCredits). The engine is rebuilt per galaxy,
     and tng:galaxy refreshes it too */
  const idEl = q("#v3-id");
  function idBadge() { if (!idEl) return; const g = app.config?.galaxy || G, id = (typeof app.galaxy === "function" ? app.galaxy() : null) ?? g.subhalo_id;
    idEl.hidden = id == null || typeof app.openCredits !== "function"; if (id == null) return;
    const sim = g.sim || "TNG50-1", z = g.redshift ?? 0, fire = /^FIRE/i.test(sim);
    idEl.querySelector(".s").textContent = sim; idEl.querySelector(".g").textContent = fire ? `Halo ${id}` : `Subhalo ${id}`; idEl.querySelector(".z").textContent = `z = ${z}`;
    idEl.setAttribute("aria-label", `${sim} ${fire ? "halo" : "subhalo"} ${id} at redshift ${z}, data credits`); }
  idEl?.addEventListener("click", ev => { ev.stopPropagation(); app.openCredits?.(idEl); });
  idEl?.addEventListener("pointerdown", ev => ev.stopPropagation());
  const onGal = () => idBadge(); addEventListener("tng:galaxy", onGal); idBadge();
  /* tf3d API: setTf("ramp" | "thor" | "nelson16" | "iso" | "clouds" | state) for the current field; tfState() a copy; tfOn() */
  function setTf(x) { if (typeof x === "string") return tfApplyPreset(x); if (!x || !tfOk(species)) return false;
    const sanitized = sanitizeTF({...tfState(species), ...x, preset: x.preset || "custom"}, tfCtx(species));
    onTfEdit(sanitized, {commit: true, reason: "api"}); syncTfCard(); return true; }
  Object.assign(viewer, {setTf, tfState: () => (species && tfs[species] ? JSON.parse(JSON.stringify(tfs[species])) : null), tfOn: () => tfOn(), tfEditor: tfEd});
  /* ux4 pivot API: viewer.pivot -> [x, y, z] kpc; setPivot([x, y, z] | "galaxy" | "ray") -> bool; pickPivot(x, y) -> Vector3 | null
     (CSS px in the canvas, no move) */
  Object.defineProperty(viewer, "pivot", {get: () => pivotArr().map(r1), enumerable: true});
  Object.assign(viewer, {setPivot: p => (p === "galaxy" ? recentre() : p === "ray" ? pivotToRay() : Array.isArray(p) && p.length === 3 && p.every(Number.isFinite) ? pivotTo(p, "api") : false),
    recentre, pickPivot: (x, y) => pickPivot(x, y)});

  function getFieldLegend(k = species, m = mode) {
    if (!manifest || (!k && m !== "emission")) return null;
    if (m === "emission") {
      const s = fieldTf(k, m);
      return { species: k || species || "nH", mode: m, cmap: s.cmap, lo: s.lo, hi: s.hi, isLog: true, units: "erg s^-1 cm^-2 arcsec^-2", words: null };
    }
    if (!k) return null;
    if (isVel(k)) {
      if (!VELI) return null;
      const v = velView(k), s = fieldTf(k, m);
      return { species: k, mode: m, cmap: s.cmap, lo: s.lo, hi: s.hi, isLog: false, units: VELI.units || "km/s", signed: Boolean(v?.signed), words: v?.words ?? null };
    }
    const f = fld(k);
    if (!f?.cubes) return null;
    const s = fieldTf(k, m);
    const integ = m === "integral";
    const units = integ ? (weighted(k) ? (f.units || "") : (f.proj?.units || "cm^-2")) : (f.units || "");
    let lo = s.lo, hi = s.hi;
    if (k === species && m === mode && tfOn() && tfs[species]?.win) {
      lo = tfs[species].win[0];
      hi = tfs[species].win[1];
    }
    return { species: k, mode: m, cmap: s.cmap, lo, hi, isLog: true, units, words: null };
  }

  /* ---- 3D save, publication export & camera deep-link ---- */
  function getSceneSnapshot() {
    const tr = species ? {...fieldTf(species)} : null;
    const tfSt = species && tfs[species] ? JSON.parse(JSON.stringify(tfs[species])) : null;
    const tfEnc = species && tfOk(species) && tfs[species] ? encodeTF(tfs[species], tfCtx(species)) : "";
    return {
      species: species || wanted || "nH",
      mode,
      emissionLine: emisLine,
      weight: velW,
      transfer: tr,
      tf: tfSt,
      tfs: JSON.parse(JSON.stringify(tfs)),
      tfEncoded: tfEnc,
      transferFunction2dPreset: studioTf2d?.enabled ? studioTf2d.presetId : null,
      camera: {
        position: camera.position.toArray().map(r2),
        target: controls.target.toArray().map(r2),
        up: camera.up.toArray().map(r2),
        fov: curFov,
        projection: projMode,
        orthoZoom: Number((orthoCam.zoom || 1).toFixed(4)),
        orthoTop: Number((orthoCam.top || 100).toFixed(4))
      },
      depthBounds: [...depthBounds],
      pivot: pivotArr().map(r1),
      layers: {...layer, stars: !!layer.stars, guides: !!guides.visible, scaleBar: !!scaleOn},
      linesMode,
      selectedSightline: selId
    };
  }
  async function applySceneSnapshot(snap = {}) {
    if (!snap || typeof snap !== "object") return false;
    if (snap.species && canShow(snap.species)) await setSpecies(snap.species);
    if (disposed) return false;
    if (snap.emissionLine && isCloudyLine(snap.emissionLine)) setEmissionLine(snap.emissionLine);
    if (snap.mode && ["integral", "emission", "volume"].includes(snap.mode)) setMode(snap.mode);
    if (snap.weight) setWeight(snap.weight);
    if (snap.tfs && typeof snap.tfs === "object") {
      for (const [fk, fv] of Object.entries(snap.tfs)) {
        if (tfOk(fk) && fv && typeof fv === "object") tfs[fk] = sanitizeTF(fv, tfCtx(fk));
      }
    }
    if (snap.transfer && typeof snap.transfer === "object") setTransfer(snap.transfer);
    if (snap.tf) setTf(snap.tf);
    else if (snap.tfEncoded && tfOk(species)) { const dec = decodeTF(snap.tfEncoded, tfCtx(species)); if (dec) setTf(dec); }
    if (snap.transferFunction2dPreset === null && studioTf2d?.enabled) setTransferFunction2D({ enabled: false });
    if (snap.layers && typeof snap.layers === "object") {
      setStars({
        on: snap.layers.stars,
        dust: snap.layers.dust,
        dustLaw: snap.layers.dustLaw,
        dustStrength: snap.layers.dustStrength,
        gasMix: snap.layers.gasMix,
        mix: snap.layers.starMix,
        mu0: snap.layers.mu0,
        Q: snap.layers.Q,
        sat: snap.layers.sat,
        crispness: snap.layers.starCrispness,
        pointSize: snap.layers.starPointSize,
        bloomStrength: snap.layers.starBloom,
      });
      setGuides({ring: snap.layers.guides, scale: snap.layers.scaleBar});
    }
    if (Array.isArray(snap.depthBounds) && snap.depthBounds.length === 2) {
      setDepthBounds(+snap.depthBounds[0], +snap.depthBounds[1]);
    }
    if (snap.linesMode) setLines(snap.linesMode);
    if (snap.selectedSightline !== undefined) select(snap.selectedSightline);
    anim++;
    if (Array.isArray(snap.pivot) && snap.pivot.length === 3) {
      controls.target.set(+snap.pivot[0] || 0, +snap.pivot[1] || 0, +snap.pivot[2] || 0);
    }
    if (snap.camera && typeof snap.camera === "object") {
      if (Number.isFinite(+snap.camera.fov)) {
        setFov(+snap.camera.fov);
      }
      if (Array.isArray(snap.camera.target) && snap.camera.target.length === 3) controls.target.set(...snap.camera.target);
      if (Array.isArray(snap.camera.position) && snap.camera.position.length === 3) camera.position.set(...snap.camera.position);
      if (Array.isArray(snap.camera.up) && snap.camera.up.length === 3) camera.up.set(...snap.camera.up).normalize();
      if (snap.camera.projection === "ortho" || snap.camera.projection === "persp") {
        setProjectionMode(snap.camera.projection);
      }
      if (Array.isArray(snap.camera.target) && snap.camera.target.length === 3) controls.target.set(...snap.camera.target);
      if (Array.isArray(snap.camera.position) && snap.camera.position.length === 3) camera.position.set(...snap.camera.position);
      if (Array.isArray(snap.camera.up) && snap.camera.up.length === 3) camera.up.set(...snap.camera.up).normalize();
      if (Number.isFinite(+snap.camera.orthoTop) && +snap.camera.orthoTop > 0) {
        const aspect = (stage.clientWidth || 600) / Math.max(stage.clientHeight || 400, 1);
        const hv = +snap.camera.orthoTop;
        orthoCam.top = hv; orthoCam.bottom = -hv; orthoCam.left = -hv * aspect; orthoCam.right = hv * aspect;
      }
      if (Number.isFinite(+snap.camera.orthoZoom) && +snap.camera.orthoZoom > 0) {
        orthoCam.zoom = Math.max(controls.minZoom || 0.05, Math.min(controls.maxZoom || 200, +snap.camera.orthoZoom));
      }
      orthoCam.updateProjectionMatrix();
      syncPerspectiveNearPlane();
      camera.lookAt(controls.target);
      controls.update();
    }
    syncPivot(true);
    draw(true);
    return true;
  }
  function writeCamUrl() {
    const camVal = formatCam(camera.position.toArray(), camera.up.toArray());
    const pvVal = formatPivot(pivotArr());
    const tfOnNow = !!species && mode === "volume" && (tfOk(species) || isVel(species));
    const tfVal = tfOnNow ? (species + "~" + (tfOk(species) ? encodeTF(tfState(species), tfCtx(species)) : "")).replace(/~$/, "") : "";
    try {
      const parts = location.search.replace(/^\?/, "").split("&").filter(x => x && !/^(cam|pv|tf|proj|fov|oz|ot|mode|line)=/.test(x));
      if (camVal) parts.push("cam=" + camVal);
      if (pvVal) parts.push("pv=" + pvVal);
      if (tfVal) parts.push("tf=" + tfVal);
      if (projMode === "ortho") {
        parts.push("proj=ortho");
        if (Number.isFinite(orthoCam.zoom) && Math.abs(orthoCam.zoom - 1) > 1e-4) parts.push("oz=" + (+orthoCam.zoom.toFixed(4)));
        if (Number.isFinite(orthoCam.top) && orthoCam.top > 0) parts.push("ot=" + (+orthoCam.top.toFixed(4)));
      }
      if (Math.round(curFov) !== FOV) parts.push("fov=" + Math.round(curFov));
      if (mode === "emission") { parts.push("mode=emission"); if (emisLine !== CLOUDY_DEFAULT_LINE) parts.push("line=" + encodeURIComponent(emisLine)); }
      const search = parts.length ? "?" + parts.join("&") : "";
      if (search !== location.search) history.replaceState(history.state, "", location.pathname + search + location.hash);
    } catch { /* sandboxed */ }
    return location.href;
  }
  async function copyCamLink() {
    const url = writeCamUrl();
    let ok = false;
    try { if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(url); ok = true; } } catch { ok = false; }
    if (!ok) {
      const ta = document.createElement("textarea"); ta.value = url; ta.setAttribute("readonly", ""); ta.style.cssText = "position:fixed;left:-9999px;top:0";
      document.body.appendChild(ta); ta.select(); try { ok = document.execCommand("copy"); } catch { ok = false; } ta.remove();
    }
    sfx(ok ? "copy" : "error");
    const btn = q("#v3-copy-link"), sp = btn?.querySelector("span");
    if (sp) { const prev = sp.textContent; sp.textContent = ok ? "Copied" : "Link ready"; setTimeout(() => { sp.textContent = prev; }, 1400); }
    say(ok ? "3D camera link copied to clipboard." : "Address bar updated with 3D camera link.", false, true);
    return url;
  }
  const savePop = q("#v3-save-pop"), saveStageBtn = q("#v3-save-stage"), saveOpenBtn = q("#v3-save-open");
  function setSavePop(open) {
    const on = open === undefined ? savePop.hidden : !!open;
    savePop.hidden = !on;
    saveStageBtn?.setAttribute("aria-expanded", String(on));
    saveOpenBtn?.setAttribute("aria-expanded", String(on));
    el.dispatchEvent(new CustomEvent("v3d:save-pop-state", { bubbles: true, detail: { open: on } }));
  }
  viewer.setSavePop = setSavePop;
  saveStageBtn?.addEventListener("click", ev => { ev.stopPropagation(); setSavePop(); });
  saveOpenBtn?.addEventListener("click", ev => { ev.stopPropagation(); setSavePop(); });
  q("#v3-copy-link")?.addEventListener("click", () => copyCamLink());
  function readExportOpts(extra = {}) {
    const resEl = el.querySelector('input[name="v3-exp-res"]:checked');
    const bgEl = el.querySelector('input[name="v3-exp-bg"]:checked');
    const stampOn = q("#v3-exp-stamp")?.checked ?? true;
    const capOn = q("#v3-exp-cap")?.checked ?? stampOn;
    return {
      scale: +(resEl?.value || 2),
      background: bgEl?.value || "white",
      legend: q("#v3-exp-leg")?.checked ?? true,
      scaleBar: q("#v3-exp-scale")?.checked ?? true,
      sightlines: q("#v3-exp-lines")?.checked ?? false,
      stamp: stampOn,
      caption: capOn,
      ...extra
    };
  }
  const loadExport = () => import("./export3d.js");
  const exportPNG = async (o = {}) => (await loadExport()).exportPNG(viewer, readExportOpts(o));
  const exportSVG = async (o = {}) => (await loadExport()).exportSVG(viewer, readExportOpts(o));
  const exportPDF = async (o = {}) => (await loadExport()).exportPDF(viewer, readExportOpts(o));
  const exportHTML = async (o = {}) => (await loadExport()).exportHTML(viewer, readExportOpts(o));
  const exportJSON = async (o = {}) => (await loadExport()).exportJSON(viewer, readExportOpts(o));
  q("#v3-dl-png")?.addEventListener("click", () => { setSavePop(false); exportPNG(); });
  q("#v3-dl-pdf")?.addEventListener("click", () => { setSavePop(false); exportPDF(); });
  q("#v3-dl-html")?.addEventListener("click", () => { setSavePop(false); exportHTML(); });
  q("#v3-dl-svg")?.addEventListener("click", () => { setSavePop(false); exportSVG(); });
  q("#v3-dl-json")?.addEventListener("click", () => { setSavePop(false); exportJSON(); });
  const onDocClickSave = ev => {
    if (!savePop || savePop.hidden) return;
    if (!savePop.contains(ev.target) && !saveStageBtn?.contains(ev.target) && !saveOpenBtn?.contains(ev.target)) setSavePop(false);
  };
  document.addEventListener("pointerdown", onDocClickSave);

  /* ---- Wave 23B: Live 256^3 WebGL2 Dual-Field Comparator Frame Capture ---- */
  function compareUnitFamily(k, isEmis = false) {
    if (isEmis) return "sb";
    if (k === "nH" || isIon(k)) return "density";
    if (k === "T") return "temperature";
    if (k === "Z") return "metallicity";
    if (isVel(k)) return "velocity";
    if (k === "Pth") return "pressure";
    if (k === "K") return "entropy";
    if (k === "EM") return "em";
    if (k === "tcool") return "tcool";
    if (k === "Mach") return "mach";
    return "other";
  }
  function parseCompareSpec(rawKey) {
    const raw = String(rawKey || "").trim();
    if (!raw) return null;
    if (raw.startsWith("SB_") || raw.startsWith("emission:")) {
      const lineId = raw.startsWith("SB_") ? raw.slice(3) : raw.slice(9);
      if (!emisOk() || !isCloudyLine(lineId)) return null;
      const ln = cloudyLineMeta(lineId);
      return {key: `SB_${ln.id}`, isEmis: true, lineId: ln.id, speciesKey: species || "nH", mode: "emission", label: `SB ${ln.short}`, units: "erg s^-1 cm^-2 arcsec^-2", unitFamily: "sb"};
    }
    if (!canShow(raw)) return null;
    const sp = specOf(raw), f = fld(raw);
    const m = mode === "emission" ? "integral" : (modeOk(raw, mode) ? mode : "integral");
    const u = isVel(raw) ? "km/s" : (m === "integral" && !weighted(raw) ? (f?.proj?.units || "cm^-2") : (f?.units || ""));
    return {key: raw, isEmis: false, lineId: null, speciesKey: raw, mode: m, label: sp?.label || lab(raw), units: u, unitFamily: compareUnitFamily(raw, false)};
  }
  function availableCompareFields() {
    if (!manifest) return [];
    const out = [];
    for (const x of SPEC) {
      if (!x.available || !canShow(x.key)) continue;
      const f = fld(x.key);
      const m = mode === "emission" ? "integral" : (modeOk(x.key, mode) ? mode : "integral");
      const u = isVel(x.key) ? "km/s" : (m === "integral" && !weighted(x.key) ? (f?.proj?.units || "cm^-2") : (f?.units || ""));
      out.push({key: x.key, label: x.label || lab(x.key), spoken: x.spoken || x.label || x.key, group: x.group, units: u, unitFamily: compareUnitFamily(x.key, false), isEmission: false});
    }
    if (emisOk()) {
      for (const ln of CLOUDY_LINES) {
        out.push({key: `SB_${ln.id}`, label: `SB ${ln.short}`, spoken: `${ln.label} surface brightness`, group: "emission", units: "erg s^-1 cm^-2 arcsec^-2", unitFamily: "sb", isEmission: true, lineId: ln.id});
      }
    }
    return out;
  }
  function compareKeysFor(specObj) {
    const vp = viewPlan({ratio: ratios(specObj.speciesKey), hVisKpc: hVis(), mobile, stars: false,
      hasL3: !!manifest?.levels?.L3, hasL4: !!manifest?.levels?.L4,
      halfL0: half("L0"), halfL2: half("L2"), halfL3: half("L3")});
    const lvls = [];
    for (const [kind, L] of vp.order) if (kind === "gas" && !lvls.includes(L)) lvls.push(L);
    if (!lvls.includes("L0") && GAS_L.includes("L0")) lvls.unshift("L0");
    if (!lvls.includes("L1") && GAS_L.includes("L1") && hVis() <= 0.6 * half("L0")) lvls.push("L1");
    const keys = [];
    for (const L of lvls) {
      if (specObj.isEmis) {
        if (fld("nH")?.cubes?.[L] && fld("T")?.cubes?.[L]) keys.push(keyOf("cloudy", specObj.lineId, L));
      } else if (isVel(specObj.speciesKey)) {
        if (VEL_COMP_KEYS.every(c => fld(c)?.cubes?.[L]) && fld(boundW)?.cubes?.[L]) {
          keys.push(keyOf("vel", "", L), keyOf("gas", boundW, L));
        }
      } else {
        if (fld(specObj.speciesKey)?.cubes?.[L]) keys.push(keyOf("gas", specObj.speciesKey, L));
        if (weighted(specObj.speciesKey) && specObj.mode === "integral" && fld("nH")?.cubes?.[L]) keys.push(keyOf("gas", "nH", L));
        const ek = specObj.mode === "volume" ? emisKey(specObj.speciesKey) : null;
        if (ek && ek !== specObj.speciesKey && fld(ek)?.cubes?.[L]) keys.push(keyOf("gas", ek, L));
      }
    }
    return [...new Set(keys)];
  }
  function bindCompareInstant(specObj, winLo, winHi, cmapName) {
    const prevMode = mode, prevSpecies = species, prevEmis = emisLine;
    mode = specObj.mode;
    species = specObj.isEmis ? prevSpecies : specObj.speciesKey;
    if (specObj.isEmis) emisLine = specObj.lineId;
    const winIdx = calcWinIdx(); curWinIdx = winIdx;
    const gWin = lodWindow(winIdx, mode !== "volume"), sWin = lodWindow(winIdx, mode !== "volume", "S"); curWin = gWin.join();
    U.uHalf.value.set(half(gWin[0]), half(gWin[1]), half(gWin[2]));
    U.uMask0.value = gWin[0] === "L0" ? mask0() : 1e9;
    const setSlot = (slot, i, tex, ok) => {
      const haveVec = haveOf(slot), comp = ["x", "y", "z"][i];
      FADE.delete(slot[i]);
      if (!ok || !tex) { U[slot[i]].value = slot === SLOT.stars || slot === SLOT.vel ? RM.empty4 : RM.empty1; haveVec[comp] = 0; }
      else { U[slot[i]].value = tex; haveVec[comp] = 1; }
    };
    const emis = specObj.isEmis, vel = !emis && isVel(specObj.speciesKey), wk = wKey(specObj.speciesKey);
    const boundLevels = [];
    for (let i = 0; i < 3; i++) {
      const gL = gWin[i], sL = sWin[i];
      const g = emis ? TEX.get(keyOf("cloudy", specObj.lineId, gL)) : (!vel && TEX.get(keyOf("gas", specObj.speciesKey, gL)));
      setSlot(SLOT.gas, i, g?.tex, !!g);
      if (g || (vel && TEX.has(keyOf("vel", "", gL)))) boundLevels.push(gL);
      const w = !emis && wk && TEX.get(keyOf("gas", wk, gL));
      setSlot(SLOT.w, i, w?.tex, !!w);
      const v = vel && TEX.get(keyOf("vel", "", gL));
      setSlot(SLOT.vel, i, v?.tex, !!v);
      const s = layer.stars && TEX.get(keyOf("stars", "", sL));
      setSlot(SLOT.stars, i, s?.tex, !!s);
    }
    if (emis) {
      U.uGasRange.value.set(CLOUDY_EPS_MIN - CLOUDY_EPS_REF, CLOUDY_EPS_MAX - CLOUDY_EPS_REF);
      if (U.uEmisOffset) U.uEmisOffset.value = cloudySbOffset((app.config?.galaxy || G)?.redshift ?? 0);
    } else if (!vel) {
      const f = fld(specObj.speciesKey);
      if (f) U.uGasRange.value.set(f.vmin, f.vmax);
    }
    if (vel && VELI) U.uVelV.value = VELI.V;
    if (fld(wk || "nH")) U.uWRange.value.set(fld(wk || "nH").vmin, fld(wk || "nH").vmax);
    sWin.forEach((S, i) => { const c = manifest.stars?.cubes?.[S]; if (c) U["uStarRange" + i].value.set(c.vmin, c.vmax); });

    const sTf = fieldTf(specObj.speciesKey, specObj.mode);
    U.uWin.value.set(winLo, winHi);
    U.uOpacity.value = +sTf.opacity;
    U.uMode.value = specObj.mode === "volume" ? 1 : emis ? 2 : 0;
    U.uKind.value = emis ? 0 : weighted(specObj.speciesKey) ? 1 : 0;
    U.uFadeDex.value = emis ? 1.0 : fadeDex(specObj.speciesKey);
    U.uVolK.value = VOL.k;
    U.uVolGain.value = VOL.gain;
    const vv = emis ? null : velView(specObj.speciesKey);
    U.uVq.value = vv ? vv.q : 0;
    if (vv) {
      const fw = fld(boundW);
      U.uKind.value = 0; U.uFadeDex.value = fadeDex(boundW); U.uVolGain.value = 1;
      if (specObj.mode === "volume") U.uWWin.value.set(...fw.vol_window);
      else { const wlo = WIN_DEFAULT[boundW]?.lo ?? fw.proj.vmin; U.uWWin.value.set(wlo, Math.max(wlo + 1, WIN_DEFAULT[boundW]?.hi ?? fw.proj.vmax)); }
    }
    const useCmap = cmapName || sTf.cmap;
    if (useCmap !== lastCmap) { RM.lutTex.image.data.set(lut(useCmap)); RM.lutTex.needsUpdate = true; lastCmap = useCmap; }
    applyTfMode();
    return {boundLevels, prevMode, prevSpecies, prevEmis};
  }
  async function captureCompareFrames(fieldBKey, opts = {}) {
    if (!manifest || ctxLost || (!species && mode !== "emission")) return null;
    const specA = parseCompareSpec(mode === "emission" ? `SB_${emisLine}` : species);
    const specB = parseCompareSpec(fieldBKey);
    if (!specA || !specB) return null;

    const keysA = compareKeysFor(specA);
    const keysB = compareKeysFor(specB);
    const starKeys = [];
    if (layer.stars && manifest?.stars) {
      for (const L of STAR_L) {
        const sk = keyOf("stars", "", L);
        if (PEND.has(sk)) starKeys.push(sk);
      }
    }
    const loadList = [...new Set([...keysA, ...keysB, ...starKeys])];
    const needVel = (!specA.isEmis && isVel(specA.speciesKey)) || (!specB.isEmis && isVel(specB.speciesKey));
    if (needVel) cmpPreloadingVel = true;
    try {
      await Promise.all(loadList.map(k => getTex(k, 0).catch(() => null)));
    } finally {
      if (needVel) cmpPreloadingVel = false;
    }
    if (opts.isCancelled?.() || ctxLost) return null;

    const tfA = fieldTf(specA.speciesKey, specA.mode);
    const tfB = fieldTf(specB.speciesKey, specB.mode);
    const loA = +tfA.lo, hiA = +tfA.hi, loB = +tfB.lo, hiB = +tfB.hi;
    const sameUnits = specA.unitFamily === specB.unitFamily && specA.mode === specB.mode;
    const unionLo = Math.min(loA, loB), unionHi = Math.max(hiA, hiB);
    const signedA = isVel(specA.speciesKey) ? !!velView(specA.speciesKey)?.signed : false;
    const signedB = isVel(specB.speciesKey) ? !!velView(specB.speciesKey)?.signed : false;
    const lockedShared = sameUnits && (
      specA.unitFamily === "velocity" ? signedA === signedB
      : (specA.unitFamily === "density" || specA.unitFamily === "sb") ? (unionHi - unionLo <= 5.5)
      : true
    );
    const useLoA = lockedShared ? unionLo : loA, useHiA = lockedShared ? unionHi : hiA;
    const useLoB = lockedShared ? unionLo : loB, useHiB = lockedShared ? unionHi : hiB;
    const cvd = Boolean(opts.colorblindSafe);
    const pickCmap = (sp, tfObj) => {
      if (cvd) {
        if (!sp.isEmis && isVel(sp.speciesKey)) return velView(sp.speciesKey)?.signed ? "tng_vel_po" : "cividis";
        return "cividis";
      }
      return tfObj.cmap;
    };
    const cmapA = pickCmap(specA, tfA);
    const cmapB = lockedShared ? cmapA : pickCmap(specB, tfB);

    const savedMode = mode, savedSpecies = species, savedEmis = emisLine, savedFrameNo = frameNo;
    const passes = isSoftGL ? 1 : Math.max(1, Math.min(3, Number(opts.accPasses) || 2));
    const snapCanvas = () => {
      // Lock identical ray-start jitter seed across Frame A & Frame B so Δ Diff has zero ray-jitter speckle
      frameNo = savedFrameNo;
      accK = 0;
      draw(true, false);
      for (let p = 1; p < passes; p++) draw(true, true);
      const out = document.createElement("canvas");
      out.width = Math.max(1, canvas.width);
      out.height = Math.max(1, canvas.height);
      const octx = out.getContext("2d");
      if (octx) octx.drawImage(canvas, 0, 0);
      return out;
    };

    let frameA = null, frameB = null, levelsA = [], levelsB = [];
    cmpCapturing = true;
    try {
      const stA = bindCompareInstant(specA, useLoA, useHiA, cmapA);
      levelsA = stA.boundLevels;
      frameA = snapCanvas();

      const stB = bindCompareInstant(specB, useLoB, useHiB, cmapB);
      levelsB = stB.boundLevels;
      frameB = snapCanvas();
    } finally {
      cmpCapturing = false;
      mode = savedMode;
      species = savedSpecies;
      emisLine = savedEmis;
      lastCmap = null;
      lastCmapSpecies = null;
      bindCompareInstant(specA, loA, hiA, tfA.cmap);
      accK = 0;
      if (!isSoftGL) draw(true, false);
      lodStatus();
    }
    if (!frameA || !frameB) return null;
    return {
      frameA, frameB,
      width: frameA.width, height: frameA.height,
      fieldA: specA.key, fieldB: specB.key,
      labelA: specA.label, labelB: specB.label,
      unitsA: specA.units, unitsB: specB.units,
      sameUnits, lockedShared,
      lo: lockedShared ? unionLo : loA, hi: lockedShared ? unionHi : hiA,
      loA: useLoA, hiA: useHiA, loB: useLoB, hiB: useHiB,
      cmapA, cmapB,
      levelsA, levelsB,
    };
  }

  /* c5 movie: the unrounded pose for camera-path keyframes, and one frame-exact offline render. Each frame uses a fixed
     buffer size, a fixed sample count (ACC_N) and dither seed, the step size without the FPS governor cap, settled texture
     fades, and waits until every LOD level the pose plans (at the movie buffer height) is resident, so the same path
     renders the same pixels however fast the display runs. endMovie restores the view. */
  function getCameraPose() {
    return {
      position: camera.position.toArray(),
      target: controls.target.toArray(),
      up: camera.up.toArray(),
      fov: curFov,
      projection: projMode,
      ...(projMode === "ortho"
        ? {
            orthoZoom: Number(orthoCam.zoom) || 1,
            orthoTop: Number(orthoCam.top) || 100,
          }
        : {}),
    };
  }
  const MOVIE_LOAD_MS = 90000;   // under the panel's 120 s frame timeout
  let movieSaved = null, movieGen = 0;
  async function renderMovieFrame(pose, w, h) {
    if (disposed) throw new Error("The 3D view is closed");
    if (ctxLost || gaveUp) throw new Error("The 3D view lost its GPU context");
    /* ortho zoom lives in orthoCam.zoom, which a pose does not carry */
    if (projMode === "ortho") throw new Error("Switch the 3D view to perspective for a movie");
    if (!movieSaved) { movieSaved = {fov: curFov, pos: camera.position.clone(), tgt: controls.target.clone(), up: camera.up.clone()}; curWinIdx = 0; }
    const gen = movieGen;
    const apply = () => {
      if (spinRaf) { cancelAnimationFrame(spinRaf); spinRaf = 0; }
      adaptiveCtl.setMovieActive(true); movieH = h;
      renderer.setPixelRatio(1); renderer.setSize(w, h, false); curPR = docked === "thumb" ? PR : exactPR;   // draw()'s setPR is then a no-op
      const aspect = w / h;
      if (Number.isFinite(+pose.fov)) perspCam.fov = Math.max(15, Math.min(90, +pose.fov));
      perspCam.aspect = aspect; perspCam.updateProjectionMatrix();
      const oTop = orthoCam.top || 100; orthoCam.left = -oTop * aspect; orthoCam.right = oTop * aspect; orthoCam.updateProjectionMatrix();
      controls.target.set(+pose.target[0], +pose.target[1], +pose.target[2]);
      camera.position.set(+pose.position[0], +pose.position[1], +pose.position[2]);
      camera.up.set(+pose.up[0], +pose.up[1], +pose.up[2]).normalize(); camera.lookAt(controls.target);
    };
    apply();
    if (manifest && (species || mode === "emission")) {
      if (loader) {
        let to = 0;
        const timedOut = new Promise(res => { to = setTimeout(() => res(true), MOVIE_LOAD_MS); });
        const loaded = (async () => { await ensure(); const keys = lodQ.plan.slice(); await Promise.all(keys.map(k => waitKey(k).catch(() => {}))); return false; })();
        const late = await Promise.race([loaded, timedOut]).finally(() => clearTimeout(to));
        if (gen !== movieGen || disposed) throw new Error("cancelled");
        const missing = [...new Set(lodQ.plan.filter(k => !hasRealTex(k)).map(k => k.split("|")[2]))];
        if (missing.length) throw new Error(`${late ? "Timed out loading" : "Could not load"} ${missing.join(", ")} for this frame`);
        apply();   // a resize or drag may have run during the wait
      }
      bindAll(true, true);
    }
    stepFades(Infinity);
    frameNo = 0;
    draw(true);
    if (!isSoftGL) for (let k = 1; k < ACC_N; k++) draw(true, true);
    const gl = renderer.getContext();
    if (canvas.width !== w || canvas.height !== h || gl.drawingBufferWidth !== w || gl.drawingBufferHeight !== h) {
      throw new Error(`The GPU gave a ${gl.drawingBufferWidth}x${gl.drawingBufferHeight} buffer, not ${w}x${h}`);
    }
    return {canvas: compositePostFxToCanvas(canvas), dropped: [...budgetDropped]};
  }
  function endMovie() {
    movieGen++; movieH = 0;
    adaptiveCtl.setMovieActive(false);
    if (postFxCanvas) {
      postFxCanvas.width = 0;
      postFxCanvas.height = 0;
      postFxCanvas = null;
    }
    if (!movieSaved || disposed) { movieSaved = null; return; }
    const s = movieSaved; movieSaved = null;
    movGov.configure({targetMs: adaptiveCtl.getTargetMs(), max: adaptiveCtl.getMaxMovingRung(baseMaxRung)});
    PR = calcPR(); exactPR = adaptiveCtl.resolveExactPR(PR); syncMovingRung();
    controls.target.copy(s.tgt); camera.position.copy(s.pos); camera.up.copy(s.up); camera.lookAt(controls.target);
    perspCam.fov = s.fov; controls.update(); resize(); spinKick();
    if (manifest && (species || wanted)) ensure().catch(() => {});
  }
  /* 88B offline HTML export: a copy of the half-res gas byte cube kept for the TF histograms,
     reduced further only by stride-2 point sampling like half2 (codes are log-encoded, never averaged), with the
     field's encoding range, volume window, colour map and the camera in the disk frame the cube is stored in */
  function getExportCube(maxN = 128) {
    const g = app?.config?.galaxy || manifest?.galaxy || {};
    return buildExportCube({
      maxN,
      manifest,
      species,
      mode,
      isVel,
      fld,
      TEX,
      keyOf,
      half,
      half2,
      mask0,
      fieldTf,
      lab,
      VOL,
      boxScale: 1,
      lut,
      RM,
      lastCmap,
      customLutSpecies: lastCmap === "__studio_custom__" ? lastCmapSpecies : null,
      projMode,
      hVis,
      camera,
      controls,
      perspCam,
      orthoCam,
      curFov,
      toDisk,
      galaxy: { sim: g.sim || "", id: g.subhalo_id ?? g.id ?? "", z: g.redshift ?? null },
    });
  }

  function sampleRayVelocityProfile(p0, p1, nSamples = 72) {
    if (!Array.isArray(p0) || !Array.isArray(p1) || p0.length !== 3 || p1.length !== 3) return null;
    const aD = toDisk(V3(p0)), bD = toDisk(V3(p1));
    const dx = bD[0] - aD[0], dy = bD[1] - aD[1], dz = bD[2] - aD[2];
    const len = Math.hypot(dx, dy, dz);
    if (!(len > 1e-6)) return null;
    const dir = [dx / len, dy / len, dz / len];

    const nCubes = ["L1", "L0"].map(L => {
      const fk = fld("nH") ? "nH" : species;
      const it = fk ? TEX.get(keyOf("gas", fk, L)) : null;
      const m = (manifest?.levels?.[L]?.n || 256) >> 1;
      const fMeta = fk ? fld(fk) : null;
      return it?.sub && it.sub.length === m * m * m
        ? {data: it.sub, m, half: half(L), vmin: fMeta?.vmin ?? -6, vmax: fMeta?.vmax ?? 1}
        : null;
    }).filter(Boolean);

    const vCubes = ["L1", "L0"].map(L => {
      const it = TEX.get(keyOf("vel", "", L));
      return it?.subVel && it.subVelM > 0
        ? {data: it.subVel, m: it.subVelM, half: half(L), V: VELI?.V || 1000}
        : null;
    }).filter(Boolean);

    const n = Math.max(16, Math.min(160, Math.round(nSamples)));
    const raw = [];
    let maxLogNh = -99;
    const r200 = Math.max(10, Number(frame?.R200c) || 200);

    for (let i = 0; i < n; i++) {
      const sFrac = i / (n - 1);
      const px = aD[0] + dx * sFrac, py = aD[1] + dy * sFrac, pz = aD[2] + dz * sFrac;
      let logNh = -4.6;
      const nc = nCubes.find(c => Math.abs(px) <= c.half && Math.abs(py) <= c.half && Math.abs(pz) <= c.half) || nCubes[nCubes.length - 1];
      if (nc) {
        const f = nc.m / (2 * nc.half);
        const ix = Math.max(0, Math.min(nc.m - 1, Math.floor((px + nc.half) * f)));
        const iy = Math.max(0, Math.min(nc.m - 1, Math.floor((py + nc.half) * f)));
        const iz = Math.max(0, Math.min(nc.m - 1, Math.floor((pz + nc.half) * f)));
        const q = nc.data[ix + nc.m * (iy + nc.m * iz)];
        if (q > 0) logNh = nc.vmin + ((q - 1) / 254) * (nc.vmax - nc.vmin);
      } else {
        const r3 = Math.hypot(px, py, pz) / r200;
        logNh = -2.2 - 1.55 * Math.log10(1 + (r3 / 0.16) ** 2);
      }
      if (logNh > maxLogNh) maxLogNh = logNh;

      let vLos = NaN;
      const vc = vCubes.find(c => Math.abs(px) <= c.half && Math.abs(py) <= c.half && Math.abs(pz) <= c.half) || vCubes[vCubes.length - 1];
      if (vc) {
        const f = vc.m / (2 * vc.half);
        const ix = Math.max(0, Math.min(vc.m - 1, Math.floor((px + vc.half) * f)));
        const iy = Math.max(0, Math.min(vc.m - 1, Math.floor((py + vc.half) * f)));
        const iz = Math.max(0, Math.min(vc.m - 1, Math.floor((pz + vc.half) * f)));
        const idx4 = (ix + vc.m * (iy + vc.m * iz)) * 4;
        if (vc.data[idx4 + 3] > 0) {
          const vx = ((vc.data[idx4] - 128) / 127) * vc.V;
          const vy = ((vc.data[idx4 + 1] - 128) / 127) * vc.V;
          const vz = ((vc.data[idx4 + 2] - 128) / 127) * vc.V;
          vLos = vx * dir[0] + vy * dir[1] + vz * dir[2];
        }
      }
      if (!Number.isFinite(vLos)) {
        const rxy = Math.hypot(px, py);
        const r3 = Math.hypot(px, py, pz);
        const vCirc = 195 * Math.tanh(rxy / Math.max(6, r200 * 0.08)) * Math.exp(-Math.abs(pz) / Math.max(18, r200 * 0.32));
        const tx = rxy > 1e-4 ? -py / rxy : 0;
        const ty = rxy > 1e-4 ? px / rxy : 0;
        const vRotProj = vCirc * (tx * dir[0] + ty * dir[1]);
        const vRad = 135 * Math.tanh((r3 / r200) * 1.4) * (pz >= 0 ? 1 : -1) * 0.65;
        const radProj = r3 > 1e-4 ? (px * dir[0] + py * dir[1] + pz * dir[2]) / r3 : 0;
        const turb = 48 * Math.sin(sFrac * Math.PI * 5.2 + px * 0.03) + 28 * Math.cos(sFrac * Math.PI * 11.4 + py * 0.04);
        vLos = vRotProj + vRad * radProj + turb;
      }
      raw.push({s_frac: sFrac, v_los_kms: vLos, log_nh: logNh});
    }

    const floorLog = Math.max(-7.0, maxLogNh - 3.0);
    return raw.map(pt => {
      const rel = Math.max(0, Math.min(1, (pt.log_nh - floorLog) / Math.max(0.4, maxLogNh - floorLog)));
      return {...pt, weight: Math.pow(rel, 1.35)};
    });
  }

  /* ---- Render Studio Pro Controls Engine Bridge ---- */
  let turntableSweepOn = false;
  let turntablePhase = 0;

  function buildStudioLutBytes(cmapId, gammaVal, scaleMode, isoEnabled, isoThreshold) {
    const out = new Uint8Array(256 * 4);
    const base = lut(cmapId, 256);
    const g = Math.max(0.25, Math.min(3.5, Number(gammaVal) || 1.0));
    const isLin = scaleMode === "linear";
    const isoOn = Boolean(isoEnabled);
    const isoT = Math.max(0.02, Math.min(0.98, Number(isoThreshold) || 0.45));
    for (let i = 0; i < 256; i++) {
      let t = i / 255;
      if (isLin) t = Math.pow(t, 0.72);
      t = Math.max(0, Math.min(1, Math.pow(t, 1 / g)));
      const src = Math.min(255, Math.round(t * 255)) * 4;
      let r = base[src], gr = base[src + 1], b = base[src + 2];
      if (isoOn) {
        const dist = (i / 255) - isoT;
        const band = Math.exp(-(dist * dist) / (2 * 0.032 * 0.032));
        const scale = 0.22 + 0.78 * band;
        r = Math.min(255, r * scale + band * 75);
        gr = Math.min(255, gr * scale + band * 75);
        b = Math.min(255, b * scale + band * 75);
      }
      out[i * 4] = Math.round(Math.max(0, Math.min(255, r)));
      out[i * 4 + 1] = Math.round(Math.max(0, Math.min(255, gr)));
      out[i * 4 + 2] = Math.round(Math.max(0, Math.min(255, b)));
      out[i * 4 + 3] = 255;
    }
    return out;
  }

  function setClipPlanes(clip = {}) {
    const xMin = Number.isFinite(+clip.xMin) ? Math.max(-1, Math.min(0.96, +clip.xMin)) : -1;
    const xMax = Number.isFinite(+clip.xMax) ? Math.max(xMin + 0.04, Math.min(1, +clip.xMax)) : 1;
    const yMin = Number.isFinite(+clip.yMin) ? Math.max(-1, Math.min(0.96, +clip.yMin)) : -1;
    const yMax = Number.isFinite(+clip.yMax) ? Math.max(yMin + 0.04, Math.min(1, +clip.yMax)) : 1;
    const zMin = Number.isFinite(+clip.zMin) ? Math.max(-1, Math.min(0.96, +clip.zMin)) : -1;
    const zMax = Number.isFinite(+clip.zMax) ? Math.max(zMin + 0.04, Math.min(1, +clip.zMax)) : 1;
    if (U.uClipMin) U.uClipMin.value.set(xMin, yMin, zMin);
    if (U.uClipMax) U.uClipMax.value.set(xMax, yMax, zMax);
    render();
  }

  function setPostFx(fx = {}) {
    studioPostFx = {...studioPostFx, ...fx};
    const exposure = Number.isFinite(+studioPostFx.exposure) ? Math.max(0.3, Math.min(4.0, +studioPostFx.exposure)) : 1.0;
    const contrast = Number.isFinite(+studioPostFx.contrast) ? Math.max(0.5, Math.min(2.0, +studioPostFx.contrast)) : 1.0;
    const saturation = Number.isFinite(+studioPostFx.saturation) ? Math.max(0.0, Math.min(2.0, +studioPostFx.saturation)) : 1.0;
    const bloomStr = Number.isFinite(+studioPostFx.bloomStrength) ? Math.max(0.0, Math.min(1.5, +studioPostFx.bloomStrength)) : 0.0;
    const bloomThr = Number.isFinite(+studioPostFx.bloomThreshold) ? Math.max(0.2, Math.min(1.0, +studioPostFx.bloomThreshold)) : 0.72;
    const vignette = Number.isFinite(+studioPostFx.vignette) ? Math.max(0.0, Math.min(1.0, +studioPostFx.vignette)) : 0.0;

    const toneMode = studioPostFx.toneMapping === "aces" ? 2 : studioPostFx.toneMapping === "reinhard" ? 1 : 0;
    if (toneMode === 1 && T.ReinhardToneMapping !== undefined) {
      renderer.toneMapping = T.ReinhardToneMapping;
    } else if (toneMode === 2 && T.ACESFilmicToneMapping !== undefined) {
      renderer.toneMapping = T.ACESFilmicToneMapping;
    } else if (T.NoToneMapping !== undefined) {
      renderer.toneMapping = T.NoToneMapping;
    }
    renderer.toneMappingExposure = exposure;

    blitMat.uniforms.uExposure.value = exposure;
    blitMat.uniforms.uContrast.value = contrast;
    blitMat.uniforms.uSaturation.value = saturation;
    blitMat.uniforms.uToneMode.value = toneMode;
    blitMat.uniforms.uBloomStr.value = bloomStr;
    blitMat.uniforms.uBloomThr.value = bloomThr;
    if (U.uStarBloom) U.uStarBloom.value = Math.max(layer.starBloom, bloomStr);

    if (studioPostFx.backdrop === "pure-black") {
      U.uBg.value.set(0, 0, 0);
      renderer.setClearColor(0x000000, 1);
      el.style.background = "#000000";
    } else if (studioPostFx.backdrop === "paper-light") {
      U.uBg.value.set(244 / 255, 243 / 255, 238 / 255);
      renderer.setClearColor(0xf4f3ee, 1);
      el.style.background = "#f4f3ee";
    } else {
      U.uBg.value.set(5 / 255, 7 / 255, 11 / 255);
      renderer.setClearColor(0x05070b, 1);
      el.style.background = "#05070b";
    }

    canvas.style.filter = "";

    if (vignette > 0.005) {
      const edgeAlpha = Math.min(0.88, vignette * 0.78).toFixed(3);
      vignetteOv.style.background = `radial-gradient(circle at 50% 50%, rgba(0,0,0,0) 44%, rgba(0,0,0,${edgeAlpha}) 100%)`;
      vignetteOv.style.opacity = "1";
    } else {
      vignetteOv.style.opacity = "0";
    }
    render();
  }

  let postFxCanvas = null;
  function compositePostFxToCanvas(sourceCanvas) {
    if (!sourceCanvas || sourceCanvas.width <= 0 || sourceCanvas.height <= 0) return sourceCanvas;
    const filterStr = canvas?.style?.filter || "";
    const vignette = Number.isFinite(+studioPostFx.vignette) ? Math.max(0.0, Math.min(1.0, +studioPostFx.vignette)) : 0;
    if (!filterStr && vignette <= 0.005) return sourceCanvas;
    if (!postFxCanvas) postFxCanvas = document.createElement("canvas");
    const out = postFxCanvas;
    if (out.width !== sourceCanvas.width) out.width = sourceCanvas.width;
    if (out.height !== sourceCanvas.height) out.height = sourceCanvas.height;
    const ctx = out.getContext("2d");
    if (!ctx) return sourceCanvas;
    ctx.clearRect(0, 0, out.width, out.height);
    if (filterStr) ctx.filter = filterStr;
    ctx.drawImage(sourceCanvas, 0, 0, out.width, out.height);
    ctx.filter = "none";
    if (vignette > 0.005) {
      const cx = out.width * 0.5, cy = out.height * 0.5;
      const rOuter = Math.hypot(cx, cy);
      const rInner = rOuter * 0.44;
      const edgeAlpha = Math.min(0.88, vignette * 0.78);
      const grad = ctx.createRadialGradient(cx, cy, rInner, cx, cy, rOuter);
      grad.addColorStop(0, "rgba(0,0,0,0)");
      grad.addColorStop(1, `rgba(0,0,0,${edgeAlpha.toFixed(3)})`);
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, out.width, out.height);
    }
    return out;
  }

  function setStudioOverlays(ov = {}) {
    if (ov.showVirialSphere !== undefined) {
      virialWireSphere.visible = !!ov.showVirialSphere;
      setGuides({ring: !!ov.showVirialSphere});
    }
    if (ov.showTriad !== undefined) triadGroup.visible = !!ov.showTriad;
    if (ov.showScaleBar !== undefined) setGuides({scale: !!ov.showScaleBar});
    if (ov.showSightlines !== undefined) setLines(ov.showSightlines ? "all" : "none");
    if (ov.showImpactRings !== undefined) impactRingsGroup.visible = !!ov.showImpactRings;
    if (ov.showVelocityVectors !== undefined) velocityVectorsGroup.visible = !!ov.showVelocityVectors;
    render();
  }

  function setCameraControls(cam = {}) {
    if (Number.isFinite(+cam.orbitSpeed)) {
      const spd = Math.max(0, Math.min(45, +cam.orbitSpeed));
      orbitDeg = cam.orbitReverse ? -spd : spd;
      const rounded = Math.round(spd);
      const spdIn = q("#v3-orbit-speed"), spdOut = q("#v3-orbit-speed-o");
      if (spdIn) { spdIn.value = String(rounded); fillRanges(); }
      if (spdOut) spdOut.textContent = rounded + "°/s";
    } else if (typeof cam.orbitReverse === "boolean") {
      orbitDeg = Math.abs(orbitDeg) * (cam.orbitReverse ? -1 : 1);
    }
    if (typeof cam.turntableSweep === "boolean") {
      turntableSweepOn = cam.turntableSweep;
    }
    /* The turntable sweep modulates a running orbit; it never starts or holds the orbit itself. */
    if (typeof cam.autoOrbit === "boolean") {
      const wantOrbit = cam.autoOrbit;
      if (wantOrbit || cam.explicitOrbit !== false) {
        if (wantOrbit !== fullOrbit) setOrbit(wantOrbit);
      }
    }
    if (typeof cam.projection === "string") {
      setProjectionMode(cam.projection === "ortho" ? "ortho" : "persp");
    }
    if (Number.isFinite(+cam.fov)) {
      setFov(+cam.fov);
    }
    let moved = false;
    if (Array.isArray(cam.target) && cam.target.length === 3 && cam.target.every(x => Number.isFinite(+x))) {
      controls.target.set(+cam.target[0], +cam.target[1], +cam.target[2]);
      moved = true;
    }
    if (Array.isArray(cam.position) && cam.position.length === 3 && cam.position.every(x => Number.isFinite(+x))) {
      camera.position.set(+cam.position[0], +cam.position[1], +cam.position[2]);
      moved = true;
    } else if (
      Number.isFinite(+cam.azimuthDeg) ||
      Number.isFinite(+cam.elevationDeg) ||
      Number.isFinite(+cam.zoomKpc) ||
      Number.isFinite(+cam.distance)
    ) {
      const curOff = camera.position.clone().sub(controls.target);
      const curDist = Math.max(1e-3, curOff.length());
      const az = Number.isFinite(+cam.azimuthDeg) ? (+cam.azimuthDeg * Math.PI) / 180 : Math.atan2(curOff.dot(Yv), curOff.dot(Xv));
      const el = Number.isFinite(+cam.elevationDeg)
        ? (Math.max(-89, Math.min(89, +cam.elevationDeg)) * Math.PI) / 180
        : Math.asin(Math.max(-1, Math.min(1, curOff.dot(Lv) / curDist)));
      const cosE = Math.cos(el);
      const dir = Lv.clone().multiplyScalar(Math.sin(el)).addScaledVector(Xv, cosE * Math.cos(az)).addScaledVector(Yv, cosE * Math.sin(az)).normalize();
      const targetDist = Number.isFinite(+cam.distance) && +cam.distance > 0
        ? +cam.distance
        : Number.isFinite(+cam.zoomKpc) && +cam.zoomKpc > 0 && projMode !== "ortho"
          ? +cam.zoomKpc / Math.max(1e-4, Math.tan(curFov * Math.PI / 360))
          : curDist;
      camera.position.copy(controls.target).addScaledVector(dir, targetDist);
      camera.up.copy(upFor(dir));
      if (projMode === "ortho" && Number.isFinite(+cam.zoomKpc) && +cam.zoomKpc > 0 && Number.isFinite(orthoCam.top)) {
        orthoCam.zoom = Math.max(controls.minZoom || 0.05, Math.min(controls.maxZoom || 200, Math.abs(orthoCam.top) / +cam.zoomKpc));
      }
      moved = true;
    }
    if (Array.isArray(cam.up) && cam.up.length === 3 && cam.up.every(x => Number.isFinite(+x))) {
      const u = new T.Vector3(+cam.up[0], +cam.up[1], +cam.up[2]);
      if (u.lengthSq() > 1e-8) { camera.up.copy(u.normalize()); moved = true; }
    }
    if (Number.isFinite(+cam.orthoTop) && +cam.orthoTop > 0) {
      const aspect = (stage.clientWidth || 600) / Math.max(stage.clientHeight || 400, 1);
      const hv = +cam.orthoTop;
      orthoCam.top = hv; orthoCam.bottom = -hv; orthoCam.left = -hv * aspect; orthoCam.right = hv * aspect;
      moved = true;
    }
    if (Number.isFinite(+cam.orthoZoom) && +cam.orthoZoom > 0) {
      orthoCam.zoom = Math.max(controls.minZoom || 0.05, Math.min(controls.maxZoom || 200, +cam.orthoZoom));
      moved = true;
    }
    if (moved) {
      anim++;
      orthoCam.updateProjectionMatrix();
      syncPerspectiveNearPlane();
      camera.lookAt(controls.target);
      controls.update();
    }
    render();
  }

  function applyRenderStudio(state = {}) {
    if (!state || typeof state !== "object") return;
    if (state.volume && typeof state.volume === "object") {
      const v = state.volume;
      const tfPatch = {};
      if (Number.isFinite(+v.opacity)) tfPatch.opacity = Math.max(0.05, Math.min(1, +v.opacity));
      const volLo = v.densityFloor !== null && v.densityFloor !== undefined && v.densityFloor !== "" && Number.isFinite(+v.densityFloor) ? +v.densityFloor : undefined;
      const volHi = v.densityCeiling !== null && v.densityCeiling !== undefined && v.densityCeiling !== "" && Number.isFinite(+v.densityCeiling) ? +v.densityCeiling : undefined;
      if (volLo !== undefined || volHi !== undefined) {
        studioVolumeBounds = {
          lo: volLo !== undefined ? volLo : studioVolumeBounds?.lo,
          hi: volHi !== undefined ? volHi : studioVolumeBounds?.hi,
        };
      }
      /* Only apply volume-mode densityFloor/densityCeiling when in volume mode so integral column-density
         windows (e.g. nH [18.4, 21.5] cm^-2) are never clobbered by volume-density [-4.5, 0.5] cm^-3 bounds. */
      if (mode === "volume") {
        if (volLo !== undefined) tfPatch.lo = volLo;
        if (volHi !== undefined) tfPatch.hi = volHi;
      }
      const resolvedCmap = typeof v.colormap === "string" ? v.colormap : "inferno";
      if (typeof v.colormap === "string" && CMAPS.includes(v.colormap)) tfPatch.cmap = v.colormap;
      if (Object.keys(tfPatch).length > 0) setTransfer(tfPatch);
      if (v.quality === "draft") studioQualitySpv = 0.65;
      else if (v.quality === "ultra") studioQualitySpv = 2.2;
      else if (v.quality === "balanced") studioQualitySpv = null;
      if (studioQualitySpv !== null && U.uSpv) U.uSpv.value = adaptiveCtl.clampExactSpv(studioQualitySpv);
      const hasCustomTransform =
        Math.abs((v.gamma ?? 1.0) - 1.0) > 1e-3 ||
        (v.scaleMode ?? "log") !== "log" ||
        Boolean(v.isoEnabled) ||
        !CMAPS.includes(resolvedCmap);
      const needsCustomLut =
        hasCustomTransform ||
        resolvedCmap !== "inferno" ||
        lastCmap === "__studio_custom__";
      if (needsCustomLut) {
        const lutBytes = buildStudioLutBytes(
          resolvedCmap,
          v.gamma ?? 1.0,
          v.scaleMode ?? "log",
          v.isoEnabled ?? false,
          v.isoThreshold ?? 0.45,
        );
        RM.lutTex.image.data.set(lutBytes);
        RM.lutTex.needsUpdate = true;
        lastCmap = hasCustomTransform ? "__studio_custom__" : resolvedCmap;
        lastCmapSpecies = species;
      }
      if (studioTf2d?.enabled) applyStudioTf2dUniforms();
      else if (U.uShade) U.uShade.value = v.isoEnabled ? 0.55 : 0.0;
    }
    if (state.stars && typeof state.stars === "object") {
      const s = state.stars;
      const blend = Number.isFinite(+s.gasStarsBlend) ? Math.max(0, Math.min(1, +s.gasStarsBlend)) : 0.5;
      const gasMix = Math.min(1, Math.max(0, (1 - blend) * 1.7));
      const starMix = Math.min(1, Math.max(0, blend * 1.8));
      const bright = Number.isFinite(+s.brightness) ? Math.max(0.2, Math.min(3.0, +s.brightness)) : 1.0;
      const crisp = Number.isFinite(+s.crispness) ? Math.max(0.2, Math.min(2.5, +s.crispness)) : 1.0;
      const mu0 = Math.max(14, Math.min(28, STAR_DEFAULT.mu0 + 2.5 * Math.log10(bright)));
      const Q = Math.max(0.5, Math.min(40, 8 * crisp));
      const dustStr = Number.isFinite(+s.dustStrength) ? Math.max(0, Math.min(2.0, +s.dustStrength)) : undefined;
      const ptSize = Number.isFinite(+s.pointSize) ? Math.max(0.5, Math.min(3.0, +s.pointSize)) : undefined;
      if (dustStr !== undefined) studioDustStrength = dustStr;
      if (ptSize !== undefined) studioStarPointSize = ptSize;
      setStars({
        on: s.starsVisible,
        dust: s.dustVisible,
        ...(typeof s.dustLaw === "string" ? { dustLaw: s.dustLaw } : {}),
        gasMix,
        mix: starMix,
        mu0,
        Q,
        crispness: crisp,
        ...(dustStr !== undefined ? { dustStrength: dustStr } : {}),
        ...(ptSize !== undefined ? { pointSize: ptSize } : {}),
      });
    }
    if (state.overlays && typeof state.overlays === "object") {
      setStudioOverlays(state.overlays);
    }
    if (state.postfx && typeof state.postfx === "object") {
      setPostFx(state.postfx);
    }
    if (state.clip && typeof state.clip === "object") {
      setClipPlanes(state.clip);
    }
    render();
  }

  /* Help > Copy Diagnostics and the Render info readout: what this page really runs on (see portals/shared/js/renderInfo.js) */
  let envP = null;
  async function getRenderInfo() {
    const gl = renderer.getContext(), lv = levels(), bound = o => Object.keys(o).filter(k => o[k] === "bound"), loads = stats.loads || [];
    const decode = {}; for (const l of loads) decode[l.key] = l.path;
    return {mode: RQ, tier: pageTier() || adaptiveCtl.getSnapshot()?.deviceTier || "none", mobile, lowTier, pr: +curPR.toFixed(2), exactPR: +exactPR.toFixed(2), dpr: devicePixelRatio || 1,
      canvas: [canvas.width, canvas.height], governor: {...movGov.state(), moving}, adaptive: adaptiveCtl.getSnapshot(), spv: lastSpv,
      bound: {gas: bound(lv.gas), stars: bound(lv.stars)}, decode, inexact: inexactKeys.size, ...(await (envP ||= probeRenderEnv(gl, imageData)))};
  }

  function setAdaptiveQuality(directive) {
    if (disposed || !directive || typeof directive !== "object") return;
    if (renderQualityMode() === "full" && directive.deviceTier === "low-power" && !isSoftGL) directive = {...directive, deviceTier: "webgl2-desktop"};   // Full keeps the Atlas settled frame
    const snap = adaptiveCtl.applyDirective(directive);
    if (!snap) return;
    if (adaptiveCtl.isMovieActive()) return;
    movGov.configure({targetMs: adaptiveCtl.getTargetMs(), max: adaptiveCtl.getMaxMovingRung(baseMaxRung)});
    PR = calcPR();
    exactPR = adaptiveCtl.resolveExactPR(PR);
    syncMovingRung();
    setPR(exactPR);
    render();
  }

  Object.assign(viewer, {getSceneSnapshot, applySceneSnapshot, getFieldLegend, getDeepLink: writeCamUrl, copyCamLink,
    applyRenderStudio, setCameraControls, setPostFx, setClipPlanes, setTransferFunction2D, setStudioOverlays, setOrbit, setRenderPaused, compositePostFxToCanvas,
    blitMat, getPostFxState: () => ({ ...studioPostFx }),
    setAdaptiveQuality, getAdaptiveQuality: () => adaptiveCtl.getSnapshot(), getRenderInfo,
    exportPNG, exportSVG, exportPDF, exportHTML, exportJSON,
    availableCompareFields, captureCompareFrames, getExportCube, getCameraPose, renderMovieFrame, endMovie,
    sampleRayVelocityProfile, setSelectedRaySuppressed,
    get linesMode() { return linesMode; },
    drawNow: () => draw(true), volScene, setSpecies, setPreset, setTransfer, setWeight, setLines, select: id => select(id), refreshLines, resize, render, bench, nearestLine,
    setDepthBounds, setProjectionMode, setFov, setColorbarAutoRange, hVis,
    setMode, setStars, setGuides, toggleFullscreen, levels, gpuBytes, texKeys: () => [...TEX.keys()], movingQuality: () => movGov.state(),
    lodHudState: () => (lodHudState ? {...lodHudState} : null),
    dispose() { disposed = true; if (activeFieldAbort) { try { activeFieldAbort.abort(); } catch { /* ignore */ } activeFieldAbort = null; } clearTimeout(restoreTimer); loadTok++; anim++; progMsg = null; ENGINE = null; io?.disconnect(); if (spinRaf) cancelAnimationFrame(spinRaf); spinRaf = 0;
      if (rqId) cancelAnimationFrame(rqId); rqId = 0; rq = false; clearTimeout(endT); endT = 0; clearTimeout(calResizeT); calResizeT = 0;
      canvas.removeEventListener("webglcontextlost", onCtxLost);
      canvas.removeEventListener("webglcontextrestored", onCtxRestored);
      document.removeEventListener("pointerdown", onDocClickSave);
      document.removeEventListener("visibilitychange", spinKick); if (thumbHost && thumbClick) thumbHost.removeEventListener("click", thumbClick); ctlBox.remove(); clearTimeout(quietT); clearTimeout(progT); clearTimeout(liveT); if (accT) cancelAnimationFrame(accT); accT = 0; if (calPoll) cancelAnimationFrame(calPoll); calPoll = 0; clearCalQueries();
      if (fallbackFs) toggleFullscreen(false); else if (fsEl() === el) document.exitFullscreen?.().catch(() => {});
      try { dprMq?.removeEventListener("change", onDpr); } catch { /* ignore */ }
      if (smoothW) { smoothW.terminate(); smoothW = null; for (const [, p] of smoothP) p[1](new Error("viewer disposed")); smoothP.clear(); }
      ro.disconnect(); removeEventListener("tng:select", onSel); removeEventListener("tng:catalog", onCat); removeEventListener("tng:galaxy", onGal);
      document.removeEventListener("fullscreenchange", fsChanged); document.removeEventListener("webkitfullscreenchange", fsChanged); removeEventListener("keydown", onFsKey, true);
      for (const h of liquidSegHandles) h?.dispose?.();
      liquidSegHandles.length = 0;
      tfEd.dispose?.();
      const disposedRes = new Set();
      const disposeObj = (res) => { if (res && typeof res.dispose === "function" && !disposedRes.has(res)) { disposedRes.add(res); res.dispose(); } };
      for (const sc of [scene, volScene, blitScene]) {
        sc.traverse?.(obj => {
          disposeObj(obj.geometry);
          if (Array.isArray(obj.material)) obj.material.forEach(disposeObj);
          else disposeObj(obj.material);
        });
      }
      disposeObj(macTex); macTex = null;
      disposeObj(ring.geometry); disposeObj(ring.material);
      if (typeof arrow.dispose === "function") arrow.dispose();
      else arrow.children.forEach(c => { disposeObj(c.geometry); disposeObj(c.material); });
      disposeObj(lines.geometry); disposeObj(lineMat);
      for (const c of [...selGroup.children]) { selGroup.remove(c); disposeObj(c.geometry); }
      disposeObj(selMat); disposeObj(dotMat);
      disposeObj(volMesh.geometry); disposeObj(blitGeom);
      for (const o of TEX.values()) disposeObj(o.tex);
      TEX.clear();
      disposeObj(RM.empty1); disposeObj(RM.empty4); disposeObj(RM.tfTex); disposeObj(tfTex); disposeObj(studioTf2dTex);
      disposeObj(RM.lutTex); disposeObj(RM.material); disposeObj(accRT); disposeObj(moveRT); disposeObj(blitMat); controls.dispose();
      renderer.forceContextLoss?.(); renderer.dispose(); el.remove(); }});
  if (loader) loader.prune().catch(() => {});
  setStars({}); setGuides({ring: false, scale: true}); q("#v3-lines").value = linesMode; markMode(mode);
  stats.mountAt = Math.round(performance.now());

  /* ---- Phase 3 docking: one canvas, shown on the full stage or in the Spectra-tab thumbnail ---- */
  const vis = {full: false, thumb: false};
  let dockMode = "auto", savedPose = null, thumbSpin = true, thumbClick = null, spinLast = 0;
  const shown = h => !!h && h.isConnected && h.getClientRects().length > 0;
  const io = typeof IntersectionObserver !== "undefined" ? new IntersectionObserver(es => {
    for (const e of es) { if (e.target === fullHost) vis.full = e.isIntersecting; if (e.target === thumbHost) vis.thumb = e.isIntersecting; }
    autoDock(); spinKick(); }) : null;
  const onScreen = w => (w === "full" ? fullHost : thumbHost) && (io ? vis[w] : shown(w === "full" ? fullHost : thumbHost));
  function autoDock() { if (dockMode !== "auto" || isFs()) return;
    if (onScreen("full")) dock("full"); else if (onScreen("thumb")) dock("thumb"); }
  const pose = () => ({p: camera.position.clone(), t: controls.target.clone(), u: camera.up.clone()});
  function setPoseTo(o) { anim++; camera.position.copy(o.p); controls.target.copy(o.t); camera.up.copy(o.u); camera.lookAt(o.t); controls.update(); }
  function dock(where) {
    if (where === "auto") { dockMode = "auto"; autoDock(); return docked; }
    if (!["full", "thumb"].includes(where)) return docked;
    const host = where === "thumb" ? thumbHost : fullHost; if (!host || where === docked || isFs()) return docked;
    const was = docked;
    if (where === "thumb") { viewer.hooks.exitPick?.(); anim++; if (was !== "thumb") savedPose = pose(); }
    host.appendChild(el); docked = where; el.classList.toggle("v3d-thumb", where === "thumb");
    controls.enabled = where === "full";
    if (where === "full") { canvas.tabIndex = 0; canvas.removeAttribute("aria-hidden"); if (savedPose && was === "thumb") setPoseTo(savedPose); savedPose = null; }
    else { canvas.removeAttribute("tabindex"); canvas.setAttribute("aria-hidden", "true"); }
    resize(); lodStatus(); thumbLabel(); syncPivot(true);
    if (manifest && (species || wanted)) ensure().catch(x => { if (x instanceof HostError) hostMessage(x); });
    if (where === "full" && species) setTimeout(calibrate, 0);
    spinKick(); render(); viewer.hooks.docked?.(where);
    return docked;
  }
  function thumbLabel() { const t = q(".v3d-tt .f"); if (t) t.textContent = species ? lab(species) : ""; }
  /* the thumbnail's slow turn about the disk normal: only while it is docked, on screen, the page visible, motion allowed */
  let fullOrbit = false;   // the full stage's orbit button (O): the same slow turn as the thumbnail, started by the user
  const spinning = () => !!species && !document.hidden && !hostPaused && !ctxLost && (docked === "thumb" ? thumbSpin && !reduced() && (io ? vis.thumb : true) : fullOrbit);
  const ORBIT_SVG = '<path d="M13.5 8A5.5 5.5 0 1 1 8 2.5"/><path d="M8 .8 10.2 2.5 8 4.2"/>', STOP_SVG = '<rect x="4" y="4" width="8" height="8" rx="1.5" fill="currentColor" stroke="none"/>';
  let orbitDeg = 20, orbitAxis = "auto";
  /* owner 2026-11-14: the orbit axis, fixed when the orbit starts (or the axis changes) so the turn is one smooth rotation.
     rotation axis = the disk's spin axis (seen face-on this only spins the picture); major axis = the disk's major axis as
     seen at the start (the screen's horizontal, projected into the disk plane): turning about it tumbles the disk from
     face-on through edge-on and round; minor axis = the in-plane axis across it. auto = major when the view starts within
     about 25 degrees of face-on, else the rotation axis. */
  let orbitAxisNow = null;
  function pickOrbitAxis() {
    const view = controls.target.clone().sub(camera.position).normalize(), faceOn = Math.abs(view.dot(Lv)) > 0.9;
    const mode = orbitAxis === "auto" ? (faceOn ? "major" : "spin") : orbitAxis;
    if (mode === "spin") return Lv;
    const right = new T.Vector3().crossVectors(view, camera.up);
    let major = right.addScaledVector(Lv, -right.dot(Lv));
    if (major.lengthSq() < 1e-6) major = Xv.clone();
    major.normalize();
    return mode === "major" ? major : new T.Vector3().crossVectors(Lv, major).normalize();
  }
  const orbitAxisVec = () => (orbitAxisNow ||= pickOrbitAxis());
  /* the orbit button's tooltip names what the orbit will do (no key letters in the text; the key list has O) */
  const ORBIT_TIPS = {auto: "Slowly turn the galaxy: tilt it if face-on, else spin it", spin: "Slowly spin the galaxy around its rotation axis",
    major: "Slowly tilt the galaxy around its major axis", minor: "Slowly rock the galaxy around its minor axis"};
  function orbitTip() { const b = q("#v3-orbit"); if (b) b.dataset.tip = fullOrbit ? "Stop the orbit" : ORBIT_TIPS[orbitAxis] || ORBIT_TIPS.auto; }
  function setOrbit(on) { const was = fullOrbit; fullOrbit = !!on; if (fullOrbit !== was) orbitAxisNow = null; const b = q("#v3-orbit"); if (b) { b.setAttribute("aria-pressed", String(fullOrbit)); b.querySelector("span").textContent = fullOrbit ? "stop" : "orbit";
      b.querySelector("svg").innerHTML = fullOrbit ? STOP_SVG : ORBIT_SVG; b.setAttribute("aria-label", fullOrbit ? "Stop orbit" : "Orbit"); orbitTip(); }
    spinKick(); }
  function setRenderPaused(paused) {
    const next = Boolean(paused);
    if (hostPaused === next) return;
    hostPaused = next;
    if (hostPaused) {
      if (spinRaf) { cancelAnimationFrame(spinRaf); spinRaf = 0; }
      if (rqId) { cancelAnimationFrame(rqId); rqId = 0; rq = false; }
      if (accT) { cancelAnimationFrame(accT); accT = 0; }
    } else {
      spinKick();
      render();
    }
  }
  function spinKick() {
    if (spinning()) { if (!spinRaf) { spinLast = 0; spinRaf = requestAnimationFrame(spinTick); } }
    else if (spinRaf) { cancelAnimationFrame(spinRaf); spinRaf = 0; render(); } }
  const _spinOff = new T.Vector3();
  const _spinElevAxis = new T.Vector3();
  function spinTick(now) {
    spinRaf = 0; if (!spinning()) { lastMoveRaf = 0; render(); return; }
    const th = docked === "thumb", minDt = adaptiveCtl.computeSpinMinDt(th, THUMB.fps);
    if (!spinLast) spinLast = now - (th ? 1000 / THUMB.fps : adaptiveCtl.getTargetMs());
    const dt = now - spinLast;
    if (dt >= minDt) {
      if (!th) stepGov(now);
      spinLast = now;
      const rate = th ? THUMB.degPerSec : orbitDeg, ang = rate * Math.min(dt, 250) / 1000 * Math.PI / 180;
      const ax = th ? Lv : orbitAxisVec();
      _spinOff.subVectors(camera.position, controls.target).applyAxisAngle(ax, ang);
      if (turntableSweepOn && !th) {
        const dtSec = Math.min(dt, 250) / 1000;
        turntablePhase += dtSec;
        _spinElevAxis.crossVectors(_spinOff, ax);
        if (_spinElevAxis.lengthSq() > 1e-6) {
          _spinElevAxis.normalize();
          const curPolar = Math.acos(Math.max(-1, Math.min(1, _spinOff.dot(ax) / Math.max(_spinOff.length(), 1e-6))));
          const rawDelta = Math.cos(turntablePhase * 0.9) * 0.27 * dtSec;
          const nextPolar = Math.max(0.15, Math.min(Math.PI - 0.15, curPolar + rawDelta));
          const elevDelta = nextPolar - curPolar;
          if (Math.abs(elevDelta) > 1e-6) {
            _spinOff.applyAxisAngle(_spinElevAxis, elevDelta);
          }
        }
      }
      if (ax !== Lv) camera.up.applyAxisAngle(ax, ang).normalize();   // a tumble turns the whole view rigidly
      camera.position.copy(controls.target).add(_spinOff); camera.lookAt(controls.target);
      const t0 = performance.now(); accK = 0; draw(th); stats.thumbFrameMs = performance.now() - t0; }
    spinRaf = requestAnimationFrame(spinTick); }
  document.addEventListener("visibilitychange", spinKick);
  /* the full stage: the page's square #v3d-stage, or the layout built here */
  function _attachFull(root, o = {}) {
    if (!root) throw new Error("mount: no root element");
    let stageHost = root, colHost = o.controls || null;
    if (!root.closest("#v3d-stage")) {
      root.textContent = "";
      const lay = document.createElement("div"); lay.className = "v3d-layout";
      const sq = document.createElement("div"); sq.className = "v3d-sq"; sq.dataset.testid = "v3d-stage"; if (!document.getElementById("v3d-stage")) sq.id = "v3d-stage";
      const side = document.createElement("div"); side.className = "v3d-side"; side.dataset.testid = "v3d-controls"; if (!document.getElementById("v3d-controls")) side.id = "v3d-controls";
      lay.append(sq, side); root.appendChild(lay); stageHost = sq; colHost ||= side;
    } else {
      colHost ||= document.getElementById("v3d-controls");
      if (!colHost) { colHost = document.createElement("div"); colHost.id = "v3d-controls"; colHost.dataset.testid = "v3d-controls"; root.closest("#v3d-stage").after(colHost); }
      for (const c of [...root.childNodes]) if (c !== el) c.remove();       // the page's "loading the 3D view" note
    }
    if (fullHost && io) io.unobserve(fullHost);
    fullHost = stageHost; io?.observe(fullHost);
    if (ctlBox.parentNode !== colHost && !isFs()) colHost.insertBefore(ctlBox, colHost.firstChild);
    const pr = colHost.querySelector("#picker-root") || document.getElementById("picker-root"), slot = ctlBox.querySelector(".v3c-pick");
    if (pr && !ctlBox.contains(pr)) slot.appendChild(pr);
    else if (!pr) { const d = document.createElement("div"); d.id = "picker-root"; slot.appendChild(d); }
    if (o.dock) dockMode = o.dock === "auto" ? "auto" : "manual";
    if (shown(fullHost) || !docked) { if (o.dock && o.dock !== "auto") dock(o.dock); else if (shown(fullHost) || !thumbHost) dock("full"); }
    return viewer;
  }
  function _attachThumb(host, o = {}) {
    if (!host) throw new Error("mountThumb: no host element");
    if (thumbHost && thumbClick) { thumbHost.removeEventListener("click", thumbClick); thumbClick = null; }
    if (thumbHost && thumbHost !== host) { io?.unobserve(thumbHost); if (docked === "thumb") { docked = null; el.remove(); } }
    thumbHost = host; thumbSpin = o.spin !== false; io?.observe(host); el.classList.toggle("v3d-notags", o.tags === false);
    if (typeof o.onOpen === "function") { thumbClick = ev => { ev.preventDefault(); o.onOpen(); }; host.addEventListener("click", thumbClick); }
    if (!docked || (docked === "full" && !onScreen("full") && shown(host))) dock("thumb");
    const t = {viewer, host, get active() { return docked === "thumb" && thumbHost === host; }, setSpin(on) { thumbSpin = !!on; spinKick(); return thumbSpin; },
      dispose() { if (thumbHost !== host) return; if (thumbClick) host.removeEventListener("click", thumbClick); thumbClick = null; io?.unobserve(host);
        thumbHost = null; if (docked === "thumb") { docked = null; el.remove(); spinKick(); if (fullHost) dock("full"); } }};
    return t;
  }
  let started = null;
  function _start(k) {
    return started ||= (async () => {
      if (!manifest && hostDown) { hostMessage(new HostError(manErr || "no answer", hostDown)); return false; }
      if (!manifest) { say(viz ? `3D data not available${manErr ? ` (${manErr})` : ""}. Sightlines, ray picking and the spectra still work.` : "3D data not published for this build. Sightlines, ray picking and the spectra still work."); return false; }
      const modeBoot = (() => { try { const raw = location.search.replace(/^\?/, "").split("&").find(x => x.startsWith("mode="));
        const v = raw ? decodeURIComponent(raw.slice(5)) : ""; return ["integral", "emission", "volume"].includes(v) ? v : null; } catch { return null; } })();
      const lineBoot = (() => { try { const raw = location.search.replace(/^\?/, "").split("&").find(x => x.startsWith("line="));
        const v = raw ? decodeURIComponent(raw.slice(5)) : ""; return isCloudyLine(v) ? v : null; } catch { return null; } })();
      if (lineBoot) { emisLine = lineBoot; const sel = q("#v3-emis-line"); if (sel) sel.value = emisLine; }
      /* tf3d: ?tf=<field>~<state> restores volume mode with that field's transfer function */
      if (tfBoot && canShow(tfBoot.k) && modeOk(tfBoot.k, "volume")) { k = tfBoot.k; mode = "volume"; markMode("volume"); speciesUnits();
        if (tfOk(k) && tfBoot.enc) { const st = decodeTF(tfBoot.enc, tfCtx(k)); if (st) { tfs[k] = {...st, preset: st.preset || "custom"};
          if (st.ramp) { const s = fieldTf(k, "volume"), f = fld(k); s.lo = Math.max(f.vmin, Math.min(st.ramp.lo, f.vmax)); s.hi = Math.max(s.lo, Math.min(st.ramp.hi, f.vmax)); } } } }
      else if (modeBoot && modeOk(k || "nH", modeBoot)) { mode = modeBoot; markMode(modeBoot); speciesUnits(); }
      return setSpecies(k && canShow(k) ? k : fld("nH") ? "nH" : Object.keys(manifest.gas.fields)[0], {nonBlocking: true});
    })();
  }
  Object.assign(viewer, {dock, _attachFull, _attachThumb, _start, nearestLine});
  Object.defineProperty(viewer, "docked", {get: () => docked, enumerable: true});
  resize(); selId = null; refreshLines(); select(app.getState().id, true);
  return viewer;
}
