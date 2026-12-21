// Wave 91B: WebGL2 Hardware-Accelerated Instanced Astro-3DGS Renderer
// Scientifically exact, mass- and flux-conserving Anisotropic 3D Gaussian Splatting
// for HaloSight.
//
// Pure-JS mathematical & binary streaming helpers (runnable in Node without WebGL2):
//   - computeSplatCov3D(scale, quat)
//   - projectSplatCov2D(cov3d, viewMatrix, focalX, focalY, options)
//   - sortSplatsByDepth(positions, viewMatrix, options)
//   - computeCrc32(bytes)
//   - packCgsSplats(splats, metadata)
//   - parseCgsSplatHeader(buffer)
//   - decodeProgressiveSplatPrefix(buffer, fraction, options)
//
// Hardware-accelerated WebGL2 instanced renderer:
//   - createAstroSplatWebGL2Renderer(gl, options)
//   - ASTRO_SPLAT_VERTEX_SHADER / ASTRO_SPLAT_FRAGMENT_SHADER (GLSL ES 3.00)

export const CGS_SPLAT_MAGIC = "CGSSPLT1";
export const CGS_SPLAT_HEADER_BYTES = 40;
export const CGS_SPLAT_VERSION = 1;
export const CGS_SPLAT_RECORD_STRIDE_F32 = 64; // 16 x float32
export const CGS_SPLAT_FLAG_IMPORTANCE_SORTED = 1 << 0;
export const CGS_SPLAT_FLAG_OPTICALLY_THIN = 1 << 1;
export const CGS_SPLAT_FLAG_BEER_LAMBERT = 1 << 2;

export const ASTRO_SPLAT_MODE_OPTICALLY_THIN = "optically-thin";
export const ASTRO_SPLAT_MODE_BEER_LAMBERT = "beer-lambert";

const TWO_PI = 2.0 * Math.PI;
const MIN_SCALE = 1e-8;
const MIN_EIGENVALUE = 1e-18;

// ---------------------------------------------------------------------------
// IEEE 802.3 CRC32 (lazy-initialized 256-entry lookup table)
// ---------------------------------------------------------------------------
let _crc32Table = null;
function getCrc32Table() {
  if (_crc32Table) return _crc32Table;
  const tbl = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    tbl[i] = c >>> 0;
  }
  _crc32Table = tbl;
  return tbl;
}

/**
 * Compute standard IEEE CRC32 checksum over a byte slice.
 * @param {Uint8Array} bytes
 * @returns {number} unsigned 32-bit CRC32
 */
