/**
 * Pure TypeScript core routines for binary 3D volume cube and SVO brick decoding.
 *
 * Shared between `volumeDecodeWorker.ts` (off-main-thread WebWorker) and
 * `volumeDecodeClient.ts` (synchronous fallback when `Worker` is unavailable).
 */

export interface DecodeVolumeOptions {
  /** Number of concentric levels packed back-to-back (1 for single cube, 3 for L0|L1|L2). */
  levelCount?: number;
  /** Physical emission cube mode (scales emissivity epsilon by 1e25 for safe GPU R32F linear filtering). */
  isEmission?: boolean;
  /** True when the server already shifted `SbLine` f32 payloads by `1e25` (`x-cgs-eps-ref: -25`). */
  alreadyScaled?: boolean;
  /** Raw payload encoding when no CGS3 header is present. */
  encoding?: 'f32' | 'u8';
  /** Also pack a normalized Uint8Array LUT buffer alongside the Float32Array output. */
  packUint8?: boolean;
  /** Number of histogram bins (default 32). */
  histogramBins?: number;
}

export interface DecodedLevelPayload {
  dim: number;
  data: Float32Array<ArrayBuffer>;
  packedU8: Uint8Array<ArrayBuffer> | null;
  histogram: Uint32Array<ArrayBuffer>;
  minVal: number;
  maxVal: number;
  finiteCount: number;
}

export interface DecodedVolumeBufferResult {
  hasCgs3Header: boolean;
  levelCount: number;
  dim: number;
  levels: DecodedLevelPayload[];
  totalBytes: number;
  decodeMs: number;
}

export interface DecodeSvoBrickOptions {
  paddedDim: number;
  minVal: number;
  maxVal: number;
  histogramBins?: number;
}

export interface DecodedSvoBrickResult {
  paddedDim: number;
  normalizedF32: Float32Array<ArrayBuffer>;
  quantizedU8: Uint8Array<ArrayBuffer>;
  histogram: Uint32Array<ArrayBuffer>;
  minVal: number;
  maxVal: number;
  nonEmptyVoxels: number;
  totalBytes: number;
  decodeMs: number;
}

const CGS3_MAGIC_0 = 0x43; // 'C'
const CGS3_MAGIC_1 = 0x47; // 'G'
const CGS3_MAGIC_2 = 0x53; // 'S'
const CGS3_MAGIC_3 = 0x33; // '3'
const CGS3_VERSION_SUPPORTED = 1;
const CGS3_HEADER_BYTES = 32;
const MAX_LEVEL_COUNT = 16;
const MAX_VOLUME_DIM = 1024;
const MAX_SVO_PADDED_DIM = 256;
const F32_MAX = 3.4028234663852886e38;

interface Cgs3Header {
  version: number;
  dimX: number;
  dimY: number;
  dimZ: number;
  dtype: 'f32' | 'u8';
  minVal: number;
  maxVal: number;
}

function assertArrayBuffer(buffer: ArrayBuffer, label: string): void {
  if (!buffer || typeof buffer.byteLength !== 'number' || ArrayBuffer.isView(buffer)) {
    throw new Error(`Invalid ${label}: expected ArrayBuffer`);
  }
}

function tryParseCgs3Header(buffer: ArrayBuffer): Cgs3Header | null {
  if (buffer.byteLength < 4) return null;
  const bytes = new Uint8Array(buffer, 0, 4);
  if (
    bytes[0] !== CGS3_MAGIC_0 ||
    bytes[1] !== CGS3_MAGIC_1 ||
    bytes[2] !== CGS3_MAGIC_2 ||
    bytes[3] !== CGS3_MAGIC_3
  ) {
    return null;
  }
  if (buffer.byteLength < CGS3_HEADER_BYTES) {
    throw new Error(
      `Truncated CGS3 volume header (${buffer.byteLength} bytes; expected at least ${CGS3_HEADER_BYTES})`,
    );
  }
  const dv = new DataView(buffer, 0, CGS3_HEADER_BYTES);
  const version = dv.getUint32(4, true);
  if (version !== CGS3_VERSION_SUPPORTED) {
    throw new Error(
      `Unsupported CGS3 volume version (${version}); expected ${CGS3_VERSION_SUPPORTED}`,
    );
  }
  const dimX = dv.getUint32(8, true);
  const dimY = dv.getUint32(12, true);
  const dimZ = dv.getUint32(16, true);
  const dtypeCode = dv.getUint32(20, true);
  let dtype: 'f32' | 'u8';
  if (dtypeCode === 0) {
    dtype = 'f32';
  } else if (dtypeCode === 1) {
    dtype = 'u8';
  } else {
    throw new Error(`Unsupported CGS3 volume dtypeCode (${dtypeCode}); expected 0 (f32) or 1 (u8)`);
  }
  const minVal = dv.getFloat32(24, true);
  const maxVal = dv.getFloat32(28, true);
  return {
    version,
    dimX,
    dimY,
    dimZ,
    dtype,
    minVal,
    maxVal,
  };
}

