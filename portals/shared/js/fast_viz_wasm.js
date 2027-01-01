// Zero-dependency WebAssembly (fast_viz.wasm, compiled from rust_wasm_kernel with +simd128 -C opt-level=3)
// accelerator for real-time 12-ion Faddeeva/Humlicek Voigt optical-depth tau(v) and flux exp(-tau) synthesis,
// and SIMD128 LUT dequantization for 3D volume slices.
// Rays through the cubes (createStreamingRaySampler) are always cast in JS, see there.
// Includes full pure-JS fallback so every Node and browser test runs cleanly even if WASM is not yet loaded.

export const WASM_LEVEL_KEYS = Object.freeze(["L0", "L1", "L2", "L3", "L4"]);
export const WASM_LEVEL_HALF_DEFAULT = Object.freeze([400.0, 100.0, 25.0, 6.25, 1.5]);
export const WASM_ION_KEYS = Object.freeze([
  "HI", "MgII", "SiII", "CII", "SiIII", "CIII", "SiIV", "CIV", "NV", "OVI", "NeVIII", "OVII"
]);
export const WASM_FIELD_KEYS = Object.freeze([
  "nH", "T", "Z",
  ...WASM_ION_KEYS,
  "vx", "vy", "vz"
]);
export const CM_PER_KPC = 3.0856775814913673e21;

// Atomic-line defaults synchronized with crates/cgs-core/src/ionization.rs (ION_SPECS):
// UV/EUV lines from Morton (2003, ApJS 149, 205) Table 2; O VII from Verner, Verner & Ferland (1996, ADNDT 64, 1).
// Parity against ION_SPECS is enforced by ui/src/data/__tests__/atomicData.test.ts.
export const DEFAULT_ATOMS = Object.freeze([
  {key: "HI",     lam0_A: 1215.6701, f: 0.4164, gamma_s: 6.265e8,  mass_amu: 1.008,  b_min: 8.0},
  {key: "MgII",   lam0_A: 2796.3543, f: 0.6155, gamma_s: 2.625e8,  mass_amu: 24.305, b_min: 2.0},
  {key: "SiII",   lam0_A: 1260.4221, f: 1.180,  gamma_s: 2.95e9,   mass_amu: 28.085, b_min: 2.0},
  {key: "CII",    lam0_A: 1334.5323, f: 0.1278, gamma_s: 2.88e8,   mass_amu: 12.011, b_min: 2.5},
  {key: "SiIII",  lam0_A: 1206.5000, f: 1.630,  gamma_s: 2.48e9,   mass_amu: 28.085, b_min: 2.0},
  {key: "CIII",   lam0_A: 977.0201,  f: 0.7570, gamma_s: 1.76e9,   mass_amu: 12.011, b_min: 2.5},
  {key: "SiIV",   lam0_A: 1393.7602, f: 0.5130, gamma_s: 8.80e8,   mass_amu: 28.085, b_min: 2.0},
  {key: "CIV",    lam0_A: 1548.2040, f: 0.1899, gamma_s: 2.643e8,  mass_amu: 12.011, b_min: 2.5},
  {key: "NV",     lam0_A: 1238.8210, f: 0.1560, gamma_s: 3.40e8,   mass_amu: 14.007, b_min: 2.5},
  {key: "OVI",    lam0_A: 1031.9261, f: 0.1325, gamma_s: 4.149e8,  mass_amu: 15.999, b_min: 2.5},
  {key: "NeVIII", lam0_A: 770.4090,  f: 0.1030, gamma_s: 5.79e8,   mass_amu: 20.180, b_min: 2.5},
  {key: "OVII",   lam0_A: 21.6019,   f: 0.6960, gamma_s: 3.31e12,  mass_amu: 15.999, b_min: 2.5}
]);

const nowMs = () => (globalThis.performance && performance.now ? performance.now() : Date.now());
const align4 = x => (x + 3) & ~3;
const isObj = x => x !== null && typeof x === "object";
const isArrayLike = x => x !== null && typeof x === "object" && typeof x.length === "number" && Number.isFinite(x.length) && x.length >= 0;
const MAX_RAY_STEPS = 65535;
const MAX_VOIGT_GRID = 200000;

function isValidWasmExports(exp) {
  return !!(
    exp &&
    typeof exp === "object" &&
    exp.memory &&
    exp.memory.buffer instanceof ArrayBuffer &&
    typeof exp.wasm_alloc === "function" &&
    typeof exp.wasm_free === "function"
  );
}

function isValidWasmRange(buf, ptr, byteLength) {
  return (
    buf instanceof ArrayBuffer &&
    Number.isInteger(ptr) &&
    ptr > 0 &&
    Number.isInteger(byteLength) &&
    byteLength >= 0 &&
    ptr + byteLength <= buf.byteLength
  );
}

function safeFree(ptr, byteLength) {
  if (wasmExports && typeof wasmExports.wasm_free === "function" && Number.isInteger(ptr) && ptr > 0) {
    try {
      wasmExports.wasm_free(ptr, byteLength);
    } catch {
      /* ignore teardown error */
    }
  }
}

function clampSteps(n, fallback = 512) {
  return Number.isFinite(n) && n >= 1 ? Math.min(MAX_RAY_STEPS, Math.floor(n)) : fallback;
}

function safeVec3(v, fallback) {
  if (isArrayLike(v) && v.length >= 3 && Number.isFinite(v[0]) && Number.isFinite(v[1]) && Number.isFinite(v[2])) {
    return [v[0], v[1], v[2]];
  }
  return [fallback[0], fallback[1], fallback[2]];
}

function toFloat32View(arr, expectedLen) {
  if (arr instanceof Float32Array) {
    return arr.length === expectedLen ? arr : arr.subarray(0, expectedLen);
  }
  const out = new Float32Array(expectedLen);
  for (let i = 0; i < expectedLen; i++) {
    const v = arr[i];
    out[i] = typeof v === "number" ? v : Number.NaN;
  }
  return out;
}

