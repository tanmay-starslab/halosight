// Hybrid zoom (native detail on zoom): pure region / trigger / hysteresis functions, no DOM or GL.
// The viewer calls planDetail() when the camera settles; it returns the detail box to request from
// /api/hybrid-zoom/{dataset}/brick, or null when the hosted voxels are already fine enough there.

/* rebuild limits copied from clipmap.rs ClipmapHysteresis: pan > 30 % of the half-width or zoom > 1.8x */
export const PAN_FRAC = 0.3, ZOOM_RATIO = 1.8;
/* request only where the hosted voxel is this much coarser than the native cells */
export const GAIN_MIN = 1.5;

export const nextPow2 = x => 2 ** Math.ceil(Math.log2(Math.max(1, x)));

export function needsRebuild(cur, next) {
  if (!cur) return true;
  const w = cur.half, pan = Math.max(...[0, 1, 2].map(k => Math.abs(next.center[k] - cur.center[k])));
  const z = next.half / w;
  return pan > PAN_FRAC * w || z > ZOOM_RATIO || z < 1 / ZOOM_RATIO;
}

/* smallest p10 cell radius of the pack bricks whose bbox overlaps the box (Infinity if none) */
export function nativeCellKpc(bricks, center, half) {
  let m = Infinity;
  for (const b of bricks) {
    let hit = true;
    for (let k = 0; k < 3 && hit; k++) hit = b.min[k] <= center[k] + half && b.max[k] >= center[k] - half;
    if (hit && b.r10 < m) m = b.r10;
  }
  return m;
}

/* finest hosted voxel (kpc) whose level box contains the whole region; levels = [{half, n}] */
export function hostedVoxelKpc(levels, center, half) {
  const r = Math.max(...center.map(Math.abs)) + half;
  let dx = Infinity;
  for (const L of levels) if (r < L.half) dx = Math.min(dx, (2 * L.half) / L.n);
  return dx;
}

/* target: camera target (disk-frame kpc), hv: visible half-height at the target (kpc), pxKpc: kpc per pixel there,
   lodC: the shader's footprint constant (a hosted voxel narrower than lodC pixels is not resolved anyway).
   Returns {center, half, n, dxHost, dxNat} or null. */
export function planDetail({target, hv, pxKpc, lodC = 1, levels, bricks, nMax = 128}) {
  const half = Math.min(50, Math.max(0.5, 1.25 * hv));
  const snap = half / 4, center = target.map(c => Math.round(c / snap) * snap);
  const dxHost = hostedVoxelKpc(levels, center, half), dxNat = nativeCellKpc(bricks, center, half);
  if (!(dxNat < Infinity) || !(dxHost < Infinity)) return null;
  if (dxHost <= GAIN_MIN * dxNat) return null;            // hosted already about native here
  if (dxHost < lodC * pxKpc) return null;                  // hosted voxel is sub-pixel: no visible gain
  const n = Math.min(nMax, Math.max(64, nextPow2((2 * half) / dxNat)));
  if ((2 * half) / n >= dxHost / GAIN_MIN) return null;   // the brick would not be finer than hosted
  return {center, half, n, dxHost, dxNat};
}

/* bricks of pack.json + gas.cgs-idx are served by the meta endpoint as brick_boxes [[minx,miny,minz,maxx,maxy,maxz],...] */
export function bricksFromMeta(meta) {
  const boxes = meta?.brick_boxes || [], r10 = meta?.brick_r10_kpc || [];
  return boxes.map((b, i) => ({min: b.slice(0, 3), max: b.slice(3, 6), r10: r10[i] ?? Infinity}));
}

/* tiny LRU of brick payloads (ArrayBuffer), keyed by request */
export function makeLru(max = 4) {
  const m = new Map();
  return {
    get(k) { if (!m.has(k)) return undefined; const v = m.get(k); m.delete(k); m.set(k, v); return v; },
    set(k, v) { m.delete(k); m.set(k, v); while (m.size > max) m.delete(m.keys().next().value); },
    clear() { m.clear(); },
    get size() { return m.size; }};
}
