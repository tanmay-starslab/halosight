// Wave 96B: WebGPU WGSL Compute Pipeline for Astro-3DGS with Automatic WebGL2 Fallback
// Scientifically exact, mass- and flux-conserving Anisotropic 3D Gaussian Splatting
// on WebGPU compute + instanced render pipelines for HaloSight.
//
// Exports:
//   - WGSL Shaders:
//       ASTRO_SPLAT_PROJECT_WGSL
//       ASTRO_SPLAT_BITONIC_SORT_WGSL
//       ASTRO_SPLAT_RENDER_WGSL
//       ASTRO_SPLAT_TONEMAP_WGSL
//   - Pure-JS Compute & Packing Helpers (runnable in Node without WebGPU):
//       nextPowerOfTwo(n)
//       computeBitonicSortSchedule(splatCount)
//       packSplatsToWebGPUStorageBuffer(splatData)
//       computeCalibratedDimmingFactor(totalWeight, splatCount)
//       validateWebGPUSplatLimits(deviceLimits, splatCount)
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
export const ASTRO_SPLAT_STORAGE_STRIDE_F32 = 20; // 20 x f32 (80 bytes, 16-byte aligned; includes phase)
export const ASTRO_SPLAT_STORAGE_STRIDE_BYTES = ASTRO_SPLAT_STORAGE_STRIDE_F32 * 4; // 80 bytes
export const ASTRO_SPLAT_PROJECTED_STRIDE_BYTES = 80; // 5 x vec4<f32> (includes tauFlux + phase)
export const ASTRO_SPLAT_SORT_ENTRY_STRIDE_BYTES = 8; // 2 x u32
export const ASTRO_SPLAT_PROJECT_UNIFORMS_BYTES = 176;
export const ASTRO_SPLAT_RENDER_UNIFORMS_BYTES = 32;
export const ASTRO_SPLAT_TONEMAP_UNIFORMS_BYTES = 32;
export const ASTRO_SPLAT_BITONIC_UNIFORM_STRIDE_BYTES = 256; // WebGPU minUniformBufferOffsetAlignment
export const ASTRO_SPLAT_HDR_FORMAT = "rgba16float";

// Standard WebGPU GPUBufferUsage & GPUTextureUsage bitflags (defined locally for headless Node compatibility)
const GPU_USAGE_UNIFORM = 0x0040;
const GPU_USAGE_STORAGE = 0x0080;
const GPU_USAGE_COPY_DST = 0x0008;
const GPU_TEX_USAGE_TEXTURE_BINDING = 0x0004;
const GPU_TEX_USAGE_RENDER_ATTACHMENT = 0x0010;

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

// 80-byte aligned 3D Gaussian GPU record (20 x f32 scalars avoid WGSL vec3
// 16-byte alignment padding drift). Carries physical weight, opacityKappa,
// and phase (0=Gas, 1=Star, 2=Dust, 3=Filament) for exact Beer-Lambert RT.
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
  phase: f32,
  _pad0: f32,
  _pad1: f32,
  _pad2: f32,
};

// 80-byte aligned projected 2D EWA splat consumed by ASTRO_SPLAT_RENDER_WGSL.
struct ProjectedSplat {
  ndcCenter: vec4<f32>,    // xy: NDC center, z: NDC depth, w: visible flag (1.0 or 0.0)
  axesPx: vec4<f32>,       // xy: majorAxis (px), zw: minorAxis (px)
  conicAndFlux: vec4<f32>, // xyz: conic (invCov2D), w: retainedMass-renormalized emission flux weight
  color: vec4<f32>,        // rgba
  radiative: vec4<f32>,    // x: renormalized tau flux (kappa * w * truncNorm), y: phase, zw: reserved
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
  sortOrder: u32,        // 0u = back-to-front (ascending zCam), 1u = front-to-back
  dimmingFactor: f32,
  mode: u32,             // 0u = optically-thin, 1u = beer-lambert
  writeSortEntries: u32, // 1u = write sortEntries[idx], 0u = preserve cached sortEntries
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
    vec4<f32>(0.0, 0.0, 0.0, 0.0),
    vec4<f32>(0.0, 0.0, 0.0, 0.0)
  );
  if (u.writeSortEntries != 0u) {
    sortEntries[idx] = SortEntry(INVALID_SORT_KEY, idx);
  }
}