let wasmExports = null;
let wasmInitPromise = null;
let wasmInitUrl = null;

// shortcut: nothing reads staged cubes since rays are cast in JS; the staging functions stay so that an older app.js
// from the browser cache still runs. Delete them in the release after this one.
let cubeCache = new WeakMap();
let cubeCacheBytes = 0;

export function getMaxCubeCacheBytes() {
  const nav = globalThis.navigator;
  const memGb = Number(nav && nav.deviceMemory);
  let isMob = !!(nav && nav.userAgentData && nav.userAgentData.mobile);
  if (!isMob && typeof globalThis.matchMedia === "function") {
    try {
      isMob = !!globalThis.matchMedia("(max-width: 820px), (pointer: coarse)").matches;
    } catch {
      isMob = false;
    }
  }
  if (isMob || (Number.isFinite(memGb) && memGb > 0 && memGb <= 4)) return 32 * 1024 * 1024; // 32 MiB on mobile / <= 4 GB RAM devices
  if (Number.isFinite(memGb) && memGb > 0 && memGb <= 8) return 64 * 1024 * 1024; // 64 MiB on 8 GB devices
  return 96 * 1024 * 1024; // 96 MiB cap on desktop/Node — never duplicate 1.4 GiB cube sets in WASM
}

export function wasmReady() {
  return isValidWasmExports(wasmExports);
}

export function getWasmExports() {
  return wasmExports;
}

export async function initFastVizWasm(customUrl = null) {
  if (isValidWasmExports(wasmExports)) return wasmExports;
  if (typeof WebAssembly === "undefined") return null;
  let targetUrl;
  try {
    targetUrl = customUrl ? new URL(customUrl, import.meta.url).href : new URL("./fast_viz.wasm", import.meta.url).href;
  } catch {
    return null;
  }
  if (wasmInitPromise && wasmInitUrl === targetUrl) return wasmInitPromise;

  wasmInitUrl = targetUrl;
  let loadPromise = null;
  let failed = false;
  loadPromise = (async () => {
    try {
      if (typeof WebAssembly === "undefined") throw new Error("WebAssembly unavailable");
      const url = new URL(targetUrl);
      let bytes = null;
      const isNode = typeof process !== "undefined" && !!(process.versions && process.versions.node);
      if (isNode && url.protocol === "file:") {
        const [{readFileSync}, {fileURLToPath}] = await Promise.all([import("node:fs"), import("node:url")]);
        bytes = readFileSync(fileURLToPath(url));
      } else if (typeof fetch === "function") {
        const resp = await fetch(url);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        if (WebAssembly.instantiateStreaming) {
          try {
            const res = await WebAssembly.instantiateStreaming(resp, {});
            const inst = res && res.instance ? res.instance : res;
            const exps = inst && inst.exports ? inst.exports : null;
            if (!isValidWasmExports(exps)) throw new Error("Incomplete fast_viz.wasm exports");
            if (isValidWasmExports(wasmExports)) return wasmExports;
            wasmExports = exps;
            return wasmExports;
          } catch {
            // Fall back to arrayBuffer if MIME type is not application/wasm
            const r2 = await fetch(url);
            if (!r2.ok) throw new Error(`HTTP ${r2.status}`);
            bytes = await r2.arrayBuffer();
          }
        } else {
          bytes = await resp.arrayBuffer();
        }
      }
      if (!bytes) throw new Error("Unable to load fast_viz.wasm bytes");
      const res = await WebAssembly.instantiate(bytes, {});
      const inst = res && res.instance ? res.instance : res;
      const exps = inst && inst.exports ? inst.exports : null;
      if (!isValidWasmExports(exps)) throw new Error("Incomplete fast_viz.wasm exports");
      if (isValidWasmExports(wasmExports)) return wasmExports;
      wasmExports = exps;
      return wasmExports;
    } catch {
      failed = true;
      if (loadPromise && wasmInitPromise === loadPromise) {
        wasmInitPromise = null;
        wasmInitUrl = null;
      }
      if (!isValidWasmExports(wasmExports)) {
        wasmExports = null;
      }
      return null;
    }
  })();
  if (failed) {
    wasmInitPromise = null;
    wasmInitUrl = null;
  } else {
    wasmInitPromise = loadPromise;
  }
  return loadPromise;
}

// Kick off background initialization automatically in Node.js so synchronous callers get WASM right away
if (typeof process !== "undefined" && process.versions && process.versions.node) {
  initFastVizWasm().catch(() => {});
}

// Reset cached cubes in WASM linear memory (e.g. on galaxy switch)
export function resetWasmCubeCache() {
  cubeCache = new WeakMap();
  cubeCacheBytes = 0;
  if (wasmExports && typeof wasmExports.wasm_reset_arena === "function") {
    try {
      wasmExports.wasm_reset_arena();
    } catch {
      /* ignore reset failure */
    }
  }
}

// Pre-stage a loaded u8 cube into WASM linear memory when it fits within the device-aware cache budget.
// If allowReset is false (when building an atomic multi-cube pointer table), never reset the arena mid-table;
// return 0 on budget overflow so the caller can reset once or fall back to zero-duplication streaming ray sampling.
export function stageCubeInWasm(u8, opts = {}) {
  const allowReset = isObj(opts) && opts.allowReset !== undefined ? !!opts.allowReset : true;
  if (!isValidWasmExports(wasmExports) || !(u8 instanceof Uint8Array) || u8.length === 0) return 0;
  const maxBytes = getMaxCubeCacheBytes();
  if (u8.length > maxBytes) return 0;
  const hit = cubeCache.get(u8);
  if (hit) return hit;
  if (cubeCacheBytes + u8.length > maxBytes) {
    if (!allowReset) return 0;
    resetWasmCubeCache();
  }
  const ptr = wasmExports.wasm_alloc(u8.length);
  const mem = wasmExports.memory.buffer;
  if (!isValidWasmRange(mem, ptr, u8.length)) {
    safeFree(ptr, u8.length);
    return 0;
  }
  new Uint8Array(mem, ptr, u8.length).set(u8);
  cubeCache.set(u8, ptr);
  cubeCacheBytes += u8.length;
  return ptr;
}

