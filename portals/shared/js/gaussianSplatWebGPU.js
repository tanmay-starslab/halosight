// Wave 96B: WebGPU WGSL Compute Pipeline for Astro-3DGS with Automatic WebGL2 Fallback
// Scientifically exact, mass- and flux-conserving Anisotropic 3D Gaussian Splatting
// on WebGPU compute + instanced render pipelines for HaloSight.
//
// Exports:
//   - WGSL Shaders:
//       ASTRO_SPLAT_PROJECT_WGSL
//       ASTRO_SPLAT_BITONIC_SORT_WGSL
//       ASTRO_SPLAT_RENDER_WGSL
//   - Pure-JS Compute & Packing Helpers (runnable in Node without WebGPU):
//       nextPowerOfTwo(n)
//       computeBitonicSortSchedule(splatCount)
//       packSplatsToWebGPUStorageBuffer(splatData)
//       probeWebGPUCapability(options)
//   - Renderers & Unified Backend:
//       createAstroSplatWebGPURenderer(device, options)
//       createAstroSplatBackend(options)

import {
  CGS_SPLAT_HEADER_BYTES,
  CGS_SPLAT_RECORD_STRIDE_F32,
  ASTRO_SPLAT_MODE_OPTICALLY_THIN,
  ASTRO_SPLAT_MODE_BEER_LAMBERT,
  parseCgsSplatHeader,
  decodeProgressiveSplatPrefix,
  createAstroSplatWebGL2Renderer,
} from "./gaussianSplatRenderer.js";

export {
  ASTRO_SPLAT_MODE_OPTICALLY_THIN,
  ASTRO_SPLAT_MODE_BEER_LAMBERT,
};

export const ASTRO_SPLAT_WORKGROUP_SIZE = 256;
export const ASTRO_SPLAT_STORAGE_STRIDE_BYTES = CGS_SPLAT_RECORD_STRIDE_F32; // 64 bytes (16 x f32)
export const ASTRO_SPLAT_PROJECTED_STRIDE_BYTES = 64; // 4 x vec4<f32>
export const ASTRO_SPLAT_SORT_ENTRY_STRIDE_BYTES = 8; // 2 x u32
export const ASTRO_SPLAT_PROJECT_UNIFORMS_BYTES = 176;
export const ASTRO_SPLAT_RENDER_UNIFORMS_BYTES = 32;
export const ASTRO_SPLAT_BITONIC_UNIFORM_STRIDE_BYTES = 256; // WebGPU minUniformBufferOffsetAlignment

// Standard WebGPU GPUBufferUsage bitflags (defined locally for headless Node compatibility)
const GPU_USAGE_UNIFORM = 0x0040;
const GPU_USAGE_STORAGE = 0x0080;
const GPU_USAGE_COPY_DST = 0x0008;

// ---------------------------------------------------------------------------
// 1. WGSL Compute Shader: 3D->2D EWA Projection, Frustum Culling & Flux Renorm
// ---------------------------------------------------------------------------