function decodeSingleLevelF32(
  src: Float32Array,
  dim: number,
  isEmission: boolean,
  alreadyScaled: boolean,
  packUint8: boolean,
  histBins: number,
): DecodedLevelPayload {
  const n = src.length;
  const out = new Float32Array(new ArrayBuffer(n * 4));
  const histogram = new Uint32Array(new ArrayBuffer(histBins * 4));
  const packedU8 = packUint8 ? new Uint8Array(new ArrayBuffer(n)) : null;

  let minVal = Infinity;
  let maxVal = -Infinity;
  let finiteCount = 0;

  for (let i = 0; i < n; i++) {
    const v = src[i];
    if (Number.isFinite(v)) {
      finiteCount++;
      if (v < minVal) minVal = v;
      if (v > maxVal) maxVal = v;
    }
  }
  if (finiteCount === 0) {
    minVal = 0;
    maxVal = 1;
  }

  const span = maxVal - minVal || 1;
  const invSpan = 1 / span;
  const lastBin = histBins - 1;

  if (isEmission) {
    for (let i = 0; i < n; i++) {
      const v = src[i];
      if (Number.isFinite(v) && v > 0) {
        out[i] = alreadyScaled ? v : Math.min(F32_MAX, v * 1e25);
        const norm = Math.max(0, Math.min(1, (v - minVal) * invSpan));
        const bin = Math.min(lastBin, Math.floor(norm * histBins));
        histogram[bin]++;
        if (packedU8) packedU8[i] = Math.round(norm * 255);
      } else {
        out[i] = 0;
        histogram[0]++;
        if (packedU8) packedU8[i] = 0;
      }
    }
  } else {
    for (let i = 0; i < n; i++) {
      const v = src[i];
      if (Number.isFinite(v)) {
        const norm = Math.max(0, Math.min(1, (v - minVal) * invSpan));
        out[i] = norm;
        const bin = Math.min(lastBin, Math.floor(norm * histBins));
        histogram[bin]++;
        if (packedU8) packedU8[i] = Math.round(norm * 255);
      } else {
        out[i] = 0;
        if (packedU8) packedU8[i] = 0;
      }
    }
  }

  return {
    dim,
    data: out,
    packedU8,
    histogram,
    minVal,
    maxVal,
    finiteCount,
  };
}

function decodeSingleLevelU8(
  src: Uint8Array,
  dim: number,
  packUint8: boolean,
  histBins: number,
  headerMin?: number,
  headerMax?: number,
): DecodedLevelPayload {
  const n = src.length;
  const out = new Float32Array(new ArrayBuffer(n * 4));
  const histogram = new Uint32Array(new ArrayBuffer(histBins * 4));
  const packedU8 = packUint8 ? new Uint8Array(new ArrayBuffer(n)) : null;

  let minByte = 255;
  let maxByte = 1;
  let finiteCount = 0;
  const lastBin = histBins - 1;

  for (let i = 0; i < n; i++) {
    const b = src[i];
    if (b === 0) {
      // q = 0 is the reserved empty / NaN sentinel from VolumeCube::to_u8_quantized.
      out[i] = 0;
      if (packedU8) packedU8[i] = 0;
      continue;
    }
    finiteCount++;
    if (b < minByte) minByte = b;
    if (b > maxByte) maxByte = b;
    const norm = (b - 1) / 254;
    out[i] = norm;
    const bin = Math.min(lastBin, Math.floor(norm * histBins));
    histogram[bin]++;
    if (packedU8) packedU8[i] = b;
  }

  const fallbackMin = finiteCount > 0 ? (minByte - 1) / 254 : 0;
  const fallbackMax = finiteCount > 0 ? (maxByte - 1) / 254 : 1;
  const hasValidHeaderRange =
    headerMin !== undefined &&
    headerMax !== undefined &&
    Number.isFinite(headerMin) &&
    Number.isFinite(headerMax) &&
    headerMin <= headerMax;
  const minVal = hasValidHeaderRange ? headerMin : fallbackMin;
  const maxVal = hasValidHeaderRange ? headerMax : fallbackMax;

  return {
    dim,
    data: out,
    packedU8,
    histogram,
    minVal,
    maxVal,
    finiteCount,
  };
}

