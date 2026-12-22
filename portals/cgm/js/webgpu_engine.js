/**
 * Optional WebGPU Compute-Shader 3D Volume Raymarcher & Transfer-Function Histogram Engine.
 *
 * Progressive enhancement for browsers exposing `navigator.gpu`:
 * - WGSL compute shader (`@compute @workgroup_size(8, 8)`) raymarching either:
 *   1. A 2-level Sparse Voxel Octree (SVO) brick-map atlas (`svoPageTable` + `svoBrickMeta` +
 *      packed `(B+2)^3` ghost-apron `svoAtlasTex`) with O(1) empty page-table cell skipping, or
 *   2. A dense 3D `r8unorm` volume texture with 1-level 8^3 `macroTex` empty-space skipping
 *      (clean fallback when SVO bricks are unavailable or disabled).
 * - Live 64-bin transfer-function histogram compute pass (`@compute @workgroup_size(64)`)
 *   using workgroup-shared `var<workgroup> localHist: array<atomic<u32>, 64>` two-stage
 *   reduction with reusable GPU staging buffers (zero per-upload buffer allocation).
 * - A fallback (software) adapter is refused before a device is requested: it is slow and its device gets lost.
 * - Transparent WebGL2 fallback when `navigator.gpu` is unavailable, when shader or pipeline creation
 *   fails validation (error scope in `create()`), and after any uncaptured GPU error.
 */

import { macroMax } from "../../shared/js/raymarch.js";

export const WEBGPU_HISTOGRAM_BINS = 64;
export const SVO_EMPTY_SLOT = 0xffffffff;

/**
 * Non-throwing feature probe for WebGPU availability.
 */
export function isWebGpuAvailable() {
  try {
    return typeof navigator !== "undefined" && Boolean(navigator.gpu && typeof navigator.gpu.requestAdapter === "function");
  } catch {
    return false;
  }
}

/** True for the browser's software adapter. Newer browsers put the flag on `adapter.info`, older ones on the adapter. */
export function isFallbackAdapter(adapter) {
  return Boolean(adapter?.info?.isFallbackAdapter || adapter?.isFallbackAdapter);
}

/**
 * What WebGPU is on this page: API present, secure context, adapter name and fallback flag. Never throws.
 * `adapter` is null when the browser gives none.
 */
export async function probeWebGpu() {
  const facts = {
    api: isWebGpuAvailable(),
    secureContext: globalThis.isSecureContext === true,
    adapter: null,
    fallback: false,
  };
  if (!facts.api) return facts;
  try {
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
    if (adapter) {
      const info = adapter.info || {};
      facts.adapter = [info.vendor, info.architecture].filter(Boolean).join(" ") || info.description || info.device || "unnamed";
      facts.fallback = isFallbackAdapter(adapter);
    }
  } catch {
    // no adapter
  }
  return facts;
}

export const RAYMARCH_COMPUTE_WGSL = /* wgsl */ `
struct RayUniforms {
  camPos      : vec4<f32>,   // xyz = camera position in [-1, 1]^3 box coords, w = fovRad
  camForward  : vec4<f32>,   // xyz = forward unit vector, w = aspect
  camRight    : vec4<f32>,   // xyz = right unit vector, w = densityGain
  camUp       : vec4<f32>,   // xyz = up unit vector, w = floorVal
  tfParams    : vec4<f32>,   // x = gamma, y = steps, z = exposure, w = bgLuma
  outSize     : vec4<u32>,   // x = width, y = height, z = volN, w = accelMode (0=dense, 1=macro, 2=svo)
  svoParams   : vec4<u32>,   // x = pageTableDim, y = logicalBrickDim (B), z = paddedBrickDim (B+2), w = brickCount
};

struct SvoBrickMeta {
  domainMinExtent  : vec4<f32>, // xyz = min corner in [0, 1]^3 domain UVW, w = extent (half_size / domain_half)
  atlasOriginScale : vec4<f32>, // xyz = atlas slot origin in texels, w = beerLambertStepScale
};

const SVO_EMPTY_SLOT : u32 = 0xffffffffu;

@group(0) @binding(0) var<uniform> u : RayUniforms;
@group(0) @binding(1) var volTex : texture_3d<f32>;
@group(0) @binding(2) var volSampler : sampler;
@group(0) @binding(3) var<storage, read> lutBuf : array<vec4<f32>, 256>;
@group(0) @binding(4) var hdrOut : texture_storage_2d<rgba16float, write>;
@group(0) @binding(5) var macroTex : texture_3d<f32>;
@group(0) @binding(6) var svoAtlasTex : texture_3d<f32>;
@group(0) @binding(7) var<storage, read> svoPageTable : array<u32>;
@group(0) @binding(8) var<storage, read> svoBrickMeta : array<SvoBrickMeta>;

fn intersectBox(ro : vec3<f32>, rd : vec3<f32>) -> vec2<f32> {
  let invD = 1.0 / select(rd, vec3<f32>(1e-6), abs(rd) < vec3<f32>(1e-6));
  let t0 = (-vec3<f32>(1.0) - ro) * invD;
  let t1 = ( vec3<f32>(1.0) - ro) * invD;
  let tmin = min(t0, t1);
  let tmax = max(t0, t1);
  let tNear = max(max(tmin.x, tmin.y), tmin.z);
  let tFar  = min(min(tmax.x, tmax.y), tmax.z);
  return vec2<f32>(max(tNear, 0.0), tFar);
}

fn cellExitT(ro : vec3<f32>, rd : vec3<f32>, lo : vec3<f32>, hi : vec3<f32>) -> f32 {
  let invD = 1.0 / select(rd, vec3<f32>(1e-6), abs(rd) < vec3<f32>(1e-6));
  let ta = (lo - ro) * invD;
  let tb = (hi - ro) * invD;
  return min(min(max(ta.x, tb.x), max(ta.y, tb.y)), max(ta.z, tb.z));
}

fn sampleLut(v : f32) -> vec4<f32> {
  let f = clamp(v, 0.0, 1.0) * 255.0;
  let i0 = u32(floor(f));
  let i1 = min(i0 + 1u, 255u);
  let t = fract(f);
  return mix(lutBuf[i0], lutBuf[i1], t);
}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  if (gid.x >= u.outSize.x || gid.y >= u.outSize.y) {
    return;
  }

  let uv = (vec2<f32>(f32(gid.x) + 0.5, f32(gid.y) + 0.5) / vec2<f32>(f32(u.outSize.x), f32(u.outSize.y))) * 2.0 - 1.0;
  let tanHalfFov = tan(0.5 * u.camPos.w);
  let rdRaw =
    u.camForward.xyz +
    u.camRight.xyz * (uv.x * u.camForward.w * tanHalfFov) -
    u.camUp.xyz * (uv.y * tanHalfFov);
  let rdLen = length(rdRaw);
  let rd = select(vec3<f32>(0.0, 0.0, -1.0), rdRaw / rdLen, rdLen > 1e-8);
  let ro = u.camPos.xyz;

  let hit = intersectBox(ro, rd);
  var accum = vec3<f32>(0.0);
  var trans = 1.0;

  if (hit.y > hit.x) {
    let steps = max(16.0, u.tfParams.y);
    let dt = (hit.y - hit.x) / steps;
    let densityGain = u.camRight.w;
    let floorVal = u.camUp.w;
    let gammaVal = max(0.15, u.tfParams.x);

    // a sample adds light only above this raw value (raw > 0.002 and normV > 0.001 below)
    let rawMin = max(0.002, floorVal + 0.001 * max(0.02, 1.0 - floorVal));
    let volDims = vec3<f32>(textureDimensions(volTex));
    let macDims = vec3<i32>(textureDimensions(macroTex));
    let atlasDims = vec3<f32>(textureDimensions(svoAtlasTex));
    let ptDim = max(1u, u.svoParams.x);
    let ptDimF = f32(ptDim);
    let ptDimI = i32(ptDim);
    let logicalBrickF = f32(max(1u, u.svoParams.y));
    let brickCount = u.svoParams.w;
    let accelMode = u.outSize.w;
    let maxSteps = u32(steps);

    for (var s : u32 = 0u; s < maxSteps; s = s + 1u) {
      if (trans < 0.008) {
        break;
      }
      let t = hit.x + (f32(s) + 0.5) * dt;
      let p = ro + rd * t;
      let uvw = p * 0.5 + 0.5;
      var raw = 0.0;

      if (accelMode == 2u) {
        // 2-level SVO brick-map traversal: page-table lookup -> empty-cell skip or (B+2)^3 ghost-apron atlas sample
        let cell = clamp(vec3<i32>(floor(uvw * ptDimF)), vec3<i32>(0), vec3<i32>(ptDimI - 1));
        let ptIdx = u32(cell.z) * ptDim * ptDim + u32(cell.y) * ptDim + u32(cell.x);
        let slot = svoPageTable[ptIdx];
        if (slot == SVO_EMPTY_SLOT || slot >= brickCount) {
          let cellWidth = 2.0 / ptDimF;
          let lo = vec3<f32>(cell) * cellWidth - 1.0;
          let hi = lo + vec3<f32>(cellWidth);
          let tExit = cellExitT(ro, rd, lo, hi);
          s = max(s, u32(max(floor((tExit - hit.x) / dt - 0.5), 0.0)));
          continue;
        }
        // named brick, not meta: meta is a WGSL reserved word (WGSL section 16.2) and fails shader creation
        let brick = svoBrickMeta[slot];
        let localUvw = clamp((uvw - brick.domainMinExtent.xyz) / max(brick.domainMinExtent.w, 1e-6), vec3<f32>(0.0), vec3<f32>(1.0));
        // Ghost-apron offset: texel 0 and B+1 are 1-voxel aprons, so logical [0, 1] maps to [1.0, 1.0 + B]
        let atlasTexel = brick.atlasOriginScale.xyz + vec3<f32>(1.0) + localUvw * logicalBrickF;
        let atlasUvw = atlasTexel / atlasDims;
        raw = textureSampleLevel(svoAtlasTex, volSampler, atlasUvw, 0.0).r;
      } else {
        if (accelMode == 1u) {
          // empty-space skipping: the 8^3-texel macrocell around p holds the dilated max (macroMax); if even that, rounded up
          // one code, adds no light, jump to the last sample before the ray leaves the cell (same sample grid)
          let c = clamp(vec3<i32>(floor(uvw * volDims / 8.0)), vec3<i32>(0), macDims - vec3<i32>(1));
          let mMax = textureLoad(macroTex, c, 0).r;
          if (mMax == 0.0 || mMax + 1.0 / 255.0 <= rawMin) {   // a max of 0 never passes raw > 0.002
            let lo = vec3<f32>(c) * 16.0 / volDims - 1.0;
            let hi = lo + 16.0 / volDims;
            let tExit = cellExitT(ro, rd, lo, hi);
            s = max(s, u32(max(floor((tExit - hit.x) / dt - 0.5), 0.0)));
            continue;
          }
        }
        raw = textureSampleLevel(volTex, volSampler, uvw, 0.0).r;
      }

      if (raw > 0.002) {
        let normV = clamp((raw - floorVal) / max(0.02, 1.0 - floorVal), 0.0, 1.0);
        if (normV > 0.001) {
          let shaped = pow(normV, gammaVal);
          let c = sampleLut(shaped);
          let alpha = 1.0 - exp(-shaped * densityGain * dt * 3.2);
          accum = accum + trans * c.rgb * (alpha * (0.65 + 1.35 * shaped));
          trans = trans * (1.0 - alpha);
        }
      }
    }
  }

  let bg = vec3<f32>(u.tfParams.w);
  let hdrRgb = accum * u.tfParams.z + bg * trans;
  textureStore(hdrOut, vec2<i32>(gid.xy), vec4<f32>(hdrRgb, 1.0));
}
`;