// -----------------------------------------------------------------------------
// Streaming ray sampler that keeps the cubes' column density.
// The ray is cut at every voxel face. In each piece a field is read from the finest loaded level that holds the piece,
// and the pieces are added up in nSteps equal steps, so the sum of 10^sample * dlCm is the exact integral of the cubes.
// Densities (nH and the ions) are averaged as linear values over path length. An empty voxel (q = 0) adds nothing: it
// says "none of this ion here", so a coarser level must not fill it. T, Z and the velocities are means weighted with
// nH over the same pieces; where a voxel has no value for them, the next coarser level gives it.
// Each cube is read once as it arrives, so callers never need to keep all 90 (1.41 GiB) cubes.
// -----------------------------------------------------------------------------
const isDensity = f => f === 0 || (f >= 3 && f < 15); // WASM_FIELD_KEYS: nH and the 12 ions

export function createStreamingRaySampler(opts = {}) {
  const o = isObj(opts) ? opts : {};
  const manifest = isObj(o.manifest) ? o.manifest : null;
  const p0d = safeVec3(o.p0d, [0, 0, -200]);
  const p1d = safeVec3(o.p1d, [0, 0, 200]);
  const nSteps = clampSteps(o.nSteps, 512);
  const t0 = nowMs();
  const numLevels = WASM_LEVEL_KEYS.length;
  const numFields = WASM_FIELD_KEYS.length;
  const dx = p1d[0] - p0d[0], dy = p1d[1] - p0d[1], dz = p1d[2] - p0d[2];
  const rawLen = Math.hypot(dx, dy, dz);
  const rayLenKpc = Number.isFinite(rawLen) ? rawLen : 0;
  const dlKpc = rayLenKpc / nSteps;
  const dlCm = dlKpc * CM_PER_KPC;
  const d = [dx, dy, dz];
  const nd = rayLenKpc > 1e-12 ? [dx / rayLenKpc, dy / rayLenKpc, dz / rayLenKpc] : [0, 0, 1];
  const levelN = l => {
    const n = manifest?.levels?.[WASM_LEVEL_KEYS[l]]?.n;
    return Number.isInteger(n) && n > 0 ? n : 0;
  };
  const levelHalf = l => {
    const h = manifest?.levels?.[WASM_LEVEL_KEYS[l]]?.half_kpc;
    return Number.isFinite(h) && h > 0 ? h : WASM_LEVEL_HALF_DEFAULT[l];
  };

  // The part [a, b] of the ray (0 = p0d, 1 = p1d) inside the box of half width h, or null
  function clipToBox(h) {
    let a = 0, b = 1;
    for (let k = 0; k < 3; k++) {
      if (d[k] === 0) {
        if (Math.abs(p0d[k]) >= h) return null;
      } else {
        const ta = (-h - p0d[k]) / d[k], tb = (h - p0d[k]) / d[k];
        a = Math.max(a, Math.min(ta, tb));
        b = Math.min(b, Math.max(ta, tb));
      }
    }
    return b > a ? [a, b] : null;
  }

  // The voxels of an n^3 cube that the ray crosses: edges[i] to edges[i + 1] lies in voxel idx[i]
  const paths = new Map();
  function getPath(n, h) {
    const key = `${n}:${h}`;
    if (paths.has(key)) return paths.get(key);
    const clip = clipToBox(h);
    let path = null;
    if (clip) {
      const ts = [...clip];
      for (let k = 0; k < 3; k++) {
        if (d[k] === 0) continue;
        for (let i = 1; i < n; i++) {
          const t = ((2 * i / n - 1) * h - p0d[k]) / d[k];
          if (t > clip[0] && t < clip[1]) ts.push(t);
        }
      }
      const edges = Float64Array.from(ts).sort();
      const idx = new Uint32Array(edges.length - 1);
      const voxel = (k, t) => Math.min(n - 1, Math.max(0, Math.floor(((p0d[k] + t * d[k]) / h * 0.5 + 0.5) * n)));
      for (let i = 0; i < idx.length; i++) {
        const t = 0.5 * (edges[i] + edges[i + 1]);
        idx[i] = voxel(0, t) + n * (voxel(1, t) + n * voxel(2, t));
      }
      path = {edges, idx};
    }
    paths.set(key, path);
    return path;
  }

  // reads[l][f] = {edges, values}: linear values of field f of level l along the ray (NaN = no value)
  const reads = WASM_LEVEL_KEYS.map(() => new Array(numFields).fill(null));

  function levelNeedsLoading(levelKey) {
    const l = WASM_LEVEL_KEYS.indexOf(levelKey);
    return l === 0 || (l > 0 && clipToBox(levelHalf(l)) !== null);
  }

  function ingestCube(levelKey, fieldKey, u8, meta = {}) {
    const l = typeof levelKey === "number" ? levelKey : WASM_LEVEL_KEYS.indexOf(levelKey);
    const f = typeof fieldKey === "number" ? fieldKey : WASM_FIELD_KEYS.indexOf(fieldKey);
    if (!Number.isInteger(l) || l < 0 || l >= numLevels || !Number.isInteger(f) || f < 0 || f >= numFields) return;
    if (!(u8 instanceof Uint8Array) || u8.length === 0) return;
    const m = isObj(meta) ? meta : {};
    const nRaw = m.n !== undefined && m.n !== null && m.n !== 0 ? m.n : (levelN(l) || Math.round(Math.cbrt(u8.length)));
    const n = Number.isInteger(nRaw) && nRaw > 0 ? nRaw : 0;
    const hRaw = m.half !== undefined ? m.half : levelHalf(l);
    const h = Number.isFinite(hRaw) && hRaw > 0 ? hRaw : 0;
    if (!n || !h || n * n * n > u8.length) return;
    const path = getPath(n, h);
    if (!path) return;
    const mf = manifest?.gas?.fields?.[WASM_FIELD_KEYS[f]];
    const lo = [m.vmin, mf?.vmin].find(Number.isFinite) ?? -10.0;
    const hi = [m.vmax, mf?.vmax].find(Number.isFinite) ?? 10.0;
    const scale = Number.isFinite(hi - lo) ? (hi - lo) / 254.0 : 0;
    const decoded = new Float64Array(256);
    for (let q = 1; q < 256; q++) decoded[q] = f < 15 ? 10 ** (lo + (q - 1) * scale) : lo + (q - 1) * scale;
    decoded[0] = isDensity(f) ? 0 : NaN;
    reads[l][f] = {edges: path.edges, values: Float64Array.from(path.idx, i => decoded[u8[i]])};
  }

  function finish() {
    const used = [...new Set(reads.flat().filter(Boolean).map(r => r.edges))];
    const cuts = Float64Array.from([...Array(nSteps + 1).keys()].map(s => s / nSteps).concat(...used.map(e => [...e]))).sort();
    const at = new Map(used.map(e => [e, 0]));
    const sums = new Float64Array(nSteps * numFields).fill(NaN);
    const weights = new Float64Array(nSteps * numFields);
    for (let c = 0; c + 1 < cuts.length; c++) {
      const dt = cuts[c + 1] - cuts[c];
      if (!(dt > 0)) continue;
      const t = 0.5 * (cuts[c] + cuts[c + 1]);
      const base = Math.min(nSteps - 1, Math.floor(t * nSteps)) * numFields;
      for (const e of used) {
        let i = at.get(e);
        while (i < e.length - 1 && e[i + 1] <= t) i++;
        at.set(e, i);
      }
      let w = dt;
      for (let f = 0; f < numFields; f++) { // nH comes first: it gives the weight of T, Z and the velocities
        let v = NaN;
        for (let l = numLevels - 1; l >= 0 && Number.isNaN(v); l--) {
          const r = reads[l][f];
          if (r && t > r.edges[0] && t < r.edges[r.edges.length - 1]) v = r.values[at.get(r.edges)];
        }
        // gas below every cube's range still counts a little, so a step without nH keeps its T and velocity
        if (f === 0) w = dt * (v || 1e-30);
        if (Number.isNaN(v)) continue;
        const slot = base + f, wf = isDensity(f) ? dt * nSteps : w;
        sums[slot] = (Number.isNaN(sums[slot]) ? 0 : sums[slot]) + wf * v;
        weights[slot] += wf;
      }
    }

    const samples = new Float32Array(nSteps * numFields);
    for (let i = 0; i < samples.length; i++) {
      const f = i % numFields, v = isDensity(f) ? sums[i] : sums[i] / weights[i];
      samples[i] = f >= 15 ? v : v > 0 ? Math.log10(v) : NaN;
    }
    const vlos = new Float32Array(nSteps);
    const temp = new Float32Array(nSteps);
    for (let s = 0; s < nSteps; s++) {
      const base = s * numFields;
      const lgT = samples[base + 1];
      const tVal = Number.isFinite(lgT) ? 10 ** lgT : 2e4;
      temp[s] = Number.isFinite(tVal) && tVal >= 0 ? tVal : 2e4;
      const vx = samples[base + 15];
      const vy = samples[base + 16];
      const vz = samples[base + 17];
      const vl = (Number.isFinite(vx) ? vx : 0) * nd[0] +
                 (Number.isFinite(vy) ? vy : 0) * nd[1] +
                 (Number.isFinite(vz) ? vz : 0) * nd[2];
      vlos[s] = Number.isFinite(vl) ? Math.min(1480, Math.max(-1480, vl)) : 0;
    }
    return {
      samples, vlos, temp, nSteps, rayLenKpc, dlKpc, dlCm,
      usedWasm: false, streamed: true, ms: nowMs() - t0
    };
  }

  return {ingestCube, levelNeedsLoading, finish};
}