export const ASTRO_SPLAT_PROJECT_WGSL = /* wgsl */ `
const TWO_PI: f32 = 6.283185307179586;
const MIN_SCALE: f32 = 1e-6;
const MIN_DET: f32 = 1e-12;
const MIN_EIGENVALUE: f32 = 1e-8;
const INVALID_SORT_KEY: u32 = 0xffffffffu;
const INVALID_SPLAT_INDEX: u32 = 0xffffffffu;

// 64-byte aligned 3D Gaussian GPU record (16 x f32 scalars avoid WGSL vec3
// 16-byte alignment padding drift). Carries physical weight and opacityKappa
// for exact Beer-Lambert optical depth tau = kappa * w * G.
struct AstroGaussianSplat {
  px: f32,
  py: f32,
  pz: f32,
  sx: f32,
  sy: f32,
  sz: f32,
  qx: f32,
  qy: f32,
  qz: f32,
  qw: f32,
  r: f32,
  g: f32,
  b: f32,
  a: f32,
  weight: f32,
  opacityKappa: f32,
};

// 64-byte aligned projected 2D EWA splat consumed by ASTRO_SPLAT_RENDER_WGSL.
struct ProjectedSplat {
  ndcCenter: vec4<f32>,    // xy: NDC center, z: NDC depth, w: visible flag (1.0 or 0.0)
  axesPx: vec4<f32>,       // xy: majorAxis (px), zw: minorAxis (px)
  conicAndFlux: vec4<f32>, // xyz: conic (invCov2D), w: retainedMass-renormalized flux weight
  color: vec4<f32>,        // rgba
};

struct SortEntry {
  key: u32,
  index: u32,
};

struct ProjectUniforms {
  viewMatrix: mat4x4<f32>,
  projMatrix: mat4x4<f32>,
  viewport: vec2<f32>,
  focal: vec2<f32>,
  sigmaRadius: f32,
  lowPassVar: f32,
  splatCount: u32,
  paddedCount: u32,
  sortOrder: u32,      // 0u = back-to-front (ascending zCam), 1u = front-to-back
  dimmingFactor: f32,
  mode: u32,           // 0u = optically-thin, 1u = beer-lambert
  _pad0: u32,
};

@group(0) @binding(0) var<uniform> u: ProjectUniforms;
@group(0) @binding(1) var<storage, read> rawSplats: array<AstroGaussianSplat>;
@group(0) @binding(2) var<storage, read_write> projectedSplats: array<ProjectedSplat>;
@group(0) @binding(3) var<storage, read_write> sortEntries: array<SortEntry>;

fn quatToMat3(q: vec4<f32>) -> mat3x3<f32> {
  let len = length(q);
  let nq = select(vec4<f32>(0.0, 0.0, 0.0, 1.0), q / len, len > 1e-8);
  let x = nq.x;
  let y = nq.y;
  let z = nq.z;
  let w = nq.w;
  let xx = 2.0 * x * x;
  let yy = 2.0 * y * y;
  let zz = 2.0 * z * z;
  let xy = 2.0 * x * y;
  let xz = 2.0 * x * z;
  let yz = 2.0 * y * z;
  let xw = 2.0 * x * w;
  let yw = 2.0 * y * w;
  let zw = 2.0 * z * w;
  // WGSL mat3x3 is column-major: mat3x3(col0, col1, col2)
  return mat3x3<f32>(
    vec3<f32>(1.0 - (yy + zz), xy + zw, xz - yw),
    vec3<f32>(xy - zw, 1.0 - (xx + zz), yz + xw),
    vec3<f32>(xz + yw, yz - xw, 1.0 - (xx + yy))
  );
}

fn floatToSortableU32(val: f32) -> u32 {
  let bits = bitcast<u32>(val);
  let mask = select(0x80000000u, 0xffffffffu, (bits & 0x80000000u) != 0u);
  return bits ^ mask;
}

fn isFiniteF32(v: f32) -> bool {
  return (v >= -3.4e38) && (v <= 3.4e38);
}

fn isFiniteVec3(v: vec3<f32>) -> bool {
  return isFiniteF32(v.x) && isFiniteF32(v.y) && isFiniteF32(v.z);
}

fn writeCulledSplat(idx: u32) {
  projectedSplats[idx] = ProjectedSplat(
    vec4<f32>(0.0, 0.0, 2.0, 0.0),
    vec4<f32>(0.0, 0.0, 0.0, 0.0),
    vec4<f32>(1.0, 0.0, 1.0, 0.0),
    vec4<f32>(0.0, 0.0, 0.0, 0.0)
  );
  sortEntries[idx] = SortEntry(INVALID_SORT_KEY, idx);
}

@compute @workgroup_size(256, 1, 1)
fn main(@builtin(global_invocation_id) globalId: vec3<u32>) {
  let idx = globalId.x;
  if (idx >= u.paddedCount) {
    return;
  }

  // Pad trailing slots up to power-of-two size for bitonic sort
  if (idx >= u.splatCount) {
    sortEntries[idx] = SortEntry(INVALID_SORT_KEY, INVALID_SPLAT_INDEX);
    return;
  }

  let s = rawSplats[idx];
  let pos = vec3<f32>(s.px, s.py, s.pz);
  let rawScale = vec3<f32>(s.sx, s.sy, s.sz);
  if (
    !isFiniteVec3(pos) ||
    !isFiniteVec3(rawScale) ||
    !isFiniteF32(s.qx) ||
    !isFiniteF32(s.qy) ||
    !isFiniteF32(s.qz) ||
    !isFiniteF32(s.qw) ||
    !isFiniteF32(s.weight) ||
    !isFiniteF32(s.opacityKappa)
  ) {
    writeCulledSplat(idx);
    return;
  }

  let camPos = u.viewMatrix * vec4<f32>(pos, 1.0);

  // Near-plane culling (camera looks along -Z); negated comparison rejects NaN
  if (!(camPos.z < -1e-4) || !isFiniteVec3(camPos.xyz)) {
    writeCulledSplat(idx);
    return;
  }

  let clipCenter = u.projMatrix * camPos;
  if (!(abs(clipCenter.w) >= 1e-6) || !isFiniteF32(clipCenter.w)) {
    writeCulledSplat(idx);
    return;
  }
  let ndcCenter = clipCenter.xyz / clipCenter.w;
  if (!isFiniteVec3(ndcCenter)) {
    writeCulledSplat(idx);
    return;
  }

  // 3D anisotropic covariance Sigma_3D = R * S * S^T * R^T
  let rot = quatToMat3(vec4<f32>(s.qx, s.qy, s.qz, s.qw));
  let safeScale = max(vec3<f32>(s.sx, s.sy, s.sz), vec3<f32>(MIN_SCALE));
  let M = mat3x3<f32>(
    rot[0] * safeScale.x,
    rot[1] * safeScale.y,
    rot[2] * safeScale.z
  );
  let cov3d = M * transpose(M);

  // Camera-space 3D covariance Sigma_cam = W * Sigma_3D * W^T
  let W = mat3x3<f32>(
    u.viewMatrix[0].xyz,
    u.viewMatrix[1].xyz,
    u.viewMatrix[2].xyz
  );
  let covCam = W * cov3d * transpose(W);

  // Local affine perspective EWA Jacobian J at camera-space center
  let z = max(1e-4, -camPos.z);
  let invZ = 1.0 / z;
  let invZ2 = invZ * invZ;
  let j00 = u.focal.x * invZ;
  let j02 = u.focal.x * camPos.x * invZ2;
  let j11 = u.focal.y * invZ;
  let j12 = u.focal.y * camPos.y * invZ2;

  let c00 = covCam[0][0];
  let c01 = covCam[1][0];
  let c02 = covCam[2][0];
  let c11 = covCam[1][1];
  let c12 = covCam[2][1];
  let c22 = covCam[2][2];

  let jc00 = j00 * c00 + j02 * c02;
  let jc01 = j00 * c01 + j02 * c12;
  let jc02 = j00 * c02 + j02 * c22;
  let jc11 = j11 * c11 + j12 * c12;
  let jc12 = j11 * c12 + j12 * c22;

  let cxx = jc00 * j00 + jc02 * j02 + u.lowPassVar;
  let cxy = jc01 * j11 + jc02 * j12;
  let cyy = jc11 * j11 + jc12 * j12 + u.lowPassVar;

  let det = max(MIN_DET, cxx * cyy - cxy * cxy);
  let invDet = 1.0 / det;
  let conic = vec3<f32>(cyy * invDet, -cxy * invDet, cxx * invDet);

  // Numerically stable symmetric 2x2 eigen-decomposition
  let mid = 0.5 * (cxx + cyy);
  let halfDiff = 0.5 * (cxx - cyy);
  let disc = length(vec2<f32>(halfDiff, cxy));
  let lambda1 = max(MIN_EIGENVALUE, mid + disc);
  let lambda2 = max(MIN_EIGENVALUE, mid - disc);

  var e1: vec2<f32>;
  if (abs(cxy) <= 1e-12 * lambda1) {
    e1 = select(vec2<f32>(0.0, 1.0), vec2<f32>(1.0, 0.0), cxx >= cyy);
  } else if (cxx >= cyy) {
    e1 = normalize(vec2<f32>(lambda1 - cyy, cxy));
  } else {
    e1 = normalize(vec2<f32>(cxy, lambda1 - cxx));
  }
  let e2 = vec2<f32>(-e1.y, e1.x);

  let sigmaRadius = max(0.5, u.sigmaRadius);
  let majorAxis = e1 * (sigmaRadius * sqrt(lambda1));
  let minorAxis = e2 * (sigmaRadius * sqrt(lambda2));

  // Frustum culling using projected 2D bounding extent in NDC (negated comparisons reject NaN)
  let safeViewport = max(u.viewport, vec2<f32>(1.0, 1.0));
  let extentPx = abs(majorAxis) + abs(minorAxis);
  let extentNdc = (2.0 * extentPx) / safeViewport;
  if (
    !(ndcCenter.x + extentNdc.x >= -1.0) ||
    !(ndcCenter.x - extentNdc.x <= 1.0) ||
    !(ndcCenter.y + extentNdc.y >= -1.0) ||
    !(ndcCenter.y - extentNdc.y <= 1.0) ||
    !(ndcCenter.z >= -1.0) ||
    !(ndcCenter.z <= 1.0) ||
    !isFiniteF32(det) ||
    !isFiniteVec3(conic)
  ) {
    writeCulledSplat(idx);
    return;
  }

  // Exact retained-mass renormalization inside sigmaRadius truncation disk.
  // In optically-thin mode (u.mode == 0u): flux = w * truncNorm * G.
  // In Beer-Lambert mode (u.mode != 0u): optical depth tau = kappa * w * truncNorm * G.
  let r2 = sigmaRadius * sigmaRadius;
  let retainedMass = max(1e-6, 1.0 - exp(-0.5 * r2));
  let norm2D = 1.0 / (TWO_PI * sqrt(det));
  let truncNorm = norm2D / retainedMass;
  let effectiveWeight = select(
    max(0.0, s.weight),
    max(0.0, s.weight) * max(0.0, s.opacityKappa),
    u.mode != 0u
  );
  let renormalizedFluxWeight = effectiveWeight * truncNorm;

  // Remap OpenGL/WebGL [-1, 1] NDC depth to WebGPU [0, 1] clip-space depth so
  // shared projection matrices never clip near-half splats where z_ndc < 0.
  let webgpuDepth = 0.5 * ndcCenter.z + 0.5;

  projectedSplats[idx] = ProjectedSplat(
    vec4<f32>(ndcCenter.x, ndcCenter.y, webgpuDepth, 1.0),
    vec4<f32>(majorAxis.x, majorAxis.y, minorAxis.x, minorAxis.y),
    vec4<f32>(conic.x, conic.y, conic.z, renormalizedFluxWeight),
    vec4<f32>(s.r, s.g, s.b, s.a)
  );

  // Order-preserving uint32 depth key for Beer-Lambert bitonic sort
  let baseKey = floatToSortableU32(camPos.z);
  let sortKey = select(baseKey, ~baseKey, u.sortOrder != 0u);
  sortEntries[idx] = SortEntry(sortKey, idx);
}
`;

