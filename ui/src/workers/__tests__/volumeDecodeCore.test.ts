import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { decodeSvoBrickBufferCore, decodeVolumeBufferCore } from '../volumeDecodeCore';

function buildCgs3Header(opts: {
  dim: number;
  dtype: 'f32' | 'u8';
  minVal: number;
  maxVal: number;
  version?: number;
}): ArrayBuffer {
  const header = new ArrayBuffer(32);
  const bytes = new Uint8Array(header);
  bytes[0] = 0x43; // 'C'
  bytes[1] = 0x47; // 'G'
  bytes[2] = 0x53; // 'S'
  bytes[3] = 0x33; // '3'
  const dv = new DataView(header);
  dv.setUint32(4, opts.version ?? 1, true);
  dv.setUint32(8, opts.dim, true);
  dv.setUint32(12, opts.dim, true);
  dv.setUint32(16, opts.dim, true);
  dv.setUint32(20, opts.dtype === 'u8' ? 1 : 0, true);
  dv.setFloat32(24, opts.minVal, true);
  dv.setFloat32(28, opts.maxVal, true);
  return header;
}

function concatBuffers(...parts: ArrayBuffer[]): ArrayBuffer {
  const total = parts.reduce((acc, p) => acc + p.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(new Uint8Array(part), offset);
    offset += part.byteLength;
  }
  return out.buffer;
}

function sumUint32(arr: Uint32Array): number {
  let total = 0;
  for (let i = 0; i < arr.length; i++) total += arr[i];
  return total;
}