@compute @workgroup_size(256, 1, 1)
fn main(@builtin(global_invocation_id) globalId: vec3<u32>) {
  let idx = globalId.x;
  if (idx >= u.paddedCount) {
    return;
  }

  // Pad trailing slots up to power-of-two size for bitonic sort
  if (idx >= u.splatCount) {
    if (u.writeSortEntries != 0u) {
      sortEntries[idx] = SortEntry(INVALID_SORT_KEY, INVALID_SPLAT_INDEX);
    }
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
    !isFiniteF32(s.r) ||
    !isFiniteF32(s.g) ||
    !isFiniteF32(s.b) ||
    !isFiniteF32(s.a) ||
    !isFiniteF32(s.weight) ||
    !isFiniteF32(s.opacityKappa) ||
    !isFiniteF32(s.phase)
  ) {
    writeCulledSplat(idx);
    return;
  }

  let isOrtho = abs(u.projMatrix[2][3]) < 1e-6 && u.projMatrix[3][3] > 0.5;
  let camPos = u.viewMatrix * vec4<f32>(pos, 1.0);

  // Near-plane culling for perspective cameras (camera looks along -Z);
  // orthographic cameras allow splats at camPos.z >= 0 within [near, far].
  if ((!isOrtho && !(camPos.z < -1e-4)) || !isFiniteVec3(camPos.xyz)) {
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

  // Local affine EWA Jacobian J at camera-space center (branching on orthographic vs perspective)
  var j00: f32;
  var j02: f32;
  var j11: f32;
  var j12: f32;
  if (isOrtho) {
    // Exact orthographic line-of-sight marginalization Jacobian (no 1/z scaling or shear)
    j00 = u.focal.x;
    j02 = 0.0;
    j11 = u.focal.y;
    j12 = 0.0;
  } else {
    let z = max(1e-4, -camPos.z);
    let invZ = 1.0 / z;
    let invZ2 = invZ * invZ;
    j00 = u.focal.x * invZ;
    j02 = u.focal.x * camPos.x * invZ2;
    j11 = u.focal.y * invZ;
    j12 = u.focal.y * camPos.y * invZ2;
  }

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
  // Carry separate emission flux (w * truncNorm) and optical depth flux
  // (kappa * w * truncNorm) plus phase so zero-kappa Gas/Star/Filament emitters
  // render behind Dust absorbers in Beer-Lambert mode.
  let r2 = sigmaRadius * sigmaRadius;
  let retainedMass = max(1e-6, 1.0 - exp(-0.5 * r2));
  let norm2D = 1.0 / (TWO_PI * sqrt(det));
  let truncNorm = norm2D / retainedMass;
  let emissionFluxWeight = max(0.0, s.weight) * truncNorm;
  let tauFluxWeight = select(
    0.0,
    max(0.0, s.weight) * max(0.0, s.opacityKappa) * truncNorm,
    u.mode != 0u
  );

  // Remap OpenGL/WebGL [-1, 1] NDC depth to WebGPU [0, 1] clip-space depth so
  // shared projection matrices never clip near-half splats where z_ndc < 0.
  let webgpuDepth = 0.5 * ndcCenter.z + 0.5;

  projectedSplats[idx] = ProjectedSplat(
    vec4<f32>(ndcCenter.x, ndcCenter.y, webgpuDepth, 1.0),
    vec4<f32>(majorAxis.x, majorAxis.y, minorAxis.x, minorAxis.y),
    vec4<f32>(conic.x, conic.y, conic.z, emissionFluxWeight),
    vec4<f32>(s.r, s.g, s.b, s.a),
    vec4<f32>(tauFluxWeight, s.phase, 0.0, 0.0)
  );

  // Order-preserving uint32 depth key for Beer-Lambert bitonic sort
  if (u.writeSortEntries != 0u) {
    let baseKey = floatToSortableU32(camPos.z);
    let sortKey = select(baseKey, ~baseKey, u.sortOrder != 0u);
    sortEntries[idx] = SortEntry(sortKey, idx);
  }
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
  radiative: vec4<f32>,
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
  hybridAdditive: u32,   // 1u = output alpha 0 in optically-thin so premultiplied canvas adds over WebGL2 volume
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
  @location(4) tauFlux: f32,
  @location(5) phase: f32,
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
    out.tauFlux = 0.0;
    out.phase = 0.0;
    return out;
  }

  let proj = projectedSplats[splatIdx];
  if (proj.ndcCenter.w < 0.5) {
    out.position = vec4<f32>(0.0, 0.0, 2.0, 1.0);
    out.deltaPx = vec2<f32>(0.0, 0.0);
    out.conic = vec3<f32>(1.0, 0.0, 1.0);
    out.renormalizedFluxWeight = 0.0;
    out.color = vec4<f32>(0.0, 0.0, 0.0, 0.0);
    out.tauFlux = 0.0;
    out.phase = 0.0;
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
  out.tauFlux = proj.radiative.x;
  out.phase = proj.radiative.y;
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
    let outAlpha = select(intensity, 0.0, u.hybridAdditive != 0u);
    return vec4<f32>(in.color.rgb * intensity, outAlpha);
  } else {
    // Beer-Lambert radiative transfer matching Rust render_beer_lambert_map:
    //   - Dust (phase == 2): pure absorber with rgb = 0, alpha = 1 - exp(-tau)
    //   - Zero-kappa Gas/Star/Filament (phase != 2, tau == 0): additive emitter behind dust (alpha = 0)
    //   - Self-absorbing emitter (phase != 2, tau > 0): Delta I = sigma * (1 - exp(-tau)) / tau, alpha = 1 - exp(-tau)
    // Transmittance is never multiplied by display color.a.
    let sigma = max(0.0, in.renormalizedFluxWeight) * g;
    let tau = max(0.0, in.tauFlux) * g;
    let isDust = abs(in.phase - 2.0) < 0.5;
    if (isDust) {
      let alpha = clamp(1.0 - exp(-tau), 0.0, 0.9999);
      if (!(alpha > 1e-5)) {
        discard;
      }
      return vec4<f32>(0.0, 0.0, 0.0, alpha);
    } else if (!(tau > 1e-7)) {
      let emission = sigma * u.dimmingFactor;
      if (!(emission > 0.0 && emission <= 3.4e38)) {
        discard;
      }
      return vec4<f32>(in.color.rgb * emission, 0.0);
    } else {
      let oneMinusExp = 1.0 - exp(-tau);
      let alpha = clamp(oneMinusExp, 0.0, 0.9999);
      let selfAbs = select(oneMinusExp / tau, 1.0 - 0.5 * tau, tau < 1e-4);
      let emission = sigma * selfAbs * u.dimmingFactor;
      if (!(alpha >= 0.0 && alpha <= 1.0) || !(emission >= 0.0 && emission <= 3.4e38)) {
        discard;
      }
      return vec4<f32>(in.color.rgb * emission, alpha);
    }
  }
}
`;

// ---------------------------------------------------------------------------
// 3b. WGSL Fullscreen Asinh Tone-Mapping Shader (rgba16float HDR -> Swapchain)
// ---------------------------------------------------------------------------

export const ASTRO_SPLAT_TONEMAP_WGSL = /* wgsl */ `
struct ToneMapUniforms {
  clearColor: vec4<f32>,
  exposure: f32,
  softening: f32,
  hybridAdditive: u32,
  _pad0: u32,
};

@group(0) @binding(0) var<uniform> u: ToneMapUniforms;
@group(0) @binding(1) var hdrTex: texture_2d<f32>;

@vertex
fn vs_tonemap(@builtin(vertex_index) vertexIndex: u32) -> @builtin(position) vec4<f32> {
  var positions = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>(3.0, -1.0),
    vec2<f32>(-1.0, 3.0)
  );
  let p = positions[vertexIndex % 3u];
  return vec4<f32>(p, 0.0, 1.0);
}