/**
 * Decode a raw or CGS3-headered 3D binary volume buffer (single-level or 3-level multilevel).
 */
export function decodeVolumeBufferCore(
  buffer: ArrayBuffer,
  options: DecodeVolumeOptions = {},
): DecodedVolumeBufferResult {
  const t0 = performance.now();
  assertArrayBuffer(buffer, 'volume buffer');
  const rawLevelCount = options.levelCount ?? 1;
  if (
    !Number.isFinite(rawLevelCount) ||
    !Number.isInteger(rawLevelCount) ||
    rawLevelCount < 1 ||
    rawLevelCount > MAX_LEVEL_COUNT
  ) {
    throw new Error(
      `Invalid levelCount (${rawLevelCount}); expected integer in [1, ${MAX_LEVEL_COUNT}]`,
    );
  }
  const levelCount = rawLevelCount;
  const isEmission = Boolean(options.isEmission);
  const alreadyScaled = Boolean(options.alreadyScaled);
  const packUint8 = Boolean(options.packUint8);
  const rawHistBins = options.histogramBins ?? 32;
  const histBins = Number.isFinite(rawHistBins)
    ? Math.max(4, Math.min(256, Math.floor(rawHistBins)))
    : 32;

  const cgs3 = tryParseCgs3Header(buffer);
  if (cgs3 && (cgs3.dimX !== cgs3.dimY || cgs3.dimX !== cgs3.dimZ)) {
    throw new Error(
      `Invalid CGS3 volume header: non-cubic dimensions (${cgs3.dimX}x${cgs3.dimY}x${cgs3.dimZ})`,
    );
  }
  const byteOffset = cgs3 ? CGS3_HEADER_BYTES : 0;
  if (!cgs3 && options.encoding !== undefined && options.encoding !== 'f32' && options.encoding !== 'u8') {
    throw new Error(`Unsupported volume encoding (${String(options.encoding)}); expected 'f32' or 'u8'`);
  }
  const encoding: 'f32' | 'u8' = cgs3 ? cgs3.dtype : (options.encoding ?? 'f32');
  const payloadBytes = buffer.byteLength - byteOffset;

  const levels: DecodedLevelPayload[] = [];
  let cubeDim = 0;

  if (encoding === 'u8') {
    const perLevel = Math.floor(payloadBytes / levelCount);
    cubeDim = cgs3 ? cgs3.dimX : perLevel > 0 ? Math.round(Math.cbrt(perLevel)) : 0;
    if (!Number.isSafeInteger(cubeDim) || cubeDim < 1 || cubeDim > MAX_VOLUME_DIM) {
      throw new Error(
        `Invalid u8 volume buffer length (${payloadBytes} bytes for ${levelCount} level(s))`,
      );
    }
    const expectedPerLevel = cubeDim * cubeDim * cubeDim;
    if (expectedPerLevel * levelCount !== payloadBytes) {
      throw new Error(
        `Invalid u8 volume buffer length (${payloadBytes} bytes for ${levelCount} level(s))`,
      );
    }
    for (let lv = 0; lv < levelCount; lv++) {
      const start = byteOffset + lv * expectedPerLevel;
      const view = new Uint8Array(buffer, start, expectedPerLevel);
      levels.push(
        decodeSingleLevelU8(
          view,
          cubeDim,
          packUint8,
          histBins,
          cgs3?.minVal,
          cgs3?.maxVal,
        ),
      );
    }
  } else {
    if (payloadBytes % 4 !== 0) {
      throw new Error(`Float32 volume buffer byte length (${payloadBytes}) is not 4-byte aligned`);
    }
    const totalFloats = payloadBytes / 4;
    const perLevel = Math.floor(totalFloats / levelCount);
    cubeDim = cgs3 ? cgs3.dimX : perLevel > 0 ? Math.round(Math.cbrt(perLevel)) : 0;
    if (!Number.isSafeInteger(cubeDim) || cubeDim < 1 || cubeDim > MAX_VOLUME_DIM) {
      throw new Error(
        `Invalid f32 volume buffer length (${totalFloats} floats for ${levelCount} level(s))`,
      );
    }
    const expectedPerLevel = cubeDim * cubeDim * cubeDim;
    if (expectedPerLevel * levelCount !== totalFloats) {
      throw new Error(
        `Invalid f32 volume buffer length (${totalFloats} floats for ${levelCount} level(s))`,
      );
    }
    for (let lv = 0; lv < levelCount; lv++) {
      const start = byteOffset + lv * expectedPerLevel * 4;
      const dv = new DataView(buffer, start, expectedPerLevel * 4);
      const view = new Float32Array(expectedPerLevel);
      for (let i = 0; i < expectedPerLevel; i++) {
        view[i] = dv.getFloat32(i * 4, true);
      }
      levels.push(decodeSingleLevelF32(view, cubeDim, isEmission, alreadyScaled, packUint8, histBins));
    }
  }

  return {
    hasCgs3Header: cgs3 !== null,
    levelCount,
    dim: cubeDim,
    levels,
    totalBytes: buffer.byteLength,
    decodeMs: Math.max(0.01, performance.now() - t0),
  };
}