// ---------------------------------------------------------------------------
// 2. WGSL Compute Shader: Bitonic Depth Sort (Beer-Lambert Only)
// ---------------------------------------------------------------------------

export const ASTRO_SPLAT_BITONIC_SORT_WGSL = /* wgsl */ `
struct SortEntry {
  key: u32,
  index: u32,
};

struct BitonicSortUniforms {
  count: u32,
  stage: u32,
  step: u32,
  _pad0: u32,
};

@group(0) @binding(0) var<uniform> params: BitonicSortUniforms;
@group(0) @binding(1) var<storage, read_write> sortEntries: array<SortEntry>;

@compute @workgroup_size(256, 1, 1)
fn main(@builtin(global_invocation_id) globalId: vec3<u32>) {
  let idx = globalId.x;
  if (idx >= params.count) {
    return;
  }

  let ixj = idx ^ params.step;
  if (ixj > idx && ixj < params.count) {
    let a = sortEntries[idx];
    let b = sortEntries[ixj];
    let ascending = (idx & params.stage) == 0u;
    let shouldSwap = select(a.key < b.key, a.key > b.key, ascending);
    if (shouldSwap) {
      sortEntries[idx] = b;
      sortEntries[ixj] = a;
    }
  }
}
`;

// ---------------------------------------------------------------------------
// 3. WGSL Instanced Render Shader: Exact EWA Optically-Thin & Beer-Lambert
// ---------------------------------------------------------------------------

export const ASTRO_SPLAT_RENDER_WGSL = /* wgsl */ `
struct ProjectedSplat {
  ndcCenter: vec4<f32>,
  axesPx: vec4<f32>,
  conicAndFlux: vec4<f32>,
  color: vec4<f32>,
};

struct SortEntry {
  key: u32,
  index: u32,
};

struct RenderUniforms {
  viewport: vec2<f32>,
  sigmaRadius: f32,
  dimmingFactor: f32,
  splatCount: u32,
  mode: u32,             // 0u = optically-thin (additive), 1u = beer-lambert (alpha-blended)
  useSortedIndices: u32, // 0u = direct instanceIndex, 1u = sortEntries[instanceIndex].index
  _pad0: u32,
};

@group(0) @binding(0) var<uniform> u: RenderUniforms;
@group(0) @binding(1) var<storage, read> projectedSplats: array<ProjectedSplat>;
@group(0) @binding(2) var<storage, read> sortEntries: array<SortEntry>;

struct VertexOut {
  @builtin(position) position: vec4<f32>,
  @location(0) deltaPx: vec2<f32>,
  @location(1) conic: vec3<f32>,
  @location(2) renormalizedFluxWeight: f32,
  @location(3) color: vec4<f32>,
};

@vertex
fn vs_main(
  @builtin(vertex_index) vertexIndex: u32,
  @builtin(instance_index) instanceIndex: u32
) -> VertexOut {
  var out: VertexOut;

  let splatIdx = select(instanceIndex, sortEntries[instanceIndex].index, u.useSortedIndices != 0u);
  if (splatIdx >= u.splatCount) {
    out.position = vec4<f32>(0.0, 0.0, 2.0, 1.0);
    out.deltaPx = vec2<f32>(0.0, 0.0);
    out.conic = vec3<f32>(1.0, 0.0, 1.0);
    out.renormalizedFluxWeight = 0.0;
    out.color = vec4<f32>(0.0, 0.0, 0.0, 0.0);
    return out;
  }

  let proj = projectedSplats[splatIdx];
  if (proj.ndcCenter.w < 0.5) {
    out.position = vec4<f32>(0.0, 0.0, 2.0, 1.0);
    out.deltaPx = vec2<f32>(0.0, 0.0);
    out.conic = vec3<f32>(1.0, 0.0, 1.0);
    out.renormalizedFluxWeight = 0.0;
    out.color = vec4<f32>(0.0, 0.0, 0.0, 0.0);
    return out;
  }

  var quadCorners = array<vec2<f32>, 4>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>(1.0, -1.0),
    vec2<f32>(-1.0, 1.0),
    vec2<f32>(1.0, 1.0)
  );
  let corner = quadCorners[vertexIndex & 3u];
  let majorAxis = proj.axesPx.xy;
  let minorAxis = proj.axesPx.zw;
  let offsetPx = corner.x * majorAxis + corner.y * minorAxis;

  let safeViewport = max(u.viewport, vec2<f32>(1.0, 1.0));
  let offsetNdc = (2.0 * offsetPx) / safeViewport;

  out.position = vec4<f32>(proj.ndcCenter.xy + offsetNdc, proj.ndcCenter.z, 1.0);
  out.deltaPx = offsetPx;
  out.conic = proj.conicAndFlux.xyz;
  out.renormalizedFluxWeight = proj.conicAndFlux.w;
  out.color = proj.color;
  return out;
}

@fragment
fn fs_main(in: VertexOut) -> @location(0) vec4<f32> {
  let covInvDelta = vec2<f32>(
    in.conic.x * in.deltaPx.x + in.conic.y * in.deltaPx.y,
    in.conic.y * in.deltaPx.x + in.conic.z * in.deltaPx.y
  );
  let quad = dot(in.deltaPx, covInvDelta);
  let sigmaRadius = max(0.5, u.sigmaRadius);
  let r2 = sigmaRadius * sigmaRadius;
  if (!(quad <= r2)) {
    discard;
  }

  let g = exp(-0.5 * quad);
  if (u.mode == 0u) {
    // Optically-thin additive mode: exact flux-conserving column density / SB
    let intensity = max(0.0, in.renormalizedFluxWeight) * g * u.dimmingFactor;
    if (!(intensity >= 0.0 && intensity <= 3.4e38)) {
      discard;
    }
    return vec4<f32>(in.color.rgb * intensity, intensity);
  } else {
    // Beer-Lambert dust/star radiative transfer: alpha = 1 - exp(-tau)
    let tau = max(0.0, in.renormalizedFluxWeight) * g;
    let alpha = clamp(1.0 - exp(-tau), 0.0, 0.9999) * clamp(in.color.a, 0.0, 1.0);
    if (!(alpha > 1e-5)) {
      discard;
    }
    return vec4<f32>(in.color.rgb * alpha * u.dimmingFactor, alpha);
  }
}
`;

// ---------------------------------------------------------------------------
// 4. Pure-JS Helpers: Power-of-Two Padding, Bitonic Schedule, CGSSPLT1 Packing
// ---------------------------------------------------------------------------

/**
 * Compute the smallest power of two >= n (returns 0 for n <= 0).
 * Used to pad bitonic sort storage buffers cleanly.
 *
 * @param {number} n
 * @returns {number}
 */