@fragment
fn fs_tonemap(@builtin(position) fragPos: vec4<f32>) -> @location(0) vec4<f32> {
  let dims = textureDimensions(hdrTex, 0);
  let maxCoord = max(vec2<i32>(dims) - vec2<i32>(1, 1), vec2<i32>(0, 0));
  let coord = clamp(vec2<i32>(fragPos.xy), vec2<i32>(0, 0), maxCoord);
  let hdr = textureLoad(hdrTex, coord, 0);
  let rgb = vec3<f32>(
    select(0.0, hdr.r, hdr.r >= 0.0 && hdr.r <= 3.4e38),
    select(0.0, hdr.g, hdr.g >= 0.0 && hdr.g <= 3.4e38),
    select(0.0, hdr.b, hdr.b >= 0.0 && hdr.b <= 3.4e38)
  );
  let lum = max(max(rgb.r, rgb.g), rgb.b);
  var mapped = vec3<f32>(0.0, 0.0, 0.0);
  if (lum > 1e-12 && lum <= 3.4e38) {
    let scaled = lum * max(1e-12, u.exposure);
    let soft = max(1e-6, u.softening);
    let stretched = asinh(scaled / soft);
    let tone = stretched / (1.0 + stretched);
    mapped = (rgb / lum) * tone;
  }
  if (u.hybridAdditive != 0u) {
    // Premultiplied alpha = 0 adds tone-mapped splats over the underlying WebGL2 volume without occluding it
    return vec4<f32>(mapped, 0.0);
  }
  let outRgb = clamp(u.clearColor.rgb + mapped, vec3<f32>(0.0, 0.0, 0.0), vec3<f32>(1.0, 1.0, 1.0));
  let outA = clamp(max(u.clearColor.a, max(max(mapped.r, mapped.g), mapped.b)), 0.0, 1.0);
  return vec4<f32>(outRgb, outA);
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
const MAX_BITONIC_COUNT = 0x80000000; // 2^31 max u32 power-of-two sort size

export function nextPowerOfTwo(n) {
  const raw = Number(n);
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  const count = Math.floor(raw);
  if (count <= 0) return 0;
  if (count === 1) return 1;
  let p = 1;
  while (p < count) {
    p *= 2;
    if (!Number.isFinite(p)) return 0;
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
  const rawCount = Number(splatCount);
  const count = Number.isFinite(rawCount) ? Math.max(0, Math.floor(rawCount)) : 0;
  const rawWg = Number(workgroupSize);
  const wg = Number.isFinite(rawWg) && rawWg >= 1 ? Math.floor(rawWg) : ASTRO_SPLAT_WORKGROUP_SIZE;
  if (count <= 1 || count > MAX_BITONIC_COUNT) {
    return {
      splatCount: count > MAX_BITONIC_COUNT ? 0 : count,
      paddedCount: count > MAX_BITONIC_COUNT ? 0 : count,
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
 * Compute a calibrated dimming factor from physical total weight (`M_sun`) and
 * splat count so accumulated `rgba16float` intensities stay well-conditioned
 * (preventing fp16 overflow at 65504 and 8-bit UNORM clipping on 10^4..10^10 M_sun packs).
 *
 * @param {number} totalWeight
 * @param {number} splatCount
 * @returns {number}
 */
export function computeCalibratedDimmingFactor(totalWeight, splatCount) {
  const rawCount = Number(splatCount);
  const n = Number.isFinite(rawCount) ? Math.max(0, Math.floor(rawCount)) : 0;
  const tw = Number(totalWeight);
  if (n <= 0 || !Number.isFinite(tw) || tw <= 0) {
    return 1.0;
  }
  const meanWeight = tw / n;
  if (!Number.isFinite(meanWeight) || meanWeight <= 1.0) {
    return 1.0;
  }
  return 1.0 / meanWeight;
}

/**
 * Validate WebGPU storage buffer sizes and compute dispatch dimensions against
 * `device.limits` before allocating buffers or submitting compute passes.
 *
 * @param {Record<string, number>|null|undefined} deviceLimits
 * @param {number} splatCount
 * @returns {{ ok: boolean, reason: string | null, required: { rawBytes: number, projectedBytes: number, sortBytes: number, bitonicUniformBytes: number, workgroups: number } }}
 */
export function validateWebGPUSplatLimits(deviceLimits, splatCount) {
  const rawCount = splatCount == null ? 0 : Number(splatCount);
  if (!Number.isFinite(rawCount) || rawCount < 0 || rawCount > MAX_BITONIC_COUNT) {
    return {
      ok: false,
      reason: `Invalid WebGPU splatCount: ${splatCount}`,
      required: {
        rawBytes: 0,
        projectedBytes: 0,
        sortBytes: 0,
        bitonicUniformBytes: 0,
        workgroups: 0,
      },
    };
  }
  const count = Math.max(0, Math.floor(rawCount));
  const schedule = computeBitonicSortSchedule(count);
  const paddedCount = count > 0 ? Math.max(1, schedule.paddedCount) : 0;
  const rawBytes = count * ASTRO_SPLAT_STORAGE_STRIDE_BYTES;
  const projectedBytes = count * ASTRO_SPLAT_PROJECTED_STRIDE_BYTES;
  const sortBytes = paddedCount * ASTRO_SPLAT_SORT_ENTRY_STRIDE_BYTES;
  const bitonicUniformBytes =
    count > 0 ? Math.max(1, schedule.passCount) * ASTRO_SPLAT_BITONIC_UNIFORM_STRIDE_BYTES : 0;
  const workgroups =
    count > 0 ? Math.ceil(Math.max(count, paddedCount) / ASTRO_SPLAT_WORKGROUP_SIZE) : 0;
  const required = { rawBytes, projectedBytes, sortBytes, bitonicUniformBytes, workgroups };

  if (count === 0 || !deviceLimits || typeof deviceLimits !== "object") {
    return { ok: true, reason: null, required };
  }

  const maxStorage = Number(deviceLimits.maxStorageBufferBindingSize);
  if (Number.isFinite(maxStorage) && maxStorage > 0) {
    const peakStorage = Math.max(rawBytes, projectedBytes, sortBytes);
    if (peakStorage > maxStorage) {
      return {
        ok: false,
        reason: `WebGPU maxStorageBufferBindingSize limit exceeded: need ${peakStorage} bytes for ${count} splats, limit is ${maxStorage} bytes`,
        required,
      };
    }
  }

  const maxBuffer = Number(deviceLimits.maxBufferSize);
  if (Number.isFinite(maxBuffer) && maxBuffer > 0) {
    const peakBuffer = Math.max(rawBytes, projectedBytes, sortBytes, bitonicUniformBytes);
    if (peakBuffer > maxBuffer) {
      return {
        ok: false,
        reason: `WebGPU maxBufferSize limit exceeded: need ${peakBuffer} bytes for ${count} splats, limit is ${maxBuffer} bytes`,
        required,
      };
    }
  }

  const maxWorkgroups = Number(deviceLimits.maxComputeWorkgroupsPerDimension);
  if (Number.isFinite(maxWorkgroups) && maxWorkgroups > 0 && workgroups > maxWorkgroups) {
    return {
      ok: false,
      reason: `WebGPU maxComputeWorkgroupsPerDimension limit exceeded: need ${workgroups} workgroups for ${count} splats, limit is ${maxWorkgroups}`,
      required,
    };
  }

  return { ok: true, reason: null, required };
}

/**
 * Pack either a decoded SoA splat object or a raw `CGSSPLT1` binary buffer
 * into an 80-byte-strided `Float32Array` matching `AstroGaussianSplat` in WGSL
 * (preserving `phase` and exact zero scales).
 *
 * @param {object|ArrayBuffer|ArrayBufferView} splatData
 * @returns {{ count: number, buffer: Float32Array, byteLength: number, totalWeight: number }}
 */
export function packSplatsToWebGPUStorageBuffer(splatData) {
  if (splatData instanceof ArrayBuffer || ArrayBuffer.isView(splatData)) {
    const decoded = decodeProgressiveSplatPrefix(splatData, 1.0, {
      verifyPayloadCrc: false,
    });
    return packSplatsToWebGPUStorageBuffer(decoded);
  }

  const rawCount = Number(
    splatData?.count != null
      ? splatData.count
      : (splatData?.positions?.length || 0) / 3,
  );
  const count = Number.isFinite(rawCount) ? Math.max(0, Math.floor(rawCount)) : 0;
  const out = new Float32Array(count * ASTRO_SPLAT_STORAGE_STRIDE_F32);
  if (count === 0) {
    return { count: 0, buffer: out, byteLength: 0, totalWeight: 0 };
  }

  const positions = splatData.positions;
  const scales = splatData.scales;
  const quaternions = splatData.quaternions;
  const colors = splatData.colors;
  const weights = splatData.weights;
  const opacityKappas = splatData.opacityKappas;
  const phases = splatData.phases;

  let totalWeight = 0;

  for (let i = 0; i < count; i++) {
    const fOff = i * ASTRO_SPLAT_STORAGE_STRIDE_F32;
    const p3 = i * 3;
    const p4 = i * 4;

    out[fOff + 0] = positions && positions[p3 + 0] !== undefined ? Number(positions[p3 + 0]) : 0;
    out[fOff + 1] = positions && positions[p3 + 1] !== undefined ? Number(positions[p3 + 1]) : 0;
    out[fOff + 2] = positions && positions[p3 + 2] !== undefined ? Number(positions[p3 + 2]) : 0;

    out[fOff + 3] = scales && scales[p3 + 0] !== undefined ? Number(scales[p3 + 0]) : 1;
    out[fOff + 4] = scales && scales[p3 + 1] !== undefined ? Number(scales[p3 + 1]) : 1;
    out[fOff + 5] = scales && scales[p3 + 2] !== undefined ? Number(scales[p3 + 2]) : 1;

    out[fOff + 6] = quaternions && quaternions[p4 + 0] !== undefined ? Number(quaternions[p4 + 0]) : 0;
    out[fOff + 7] = quaternions && quaternions[p4 + 1] !== undefined ? Number(quaternions[p4 + 1]) : 0;
    out[fOff + 8] = quaternions && quaternions[p4 + 2] !== undefined ? Number(quaternions[p4 + 2]) : 0;
    out[fOff + 9] = quaternions && quaternions[p4 + 3] !== undefined ? Number(quaternions[p4 + 3]) : 1;

    out[fOff + 10] = colors && colors[p4 + 0] !== undefined ? Number(colors[p4 + 0]) : 1;
    out[fOff + 11] = colors && colors[p4 + 1] !== undefined ? Number(colors[p4 + 1]) : 1;
    out[fOff + 12] = colors && colors[p4 + 2] !== undefined ? Number(colors[p4 + 2]) : 1;
    out[fOff + 13] = colors && colors[p4 + 3] !== undefined ? Number(colors[p4 + 3]) : 1;

    const w = weights && weights[i] !== undefined ? Number(weights[i]) : 1;
    out[fOff + 14] = w;
    if (Number.isFinite(w) && w > 0) {
      totalWeight += w;
    }
    out[fOff + 15] = opacityKappas != null && opacityKappas[i] !== undefined ? Number(opacityKappas[i]) : 1;
    out[fOff + 16] = phases != null && phases[i] !== undefined ? Number(phases[i]) : 0;
    out[fOff + 17] = 0;
    out[fOff + 18] = 0;
    out[fOff + 19] = 0;
  }

  return { count, buffer: out, byteLength: out.byteLength, totalWeight };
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
    const opts = options && typeof options === "object" ? options : {};
    let gpu = opts.gpu;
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
      powerPreference: opts.powerPreference || "high-performance",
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
  const opts = options && typeof options === "object" ? options : {};

  let mode = opts.mode === ASTRO_SPLAT_MODE_BEER_LAMBERT
    ? ASTRO_SPLAT_MODE_BEER_LAMBERT
    : ASTRO_SPLAT_MODE_OPTICALLY_THIN;
  let sigmaRadius = Math.max(0.5, Number.isFinite(opts.sigmaRadius) ? opts.sigmaRadius : 3.0);
  let lowPassVar = Math.max(0.0, Number.isFinite(opts.lowPassVar) ? opts.lowPassVar : 0.3);
  const targetFormat = opts.format || "bgra8unorm";
  const canvasContext = opts.context || null;

  let disposed = false;
  let deviceLost = false;
  let splatCount = 0;
  let paddedSortCount = 0;
  let uploadedTotalWeight = 0;
  let uploadGeneration = 0;
  let lastSortState = null;

  const hasHdrTarget = typeof device.createTexture === "function";

  // Track every allocated GPUBuffer and GPUTexture for deterministic zero-leak disposal
  const activeBuffers = new Set();
  const activeTextures = new Set();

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
      try {
        buf.destroy();
      } catch {
        // ignore secondary destroy failure during cleanup/teardown
      }
    }
  }

  function releaseTexture(tex) {
    if (!tex) return;
    if (activeTextures.has(tex)) {
      activeTextures.delete(tex);
    }
    if (typeof tex.destroy === "function") {
      try {
        tex.destroy();
      } catch {
        // ignore secondary destroy failure during cleanup/teardown
      }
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
      if (!disposed && typeof opts.onDeviceLost === "function") {
        opts.onDeviceLost(info);
      }
    }).catch(() => {
      deviceLost = true;
    });
  }

  // Listen to uncaptured WebGPU validation / OOM errors so failures never produce a silent blank canvas
  const uncapturedErrorHandler = (event) => {
    if (disposed) return;
    if (typeof opts.onUncapturedError === "function") {
      opts.onUncapturedError(event?.error || event);
    }
  };
  let uncapturedListenerAttached = false;
  if (typeof device.addEventListener === "function") {
    device.addEventListener("uncapturederror", uncapturedErrorHandler);
    uncapturedListenerAttached = true;
  }

  let projectPipeline;
  let bitonicBindGroupLayout;
  let bitonicSortPipeline;
  let thinRenderPipeline;
  let beerLambertRenderPipeline;
  let toneMapPipeline;
  let projectUniformBuffer;
  let renderUniformBuffer;
  let toneMapUniformBuffer;

  try {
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
    const toneMapModule = hasHdrTarget
      ? device.createShaderModule({
          label: "astro-3dgs-tonemap-wgsl",
          code: ASTRO_SPLAT_TONEMAP_WGSL,
        })
      : null;

    // Compute pipelines
    projectPipeline = device.createComputePipeline({
      label: "astro-3dgs-project-pipeline",
      layout: "auto",
      compute: {
        module: projectModule,
        entryPoint: "main",
      },
    });

    bitonicBindGroupLayout = typeof device.createBindGroupLayout === "function"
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

    bitonicSortPipeline = device.createComputePipeline({
      label: "astro-3dgs-bitonic-sort-pipeline",
      layout: bitonicPipelineLayout,
      compute: {
        module: bitonicModule,
        entryPoint: "main",
      },
    });

    const makeRenderPipeline = (label, blend, format = targetFormat) => device.createRenderPipeline({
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
            format,
            blend,
          },
        ],
      },
      primitive: {
        topology: "triangle-strip",
      },
    });

    thinRenderPipeline = makeRenderPipeline(
      "astro-3dgs-render-thin",
      {
        color: { srcFactor: "one", dstFactor: "one", operation: "add" },
        alpha: { srcFactor: "one", dstFactor: "one", operation: "add" },
      },
      hasHdrTarget ? ASTRO_SPLAT_HDR_FORMAT : targetFormat,
    );

    beerLambertRenderPipeline = makeRenderPipeline("astro-3dgs-render-beer-lambert", {
      color: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" },
      alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" },
    });

    toneMapPipeline = hasHdrTarget && toneMapModule
      ? device.createRenderPipeline({
          label: "astro-3dgs-tonemap",
          layout: "auto",
          vertex: {
            module: toneMapModule,
            entryPoint: "vs_tonemap",
          },
          fragment: {
            module: toneMapModule,
            entryPoint: "fs_tonemap",
            targets: [
              {
                format: targetFormat,
              },
            ],
          },
          primitive: {
            topology: "triangle-list",
          },
        })
      : null;

    // Persistent uniform buffers
    projectUniformBuffer = trackBuffer({
      label: "astro-3dgs-project-uniforms",
      size: ASTRO_SPLAT_PROJECT_UNIFORMS_BYTES,
      usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
    });

    renderUniformBuffer = trackBuffer({
      label: "astro-3dgs-render-uniforms",
      size: ASTRO_SPLAT_RENDER_UNIFORMS_BYTES,
      usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
    });

    toneMapUniformBuffer = hasHdrTarget
      ? trackBuffer({
          label: "astro-3dgs-tonemap-uniforms",
          size: ASTRO_SPLAT_TONEMAP_UNIFORMS_BYTES,
          usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
        })
      : null;
  } catch (initErr) {
    disposed = true;
    if (uncapturedListenerAttached && typeof device.removeEventListener === "function") {
      try {
        device.removeEventListener("uncapturederror", uncapturedErrorHandler);
      } catch {
        // ignore listener removal failure during init rollback
      }
    }
    for (const buf of activeBuffers) {
      releaseBuffer(buf);
    }
    activeBuffers.clear();
    for (const tex of activeTextures) {
      releaseTexture(tex);
    }
    activeTextures.clear();
    throw initErr;
  }

  // Dynamic storage buffers (reallocated cleanly when splat count grows)
  let splatStorageBuffer = null;
  let projectedBuffer = null;
  let sortBuffer = null;
  let bitonicUniformBuffer = null;
  let bitonicPassCapacity = 0;

  // Dynamic HDR offscreen texture for optically-thin rgba16float accumulation + asinh tone mapping
  let hdrTexture = null;
  let hdrTextureView = null;
  let hdrWidth = 0;
  let hdrHeight = 0;
  let toneMapBindGroup = null;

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

  const toneMapUniformScratch = new ArrayBuffer(ASTRO_SPLAT_TONEMAP_UNIFORMS_BYTES);
  const toneMapUniformF32 = new Float32Array(toneMapUniformScratch);
  const toneMapUniformU32 = new Uint32Array(toneMapUniformScratch);

  function ensureHdrTexture(width, height) {
    if (!hasHdrTarget || !toneMapPipeline || !toneMapUniformBuffer) return null;
    const rawW = Number(width);
    const rawH = Number(height);
    const w = Number.isFinite(rawW) && rawW > 0 ? Math.max(1, Math.floor(rawW)) : 1;
    const h = Number.isFinite(rawH) && rawH > 0 ? Math.max(1, Math.floor(rawH)) : 1;
    if (hdrTexture && hdrTextureView && hdrWidth === w && hdrHeight === h && toneMapBindGroup) {
      return { texture: hdrTexture, view: hdrTextureView, bindGroup: toneMapBindGroup };
    }
    releaseTexture(hdrTexture);
    hdrTexture = null;
    hdrTextureView = null;
    toneMapBindGroup = null;
    hdrWidth = 0;
    hdrHeight = 0;
    const nextTex = device.createTexture({
      label: "astro-3dgs-hdr-accum",
      size: { width: w, height: h, depthOrArrayLayers: 1 },
      format: ASTRO_SPLAT_HDR_FORMAT,
      usage: GPU_TEX_USAGE_RENDER_ATTACHMENT | GPU_TEX_USAGE_TEXTURE_BINDING,
    });
    if (!nextTex) {
      return null;
    }
    activeTextures.add(nextTex);
    try {
      const nextView = nextTex.createView();
      const nextBindGroup = device.createBindGroup({
        label: "astro-3dgs-tonemap-bg",
        layout: toneMapPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: toneMapUniformBuffer } },
          { binding: 1, resource: nextView },
        ],
      });
      hdrTexture = nextTex;
      hdrTextureView = nextView;
      hdrWidth = w;
      hdrHeight = h;
      toneMapBindGroup = nextBindGroup;
    } catch (err) {
      releaseTexture(nextTex);
      throw err;
    }
    return { texture: hdrTexture, view: hdrTextureView, bindGroup: toneMapBindGroup };
  }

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
    if (count > 0) {
      const limitCheck = validateWebGPUSplatLimits(device.limits, count);
      if (!limitCheck.ok) {
        const err = new Error(limitCheck.reason);
        err.code = "WEBGPU_LIMIT_EXCEEDED";
        throw err;
      }
    }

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

    const hasErrorScope =
      typeof device.pushErrorScope === "function" &&
      typeof device.popErrorScope === "function";
    if (hasErrorScope) {
      device.pushErrorScope("out-of-memory");
      device.pushErrorScope("validation");
    }

    try {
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
        bitonicUniformBuffer = null;
        bitonicPassCapacity = 0;
        const nextBitonicBuf = trackBuffer({
          label: "astro-3dgs-bitonic-uniforms",
          size: neededPasses * ASTRO_SPLAT_BITONIC_UNIFORM_STRIDE_BYTES,
          usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
        });
        bitonicUniformBuffer = nextBitonicBuf;
        bitonicPassCapacity = neededPasses;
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
    } catch (allocErr) {
      releaseBuffer(splatStorageBuffer);
      releaseBuffer(projectedBuffer);
      releaseBuffer(sortBuffer);
      splatStorageBuffer = null;
      projectedBuffer = null;
      sortBuffer = null;
      splatCount = 0;
      paddedSortCount = 0;
      uploadedTotalWeight = 0;
      lastSortState = null;
      rebuildBindGroups();
      throw allocErr;
    } finally {
      if (hasErrorScope) {
        try {
          Promise.resolve(device.popErrorScope())
            .then((valErr) => {
              if (valErr && !disposed && typeof opts.onUncapturedError === "function") {
                opts.onUncapturedError(valErr);
              }
            })
            .catch(() => {});
        } catch {
          // ignore synchronous popErrorScope error during cleanup
        }
        try {
          Promise.resolve(device.popErrorScope())
            .then((oomErr) => {
              if (oomErr && !disposed && typeof opts.onUncapturedError === "function") {
                opts.onUncapturedError(oomErr);
              }
            })
            .catch(() => {});
        } catch {
          // ignore synchronous popErrorScope error during cleanup
        }
      }
    }
  }

  /**
   * Upload splats (SoA object or raw CGSSPLT1 buffer) to WebGPU storage buffers
   * in place without resetting camera, orbit, or user overlays.
   */
  function uploadSplats(splatData) {
    ensureUsable();
    const packed = packSplatsToWebGPUStorageBuffer(splatData);
    allocateSplatBuffers(packed.count);
    uploadGeneration += 1;
    lastSortState = null;
    if (packed.count > 0 && splatStorageBuffer) {
      try {
        device.queue.writeBuffer(splatStorageBuffer, 0, packed.buffer);
      } catch (err) {
        splatCount = 0;
        uploadedTotalWeight = 0;
        throw err;
      }
    }
    splatCount = packed.count;
    uploadedTotalWeight = packed.totalWeight;
    return {
      count: splatCount,
      paddedSortCount,
      totalWeight: uploadedTotalWeight,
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
  function sanitizeClearValue(cv) {
    if (Array.isArray(cv)) {
      return {
        r: Number.isFinite(Number(cv[0])) ? Number(cv[0]) : 0,
        g: Number.isFinite(Number(cv[1])) ? Number(cv[1]) : 0,
        b: Number.isFinite(Number(cv[2])) ? Number(cv[2]) : 0,
        a: Number.isFinite(Number(cv[3])) ? Number(cv[3]) : 0,
      };
    }
    return {
      r: Number.isFinite(Number(cv?.r)) ? Number(cv.r) : 0,
      g: Number.isFinite(Number(cv?.g)) ? Number(cv.g) : 0,
      b: Number.isFinite(Number(cv?.b)) ? Number(cv.b) : 0,
      a: Number.isFinite(Number(cv?.a)) ? Number(cv.a) : 0,
    };
  }

  function isFiniteMat4(mat) {
    for (let i = 0; i < 16; i += 1) {
      if (!Number.isFinite(Number(mat[i]))) return false;
    }
    return true;
  }

  function render(frame) {
    ensureUsable();
    const activeMode = frame?.mode || mode;
    const isBeerLambert = activeMode === ASTRO_SPLAT_MODE_BEER_LAMBERT;
    let colorView = frame?.textureView || null;
    if (!colorView && canvasContext && typeof canvasContext.getCurrentTexture === "function") {
      const currentTex = canvasContext.getCurrentTexture();
      if (currentTex && typeof currentTex.createView === "function") {
        colorView = currentTex.createView();
      }
    }
    const loadOp = frame?.loadOp === "load" ? "load" : "clear";
    const clearColor = sanitizeClearValue(frame?.clearValue);

    if (splatCount === 0 || !projectBindGroup) {
      // Clear stale pixels on empty upload so previous splats never linger on screen
      if (colorView && loadOp !== "load") {
        const encoder = device.createCommandEncoder({ label: "astro-3dgs-clear-encoder" });
        const clearPass = encoder.beginRenderPass({
          label: "astro-3dgs-clear-pass",
          colorAttachments: [
            {
              view: colorView,
              loadOp,
              storeOp: "store",
              clearValue: clearColor,
            },
          ],
        });
        clearPass.end();
        device.queue.submit([encoder.finish()]);
      }
      return {
        backend: "webgpu",
        mode: activeMode,
        splatCount: 0,
        sorted: false,
        sortCached: false,
        bitonicPasses: 0,
      };
    }

    if (!frame || typeof frame !== "object") {
      throw new Error("render() requires a frame object with viewMatrix, projMatrix, viewport, and focal");
    }
    if (!frame.viewMatrix || frame.viewMatrix.length !== 16 || !frame.projMatrix || frame.projMatrix.length !== 16) {
      throw new Error("render() requires 16-element viewMatrix and projMatrix");
    }
    if (!frame.viewport || frame.viewport.length < 2 || !frame.focal || frame.focal.length < 2) {
      throw new Error("render() requires 2-element viewport and focal");
    }
    if (!isFiniteMat4(frame.viewMatrix) || !isFiniteMat4(frame.projMatrix)) {
      return {
        backend: "webgpu",
        mode: activeMode,
        splatCount: 0,
        sorted: false,
        sortCached: false,
        bitonicPasses: 0,
      };
    }
    const rawVpW = Number(frame.viewport[0]);
    const rawVpH = Number(frame.viewport[1]);
    const vpW = Number.isFinite(rawVpW) && rawVpW > 0 ? rawVpW : 1.0;
    const vpH = Number.isFinite(rawVpH) && rawVpH > 0 ? rawVpH : 1.0;
    const rawFocalX = Number(frame.focal[0]);
    const rawFocalY = Number(frame.focal[1]);
    const focalX = Number.isFinite(rawFocalX) ? rawFocalX : 1.0;
    const focalY = Number.isFinite(rawFocalY) ? rawFocalY : 1.0;

    const activeSigmaRadius = Math.max(
      0.5,
      Number.isFinite(frame.sigmaRadius) ? frame.sigmaRadius : sigmaRadius,
    );
    const activeLowPassVar = Math.max(
      0.0,
      Number.isFinite(frame.lowPassVar) ? frame.lowPassVar : lowPassVar,
    );
    const autoDimming = computeCalibratedDimmingFactor(uploadedTotalWeight, splatCount);
    const dimmingFactor =
      Number.isFinite(frame.dimmingFactor) && frame.dimmingFactor > 0
        ? frame.dimmingFactor
        : autoDimming;
    const hybridAdditive = !isBeerLambert && Boolean(frame.hybridAdditive);
    const sortOrder = frame.order === "front-to-back" ? 1 : 0;

    // Determine whether Beer-Lambert bitonic depth sort can reuse cached sortEntries
    const schedule = isBeerLambert
      ? computeBitonicSortSchedule(splatCount)
      : { passCount: 0, dispatchCount: 0, passes: [], paddedCount: paddedSortCount };
    const useSortedIndices = isBeerLambert && schedule.passCount > 0 ? 1 : 0;
    const rawM2 = Number(frame.viewMatrix[2]);
    const rawM6 = Number(frame.viewMatrix[6]);
    const rawM10 = Number(frame.viewMatrix[10]);
    const rawM14 = Number(frame.viewMatrix[14]);
    const m2 = Number.isFinite(rawM2) ? rawM2 : 0;
    const m6 = Number.isFinite(rawM6) ? rawM6 : 0;
    const m10 = Number.isFinite(rawM10) ? rawM10 : 0;
    const m14 = Number.isFinite(rawM14) ? rawM14 : 0;
    const sortCached =
      useSortedIndices === 1 &&
      lastSortState !== null &&
      lastSortState.generation === uploadGeneration &&
      lastSortState.sortOrder === sortOrder &&
      Math.abs(lastSortState.m2 - m2) <= 1e-7 &&
      Math.abs(lastSortState.m6 - m6) <= 1e-7 &&
      Math.abs(lastSortState.m10 - m10) <= 1e-7 &&
      Math.abs(lastSortState.m14 - m14) <= 1e-7;
    const shouldSort = useSortedIndices === 1 && !sortCached && Boolean(bitonicBindGroup);

    // Populate ProjectUniforms (176 bytes)
    projectUniformF32.set(frame.viewMatrix, 0);
    projectUniformF32.set(frame.projMatrix, 16);
    projectUniformF32[32] = vpW;
    projectUniformF32[33] = vpH;
    projectUniformF32[34] = focalX;
    projectUniformF32[35] = focalY;
    projectUniformF32[36] = activeSigmaRadius;
    projectUniformF32[37] = activeLowPassVar;
    projectUniformU32[38] = splatCount >>> 0;
    projectUniformU32[39] = paddedSortCount >>> 0;
    projectUniformU32[40] = sortOrder >>> 0;
    projectUniformF32[41] = dimmingFactor;
    projectUniformU32[42] = isBeerLambert ? 1 : 0;
    projectUniformU32[43] = sortCached ? 0 : 1;
    device.queue.writeBuffer(projectUniformBuffer, 0, projectUniformScratch);

    // Populate RenderUniforms (32 bytes)
    renderUniformF32[0] = vpW;
    renderUniformF32[1] = vpH;
    renderUniformF32[2] = activeSigmaRadius;
    renderUniformF32[3] = dimmingFactor;
    renderUniformU32[4] = splatCount >>> 0;
    renderUniformU32[5] = isBeerLambert ? 1 : 0;
    renderUniformU32[6] = useSortedIndices >>> 0;
    renderUniformU32[7] = hybridAdditive ? 1 : 0;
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

    // Pass 2: Bitonic depth sort (STRICTLY bypassed in optically-thin mode and on static Beer-Lambert frames)
    if (shouldSort) {
      const sortPass = encoder.beginComputePass({ label: "astro-3dgs-bitonic-sort-pass" });
      sortPass.setPipeline(bitonicSortPipeline);
      for (let i = 0; i < schedule.passCount; i++) {
        const dynOffset = i * ASTRO_SPLAT_BITONIC_UNIFORM_STRIDE_BYTES;
        sortPass.setBindGroup(0, bitonicBindGroup, [dynOffset]);
        sortPass.dispatchWorkgroups(schedule.dispatchCount, 1, 1);
      }
      sortPass.end();
      lastSortState = { generation: uploadGeneration, sortOrder, m2, m6, m10, m14 };
    }

    // Pass 3 (+ Pass 4 HDR asinh tone-map for optically-thin when rgba16float target is available)
    let hdrToneMapped = false;
    if (colorView) {
      if (!isBeerLambert && hasHdrTarget && toneMapPipeline) {
        const hdr = ensureHdrTexture(vpW, vpH);
        if (hdr) {
          // Pass 3a: Accumulate optically-thin splats in rgba16float HDR target without 8-bit clipping
          const accumPass = encoder.beginRenderPass({
            label: "astro-3dgs-hdr-accum-pass",
            colorAttachments: [
              {
                view: hdr.view,
                loadOp: "clear",
                storeOp: "store",
                clearValue: { r: 0, g: 0, b: 0, a: 0 },
              },
            ],
          });
          accumPass.setPipeline(thinRenderPipeline);
          accumPass.setBindGroup(0, thinRenderBindGroup);
          accumPass.draw(4, splatCount, 0, 0);
          accumPass.end();

          // Pass 3b: Fullscreen asinh stretch + tone-mapping onto swapchain
          const exposure = Number.isFinite(frame.exposure) && frame.exposure > 0 ? frame.exposure : 1.0;
          const softening = Number.isFinite(frame.softening) && frame.softening > 0 ? frame.softening : 1.0;
          toneMapUniformF32[0] = Number.isFinite(clearColor.r) ? clearColor.r : 0;
          toneMapUniformF32[1] = Number.isFinite(clearColor.g) ? clearColor.g : 0;
          toneMapUniformF32[2] = Number.isFinite(clearColor.b) ? clearColor.b : 0;
          toneMapUniformF32[3] = Number.isFinite(clearColor.a) ? clearColor.a : 0;
          toneMapUniformF32[4] = exposure;
          toneMapUniformF32[5] = softening;
          toneMapUniformU32[6] = hybridAdditive ? 1 : 0;
          toneMapUniformU32[7] = 0;
          device.queue.writeBuffer(toneMapUniformBuffer, 0, toneMapUniformScratch);

          const tonePass = encoder.beginRenderPass({
            label: "astro-3dgs-tonemap-pass",
            colorAttachments: [
              {
                view: colorView,
                loadOp,
                storeOp: "store",
                clearValue: clearColor,
              },
            ],
          });
          tonePass.setPipeline(toneMapPipeline);
          tonePass.setBindGroup(0, hdr.bindGroup);
          tonePass.draw(3, 1, 0, 0);
          tonePass.end();
          hdrToneMapped = true;
        }
      }

      if (!hdrToneMapped) {
        const renderPass = encoder.beginRenderPass({
          label: "astro-3dgs-render-pass",
          colorAttachments: [
            {
              view: colorView,
              loadOp,
              storeOp: "store",
              clearValue: clearColor,
            },
          ],
        });
        renderPass.setPipeline(isBeerLambert ? beerLambertRenderPipeline : thinRenderPipeline);
        renderPass.setBindGroup(0, isBeerLambert ? beerLambertRenderBindGroup : thinRenderBindGroup);
        renderPass.draw(4, splatCount, 0, 0);
        renderPass.end();
      }
    }

    device.queue.submit([encoder.finish()]);

    return {
      backend: "webgpu",
      mode: activeMode,
      splatCount,
      sorted: shouldSort,
      sortCached,
      bitonicPasses: shouldSort ? schedule.passCount : 0,
      dimmingFactor,
      hdrToneMapped,
      hybridAdditive,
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
   * Deterministically destroy all allocated GPUBuffers/GPUTextures and clear references (idempotent).
   */
  function dispose() {
    if (disposed) return;
    disposed = true;
    if (uncapturedListenerAttached && typeof device.removeEventListener === "function") {
      try {
        device.removeEventListener("uncapturederror", uncapturedErrorHandler);
      } catch {
        // ignore listener removal failure during teardown
      }
      uncapturedListenerAttached = false;
    }
    for (const buf of activeBuffers) {
      releaseBuffer(buf);
    }
    activeBuffers.clear();
    for (const tex of activeTextures) {
      releaseTexture(tex);
    }
    activeTextures.clear();
    splatStorageBuffer = null;
    projectedBuffer = null;
    sortBuffer = null;
    bitonicUniformBuffer = null;
    hdrTexture = null;
    hdrTextureView = null;
    hdrWidth = 0;
    hdrHeight = 0;
    toneMapBindGroup = null;
    projectBindGroup = null;
    bitonicBindGroup = null;
    thinRenderBindGroup = null;
    beerLambertRenderBindGroup = null;
    splatCount = 0;
    paddedSortCount = 0;
    uploadedTotalWeight = 0;
    lastSortState = null;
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
      toneMap: ASTRO_SPLAT_TONEMAP_WGSL,
    }),
    getStats: () => ({
      backend: "webgpu",
      splatCount,
      paddedSortCount,
      activeBufferCount: activeBuffers.size,
      activeTextureCount: activeTextures.size,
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
  const opts = options && typeof options === "object" ? options : {};
  const preferWebGPU = opts.preferWebGPU !== false;
  let activeBackend = null;
  let activeKind = "none";
  let activeCanvas = opts.canvas || null;
  let webgpuContextAcquired = false;
  let fallbackReason = null;
  let disposed = false;
  let runtimeFailed = false;
  let lastUploadedSplats = null;
  let currentMode = opts.mode === ASTRO_SPLAT_MODE_BEER_LAMBERT
    ? ASTRO_SPLAT_MODE_BEER_LAMBERT
    : ASTRO_SPLAT_MODE_OPTICALLY_THIN;

  function isRawCgsBuffer(data) {
    return data instanceof ArrayBuffer || ArrayBuffer.isView(data);
  }

  function createFallbackCanvasCandidate(sourceCanvas) {
    if (typeof opts.createFallbackCanvas === "function") {
      return opts.createFallbackCanvas(sourceCanvas);
    }
    if (opts.fallbackCanvas) {
      return opts.fallbackCanvas;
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
        if ("hidden" in sourceCanvas && "hidden" in replacement) {
          replacement.hidden = sourceCanvas.hidden;
        }
        if (
          typeof sourceCanvas.getAttribute === "function" &&
          typeof replacement.setAttribute === "function"
        ) {
          const ariaHidden = sourceCanvas.getAttribute("aria-hidden");
          if (ariaHidden !== null) {
            replacement.setAttribute("aria-hidden", ariaHidden);
          }
        }
      }
      return replacement;
    }
    return null;
  }

  function resolveWebGL2Context() {
    if (opts.gl) return opts.gl;

    // If the original canvas has not been locked to a WebGPU context yet,
    // acquire WebGL2 directly on it.
    if (!webgpuContextAcquired && activeCanvas && typeof activeCanvas.getContext === "function") {
      const directGl = activeCanvas.getContext("webgl2", { preserveDrawingBuffer: true });
      if (directGl) return directGl;
    }

    // Once getContext("webgpu") succeeds on an HTMLCanvasElement, the spec
    // locks that canvas's context mode so getContext("webgl2") returns null.
    // Provision a fresh fallback canvas and swap it into the DOM if attached.
    const candidate = createFallbackCanvasCandidate(activeCanvas);
    if (candidate && typeof candidate.getContext === "function") {
      const fallbackGl = candidate.getContext("webgl2", { preserveDrawingBuffer: true });
      if (fallbackGl) {
        if (
          activeCanvas &&
          candidate !== activeCanvas &&
          activeCanvas.parentNode &&
          typeof activeCanvas.parentNode.replaceChild === "function"
        ) {
          try {
            activeCanvas.parentNode.replaceChild(candidate, activeCanvas);
          } catch {
            // keep acquired fallback canvas even if DOM swap fails
          }
        }
        activeCanvas = candidate;
        return fallbackGl;
      }
    }

    // Final fallback for non-DOM/mock canvases that may permit dual contexts
    if (webgpuContextAcquired && activeCanvas && typeof activeCanvas.getContext === "function") {
      return activeCanvas.getContext("webgl2", { preserveDrawingBuffer: true });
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

  function initWebGL2Fallback(reason, preResolvedGl = null, { rethrowUploadError = true } = {}) {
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

    try {
      activeBackend = createAstroSplatWebGL2Renderer(gl, {
        mode: currentMode,
        sigmaRadius: opts.sigmaRadius,
        lowPassVar: opts.lowPassVar,
      });
    } catch (glErr) {
      activeKind = "none";
      throw glErr;
    }
    activeKind = "webgl2";

    if (lastUploadedSplats) {
      try {
        if (isRawCgsBuffer(lastUploadedSplats)) {
          const decoded = activeBackend.uploadProgressivePrefix(lastUploadedSplats, 1.0);
          lastUploadedSplats = decoded;
        } else {
          activeBackend.uploadSplats(lastUploadedSplats);
        }
      } catch (uploadErr) {
        if (rethrowUploadError) {
          throw uploadErr;
        }
        try {
          activeBackend.uploadSplats({ count: 0 });
        } catch {
          // ignore secondary reset error after failed fallback re-upload
        }
        const uploadMsg = uploadErr instanceof Error ? uploadErr.message : String(uploadErr);
        fallbackReason = `${reason} (splat re-upload failed: ${uploadMsg})`;
        lastUploadedSplats = null;
      }
    }
    if (typeof opts.onFallback === "function") {
      try {
        opts.onFallback(fallbackReason);
      } catch {
        // isolate fallback listener errors so healthy WebGL2 fallback stays active
      }
    }
  }

  if (preferWebGPU) {
    const probe = await probeWebGPUCapability({
      gpu: opts.gpu,
      powerPreference: opts.powerPreference,
    });

    if (probe.available && probe.adapter) {
      try {
        // Request elevated storage/buffer/workgroup limits clamped to adapter.limits
        // so large >2M splat packs do not silently fail on the 128 MiB default cap.
        const adapterLimits = probe.adapter.limits;
        const requiredLimits = {};
        if (adapterLimits && typeof adapterLimits === "object") {
          if (Number.isFinite(adapterLimits.maxStorageBufferBindingSize) && adapterLimits.maxStorageBufferBindingSize > 0) {
            requiredLimits.maxStorageBufferBindingSize = Math.min(
              adapterLimits.maxStorageBufferBindingSize,
              1024 * 1024 * 1024,
            );
          }
          if (Number.isFinite(adapterLimits.maxBufferSize) && adapterLimits.maxBufferSize > 0) {
            requiredLimits.maxBufferSize = Math.min(
              adapterLimits.maxBufferSize,
              1024 * 1024 * 1024,
            );
          }
          if (Number.isFinite(adapterLimits.maxComputeWorkgroupsPerDimension) && adapterLimits.maxComputeWorkgroupsPerDimension > 0) {
            requiredLimits.maxComputeWorkgroupsPerDimension =
              adapterLimits.maxComputeWorkgroupsPerDimension;
          }
        }
        const device =
          Object.keys(requiredLimits).length > 0
            ? await probe.adapter.requestDevice({ requiredLimits })
            : await probe.adapter.requestDevice();
        if (
          !device ||
          typeof device.createShaderModule !== "function" ||
          !device.queue ||
          typeof device.queue.writeBuffer !== "function" ||
          typeof device.queue.submit !== "function"
        ) {
          throw new Error("WebGPU adapter.requestDevice() returned an invalid or null device");
        }
        ownedDevice = device;
        let context = null;
        if (activeCanvas && typeof activeCanvas.getContext === "function") {
          context = activeCanvas.getContext("webgpu");
          if (!context) {
            throw new Error('canvas.getContext("webgpu") returned null');
          }
          webgpuContextAcquired = true;
          if (typeof context.configure === "function") {
            context.configure({
              device,
              format: opts.format || probe.preferredFormat,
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
        const handleRuntimeWebGPUFailure = (reason) => {
          if (disposed || runtimeFailed) return;
          runtimeFailed = true;
          const gl = resolveWebGL2Context();
          if (gl) {
            try {
              initWebGL2Fallback(reason, gl, { rethrowUploadError: false });
            } catch (fbErr) {
              const fbMsg = fbErr instanceof Error ? fbErr.message : String(fbErr);
              fallbackReason = `${reason} (WebGL2 fallback failed: ${fbMsg})`;
              activeBackend = null;
              activeKind = "none";
              releaseOwnedWebGPU();
            }
          } else {
            fallbackReason = `${reason} (WebGL2 fallback unavailable)`;
            if (activeBackend) {
              try {
                activeBackend.dispose();
              } catch {
                // ignore secondary teardown error
              }
              activeBackend = null;
            }
            activeKind = "none";
            releaseOwnedWebGPU();
          }
        };
        try {
          activeBackend = createAstroSplatWebGPURenderer(device, {
            mode: currentMode,
            sigmaRadius: opts.sigmaRadius,
            lowPassVar: opts.lowPassVar,
            format: opts.format || probe.preferredFormat,
            context,
            onDeviceLost: (info) => {
              const lostMsg = info?.message || info?.reason || "WebGPU device lost";
              handleRuntimeWebGPUFailure(`WebGPU device lost: ${lostMsg}`);
            },
            onUncapturedError: (gpuErr) => {
              const errMsg = gpuErr?.message || String(gpuErr || "WebGPU uncaptured error");
              handleRuntimeWebGPUFailure(`WebGPU error: ${errMsg}`);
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
          if (disposed || runtimeFailed) {
            // Runtime device loss / uncaptured error already transitioned or disposed the backend
          } else if (validationErr) {
            throw new Error(
              `WebGPU pipeline validation failed: ${validationErr.message || String(validationErr)}`,
            );
          }
        }
        if (!disposed && !runtimeFailed) {
          activeKind = "webgpu";
        }
      } catch (err) {
        if (!disposed && !runtimeFailed) {
          const reason = err instanceof Error ? err.message : String(err);
          initWebGL2Fallback(reason);
        }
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
      const prevUploaded = lastUploadedSplats;
      lastUploadedSplats = splatData;
      try {
        return activeBackend.uploadSplats(splatData);
      } catch (err) {
        if (activeKind === "webgpu" && err && err.code === "WEBGPU_LIMIT_EXCEEDED") {
          const gl = resolveWebGL2Context();
          if (gl) {
            initWebGL2Fallback(err.message, gl);
            return {
              count: activeBackend.getSplatCount(),
              preserveViewState: true,
              fallback: true,
            };
          }
        }
        lastUploadedSplats = prevUploaded;
        throw err;
      }
    },
    uploadProgressivePrefix(buffer, fraction = 1.0, decodeOpts = {}) {
      ensureActive();
      try {
        const decoded = activeBackend.uploadProgressivePrefix(buffer, fraction, decodeOpts);
        lastUploadedSplats = decoded;
        return decoded;
      } catch (err) {
        if (activeKind === "webgpu" && err && err.code === "WEBGPU_LIMIT_EXCEEDED") {
          const decoded = decodeProgressiveSplatPrefix(buffer, fraction, decodeOpts);
          lastUploadedSplats = decoded;
          const gl = resolveWebGL2Context();
          if (gl) {
            initWebGL2Fallback(err.message, gl);
            return decoded;
          }
        }
        throw err;
      }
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
      try {
        if (activeBackend) {
          activeBackend.dispose();
        }
      } finally {
        activeBackend = null;
        releaseOwnedWebGPU();
        lastUploadedSplats = null;
      }
    },
  };
}