export const HISTOGRAM_COMPUTE_WGSL = /* wgsl */ `
@group(0) @binding(0) var<storage, read> volumePacked : array<u32>;
@group(0) @binding(1) var<storage, read_write> histBins : array<atomic<u32>, 64>;

var<workgroup> localHist : array<atomic<u32>, 64>;

@compute @workgroup_size(64, 1, 1)
fn main(
  @builtin(global_invocation_id) gid : vec3<u32>,
  @builtin(local_invocation_index) lid : u32,
  @builtin(num_workgroups) numWg : vec3<u32>,
) {
  // Stage 1: cooperatively clear 64-bin workgroup-shared histogram
  atomicStore(&localHist[lid], 0u);
  workgroupBarrier();

  // Stage 2: grid-stride loop over packed u32 words (4 u8 voxels per word)
  // Keeps X dispatch strictly <= maxComputeWorkgroupsPerDimension (65,535) even for 256^3+ volumes.
  let nWords = arrayLength(&volumePacked);
  let stride = max(1u, numWg.x) * 64u;
  var idx = gid.x;
  while (idx < nWords) {
    let word = volumePacked[idx];
    let b0 =  word         & 0xffu;
    let b1 = (word >>  8u) & 0xffu;
    let b2 = (word >> 16u) & 0xffu;
    let b3 = (word >> 24u) & 0xffu;

    if (b0 > 0u) { atomicAdd(&localHist[b0 >> 2u], 1u); }
    if (b1 > 0u) { atomicAdd(&localHist[b1 >> 2u], 1u); }
    if (b2 > 0u) { atomicAdd(&localHist[b2 >> 2u], 1u); }
    if (b3 > 0u) { atomicAdd(&localHist[b3 >> 2u], 1u); }
    idx = idx + stride;
  }

  workgroupBarrier();

  // Stage 3: 64-thread global merge (at most 1 global atomic per non-zero bin per workgroup)
  let localCount = atomicLoad(&localHist[lid]);
  if (localCount > 0u) {
    atomicAdd(&histBins[lid], localCount);
  }
}
`;

export const BLIT_RENDER_WGSL = /* wgsl */ `
@group(0) @binding(0) var hdrTex : texture_2d<f32>;
@group(0) @binding(1) var hdrSampler : sampler;

struct VSOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) uv : vec2<f32>,
};

@vertex
fn vsMain(@builtin(vertex_index) vid : u32) -> VSOut {
  var positions = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>( 3.0, -1.0),
    vec2<f32>(-1.0,  3.0)
  );
  var out : VSOut;
  let p = positions[vid];
  out.pos = vec4<f32>(p, 0.0, 1.0);
  out.uv = vec2<f32>(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  return out;
}

fn acesFilm(x : vec3<f32>) -> vec3<f32> {
  let a = 2.51;
  let b = 0.03;
  let c = 2.43;
  let d = 0.59;
  let e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), vec3<f32>(0.0), vec3<f32>(1.0));
}

@fragment
fn fsMain(in : VSOut) -> @location(0) vec4<f32> {
  let hdr = textureSample(hdrTex, hdrSampler, in.uv).rgb;
  let ldr = pow(acesFilm(max(hdr, vec3<f32>(0.0))), vec3<f32>(1.0 / 2.2));
  return vec4<f32>(ldr, 1.0);
}
`;

/**
 * Exact CPU reference for the 64-bin non-empty voxel transfer-function histogram
 * (`HISTOGRAM_COMPUTE_WGSL`).
 */
export function computeHistogramCpu(u8Data) {
  const bins = new Uint32Array(WEBGPU_HISTOGRAM_BINS);
  if (!u8Data || u8Data.length === 0) return bins;
  for (let i = 0; i < u8Data.length; i++) {
    const v = u8Data[i] & 0xff;
    if (v > 0) bins[v >> 2] += 1;
  }
  return bins;
}