export function nextPowerOfTwo(n) {
  const count = Math.floor(Number(n) || 0);
  if (count <= 0) return 0;
  if (count === 1) return 1;
  let p = 1;
  while (p < count) {
    p *= 2;
  }
  return p;
}

/**
 * Compute the full GPU bitonic sort dispatch schedule for `splatCount` splats.
 * Returns zero passes for `splatCount <= 1`.
 *
 * @param {number} splatCount
 * @param {number} [workgroupSize=ASTRO_SPLAT_WORKGROUP_SIZE]
 * @returns {{
 *   splatCount: number,
 *   paddedCount: number,
 *   workgroupSize: number,
 *   dispatchCount: number,
 *   passCount: number,
 *   passes: Array<{ stage: number, step: number }>,
 * }}
 */
export function computeBitonicSortSchedule(splatCount, workgroupSize = ASTRO_SPLAT_WORKGROUP_SIZE) {
  const count = Math.max(0, Math.floor(Number(splatCount) || 0));
  const wg = Math.max(1, Math.floor(Number(workgroupSize) || ASTRO_SPLAT_WORKGROUP_SIZE));
  if (count <= 1) {
    return {
      splatCount: count,
      paddedCount: count,
      workgroupSize: wg,
      dispatchCount: count === 1 ? 1 : 0,
      passCount: 0,
      passes: [],
    };
  }

  const paddedCount = nextPowerOfTwo(count);
  const dispatchCount = Math.ceil(paddedCount / wg);
  const passes = [];
  for (let stage = 2; stage <= paddedCount; stage *= 2) {
    for (let step = stage >>> 1; step >= 1; step >>>= 1) {
      passes.push({ stage, step });
    }
  }

  return {
    splatCount: count,
    paddedCount,
    workgroupSize: wg,
    dispatchCount,
    passCount: passes.length,
    passes,
  };
}

/**
 * Pack either a decoded SoA splat object or a raw `CGSSPLT1` binary buffer
 * into a 64-byte-strided `Float32Array` matching `AstroGaussianSplat` in WGSL
 * and `CGSSPLT1` payload records byte-for-byte.
 *
 * @param {object|ArrayBuffer|ArrayBufferView} splatData
 * @returns {{ count: number, buffer: Float32Array, byteLength: number }}
 */
export function packSplatsToWebGPUStorageBuffer(splatData) {
  if (splatData instanceof ArrayBuffer || ArrayBuffer.isView(splatData)) {
    const decoded = decodeProgressiveSplatPrefix(splatData, 1.0, {
      verifyPayloadCrc: false,
    });
    return packSplatsToWebGPUStorageBuffer(decoded);
  }

  const count = Math.max(
    0,
    Math.floor(
      splatData?.count != null
        ? splatData.count
        : (splatData?.positions?.length || 0) / 3,
    ),
  );
  const out = new Float32Array(count * 16);
  if (count === 0) {
    return { count: 0, buffer: out, byteLength: 0 };
  }

  const positions = splatData.positions;
  const scales = splatData.scales;
  const quaternions = splatData.quaternions;
  const colors = splatData.colors;
  const weights = splatData.weights;
  const opacityKappas = splatData.opacityKappas;

  for (let i = 0; i < count; i++) {
    const fOff = i * 16;
    const p3 = i * 3;
    const p4 = i * 4;

    out[fOff + 0] = positions ? Number(positions[p3 + 0]) || 0 : 0;
    out[fOff + 1] = positions ? Number(positions[p3 + 1]) || 0 : 0;
    out[fOff + 2] = positions ? Number(positions[p3 + 2]) || 0 : 0;

    out[fOff + 3] = scales ? Number(scales[p3 + 0]) || 1 : 1;
    out[fOff + 4] = scales ? Number(scales[p3 + 1]) || 1 : 1;
    out[fOff + 5] = scales ? Number(scales[p3 + 2]) || 1 : 1;

    out[fOff + 6] = quaternions ? Number(quaternions[p4 + 0]) || 0 : 0;
    out[fOff + 7] = quaternions ? Number(quaternions[p4 + 1]) || 0 : 0;
    out[fOff + 8] = quaternions ? Number(quaternions[p4 + 2]) || 0 : 0;
    out[fOff + 9] = quaternions ? Number(quaternions[p4 + 3]) : 1;

    out[fOff + 10] = colors ? Number(colors[p4 + 0]) : 1;
    out[fOff + 11] = colors ? Number(colors[p4 + 1]) : 1;
    out[fOff + 12] = colors ? Number(colors[p4 + 2]) : 1;
    out[fOff + 13] = colors ? Number(colors[p4 + 3]) : 1;

    out[fOff + 14] = weights ? Number(weights[i]) : 1;
    out[fOff + 15] = opacityKappas != null ? Number(opacityKappas[i]) : 1;
  }

  return { count, buffer: out, byteLength: out.byteLength };
}

// ---------------------------------------------------------------------------
// 5. Non-Throwing WebGPU Capability Probe
// ---------------------------------------------------------------------------

/**
 * Safely probe WebGPU availability without ever throwing.
 *
 * @param {object} [options]
 * @param {GPU} [options.gpu] optional injected navigator.gpu for testing
 * @param {'high-performance'|'low-power'} [options.powerPreference='high-performance']
 * @returns {Promise<{ available: boolean, adapter: any, preferredFormat: string, reason: string }>}
 */