describe('volumeDecodeCore', () => {
  it('decodes a single-level raw Float32 cube with min/max normalization, histogram, and u8 LUT', () => {
    const dim = 4;
    const count = dim * dim * dim;
    const raw = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      raw[i] = -6.0 + (i / (count - 1)) * 8.0; // log-density range [-6, +2]
    }

    const res = decodeVolumeBufferCore(raw.buffer, {
      levelCount: 1,
      encoding: 'f32',
      packUint8: true,
      histogramBins: 16,
    });

    assert.equal(res.hasCgs3Header, false);
    assert.equal(res.levelCount, 1);
    assert.equal(res.dim, dim);
    assert.equal(res.levels.length, 1);
    assert.equal(res.totalBytes, count * 4);
    assert.ok(res.decodeMs > 0);

    const lv = res.levels[0];
    assert.equal(lv.dim, dim);
    assert.equal(lv.finiteCount, count);
    assert.ok(Math.abs(lv.minVal - -6.0) < 1e-5);
    assert.ok(Math.abs(lv.maxVal - 2.0) < 1e-5);
    assert.equal(lv.data.length, count);
    assert.ok(Math.abs(lv.data[0] - 0.0) < 1e-6);
    assert.ok(Math.abs(lv.data[count - 1] - 1.0) < 1e-6);
    assert.ok(lv.packedU8 !== null);
    assert.equal(lv.packedU8[0], 0);
    assert.equal(lv.packedU8[count - 1], 255);
    assert.equal(lv.histogram.length, 16);
    assert.equal(sumUint32(lv.histogram), count);
  });

  it('decodes a 3-level nested L0|L1|L2 Float32 cube with independent per-level ranges', () => {
    const dim = 3;
    const perLevel = dim * dim * dim;
    const raw = new Float32Array(perLevel * 3);
    for (let lv = 0; lv < 3; lv++) {
      const baseMin = -10 + lv * 5;
      for (let i = 0; i < perLevel; i++) {
        raw[lv * perLevel + i] = baseMin + i * 0.25;
      }
    }

    const res = decodeVolumeBufferCore(raw.buffer, {
      levelCount: 3,
      encoding: 'f32',
      histogramBins: 8,
    });

    assert.equal(res.hasCgs3Header, false);
    assert.equal(res.levelCount, 3);
    assert.equal(res.dim, dim);
    assert.equal(res.levels.length, 3);

    for (let lv = 0; lv < 3; lv++) {
      const expectedMin = -10 + lv * 5;
      const expectedMax = expectedMin + (perLevel - 1) * 0.25;
      assert.ok(Math.abs(res.levels[lv].minVal - expectedMin) < 1e-5);
      assert.ok(Math.abs(res.levels[lv].maxVal - expectedMax) < 1e-5);
      assert.equal(res.levels[lv].packedU8, null);
      assert.equal(sumUint32(res.levels[lv].histogram), perLevel);
      assert.ok(Math.abs(res.levels[lv].data[0]) < 1e-6);
      assert.ok(Math.abs(res.levels[lv].data[perLevel - 1] - 1.0) < 1e-6);
    }
  });

  it('decodes CGS3-headered u8 and f32 cubes while honoring header metadata', () => {
    const dim = 4;
    const perLevel = dim * dim * dim;

    // 3-level CGS3 u8 cube
    const u8Payload = new Uint8Array(perLevel * 3);
    for (let i = 0; i < u8Payload.length; i++) {
      u8Payload[i] = i % 256;
    }
    const u8Header = buildCgs3Header({ dim, dtype: 'u8', minVal: -7.5, maxVal: 1.25 });
    const u8Buf = concatBuffers(u8Header, u8Payload.buffer);

    const u8Res = decodeVolumeBufferCore(u8Buf, {
      levelCount: 3,
      packUint8: true,
      histogramBins: 32,
    });

    assert.equal(u8Res.hasCgs3Header, true);
    assert.equal(u8Res.dim, dim);
    assert.equal(u8Res.levelCount, 3);
    assert.equal(u8Res.levels.length, 3);
    assert.ok(Math.abs(u8Res.levels[0].minVal - -7.5) < 1e-5);
    assert.ok(Math.abs(u8Res.levels[0].maxVal - 1.25) < 1e-5);
    assert.ok(u8Res.levels[0].packedU8 !== null);
    assert.equal(u8Res.levels[0].packedU8[10], 10);
    assert.ok(Math.abs(u8Res.levels[0].data[10] - 9 / 254) < 1e-6);
    assert.equal(u8Res.levels[0].finiteCount, perLevel - 1); // index 0 has q=0 (empty sentinel)
    assert.equal(sumUint32(u8Res.levels[2].histogram), perLevel);

    // Single-level CGS3 f32 cube
    const f32Payload = new Float32Array(perLevel);
    f32Payload.fill(4.5);
    f32Payload[0] = 2.5;
    f32Payload[perLevel - 1] = 6.5;
    const f32Header = buildCgs3Header({ dim, dtype: 'f32', minVal: 2.5, maxVal: 6.5 });
    const f32Res = decodeVolumeBufferCore(concatBuffers(f32Header, f32Payload.buffer));

    assert.equal(f32Res.hasCgs3Header, true);
    assert.equal(f32Res.dim, dim);
    assert.ok(Math.abs(f32Res.levels[0].data[0] - 0.0) < 1e-6);
    assert.ok(Math.abs(f32Res.levels[0].data[1] - 0.5) < 1e-6);
    assert.ok(Math.abs(f32Res.levels[0].data[perLevel - 1] - 1.0) < 1e-6);
  });

  it('scales physical emission cubes by 1e25 and zeroes non-positive or NaN voxels', () => {
    const dim = 2;
    const raw = new Float32Array([1e-25, 4e-25, 0, -2e-25, Number.NaN, Number.POSITIVE_INFINITY, 2e-25, 8e-25]);

    const res = decodeVolumeBufferCore(raw.buffer, {
      isEmission: true,
      packUint8: true,
      histogramBins: 8,
    });

    const lv = res.levels[0];
    assert.equal(res.dim, dim);
    assert.equal(lv.finiteCount, 6);
    assert.ok(Math.abs(lv.data[0] - 1.0) < 1e-5);
    assert.ok(Math.abs(lv.data[1] - 4.0) < 1e-5);
    assert.equal(lv.data[2], 0);
    assert.equal(lv.data[3], 0);
    assert.equal(lv.data[4], 0);
    assert.equal(lv.data[5], 0);
    assert.ok(Math.abs(lv.data[7] - 8.0) < 1e-5);
    assert.ok(lv.packedU8 !== null);
    assert.equal(lv.packedU8[4], 0);
    assert.equal(sumUint32(lv.histogram), 8);
  });

  it('handles all-NaN f32 cubes safely with finite [0, 1] fallback range and empty histogram', () => {
    const raw = new Float32Array(8).fill(Number.NaN);
    const res = decodeVolumeBufferCore(raw.buffer);
    const lv = res.levels[0];
    assert.equal(lv.finiteCount, 0);
    assert.equal(lv.minVal, 0);
    assert.equal(lv.maxVal, 1);
    assert.equal(sumUint32(lv.histogram), 0);
    for (let i = 0; i < lv.data.length; i++) {
      assert.equal(lv.data[i], 0);
    }
  });

  it('excludes non-finite voxels from histogram[0] in non-emission f32 cubes', () => {
    // 2^3 = 8 voxels: 3 non-finite (NaN, +Inf, -Inf), 1 at minVal (-4), 4 at maxVal (+4)
    const raw = new Float32Array([
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      -4.0,
      4.0,
      4.0,
      4.0,
      4.0,
    ]);
    const res = decodeVolumeBufferCore(raw.buffer, {
      isEmission: false,
      packUint8: true,
      histogramBins: 8,
    });
    const lv = res.levels[0];
    assert.equal(lv.finiteCount, 5);
    assert.equal(lv.minVal, -4.0);
    assert.equal(lv.maxVal, 4.0);
    assert.equal(lv.histogram[0], 1, 'histogram[0] must only count finite minVal voxels, not NaN/Inf');
    assert.equal(lv.histogram[7], 4);
    assert.equal(sumUint32(lv.histogram), 5);
  });

  it('unpacks SVO ghost-apron quantized bricks with occupancy count and normalized voxels', () => {
    const paddedDim = 4; // 64 voxels including 1-voxel ghost apron
    const expected = paddedDim * paddedDim * paddedDim;
    const brick = new Uint8Array(expected);
    brick[0] = 0;
    brick[1] = 0;
    brick[2] = 128;
    brick[3] = 255;
    for (let i = 4; i < expected; i++) {
      brick[i] = i % 2 === 0 ? 64 : 0;
    }

    const decoded = decodeSvoBrickBufferCore(brick.buffer, {
      paddedDim,
      minVal: -8.0,
      maxVal: -1.0,
      histogramBins: 16,
    });

    assert.equal(decoded.paddedDim, paddedDim);
    assert.equal(decoded.normalizedF32.length, expected);
    assert.equal(decoded.quantizedU8.length, expected);
    assert.equal(decoded.minVal, -8.0);
    assert.equal(decoded.maxVal, -1.0);
    assert.equal(decoded.quantizedU8[2], 128);
    assert.ok(Math.abs(decoded.normalizedF32[2] - 128 / 255) < 1e-6);
    assert.ok(Math.abs(decoded.normalizedF32[3] - 1.0) < 1e-6);
    // Non-empty voxels: indices 2, 3, plus 30 even indices in [4..63] = 32
    assert.equal(decoded.nonEmptyVoxels, 32);
    assert.equal(sumUint32(decoded.histogram), expected);

    // Non-finite min/max options fall back safely
    const fallback = decodeSvoBrickBufferCore(brick.buffer, {
      paddedDim,
      minVal: Number.NaN,
      maxVal: Number.POSITIVE_INFINITY,
    });
    assert.equal(fallback.minVal, 0);
    assert.equal(fallback.maxVal, 1);
  });

  it('rejects corrupt, misaligned, and truncated f32/u8/CGS3 payloads', () => {
    // Non-4-byte-aligned f32 buffer
    assert.throws(
      () => decodeVolumeBufferCore(new ArrayBuffer(13), { encoding: 'f32' }),
      /not 4-byte aligned/,
    );

    // Non-cubic / truncated f32 payload (10 floats != N^3)
    assert.throws(
      () => decodeVolumeBufferCore(new Float32Array(10).buffer, { encoding: 'f32' }),
      /Invalid f32 volume buffer length/,
    );

    // Truncated u8 payload (too small for dim >= 2)
    assert.throws(
      () => decodeVolumeBufferCore(new Uint8Array(3).buffer, { encoding: 'u8' }),
      /Invalid u8 volume buffer length/,
    );

    // CGS3 header claiming dim=4 (64 bytes) but payload truncated to 12 bytes
    const header = buildCgs3Header({ dim: 4, dtype: 'u8', minVal: 0, maxVal: 1 });
    const truncated = concatBuffers(header, new Uint8Array(12).buffer);
    assert.throws(() => decodeVolumeBufferCore(truncated), /Invalid u8 volume buffer length/);

    // Oversized / trailing bytes on raw u8 payload (2^3 + 3 = 11 bytes) rejected
    assert.throws(
      () => decodeVolumeBufferCore(new Uint8Array(11).buffer, { encoding: 'u8' }),
      /Invalid u8 volume buffer length/,
    );

    // Oversized / trailing bytes on CGS3 u8 payload (64 + 5 = 69 bytes) rejected
    const trailingCgs3 = concatBuffers(header, new Uint8Array(69).buffer);
    assert.throws(() => decodeVolumeBufferCore(trailingCgs3), /Invalid u8 volume buffer length/);
  });

  it('validates levelCount, histogramBins, CGS3 cubic dimensions, and SVO paddedDim/truncation', () => {
    const validF32 = new Float32Array(8).fill(1.0);

    // Non-integer / NaN / out-of-bounds levelCount rejected
    assert.throws(
      () => decodeVolumeBufferCore(validF32.buffer, { levelCount: 1.5 }),
      /Invalid levelCount/,
    );
    assert.throws(
      () => decodeVolumeBufferCore(validF32.buffer, { levelCount: Number.NaN }),
      /Invalid levelCount/,
    );
    assert.throws(
      () => decodeVolumeBufferCore(validF32.buffer, { levelCount: 0 }),
      /Invalid levelCount/,
    );
    assert.throws(
      () => decodeVolumeBufferCore(validF32.buffer, { levelCount: 1000 }),
      /Invalid levelCount/,
    );

    // Non-integer / NaN histogramBins floored or defaulted safely without RangeError
    const resFloatBins = decodeVolumeBufferCore(validF32.buffer, { histogramBins: 12.7 });
    assert.equal(resFloatBins.levels[0].histogram.length, 12);
    const resNanBins = decodeVolumeBufferCore(validF32.buffer, { histogramBins: Number.NaN });
    assert.equal(resNanBins.levels[0].histogram.length, 32);

    // Non-cubic CGS3 header (dimX !== dimY or dimX !== dimZ) rejected
    const badCgs3Header = buildCgs3Header({ dim: 2, dtype: 'u8', minVal: 0, maxVal: 1 });
    new DataView(badCgs3Header).setUint32(12, 4, true); // dimY = 4 != dimX = 2
    const badCgs3Buf = concatBuffers(badCgs3Header, new Uint8Array(64).buffer);
    assert.throws(() => decodeVolumeBufferCore(badCgs3Buf), /non-cubic dimensions/);

    // SVO brick: NaN, non-integer, < 1, or unbounded paddedDim rejected
    const svoSrc = new Uint8Array(8).fill(100);
    assert.throws(
      () => decodeSvoBrickBufferCore(svoSrc.buffer, { paddedDim: Number.NaN, minVal: 0, maxVal: 1 }),
      /Invalid SVO brick paddedDim/,
    );
    assert.throws(
      () => decodeSvoBrickBufferCore(svoSrc.buffer, { paddedDim: 2.5, minVal: 0, maxVal: 1 }),
      /Invalid SVO brick paddedDim/,
    );
    assert.throws(
      () => decodeSvoBrickBufferCore(svoSrc.buffer, { paddedDim: 0, minVal: 0, maxVal: 1 }),
      /Invalid SVO brick paddedDim/,
    );
    assert.throws(
      () => decodeSvoBrickBufferCore(svoSrc.buffer, { paddedDim: 1024, minVal: 0, maxVal: 1 }),
      /Invalid SVO brick paddedDim/,
    );

    // SVO brick: truncated or oversized buffers are rejected instead of silently zero-padding
    const shortSvo = new Uint8Array([255, 255, 255]); // 3 of 8 voxels for paddedDim=2
    assert.throws(
      () =>
        decodeSvoBrickBufferCore(shortSvo.buffer, {
          paddedDim: 2,
          minVal: 0,
          maxVal: 1,
          histogramBins: 8.9,
        }),
      /Invalid SVO brick buffer length/,
    );
    const oversizedSvo = new Uint8Array(10).fill(255); // 10 > 8 voxels for paddedDim=2
    assert.throws(
      () =>
        decodeSvoBrickBufferCore(oversizedSvo.buffer, {
          paddedDim: 2,
          minVal: 0,
          maxVal: 1,
        }),
      /Invalid SVO brick buffer length/,
    );

    // Valid-length SVO brick still floors fractional histogramBins safely
    const exactSvo = new Uint8Array([0, 0, 0, 0, 0, 255, 255, 255]);
    const decodedExact = decodeSvoBrickBufferCore(exactSvo.buffer, {
      paddedDim: 2,
      minVal: 0,
      maxVal: 1,
      histogramBins: 8.9,
    });
    assert.equal(decodedExact.histogram.length, 8);
    assert.equal(decodedExact.histogram[0], 5);
    assert.equal(decodedExact.histogram[7], 3);
    assert.equal(sumUint32(decodedExact.histogram), 8);
  });

  it('rejects unsupported CGS3 version/dtypeCode, honors q=0 u8 empty sentinel, decodes 1x1x1 cubes, and reads LE f32 via DataView (Finding 2)', () => {
    // 1. Unsupported CGS3 version
    const badVerHeader = buildCgs3Header({ dim: 2, dtype: 'u8', minVal: 0, maxVal: 1, version: 2 });
    assert.throws(
      () => decodeVolumeBufferCore(concatBuffers(badVerHeader, new Uint8Array(8).buffer)),
      /Unsupported CGS3 volume version/,
    );

    // 2. Unknown or big-endian dtypeCode must throw instead of falling back to f32
    const badDtypeHeader = buildCgs3Header({ dim: 2, dtype: 'f32', minVal: 0, maxVal: 1 });
    new DataView(badDtypeHeader).setUint32(20, 0x01000000, true);
    assert.throws(
      () => decodeVolumeBufferCore(concatBuffers(badDtypeHeader, new Float32Array(8).buffer)),
      /Unsupported CGS3 volume dtypeCode/,
    );

    // 3. 1x1x1 raw u8, raw f32, CGS3 f32, and 1x1x1 SVO brick
    const oneU8 = decodeVolumeBufferCore(new Uint8Array([255]).buffer, { encoding: 'u8' });
    assert.equal(oneU8.dim, 1);
    assert.equal(oneU8.levels[0].finiteCount, 1);
    assert.equal(oneU8.levels[0].data[0], 1);

    const oneF32Buf = new ArrayBuffer(4);
    new DataView(oneF32Buf).setFloat32(0, -3.5, true);
    const oneF32 = decodeVolumeBufferCore(oneF32Buf, { encoding: 'f32' });
    assert.equal(oneF32.dim, 1);
    assert.equal(oneF32.levels[0].minVal, -3.5);

    const oneCgs3 = concatBuffers(buildCgs3Header({ dim: 1, dtype: 'f32', minVal: -3.5, maxVal: -3.5 }), oneF32Buf);
    const oneCgs3Res = decodeVolumeBufferCore(oneCgs3);
    assert.equal(oneCgs3Res.hasCgs3Header, true);
    assert.equal(oneCgs3Res.dim, 1);

    const oneSvo = decodeSvoBrickBufferCore(new Uint8Array([255]).buffer, { paddedDim: 1, minVal: -5, maxVal: -1 });
    assert.equal(oneSvo.paddedDim, 1);
    assert.equal(oneSvo.nonEmptyVoxels, 1);

    // 4. u8 q=0 empty sentinel excluded from finiteCount/min/histogram, q=1 maps to 0.0
    const sentinelRes = decodeVolumeBufferCore(
      new Uint8Array([0, 0, 1, 255, 0, 0, 0, 128]).buffer,
      { encoding: 'u8', histogramBins: 8 },
    );
    const slv = sentinelRes.levels[0];
    assert.equal(slv.finiteCount, 3);
    assert.equal(sumUint32(slv.histogram), 3);
    assert.equal(slv.data[0], 0);
    assert.equal(slv.data[2], 0); // q=1 -> (1-1)/254 = 0
    assert.equal(slv.data[3], 1); // q=255 -> 254/254 = 1
    assert.ok(Math.abs(slv.data[7] - 127 / 254) < 1e-6);

    // 5. Explicit LE f32 decoding via DataView (non-aligned offset after 32-byte header)
    const lePayload = new ArrayBuffer(8 * 4);
    const leDv = new DataView(lePayload);
    const vals = [-2.5, 0.0, 1.25, 3.75, -1.0, 2.0, 0.5, 1.5];
    vals.forEach((v, idx) => leDv.setFloat32(idx * 4, v, true));
    const leRes = decodeVolumeBufferCore(
      concatBuffers(buildCgs3Header({ dim: 2, dtype: 'f32', minVal: -2.5, maxVal: 3.75 }), lePayload),
    );
    assert.ok(Math.abs(leRes.levels[0].minVal - -2.5) < 1e-6);
    assert.ok(Math.abs(leRes.levels[0].maxVal - 3.75) < 1e-6);
    assert.equal(leRes.levels[0].data[0], 0);
    assert.equal(leRes.levels[0].data[3], 1);
  });

  it('rejects empty buffers, truncated CGS3 headers, invalid encodings, non-ArrayBuffer inputs, and clamps emission overflow', () => {
    // 1. Empty (0-byte) buffers rejected for f32, u8, and SVO bricks
    assert.throws(
      () => decodeVolumeBufferCore(new ArrayBuffer(0), { encoding: 'f32' }),
      /Invalid f32 volume buffer length/,
    );
    assert.throws(
      () => decodeVolumeBufferCore(new ArrayBuffer(0), { encoding: 'u8' }),
      /Invalid u8 volume buffer length/,
    );
    assert.throws(
      () => decodeSvoBrickBufferCore(new ArrayBuffer(0), { paddedDim: 2, minVal: 0, maxVal: 1 }),
      /Invalid SVO brick buffer length/,
    );

    // 2. Truncated CGS3 headers (4..31 bytes starting with 'CGS3') must NOT decode as raw u8/f32
    for (const truncatedLen of [4, 8, 16, 27, 31]) {
      const buf = new ArrayBuffer(truncatedLen);
      const b = new Uint8Array(buf);
      b[0] = 0x43;
      b[1] = 0x47;
      b[2] = 0x53;
      b[3] = 0x33;
      assert.throws(
        () => decodeVolumeBufferCore(buf, { encoding: 'u8' }),
        /Truncated CGS3 volume header/,
        `expected truncated CGS3 header rejection at length ${truncatedLen}`,
      );
      assert.throws(
        () => decodeVolumeBufferCore(buf, { encoding: 'f32' }),
        /Truncated CGS3 volume header/,
        `expected truncated CGS3 header rejection for f32 at length ${truncatedLen}`,
      );
    }

    // 3. CGS3 header-only (32 bytes, zero payload) rejected for both u8 and f32
    assert.throws(
      () => decodeVolumeBufferCore(buildCgs3Header({ dim: 2, dtype: 'u8', minVal: 0, maxVal: 1 })),
      /Invalid u8 volume buffer length/,
    );
    assert.throws(
      () => decodeVolumeBufferCore(buildCgs3Header({ dim: 2, dtype: 'f32', minVal: 0, maxVal: 1 })),
      /Invalid f32 volume buffer length/,
    );

    // 4. Huge / zero CGS3 dimensions rejected without overflow
    for (const badDim of [0, 1025, 0xffffffff]) {
      const hdr = buildCgs3Header({ dim: badDim, dtype: 'u8', minVal: 0, maxVal: 1 });
      assert.throws(
        () => decodeVolumeBufferCore(concatBuffers(hdr, new Uint8Array(8).buffer)),
        /Invalid u8 volume buffer length/,
      );
    }

    // 5. Unsupported encoding option rejected instead of falling through to f32
    assert.throws(
      () =>
        decodeVolumeBufferCore(new Float32Array(8).buffer, {
          encoding: 'i16' as unknown as 'f32',
        }),
      /Unsupported volume encoding/,
    );

    // 6. Non-ArrayBuffer (e.g. TypedArray view) rejected cleanly
    assert.throws(
      () => decodeVolumeBufferCore(new Float32Array(8) as unknown as ArrayBuffer),
      /expected ArrayBuffer/,
    );
    assert.throws(
      () =>
        decodeSvoBrickBufferCore(new Uint8Array(8) as unknown as ArrayBuffer, {
          paddedDim: 2,
          minVal: 0,
          maxVal: 1,
        }),
      /expected ArrayBuffer/,
    );

    // 7. Corrupted non-finite or inverted CGS3 u8 header bounds fall back coherently (minVal <= maxVal)
    const u8Payload = new Uint8Array([0, 1, 128, 255, 0, 0, 0, 0]);
    for (const [hMin, hMax] of [
      [10.0, Number.NaN],
      [Number.NEGATIVE_INFINITY, -5.0],
      [5.0, 2.0],
    ]) {
      const hdr = buildCgs3Header({ dim: 2, dtype: 'u8', minVal: hMin, maxVal: hMax });
      const res = decodeVolumeBufferCore(concatBuffers(hdr, u8Payload.buffer));
      const lv = res.levels[0];
      assert.ok(Number.isFinite(lv.minVal) && Number.isFinite(lv.maxVal));
      assert.ok(lv.minVal <= lv.maxVal, `expected minVal <= maxVal for (${hMin}, ${hMax})`);
      assert.equal(lv.minVal, 0);
      assert.equal(lv.maxVal, 1);
    }

    // 8. SVO brick non-finite or inverted bounds fall back coherently to [0, 1]
    for (const [sMin, sMax] of [
      [5.0, Number.NaN],
      [Number.NaN, -5.0],
      [5.0, 2.0],
    ]) {
      const svo = decodeSvoBrickBufferCore(new Uint8Array(8).fill(64).buffer, {
        paddedDim: 2,
        minVal: sMin,
        maxVal: sMax,
      });
      assert.equal(svo.minVal, 0);
      assert.equal(svo.maxVal, 1);
    }

    // 9. Emission scaling clamps overflow to F32_MAX instead of leaking +Infinity into Float32Array
    const hugeEm = new Float32Array([1e-25, 1e20, 0, -5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 1e13]);
    const emRes = decodeVolumeBufferCore(hugeEm.buffer, {
      isEmission: true,
      alreadyScaled: false,
      histogramBins: 8,
    });
    const elv = emRes.levels[0];
    assert.ok(Math.abs(elv.data[0] - 1.0) < 1e-5);
    assert.ok(Number.isFinite(elv.data[1]), 'scaled emission voxel must stay finite');
    assert.equal(elv.data[2], 0);
    assert.equal(elv.data[3], 0);
    assert.equal(elv.data[4], 0);
    assert.equal(elv.data[5], 0);
    assert.equal(elv.data[6], 0);
    assert.ok(Number.isFinite(elv.data[7]));
    for (let i = 0; i < elv.data.length; i++) {
      assert.ok(Number.isFinite(elv.data[i]));
    }

    // 10. All-NaN / ±Inf / zero / negative non-emission f32 cube produces strictly finite output
    const mixedBad = new Float32Array([
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      0,
      -0,
      -12.5,
      -3.25,
      0,
    ]);
    const mixedRes = decodeVolumeBufferCore(mixedBad.buffer, {
      isEmission: false,
      packUint8: true,
      histogramBins: 8,
    });
    const mlv = mixedRes.levels[0];
    assert.equal(mlv.finiteCount, 5);
    assert.ok(Number.isFinite(mlv.minVal) && Number.isFinite(mlv.maxVal));
    for (let i = 0; i < mlv.data.length; i++) {
      assert.ok(Number.isFinite(mlv.data[i]));
    }
    assert.equal(sumUint32(mlv.histogram), 5);
  });
});