function finiteOrNull(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * Pack frustum-culled SVO `(B+2)^3` ghost-apron bricks into a 2-level GPU brick-map atlas:
 * - `pageTable`: `Uint32Array(pageTableDim^3)` mapping coarse domain cells to atlas brick index
 *   or `SVO_EMPTY_SLOT` (`0xffffffff`). Sorted coarse-to-fine so fine leaf bricks override coarse
 *   ancestor fallback bricks.
 * - `brickMetaF32`: `Float32Array(brickCount * 8)` storing `SvoBrickMeta` (`domainMinExtent`,
 *   `atlasOriginScale`) for each brick.
 * - `atlasData`: `Uint8Array(atlasW * atlasH * atlasD)` packed 3D brick atlas (x-fastest).
 * - `valueRange`: `[lo, hi]` shared by every packed code when all bricks carry `min_val`/`max_val`
 *   (codes re-encoded from each brick's own range), else `null` (codes packed as received).
 * - `histogram`: `Float64Array(64)` of non-empty code bins, counting each page-table cell only from the
 *   brick the raymarcher samples there (finest wins) and weighting voxels by volume in finest-voxel units.
 *
 * Returns `null` when no valid brick payloads with `quantized_u8` are provided.
 */
export function buildSvoBrickAtlas(bricks, opts = {}) {
  if (!Array.isArray(bricks) || bricks.length === 0) return null;

  const maxTexDim3d = Math.max(32, Math.floor(opts.maxTexDim3d || 256));
  const rawCenter =
    Array.isArray(opts.domainCenterKpc) && opts.domainCenterKpc.length === 3
      ? opts.domainCenterKpc
      : [0, 0, 0];
  const dcx = Number.isFinite(Number(rawCenter[0])) ? Number(rawCenter[0]) : 0;
  const dcy = Number.isFinite(Number(rawCenter[1])) ? Number(rawCenter[1]) : 0;
  const dcz = Number.isFinite(Number(rawCenter[2])) ? Number(rawCenter[2]) : 0;
  const valid = [];
  let inferredDomainHalf = 0;
  let maxDepth = 0;
  let logicalDim = 0;
  let paddedDim = 0;

  for (const b of bricks) {
    if (!b || !Array.isArray(b.center_kpc) || b.center_kpc.length !== 3) continue;
    const rawVox = b.quantized_u8;
    if (!rawVox || typeof rawVox.length !== "number" || rawVox.length === 0) continue;
    const pDim = Math.max(3, Number(b.padded_dim) || Math.round(Math.cbrt(rawVox.length)));
    const lDim = Math.max(1, Number(b.logical_dim) || (pDim - 2));
    if (pDim !== lDim + 2 || rawVox.length < pDim * pDim * pDim) continue;
    if (paddedDim === 0) {
      paddedDim = pDim;
      logicalDim = lDim;
    } else if (pDim !== paddedDim || lDim !== logicalDim) {
      // Keep uniform brick dimensions within a single 3D atlas
      continue;
    }
    const halfSize = Number(b.half_size_kpc);
    if (!Number.isFinite(halfSize) || halfSize <= 0) continue;
    const cx = Number(b.center_kpc[0]) || 0;
    const cy = Number(b.center_kpc[1]) || 0;
    const cz = Number(b.center_kpc[2]) || 0;
    inferredDomainHalf = Math.max(
      inferredDomainHalf,
      Math.abs(cx - dcx) + halfSize,
      Math.abs(cy - dcy) + halfSize,
      Math.abs(cz - dcz) + halfSize,
    );
    const depth = Math.max(0, Math.min(5, Math.floor(Number(b.depth) || 0)));
    if (depth > maxDepth) maxDepth = depth;
    valid.push({
      depth,
      cx,
      cy,
      cz,
      halfSize,
      minVal: finiteOrNull(b.min_val),
      maxVal: finiteOrNull(b.max_val),
      stepScale: Number.isFinite(Number(b.beer_lambert_step_scale))
        ? Math.max(0.25, Math.min(4.0, Number(b.beer_lambert_step_scale)))
        : 1.0,
      voxels: rawVox,
    });
  }

  if (valid.length === 0) return null;

  // Optionally exclude the global depth-0 root brick whenever finer bricks are present so it does not
  // stamp 100% of pageTable (defeating empty-space skipping in WGSL and stretching valueRange).
  const hasFinerBricks = valid.some((b) => b.depth > 0);
  const activeBricks =
    opts.excludeRootFallback && hasFinerBricks
      ? valid.filter((b) => b.depth > 0)
      : valid;

  // Sort coarse-to-fine so fine leaf bricks override coarse ancestor fallback bricks in the page table
  activeBricks.sort((a, b) => a.depth - b.depth);

  const maxSlotsPerAxis = Math.max(1, Math.floor(maxTexDim3d / paddedDim));
  const maxAtlasBricks = maxSlotsPerAxis * maxSlotsPerAxis * maxSlotsPerAxis;
  const selected =
    activeBricks.length > maxAtlasBricks
      ? activeBricks.slice(activeBricks.length - maxAtlasBricks)
      : activeBricks;
  const brickCount = selected.length;

  const domainHalfSizeKpc =
    Number.isFinite(Number(opts.domainHalfSizeKpc)) && Number(opts.domainHalfSizeKpc) > 0
      ? Number(opts.domainHalfSizeKpc)
      : Math.max(1e-3, inferredDomainHalf);

  const requestedPtDim = Number(opts.pageTableDim);
  const pageTableDim =
    Number.isFinite(requestedPtDim) && requestedPtDim >= 1
      ? Math.min(32, Math.max(1, Math.floor(requestedPtDim)))
      : Math.min(32, Math.max(1, 1 << maxDepth));

  const slotsX = Math.min(maxSlotsPerAxis, Math.max(1, Math.ceil(Math.cbrt(brickCount))));
  const slotsY = Math.min(maxSlotsPerAxis, Math.max(1, Math.ceil(Math.sqrt(brickCount / slotsX))));
  const slotsZ = Math.min(maxSlotsPerAxis, Math.max(1, Math.ceil(brickCount / (slotsX * slotsY))));

  const atlasW = slotsX * paddedDim;
  const atlasH = slotsY * paddedDim;
  const atlasD = slotsZ * paddedDim;
  const atlasData = new Uint8Array(atlasW * atlasH * atlasD);
  const brickMetaF32 = new Float32Array(brickCount * 8);
  const pageTable = new Uint32Array(pageTableDim * pageTableDim * pageTableDim);
  pageTable.fill(SVO_EMPTY_SLOT);

  // Server bricks are quantized each to its own [min_val, max_val] (volume.rs quantize_log10_raymarch):
  // 0 = empty, q in 1..255 decodes to lo + (q - 1) (hi - lo) / 254. Re-encode every brick on the union
  // range so one code is one value across the atlas. Velocity views use a symmetric cap instead; WebGPU
  // is gated off for them (view3d_rules.js), so only the log10 scalar decode is needed here.
  let valueRange = null;
  if (selected.every((b) => b.minVal !== null && b.maxVal !== null)) {
    let lo = Infinity;
    let hi = -Infinity;
    for (const b of selected) {
      lo = Math.min(lo, b.minVal);
      hi = Math.max(hi, b.maxVal);
    }
    valueRange = [lo, hi];
  }
  const recode = new Uint8Array(256);

  const invDomainSpan = 1.0 / (2.0 * domainHalfSizeKpc);

  for (let i = 0; i < brickCount; i++) {
    const b = selected[i];
    const sx = i % slotsX;
    const sy = Math.floor(i / slotsX) % slotsY;
    const sz = Math.floor(i / (slotsX * slotsY));
    const ox = sx * paddedDim;
    const oy = sy * paddedDim;
    const oz = sz * paddedDim;

    const minU = (b.cx - dcx - b.halfSize) * invDomainSpan + 0.5;
    const minV = (b.cy - dcy - b.halfSize) * invDomainSpan + 0.5;
    const minW = (b.cz - dcz - b.halfSize) * invDomainSpan + 0.5;
    const extent = b.halfSize / domainHalfSizeKpc;

    const mOff = i * 8;
    brickMetaF32[mOff + 0] = minU;
    brickMetaF32[mOff + 1] = minV;
    brickMetaF32[mOff + 2] = minW;
    brickMetaF32[mOff + 3] = extent;
    brickMetaF32[mOff + 4] = ox;
    brickMetaF32[mOff + 5] = oy;
    brickMetaF32[mOff + 6] = oz;
    brickMetaF32[mOff + 7] = b.stepScale;

    for (let q = 0; q < 256; q++) recode[q] = q;
    if (valueRange) {
      const span = Math.max(b.maxVal - b.minVal, 1e-6);
      const inv = 1 / Math.max(valueRange[1] - valueRange[0], 1e-6);
      for (let q = 1; q < 256; q++) {
        const v = b.minVal + ((q - 1) * span) / 254;
        recode[q] = 1 + Math.round(Math.min(1, Math.max(0, (v - valueRange[0]) * inv)) * 254);
      }
    }

    // Copy (B+2)^3 ghost-apron brick into 3D atlas slot (x-fastest), aprons re-encoded too
    const src = b.voxels;
    for (let z = 0; z < paddedDim; z++) {
      const dstZ = (oz + z) * atlasH;
      const srcZ = z * paddedDim;
      for (let y = 0; y < paddedDim; y++) {
        const dstRow = (dstZ + oy + y) * atlasW + ox;
        const srcRow = (srcZ + y) * paddedDim;
        for (let x = 0; x < paddedDim; x++) {
          atlasData[dstRow + x] = recode[src[srcRow + x] & 0xff];
        }
      }
    }

    // Stamp covered page-table cells with this brick slot
    const x0 = Math.max(0, Math.min(pageTableDim - 1, Math.floor(minU * pageTableDim + 1e-5)));
    const y0 = Math.max(0, Math.min(pageTableDim - 1, Math.floor(minV * pageTableDim + 1e-5)));
    const z0 = Math.max(0, Math.min(pageTableDim - 1, Math.floor(minW * pageTableDim + 1e-5)));
    const x1 = Math.max(x0, Math.min(pageTableDim - 1, Math.ceil((minU + extent) * pageTableDim - 1e-5) - 1));
    const y1 = Math.max(y0, Math.min(pageTableDim - 1, Math.ceil((minV + extent) * pageTableDim - 1e-5) - 1));
    const z1 = Math.max(z0, Math.min(pageTableDim - 1, Math.ceil((minW + extent) * pageTableDim - 1e-5) - 1));

    for (let cz = z0; cz <= z1; cz++) {
      const zOff = cz * pageTableDim * pageTableDim;
      for (let cy = y0; cy <= y1; cy++) {
        const rowOff = zOff + cy * pageTableDim;
        for (let cx = x0; cx <= x1; cx++) {
          pageTable[rowOff + cx] = i;
        }
      }
    }
  }

  let occupiedCells = 0;
  for (let i = 0; i < pageTable.length; i++) {
    if (pageTable[i] !== SVO_EMPTY_SLOT) occupiedCells++;
  }

  // Histogram of what the raymarcher sees: a voxel counts only where its brick owns the page-table cell,
  // weighted by its volume relative to the finest selected voxel (overlapping ancestors are not summed).
  const histogram = new Float64Array(WEBGPU_HISTOGRAM_BINS);
  let minExtent = Infinity;
  for (let i = 0; i < brickCount; i++) minExtent = Math.min(minExtent, brickMetaF32[i * 8 + 3]);
  for (let i = 0; i < brickCount; i++) {
    const m = i * 8;
    const extent = brickMetaF32[m + 3];
    const weight = (extent / minExtent) ** 3;
    const cellIndex = (u) => {
      const c = Math.floor(u * pageTableDim);
      return c >= 0 && c < pageTableDim ? c : -1;
    };
    for (let z = 1; z <= logicalDim; z++) {
      const cz = cellIndex(brickMetaF32[m + 2] + ((z - 0.5) / logicalDim) * extent);
      if (cz < 0) continue;
      for (let y = 1; y <= logicalDim; y++) {
        const cy = cellIndex(brickMetaF32[m + 1] + ((y - 0.5) / logicalDim) * extent);
        if (cy < 0) continue;
        const rowOff = ((brickMetaF32[m + 6] + z) * atlasH + brickMetaF32[m + 5] + y) * atlasW + brickMetaF32[m + 4];
        for (let x = 1; x <= logicalDim; x++) {
          const cx = cellIndex(brickMetaF32[m] + ((x - 0.5) / logicalDim) * extent);
          if (cx < 0 || pageTable[(cz * pageTableDim + cy) * pageTableDim + cx] !== i) continue;
          const code = atlasData[rowOff + x];
          if (code > 0) histogram[code >> 2] += weight;
        }
      }
    }
  }

  return {
    pageTable,
    pageTableDim,
    brickMetaF32,
    atlasData,
    atlasDim: [atlasW, atlasH, atlasD],
    slotsDim: [slotsX, slotsY, slotsZ],
    logicalDim,
    paddedDim,
    brickCount,
    domainCenterKpc: [dcx, dcy, dcz],
    domainHalfSizeKpc,
    occupiedCellCount: occupiedCells,
    emptyCellCount: pageTable.length - occupiedCells,
    occupancyFraction: pageTable.length > 0 ? occupiedCells / pageTable.length : 0,
    valueRange,
    histogram,
  };
}

/**
 * Exact CPU mirror of the WGSL 2-level SVO page-table + `(B+2)^3` ghost-apron trilinear
 * lookup for unit testing and verification.
 */
export function sampleSvoBrickAtlasCpu(atlas, uvw) {
  if (!atlas || !atlas.pageTable || atlas.brickCount === 0) return 0;
  const ptDim = atlas.pageTableDim;
  const cx = Math.max(0, Math.min(ptDim - 1, Math.floor(uvw[0] * ptDim)));
  const cy = Math.max(0, Math.min(ptDim - 1, Math.floor(uvw[1] * ptDim)));
  const cz = Math.max(0, Math.min(ptDim - 1, Math.floor(uvw[2] * ptDim)));
  const slot = atlas.pageTable[(cz * ptDim + cy) * ptDim + cx];
  if (slot === SVO_EMPTY_SLOT || slot >= atlas.brickCount) return 0;

  const mOff = slot * 8;
  const minU = atlas.brickMetaF32[mOff + 0];
  const minV = atlas.brickMetaF32[mOff + 1];
  const minW = atlas.brickMetaF32[mOff + 2];
  const extent = Math.max(atlas.brickMetaF32[mOff + 3], 1e-6);
  const ox = atlas.brickMetaF32[mOff + 4];
  const oy = atlas.brickMetaF32[mOff + 5];
  const oz = atlas.brickMetaF32[mOff + 6];

  const lu = Math.max(0, Math.min(1, (uvw[0] - minU) / extent));
  const lv = Math.max(0, Math.min(1, (uvw[1] - minV) / extent));
  const lw = Math.max(0, Math.min(1, (uvw[2] - minW) / extent));

  // Ghost-apron texel coordinates (center of texel k is at k + 0.5)
  const tx = ox + 1.0 + lu * atlas.logicalDim - 0.5;
  const ty = oy + 1.0 + lv * atlas.logicalDim - 0.5;
  const tz = oz + 1.0 + lw * atlas.logicalDim - 0.5;

  const [aw, ah, ad] = atlas.atlasDim;
  const x0 = Math.max(0, Math.min(aw - 1, Math.floor(tx)));
  const y0 = Math.max(0, Math.min(ah - 1, Math.floor(ty)));
  const z0 = Math.max(0, Math.min(ad - 1, Math.floor(tz)));
  const x1 = Math.max(0, Math.min(aw - 1, x0 + 1));
  const y1 = Math.max(0, Math.min(ah - 1, y0 + 1));
  const z1 = Math.max(0, Math.min(ad - 1, z0 + 1));

  const fx = Math.max(0, Math.min(1, tx - Math.floor(tx)));
  const fy = Math.max(0, Math.min(1, ty - Math.floor(ty)));
  const fz = Math.max(0, Math.min(1, tz - Math.floor(tz)));

  const at = (x, y, z) => atlas.atlasData[(z * ah + y) * aw + x] / 255.0;
  const c00 = at(x0, y0, z0) * (1 - fx) + at(x1, y0, z0) * fx;
  const c10 = at(x0, y1, z0) * (1 - fx) + at(x1, y1, z0) * fx;
  const c01 = at(x0, y0, z1) * (1 - fx) + at(x1, y0, z1) * fx;
  const c11 = at(x0, y1, z1) * (1 - fx) + at(x1, y1, z1) * fx;
  const c0 = c00 * (1 - fy) + c10 * fy;
  const c1 = c01 * (1 - fy) + c11 * fy;
  return c0 * (1 - fz) + c1 * fz;
}

/**
 * CPU mirror of the WGSL SVO empty-space skipping raymarch loop for benchmarking
 * step-skip savings on sparse CGM volumes.
 */
export function simulateSvoRaymarchStepsCpu(atlas, ro, rd, steps = 112) {
  const safeInv = (d) => 1.0 / (Math.abs(d) < 1e-6 ? 1e-6 : d);
  const invD = [safeInv(rd[0]), safeInv(rd[1]), safeInv(rd[2])];
  const t0 = [(-1 - ro[0]) * invD[0], (-1 - ro[1]) * invD[1], (-1 - ro[2]) * invD[2]];
  const t1 = [(1 - ro[0]) * invD[0], (1 - ro[1]) * invD[1], (1 - ro[2]) * invD[2]];
  const tNear = Math.max(0, Math.max(Math.min(t0[0], t1[0]), Math.min(t0[1], t1[1]), Math.min(t0[2], t1[2])));
  const tFar = Math.min(Math.max(t0[0], t1[0]), Math.max(t0[1], t1[1]), Math.max(t0[2], t1[2]));
  if (tFar <= tNear) return { totalSteps: 0, sampledSteps: 0, skippedSteps: 0, iterations: 0 };

  const maxSteps = Math.max(16, Math.floor(steps));
  const dt = (tFar - tNear) / maxSteps;
  const ptDim = atlas.pageTableDim;
  const cellWidth = 2.0 / ptDim;
  let sampledSteps = 0;
  let iterations = 0;

  for (let s = 0; s < maxSteps; s++) {
    iterations++;
    const t = tNear + (s + 0.5) * dt;
    const uvw0 = (ro[0] + rd[0] * t) * 0.5 + 0.5;
    const uvw1 = (ro[1] + rd[1] * t) * 0.5 + 0.5;
    const uvw2 = (ro[2] + rd[2] * t) * 0.5 + 0.5;
    const cx = Math.max(0, Math.min(ptDim - 1, Math.floor(uvw0 * ptDim)));
    const cy = Math.max(0, Math.min(ptDim - 1, Math.floor(uvw1 * ptDim)));
    const cz = Math.max(0, Math.min(ptDim - 1, Math.floor(uvw2 * ptDim)));
    const slot = atlas.pageTable[(cz * ptDim + cy) * ptDim + cx];
    if (slot === SVO_EMPTY_SLOT || slot >= atlas.brickCount) {
      const lox = cx * cellWidth - 1.0;
      const loy = cy * cellWidth - 1.0;
      const loz = cz * cellWidth - 1.0;
      const tax = (lox - ro[0]) * invD[0], tbx = (lox + cellWidth - ro[0]) * invD[0];
      const tay = (loy - ro[1]) * invD[1], tby = (loy + cellWidth - ro[1]) * invD[1];
      const taz = (loz - ro[2]) * invD[2], tbz = (loz + cellWidth - ro[2]) * invD[2];
      const tExit = Math.min(Math.max(tax, tbx), Math.max(tay, tby), Math.max(taz, tbz));
      s = Math.max(s, Math.floor(Math.max(Math.floor((tExit - tNear) / dt - 0.5), 0)));
      continue;
    }
    sampledSteps++;
  }

  return {
    totalSteps: maxSteps,
    sampledSteps,
    skippedSteps: maxSteps - sampledSteps,
    iterations,
  };
}

function buildDefaultInfernoLut() {
  const lut = new Float32Array(256 * 4);
  const stops = [
    [0.0, 0.01, 0.01, 0.04],
    [0.25, 0.28, 0.05, 0.38],
    [0.52, 0.72, 0.21, 0.28],
    [0.78, 0.96, 0.56, 0.08],
    [1.0, 0.99, 0.98, 0.68],
  ];
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let s0 = stops[0];
    let s1 = stops[stops.length - 1];
    for (let k = 0; k < stops.length - 1; k++) {
      if (t >= stops[k][0] && t <= stops[k + 1][0]) {
        s0 = stops[k];
        s1 = stops[k + 1];
        break;
      }
    }
    const f = s1[0] > s0[0] ? (t - s0[0]) / (s1[0] - s0[0]) : 0;
    lut[i * 4 + 0] = s0[1] + (s1[1] - s0[1]) * f;
    lut[i * 4 + 1] = s0[2] + (s1[2] - s0[2]) * f;
    lut[i * 4 + 2] = s0[3] + (s1[3] - s0[3]) * f;
    lut[i * 4 + 3] = t;
  }
  return lut;
}

function normalize3(v) {
  const len = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / len, v[1] / len, v[2] / len];
}