export async function probeWebGPUCapability(options = {}) {
  try {
    let gpu = options.gpu;
    if (gpu === undefined) {
      gpu = typeof navigator !== "undefined" && navigator ? navigator.gpu : null;
    }
    if (!gpu || typeof gpu.requestAdapter !== "function") {
      return {
        available: false,
        adapter: null,
        preferredFormat: "bgra8unorm",
        reason: "navigator.gpu unavailable",
      };
    }

    const adapter = await gpu.requestAdapter({
      powerPreference: options.powerPreference || "high-performance",
    });
    if (!adapter || typeof adapter.requestDevice !== "function") {
      return {
        available: false,
        adapter: null,
        preferredFormat: "bgra8unorm",
        reason: "WebGPU adapter unavailable",
      };
    }

    let preferredFormat = "bgra8unorm";
    try {
      if (typeof gpu.getPreferredCanvasFormat === "function") {
        preferredFormat = gpu.getPreferredCanvasFormat() || "bgra8unorm";
      }
    } catch {
      preferredFormat = "bgra8unorm";
    }

    return {
      available: true,
      adapter,
      preferredFormat,
      reason: "ok",
    };
  } catch (err) {
    return {
      available: false,
      adapter: null,
      preferredFormat: "bgra8unorm",
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}

// ---------------------------------------------------------------------------
// 6. WebGPU Compute + Instanced Render Astro-3DGS Renderer
// ---------------------------------------------------------------------------

/**
 * Create a WebGPU compute + instanced render Astro-3DGS renderer.
 * Tracks every allocated GPUBuffer and guarantees deterministic zero-leak
 * teardown on `dispose()`.
 *
 * @param {GPUDevice} device
 * @param {object} [options]
 * @param {'optically-thin'|'beer-lambert'} [options.mode='optically-thin']
 * @param {number} [options.sigmaRadius=3.0]
 * @param {number} [options.lowPassVar=0.3]
 * @param {string} [options.format='bgra8unorm']
 * @param {GPUCanvasContext|null} [options.context=null]
 * @param {(info: any) => void} [options.onDeviceLost]
 */
export function createAstroSplatWebGPURenderer(device, options = {}) {
  if (!device || typeof device.createShaderModule !== "function") {
    throw new Error("createAstroSplatWebGPURenderer requires a valid GPUDevice");
  }

  let mode = options.mode === ASTRO_SPLAT_MODE_BEER_LAMBERT
    ? ASTRO_SPLAT_MODE_BEER_LAMBERT
    : ASTRO_SPLAT_MODE_OPTICALLY_THIN;
  let sigmaRadius = Math.max(0.5, Number.isFinite(options.sigmaRadius) ? options.sigmaRadius : 3.0);
  let lowPassVar = Math.max(0.0, Number.isFinite(options.lowPassVar) ? options.lowPassVar : 0.3);
  const targetFormat = options.format || "bgra8unorm";
  const canvasContext = options.context || null;

  let disposed = false;
  let deviceLost = false;
  let splatCount = 0;
  let paddedSortCount = 0;

  // Track every allocated GPUBuffer for deterministic zero-leak disposal
  const activeBuffers = new Set();

  function trackBuffer(descriptor) {
    const buf = device.createBuffer(descriptor);
    activeBuffers.add(buf);
    return buf;
  }

  function releaseBuffer(buf) {
    if (!buf) return;
    if (activeBuffers.has(buf)) {
      activeBuffers.delete(buf);
    }
    if (typeof buf.destroy === "function") {
      buf.destroy();
    }
  }

  function ensureUsable() {
    if (disposed) {
      throw new Error("Astro-3DGS WebGPU renderer has been disposed");
    }
    if (deviceLost) {
      throw new Error("Astro-3DGS WebGPU device has been lost");
    }
  }

  // Listen to GPUDevice.lost if available
  if (device.lost && typeof device.lost.then === "function") {
    device.lost.then((info) => {
      deviceLost = true;
      if (!disposed && typeof options.onDeviceLost === "function") {
        options.onDeviceLost(info);
      }
    }).catch(() => {
      deviceLost = true;
    });
  }

  // Compile WGSL shader modules
  const projectModule = device.createShaderModule({
    label: "astro-3dgs-project-wgsl",
    code: ASTRO_SPLAT_PROJECT_WGSL,
  });
  const bitonicModule = device.createShaderModule({
    label: "astro-3dgs-bitonic-sort-wgsl",
    code: ASTRO_SPLAT_BITONIC_SORT_WGSL,
  });
  const renderModule = device.createShaderModule({
    label: "astro-3dgs-render-wgsl",
    code: ASTRO_SPLAT_RENDER_WGSL,
  });

  // Compute pipelines
  const projectPipeline = device.createComputePipeline({
    label: "astro-3dgs-project-pipeline",
    layout: "auto",
    compute: {
      module: projectModule,
      entryPoint: "main",
    },
  });

  const bitonicBindGroupLayout = typeof device.createBindGroupLayout === "function"
    ? device.createBindGroupLayout({
        label: "astro-3dgs-bitonic-bgl",
        entries: [
          {
            binding: 0,
            visibility: 4, // GPUShaderStage.COMPUTE
            buffer: { type: "uniform", hasDynamicOffset: true },
          },
          {
            binding: 1,
            visibility: 4, // GPUShaderStage.COMPUTE
            buffer: { type: "storage" },
          },
        ],
      })
    : null;

  const bitonicPipelineLayout = bitonicBindGroupLayout && typeof device.createPipelineLayout === "function"
    ? device.createPipelineLayout({
        label: "astro-3dgs-bitonic-pl",
        bindGroupLayouts: [bitonicBindGroupLayout],
      })
    : "auto";

  const bitonicSortPipeline = device.createComputePipeline({
    label: "astro-3dgs-bitonic-sort-pipeline",
    layout: bitonicPipelineLayout,
    compute: {
      module: bitonicModule,
      entryPoint: "main",
    },
  });

  function makeRenderPipeline(label, blend) {
    return device.createRenderPipeline({
      label,
      layout: "auto",
      vertex: {
        module: renderModule,
        entryPoint: "vs_main",
      },
      fragment: {
        module: renderModule,
        entryPoint: "fs_main",
        targets: [
          {
            format: targetFormat,
            blend,
          },
        ],
      },
      primitive: {
        topology: "triangle-strip",
      },
    });
  }

  const thinRenderPipeline = makeRenderPipeline("astro-3dgs-render-thin", {
    color: { srcFactor: "one", dstFactor: "one", operation: "add" },
    alpha: { srcFactor: "one", dstFactor: "one", operation: "add" },
  });

  const beerLambertRenderPipeline = makeRenderPipeline("astro-3dgs-render-beer-lambert", {
    color: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" },
    alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" },
  });

  // Persistent uniform buffers
  const projectUniformBuffer = trackBuffer({
    label: "astro-3dgs-project-uniforms",
    size: ASTRO_SPLAT_PROJECT_UNIFORMS_BYTES,
    usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
  });

  const renderUniformBuffer = trackBuffer({
    label: "astro-3dgs-render-uniforms",
    size: ASTRO_SPLAT_RENDER_UNIFORMS_BYTES,
    usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
  });

  // Dynamic storage buffers (reallocated cleanly when splat count grows)
  let splatStorageBuffer = null;
  let projectedBuffer = null;
  let sortBuffer = null;
  let bitonicUniformBuffer = null;
  let bitonicPassCapacity = 0;

  let projectBindGroup = null;
  let bitonicBindGroup = null;
  let thinRenderBindGroup = null;
  let beerLambertRenderBindGroup = null;

  const projectUniformScratch = new ArrayBuffer(ASTRO_SPLAT_PROJECT_UNIFORMS_BYTES);
  const projectUniformF32 = new Float32Array(projectUniformScratch);
  const projectUniformU32 = new Uint32Array(projectUniformScratch);

  const renderUniformScratch = new ArrayBuffer(ASTRO_SPLAT_RENDER_UNIFORMS_BYTES);
  const renderUniformF32 = new Float32Array(renderUniformScratch);
  const renderUniformU32 = new Uint32Array(renderUniformScratch);

  function rebuildBindGroups() {
    if (!splatStorageBuffer || !projectedBuffer || !sortBuffer) {
      projectBindGroup = null;
      bitonicBindGroup = null;
      thinRenderBindGroup = null;
      beerLambertRenderBindGroup = null;
      return;
    }

    projectBindGroup = device.createBindGroup({
      label: "astro-3dgs-project-bg",
      layout: projectPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: projectUniformBuffer } },
        { binding: 1, resource: { buffer: splatStorageBuffer } },
        { binding: 2, resource: { buffer: projectedBuffer } },
        { binding: 3, resource: { buffer: sortBuffer } },
      ],
    });

    if (bitonicUniformBuffer) {
      bitonicBindGroup = device.createBindGroup({
        label: "astro-3dgs-bitonic-bg",
        layout: bitonicBindGroupLayout || bitonicSortPipeline.getBindGroupLayout(0),
        entries: [
          {
            binding: 0,
            resource: {
              buffer: bitonicUniformBuffer,
              offset: 0,
              size: 16,
            },
          },
          { binding: 1, resource: { buffer: sortBuffer } },
        ],
      });
    } else {
      bitonicBindGroup = null;
    }

    thinRenderBindGroup = device.createBindGroup({
      label: "astro-3dgs-render-thin-bg",
      layout: thinRenderPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: renderUniformBuffer } },
        { binding: 1, resource: { buffer: projectedBuffer } },
        { binding: 2, resource: { buffer: sortBuffer } },
      ],
    });

    beerLambertRenderBindGroup = device.createBindGroup({
      label: "astro-3dgs-render-beer-lambert-bg",
      layout: beerLambertRenderPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: renderUniformBuffer } },
        { binding: 1, resource: { buffer: projectedBuffer } },
        { binding: 2, resource: { buffer: sortBuffer } },
      ],
    });
  }

  function allocateSplatBuffers(count) {
    releaseBuffer(splatStorageBuffer);
    releaseBuffer(projectedBuffer);
    releaseBuffer(sortBuffer);
    splatStorageBuffer = null;
    projectedBuffer = null;
    sortBuffer = null;

    if (count <= 0) {
      paddedSortCount = 0;
      rebuildBindGroups();
      return;
    }

    const schedule = computeBitonicSortSchedule(count);
    paddedSortCount = Math.max(1, schedule.paddedCount);

    splatStorageBuffer = trackBuffer({
      label: "astro-3dgs-raw-splats",
      size: count * ASTRO_SPLAT_STORAGE_STRIDE_BYTES,
      usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_DST,
    });

    projectedBuffer = trackBuffer({
      label: "astro-3dgs-projected-splats",
      size: count * ASTRO_SPLAT_PROJECTED_STRIDE_BYTES,
      usage: GPU_USAGE_STORAGE,
    });

    sortBuffer = trackBuffer({
      label: "astro-3dgs-sort-entries",
      size: paddedSortCount * ASTRO_SPLAT_SORT_ENTRY_STRIDE_BYTES,
      usage: GPU_USAGE_STORAGE,
    });

    // Allocate or grow the dynamic-offset bitonic uniform buffer cleanly
    const neededPasses = Math.max(1, schedule.passCount);
    if (!bitonicUniformBuffer || neededPasses > bitonicPassCapacity) {
      releaseBuffer(bitonicUniformBuffer);
      bitonicPassCapacity = neededPasses;
      bitonicUniformBuffer = trackBuffer({
        label: "astro-3dgs-bitonic-uniforms",
        size: bitonicPassCapacity * ASTRO_SPLAT_BITONIC_UNIFORM_STRIDE_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
    }

    // Pre-populate bitonic uniform slices for every (stage, step) pass
    if (schedule.passCount > 0) {
      const paramTable = new Uint32Array(
        (schedule.passCount * ASTRO_SPLAT_BITONIC_UNIFORM_STRIDE_BYTES) / 4,
      );
      const strideU32 = ASTRO_SPLAT_BITONIC_UNIFORM_STRIDE_BYTES / 4;
      for (let i = 0; i < schedule.passCount; i++) {
        const off = i * strideU32;
        paramTable[off + 0] = schedule.paddedCount;
        paramTable[off + 1] = schedule.passes[i].stage;
        paramTable[off + 2] = schedule.passes[i].step;
        paramTable[off + 3] = 0;
      }
      device.queue.writeBuffer(bitonicUniformBuffer, 0, paramTable);
    }

    rebuildBindGroups();
  }

  /**
   * Upload splats (SoA object or raw CGSSPLT1 buffer) to WebGPU storage buffers
   * in place without resetting camera, orbit, or user overlays.
   */
  function uploadSplats(splatData) {
    ensureUsable();
    const packed = packSplatsToWebGPUStorageBuffer(splatData);
    splatCount = packed.count;
    allocateSplatBuffers(splatCount);
    if (splatCount > 0 && splatStorageBuffer) {
      device.queue.writeBuffer(splatStorageBuffer, 0, packed.buffer);
    }
    return {
      count: splatCount,
      paddedSortCount,
      preserveViewState: true,
    };
  }

  /**
   * Decode a progressive prefix of a `CGSSPLT1` buffer and hot-swap GPU storage
   * buffers in place without resetting camera, orbit, or user overlays.
   */
  function uploadProgressivePrefix(buffer, fraction = 1.0, decodeOpts = {}) {
    ensureUsable();
    const decoded = decodeProgressiveSplatPrefix(buffer, fraction, decodeOpts);
    uploadSplats(decoded);
    return decoded;
  }

  /**
   * Execute the WebGPU compute projection, optional bitonic depth sort
   * (Beer-Lambert only; completely bypassed in optically-thin mode), and
   * instanced EWA Gaussian render pass.
   */
  function render(frame) {
    ensureUsable();
    const activeMode = frame?.mode || mode;
    const isBeerLambert = activeMode === ASTRO_SPLAT_MODE_BEER_LAMBERT;
    if (splatCount === 0 || !projectBindGroup) {
      return {
        backend: "webgpu",
        mode: activeMode,
        splatCount: 0,
        sorted: false,
        bitonicPasses: 0,
      };
    }

    const activeSigmaRadius = Math.max(
      0.5,
      Number.isFinite(frame.sigmaRadius) ? frame.sigmaRadius : sigmaRadius,
    );
    const activeLowPassVar = Math.max(
      0.0,
      Number.isFinite(frame.lowPassVar) ? frame.lowPassVar : lowPassVar,
    );
    const dimmingFactor = frame.dimmingFactor ?? 1.0;
    const sortOrder = frame.order === "front-to-back" ? 1 : 0;

    // Populate ProjectUniforms (176 bytes)
    projectUniformF32.set(frame.viewMatrix, 0);
    projectUniformF32.set(frame.projMatrix, 16);
    projectUniformF32[32] = frame.viewport[0];
    projectUniformF32[33] = frame.viewport[1];
    projectUniformF32[34] = frame.focal[0];
    projectUniformF32[35] = frame.focal[1];
    projectUniformF32[36] = activeSigmaRadius;
    projectUniformF32[37] = activeLowPassVar;
    projectUniformU32[38] = splatCount >>> 0;
    projectUniformU32[39] = paddedSortCount >>> 0;
    projectUniformU32[40] = sortOrder >>> 0;
    projectUniformF32[41] = dimmingFactor;
    projectUniformU32[42] = isBeerLambert ? 1 : 0;
    projectUniformU32[43] = 0;
    device.queue.writeBuffer(projectUniformBuffer, 0, projectUniformScratch);

    // Populate RenderUniforms (32 bytes)
    const schedule = isBeerLambert
      ? computeBitonicSortSchedule(splatCount)
      : { passCount: 0, dispatchCount: 0, passes: [], paddedCount: paddedSortCount };
    const useSortedIndices = isBeerLambert && schedule.passCount > 0 ? 1 : 0;

    renderUniformF32[0] = frame.viewport[0];
    renderUniformF32[1] = frame.viewport[1];
    renderUniformF32[2] = activeSigmaRadius;
    renderUniformF32[3] = dimmingFactor;
    renderUniformU32[4] = splatCount >>> 0;
    renderUniformU32[5] = isBeerLambert ? 1 : 0;
    renderUniformU32[6] = useSortedIndices >>> 0;
    renderUniformU32[7] = 0;
    device.queue.writeBuffer(renderUniformBuffer, 0, renderUniformScratch);

    const encoder = device.createCommandEncoder({ label: "astro-3dgs-frame-encoder" });

    // Pass 1: Compute projection, EWA covariance, frustum culling, retainedMass renorm
    const projectPass = encoder.beginComputePass({ label: "astro-3dgs-project-pass" });
    projectPass.setPipeline(projectPipeline);
    projectPass.setBindGroup(0, projectBindGroup);
    const projectWorkgroups = Math.ceil(
      Math.max(splatCount, paddedSortCount) / ASTRO_SPLAT_WORKGROUP_SIZE,
    );
    projectPass.dispatchWorkgroups(projectWorkgroups, 1, 1);
    projectPass.end();

    // Pass 2: Bitonic depth sort (STRICTLY bypassed in optically-thin mode!)
    if (isBeerLambert && schedule.passCount > 0 && bitonicBindGroup) {
      const sortPass = encoder.beginComputePass({ label: "astro-3dgs-bitonic-sort-pass" });
      sortPass.setPipeline(bitonicSortPipeline);
      for (let i = 0; i < schedule.passCount; i++) {
        const dynOffset = i * ASTRO_SPLAT_BITONIC_UNIFORM_STRIDE_BYTES;
        sortPass.setBindGroup(0, bitonicBindGroup, [dynOffset]);
        sortPass.dispatchWorkgroups(schedule.dispatchCount, 1, 1);
      }
      sortPass.end();
    }

    // Pass 3: Instanced EWA Gaussian render pass (if a color target view is available)
    const colorView =
      frame.textureView ||
      (canvasContext && typeof canvasContext.getCurrentTexture === "function"
        ? canvasContext.getCurrentTexture().createView()
        : null);

    if (colorView) {
      const renderPass = encoder.beginRenderPass({
        label: "astro-3dgs-render-pass",
        colorAttachments: [
          {
            view: colorView,
            loadOp: frame.loadOp || "clear",
            storeOp: "store",
            clearValue: frame.clearValue || { r: 0, g: 0, b: 0, a: 0 },
          },
        ],
      });
      renderPass.setPipeline(isBeerLambert ? beerLambertRenderPipeline : thinRenderPipeline);
      renderPass.setBindGroup(0, isBeerLambert ? beerLambertRenderBindGroup : thinRenderBindGroup);
      renderPass.draw(4, splatCount, 0, 0);
      renderPass.end();
    }

    device.queue.submit([encoder.finish()]);

    return {
      backend: "webgpu",
      mode: activeMode,
      splatCount,
      sorted: useSortedIndices === 1,
      bitonicPasses: isBeerLambert ? schedule.passCount : 0,
    };
  }

  function setMode(nextMode) {
    if (
      nextMode !== ASTRO_SPLAT_MODE_OPTICALLY_THIN &&
      nextMode !== ASTRO_SPLAT_MODE_BEER_LAMBERT
    ) {
      throw new Error(`Invalid Astro-3DGS mode: ${nextMode}`);
    }
    mode = nextMode;
  }

  /**
   * Deterministically destroy all allocated GPUBuffers and clear references (idempotent).
   */
  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const buf of Array.from(activeBuffers)) {
      releaseBuffer(buf);
    }
    activeBuffers.clear();
    splatStorageBuffer = null;
    projectedBuffer = null;
    sortBuffer = null;
    bitonicUniformBuffer = null;
    projectBindGroup = null;
    bitonicBindGroup = null;
    thinRenderBindGroup = null;
    beerLambertRenderBindGroup = null;
    splatCount = 0;
    paddedSortCount = 0;
    bitonicPassCapacity = 0;
  }

  return {
    backend: "webgpu",
    uploadSplats,
    uploadProgressivePrefix,
    render,
    setMode,
    getMode: () => mode,
    getSplatCount: () => splatCount,
    isDisposed: () => disposed,
    isDeviceLost: () => deviceLost,
    getShaderSources: () => ({
      project: ASTRO_SPLAT_PROJECT_WGSL,
      bitonicSort: ASTRO_SPLAT_BITONIC_SORT_WGSL,
      render: ASTRO_SPLAT_RENDER_WGSL,
    }),
    getStats: () => ({
      backend: "webgpu",
      splatCount,
      paddedSortCount,
      activeBufferCount: activeBuffers.size,
      disposed,
      deviceLost,
    }),
    dispose,
  };
}