// -----------------------------------------------------------------------------
// Pure-JS Humlicek Voigt profile fallback matching the Rust implementation
// -----------------------------------------------------------------------------
const SIGMA0 = 0.02654008;
const SQPI = Math.sqrt(Math.PI);
const ISQPI = 1 / SQPI;

export function voigtHumlicekJs(x, a) {
  if (!Number.isFinite(x) || !Number.isFinite(a) || a < 0) return 0.0;
  const ax = Math.abs(x);
  const s = ax + a;
  if (s >= 15.0) {
    const d = x * x + a * a;
    if (!(d > 0) || !Number.isFinite(d)) return 0.0;
    const invD = 1.0 / d;
    const zr = x * invD, zi = -a * invD;
    const q2r = zr * zr - zi * zi, q2i = 2.0 * zr * zi;
    const q4r = q2r * q2r - q2i * q2i, q4i = 2.0 * q2r * q2i;
    const sr = 1.0 + 0.5 * q2r + 0.75 * q4r, si = 0.5 * q2i + 0.75 * q4i;
    const pi = zr * si + zi * sr;
    const out = -pi * ISQPI;
    return Number.isFinite(out) && out > 0.0 ? out : 0.0;
  }
  if (s >= 5.5) {
    const u = x * x;
    const tr = a, ti = -ax;
    const t2r = a * a - u, t2i = -2.0 * a * ax;
    const n1r = t2r * 0.5641896 + 1.410474, n1i = t2i * 0.5641896;
    const numr = tr * n1r - ti * n1i, numi = tr * n1i + ti * n1r;
    const t4r = t2r * t2r - t2i * t2i, t4i = 2.0 * t2r * t2i;
    const denr = t4r + 3.0 * t2r + 0.75, deni = t4i + 3.0 * t2i;
    const denSq = denr * denr + deni * deni;
    if (!(denSq > 0) || !Number.isFinite(denSq)) return 0.0;
    const norm = 1.0 / denSq;
    const res = (numr * denr + numi * deni) * norm;
    const out = ax < 5.8 ? res + Math.exp(-u) : res;
    return Number.isFinite(out) && out > 0.0 ? out : 0.0;
  }
  const tr = a, ti = -ax;
  let pr = 0.5642236, pi = 0.0;
  for (const c of [3.778987, 11.96482, 20.20933, 16.4955]) {
    const nr = pr * tr - pi * ti + c, ni = pr * ti + pi * tr;
    pr = nr; pi = ni;
  }
  let qr = 1.0, qi = 0.0;
  for (const c of [6.699398, 21.69274, 39.27121, 38.82363, 16.4955]) {
    const nr = qr * tr - qi * ti + c, ni = qr * ti + qi * tr;
    qr = nr; qi = ni;
  }
  const qSq = qr * qr + qi * qi;
  if (!(qSq > 0) || !Number.isFinite(qSq)) return 0.0;
  const qNorm = 1.0 / qSq;
  const out = (pr * qr + pi * qi) * qNorm;
  return Number.isFinite(out) && out > 0.0 ? out : 0.0;
}