/**
 * Unpack an SVO ghost-apron quantized brick buffer into normalized Float32 voxels,
 * a contiguous Uint8 copy, occupancy count, and density histogram.
 */
export function decodeSvoBrickBufferCore(
  buffer: ArrayBuffer,
  options: DecodeSvoBrickOptions,
): DecodedSvoBrickResult {
  const t0 = performance.now();
  assertArrayBuffer(buffer, 'SVO brick buffer');
  const rawPaddedDim = options.paddedDim;
  if (
    !Number.isFinite(rawPaddedDim) ||
    !Number.isInteger(rawPaddedDim) ||
    rawPaddedDim < 1 ||
    rawPaddedDim > MAX_SVO_PADDED_DIM
  ) {
    throw new Error(
      `Invalid SVO brick paddedDim (${rawPaddedDim}); expected integer in [1, ${MAX_SVO_PADDED_DIM}]`,
    );
  }
  const paddedDim = rawPaddedDim;
  const expected = paddedDim * paddedDim * paddedDim;
  const rawHistBins = options.histogramBins ?? 16;
  const histBins = Number.isFinite(rawHistBins)
    ? Math.max(4, Math.min(64, Math.floor(rawHistBins)))
    : 16;

  const src = new Uint8Array(buffer);
  if (src.length !== expected) {
    throw new Error(
      `Invalid SVO brick buffer length (${src.length} bytes); expected ${expected} bytes for paddedDim=${paddedDim}`,
    );
  }
  const normalizedF32 = new Float32Array(new ArrayBuffer(expected * 4));
  const quantizedU8 = new Uint8Array(new ArrayBuffer(expected));
  const histogram = new Uint32Array(new ArrayBuffer(histBins * 4));

  const lastBin = histBins - 1;
  let nonEmptyVoxels = 0;
  for (let i = 0; i < expected; i++) {
    const b = src[i];
    quantizedU8[i] = b;
    const norm = b / 255;
    normalizedF32[i] = norm;
    if (b > 0) nonEmptyVoxels++;
    const bin = Math.min(lastBin, Math.floor(norm * histBins));
    histogram[bin]++;
  }

  const hasValidRange =
    Number.isFinite(options.minVal) &&
    Number.isFinite(options.maxVal) &&
    options.minVal <= options.maxVal;
  return {
    paddedDim,
    normalizedF32,
    quantizedU8,
    histogram,
    minVal: hasValidRange ? options.minVal : 0,
    maxVal: hasValidRange ? options.maxVal : 1,
    nonEmptyVoxels,
    totalBytes: buffer.byteLength,
    decodeMs: Math.max(0.01, performance.now() - t0),
  };
}