// ---------------------------------------------------------------------------
// 7. Unified Backend Factory with Safe Capability Detection & WebGL2 Fallback
// ---------------------------------------------------------------------------

/**
 * Create an Astro-3DGS rendering backend that non-throwingly probes WebGPU,
 * initializes the WebGPU WGSL compute pipeline when available, and cleanly
 * falls back to `createAstroSplatWebGL2Renderer(gl)` when WebGPU is absent,
 * disabled, fails initialization, or loses its GPUDevice at runtime.
 *
 * Guarantees zero GPU buffer leaks on `dispose()` across both backends and
 * across runtime device-loss fallback transitions.
 *
 * @param {object} [options]
 * @param {HTMLCanvasElement|null} [options.canvas]
 * @param {WebGL2RenderingContext|null} [options.gl]
 * @param {GPU|null} [options.gpu] optional injected navigator.gpu for testing
 * @param {boolean} [options.preferWebGPU=true]
 * @param {'optically-thin'|'beer-lambert'} [options.mode='optically-thin']
 * @param {number} [options.sigmaRadius=3.0]
 * @param {number} [options.lowPassVar=0.3]
 * @param {'high-performance'|'low-power'} [options.powerPreference='high-performance']
 * @param {(reason: string) => void} [options.onFallback]
 */