// -----------------------------------------------------------------------------
// 1. wasm_cast_cube_ray
//   wasm_cast_cube_ray({cubes, manifest, p0d, p1d, nSteps = 512})
// where `cubes` is `{L0: {nH: {data, n, half, vmin, vmax}, ...}, L1: {...}, ...}`
// The kernel of the same name in fast_viz.wasm averages log values and is not used: it does not keep the column.
// -----------------------------------------------------------------------------
export function wasm_cast_cube_ray(opts = {}) {
  const o = isObj(opts) ? opts : {};
  const sampler = createStreamingRaySampler(o);
  for (const L of WASM_LEVEL_KEYS) {
    for (const fKey of WASM_FIELD_KEYS) {
      const c = o.cubes?.[L]?.[fKey];
      if (c) sampler.ingestCube(L, fKey, c instanceof Uint8Array ? c : c.data, c);
    }
  }
  return sampler.finish();
}

// -----------------------------------------------------------------------------
// 2. wasm_synthesize_voigt_12ions
// Real-time 12-ion Faddeeva/Humlicek Voigt optical-depth tau(v) and flux exp(-tau)
// synthesis directly from the ray-marched sightline cells in < 1.0 ms.
// -----------------------------------------------------------------------------
export function wasm_synthesize_voigt_12ions(...args) {
  if (typeof args[0] === "number") {
    return isValidWasmExports(wasmExports) && typeof wasmExports.wasm_synthesize_voigt_12ions === "function"
      ? wasmExports.wasm_synthesize_voigt_12ions(...args)
      : 0;
  }
  const opts = isObj(args[0]) ? args[0] : {};
  const t0 = nowMs();
  const samples = isArrayLike(opts.samples) ? opts.samples : null;
  const vlos = isArrayLike(opts.vlos) ? opts.vlos : null;
  const temp = isArrayLike(opts.temp) ? opts.temp : null;
  const numFields = WASM_FIELD_KEYS.length;
  if (!samples || !vlos || !temp) {
    return {lines: {}, logNMap: {}, compRows: {}, aodMap: {}, tauByIon: {}, usedWasm: false, ms: nowMs() - t0};
  }
  const maxSteps = Math.min(Math.floor(samples.length / numFields), vlos.length, temp.length);
  const reqSteps = Number.isFinite(opts.nSteps) && opts.nSteps >= 0 ? Math.floor(opts.nSteps) : vlos.length;
  const nSteps = Math.max(0, Math.min(reqSteps, maxSteps));
  const dlCm = Number.isFinite(opts.dlCm) && opts.dlCm > 0 ? opts.dlCm : CM_PER_KPC;
  const u0 = Number.isFinite(opts.u0) ? opts.u0 : -1500;
  const du = Number.isFinite(opts.du) && opts.du > 0 ? opts.du : 1;
  const nGrid = Number.isFinite(opts.nGrid) && opts.nGrid >= 1 ? Math.min(MAX_VOIGT_GRID, Math.floor(opts.nGrid)) : 3001;
  const ionDict = isObj(opts.ions) ? opts.ions : null;
  const regKeys = Array.isArray(opts.regKeys) ? opts.regKeys : WASM_ION_KEYS;
  const wantTau = !!opts.wantTau;

  const numIons = WASM_ION_KEYS.length;
  const atomArr = new Float32Array(numIons * 5);
  for (let i = 0; i < numIons; i++) {
    const k = WASM_ION_KEYS[i];
    const d = DEFAULT_ATOMS[i];
    const custom = ionDict && isObj(ionDict[k]) ? ionDict[k] : null;
    const lam0 = custom?.lam0_A;
    const fOsc = custom?.f;
    const gamma = custom?.gamma_s;
    const mass = custom?.mass_amu;
    const bMin = custom?.fit?.b_min ?? custom?.b_min;
    atomArr[i * 5]     = Number.isFinite(lam0) && lam0 > 0 ? lam0 : d.lam0_A;
    atomArr[i * 5 + 1] = Number.isFinite(fOsc) && fOsc >= 0 ? fOsc : d.f;
    atomArr[i * 5 + 2] = Number.isFinite(gamma) && gamma >= 0 ? gamma : d.gamma_s;
    atomArr[i * 5 + 3] = Number.isFinite(mass) && mass > 0 ? mass : d.mass_amu;
    atomArr[i * 5 + 4] = Number.isFinite(bMin) && bMin > 0 ? bMin : d.b_min;
  }

  if (nSteps > 0 && isValidWasmExports(wasmExports) && typeof wasmExports.wasm_synthesize_voigt_12ions === "function") {
    const sampF32 = toFloat32View(samples, nSteps * numFields);
    const vlosF32 = toFloat32View(vlos, nSteps);
    const tempF32 = toFloat32View(temp, nSteps);
    const totalFloats =
      sampF32.length +
      vlosF32.length +
      tempF32.length +
      atomArr.length +
      (wantTau ? numIons * nGrid : 0) +
      numIons * nGrid + // flux
      numIons + // logN
      numIons * 15 + // comps
      numIons; // ncomps
    const totalBytes = totalFloats * 4 + 256;
    const base = wasmExports.wasm_alloc(totalBytes);
    if (Number.isInteger(base) && base > 0) {
      try {
        let off = align4(base);
        const sampP = off; off = align4(off + sampF32.byteLength);
        const vlosP = off; off = align4(off + vlosF32.byteLength);
        const tempP = off; off = align4(off + tempF32.byteLength);
        const atomP = off; off = align4(off + atomArr.byteLength);
        const tauP  = wantTau ? off : 0;
        if (wantTau) off = align4(off + numIons * nGrid * 4);
        const fluxP = off; off = align4(off + numIons * nGrid * 4);
        const lognP = off; off = align4(off + numIons * 4);
        const compP = off; off = align4(off + numIons * 15 * 4);
        const ncmpP = off; off = align4(off + numIons * 4);

        const mem = wasmExports.memory.buffer;
        if (isValidWasmRange(mem, base, off - base)) {
          new Float32Array(mem, sampP, sampF32.length).set(sampF32);
          new Float32Array(mem, vlosP, vlosF32.length).set(vlosF32);
          new Float32Array(mem, tempP, tempF32.length).set(tempF32);
          new Float32Array(mem, atomP, atomArr.length).set(atomArr);

          wasmExports.wasm_synthesize_voigt_12ions(
            sampP, vlosP, tempP, nSteps, dlCm, atomP,
            u0, du, nGrid,
            tauP, fluxP, lognP, compP, ncmpP
          );

          const memAfter = wasmExports.memory.buffer;
          if (
            (!wantTau || isValidWasmRange(memAfter, tauP, numIons * nGrid * 4)) &&
            isValidWasmRange(memAfter, fluxP, numIons * nGrid * 4) &&
            isValidWasmRange(memAfter, lognP, numIons * 4) &&
            isValidWasmRange(memAfter, compP, numIons * 15 * 4) &&
            isValidWasmRange(memAfter, ncmpP, numIons * 4)
          ) {
            const fluxAll = new Float32Array(memAfter, fluxP, numIons * nGrid);
            const tauAll = wantTau ? new Float32Array(memAfter, tauP, numIons * nGrid) : null;
            const lognAll = new Float32Array(memAfter, lognP, numIons);
            const compAll = new Float32Array(memAfter, compP, numIons * 15);
            const ncmpAll = new Uint32Array(memAfter, ncmpP, numIons);

            const lines = {}, logNMap = {}, compRows = {}, aodMap = {}, tauByIon = {};
            for (let i = 0; i < numIons; i++) {
              const k = WASM_ION_KEYS[i];
              if (!regKeys.includes(k)) continue;
              const rest = atomArr[i * 5];
              const flux32 = new Float32Array(fluxAll.subarray(i * nGrid, (i + 1) * nGrid));
              lines[k] = {n: nGrid, u0, du, rest, flux: flux32};
              if (tauAll) {
                tauByIon[k] = new Float32Array(tauAll.subarray(i * nGrid, (i + 1) * nGrid));
              }
              const logN = Number.isFinite(lognAll[i]) ? Math.round(lognAll[i] * 100) / 100 : 10.0;
              logNMap[k] = logN;
              const nc = Math.min(5, ncmpAll[i]);
              const seeds = [];
              for (let s = 0; s < nc; s++) {
                const sv = compAll[i * 15 + s * 3];
                const sl = compAll[i * 15 + s * 3 + 1];
                const sb = compAll[i * 15 + s * 3 + 2];
                if (Number.isFinite(sv) && Number.isFinite(sl) && Number.isFinite(sb) && sb > 0) {
                  seeds.push([sv, sl, sb]);
                }
              }
              compRows[k] = seeds.map(s => [
                Math.round(s[0] * 10) / 10, 1.0,
                Math.round(s[1] * 100) / 100, 0.08,
                Math.round(s[2] * 10) / 10, 1.5,
                0, 0, null
              ]);
              if (seeds.length) {
                let minV = Infinity, maxV = -Infinity;
                for (const s of seeds) {
                  minV = Math.min(minV, s[0] - 2.5 * s[2]);
                  maxV = Math.max(maxV, s[0] + 2.5 * s[2]);
                }
                const vlo = Math.max(-1480, Math.floor(minV) - 15);
                const vhi = Math.min(1480, Math.ceil(maxV) + 15);
                aodMap[k] = [logN, [[0, vlo, vhi, logN, 0]]];
              } else {
                aodMap[k] = [null, []];
              }
            }
            return {lines, logNMap, compRows, aodMap, tauByIon, usedWasm: true, ms: nowMs() - t0};
          }
        }
      } finally {
        safeFree(base, totalBytes);
      }
    }
  }

  // Pure-JS fallback using voigtHumlicekJs
  const lines = {}, logNMap = {}, compRows = {}, aodMap = {}, tauByIon = {};
  for (let i = 0; i < numIons; i++) {
    const k = WASM_ION_KEYS[i];
    if (!regKeys.includes(k)) continue;
    const lam0 = atomArr[i * 5], fOsc = atomArr[i * 5 + 1], gamma = atomArr[i * 5 + 2];
    const mass = atomArr[i * 5 + 3], bMin = atomArr[i * 5 + 4];
    const byV = new Map();
    let totN = 0;
    const fieldIdx = 3 + i;
    for (let s = 0; s < nSteps; s++) {
      const lgN = samples[s * numFields + fieldIdx];
      if (!Number.isFinite(lgN)) continue;
      const dN = (10 ** lgN) * dlCm;
      if (!Number.isFinite(dN) || !(dN > 0)) continue;
      const vs = vlos[s];
      if (!Number.isFinite(vs)) continue;
      const ts = temp[s];
      const thermal = Number.isFinite(ts) && ts > 0 ? 0.016629 * ts / mass : 0;
      const b2 = Math.max(bMin * bMin, thermal + 64);
      if (!Number.isFinite(b2) || !(b2 > 0)) continue;
      totN += dN;
      const vb = Math.round(vs / 2) * 2;
      const cur = byV.get(vb);
      if (cur) { cur.vN += vs * dN; cur.b2N += b2 * dN; cur.N += dN; }
      else byV.set(vb, {vN: vs * dN, b2N: b2 * dN, N: dN});
    }
    const vComps = [];
    for (const c of byV.values()) {
      if (c.N > 1e8 && Number.isFinite(c.N)) {
        const vc = c.vN / c.N;
        const bc = Math.min(180, Math.sqrt(Math.max(0, c.b2N / c.N)));
        if (Number.isFinite(vc) && Number.isFinite(bc) && bc > 0) {
          vComps.push([vc, Math.log10(c.N), bc, c.N]);
        }
      }
    }
    const lamCm = lam0 * 1e-8;
    const kTau = SIGMA0 * fOsc * lamCm / (SQPI * 1e5);
    const a0 = gamma * lamCm / (4 * Math.PI * 1e5);
    const tau = new Float32Array(nGrid);
    for (const c of vComps) {
      const vc = c[0], b = c[2], Nc = c[3];
      const ib = 1 / b, ampIb = kTau * Nc * ib, a = a0 * ib;
      if (!Number.isFinite(ampIb) || !Number.isFinite(a) || a < 0) continue;
      const wingC = ampIb * a * ISQPI;
      const xWing = wingC > 1e-8 * 225 ? Math.min(10000, Math.sqrt(wingC * 1e8)) : 15;
      const i0 = Math.max(0, Math.floor((vc - xWing * b - u0) / du));
      const i1 = Math.min(nGrid - 1, Math.ceil((vc + xWing * b - u0) / du));
      for (let j = i0; j <= i1; j++) {
        const v = u0 + j * du;
        tau[j] += ampIb * voigtHumlicekJs((v - vc) * ib, a);
      }
    }
    const flux = new Float64Array(nGrid);
    for (let j = 0; j < nGrid; j++) flux[j] = Number.isFinite(tau[j]) ? Math.exp(-tau[j]) : 0;
    if (wantTau) tauByIon[k] = tau;
    lines[k] = {n: nGrid, u0, du, rest: lam0, flux};
    const logN = Number.isFinite(totN) && totN > 0 ? Math.round(Math.log10(totN) * 100) / 100 : 10.0;
    logNMap[k] = logN;
    const sortedC = vComps.slice().sort((a, b) => b[1] - a[1]);
    const seeds = [];
    for (const c of sortedC) {
      if (c[1] < 11.2) continue;
      const hit = seeds.find(s => Math.abs(s[0] - c[0]) < Math.max(18, 1.2 * s[2]));
      if (hit) {
        const n1 = 10 ** hit[1], n2 = 10 ** c[1], ns = n1 + n2;
        if (Number.isFinite(ns) && ns > 0) {
          hit[0] = (hit[0] * n1 + c[0] * n2) / ns;
          hit[1] = Math.log10(ns);
          hit[2] = Math.min(180, Math.sqrt((hit[2] * hit[2] * n1 + c[2] * c[2] * n2) / ns));
        }
      } else if (seeds.length < 5) seeds.push([c[0], c[1], c[2]]);
    }
    seeds.sort((a, b) => a[0] - b[0]);
    compRows[k] = seeds.map(s => [
      Math.round(s[0] * 10) / 10, 1.0,
      Math.round(s[1] * 100) / 100, 0.08,
      Math.round(s[2] * 10) / 10, 1.5,
      0, 0, null
    ]);
    if (seeds.length) {
      let minV = Infinity, maxV = -Infinity;
      for (const s of seeds) {
        minV = Math.min(minV, s[0] - 2.5 * s[2]);
        maxV = Math.max(maxV, s[0] + 2.5 * s[2]);
      }
      const vlo = Math.max(-1480, Math.floor(minV) - 15);
      const vhi = Math.min(1480, Math.ceil(maxV) + 15);
      aodMap[k] = [logN, [[0, vlo, vhi, logN, 0]]];
    } else aodMap[k] = [null, []];
  }
  return {lines, logNMap, compRows, aodMap, tauByIon, usedWasm: false, ms: nowMs() - t0};
}