function cross3(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

export function computeCameraBasis(camPos, camTarget, camUpHint = [0, 1, 0], out = null) {
  const dx = camTarget[0] - camPos[0];
  const dy = camTarget[1] - camPos[1];
  const dz = camTarget[2] - camPos[2];
  const fwdLen = Math.hypot(dx, dy, dz);
  let fx = 0, fy = 0, fz = -1;
  if (Number.isFinite(fwdLen) && fwdLen > 1e-8) {
    fx = dx / fwdLen;
    fy = dy / fwdLen;
    fz = dz / fwdLen;
  }

  const uhLen = Math.hypot(camUpHint[0], camUpHint[1], camUpHint[2]);
  let ux = 0, uy = 1, uz = 0;
  if (Number.isFinite(uhLen) && uhLen > 1e-8) {
    ux = camUpHint[0] / uhLen;
    uy = camUpHint[1] / uhLen;
    uz = camUpHint[2] / uhLen;
  }

  let rx = fy * uz - fz * uy;
  let ry = fz * ux - fx * uz;
  let rz = fx * uy - fy * ux;
  let rLen = Math.hypot(rx, ry, rz);
  if (!Number.isFinite(rLen) || rLen <= 1e-6) {
    let fux = 0, fuy = 0, fuz = 0;
    if (Math.abs(fy) < 0.9) fuy = 1;
    else if (Math.abs(fz) < 0.9) fuz = 1;
    else fux = 1;
    rx = fy * fuz - fz * fuy;
    ry = fz * fux - fx * fuz;
    rz = fx * fuy - fy * fux;
    rLen = Math.hypot(rx, ry, rz) || 1;
  }
  rx /= rLen;
  ry /= rLen;
  rz /= rLen;

  let upx = ry * fz - rz * fy;
  let upy = rz * fx - rx * fz;
  let upz = rx * fy - ry * fx;
  const upLen = Math.hypot(upx, upy, upz) || 1;
  upx /= upLen;
  upy /= upLen;
  upz /= upLen;

  if (out) {
    out.fwd[0] = fx; out.fwd[1] = fy; out.fwd[2] = fz;
    out.right[0] = rx; out.right[1] = ry; out.right[2] = rz;
    out.up[0] = upx; out.up[1] = upy; out.up[2] = upz;
    return out;
  }
  return { fwd: [fx, fy, fz], right: [rx, ry, rz], up: [upx, upy, upz] };
}

export class WebGpuRaymarchEngine {
  /**
   * Attempt to initialize WebGPU on `canvas`. Returns `null` cleanly if unsupported or
   * adapter/device initialization fails (never logs errors on WebGL2-only environments).
   */
  static async create(canvas, opts = {}) {
    if (!isWebGpuAvailable() || !canvas) return null;
    let device = null;
    try {
      const adapter = await navigator.gpu.requestAdapter({
        powerPreference: opts.powerPreference || "high-performance",
      });
      if (!adapter || isFallbackAdapter(adapter)) return null;
      device = await adapter.requestDevice();
      if (!device) return null;
      const context = canvas.getContext("webgpu");
      if (!context) {
        device.destroy();
        return null;
      }
      const format = navigator.gpu.getPreferredCanvasFormat();
      context.configure({
        device,
        format,
        alphaMode: "premultiplied",
      });
      const adapterInfo =
        typeof adapter.requestAdapterInfo === "function"
          ? await adapter.requestAdapterInfo().catch(() => null)
          : adapter.info || null;
      const adapterName =
        (adapterInfo && (adapterInfo.description || adapterInfo.device || adapterInfo.vendor)) ||
        "WebGPU Compute Device";
      // Shader and pipeline validation errors arrive asynchronously; catch them here, not as a blank overlay.
      const hasScope = typeof device.pushErrorScope === "function" && typeof device.popErrorScope === "function";
      if (hasScope) device.pushErrorScope("validation");
      let engine = null;
      let scopeError = null;
      try {
        engine = new WebGpuRaymarchEngine(canvas, device, context, format, adapterName, opts);
      } finally {
        if (hasScope) scopeError = await device.popErrorScope().catch(() => null);
      }
      if (scopeError) {
        console.warn(`WebGPU disabled, using WebGL2: ${scopeError.message || scopeError}`);
        engine.destroy();
        return null;
      }
      return engine;
    } catch {
      try { device?.destroy?.(); } catch {}
      return null;
    }
  }

  constructor(canvas, device, context, canvasFormat, adapterName, opts = {}) {
    this.canvas = canvas;
    this.device = device;
    this.context = context;
    this.canvasFormat = canvasFormat;
    this.adapterName = adapterName;
    this.destroyed = false;
    this.onDeviceLost = typeof opts?.onDeviceLost === "function" ? opts.onDeviceLost : null;

    if (device && device.lost && typeof device.lost.then === "function") {
      device.lost
        .then((info) => {
          if (this.destroyed) return;
          this.destroy();
          if (this.onDeviceLost) {
            try {
              this.onDeviceLost(info);
            } catch {
              // ignore callback errors during GPU device loss
            }
          }
        })
        .catch(() => {});
    }

    // Any later uncaptured GPU error leaves the overlay undefined: stop and hand back to WebGL2.
    if (device && typeof device.addEventListener === "function") {
      device.addEventListener("uncapturederror", (ev) => {
        if (this.destroyed) return;
        this.destroy();
        try {
          this.onDeviceLost?.({ reason: "error", message: ev?.error?.message || "WebGPU error" });
        } catch {
          // ignore callback errors during error fallback
        }
      });
    }

    this.width = Math.max(1, canvas.width || 640);
    this.height = Math.max(1, canvas.height || 480);
    this.volDim = [4, 4, 4];
    this.histogram = new Uint32Array(WEBGPU_HISTOGRAM_BINS);
    this.histZeroBins = new Uint32Array(WEBGPU_HISTOGRAM_BINS);
    this.histStagingBuffer = null;
    this.histStagingCapacity = 0;
    this.histBoundSize = 0;
    this.histBindGroup = null;
    this.histPadScratch = null;
    this._histChain = Promise.resolve();

    this.tfParams = {
      densityGain: 1.55,
      floor: 0.04,
      gamma: 1.0,
      steps: 112,
      exposure: 1.15,
      // 0, not 0.02: the overlay is screen-blended, so any background lifts the whole WebGL image (0.02 -> 0.126 after ACES and gamma)
      bgLuma: 0,
    };

    // 7 x vec4 (112 bytes) matching RayUniforms in RAYMARCH_COMPUTE_WGSL
    this.uniformBuffer = device.createBuffer({
      size: 7 * 16,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    // Pre-allocated uniform upload views & scratch camera basis to avoid per-frame GC churn
    this._uniformBuf = new ArrayBuffer(7 * 16);
    this._uniformF32 = new Float32Array(this._uniformBuf);
    this._uniformU32 = new Uint32Array(this._uniformBuf);
    this._basisScratch = { fwd: [0, 0, -1], right: [1, 0, 0], up: [0, 1, 0] };
    this._defaultCamPos = [0, 0, 2.8];
    this._defaultCamTarget = [0, 0, 0];
    this._defaultCamUp = [0, 1, 0];

    this.lutBuffer = device.createBuffer({
      size: 256 * 16,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(this.lutBuffer, 0, buildDefaultInfernoLut());

    this.histBuffer = device.createBuffer({
      size: WEBGPU_HISTOGRAM_BINS * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
    });
    this.histReadbackBuffer = device.createBuffer({
      size: WEBGPU_HISTOGRAM_BINS * 4,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });

    this.volSampler = device.createSampler({
      magFilter: "linear",
      minFilter: "linear",
      addressModeU: "clamp-to-edge",
      addressModeV: "clamp-to-edge",
      addressModeW: "clamp-to-edge",
    });

    this.hdrSampler = device.createSampler({
      magFilter: "linear",
      minFilter: "linear",
    });

    this.rayPipeline = device.createComputePipeline({
      layout: "auto",
      compute: {
        module: device.createShaderModule({ code: RAYMARCH_COMPUTE_WGSL }),
        entryPoint: "main",
      },
    });

    this.histPipeline = device.createComputePipeline({
      layout: "auto",
      compute: {
        module: device.createShaderModule({ code: HISTOGRAM_COMPUTE_WGSL }),
        entryPoint: "main",
      },
    });

    const blitModule = device.createShaderModule({ code: BLIT_RENDER_WGSL });
    this.blitPipeline = device.createRenderPipeline({
      layout: "auto",
      vertex: { module: blitModule, entryPoint: "vsMain" },
      fragment: {
        module: blitModule,
        entryPoint: "fsMain",
        targets: [{ format: canvasFormat }],
      },
      primitive: { topology: "triangle-list" },
    });

    this.volTexture = null;
    this.macroTexture = null;
    this.macroOn = false;
    this.hdrTexture = null;
    this.rayBindGroup = null;
    this.blitBindGroup = null;

    // 2-level SVO brick-map GPU resources (seeded with minimal dummy bindings for dense fallback)
    this.svoActive = false;
    this.svoValueRange = null;
    this.svoParams = {
      pageTableDim: 1,
      logicalDim: 16,
      paddedDim: 18,
      brickCount: 0,
      occupancyFraction: 0,
    };
    this.svoAtlasDim = [1, 1, 1];
    this.svoAtlasTexture = device.createTexture({
      size: [1, 1, 1],
      dimension: "3d",
      format: "r8unorm",
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    device.queue.writeTexture(
      { texture: this.svoAtlasTexture },
      new Uint8Array([0]),
      { bytesPerRow: 1, rowsPerImage: 1 },
      { width: 1, height: 1, depthOrArrayLayers: 1 },
    );
    this.svoPageTableCapacity = 4;
    this.svoPageTableBuffer = device.createBuffer({
      size: this.svoPageTableCapacity,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(this.svoPageTableBuffer, 0, new Uint32Array([SVO_EMPTY_SLOT]));

    this.svoBrickMetaCapacity = 32;
    this.svoBrickMetaBuffer = device.createBuffer({
      size: this.svoBrickMetaCapacity,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(this.svoBrickMetaBuffer, 0, new Float32Array(8));

    this._ensureHdrTexture(this.width, this.height);
    this._createVolumeTexture(new Uint8Array(4 * 4 * 4), 4, 4, 4);
  }

  _ensureHdrTexture(w, h) {
    if (this.destroyed) return;
    const maxDim = Math.max(1, Number(this.device?.limits?.maxTextureDimension2D) || 8192);
    const nextW = Math.max(1, Math.min(maxDim, Math.floor(w)));
    const nextH = Math.max(1, Math.min(maxDim, Math.floor(h)));
    if (this.hdrTexture && this.width === nextW && this.height === nextH) return;
    this.width = nextW;
    this.height = nextH;
    if (this.hdrTexture) this.hdrTexture.destroy();
    this.hdrTexture = this.device.createTexture({
      size: [nextW, nextH, 1],
      format: "rgba16float",
      usage:
        GPUTextureUsage.STORAGE_BINDING |
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_SRC,
    });
    this.blitBindGroup = this.device.createBindGroup({
      layout: this.blitPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: this.hdrTexture.createView() },
        { binding: 1, resource: this.hdrSampler },
      ],
    });
    this._rebuildRayBindGroup();
  }

  resize(width, height) {
    if (this.destroyed) return false;
    const maxDim = Math.max(1, Number(this.device?.limits?.maxTextureDimension2D) || 8192);
    const nextW = Math.max(1, Math.min(maxDim, Math.floor(Number(width) || this.width || 1)));
    const nextH = Math.max(1, Math.min(maxDim, Math.floor(Number(height) || this.height || 1)));
    if (this.canvas) {
      if (this.canvas.width !== nextW) this.canvas.width = nextW;
      if (this.canvas.height !== nextH) this.canvas.height = nextH;
    }
    this._ensureHdrTexture(nextW, nextH);
    return true;
  }

  _createVolumeTexture(u8Data, nx, ny, nz) {
    if (this.volTexture) this.volTexture.destroy();
    if (this.macroTexture) this.macroTexture.destroy();
    // shortcut: macrocells only for cubic volumes (the only caller's case); others march every sample
    this.macroOn = nx === ny && ny === nz;
    const m = this.macroOn ? Math.ceil(nx / 8) : 1;
    this.macroTexture = this.device.createTexture({
      size: [m, m, m],
      dimension: "3d",
      format: "r8unorm",
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    this.device.queue.writeTexture(
      { texture: this.macroTexture },
      this.macroOn ? macroMax(u8Data, nx, 1) : new Uint8Array([255]),
      { bytesPerRow: m, rowsPerImage: m },
      { width: m, height: m, depthOrArrayLayers: m },
    );
    this.volDim = [nx, ny, nz];
    this.volTexture = this.device.createTexture({
      size: [nx, ny, nz],
      dimension: "3d",
      format: "r8unorm",
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    this.device.queue.writeTexture(
      { texture: this.volTexture },
      u8Data,
      { bytesPerRow: nx, rowsPerImage: ny },
      { width: nx, height: ny, depthOrArrayLayers: nz },
    );
    this._rebuildRayBindGroup();
  }

  _rebuildRayBindGroup() {
    if (!this.volTexture || !this.hdrTexture || !this.svoAtlasTexture) return;
    this.rayBindGroup = this.device.createBindGroup({
      layout: this.rayPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.uniformBuffer } },
        { binding: 1, resource: this.volTexture.createView() },
        { binding: 2, resource: this.volSampler },
        { binding: 3, resource: { buffer: this.lutBuffer } },
        { binding: 4, resource: this.hdrTexture.createView() },
        { binding: 5, resource: this.macroTexture.createView() },
        { binding: 6, resource: this.svoAtlasTexture.createView() },
        { binding: 7, resource: { buffer: this.svoPageTableBuffer } },
        { binding: 8, resource: { buffer: this.svoBrickMetaBuffer } },
      ],
    });
  }

  /**
   * Upload frustum-culled SVO `(B+2)^3` ghost-apron bricks into the 2-level brick-map atlas
   * and switch the compute raymarcher to SVO brick-map traversal (`accelMode = 2`).
   * Falls back cleanly to the dense `volTex` + `macroTex` path when no valid brick voxels exist.
   */
  async uploadSvoBricks(bricks, opts = {}) {
    if (this.destroyed) return null;
    const maxTexDim3d = this.device.limits?.maxTextureDimension3D || 256;
    const atlas = buildSvoBrickAtlas(bricks, { ...opts, maxTexDim3d });
    if (!atlas) {
      this.clearSvoBricks();
      return null;
    }

    let needsBindGroupRebuild = false;
    const [aw, ah, ad] = atlas.atlasDim;
    if (
      !this.svoAtlasTexture ||
      this.svoAtlasDim[0] !== aw ||
      this.svoAtlasDim[1] !== ah ||
      this.svoAtlasDim[2] !== ad
    ) {
      if (this.svoAtlasTexture) this.svoAtlasTexture.destroy();
      this.svoAtlasTexture = this.device.createTexture({
        size: [aw, ah, ad],
        dimension: "3d",
        format: "r8unorm",
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      this.svoAtlasDim = [aw, ah, ad];
      needsBindGroupRebuild = true;
    }
    this.device.queue.writeTexture(
      { texture: this.svoAtlasTexture },
      atlas.atlasData,
      { bytesPerRow: aw, rowsPerImage: ah },
      { width: aw, height: ah, depthOrArrayLayers: ad },
    );

    const ptBytes = Math.max(4, atlas.pageTable.byteLength);
    if (!this.svoPageTableBuffer || ptBytes > this.svoPageTableCapacity) {
      if (this.svoPageTableBuffer) this.svoPageTableBuffer.destroy();
      this.svoPageTableCapacity = ptBytes;
      this.svoPageTableBuffer = this.device.createBuffer({
        size: ptBytes,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      needsBindGroupRebuild = true;
    }
    this.device.queue.writeBuffer(this.svoPageTableBuffer, 0, atlas.pageTable);

    const metaBytes = Math.max(32, atlas.brickMetaF32.byteLength);
    if (!this.svoBrickMetaBuffer || metaBytes > this.svoBrickMetaCapacity) {
      if (this.svoBrickMetaBuffer) this.svoBrickMetaBuffer.destroy();
      this.svoBrickMetaCapacity = metaBytes;
      this.svoBrickMetaBuffer = this.device.createBuffer({
        size: metaBytes,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      needsBindGroupRebuild = true;
    }
    this.device.queue.writeBuffer(this.svoBrickMetaBuffer, 0, atlas.brickMetaF32);

    this.svoParams = {
      pageTableDim: atlas.pageTableDim,
      logicalDim: atlas.logicalDim,
      paddedDim: atlas.paddedDim,
      brickCount: atlas.brickCount,
      occupancyFraction: atlas.occupancyFraction,
    };
    this.svoActive = true;
    if (needsBindGroupRebuild) {
      this._rebuildRayBindGroup();
    }

    this.svoValueRange = atlas.valueRange;
    return {
      histogram: atlas.histogram,
      valueRange: atlas.valueRange,
      brickCount: atlas.brickCount,
      pageTableDim: atlas.pageTableDim,
      atlasDim: atlas.atlasDim,
      occupancyFraction: atlas.occupancyFraction,
    };
  }

  /**
   * Disable SVO brick-map traversal and revert cleanly to the dense `volTex` + `macroTex` path.
   */
  clearSvoBricks() {
    this.svoActive = false;
    this.svoParams.brickCount = 0;
  }

  /**
   * Upload a flat x-fastest uint8 3D volume and execute the 64-bin GPU histogram compute pass.
   */
  async uploadVolume(u8Data, nx, ny, nz) {
    if (this.destroyed || !u8Data || u8Data.length < nx * ny * nz) return this.histogram;
    this._createVolumeTexture(u8Data, nx, ny, nz);
    return this.computeHistogram(u8Data);
  }

  /**
   * Compute a 64-bin non-empty voxel transfer-function histogram via workgroup-shared WGSL
   * two-stage reduction, reusing the GPU staging buffer across same-size or smaller uploads.
   * Serialized behind `_histChain` so concurrent calls never race on `histReadbackBuffer.mapAsync`.
   */
  computeHistogram(u8Data) {
    if (this.destroyed || !u8Data || u8Data.length === 0) return Promise.resolve(this.histogram);
    const run = () => this._computeHistogramSerialized(u8Data);
    const next = this._histChain.then(run, run);
    this._histChain = next.catch(() => this.histogram);
    return next;
  }

  async _computeHistogramSerialized(u8Data) {
    if (this.destroyed || !u8Data || u8Data.length === 0) return this.histogram;
    const paddedLen = Math.ceil(u8Data.length / 4) * 4;
    let packed = u8Data;
    if (paddedLen !== u8Data.length) {
      if (!this.histPadScratch || this.histPadScratch.length < paddedLen) {
        this.histPadScratch = new Uint8Array(paddedLen);
      }
      packed = this.histPadScratch.subarray(0, paddedLen);
      packed.fill(0, u8Data.length, paddedLen);
      packed.set(u8Data);
    }
    const wordCount = paddedLen / 4;

    let stagingRebuilt = false;
    if (!this.histStagingBuffer || paddedLen > this.histStagingCapacity) {
      if (this.histStagingBuffer) this.histStagingBuffer.destroy();
      this.histStagingCapacity = paddedLen;
      this.histStagingBuffer = this.device.createBuffer({
        size: paddedLen,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      stagingRebuilt = true;
    }

    if (stagingRebuilt || !this.histBindGroup || this.histBoundSize !== paddedLen) {
      this.histBoundSize = paddedLen;
      this.histBindGroup = this.device.createBindGroup({
        layout: this.histPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.histStagingBuffer, offset: 0, size: paddedLen } },
          { binding: 1, resource: { buffer: this.histBuffer } },
        ],
      });
    }

    this.device.queue.writeBuffer(this.histStagingBuffer, 0, packed);
    this.device.queue.writeBuffer(this.histBuffer, 0, this.histZeroBins);

    const maxWg = Math.max(1, Number(this.device?.limits?.maxComputeWorkgroupsPerDimension) || 65535);
    const wgCount = Math.min(Math.max(1, Math.ceil(wordCount / 64)), maxWg);

    const encoder = this.device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(this.histPipeline);
    pass.setBindGroup(0, this.histBindGroup);
    pass.dispatchWorkgroups(wgCount);
    pass.end();
    encoder.copyBufferToBuffer(this.histBuffer, 0, this.histReadbackBuffer, 0, WEBGPU_HISTOGRAM_BINS * 4);
    this.device.queue.submit([encoder.finish()]);

    let mapped = false;
    try {
      await this.histReadbackBuffer.mapAsync(GPUMapMode.READ);
      mapped = true;
      if (this.destroyed) return this.histogram;
      const copy = new Uint32Array(this.histReadbackBuffer.getMappedRange().slice(0));
      this.histogram = copy;
    } catch {
      if (this.destroyed) return this.histogram;
      // Fall back to CPU histogram if device lost during readback
      this.histogram = computeHistogramCpu(u8Data);
    } finally {
      if (mapped) {
        try {
          this.histReadbackBuffer.unmap();
        } catch {
          // ignore unmap errors if buffer was already destroyed
        }
      }
    }
    return this.histogram;
  }

  /**
   * Update 256-entry RGBA float transfer function LUT and optical shaping parameters.
   */
  setTransferFunction(rgbaLut256, params = {}) {
    if (this.destroyed) return;
    if (rgbaLut256 && rgbaLut256.length >= 256 * 4) {
      const f32 = rgbaLut256 instanceof Float32Array ? rgbaLut256 : new Float32Array(rgbaLut256);
      this.device.queue.writeBuffer(this.lutBuffer, 0, f32.subarray(0, 256 * 4));
    }
    if (Number.isFinite(params.densityGain)) this.tfParams.densityGain = params.densityGain;
    if (Number.isFinite(params.floor)) this.tfParams.floor = params.floor;
    if (Number.isFinite(params.gamma)) this.tfParams.gamma = params.gamma;
    if (Number.isFinite(params.steps)) this.tfParams.steps = params.steps;
    if (Number.isFinite(params.exposure)) this.tfParams.exposure = params.exposure;
    if (Number.isFinite(params.bgLuma)) this.tfParams.bgLuma = params.bgLuma;
  }

  /**
   * Dispatch WGSL compute raymarch into `rgba16float` HDR buffer and tone-map blit to canvas.
   */
  render(camera = {}, opts = null) {
    if (this.destroyed || !this.rayBindGroup || !this.blitBindGroup) return false;
    const w = Math.max(1, this.canvas.width || this.width);
    const h = Math.max(1, this.canvas.height || this.height);
    this._ensureHdrTexture(w, h);

    const camPos = camera.cameraPos || this._defaultCamPos;
    const camTarget = camera.cameraTarget || this._defaultCamTarget;
    const camUpHint = camera.cameraUp || this._defaultCamUp;
    const fovRad = ((camera.fovDeg || 38) * Math.PI) / 180;
    const aspect = w / h;

    const basis = computeCameraBasis(camPos, camTarget, camUpHint, this._basisScratch);
    const fwd = basis.fwd;
    const right = basis.right;
    const up = basis.up;

    const uBuf = this._uniformBuf;
    const f32 = this._uniformF32;
    const u32 = this._uniformU32;

    const accelMode = this.svoActive && this.svoParams.brickCount > 0 ? 2 : (this.macroOn ? 1 : 0);
    const stepsOverride = opts && Number.isFinite(opts.steps) && opts.steps > 0 ? opts.steps : this.tfParams.steps;

    f32[0] = camPos[0]; f32[1] = camPos[1]; f32[2] = camPos[2]; f32[3] = fovRad;
    f32[4] = fwd[0];    f32[5] = fwd[1];    f32[6] = fwd[2];    f32[7] = aspect;
    f32[8] = right[0];  f32[9] = right[1];  f32[10] = right[2]; f32[11] = this.tfParams.densityGain;
    f32[12] = up[0];    f32[13] = up[1];    f32[14] = up[2];    f32[15] = this.tfParams.floor;
    f32[16] = this.tfParams.gamma;
    f32[17] = stepsOverride;
    f32[18] = this.tfParams.exposure;
    f32[19] = this.tfParams.bgLuma;
    u32[20] = w;
    u32[21] = h;
    u32[22] = this.volDim[0];
    u32[23] = accelMode;
    u32[24] = this.svoParams.pageTableDim;
    u32[25] = this.svoParams.logicalDim;
    u32[26] = this.svoParams.paddedDim;
    u32[27] = this.svoParams.brickCount;

    this.device.queue.writeBuffer(this.uniformBuffer, 0, uBuf);

    const encoder = this.device.createCommandEncoder();
    const cPass = encoder.beginComputePass();
    cPass.setPipeline(this.rayPipeline);
    cPass.setBindGroup(0, this.rayBindGroup);
    cPass.dispatchWorkgroups(Math.ceil(w / 8), Math.ceil(h / 8));
    cPass.end();

    const rPass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: this.context.getCurrentTexture().createView(),
          loadOp: "clear",
          clearValue: { r: 0.02, g: 0.03, b: 0.04, a: 1 },
          storeOp: "store",
        },
      ],
    });
    rPass.setPipeline(this.blitPipeline);
    rPass.setBindGroup(0, this.blitBindGroup);
    rPass.draw(3);
    rPass.end();

    this.device.queue.submit([encoder.finish()]);
    return true;
  }

  getHistogram() {
    return this.histogram;
  }

  getStatus() {
    const accelMode = this.svoActive && this.svoParams.brickCount > 0 ? "svo" : (this.macroOn ? "macro" : "dense");
    return {
      backend: "webgpu",
      adapterName: this.adapterName,
      hdrFormat: "rgba16float",
      histogramBins: WEBGPU_HISTOGRAM_BINS,
      dimensions: [...this.volDim],
      accelMode,
      svoBrickCount: this.svoActive ? this.svoParams.brickCount : 0,
      svoPageTableDim: this.svoActive ? this.svoParams.pageTableDim : 0,
      svoOccupancy: this.svoActive ? this.svoParams.occupancyFraction : 0,
      svoValueRange: this.svoActive ? this.svoValueRange : null,
    };
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    try { this.volTexture?.destroy(); } catch {}
    try { this.macroTexture?.destroy(); } catch {}
    try { this.svoAtlasTexture?.destroy(); } catch {}
    try { this.svoPageTableBuffer?.destroy(); } catch {}
    try { this.svoBrickMetaBuffer?.destroy(); } catch {}
    try { this.hdrTexture?.destroy(); } catch {}
    try { this.uniformBuffer?.destroy(); } catch {}
    try { this.lutBuffer?.destroy(); } catch {}
    try { this.histBuffer?.destroy(); } catch {}
    try { this.histReadbackBuffer?.destroy(); } catch {}
    try { this.histStagingBuffer?.destroy(); } catch {}
    this.volTexture = null;
    this.macroTexture = null;
    this.svoAtlasTexture = null;
    this.svoPageTableBuffer = null;
    this.svoBrickMetaBuffer = null;
    this.hdrTexture = null;
    this.uniformBuffer = null;
    this.lutBuffer = null;
    this.histBuffer = null;
    this.histReadbackBuffer = null;
    this.histStagingBuffer = null;
    this.rayBindGroup = null;
    this.blitBindGroup = null;
    this.histBindGroup = null;
    try { this.context?.unconfigure?.(); } catch {}
    try { this.device?.destroy(); } catch {}
  }
}

/**
 * Compute DPR-scaled pixel dimensions for the WebGPU overlay canvas from its host element.
 */
export function computeWebGpuCanvasDimensions(host, dpr = 1, maxDim = 8192) {
  const clampedDpr = Math.max(1, Math.min(Number(dpr) || 1, 2));
  const rawW = Number(host?.clientWidth);
  const rawH = Number(host?.clientHeight);
  const cssW = Number.isFinite(rawW) && rawW > 0 ? rawW : 640;
  const cssH = Number.isFinite(rawH) && rawH > 0 ? rawH : 480;
  const cap = Math.max(1, Math.floor(Number(maxDim) || 8192));
  const width = Math.max(1, Math.min(cap, Math.round(cssW * clampedDpr)));
  const height = Math.max(1, Math.min(cap, Math.round(cssH * clampedDpr)));
  return { width, height, dpr: clampedDpr };
}

function finiteNumberOr(value, fallback) {
  if (value === null || value === undefined || value === "") return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function normalizeFrameAxis(a) {
  if (!Array.isArray(a) || a.length !== 3) return null;
  const x = Number(a[0]), y = Number(a[1]), z = Number(a[2]);
  const len = Math.hypot(x, y, z);
  if (!Number.isFinite(len) || len <= 1e-12) return null;
  return [x / len, y / len, z / len];
}

/**
 * Transform a 3-vector from scene space into the loaded-snapshot (disk) frame
 * (`xhat, yhat, Lhat` orthonormal basis; inverse of Three.js `makeBasis(xhat, yhat, Lhat)`).
 * Returns the input unchanged when `frame` is absent or incomplete.
 */
export function sceneToLoaded(vec, frame) {
  const vx = finiteNumberOr(vec?.[0], 0);
  const vy = finiteNumberOr(vec?.[1], 0);
  const vz = finiteNumberOr(vec?.[2], 0);
  const x = normalizeFrameAxis(frame?.xhat);
  const y = normalizeFrameAxis(frame?.yhat);
  const l = normalizeFrameAxis(frame?.Lhat);
  if (!x || !y || !l) return [vx, vy, vz];
  return [
    vx * x[0] + vy * x[1] + vz * x[2],
    vx * y[0] + vy * y[1] + vz * y[2],
    vx * l[0] + vy * l[1] + vz * l[2],
  ];
}

/**
 * Extract normalized WebGPU camera state from a Three.js viewer without falsy-zero coercion.
 * Preserves valid 0 components such as face-on `camera.up.y === 0` or side-on `camera.position.z === 0`.
 *
 * When `opts.frame` (`{ xhat, yhat, Lhat }`) is provided, transforms position, target, and up
 * from scene space into the loaded (disk) frame so SVO brick selection (`POST /api/volume/svo-bricks`)
 * and WGSL brick-atlas raymarching match the WebGL2 volume mesh on tilted snapshots.
 * When `opts.domainCenterKpc` is provided, shifts position and target relative to the SVO domain center
 * before normalizing by `domainHalfSizeKpc`.
 */
export function extractWebGpuCameraState(viewer, domainHalfSizeKpc = 200, out = null, opts = null) {
  const rawDomHalf = finiteNumberOr(domainHalfSizeKpc, 200);
  const domHalf = Math.max(1e-3, rawDomHalf > 0 ? rawDomHalf : 200);
  const frame = opts && opts.frame ? opts.frame : null;
  const fx = normalizeFrameAxis(frame?.xhat);
  const fy = normalizeFrameAxis(frame?.yhat);
  const fl = normalizeFrameAxis(frame?.Lhat);
  const hasFrame = Boolean(fx && fy && fl);
  const rawCenter = opts && Array.isArray(opts.domainCenterKpc) && opts.domainCenterKpc.length === 3
    ? opts.domainCenterKpc
    : null;
  const dcx = rawCenter ? finiteNumberOr(rawCenter[0], 0) : 0;
  const dcy = rawCenter ? finiteNumberOr(rawCenter[1], 0) : 0;
  const dcz = rawCenter ? finiteNumberOr(rawCenter[2], 0) : 0;

  const cam = viewer?.camera;
  let cx = 0, cy = 0.6, cz = 2.7;
  let tx = 0, ty = 0, tz = 0;
  let ux = 0, uy = 1, uz = 0;
  let fovDeg = 38;
  if (cam && cam.position) {
    const px = finiteNumberOr(cam.position.x, 0);
    const py = finiteNumberOr(cam.position.y, 0);
    const pz = finiteNumberOr(cam.position.z, domHalf * 2.7);
    if (hasFrame) {
      cx = (px * fx[0] + py * fx[1] + pz * fx[2] - dcx) / domHalf;
      cy = (px * fy[0] + py * fy[1] + pz * fy[2] - dcy) / domHalf;
      cz = (px * fl[0] + py * fl[1] + pz * fl[2] - dcz) / domHalf;
    } else {
      cx = (px - dcx) / domHalf;
      cy = (py - dcy) / domHalf;
      cz = (pz - dcz) / domHalf;
    }
    const tgt = viewer?.controls?.target;
    if (tgt) {
      const tpx = finiteNumberOr(tgt.x, 0);
      const tpy = finiteNumberOr(tgt.y, 0);
      const tpz = finiteNumberOr(tgt.z, 0);
      if (hasFrame) {
        tx = (tpx * fx[0] + tpy * fx[1] + tpz * fx[2] - dcx) / domHalf;
        ty = (tpx * fy[0] + tpy * fy[1] + tpz * fy[2] - dcy) / domHalf;
        tz = (tpx * fl[0] + tpy * fl[1] + tpz * fl[2] - dcz) / domHalf;
      } else {
        tx = (tpx - dcx) / domHalf;
        ty = (tpy - dcy) / domHalf;
        tz = (tpz - dcz) / domHalf;
      }
    } else if (dcx !== 0 || dcy !== 0 || dcz !== 0) {
      tx = -dcx / domHalf;
      ty = -dcy / domHalf;
      tz = -dcz / domHalf;
    }
    const up = cam.up;
    if (up) {
      const upx = finiteNumberOr(up.x, 0);
      const upy = finiteNumberOr(up.y, 1);
      const upz = finiteNumberOr(up.z, 0);
      if (hasFrame) {
        ux = upx * fx[0] + upy * fx[1] + upz * fx[2];
        uy = upx * fy[0] + upy * fy[1] + upz * fy[2];
        uz = upx * fl[0] + upy * fl[1] + upz * fl[2];
      } else {
        ux = upx;
        uy = upy;
        uz = upz;
      }
    }
    const rawFov = finiteNumberOr(cam.fov, 38);
    fovDeg = rawFov > 0 ? rawFov : 38;
  }
  if (out) {
    out.cameraPos[0] = cx; out.cameraPos[1] = cy; out.cameraPos[2] = cz;
    out.cameraTarget[0] = tx; out.cameraTarget[1] = ty; out.cameraTarget[2] = tz;
    out.cameraUp[0] = ux; out.cameraUp[1] = uy; out.cameraUp[2] = uz;
    out.fovDeg = fovDeg;
    return out;
  }
  return { cameraPos: [cx, cy, cz], cameraTarget: [tx, ty, tz], cameraUp: [ux, uy, uz], fovDeg };
}

/**
 * Lifecycle controller for the optional Unified 3D WebGPU overlay.
 *
 * Guarantees:
 * - Monotonic generation tokens prevent async init races from leaking GPUDevice/textures/buffers
 *   or resurrecting a detached overlay after disable/teardown.
 * - Clean GPU teardown on disable, stage disposal, and unexpected `device.lost` (with WebGL2 fallback).
 * - DPR-aware canvas & HDR render-target sizing synced via `ResizeObserver` and window resize events.
 * - RAF-throttled re-rendering on camera orbit/pan/zoom (`controls` "change" events).
 */
export function createWebGpuOverlayController(deps = {}) {
  const {
    getStageHost,
    getControls,
    getCameraState,
    getDevicePixelRatio = () => (typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1),
    createCanvas = () => {
      const c = document.createElement("canvas");
      c.id = "v3d-webgpu-canvas";
      c.style.cssText =
        "position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:4;mix-blend-mode:screen;opacity:0.42;";
      return c;
    },
    createEngine = (c, opts) => WebGpuRaymarchEngine.create(c, opts),
    seedVolume = null,
    onHistogram = null,
    onModeChange = null,
    onUnsupported = null,
    onAfterEnable = null,
    onDeviceLost = null,
    onRender = null,
    dragScale = 0.6,
    dragStepRatio = 0.55,
    settleDelayMs = 150,
    requestFrame = (cb) =>
      typeof requestAnimationFrame === "function" ? requestAnimationFrame(cb) : setTimeout(cb, 16),
    cancelFrame = (id) => {
      if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(id);
      else clearTimeout(id);
    },
    setTimer = (cb, ms) => setTimeout(cb, ms),
    clearTimer = (id) => clearTimeout(id),
    ResizeObserverCtor = typeof ResizeObserver === "function" ? ResizeObserver : null,
  } = deps;

  let engine = null;
  let canvas = null;
  let mode = "webgl2";
  let enableSeq = 0;
  let disposed = false;
  let renderRaf = 0;
  let settleTimer = 0;
  let interactiveDrag = false;
  let cachedFullWidth = 0;
  let cachedFullHeight = 0;
  let boundControls = null;
  let resizeObserver = null;
  let adaptiveQuality = null;
  let lastRenderTs = 0;
  const clampedDragScale = Math.max(0.25, Math.min(1, Number(dragScale) || 0.6));
  const clampedStepRatio = Math.max(0.25, Math.min(1, Number(dragStepRatio) || 0.55));
  const clampedSettleMs = Math.max(16, Number(settleDelayMs) || 150);
  const renderOptsScratch = { steps: 112 };

  const nowMs = () =>
    typeof performance !== "undefined" && typeof performance.now === "function"
      ? performance.now()
      : Date.now();

  const resolveEffectiveDpr = () => {
    const rawDpr = Number(getDevicePixelRatio()) || 1;
    if (adaptiveQuality && Number.isFinite(adaptiveQuality.dprScale) && adaptiveQuality.dprScale > 0) {
      return Math.max(0.5, Math.min(rawDpr, adaptiveQuality.dprScale));
    }
    return rawDpr;
  };

  const resolveInteractiveScale = () => {
    if (
      adaptiveQuality &&
      Number.isFinite(adaptiveQuality.interactiveDprScale) &&
      Number.isFinite(adaptiveQuality.dprScale) &&
      adaptiveQuality.dprScale > 0
    ) {
      return Math.max(0.25, Math.min(clampedDragScale, adaptiveQuality.interactiveDprScale / adaptiveQuality.dprScale));
    }
    return clampedDragScale;
  };

  let paceTimer = 0;

  const cancelPendingRender = () => {
    if (renderRaf) {
      cancelFrame(renderRaf);
      renderRaf = 0;
    }
    if (paceTimer) {
      clearTimer(paceTimer);
      paceTimer = 0;
    }
    if (settleTimer) {
      clearTimer(settleTimer);
      settleTimer = 0;
    }
  };

  const detachControls = () => {
    if (boundControls && typeof boundControls.removeEventListener === "function") {
      boundControls.removeEventListener("change", onControlsChange);
    }
    boundControls = null;
  };

  const disconnectResizeObserver = () => {
    if (resizeObserver) {
      try { resizeObserver.disconnect(); } catch {}
      resizeObserver = null;
    }
  };

  const applyRenderDimensions = (targetCanvas = canvas, targetEngine = engine, scale = 1) => {
    if (!targetCanvas || cachedFullWidth <= 0 || cachedFullHeight <= 0) return false;
    const width = Math.max(1, Math.round(cachedFullWidth * scale));
    const height = Math.max(1, Math.round(cachedFullHeight * scale));
    const changed = targetCanvas.width !== width || targetCanvas.height !== height;
    if (changed) {
      targetCanvas.width = width;
      targetCanvas.height = height;
    }
    if (targetEngine && !targetEngine.destroyed) {
      if (typeof targetEngine.resize === "function") {
        targetEngine.resize(width, height);
      }
    }
    return changed;
  };

  const syncCanvasSize = (targetCanvas = canvas, targetEngine = engine, scaleOverride = undefined) => {
    const host = getStageHost?.();
    if (!host || !targetCanvas) return false;
    const maxDim = Number(targetEngine?.device?.limits?.maxTextureDimension2D) || 8192;
    const { width, height } = computeWebGpuCanvasDimensions(host, resolveEffectiveDpr(), maxDim);
    cachedFullWidth = width;
    cachedFullHeight = height;
    const scale = scaleOverride !== undefined ? scaleOverride : (interactiveDrag ? resolveInteractiveScale() : 1);
    return applyRenderDimensions(targetCanvas, targetEngine, scale);
  };

  const renderNow = (opts = null) => {
    if (disposed || mode !== "webgpu" || !engine || engine.destroyed) return false;
    const isInteractive = opts && opts.interactive !== undefined ? Boolean(opts.interactive) : interactiveDrag;
    const targetScale = isInteractive ? resolveInteractiveScale() : 1;
    if (cachedFullWidth <= 0 || cachedFullHeight <= 0) {
      syncCanvasSize(canvas, engine, targetScale);
    } else {
      applyRenderDimensions(canvas, engine, targetScale);
    }
    let renderOpts = null;
    if (adaptiveQuality) {
      const targetSteps = isInteractive
        ? adaptiveQuality.interactiveRaymarchSteps
        : adaptiveQuality.raymarchSteps;
      if (Number.isFinite(targetSteps) && targetSteps > 0) {
        renderOptsScratch.steps = Math.max(24, Math.min(160, Math.round(targetSteps)));
        renderOpts = renderOptsScratch;
      }
    } else if (isInteractive) {
      const baseSteps = Number(engine.tfParams?.steps) || 112;
      renderOptsScratch.steps = Math.max(32, Math.round(baseSteps * clampedStepRatio));
      renderOpts = renderOptsScratch;
    }
    const t0 = onRender && typeof performance !== "undefined" ? performance.now() : 0;
    const ok = Boolean(engine.render(getCameraState(), renderOpts));
    if (ok) {
      lastRenderTs = nowMs();
      if (onRender) {
        const elapsed = typeof performance !== "undefined" ? Math.max(0, performance.now() - t0) : 0;
        onRender(elapsed, { interactive: isInteractive });
      }
    }
    return ok;
  };

  const scheduleRender = () => {
    if (disposed || mode !== "webgpu" || !engine || engine.destroyed) return;
    if (renderRaf || paceTimer) return;
    const targetFps = adaptiveQuality?.targetFps;
    if (targetFps && targetFps < 60 && lastRenderTs > 0) {
      const minDt = 1000 / targetFps - 2;
      const elapsed = nowMs() - lastRenderTs;
      if (elapsed >= 0 && elapsed < minDt) {
        paceTimer = setTimer(() => {
          paceTimer = 0;
          if (!disposed && mode === "webgpu" && engine && !engine.destroyed) {
            scheduleRender();
          }
        }, Math.ceil(minDt - elapsed));
        return;
      }
    }
    renderRaf = requestFrame(() => {
      renderRaf = 0;
      renderNow();
    });
  };

  const setAdaptiveQuality = (directive) => {
    if (disposed || !directive || typeof directive !== "object") return;
    const next = {
      dprScale: Number.isFinite(Number(directive.dprScale)) && Number(directive.dprScale) > 0
        ? Math.max(0.5, Math.min(2.0, Number(directive.dprScale)))
        : (adaptiveQuality?.dprScale ?? null),
      interactiveDprScale: Number.isFinite(Number(directive.interactiveDprScale)) && Number(directive.interactiveDprScale) > 0
        ? Math.max(0.5, Math.min(2.0, Number(directive.interactiveDprScale)))
        : (adaptiveQuality?.interactiveDprScale ?? null),
      raymarchSteps: Number.isFinite(Number(directive.raymarchSteps)) && Number(directive.raymarchSteps) > 0
        ? Math.max(24, Math.min(160, Math.round(Number(directive.raymarchSteps))))
        : (adaptiveQuality?.raymarchSteps ?? null),
      interactiveRaymarchSteps: Number.isFinite(Number(directive.interactiveRaymarchSteps)) && Number(directive.interactiveRaymarchSteps) > 0
        ? Math.max(24, Math.min(160, Math.round(Number(directive.interactiveRaymarchSteps))))
        : (adaptiveQuality?.interactiveRaymarchSteps ?? null),
      targetFps: (Number(directive.targetFps) === 24 || Number(directive.targetFps) === 30 || Number(directive.targetFps) === 60)
        ? Number(directive.targetFps)
        : (adaptiveQuality?.targetFps ?? 60),
    };
    adaptiveQuality = next;
    if (mode === "webgpu" && engine && !engine.destroyed) {
      syncCanvasSize();
      scheduleRender();
    }
  };

  const scheduleSettle = () => {
    if (settleTimer) {
      clearTimer(settleTimer);
      settleTimer = 0;
    }
    settleTimer = setTimer(() => {
      settleTimer = 0;
      if (disposed || mode !== "webgpu" || !engine || engine.destroyed) return;
      interactiveDrag = false;
      scheduleRender();
    }, clampedSettleMs);
  };

  function onControlsChange() {
    interactiveDrag = true;
    scheduleRender();
    scheduleSettle();
  }

  const attachControls = (controlsOverride = undefined) => {
    detachControls();
    if (disposed || mode !== "webgpu") return;
    const ctrls = controlsOverride !== undefined ? controlsOverride : getControls?.();
    if (ctrls && typeof ctrls.addEventListener === "function") {
      boundControls = ctrls;
      boundControls.addEventListener("change", onControlsChange);
    }
  };

  const handleResize = () => {
    if (disposed || mode !== "webgpu" || !engine || engine.destroyed) return;
    if (settleTimer) {
      clearTimer(settleTimer);
      settleTimer = 0;
    }
    interactiveDrag = false;
    syncCanvasSize();
    scheduleRender();
  };

  const attachResizeObserver = (host) => {
    disconnectResizeObserver();
    if (!ResizeObserverCtor || !host || disposed || mode !== "webgpu") return;
    try {
      resizeObserver = new ResizeObserverCtor(() => {
        handleResize();
      });
      resizeObserver.observe(host);
    } catch {
      resizeObserver = null;
    }
  };

  const disable = ({ silent = false } = {}) => {
    enableSeq++;
    cancelPendingRender();
    interactiveDrag = false;
    cachedFullWidth = 0;
    cachedFullHeight = 0;
    detachControls();
    disconnectResizeObserver();
    if (engine) {
      const oldEngine = engine;
      engine = null;
      try { oldEngine.destroy(); } catch {}
    }
    if (canvas) {
      const oldCanvas = canvas;
      canvas = null;
      try { oldCanvas.remove(); } catch {}
    }
    mode = "webgl2";
    if (!silent) {
      onModeChange?.("webgl2", { engine: null, canvas: null });
    }
  };

  const enable = async () => {
    if (disposed) return false;
    const stageHost = getStageHost?.();
    if (!stageHost) return false;

    const seq = ++enableSeq;
    cancelPendingRender();
    detachControls();
    disconnectResizeObserver();

    if (engine) {
      const prevEngine = engine;
      engine = null;
      try { prevEngine.destroy(); } catch {}
    }
    if (canvas) {
      const prevCanvas = canvas;
      canvas = null;
      try { prevCanvas.remove(); } catch {}
    }

    const targetCanvas = createCanvas();
    syncCanvasSize(targetCanvas, null);
    stageHost.appendChild(targetCanvas);
    canvas = targetCanvas;

    let createdEngine = null;
    try {
      createdEngine = await createEngine(targetCanvas, {
        onDeviceLost: (info) => {
          if (disposed || seq !== enableSeq) return;
          disable();
          onDeviceLost?.(info);
        },
      });
    } catch {
      createdEngine = null;
    }

    if (disposed || seq !== enableSeq) {
      if (createdEngine) {
        try { createdEngine.destroy(); } catch {}
      }
      if (canvas !== targetCanvas) {
        try { targetCanvas.remove(); } catch {}
      }
      return false;
    }

    if (!createdEngine) {
      disable();
      onUnsupported?.();
      return false;
    }

    let bins = null;
    if (typeof seedVolume === "function") {
      try {
        bins = await seedVolume(createdEngine);
      } catch {
        try { createdEngine.destroy(); } catch {}
        if (!disposed && seq === enableSeq) {
          disable();
        }
        return false;
      }
    }

    if (disposed || seq !== enableSeq || createdEngine.destroyed) {
      try { createdEngine.destroy(); } catch {}
      if (!disposed && seq === enableSeq) {
        disable();
      } else if (canvas !== targetCanvas) {
        try { targetCanvas.remove(); } catch {}
      }
      return false;
    }

    engine = createdEngine;
    mode = "webgpu";
    interactiveDrag = false;
    syncCanvasSize(targetCanvas, createdEngine);
    renderNow({ interactive: false });
    if (bins) onHistogram?.(bins);
    onModeChange?.("webgpu", { engine: createdEngine, canvas: targetCanvas });
    attachControls();
    attachResizeObserver(stageHost);

    if (typeof onAfterEnable === "function") {
      try {
        await onAfterEnable({ engine: createdEngine, seq });
      } catch {
        // Post-enable SVO sync failure falls back cleanly to dense macrocell rendering
      }
    }

    return !disposed && seq === enableSeq && mode === "webgpu";
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    disable();
  };

  return {
    enable,
    disable,
    dispose,
    attachControls,
    handleResize,
    scheduleRender,
    renderNow,
    syncCanvasSize,
    setAdaptiveQuality,
    getAdaptiveQuality: () => (adaptiveQuality ? { ...adaptiveQuality } : null),
    getMode: () => mode,
    getEngine: () => engine,
    getCanvas: () => canvas,
    getGeneration: () => enableSeq,
    isInteractive: () => interactiveDrag,
    isDisposed: () => disposed,
  };
}