export async function createAstroSplatBackend(options = {}) {
  const preferWebGPU = options.preferWebGPU !== false;
  let activeBackend = null;
  let activeKind = "none";
  let activeCanvas = options.canvas || null;
  let webgpuContextAcquired = false;
  let fallbackReason = null;
  let disposed = false;
  let lastUploadedSplats = null;
  let currentMode = options.mode === ASTRO_SPLAT_MODE_BEER_LAMBERT
    ? ASTRO_SPLAT_MODE_BEER_LAMBERT
    : ASTRO_SPLAT_MODE_OPTICALLY_THIN;

  function isRawCgsBuffer(data) {
    return data instanceof ArrayBuffer || ArrayBuffer.isView(data);
  }

  function createFallbackCanvasCandidate(sourceCanvas) {
    if (typeof options.createFallbackCanvas === "function") {
      return options.createFallbackCanvas(sourceCanvas);
    }
    if (options.fallbackCanvas) {
      return options.fallbackCanvas;
    }
    const doc = sourceCanvas?.ownerDocument || (typeof document !== "undefined" ? document : null);
    if (doc && typeof doc.createElement === "function") {
      const replacement = doc.createElement("canvas");
      if (sourceCanvas) {
        if (typeof sourceCanvas.width === "number") replacement.width = sourceCanvas.width;
        if (typeof sourceCanvas.height === "number") replacement.height = sourceCanvas.height;
        if (sourceCanvas.className) replacement.className = sourceCanvas.className;
        if (sourceCanvas.id) replacement.id = sourceCanvas.id;
        if (sourceCanvas.style && replacement.style && typeof sourceCanvas.style.cssText === "string") {
          replacement.style.cssText = sourceCanvas.style.cssText;
        }
      }
      return replacement;
    }
    return null;
  }

  function resolveWebGL2Context() {
    if (options.gl) return options.gl;

    // If the original canvas has not been locked to a WebGPU context yet,
    // acquire WebGL2 directly on it.
    if (!webgpuContextAcquired && activeCanvas && typeof activeCanvas.getContext === "function") {
      const directGl = activeCanvas.getContext("webgl2");
      if (directGl) return directGl;
    }

    // Once getContext("webgpu") succeeds on an HTMLCanvasElement, the spec
    // locks that canvas's context mode so getContext("webgl2") returns null.
    // Provision a fresh fallback canvas and swap it into the DOM if attached.
    const candidate = createFallbackCanvasCandidate(activeCanvas);
    if (candidate && typeof candidate.getContext === "function") {
      const fallbackGl = candidate.getContext("webgl2");
      if (fallbackGl) {
        if (
          activeCanvas &&
          candidate !== activeCanvas &&
          activeCanvas.parentNode &&
          typeof activeCanvas.parentNode.replaceChild === "function"
        ) {
          activeCanvas.parentNode.replaceChild(candidate, activeCanvas);
        }
        activeCanvas = candidate;
        return fallbackGl;
      }
    }

    // Final fallback for non-DOM/mock canvases that may permit dual contexts
    if (webgpuContextAcquired && activeCanvas && typeof activeCanvas.getContext === "function") {
      return activeCanvas.getContext("webgl2");
    }

    return null;
  }

  let ownedDevice = null;
  let ownedContext = null;

  function releaseOwnedWebGPU() {
    if (ownedContext) {
      try {
        if (typeof ownedContext.unconfigure === "function") {
          ownedContext.unconfigure();
        }
      } catch {
        // ignore unconfigure error during teardown
      }
      ownedContext = null;
    }
    if (ownedDevice) {
      try {
        if (typeof ownedDevice.destroy === "function") {
          ownedDevice.destroy();
        }
      } catch {
        // ignore device destroy error during teardown
      }
      ownedDevice = null;
    }
  }

  function initWebGL2Fallback(reason, preResolvedGl = null) {
    fallbackReason = reason;
    if (activeBackend) {
      try {
        activeBackend.dispose();
      } catch {
        // ignore secondary teardown error during fallback
      }
      activeBackend = null;
    }
    releaseOwnedWebGPU();

    const gl = preResolvedGl || resolveWebGL2Context();
    if (!gl) {
      throw new Error(
        `Astro-3DGS backend unavailable: WebGPU failed (${reason}) and no WebGL2 context was provided`,
      );
    }

    activeBackend = createAstroSplatWebGL2Renderer(gl, {
      mode: currentMode,
      sigmaRadius: options.sigmaRadius,
      lowPassVar: options.lowPassVar,
    });
    activeKind = "webgl2";

    if (lastUploadedSplats) {
      if (isRawCgsBuffer(lastUploadedSplats)) {
        const decoded = activeBackend.uploadProgressivePrefix(lastUploadedSplats, 1.0);
        lastUploadedSplats = decoded;
      } else {
        activeBackend.uploadSplats(lastUploadedSplats);
      }
    }
    if (typeof options.onFallback === "function") {
      options.onFallback(reason);
    }
  }

  if (preferWebGPU) {
    const probe = await probeWebGPUCapability({
      gpu: options.gpu,
      powerPreference: options.powerPreference,
    });

    if (probe.available && probe.adapter) {
      try {
        const device = await probe.adapter.requestDevice();
        ownedDevice = device;
        let context = null;
        if (activeCanvas && typeof activeCanvas.getContext === "function") {
          context = activeCanvas.getContext("webgpu");
          if (context) {
            webgpuContextAcquired = true;
          }
          if (context && typeof context.configure === "function") {
            context.configure({
              device,
              format: options.format || probe.preferredFormat,
              alphaMode: "premultiplied",
            });
            ownedContext = context;
          }
        }

        const hasErrorScope =
          typeof device.pushErrorScope === "function" &&
          typeof device.popErrorScope === "function";
        if (hasErrorScope) {
          device.pushErrorScope("validation");
        }
        try {
          activeBackend = createAstroSplatWebGPURenderer(device, {
            mode: currentMode,
            sigmaRadius: options.sigmaRadius,
            lowPassVar: options.lowPassVar,
            format: options.format || probe.preferredFormat,
            context,
            onDeviceLost: (info) => {
              if (disposed) return;
              const lostMsg = info?.message || info?.reason || "WebGPU device lost";
              const gl = resolveWebGL2Context();
              if (gl) {
                initWebGL2Fallback(`WebGPU device lost: ${lostMsg}`, gl);
              } else if (activeBackend) {
                activeBackend.dispose();
                releaseOwnedWebGPU();
              }
            },
          });
        } catch (initErr) {
          if (hasErrorScope) {
            try {
              await device.popErrorScope();
            } catch {
              // ignore secondary error-scope pop failure
            }
          }
          throw initErr;
        }
        if (hasErrorScope) {
          const validationErr = await device.popErrorScope();
          if (validationErr) {
            throw new Error(
              `WebGPU pipeline validation failed: ${validationErr.message || String(validationErr)}`,
            );
          }
        }
        activeKind = "webgpu";
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        initWebGL2Fallback(reason);
      }
    } else {
      initWebGL2Fallback(probe.reason);
    }
  } else {
    initWebGL2Fallback("WebGPU disabled by caller option");
  }

  function ensureActive() {
    if (disposed || !activeBackend) {
      throw new Error("Astro-3DGS backend has been disposed");
    }
  }

  return {
    get backend() {
      return activeKind;
    },
    get canvas() {
      return activeCanvas;
    },
    get fallbackReason() {
      return fallbackReason;
    },
    uploadSplats(splatData) {
      ensureActive();
      if (activeKind === "webgl2" && isRawCgsBuffer(splatData)) {
        const decoded = activeBackend.uploadProgressivePrefix(splatData, 1.0);
        lastUploadedSplats = decoded;
        return { count: decoded.count, preserveViewState: true };
      }
      lastUploadedSplats = splatData;
      return activeBackend.uploadSplats(splatData);
    },
    uploadProgressivePrefix(buffer, fraction = 1.0, decodeOpts = {}) {
      ensureActive();
      const decoded = activeBackend.uploadProgressivePrefix(buffer, fraction, decodeOpts);
      lastUploadedSplats = decoded;
      return decoded;
    },
    render(frame) {
      ensureActive();
      return activeBackend.render(frame);
    },
    setMode(nextMode) {
      ensureActive();
      activeBackend.setMode(nextMode);
      currentMode = nextMode;
    },
    getMode() {
      return activeBackend ? activeBackend.getMode() : currentMode;
    },
    getSplatCount() {
      return activeBackend ? activeBackend.getSplatCount() : 0;
    },
    isDisposed() {
      return disposed || (activeBackend ? activeBackend.isDisposed() : true);
    },
    getShaderSources() {
      return activeBackend ? activeBackend.getShaderSources() : null;
    },
    getStats() {
      if (activeBackend && typeof activeBackend.getStats === "function") {
        return activeBackend.getStats();
      }
      return {
        backend: activeKind,
        splatCount: activeBackend ? activeBackend.getSplatCount() : 0,
        disposed,
      };
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (activeBackend) {
        activeBackend.dispose();
        activeBackend = null;
      }
      releaseOwnedWebGPU();
      lastUploadedSplats = null;
    },
  };
}
