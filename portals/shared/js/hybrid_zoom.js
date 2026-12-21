// Hybrid zoom (native detail on zoom): pure region / trigger / hysteresis functions, no DOM or GL.
// The viewer calls planDetail() when the camera settles; it returns the detail box to request from
// /api/hybrid-zoom/{dataset}/brick, or null when the hosted voxels are already fine enough there.

/* rebuild limits copied from clipmap.rs ClipmapHysteresis: pan > 30 % of the half-width or zoom > 1.8x */
export const PAN_FRAC = 0.3, ZOOM_RATIO = 1.8;
/* request only where the hosted voxel is this much coarser than the native cells */
export const GAIN_MIN = 1.5;

export const nextPow2 = x => {
  const v = Number(x);
  if (!Number.isFinite(v) || v <= 1) return 1;
  const p = 2 ** Math.ceil(Math.log2(v));
  return Number.isFinite(p) ? p : 2 ** 52;
};

const isFiniteVec3 = v =>
  Array.isArray(v) && v.length >= 3 &&
  typeof v[0] === "number" && Number.isFinite(v[0]) &&
  typeof v[1] === "number" && Number.isFinite(v[1]) &&
  typeof v[2] === "number" && Number.isFinite(v[2]);

export function needsRebuild(cur, next) {
  if (!cur || typeof cur !== "object") return true;
  const w = cur.half;
  if (typeof w !== "number" || !Number.isFinite(w) || !(w > 0) || !isFiniteVec3(cur.center)) return true;
  if (!next || typeof next !== "object") return false;
  const nh = next.half;
  if (typeof nh !== "number" || !Number.isFinite(nh) || !(nh > 0) || !isFiniteVec3(next.center)) return false;
  const pan = Math.max(
    Math.abs(next.center[0] - cur.center[0]),
    Math.abs(next.center[1] - cur.center[1]),
    Math.abs(next.center[2] - cur.center[2]),
  );
  const z = nh / w;
  return pan > PAN_FRAC * w || z > ZOOM_RATIO || z < 1 / ZOOM_RATIO;
}

/* smallest p10 cell radius of the pack bricks whose bbox overlaps the box (Infinity if none) */
export function nativeCellKpc(bricks, center, half) {
  if (!Array.isArray(bricks) || !isFiniteVec3(center) || typeof half !== "number" || !Number.isFinite(half) || half < 0) {
    return Infinity;
  }
  let m = Infinity;
  for (const b of bricks) {
    if (!b || !isFiniteVec3(b.min) || !isFiniteVec3(b.max)) continue;
    if (typeof b.r10 !== "number" || !Number.isFinite(b.r10) || b.r10 < 0) continue;
    let hit = true;
    for (let k = 0; k < 3 && hit; k++) hit = b.min[k] <= center[k] + half && b.max[k] >= center[k] - half;
    if (hit && b.r10 < m) m = b.r10;
  }
  return m;
}

/* finest hosted voxel (kpc) whose level box contains the whole region; levels = [{half, n}] */
export function hostedVoxelKpc(levels, center, half) {
  if (!Array.isArray(levels) || !isFiniteVec3(center) || typeof half !== "number" || !Number.isFinite(half) || half < 0) {
    return Infinity;
  }
  const r = Math.max(Math.abs(center[0]), Math.abs(center[1]), Math.abs(center[2])) + half;
  if (!Number.isFinite(r)) return Infinity;
  let dx = Infinity;
  for (const L of levels) {
    if (!L || typeof L.half !== "number" || !Number.isFinite(L.half) || !(L.half > 0)) continue;
    if (typeof L.n !== "number" || !Number.isFinite(L.n) || !(L.n > 0)) continue;
    if (r < L.half) dx = Math.min(dx, (2 * L.half) / L.n);
  }
  return dx;
}

/* target: camera target (disk-frame kpc), hv: visible half-height at the target (kpc), pxKpc: kpc per pixel there,
   lodC: the shader's footprint constant (a hosted voxel narrower than lodC pixels is not resolved anyway).
   Returns {center, half, n, dxHost, dxNat} or null. */
export function planDetail(opts = {}) {
  if (!opts || typeof opts !== "object") return null;
  const {target, hv, pxKpc, lodC = 1, levels, bricks, nMax = 128} = opts;
  if (!isFiniteVec3(target)) return null;
  if (typeof hv !== "number" || !Number.isFinite(hv) || !(hv > 0)) return null;
  if (typeof pxKpc !== "number" || !Number.isFinite(pxKpc) || pxKpc < 0) return null;
  if (typeof nMax !== "number" || !Number.isFinite(nMax) || nMax < 1) return null;
  const effLodC = typeof lodC === "number" && Number.isFinite(lodC) && lodC >= 0 ? lodC : 1;
  const maxN = Math.floor(nMax);
  const half = Math.min(50, Math.max(0.5, 1.25 * hv));
  const snap = half / 4;
  const center = [0, 1, 2].map(k => {
    const v = Math.round(target[k] / snap) * snap;
    return Object.is(v, -0) ? 0 : v;
  });
  const dxHost = hostedVoxelKpc(levels, center, half), dxNat = nativeCellKpc(bricks, center, half);
  if (!Number.isFinite(dxNat) || !(dxNat > 0) || !Number.isFinite(dxHost) || !(dxHost > 0)) return null;
  if (dxHost <= GAIN_MIN * dxNat) return null;            // hosted already about native here
  if (dxHost < effLodC * pxKpc) return null;               // hosted voxel is sub-pixel: no visible gain
  const n = Math.min(maxN, Math.max(64, nextPow2((2 * half) / dxNat)));
  if (!Number.isFinite(n) || !(n > 0) || (2 * half) / n >= dxHost / GAIN_MIN) return null;   // the brick would not be finer than hosted
  return {center, half, n, dxHost, dxNat};
}

/* bricks of pack.json + gas.cgs-idx are served by the meta endpoint as brick_boxes [[minx,miny,minz,maxx,maxy,maxz],...] */
export function bricksFromMeta(meta) {
  const boxes = Array.isArray(meta?.brick_boxes) ? meta.brick_boxes : [];
  const r10 = Array.isArray(meta?.brick_r10_kpc) ? meta.brick_r10_kpc : [];
  const out = [];
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    if (!Array.isArray(b) || b.length < 6) continue;
    const min = b.slice(0, 3), max = b.slice(3, 6);
    if (!isFiniteVec3(min) || !isFiniteVec3(max)) continue;
    const rv = r10[i];
    out.push({min, max, r10: typeof rv === "number" && Number.isFinite(rv) && rv >= 0 ? rv : Infinity});
  }
  return out;
}

/* tiny LRU of brick payloads (ArrayBuffer), keyed by request */
export function makeLru(max = 4) {
  const cap = typeof max === "number" && Number.isFinite(max) && max >= 0 ? Math.floor(max) : 4;
  const m = new Map();
  return {
    get(k) { if (!m.has(k)) return undefined; const v = m.get(k); m.delete(k); m.set(k, v); return v; },
    set(k, v) { if (cap === 0) { m.clear(); return; } m.delete(k); m.set(k, v); while (m.size > cap) m.delete(m.keys().next().value); },
    clear() { m.clear(); },
    get size() { return m.size; }};
}