export function computeCrc32(bytes) {
  if (!bytes || !bytes.length) return 0;
  const tbl = getCrc32Table();
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = tbl[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function toUint8View(buffer) {
  if (buffer instanceof Uint8Array) {
    return buffer;
  }
  if (ArrayBuffer.isView(buffer)) {
    return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  }
  if (buffer instanceof ArrayBuffer) {
    return new Uint8Array(buffer);
  }
  throw new TypeError("Expected ArrayBuffer or ArrayBufferView for CGSSPLT1 buffer");
}

// ---------------------------------------------------------------------------
// 1. Exact 3D Anisotropic Covariance Matrix: Sigma_3D = R * S * S^T * R^T
// ---------------------------------------------------------------------------

/**
 * Compute the exact symmetric positive-definite 3x3 covariance matrix of an
 * anisotropic 3D Gaussian from its principal standard deviations and unit
 * orientation quaternion.
 *
 * @param {ArrayLike<number>} scale [sx, sy, sz] standard deviations (clamped >= 1e-8)
 * @param {ArrayLike<number>} [quat=[0,0,0,1]] quaternion [qx, qy, qz, qw]
 * @returns {{
 *   xx: number, xy: number, xz: number,
 *   yy: number, yz: number, zz: number,
 *   upper6: Float64Array,
 *   matrix3x3: Float64Array,
 *   det: number,
 *   rotation: Float64Array,
 * }}
 */
export function computeSplatCov3D(scale, quat = [0, 0, 0, 1]) {
  const rawSx = Number(scale?.[0]);
  const rawSy = Number(scale?.[1]);
  const rawSz = Number(scale?.[2]);
  const sx = Number.isFinite(rawSx) ? Math.max(MIN_SCALE, rawSx) : MIN_SCALE;
  const sy = Number.isFinite(rawSy) ? Math.max(MIN_SCALE, rawSy) : MIN_SCALE;
  const sz = Number.isFinite(rawSz) ? Math.max(MIN_SCALE, rawSz) : MIN_SCALE;

  let qx = Number(quat?.[0] ?? 0);
  let qy = Number(quat?.[1] ?? 0);
  let qz = Number(quat?.[2] ?? 0);
  let qw = Number(quat?.[3] ?? 1);
  const qNorm = Math.hypot(qx, qy, qz, qw);
  if (qNorm > 1e-15 && Number.isFinite(qNorm)) {
    qx /= qNorm;
    qy /= qNorm;
    qz /= qNorm;
    qw /= qNorm;
  } else {
    qx = 0;
    qy = 0;
    qz = 0;
    qw = 1;
  }

  // Orthonormal 3x3 rotation matrix R (row-major) from unit quaternion (qx, qy, qz, qw)
  const xx2 = 2 * qx * qx;
  const yy2 = 2 * qy * qy;
  const zz2 = 2 * qz * qz;
  const xy2 = 2 * qx * qy;
  const xz2 = 2 * qx * qz;
  const yz2 = 2 * qy * qz;
  const xw2 = 2 * qx * qw;
  const yw2 = 2 * qy * qw;
  const zw2 = 2 * qz * qw;

  const r00 = 1 - (yy2 + zz2);
  const r01 = xy2 - zw2;
  const r02 = xz2 + yw2;

  const r10 = xy2 + zw2;
  const r11 = 1 - (xx2 + zz2);
  const r12 = yz2 - xw2;

  const r20 = xz2 - yw2;
  const r21 = yz2 + xw2;
  const r22 = 1 - (xx2 + yy2);

  // M = R * diag(sx, sy, sz)
  const m00 = r00 * sx, m01 = r01 * sy, m02 = r02 * sz;
  const m10 = r10 * sx, m11 = r11 * sy, m12 = r12 * sz;
  const m20 = r20 * sx, m21 = r21 * sy, m22 = r22 * sz;

  // Sigma = M * M^T (symmetric)
  const xx = m00 * m00 + m01 * m01 + m02 * m02;
  const xy = m00 * m10 + m01 * m11 + m02 * m12;
  const xz = m00 * m20 + m01 * m21 + m02 * m22;
  const yy = m10 * m10 + m11 * m11 + m12 * m12;
  const yz = m10 * m20 + m11 * m21 + m12 * m22;
  const zz = m20 * m20 + m21 * m21 + m22 * m22;

  const det =
    xx * (yy * zz - yz * yz) -
    xy * (xy * zz - yz * xz) +
    xz * (xy * yz - yy * xz);

  return {
    xx,
    xy,
    xz,
    yy,
    yz,
    zz,
    upper6: new Float64Array([xx, xy, xz, yy, yz, zz]),
    matrix3x3: new Float64Array([
      xx, xy, xz,
      xy, yy, yz,
      xz, yz, zz,
    ]),
    det,
    rotation: new Float64Array([
      r00, r01, r02,
      r10, r11, r12,
      r20, r21, r22,
    ]),
  };
}

// ---------------------------------------------------------------------------
// 2. Exact EWA 2D Projected Covariance, Eigenvalues, 3-Sigma Quad & Norm
// ---------------------------------------------------------------------------

function extractCov3DComponents(cov3d) {
  if (cov3d && typeof cov3d === "object" && "xx" in cov3d) {
    return [cov3d.xx, cov3d.xy, cov3d.xz, cov3d.yy, cov3d.yz, cov3d.zz];
  }
  if (cov3d && cov3d.length === 6) {
    return [cov3d[0], cov3d[1], cov3d[2], cov3d[3], cov3d[4], cov3d[5]];
  }
  if (cov3d && cov3d.length === 9) {
    return [cov3d[0], cov3d[1], cov3d[2], cov3d[4], cov3d[5], cov3d[8]];
  }
  throw new TypeError("cov3d must be a computeSplatCov3D result, 6-element upper-triangular array, or 9-element 3x3 array");
}

function extractViewRotation3x3(viewMatrix) {
  if (!viewMatrix) {
    return [1, 0, 0, 0, 1, 0, 0, 0, 1];
  }
  if (viewMatrix.length === 16) {
    // Column-major 4x4 WebGL view matrix -> row-major 3x3 rotation block W
    return [
      viewMatrix[0], viewMatrix[4], viewMatrix[8],
      viewMatrix[1], viewMatrix[5], viewMatrix[9],
      viewMatrix[2], viewMatrix[6], viewMatrix[10],
    ];
  }
  if (viewMatrix.length === 9) {
    // Row-major 3x3 rotation matrix
    return [
      viewMatrix[0], viewMatrix[1], viewMatrix[2],
      viewMatrix[3], viewMatrix[4], viewMatrix[5],
      viewMatrix[6], viewMatrix[7], viewMatrix[8],
    ];
  }
  throw new TypeError("viewMatrix must be a 16-element column-major 4x4 matrix or 9-element 3x3 matrix");
}

/**
 * Project a 3D Gaussian covariance into 2D screen/image space using exact
 * EWA (Elliptical Weighted Average) marginalization along the viewing axis.
 *
 * When `options.perspective` is true (or `options.meanWorld` / `options.zCam` is
 * supplied without `perspective: false`), applies the Zwicker et al. (2001)
 * local affine perspective Jacobian J at camera-space center (tx, ty, tz).
 * Otherwise computes the exact orthographic line-of-sight marginal covariance
 * scaled by (focalX, focalY), conserving integrated 2D flux identically under
 * any orthonormal camera rotation.
 *
 * @param {object|ArrayLike<number>} cov3d
 * @param {ArrayLike<number>} viewMatrix 16-element column-major 4x4 or 9-element 3x3 matrix
 * @param {number} [focalX=1]
 * @param {number} [focalY=1]
 * @param {object} [options]
 * @param {ArrayLike<number>} [options.meanWorld] optional world-space center [x,y,z] for perspective EWA
 * @param {number} [options.zCam] optional positive camera depth for perspective EWA
 * @param {boolean} [options.perspective] explicitly enable/disable perspective Jacobian
 * @param {number} [options.lowPassVariance=0] optional screen-space anti-aliasing variance (px^2)
 * @param {number} [options.sigmaRadius=3.0] bounding quad radius in standard deviations
 */
export function projectSplatCov2D(cov3d, viewMatrix, focalX = 1.0, focalY = 1.0, options = {}) {
  const opts = options && typeof options === "object" ? options : {};
  const [s00, s01, s02, s11, s12, s22] = extractCov3DComponents(cov3d);
  const [
    w00, w01, w02,
    w10, w11, w12,
    w20, w21, w22,
  ] = extractViewRotation3x3(viewMatrix);

  const fx = Number.isFinite(focalX) ? focalX : 1.0;
  const fy = Number.isFinite(focalY) ? focalY : 1.0;
  const rawLowPass = Number(opts.lowPassVariance);
  const lowPass = Number.isFinite(rawLowPass) ? Math.max(0.0, rawLowPass) : 0.0;
  const rawSigma = Number(opts.sigmaRadius);
  // Non-positive or non-finite sigmaRadius falls back to the 3-sigma default rather than clamping to 0.5.
  const sigmaRadius = Number.isFinite(rawSigma) && rawSigma > 0 ? Math.max(0.5, rawSigma) : 3.0;

  // Camera-space 3D covariance: Sigma_cam = W * Sigma_3D * W^T
  // First compute T = W * Sigma_3D (3x3)
  const t00 = w00 * s00 + w01 * s01 + w02 * s02;
  const t01 = w00 * s01 + w01 * s11 + w02 * s12;
  const t02 = w00 * s02 + w01 * s12 + w02 * s22;

  const t10 = w10 * s00 + w11 * s01 + w12 * s02;
  const t11 = w10 * s01 + w11 * s11 + w12 * s12;
  const t12 = w10 * s02 + w11 * s12 + w12 * s22;

  const t20 = w20 * s00 + w21 * s01 + w22 * s02;
  const t21 = w20 * s01 + w21 * s11 + w22 * s12;
  const t22 = w20 * s02 + w21 * s12 + w22 * s22;

  // Symmetric entries of Sigma_cam = T * W^T
  const c00 = t00 * w00 + t01 * w01 + t02 * w02;
  const c01 = t00 * w10 + t01 * w11 + t02 * w12;
  const c02 = t00 * w20 + t01 * w21 + t02 * w22;
  const c11 = t10 * w10 + t11 * w11 + t12 * w12;
  const c12 = t10 * w20 + t11 * w21 + t12 * w22;
  const c22 = t20 * w20 + t21 * w21 + t22 * w22;

  const usePerspective =
    opts.perspective === true ||
    (opts.perspective !== false && (opts.meanWorld != null || opts.zCam != null));

  let cxx, cxy, cyy;
  if (usePerspective) {
    let tx = 0;
    let ty = 0;
    let tz = -1;
    if (opts.meanWorld && viewMatrix && viewMatrix.length === 16) {
      const rawMx = Number(opts.meanWorld[0]);
      const rawMy = Number(opts.meanWorld[1]);
      const rawMz = Number(opts.meanWorld[2]);
      const mx = Number.isFinite(rawMx) ? rawMx : 0;
      const my = Number.isFinite(rawMy) ? rawMy : 0;
      const mz = Number.isFinite(rawMz) ? rawMz : 0;
      tx = viewMatrix[0] * mx + viewMatrix[4] * my + viewMatrix[8] * mz + viewMatrix[12];
      ty = viewMatrix[1] * mx + viewMatrix[5] * my + viewMatrix[9] * mz + viewMatrix[13];
      tz = viewMatrix[2] * mx + viewMatrix[6] * my + viewMatrix[10] * mz + viewMatrix[14];
    } else if (opts.zCam != null) {
      const rawZ = Number(opts.zCam);
      tz = Number.isFinite(rawZ) && rawZ !== 0 ? -Math.abs(rawZ) : -1.0;
    }
    const z = Math.max(1e-6, Math.abs(tz));
    const invZ = 1.0 / z;
    const invZ2 = invZ * invZ;
    // OpenGL camera looks down -Z: x_screen = fx * tx / (-tz), y_screen = fy * ty / (-tz)
    // d(x_screen)/d(tx, ty, tz) = (fx/z, 0, fx*tx/z^2) when tz < 0
    const sgn = tz <= 0 ? 1.0 : -1.0;
    const j00 = fx * invZ;
    const j02 = sgn * fx * tx * invZ2;
    const j11 = fy * invZ;
    const j12 = sgn * fy * ty * invZ2;

    // 2x3 Jacobian J applied to Sigma_cam: Sigma_2D = J * Sigma_cam * J^T
    const jc00 = j00 * c00 + j02 * c02;
    const jc01 = j00 * c01 + j02 * c12;
    const jc02 = j00 * c02 + j02 * c22;

    const jc10 = j11 * c01 + j12 * c02;
    const jc11 = j11 * c11 + j12 * c12;
    const jc12 = j11 * c12 + j12 * c22;

    cxx = jc00 * j00 + jc02 * j02 + lowPass;
    cxy = jc01 * j11 + jc02 * j12;
    cyy = jc11 * j11 + jc12 * j12 + lowPass;
    void jc10;
  } else {
    // Exact orthographic line-of-sight marginalization scaled by (focalX, focalY)
    cxx = fx * fx * c00 + lowPass;
    cxy = fx * fy * c01;
    cyy = fy * fy * c11 + lowPass;
  }

  // Numerically stable symmetric 2x2 eigen-decomposition
  // Avoids catastrophic cancellation for extreme aspect ratios (e.g. 10:1:1 filaments)
  const covFinite = Number.isFinite(cxx) && Number.isFinite(cyy) && Number.isFinite(cxy);
  const scaleDown =
    covFinite && (Math.abs(cxx) > 1e150 || Math.abs(cyy) > 1e150 || Math.abs(cxy) > 1e150)
      ? 1e-160
      : 1.0;

  let lambda1;
  let lambda2;
  let det;
  let detOverflow = false;
  if (!covFinite) {
    const hasNaN = Number.isNaN(cxx) || Number.isNaN(cyy) || Number.isNaN(cxy);
    const posInf = !hasNaN && (cxx === Number.POSITIVE_INFINITY || cyy === Number.POSITIVE_INFINITY);
    if (posInf) {
      detOverflow = true;
      lambda1 = Number.MAX_VALUE;
      lambda2 = Number.isFinite(cxx)
        ? Math.max(MIN_EIGENVALUE, cxx)
        : (Number.isFinite(cyy) ? Math.max(MIN_EIGENVALUE, cyy) : Number.MAX_VALUE);
      det = Number.MAX_VALUE;
    } else {
      lambda1 = MIN_EIGENVALUE;
      lambda2 = MIN_EIGENVALUE;
      det = MIN_EIGENVALUE * MIN_EIGENVALUE;
    }
  } else {
    const sCxx = cxx * scaleDown;
    const sCyy = cyy * scaleDown;
    const sCxy = cxy * scaleDown;
    const mid = 0.5 * (sCxx + sCyy);
    const halfDiff = 0.5 * (sCxx - sCyy);
    const disc = Math.hypot(halfDiff, sCxy);

    const rawLambda1 = (mid + disc) / scaleDown;
    const rawLambda2 = (mid - disc) / scaleDown;
    lambda1 = Number.isFinite(rawLambda1)
      ? Math.max(MIN_EIGENVALUE, rawLambda1)
      : (rawLambda1 > 0 ? Number.MAX_VALUE : MIN_EIGENVALUE);
    lambda2 = Number.isFinite(rawLambda2)
      ? Math.max(MIN_EIGENVALUE, rawLambda2)
      : (rawLambda2 > 0 ? Number.MAX_VALUE : MIN_EIGENVALUE);

    const rawDet = cxx * cyy - cxy * cxy;
    if (Number.isFinite(rawDet)) {
      det = Math.max(MIN_EIGENVALUE * MIN_EIGENVALUE, rawDet);
    } else {
      const scaledDet =
        (cxx * 1e-160) * (cyy * 1e-160) - (cxy * 1e-160) * (cxy * 1e-160);
      if (
        rawDet === Number.POSITIVE_INFINITY ||
        (Number.isNaN(rawDet) && Number.isFinite(scaledDet) && scaledDet > 0)
      ) {
        detOverflow = true;
        det = Number.MAX_VALUE;
      } else {
        det = MIN_EIGENVALUE * MIN_EIGENVALUE;
      }
    }
  }

  // Unit major eigenvector e1 corresponding to lambda1
  let e1x, e1y;
  if (!covFinite || !Number.isFinite(cxy) || Math.abs(cxy) <= 1e-15 * lambda1) {
    if (cxx >= cyy) {
      e1x = 1.0;
      e1y = 0.0;
    } else {
      e1x = 0.0;
      e1y = 1.0;
    }
  } else if (cxx >= cyy) {
    const vx = lambda1 - cyy;
    const vy = cxy;
    const len = Math.hypot(vx, vy);
    if (Number.isFinite(len) && len > 0) {
      e1x = vx / len;
      e1y = vy / len;
    } else {
      e1x = 1.0;
      e1y = 0.0;
    }
  } else {
    const vx = cxy;
    const vy = lambda1 - cxx;
    const len = Math.hypot(vx, vy);
    if (Number.isFinite(len) && len > 0) {
      e1x = vx / len;
      e1y = vy / len;
    } else {
      e1x = 0.0;
      e1y = 1.0;
    }
  }
  const e2x = -e1y;
  const e2y = e1x;

  // 3-sigma (or sigmaRadius) bounding quad half-axes
  const rawR1 = sigmaRadius * Math.sqrt(lambda1);
  const rawR2 = sigmaRadius * Math.sqrt(lambda2);
  const r1 = Number.isFinite(rawR1) ? rawR1 : Number.MAX_VALUE;
  const r2 = Number.isFinite(rawR2) ? rawR2 : Number.MAX_VALUE;
  const majorAxis = [e1x * r1, e1y * r1];
  const minorAxis = [e2x * r2, e2y * r2];

  // Inverse 2x2 covariance (conic), exact infinite-support 2D Gaussian normalization
  // 1 / (2*pi*sqrt(det)), and retained-mass renormalization for truncation at sigmaRadius
  const retainedMass = Math.max(1e-6, 1.0 - Math.exp(-0.5 * sigmaRadius * sigmaRadius));
  let conic;
  let norm2D;
  let truncatedNorm2D;
  if (!covFinite || detOverflow) {
    conic = [0, 0, 0];
    norm2D = 0;
    truncatedNorm2D = 0;
  } else {
    const invDet = 1.0 / det;
    const cInv00 = cyy * invDet;
    const cInv01 = -cxy * invDet;
    const cInv11 = cxx * invDet;
    conic =
      Number.isFinite(cInv00) && Number.isFinite(cInv01) && Number.isFinite(cInv11)
        ? [cInv00, cInv01, cInv11]
        : [0, 0, 0];
    const rawNorm2D = 1.0 / (TWO_PI * Math.sqrt(det));
    norm2D = Number.isFinite(rawNorm2D) ? rawNorm2D : 0;
    const rawTruncNorm2D = norm2D / retainedMass;
    truncatedNorm2D = Number.isFinite(rawTruncNorm2D) ? rawTruncNorm2D : 0;
  }

  return {
    cxx: Number.isFinite(cxx) ? cxx : (cxx > 0 ? Number.MAX_VALUE : 0),
    cxy: Number.isFinite(cxy) ? cxy : 0,
    cyy: Number.isFinite(cyy) ? cyy : (cyy > 0 ? Number.MAX_VALUE : 0),
    det,
    conic,
    lambda1,
    lambda2,
    eigenvector1: [e1x, e1y],
    eigenvector2: [e2x, e2y],
    majorAxis,
    minorAxis,
    radiusPx: r1,
    norm2D,
    truncatedNorm2D,
    retainedMass,
    sigmaRadius,
  };
}

// ---------------------------------------------------------------------------
// 3. Fast Typed-Array Depth Sort (Radix Sort for Beer-Lambert; Bypassed for Thin)
// ---------------------------------------------------------------------------

const _f32Scratch = new Float32Array(1);
const _u32Scratch = new Uint32Array(_f32Scratch.buffer);
const _radixCountsScratch = new Uint32Array(65536);
const NON_FINITE_SORT_KEY = 0xffffffff;

/**
 * Convert an IEEE-754 float into an order-preserving unsigned 32-bit sort key.
 * Ascending uint32 order corresponds identically to ascending float32 order
 * for all finite values. `-0.0` is normalized to `+0.0` for tie stability, and
 * non-finite values (`NaN`, `-NaN`, `±Infinity`, or float32 overflow) always map
 * to `NON_FINITE_SORT_KEY` (`0xffffffff`) so they sort stably to the tail in
 * both back-to-front and front-to-back order.
 */
function depthToSortableKey(val, frontToBack) {
  if (!Number.isFinite(val)) return NON_FINITE_SORT_KEY;
  _f32Scratch[0] = val === 0 ? 0 : val;
  const bits = _u32Scratch[0];
  // Catch float64 values that overflow float32 to +/-Infinity (exponent 0xff).
  if ((bits & 0x7f800000) === 0x7f800000) return NON_FINITE_SORT_KEY;
  const k = (bits & 0x80000000) ? (~bits >>> 0) : ((bits ^ 0x80000000) >>> 0);
  return frontToBack ? (~k >>> 0) : k;
}

function extractCameraDepthRow(viewMatrix) {
  if (viewMatrix == null) {
    return { m2: 0, m6: 0, m10: 1, m14: 0, degenerate: false };
  }
  const m2 = Number(viewMatrix[2]);
  const m6 = Number(viewMatrix[6]);
  const m10 = Number(viewMatrix[10]);
  const m14 = Number(viewMatrix[14]);
  const degenerate =
    viewMatrix.length < 15 ||
    !Number.isFinite(m2) ||
    !Number.isFinite(m6) ||
    !Number.isFinite(m10) ||
    !Number.isFinite(m14) ||
    !(Math.hypot(m2, m6, m10) > 1e-12);
  return { m2, m6, m10, m14, degenerate };
}

function isValidMat4(mat) {
  if (!mat || mat.length < 16) return false;
  for (let i = 0; i < 16; i++) {
    if (!Number.isFinite(Number(mat[i]))) return false;
  }
  return true;
}

/**
 * Sort splats by camera-space depth for Beer-Lambert dust/star radiative transfer.
 * Completely bypassed (O(1) no-sort) in optically-thin additive mode.
 *
 * In OpenGL right-handed camera coordinates (camera looking along -Z):
 *   z_cam = V[2]*x + V[6]*y + V[10]*z + V[14]
 *   - 'back-to-front' (default, for ONE / ONE_MINUS_SRC_ALPHA): farthest first
 *     (smallest z_cam -> largest z_cam).
 *   - 'front-to-back': closest first (largest z_cam -> smallest z_cam).
 *
 * @param {Float32Array|ArrayLike<number>} positions flat [x0,y0,z0, ...]
 * @param {ArrayLike<number>} viewMatrix 16-element column-major 4x4 view matrix
 * @param {object} [options]
 * @param {'optically-thin'|'beer-lambert'} [options.mode='beer-lambert']
 * @param {'back-to-front'|'front-to-back'} [options.order='back-to-front']
 * @param {number} [options.count] optional splat count override
 * @param {object} [options.scratch] optional reusable typed-array scratch pool
 * @returns {{
 *   indices: Uint32Array,
 *   depths: Float32Array|null,
 *   bypassed: boolean,
 *   order: string,
 *   count: number,
 * }}
 */
export function sortSplatsByDepth(positions, viewMatrix, options = {}) {
  const opts = options || {};
  const posLen = positions?.length ?? 0;
  const maxCount = Math.floor(posLen / 3);
  let count;
  if (opts.count != null) {
    const rawCount = Number(opts.count);
    if (Number.isFinite(rawCount)) {
      count = Math.max(0, Math.min(maxCount, Math.floor(rawCount)));
    } else {
      count = rawCount === Infinity ? maxCount : 0;
    }
  } else {
    count = maxCount;
  }
  const mode = opts.mode || ASTRO_SPLAT_MODE_BEER_LAMBERT;
  const order = opts.order || "back-to-front";

  // Optically-thin additive projection is strictly order-independent: bypass sort!
  if (mode === ASTRO_SPLAT_MODE_OPTICALLY_THIN) {
    const indices = new Uint32Array(count);
    for (let i = 0; i < count; i++) indices[i] = i;
    return { indices, depths: null, bypassed: true, order: "none", count };
  }

  const scratch = opts.scratch || null;
  let indices;
  let depths;
  let keys;
  let tmpIndices;
  let tmpKeys;
  if (scratch) {
    if (
      !scratch.indices || scratch.indices.length < count ||
      !scratch.depths || scratch.depths.length < count ||
      !scratch.keys || scratch.keys.length < count ||
      !scratch.tmpIndices || scratch.tmpIndices.length < count ||
      !scratch.tmpKeys || scratch.tmpKeys.length < count
    ) {
      scratch.indices = new Uint32Array(count);
      scratch.depths = new Float32Array(count);
      scratch.keys = new Uint32Array(count);
      scratch.tmpIndices = new Uint32Array(count);
      scratch.tmpKeys = new Uint32Array(count);
    }
    indices = scratch.indices.length === count ? scratch.indices : scratch.indices.subarray(0, count);
    depths = scratch.depths.length === count ? scratch.depths : scratch.depths.subarray(0, count);
    keys = scratch.keys;
    tmpIndices = scratch.tmpIndices;
    tmpKeys = scratch.tmpKeys;
  } else {
    indices = new Uint32Array(count);
    depths = new Float32Array(count);
    keys = count > 0 ? new Uint32Array(count) : null;
    tmpIndices = count > 1 ? new Uint32Array(count) : null;
    tmpKeys = count > 1 ? new Uint32Array(count) : null;
  }
  if (count === 0) {
    return { indices, depths, bypassed: false, order, count: 0 };
  }

  const { m2, m6, m10, m14, degenerate } = extractCameraDepthRow(viewMatrix);
  if (degenerate) {
    const safeDepth = Number.isFinite(m14) ? m14 : 0;
    for (let i = 0; i < count; i++) {
      indices[i] = i;
      depths[i] = safeDepth;
    }
    return { indices, depths, bypassed: true, order: "none", count };
  }

  const frontToBack = order === "front-to-back";

  for (let i = 0; i < count; i++) {
    const off = i * 3;
    const zCam = m2 * positions[off] + m6 * positions[off + 1] + m10 * positions[off + 2] + m14;
    depths[i] = zCam;
    indices[i] = i;
    // back-to-front => ascending zCam; front-to-back => descending zCam (invert finite bits only)
    keys[i] = depthToSortableKey(zCam, frontToBack);
  }

  if (count <= 1) {
    return { indices, depths, bypassed: false, order, count };
  }

  // 2-pass 16-bit LSD radix sort (O(N), zero heap object churn)
  const RADIX = 65536;
  const counts = scratch?.counts instanceof Uint32Array && scratch.counts.length === RADIX
    ? scratch.counts
    : _radixCountsScratch;
  counts.fill(0);

  // Pass 0: lower 16 bits
  for (let i = 0; i < count; i++) {
    counts[keys[i] & 0xffff]++;
  }
  let sum = 0;
  for (let b = 0; b < RADIX; b++) {
    const c = counts[b];
    counts[b] = sum;
    sum += c;
  }
  for (let i = 0; i < count; i++) {
    const k = keys[i];
    const dst = counts[k & 0xffff]++;
    tmpIndices[dst] = indices[i];
    tmpKeys[dst] = k;
  }

  // Pass 1: upper 16 bits
  counts.fill(0);
  for (let i = 0; i < count; i++) {
    counts[(tmpKeys[i] >>> 16) & 0xffff]++;
  }
  sum = 0;
  for (let b = 0; b < RADIX; b++) {
    const c = counts[b];
    counts[b] = sum;
    sum += c;
  }
  for (let i = 0; i < count; i++) {
    const k = tmpKeys[i];
    const dst = counts[(k >>> 16) & 0xffff]++;
    indices[dst] = tmpIndices[i];
  }

  return { indices, depths, bypassed: false, order, count };
}

// ---------------------------------------------------------------------------
// 4. Progressive Importance-Sorted CGSSPLT1 Binary Format Parser & Packer
// ---------------------------------------------------------------------------

/**
 * Convert physical astrophysical splat fields `(temperatureK, metallicityZsun,
 * opacityKappa, phase)` from a canonical `CGSSPLT1` 64-byte record into a
 * finite display RGBA color `[r, g, b, a]` in `[0, 1]^4`.
 *
 * Phases match Rust `cgs_core::gaussian_splat::SplatPhase`:
 *   0 = Gas, 1 = Star, 2 = Dust, 3 = Filament
 */
export function physicalSplatToDisplayRgba(
  temperatureK = 1.0e4,
  metallicityZsun = 0.3,
  opacityKappa = 0.0,
  phase = 0,
) {
  const safeT = Number.isFinite(temperatureK) && temperatureK > 0 ? temperatureK : 1.0e4;
  const safeZ = Number.isFinite(metallicityZsun) && metallicityZsun >= 0 ? metallicityZsun : 0.3;
  const safeK = Number.isFinite(opacityKappa) && opacityKappa >= 0 ? opacityKappa : 0.0;
  const zBoost = Math.min(1.0, Math.log10(1.0 + safeZ * 9.0));

  if (phase === 1) {
    // Star: warm white-gold tinted by temperature
    const tNorm = Math.max(0.0, Math.min(1.0, (Math.log10(Math.max(1000.0, safeT)) - 3.3) / 1.2));
    return [
      Math.min(1.0, 0.96 + 0.04 * tNorm),
      Math.min(1.0, 0.84 + 0.14 * tNorm),
      Math.min(1.0, 0.62 + 0.36 * tNorm),
      0.95,
    ];
  }
  if (phase === 2) {
    // Dust: warm dark-amber absorbing clump
    const alpha = safeK > 0 ? Math.min(0.98, 0.55 + 0.43 * (1.0 - Math.exp(-safeK))) : 0.75;
    return [0.42, 0.28, 0.18, alpha];
  }

  // Gas (0) or Filament (3): log10(T) thermal ramp from cool cyan (10^4 K) -> gold (10^5.5 K) -> hot coral (10^7 K)
  const logT = Math.max(2.0, Math.min(8.0, Math.log10(safeT)));
  const u = (logT - 3.5) / 4.0; // ~0 at 3e3 K, ~0.5 at 3e5 K, ~1 at 3e7 K
  const t = Math.max(0.0, Math.min(1.0, u));
  let r, g, b;
  if (t < 0.5) {
    const s = t * 2.0;
    r = 0.16 + 0.58 * s;
    g = 0.64 + 0.24 * s;
    b = 0.94 - 0.34 * s;
  } else {
    const s = (t - 0.5) * 2.0;
    r = 0.74 + 0.24 * s;
    g = 0.88 - 0.46 * s;
    b = 0.60 - 0.35 * s;
  }
  // Subtle metallicity saturation boost
  r = Math.max(0.0, Math.min(1.0, r + 0.05 * zBoost));
  g = Math.max(0.0, Math.min(1.0, g + 0.02 * zBoost));
  b = Math.max(0.0, Math.min(1.0, b));
  const a = phase === 3 ? 0.9 : 0.85;
  return [r, g, b, a];
}

function canonicalSplatImportance(weight, sx, sy, sz) {
  const s0 = Math.max(MIN_SCALE, Number.isFinite(sx) ? sx : MIN_SCALE);
  const s1 = Math.max(MIN_SCALE, Number.isFinite(sy) ? sy : MIN_SCALE);
  const s2 = Math.max(MIN_SCALE, Number.isFinite(sz) ? sz : MIN_SCALE);
  const w = Number.isFinite(weight) ? Math.abs(weight) : 0.0;
  return w * Math.pow(s0 * s1 * s2, 2.0 / 3.0);
}

/**
 * Pack an array of splat objects into a canonical `CGSSPLT1` v1 binary buffer
 * (100% wire-compatible with Rust `cgs_core::gaussian_splat` and Python
 * `build_astro_splat_pack.py`), with a 40-byte header, IEEE 802.3 CRC32
 * checksums, 64-byte physical records, and descending importance ordering.
 *
 * Header layout (40 bytes, little-endian):
 *   0..8   magic = "CGSSPLT1"
 *   8..10  version (u16 = 1)
 *   10..12 flags (u16 = 0)
 *   12..16 splat_count (u32)
 *   16..20 record_bytes (u32 = 64)
 *   20..24 payload_crc32 (u32)
 *   24..32 total_weight (f64)
 *   32..36 bounding_radius_kpc (f32)
 *   36..40 header_crc32 (u32)
 *
 * Record layout (64 bytes, little-endian):
 *   0..12  position_kpc (3 x f32)
 *   12..24 scale_kpc (3 x f32)
 *   24..40 quat (4 x f32, normalized [x,y,z,w])
 *   40..48 weight (f64)
 *   48..52 temperature_k (f32)
 *   52..56 metallicity_zsun (f32)
 *   56..60 opacity_kappa (f32)
 *   60     phase (u8: 0=Gas, 1=Star, 2=Dust, 3=Filament)
 *   61..64 reserved (3 x u8 = 0)
 *
 * @param {Array<{
 *   position?: ArrayLike<number>,
 *   position_kpc?: ArrayLike<number>,
 *   scale?: ArrayLike<number>,
 *   scale_kpc?: ArrayLike<number>,
 *   quaternion?: ArrayLike<number>,
 *   quat?: ArrayLike<number>,
 *   weight?: number,
 *   temperatureK?: number,
 *   temperature_k?: number,
 *   metallicityZsun?: number,
 *   metallicity_zsun?: number,
 *   opacityKappa?: number,
 *   opacity_kappa?: number,
 *   phase?: number,
 * }>} splats
 * @param {object} [metadata]
 * @returns {Uint8Array}
 */
export function packCgsSplats(splats, metadata = {}) {
  const meta = metadata && typeof metadata === "object" ? metadata : {};
  const list = Array.isArray(splats) ? splats.slice() : [];
  const sortByImportance = meta.sortByImportance !== false;

  const normalized = list.map((rawItem) => {
    const s = rawItem && typeof rawItem === "object" ? rawItem : {};
    const pos = s.position || s.position_kpc || [0, 0, 0];
    const rawSc = s.scale || s.scale_kpc || [1, 1, 1];
    const sc = [
      Math.max(MIN_SCALE, Number.isFinite(rawSc[0]) ? rawSc[0] : 1.0),
      Math.max(MIN_SCALE, Number.isFinite(rawSc[1]) ? rawSc[1] : 1.0),
      Math.max(MIN_SCALE, Number.isFinite(rawSc[2]) ? rawSc[2] : 1.0),
    ];
    const rawQ = s.quaternion || s.quat || [0, 0, 0, 1];
    const qLen = Math.hypot(rawQ[0] || 0, rawQ[1] || 0, rawQ[2] || 0, rawQ[3] || 0);
    const q = Number.isFinite(qLen) && qLen > 1e-15
      ? [rawQ[0] / qLen, rawQ[1] / qLen, rawQ[2] / qLen, rawQ[3] / qLen]
      : [0, 0, 0, 1];
    const weight = Number.isFinite(s.weight) ? s.weight : 1.0;
    const rawTemp = s.temperatureK ?? s.temperature_k;
    const temperatureK = Number.isFinite(rawTemp) && rawTemp >= 0 ? rawTemp : 1.0e4;
    const rawZ = s.metallicityZsun ?? s.metallicity_zsun;
    const metallicityZsun = Number.isFinite(rawZ) && rawZ >= 0 ? rawZ : 0.3;
    const rawK = s.opacityKappa ?? s.opacity_kappa;
    const opacityKappa = Number.isFinite(rawK) && rawK >= 0 ? rawK : 0.0;
    const phase = Number.isInteger(s.phase) && s.phase >= 0 && s.phase <= 3 ? s.phase : 0;
    const importance = canonicalSplatImportance(weight, sc[0], sc[1], sc[2]);
    return {
      pos,
      sc,
      q,
      weight,
      temperatureK,
      metallicityZsun,
      opacityKappa,
      phase,
      importance,
    };
  });

  if (sortByImportance) {
    normalized.sort((a, b) => {
      if (b.importance !== a.importance) return b.importance - a.importance;
      if (Math.abs(b.weight) !== Math.abs(a.weight)) return Math.abs(b.weight) - Math.abs(a.weight);
      for (let k = 0; k < 3; k++) {
        if (a.pos[k] !== b.pos[k]) return a.pos[k] - b.pos[k];
      }
      return a.phase - b.phase;
    });
  }

  const count = normalized.length;
  const stride = CGS_SPLAT_RECORD_STRIDE_F32;
  const totalBytes = CGS_SPLAT_HEADER_BYTES + count * stride;
  const out = new Uint8Array(totalBytes);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);

  let totalWeight = 0;
  let boundingRadiusKpc = 0;
  for (let i = 0; i < count; i++) {
    const s = normalized[i];
    totalWeight += s.weight;
    const r = Math.hypot(s.pos[0], s.pos[1], s.pos[2]);
    const maxS = Math.max(s.sc[0], s.sc[1], s.sc[2]);
    boundingRadiusKpc = Math.max(boundingRadiusKpc, r + 3.0 * maxS);

    const off = CGS_SPLAT_HEADER_BYTES + i * stride;
    view.setFloat32(off + 0, s.pos[0], true);
    view.setFloat32(off + 4, s.pos[1], true);
    view.setFloat32(off + 8, s.pos[2], true);

    view.setFloat32(off + 12, s.sc[0], true);
    view.setFloat32(off + 16, s.sc[1], true);
    view.setFloat32(off + 20, s.sc[2], true);

    view.setFloat32(off + 24, s.q[0], true);
    view.setFloat32(off + 28, s.q[1], true);
    view.setFloat32(off + 32, s.q[2], true);
    view.setFloat32(off + 36, s.q[3], true);

    view.setFloat64(off + 40, s.weight, true);
    view.setFloat32(off + 48, s.temperatureK, true);
    view.setFloat32(off + 52, s.metallicityZsun, true);
    view.setFloat32(off + 56, s.opacityKappa, true);
    view.setUint8(off + 60, s.phase);
    view.setUint8(off + 61, 0);
    view.setUint8(off + 62, 0);
    view.setUint8(off + 63, 0);
  }

  // Write canonical 40-byte CGSSPLT1 header (wire-identical to Rust & Python)
  for (let i = 0; i < 8; i++) {
    out[i] = CGS_SPLAT_MAGIC.charCodeAt(i);
  }
  const explicitRadius = meta.boundingRadiusKpc ?? meta.boxHalfKpc;
  const headerBoundingRadius =
    Number.isFinite(explicitRadius) && explicitRadius >= 0
      ? explicitRadius
      : boundingRadiusKpc;
  const headerTotalWeight = Number.isFinite(meta.totalWeight)
    ? meta.totalWeight
    : totalWeight;

  const payloadCrc32 = computeCrc32(out.subarray(CGS_SPLAT_HEADER_BYTES));

  view.setUint16(8, CGS_SPLAT_VERSION, true);
  view.setUint16(10, 0, true); // canonical flags = 0
  view.setUint32(12, count, true);
  view.setUint32(16, stride, true);
  view.setUint32(20, payloadCrc32, true);
  view.setFloat64(24, headerTotalWeight, true);
  view.setFloat32(32, headerBoundingRadius, true);

  const headerCrc32 = computeCrc32(out.subarray(0, 36));
  view.setUint32(36, headerCrc32, true);

  return out;
}

/**
 * Parse and validate the canonical 40-byte `CGSSPLT1` binary header.
 * Throws a descriptive Error on truncated input, invalid magic, unsupported
 * version/flags/stride, non-finite metadata, or CRC32 header corruption.
 *
 * @param {ArrayBuffer|ArrayBufferView} buffer
 */
export function parseCgsSplatHeader(buffer) {
  const bytes = toUint8View(buffer);
  if (bytes.byteLength < CGS_SPLAT_HEADER_BYTES) {
    throw new Error(
      `Invalid CGSSPLT1 header: buffer too short (${bytes.byteLength} < ${CGS_SPLAT_HEADER_BYTES} bytes)`,
    );
  }

  let magic = "";
  for (let i = 0; i < 8; i++) {
    magic += String.fromCharCode(bytes[i]);
  }
  if (magic !== CGS_SPLAT_MAGIC) {
    throw new Error(`Invalid CGSSPLT1 magic: expected "${CGS_SPLAT_MAGIC}", got "${magic}"`);
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint16(8, true);
  if (version !== CGS_SPLAT_VERSION) {
    throw new Error(`Unsupported CGSSPLT1 version: ${version} (expected ${CGS_SPLAT_VERSION})`);
  }

  const flags = view.getUint16(10, true);
  const splatCount = view.getUint32(12, true);
  const recordStride = view.getUint32(16, true);
  if (recordStride !== CGS_SPLAT_RECORD_STRIDE_F32) {
    throw new Error(
      `Unsupported CGSSPLT1 record stride: ${recordStride} bytes (expected ${CGS_SPLAT_RECORD_STRIDE_F32})`,
    );
  }

  const payloadCrc32 = view.getUint32(20, true);
  const totalWeight = view.getFloat64(24, true);
  const boundingRadiusKpc = view.getFloat32(32, true);
  const headerCrc32 = view.getUint32(36, true);

  const computedHeaderCrc = computeCrc32(bytes.subarray(0, 36));
  if (computedHeaderCrc !== headerCrc32) {
    throw new Error(
      `CGSSPLT1 header CRC32 mismatch: expected 0x${headerCrc32.toString(16)}, computed 0x${computedHeaderCrc.toString(16)}`,
    );
  }

  if (flags !== 0) {
    throw new Error(`Unsupported CGSSPLT1 flags: 0x${flags.toString(16)} (expected 0x0)`);
  }
  if (!Number.isFinite(totalWeight) || !Number.isFinite(boundingRadiusKpc) || boundingRadiusKpc < 0) {
    throw new Error("Invalid CGSSPLT1 header: non-finite or negative summary metadata");
  }

  return {
    magic,
    version,
    flags,
    splatCount,
    recordStride,
    payloadCrc32,
    totalWeight,
    boundingRadiusKpc,
    boxHalfKpc: boundingRadiusKpc,
    headerCrc32,
    headerBytes: CGS_SPLAT_HEADER_BYTES,
    expectedByteLength: CGS_SPLAT_HEADER_BYTES + splatCount * recordStride,
    importanceSorted: true,
    defaultMode: ASTRO_SPLAT_MODE_OPTICALLY_THIN,
  };
}

/**
 * Decode a progressive prefix (`0.1 -> 0.4 -> 1.0`) of an importance-sorted
 * canonical `CGSSPLT1` pack into tightly-packed SoA TypedArrays for zero-jank
 * GPU hot-swap without resetting camera, orbit, or user overlays.
 *
 * Converts physical record fields `(weight:f64, temperature_k:f32,
 * metallicity_zsun:f32, opacity_kappa:f32, phase:u8)` into display RGBA
 * colors and f32 weights while also preserving the raw physical arrays.
 *
 * @param {ArrayBuffer|ArrayBufferView} buffer
 * @param {number} [fraction=1.0] fraction in [0, 1] of splats to decode
 * @param {object} [options]
 * @param {boolean} [options.verifyPayloadCrc=true] validate payload CRC32 when full pack is decoded
 */
export function decodeProgressiveSplatPrefix(buffer, fraction = 1.0, options = {}) {
  const opts = options && typeof options === "object" ? options : {};
  const header = parseCgsSplatHeader(buffer);
  const fracNum = Number(fraction);
  if (!Number.isFinite(fracNum) || fracNum < 0) {
    throw new RangeError(`Invalid progressive decode fraction: ${fraction}`);
  }
  const clampedFrac = Math.min(1.0, fracNum);

  const bytes = toUint8View(buffer);
  const availableBytes = Math.max(0, bytes.byteLength - CGS_SPLAT_HEADER_BYTES);
  const availableCount = Math.min(
    header.splatCount,
    Math.floor(availableBytes / header.recordStride),
  );

  let requestedCount = 0;
  if (clampedFrac >= 1.0) {
    requestedCount = header.splatCount;
  } else if (clampedFrac > 0 && header.splatCount > 0) {
    requestedCount = Math.min(
      header.splatCount,
      Math.max(1, Math.round(header.splatCount * clampedFrac)),
    );
  }

  const count = Math.min(requestedCount, availableCount);
  const isComplete = count === header.splatCount && bytes.byteLength >= header.expectedByteLength;

  if (isComplete && opts.verifyPayloadCrc !== false) {
    const computedPayloadCrc = computeCrc32(
      bytes.subarray(CGS_SPLAT_HEADER_BYTES, header.expectedByteLength),
    );
    if (computedPayloadCrc !== header.payloadCrc32) {
      throw new Error(
        `CGSSPLT1 payload CRC32 mismatch: expected 0x${header.payloadCrc32.toString(16)}, computed 0x${computedPayloadCrc.toString(16)}`,
      );
    }
  }

  const positions = new Float32Array(count * 3);
  const scales = new Float32Array(count * 3);
  const quaternions = new Float32Array(count * 4);
  const colors = new Float32Array(count * 4);
  const weights = new Float32Array(count);
  const weightsF64 = new Float64Array(count);
  const temperaturesK = new Float32Array(count);
  const metallicitiesZsun = new Float32Array(count);
  const opacityKappas = new Float32Array(count);
  const phases = new Uint8Array(count);
  const importances = new Float32Array(count);

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < count; i++) {
    const off = CGS_SPLAT_HEADER_BYTES + i * header.recordStride;
    const p3 = i * 3;
    const p4 = i * 4;

    const px = view.getFloat32(off + 0, true);
    const py = view.getFloat32(off + 4, true);
    const pz = view.getFloat32(off + 8, true);

    const sx = view.getFloat32(off + 12, true);
    const sy = view.getFloat32(off + 16, true);
    const sz = view.getFloat32(off + 20, true);

    const qx = view.getFloat32(off + 24, true);
    const qy = view.getFloat32(off + 28, true);
    const qz = view.getFloat32(off + 32, true);
    const qw = view.getFloat32(off + 36, true);

    const weightF64 = view.getFloat64(off + 40, true);
    const tempK = view.getFloat32(off + 48, true);
    const metalZ = view.getFloat32(off + 52, true);
    const kappa = view.getFloat32(off + 56, true);
    const phase = view.getUint8(off + 60);
    const res0 = view.getUint8(off + 61);
    const res1 = view.getUint8(off + 62);
    const res2 = view.getUint8(off + 63);

    if (phase > 3) {
      throw new Error(`Invalid CGSSPLT1 splat phase discriminant at record ${i}: ${phase}`);
    }
    if (res0 !== 0 || res1 !== 0 || res2 !== 0) {
      throw new Error(`Non-zero reserved bytes in CGSSPLT1 record ${i}`);
    }

    positions[p3 + 0] = px;
    positions[p3 + 1] = py;
    positions[p3 + 2] = pz;

    scales[p3 + 0] = sx;
    scales[p3 + 1] = sy;
    scales[p3 + 2] = sz;

    quaternions[p4 + 0] = qx;
    quaternions[p4 + 1] = qy;
    quaternions[p4 + 2] = qz;
    quaternions[p4 + 3] = qw;

    weightsF64[i] = weightF64;
    // Clamp f64 physical weight into finite f32 range for GPU shader uniforms/attributes
    const clampedWeight = Number.isFinite(weightF64)
      ? Math.max(-3.4e38, Math.min(3.4e38, weightF64))
      : 0.0;
    weights[i] = clampedWeight;

    temperaturesK[i] = tempK;
    metallicitiesZsun[i] = metalZ;
    opacityKappas[i] = kappa;
    phases[i] = phase;

    const rgba = physicalSplatToDisplayRgba(tempK, metalZ, kappa, phase);
    colors[p4 + 0] = rgba[0];
    colors[p4 + 1] = rgba[1];
    colors[p4 + 2] = rgba[2];
    colors[p4 + 3] = rgba[3];

    importances[i] = canonicalSplatImportance(weightF64, sx, sy, sz);
  }

  return {
    header,
    count,
    totalCount: header.splatCount,
    fraction: header.splatCount > 0 ? count / header.splatCount : 1.0,
    isComplete,
    preserveViewState: true,
    positions,
    scales,
    quaternions,
    colors,
    weights,
    weightsF64,
    temperaturesK,
    metallicitiesZsun,
    opacityKappas,
    phases,
    importances,
  };
}

// ---------------------------------------------------------------------------
// 5. GLSL ES 3.00 Instanced Astro-3DGS Shaders
// ---------------------------------------------------------------------------

export const ASTRO_SPLAT_VERTEX_SHADER = `#version 300 es
precision highp float;

layout(location = 0) in vec2 aQuadCorner;
layout(location = 1) in vec3 aSplatPos;
layout(location = 2) in vec3 aSplatScale;
layout(location = 3) in vec4 aSplatQuat;
layout(location = 4) in vec4 aSplatColor;
layout(location = 5) in float aSplatWeight;
layout(location = 6) in float aSplatOpacity;
layout(location = 7) in float aSplatPhase;

uniform mat4 uViewMatrix;
uniform mat4 uProjMatrix;
uniform vec2 uViewport;
uniform vec2 uFocal;
uniform float uSigmaRadius;
uniform float uLowPassVar;

out vec2 vDeltaPx;
out vec3 vConic;
out float vNorm;
out vec4 vColor;
out float vWeight;
out float vOpacity;
out float vPhase;

const float TWO_PI = 6.283185307179586;

mat3 quatToMat3(vec4 q) {
  float len = length(q);
  vec4 nq = (len > 1e-8) ? (q / len) : vec4(0.0, 0.0, 0.0, 1.0);
  float x = nq.x;
  float y = nq.y;
  float z = nq.z;
  float w = nq.w;
  float xx = 2.0 * x * x;
  float yy = 2.0 * y * y;
  float zz = 2.0 * z * z;
  float xy = 2.0 * x * y;
  float xz = 2.0 * x * z;
  float yz = 2.0 * y * z;
  float xw = 2.0 * x * w;
  float yw = 2.0 * y * w;
  float zw = 2.0 * z * w;
  // GLSL mat3 is column-major: mat3(col0, col1, col2)
  return mat3(
    vec3(1.0 - (yy + zz), xy + zw, xz - yw),
    vec3(xy - zw, 1.0 - (xx + zz), yz + xw),
    vec3(xz + yw, yz - xw, 1.0 - (xx + yy))
  );
}

void main() {
  bool nonFiniteInput =
    any(isnan(aSplatPos)) || any(isinf(aSplatPos)) ||
    any(isnan(aSplatScale)) || any(isinf(aSplatScale)) ||
    any(isnan(aSplatQuat)) || any(isinf(aSplatQuat)) ||
    any(isnan(aSplatColor)) || any(isinf(aSplatColor)) ||
    isnan(aSplatWeight) || isinf(aSplatWeight) ||
    isnan(aSplatOpacity) || isinf(aSplatOpacity) ||
    isnan(aSplatPhase) || isinf(aSplatPhase);

  bool isOrtho = abs(uProjMatrix[2][3]) < 1e-6 && uProjMatrix[3][3] > 0.5;
  vec4 camPos = uViewMatrix * vec4(aSplatPos, 1.0);
  if (nonFiniteInput || (!isOrtho && !(camPos.z < -1e-4)) || any(isnan(camPos)) || any(isinf(camPos))) {
    gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
    vDeltaPx = vec2(0.0);
    vConic = vec3(1.0, 0.0, 1.0);
    vNorm = 0.0;
    vColor = vec4(0.0);
    vWeight = 0.0;
    vOpacity = 0.0;
    vPhase = 0.0;
    return;
  }

  vec4 clipCenter = uProjMatrix * camPos;
  if (!(abs(clipCenter.w) >= 1e-6) || any(isnan(clipCenter)) || any(isinf(clipCenter))) {
    gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
    vDeltaPx = vec2(0.0);
    vConic = vec3(1.0, 0.0, 1.0);
    vNorm = 0.0;
    vColor = vec4(0.0);
    vWeight = 0.0;
    vOpacity = 0.0;
    vPhase = 0.0;
    return;
  }
  vec3 ndcCenter = clipCenter.xyz / clipCenter.w;

  mat3 rot = quatToMat3(aSplatQuat);
  vec3 safeScale = max(aSplatScale, vec3(1e-6));
  mat3 M = mat3(rot[0] * safeScale.x, rot[1] * safeScale.y, rot[2] * safeScale.z);
  mat3 cov3d = M * transpose(M);

  mat3 W = mat3(uViewMatrix);
  mat3 covCam = W * cov3d * transpose(W);

  float j00;
  float j02;
  float j11;
  float j12;
  if (isOrtho) {
    // Exact orthographic line-of-sight marginalization Jacobian (no 1/z scaling or shear)
    j00 = uFocal.x;
    j02 = 0.0;
    j11 = uFocal.y;
    j12 = 0.0;
  } else {
    float z = max(1e-4, -camPos.z);
    float invZ = 1.0 / z;
    float invZ2 = invZ * invZ;
    j00 = uFocal.x * invZ;
    j02 = uFocal.x * camPos.x * invZ2;
    j11 = uFocal.y * invZ;
    j12 = uFocal.y * camPos.y * invZ2;
  }

  float c00 = covCam[0][0];
  float c01 = covCam[1][0];
  float c02 = covCam[2][0];
  float c11 = covCam[1][1];
  float c12 = covCam[2][1];
  float c22 = covCam[2][2];

  float jc00 = j00 * c00 + j02 * c02;
  float jc01 = j00 * c01 + j02 * c12;
  float jc02 = j00 * c02 + j02 * c22;
  float jc11 = j11 * c11 + j12 * c12;
  float jc12 = j11 * c12 + j12 * c22;

  float cxx = jc00 * j00 + jc02 * j02 + uLowPassVar;
  float cxy = jc01 * j11 + jc02 * j12;
  float cyy = jc11 * j11 + jc12 * j12 + uLowPassVar;

  float det = max(1e-12, cxx * cyy - cxy * cxy);
  float invDet = 1.0 / det;
  vConic = vec3(cyy * invDet, -cxy * invDet, cxx * invDet);
  vNorm = 1.0 / (TWO_PI * sqrt(det));

  float mid = 0.5 * (cxx + cyy);
  float halfDiff = 0.5 * (cxx - cyy);
  float disc = length(vec2(halfDiff, cxy));
  float lambda1 = max(1e-8, mid + disc);
  float lambda2 = max(1e-8, mid - disc);

  vec2 e1;
  if (abs(cxy) <= 1e-12 * lambda1) {
    e1 = (cxx >= cyy) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
  } else if (cxx >= cyy) {
    e1 = normalize(vec2(lambda1 - cyy, cxy));
  } else {
    e1 = normalize(vec2(cxy, lambda1 - cxx));
  }
  vec2 e2 = vec2(-e1.y, e1.x);

  vec2 majorAxis = e1 * (uSigmaRadius * sqrt(lambda1));
  vec2 minorAxis = e2 * (uSigmaRadius * sqrt(lambda2));
  vec2 offsetPx = aQuadCorner.x * majorAxis + aQuadCorner.y * minorAxis;

  vec2 safeViewport = max(uViewport, vec2(1.0));
  vec2 offsetNdc = (2.0 * offsetPx) / safeViewport;

  gl_Position = vec4(ndcCenter.xy + offsetNdc, ndcCenter.z, 1.0);
  vDeltaPx = offsetPx;
  vColor = aSplatColor;
  vWeight = aSplatWeight;
  vOpacity = aSplatOpacity;
  vPhase = aSplatPhase;
}
`;

export const ASTRO_SPLAT_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 vDeltaPx;
in vec3 vConic;
in float vNorm;
in vec4 vColor;
in float vWeight;
in float vOpacity;
in float vPhase;

uniform int uMode;
uniform float uSigmaRadius;
uniform float uDimmingFactor;

out vec4 fragColor;

void main() {
  vec2 covInvDelta = vec2(
    vConic.x * vDeltaPx.x + vConic.y * vDeltaPx.y,
    vConic.y * vDeltaPx.x + vConic.z * vDeltaPx.y
  );
  float quad = dot(vDeltaPx, covInvDelta);
  float r2 = uSigmaRadius * uSigmaRadius;
  if (isnan(quad) || isinf(quad) || !(quad <= r2)) {
    discard;
  }

  float g = exp(-0.5 * quad);
  // Renormalize by the retained radial mass (1 - exp(-0.5 * R^2)) inside the
  // uSigmaRadius truncation disk so integrated 2D flux is strictly conserved.
  float retainedMass = max(1e-6, 1.0 - exp(-0.5 * r2));
  float truncNorm = vNorm / retainedMass;
  if (uMode == 0) {
    // Optically thin additive mode: exact flux-conserving column density / SB
    float intensity = max(0.0, vWeight) * truncNorm * g * uDimmingFactor;
    if (isnan(intensity) || isinf(intensity)) {
      discard;
    }
    fragColor = vec4(vColor.rgb * intensity, intensity);
  } else {
    // Beer-Lambert radiative transfer matching Rust reference model:
    // Dust (phase == 2) acts as absorber; Gas/Star/Filament (phase != 2) emit
    // (additive when opacity_kappa == 0, self-absorbing when opacity_kappa > 0)
    // composited back-to-front with premultiplied ONE, ONE_MINUS_SRC_ALPHA.
    float sigma = max(0.0, vWeight) * truncNorm * g;
    float tau = max(0.0, vWeight) * max(0.0, vOpacity) * truncNorm * g;
    bool isDust = abs(vPhase - 2.0) < 0.5;
    if (isDust) {
      float alpha = clamp(1.0 - exp(-tau), 0.0, 0.9999) * clamp(vColor.a, 0.0, 1.0);
      if (isnan(alpha) || isinf(alpha) || !(alpha > 1e-5)) {
        discard;
      }
      fragColor = vec4(vColor.rgb * alpha * uDimmingFactor, alpha);
    } else if (!(tau > 1e-7)) {
      // Zero-kappa emitter (Gas, Star, Filament): attenuated by foreground dust,
      // contributes additive emission with alpha = 0 so background is preserved.
      float intensity = sigma * uDimmingFactor;
      if (isnan(intensity) || isinf(intensity) || !(intensity > 0.0)) {
        discard;
      }
      fragColor = vec4(vColor.rgb * intensity, 0.0);
    } else {
      // Self-absorbing emitter (phase != 2 with kappa > 0)
      float oneMinusExp = 1.0 - exp(-tau);
      float alpha = clamp(oneMinusExp, 0.0, 0.9999) * clamp(vColor.a, 0.0, 1.0);
      float selfAbs = (tau < 1e-4) ? (1.0 - 0.5 * tau) : (oneMinusExp / tau);
      float emission = sigma * selfAbs * uDimmingFactor;
      if (isnan(alpha) || isinf(alpha) || isnan(emission) || isinf(emission)) {
        discard;
      }
      fragColor = vec4(vColor.rgb * emission, alpha);
    }
  }
}
`;

// ---------------------------------------------------------------------------
// 6. Hardware-Accelerated WebGL2 Instanced Astro-3DGS Renderer
// ---------------------------------------------------------------------------

function compileShader(gl, type, source) {
  const shader = gl.createShader(type);
  if (!shader) {
    throw new Error("Failed to allocate WebGL2 shader object");
  }
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) || "Unknown shader compilation error";
    gl.deleteShader(shader);
    throw new Error(`Astro-3DGS shader compile error: ${log}`);
  }
  return shader;
}

/**
 * Create a hardware-accelerated WebGL2 instanced Astro-3DGS renderer.
 * Supports `optically-thin` (additive ONE, ONE, zero sort overhead) and
 * `beer-lambert` (depth-sorted ONE, ONE_MINUS_SRC_ALPHA) radiative transfer
 * modes, progressive prefix hot-swaps without resetting camera/orbit state,
 * and deterministic `dispose()` releasing all GPU VAOs/VBOs/shaders/programs.
 *
 * @param {WebGL2RenderingContext} gl
 * @param {object} [options]
 * @param {'optically-thin'|'beer-lambert'} [options.mode='optically-thin']
 * @param {number} [options.sigmaRadius=3.0]
 * @param {number} [options.lowPassVar=0.3]
 */
export function createAstroSplatWebGL2Renderer(gl, options = {}) {
  if (!gl) {
    throw new Error("createAstroSplatWebGL2Renderer requires a valid WebGL2RenderingContext");
  }
  const opts = options && typeof options === "object" ? options : {};

  let mode = opts.mode === ASTRO_SPLAT_MODE_BEER_LAMBERT
    ? ASTRO_SPLAT_MODE_BEER_LAMBERT
    : ASTRO_SPLAT_MODE_OPTICALLY_THIN;
  let sigmaRadius = Math.max(0.5, Number.isFinite(opts.sigmaRadius) ? opts.sigmaRadius : 3.0);
  let lowPassVar = Math.max(0.0, Number.isFinite(opts.lowPassVar) ? opts.lowPassVar : 0.3);
  let disposed = false;
  let contextLost = false;

  function isGlContextLost() {
    try {
      return typeof gl.isContextLost === "function" && Boolean(gl.isContextLost());
    } catch {
      return true;
    }
  }

  function safeGlCall(fn) {
    try {
      fn();
    } catch {
      // Ignore GL teardown/state errors during unmount or context loss
    }
  }

  let vertShader = null;
  let fragShader = null;
  let program = null;
  let uniforms = null;
  let vao = null;
  let quadVbo = null;
  let posVbo = null;
  let scaleVbo = null;
  let quatVbo = null;
  let colorVbo = null;
  let weightVbo = null;
  let opacityVbo = null;
  let phaseVbo = null;
  let allVbos = [];

  // Host-side mirrors and reusable scratch pools for Beer-Lambert depth re-ordering
  let splatCount = 0;
  let splatVersion = 0;
  let gpuAllocatedCount = 0;
  let hostData = null;
  let sortedScratch = null;
  let sortScratch = null;
  let lastSortState = null;

  function syncContextLossState() {
    if (isGlContextLost()) {
      if (!contextLost) {
        contextLost = true;
        releaseGpuResources({ callGl: false });
      }
      return true;
    }
    return contextLost;
  }

  function releaseGpuResources({ callGl }) {
    if (callGl) {
      safeGlCall(() => gl.bindVertexArray(null));
      safeGlCall(() => gl.bindBuffer(gl.ARRAY_BUFFER, null));
      safeGlCall(() => gl.useProgram(null));
      if (vao) safeGlCall(() => gl.deleteVertexArray(vao));
      for (const vbo of allVbos) {
        if (vbo) safeGlCall(() => gl.deleteBuffer(vbo));
      }
      if (vertShader) safeGlCall(() => gl.deleteShader(vertShader));
      if (fragShader) safeGlCall(() => gl.deleteShader(fragShader));
      if (program) safeGlCall(() => gl.deleteProgram(program));
    }
    vao = null;
    quadVbo = null;
    posVbo = null;
    scaleVbo = null;
    quatVbo = null;
    colorVbo = null;
    weightVbo = null;
    opacityVbo = null;
    phaseVbo = null;
    allVbos = [];
    vertShader = null;
    fragShader = null;
    program = null;
    uniforms = null;
    gpuAllocatedCount = 0;
    lastSortState = null;
  }

  function initGpuResources() {
    if (isGlContextLost()) {
      throw new Error("Astro-3DGS WebGL2 context is lost");
    }
    try {
      vertShader = compileShader(gl, gl.VERTEX_SHADER, ASTRO_SPLAT_VERTEX_SHADER);
      fragShader = compileShader(gl, gl.FRAGMENT_SHADER, ASTRO_SPLAT_FRAGMENT_SHADER);
      program = gl.createProgram();
      if (!program) {
        throw new Error("Failed to allocate WebGL2 program object");
      }
      gl.attachShader(program, vertShader);
      gl.attachShader(program, fragShader);
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        const log = gl.getProgramInfoLog(program) || "Unknown program link error";
        throw new Error(`Astro-3DGS program link error: ${log}`);
      }

      uniforms = {
        uViewMatrix: gl.getUniformLocation(program, "uViewMatrix"),
        uProjMatrix: gl.getUniformLocation(program, "uProjMatrix"),
        uViewport: gl.getUniformLocation(program, "uViewport"),
        uFocal: gl.getUniformLocation(program, "uFocal"),
        uSigmaRadius: gl.getUniformLocation(program, "uSigmaRadius"),
        uLowPassVar: gl.getUniformLocation(program, "uLowPassVar"),
        uMode: gl.getUniformLocation(program, "uMode"),
        uDimmingFactor: gl.getUniformLocation(program, "uDimmingFactor"),
      };

      // Allocate VAO + per-vertex quad VBO + per-instance attribute VBOs
      vao = gl.createVertexArray();
      quadVbo = gl.createBuffer();
      posVbo = gl.createBuffer();
      scaleVbo = gl.createBuffer();
      quatVbo = gl.createBuffer();
      colorVbo = gl.createBuffer();
      weightVbo = gl.createBuffer();
      opacityVbo = gl.createBuffer();
      phaseVbo = gl.createBuffer();

      allVbos = [quadVbo, posVbo, scaleVbo, quatVbo, colorVbo, weightVbo, opacityVbo, phaseVbo];
      if (!vao || allVbos.some((vbo) => !vbo)) {
        throw new Error("Failed to allocate WebGL2 VAO or buffer objects");
      }

      gl.bindVertexArray(vao);

      // Location 0: Unit quad corners (TRIANGLE_STRIP, divisor 0)
      const quadVerts = new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]);
      gl.bindBuffer(gl.ARRAY_BUFFER, quadVbo);
      gl.bufferData(gl.ARRAY_BUFFER, quadVerts, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.vertexAttribDivisor(0, 0);

      const bindInstancedAttrib = (vbo, loc, size) => {
        gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
        gl.vertexAttribDivisor(loc, 1);
      };

      bindInstancedAttrib(posVbo, 1, 3);
      bindInstancedAttrib(scaleVbo, 2, 3);
      bindInstancedAttrib(quatVbo, 3, 4);
      bindInstancedAttrib(colorVbo, 4, 4);
      bindInstancedAttrib(weightVbo, 5, 1);
      bindInstancedAttrib(opacityVbo, 6, 1);
      bindInstancedAttrib(phaseVbo, 7, 1);

      gl.bindVertexArray(null);
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
    } catch (err) {
      releaseGpuResources({ callGl: !isGlContextLost() });
      throw err;
    }
  }

  initGpuResources();

  function ensureNotDisposed() {
    if (disposed) {
      throw new Error("Astro-3DGS WebGL2 renderer has been disposed");
    }
  }

  function uploadBuffersToGpu(
    positions,
    scales,
    quaternions,
    colors,
    weights,
    opacityKappas,
    phases,
    count,
  ) {
    if (syncContextLossState() || !allVbos.length) return false;
    const useSubData = count === gpuAllocatedCount && typeof gl.bufferSubData === "function";
    const uploadOne = (vbo, data, components) => {
      const expectedLen = count * components;
      const view = data.length > expectedLen ? data.subarray(0, expectedLen) : data;
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      if (useSubData) {
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, view);
      } else {
        gl.bufferData(gl.ARRAY_BUFFER, view, gl.DYNAMIC_DRAW);
      }
    };
    uploadOne(posVbo, positions, 3);
    uploadOne(scaleVbo, scales, 3);
    uploadOne(quatVbo, quaternions, 4);
    uploadOne(colorVbo, colors, 4);
    uploadOne(weightVbo, weights, 1);
    uploadOne(opacityVbo, opacityKappas, 1);
    uploadOne(phaseVbo, phases, 1);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    if (!useSubData) {
      gpuAllocatedCount = count;
    }
    return true;
  }

  const canvas = gl.canvas && typeof gl.canvas.addEventListener === "function"
    ? gl.canvas
    : null;

  function onContextLost(ev) {
    if (disposed) return;
    if (ev && typeof ev.preventDefault === "function") {
      ev.preventDefault();
    }
    contextLost = true;
    // Handles from the lost context are invalidated; drop references without calling gl.delete*.
    releaseGpuResources({ callGl: false });
  }

  function onContextRestored() {
    if (disposed || !contextLost || isGlContextLost()) return;
    try {
      initGpuResources();
      contextLost = false;
      if (hostData && splatCount > 0) {
        uploadBuffersToGpu(
          hostData.positions,
          hostData.scales,
          hostData.quaternions,
          hostData.colors,
          hostData.weights,
          hostData.opacityKappas,
          hostData.phases,
          splatCount,
        );
      }
    } catch {
      contextLost = true;
      releaseGpuResources({ callGl: false });
    }
  }

  let listenersAttached = false;
  if (canvas) {
    canvas.addEventListener("webglcontextlost", onContextLost);
    canvas.addEventListener("webglcontextrestored", onContextRestored);
    listenersAttached = true;
  }

  /**
   * Upload SoA splat buffers in place without touching camera, orbit, or overlays.
   */
  function uploadSplats(splatData) {
    ensureNotDisposed();
    const posLen = Math.floor((splatData?.positions?.length || 0) / 3);
    const rawCount = splatData?.count != null ? Number(splatData.count) : posLen;
    const requestedCount = Number.isFinite(rawCount)
      ? Math.max(0, Math.floor(rawCount))
      : (rawCount === Infinity ? posLen : 0);
    const availableCount = Math.min(
      requestedCount,
      posLen,
      Math.floor((splatData?.scales?.length || 0) / 3),
      Math.floor((splatData?.quaternions?.length || 0) / 4),
      Math.floor((splatData?.colors?.length || 0) / 4),
      splatData?.weights?.length || 0,
      splatData?.opacityKappas != null ? (splatData.opacityKappas.length || 0) : requestedCount,
      splatData?.phases != null ? (splatData.phases.length || 0) : requestedCount,
    );
    splatCount = Math.max(0, availableCount);
    splatVersion += 1;
    lastSortState = null;
    if (splatCount === 0) {
      hostData = null;
      sortedScratch = null;
      sortScratch = null;
      gpuAllocatedCount = 0;
      const lost = syncContextLossState();
      return lost
        ? { count: 0, preserveViewState: true, contextLost: true }
        : { count: 0, preserveViewState: true };
    }
    const positions = splatData.positions instanceof Float32Array
      ? splatData.positions
      : new Float32Array(splatData.positions);
    const scales = splatData.scales instanceof Float32Array
      ? splatData.scales
      : new Float32Array(splatData.scales);
    const quaternions = splatData.quaternions instanceof Float32Array
      ? splatData.quaternions
      : new Float32Array(splatData.quaternions);
    const colors = splatData.colors instanceof Float32Array
      ? splatData.colors
      : new Float32Array(splatData.colors);
    const weights = splatData.weights instanceof Float32Array
      ? splatData.weights
      : new Float32Array(splatData.weights);
    let opacityKappas;
    if (splatData.opacityKappas instanceof Float32Array) {
      opacityKappas = splatData.opacityKappas;
    } else if (splatData.opacityKappas) {
      opacityKappas = new Float32Array(splatData.opacityKappas);
    } else {
      opacityKappas = new Float32Array(splatCount).fill(1.0);
    }
    let phases;
    if (splatData.phases instanceof Float32Array) {
      phases = splatData.phases;
    } else if (splatData.phases) {
      phases = new Float32Array(splatData.phases);
    } else {
      phases = new Float32Array(splatCount);
    }

    hostData = { positions, scales, quaternions, colors, weights, opacityKappas, phases };
    sortedScratch = null;
    let uploaded;
    try {
      uploaded = uploadBuffersToGpu(
        positions,
        scales,
        quaternions,
        colors,
        weights,
        opacityKappas,
        phases,
        splatCount,
      );
    } catch (err) {
      splatCount = 0;
      hostData = null;
      sortedScratch = null;
      gpuAllocatedCount = 0;
      lastSortState = null;
      throw err;
    }
    return uploaded
      ? { count: splatCount, preserveViewState: true }
      : { count: splatCount, preserveViewState: true, contextLost: true };
  }

  /**
   * Decode a progressive prefix of a `CGSSPLT1` buffer and hot-swap GPU buffers
   * in place without resetting camera, orbit, or user overlays.
   */
  function uploadProgressivePrefix(buffer, fraction = 1.0, decodeOpts = {}) {
    ensureNotDisposed();
    const decoded = decodeProgressiveSplatPrefix(buffer, fraction, decodeOpts);
    uploadSplats(decoded);
    return decoded;
  }

  function reorderForBeerLambert(viewMatrix) {
    if (!hostData || splatCount <= 1 || contextLost || isGlContextLost()) {
      return { sorted: false, sortCached: false };
    }
    const { m2, m6, m10, m14, degenerate } = extractCameraDepthRow(viewMatrix);
    if (degenerate) {
      return { sorted: false, sortCached: false };
    }
    if (
      lastSortState &&
      lastSortState.version === splatVersion &&
      Math.abs(lastSortState.m2 - m2) <= 1e-7 &&
      Math.abs(lastSortState.m6 - m6) <= 1e-7 &&
      Math.abs(lastSortState.m10 - m10) <= 1e-7 &&
      Math.abs(lastSortState.m14 - m14) <= 1e-7
    ) {
      return { sorted: false, sortCached: true };
    }
    if (!sortScratch) {
      sortScratch = { counts: new Uint32Array(65536) };
    }
    const sortRes = sortSplatsByDepth(hostData.positions, viewMatrix, {
      mode: ASTRO_SPLAT_MODE_BEER_LAMBERT,
      order: "back-to-front",
      count: splatCount,
      scratch: sortScratch,
    });
    if (sortRes.bypassed) {
      return { sorted: false, sortCached: false };
    }
    const { indices } = sortRes;
    if (!sortedScratch || sortedScratch.count !== splatCount) {
      sortedScratch = {
        count: splatCount,
        positions: new Float32Array(splatCount * 3),
        scales: new Float32Array(splatCount * 3),
        quaternions: new Float32Array(splatCount * 4),
        colors: new Float32Array(splatCount * 4),
        weights: new Float32Array(splatCount),
        opacityKappas: new Float32Array(splatCount),
        phases: new Float32Array(splatCount),
      };
    }
    const dst = sortedScratch;
    const src = hostData;
    for (let i = 0; i < splatCount; i++) {
      const s = indices[i];
      const d3 = i * 3, s3 = s * 3;
      const d4 = i * 4, s4 = s * 4;
      dst.positions[d3] = src.positions[s3];
      dst.positions[d3 + 1] = src.positions[s3 + 1];
      dst.positions[d3 + 2] = src.positions[s3 + 2];

      dst.scales[d3] = src.scales[s3];
      dst.scales[d3 + 1] = src.scales[s3 + 1];
      dst.scales[d3 + 2] = src.scales[s3 + 2];

      dst.quaternions[d4] = src.quaternions[s4];
      dst.quaternions[d4 + 1] = src.quaternions[s4 + 1];
      dst.quaternions[d4 + 2] = src.quaternions[s4 + 2];
      dst.quaternions[d4 + 3] = src.quaternions[s4 + 3];

      dst.colors[d4] = src.colors[s4];
      dst.colors[d4 + 1] = src.colors[s4 + 1];
      dst.colors[d4 + 2] = src.colors[s4 + 2];
      dst.colors[d4 + 3] = src.colors[s4 + 3];

      dst.weights[i] = src.weights[s];
      dst.opacityKappas[i] = src.opacityKappas[s];
      dst.phases[i] = src.phases[s];
    }
    uploadBuffersToGpu(
      dst.positions,
      dst.scales,
      dst.quaternions,
      dst.colors,
      dst.weights,
      dst.opacityKappas,
      dst.phases,
      splatCount,
    );
    lastSortState = { version: splatVersion, m2, m6, m10, m14 };
    return { sorted: true, sortCached: false };
  }

  /**
   * Render all uploaded splats with hardware instancing.
   * @param {object} frame
   * @param {Float32Array|ArrayLike<number>} frame.viewMatrix
   * @param {Float32Array|ArrayLike<number>} frame.projMatrix
   * @param {[number, number]} frame.viewport [width, height]
   * @param {[number, number]} frame.focal [fx, fy]
   * @param {'optically-thin'|'beer-lambert'} [frame.mode]
   * @param {number} [frame.dimmingFactor=1.0]
   * @param {number} [frame.sigmaRadius]
   * @param {number} [frame.lowPassVar]
   */
  function render(frame) {
    ensureNotDisposed();
    const activeMode = frame?.mode || mode;
    const isBeerLambert = activeMode === ASTRO_SPLAT_MODE_BEER_LAMBERT;

    if (syncContextLossState() || !program || !vao) {
      return { mode: activeMode, splatCount: 0, sorted: false, sortCached: false, contextLost: true };
    }

    if (frame?.viewport && typeof gl.viewport === "function") {
      const rawVpW = Number(frame.viewport[0]);
      const rawVpH = Number(frame.viewport[1]);
      const vpW = Number.isFinite(rawVpW) ? Math.max(1, Math.floor(rawVpW)) : 1;
      const vpH = Number.isFinite(rawVpH) ? Math.max(1, Math.floor(rawVpH)) : 1;
      gl.viewport(0, 0, vpW, vpH);
    }

    if (frame?.loadOp !== "load" && typeof gl.clear === "function") {
      const cv = frame?.clearValue;
      const r = Number.isFinite(cv?.r) ? cv.r : Array.isArray(cv) && Number.isFinite(cv[0]) ? cv[0] : 0;
      const g = Number.isFinite(cv?.g) ? cv.g : Array.isArray(cv) && Number.isFinite(cv[1]) ? cv[1] : 0;
      const b = Number.isFinite(cv?.b) ? cv.b : Array.isArray(cv) && Number.isFinite(cv[2]) ? cv[2] : 0;
      const a = Number.isFinite(cv?.a) ? cv.a : Array.isArray(cv) && Number.isFinite(cv[3]) ? cv[3] : 0;
      if (typeof gl.clearColor === "function") {
        gl.clearColor(r, g, b, a);
      }
      gl.clear(gl.COLOR_BUFFER_BIT ?? 0x4000);
    }

    if (splatCount === 0) {
      return { mode: activeMode, splatCount: 0, sorted: false };
    }

    if (!isValidMat4(frame?.viewMatrix) || !isValidMat4(frame?.projMatrix)) {
      return { mode: activeMode, splatCount: 0, sorted: false, sortCached: false };
    }

    let sorted = false;
    let sortCached = false;
    if (isBeerLambert) {
      const sortRes = reorderForBeerLambert(frame.viewMatrix);
      sorted = sortRes.sorted;
      sortCached = sortRes.sortCached;
    }

    let viewMat;
    if (frame.viewMatrix instanceof Float32Array) {
      viewMat = frame.viewMatrix.length === 16 ? frame.viewMatrix : frame.viewMatrix.subarray(0, 16);
    } else {
      viewMat = new Float32Array(16);
      for (let i = 0; i < 16; i += 1) viewMat[i] = Number(frame.viewMatrix[i]);
    }
    let projMat;
    if (frame.projMatrix instanceof Float32Array) {
      projMat = frame.projMatrix.length === 16 ? frame.projMatrix : frame.projMatrix.subarray(0, 16);
    } else {
      projMat = new Float32Array(16);
      for (let i = 0; i < 16; i += 1) projMat[i] = Number(frame.projMatrix[i]);
    }
    const vpX = Number.isFinite(Number(frame?.viewport?.[0])) ? Math.max(1.0, Number(frame.viewport[0])) : 1.0;
    const vpY = Number.isFinite(Number(frame?.viewport?.[1])) ? Math.max(1.0, Number(frame.viewport[1])) : 1.0;
    const focalX = Number.isFinite(Number(frame?.focal?.[0])) ? Math.max(1.0, Number(frame.focal[0])) : 1.0;
    const focalY = Number.isFinite(Number(frame?.focal?.[1])) ? Math.max(1.0, Number(frame.focal[1])) : 1.0;
    const activeSigmaRadius = Math.max(
      0.5,
      Number.isFinite(frame?.sigmaRadius) ? frame.sigmaRadius : sigmaRadius,
    );
    const activeLowPassVar = Math.max(
      0.0,
      Number.isFinite(frame?.lowPassVar) ? frame.lowPassVar : lowPassVar,
    );
    const activeDimmingFactor = Number.isFinite(frame?.dimmingFactor)
      ? Math.max(0.0, frame.dimmingFactor)
      : 1.0;

    try {
      gl.useProgram(program);
      gl.bindVertexArray(vao);

      gl.enable(gl.BLEND);
      gl.depthMask(false);
      if (isBeerLambert) {
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      } else {
        gl.blendFunc(gl.ONE, gl.ONE);
      }

      if (uniforms.uViewMatrix != null) gl.uniformMatrix4fv(uniforms.uViewMatrix, false, viewMat);
      if (uniforms.uProjMatrix != null) gl.uniformMatrix4fv(uniforms.uProjMatrix, false, projMat);
      if (uniforms.uViewport != null) gl.uniform2f(uniforms.uViewport, vpX, vpY);
      if (uniforms.uFocal != null) gl.uniform2f(uniforms.uFocal, focalX, focalY);
      if (uniforms.uSigmaRadius != null) gl.uniform1f(uniforms.uSigmaRadius, activeSigmaRadius);
      if (uniforms.uLowPassVar != null) gl.uniform1f(uniforms.uLowPassVar, activeLowPassVar);
      if (uniforms.uMode != null) gl.uniform1i(uniforms.uMode, isBeerLambert ? 1 : 0);
      if (uniforms.uDimmingFactor != null) gl.uniform1f(uniforms.uDimmingFactor, activeDimmingFactor);

      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, splatCount);
    } finally {
      safeGlCall(() => gl.bindVertexArray(null));
      safeGlCall(() => gl.depthMask(true));
    }
    return { mode: activeMode, splatCount, sorted, sortCached };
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
   * Release all GPU VAOs, VBOs, shaders, and WebGL2 program cleanly (idempotent).
   */
  function dispose() {
    if (disposed) return;
    disposed = true;
    if (listenersAttached && canvas && typeof canvas.removeEventListener === "function") {
      safeGlCall(() => canvas.removeEventListener("webglcontextlost", onContextLost));
      safeGlCall(() => canvas.removeEventListener("webglcontextrestored", onContextRestored));
      listenersAttached = false;
    }
    const lost = contextLost || isGlContextLost();
    releaseGpuResources({ callGl: !lost });
    hostData = null;
    sortedScratch = null;
    sortScratch = null;
    lastSortState = null;
    splatCount = 0;
  }

  return {
    uploadSplats,
    uploadProgressivePrefix,
    render,
    setMode,
    getMode: () => mode,
    getSplatCount: () => splatCount,
    isContextLost: () => contextLost || isGlContextLost(),
    isDisposed: () => disposed,
    getShaderSources: () => ({
      vertex: ASTRO_SPLAT_VERTEX_SHADER,
      fragment: ASTRO_SPLAT_FRAGMENT_SHADER,
    }),
    dispose,
  };
}