// -----------------------------------------------------------------------------
// 3. wasm_decode_lut_volume
// Fast SIMD128 LUT dequantization for 3D volume slices.
// Supports:
// - Raw pointer invocation: wasm_decode_lut_volume(qPtr, len, vmin, vmax, mode, lutRgbaPtr, outPtr)
// - High-level TypedArray invocation: wasm_decode_lut_volume(q, vmin, vmax, {mode = 0, lutRgba = null})
// -----------------------------------------------------------------------------
export function wasm_decode_lut_volume(...args) {
  if (typeof args[0] === "number") {
    return isValidWasmExports(wasmExports) && typeof wasmExports.wasm_decode_lut_volume === "function"
      ? wasmExports.wasm_decode_lut_volume(...args)
      : 0;
  }
  const [q, rawVmin = 0, rawVmax = 1, rawOpts = {}] = args;
  if (!(q instanceof Uint8Array)) throw new Error("wasm_decode_lut_volume: expected Uint8Array");
  const opts = isObj(rawOpts) ? rawOpts : {};
  const vmin = Number.isFinite(rawVmin) ? rawVmin : 0;
  const vmax = Number.isFinite(rawVmax) ? rawVmax : 1;
  const len = q.length;
  const mode = Number.isInteger(opts.mode) ? opts.mode : 0;
  const lutRgba = opts.lutRgba || null;
  const hasLut = !!(mode === 2 && lutRgba && ArrayBuffer.isView(lutRgba) && lutRgba.byteLength >= 1024);
  const effMode = mode === 2 && !hasLut ? 0 : mode;

  if (len === 0) {
    return effMode === 2 ? new Uint8Array(0) : new Float32Array(0);
  }

  if (isValidWasmExports(wasmExports) && typeof wasmExports.wasm_decode_lut_volume === "function") {
    const lutBytes = hasLut ? 1024 : 0;
    const totalBytes = len + lutBytes + len * 4 + 64;
    const base = wasmExports.wasm_alloc(totalBytes);
    if (Number.isInteger(base) && base > 0) {
      try {
        let off = align4(base);
        const qP = off; off = align4(off + len);
        const lutP = lutBytes ? off : 0;
        if (lutBytes) off = align4(off + lutBytes);
        const outP = off;
        const endOff = outP + len * 4;

        const mem = wasmExports.memory.buffer;
        if (isValidWasmRange(mem, base, endOff - base)) {
          new Uint8Array(mem, qP, len).set(q);
          if (lutBytes) {
            new Uint8Array(mem, lutP, 1024).set(
              lutRgba instanceof Uint8Array
                ? lutRgba.subarray(0, 1024)
                : new Uint8Array(lutRgba.buffer, lutRgba.byteOffset, 1024)
            );
          }

          wasmExports.wasm_decode_lut_volume(qP, len, vmin, vmax, effMode, lutP, outP);
          const memAfter = wasmExports.memory.buffer;
          if (isValidWasmRange(memAfter, outP, len * 4)) {
            if (effMode === 2) {
              return new Uint8Array(memAfter, outP, len * 4).slice();
            }
            return new Float32Array(memAfter, outP, len).slice();
          }
        }
      } finally {
        safeFree(base, totalBytes);
      }
    }
  }

  // Pure-JS LUT fallback
  if (effMode === 2 && hasLut) {
    let src32;
    if (lutRgba.byteOffset % 4 === 0) {
      src32 = new Uint32Array(lutRgba.buffer, lutRgba.byteOffset, 256);
    } else {
      const aligned = new Uint8Array(1024);
      aligned.set(new Uint8Array(lutRgba.buffer, lutRgba.byteOffset, 1024));
      src32 = new Uint32Array(aligned.buffer);
    }
    const out8 = new Uint8Array(len * 4);
    const out32 = new Uint32Array(out8.buffer);
    for (let i = 0; i < len; i++) out32[i] = src32[q[i]];
    return out8;
  }
  const lut = new Float32Array(256);
  const span = vmax - vmin;
  const s = Number.isFinite(span) ? span / 254.0 : 0;
  if (effMode === 1) {
    lut[0] = 0.0;
    for (let i = 1; i < 256; i++) {
      const v = 10 ** (vmin + (i - 1) * s);
      lut[i] = Number.isFinite(v) ? v : 0.0;
    }
  } else {
    lut[0] = NaN;
    for (let i = 1; i < 256; i++) lut[i] = vmin + (i - 1) * s;
  }
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) out[i] = lut[q[i]];
  return out;
}

// Fast SIMD velocity packer wrapper (qx, qy, qz -> 4*N RGBA8 Uint8Array)
export function wasm_pack_velocity(qx, qy, qz) {
  if (!isArrayLike(qx) || !isArrayLike(qy) || !isArrayLike(qz)) {
    throw new Error("packVelocity: expected component cubes");
  }
  const N = qx.length;
  if (qy.length !== N || qz.length !== N) {
    throw new Error("packVelocity: the component cubes differ in size");
  }
  if (
    isValidWasmExports(wasmExports) &&
    typeof wasmExports.wasm_pack_velocity === "function" &&
    qx instanceof Uint8Array &&
    qy instanceof Uint8Array &&
    qz instanceof Uint8Array &&
    N > 0
  ) {
    const totalBytes = N * 7 + 64;
    const base = wasmExports.wasm_alloc(totalBytes);
    if (Number.isInteger(base) && base > 0) {
      try {
        let off = align4(base);
        const px = off; off = align4(off + N);
        const py = off; off = align4(off + N);
        const pz = off; off = align4(off + N);
        const po = off;
        const endOff = po + 4 * N;
        const mem = wasmExports.memory.buffer;
        if (isValidWasmRange(mem, base, endOff - base)) {
          new Uint8Array(mem, px, N).set(qx);
          new Uint8Array(mem, py, N).set(qy);
          new Uint8Array(mem, pz, N).set(qz);
          wasmExports.wasm_pack_velocity(px, py, pz, N, po);
          const memAfter = wasmExports.memory.buffer;
          if (isValidWasmRange(memAfter, po, 4 * N)) {
            return new Uint8Array(memAfter, po, 4 * N).slice();
          }
        }
      } finally {
        safeFree(base, totalBytes);
      }
    }
  }
  const out = new Uint8Array(4 * N);
  for (let i = 0, o = 0; i < N; i++, o += 4) {
    const a = qx[i], b = qy[i], c = qz[i];
    if (a === 0 || b === 0 || c === 0) {
      out[o] = out[o + 1] = out[o + 2] = 128;
      out[o + 3] = 0;
    } else {
      out[o] = a;
      out[o + 1] = b;
      out[o + 2] = c;
      out[o + 3] = 255;
    }
  }
  return out;
}
