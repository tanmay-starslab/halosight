import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { crc32 } from '../binaryExport';
import {
  buildZipArchive,
  downloadBlob,
  encodeAnimatedGif89a,
  MAX_ZIP_ENTRIES,
  type GifFrameInput,
} from '../movieExport';

function makeRgbaFrame(width: number, height: number, fill: (x: number, y: number) => [number, number, number, number]): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = fill(x, y);
      const o = (y * width + x) * 4;
      buf[o] = r;
      buf[o + 1] = g;
      buf[o + 2] = b;
      buf[o + 3] = a;
    }
  }
  return buf;
}

/** Minimal GIF89a LZW decoder for round-trip pixel verification in tests. */
function decodeFirstGifFrameRgb(gif: Uint8Array): { width: number; height: number; rgb: Uint8Array } {
  const dv = new DataView(gif.buffer, gif.byteOffset, gif.byteLength);
  const width = dv.getUint16(6, true);
  const height = dv.getUint16(8, true);
  const gct = gif.slice(13, 13 + 256 * 3);

  // Find first Image Descriptor (0x2c) after GCE/extensions
  let pos = 13 + 768;
  while (pos < gif.length && gif[pos] !== 0x2c) {
    if (gif[pos] === 0x21) {
      pos += 2;
      while (pos < gif.length && gif[pos] !== 0) {
        pos += 1 + gif[pos];
      }
      pos += 1;
    } else {
      throw new Error(`Unexpected GIF block 0x${gif[pos].toString(16)} at ${pos}`);
    }
  }
  assert.equal(gif[pos], 0x2c, 'expected GIF Image Descriptor');
  const minCodeSize = gif[pos + 10];
  pos += 11;

  // Concatenate sub-blocks
  const lzwBytes: number[] = [];
  while (pos < gif.length && gif[pos] !== 0) {
    const len = gif[pos++];
    for (let i = 0; i < len; i++) lzwBytes.push(gif[pos++]);
  }

  const clearCode = 1 << minCodeSize;
  const eoiCode = clearCode + 1;
  let codeSize = minCodeSize + 1;
  let dict: number[][] = [];
  const resetDict = () => {
    dict = Array.from({ length: clearCode }, (_, i) => [i]);
    dict[clearCode] = [];
    dict[eoiCode] = [];
    codeSize = minCodeSize + 1;
  };
  resetDict();

  let bitPos = 0;
  const readCode = (): number => {
    let val = 0;
    for (let b = 0; b < codeSize; b++) {
      const byteIdx = (bitPos + b) >> 3;
      const bitIdx = (bitPos + b) & 7;
      if (byteIdx < lzwBytes.length && ((lzwBytes[byteIdx] >> bitIdx) & 1)) {
        val |= 1 << b;
      }
    }
    bitPos += codeSize;
    return val;
  };

  const indices: number[] = [];
  let prev: number[] | null = null;
  while ((bitPos >> 3) < lzwBytes.length) {
    const code = readCode();
    if (code === clearCode) {
      resetDict();
      prev = null;
      continue;
    }
    if (code === eoiCode) break;
    let entry: number[];
    if (code < dict.length) {
      entry = dict[code];
    } else if (code === dict.length && prev) {
      entry = [...prev, prev[0]];
    } else {
      throw new Error(`Invalid LZW code ${code}`);
    }
    for (const idx of entry) indices.push(idx);
    if (prev && dict.length < 4096) {
      dict.push([...prev, entry[0]]);
      if (dict.length === 1 << codeSize && codeSize < 12) {
        codeSize++;
      }
    }
    prev = entry;
  }

  assert.equal(indices.length, width * height);
  const rgb = new Uint8Array(width * height * 3);
  for (let i = 0; i < indices.length; i++) {
    const pi = indices[i] * 3;
    rgb[i * 3] = gct[pi];
    rgb[i * 3 + 1] = gct[pi + 1];
    rgb[i * 3 + 2] = gct[pi + 2];
  }
  return { width, height, rgb };
}

describe('utils/movieExport', () => {
  it('encodes a valid multi-frame GIF89a with header, GCT, NETSCAPE2.0 loop, GCE delay clamping, and trailer', () => {
    const w = 8;
    const h = 6;
    const frames: GifFrameInput[] = [
      {
        // Chromatic pixels
        rgba: makeRgbaFrame(w, h, (x, y) => [(x * 32) & 255, (y * 40) & 255, 200, 255]),
        delayMs: 5, // clamps to 2 centiseconds
      },
      {
        // Near-neutral grayscale pixels
        rgba: makeRgbaFrame(w, h, (x) => [x * 30, x * 30 + 2, x * 30 + 1, 255]),
        delayMs: 999_999, // clamps to 65535 centiseconds
      },
    ];

    const gif = encodeAnimatedGif89a(w, h, frames);
    const dv = new DataView(gif.buffer, gif.byteOffset, gif.byteLength);

    // Header "GIF89a"
    const magic = String.fromCharCode(...gif.slice(0, 6));
    assert.equal(magic, 'GIF89a');
    // Logical Screen Descriptor width/height
    assert.equal(dv.getUint16(6, true), w);
    assert.equal(dv.getUint16(8, true), h);
    assert.equal(gif[10], 0xf7); // 256-color GCT

    // NETSCAPE2.0 block immediately after 13-byte header + 768-byte GCT
    const netscapeOff = 13 + 768;
    assert.equal(gif[netscapeOff], 0x21);
    assert.equal(gif[netscapeOff + 1], 0xff);
    const appId = String.fromCharCode(...gif.slice(netscapeOff + 3, netscapeOff + 14));
    assert.equal(appId, 'NETSCAPE2.0');

    // First GCE starts right after 19-byte NETSCAPE2.0 extension
    const gce1Off = netscapeOff + 19;
    assert.equal(gif[gce1Off], 0x21);
    assert.equal(gif[gce1Off + 1], 0xf9);
    assert.equal(dv.getUint16(gce1Off + 4, true), 2); // clamped minimum delay

    // Trailer byte 0x3b
    assert.equal(gif[gif.length - 1], 0x3b);
  });

  it('handles empty frame list and large high-entropy frames (LZW dictionary reset)', () => {
    const emptyGif = encodeAnimatedGif89a(4, 4, []);
    assert.equal(String.fromCharCode(...emptyGif.slice(0, 6)), 'GIF89a');
    assert.equal(emptyGif[emptyGif.length - 1], 0x3b);

    // High-entropy 96x96 frame triggers LZW table reset (> 4096 codes)
    let seed = 1337;
    const nextByte = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return (seed >>> 16) & 0xff;
    };
    const noisy = makeRgbaFrame(96, 96, () => [nextByte(), nextByte(), nextByte(), 255]);
    const bigGif = encodeAnimatedGif89a(96, 96, [{ rgba: noisy, delayMs: 100 }]);
    assert.ok(bigGif.length > 1000);
    assert.equal(bigGif[bigGif.length - 1], 0x3b);
  });

  it('builds a valid STORE-mode ZIP archive with accurate CRC32 checksums and directory structure', () => {
    const enc = new TextEncoder();
    const payload1 = enc.encode('123456789');
    const payload2 = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const zip = buildZipArchive([
      { name: 'frame_001.txt', data: payload1 },
      { name: 'frames/frame_002.png', data: payload2 },
    ]);

    const dv = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);

    // Local header 1
    assert.equal(dv.getUint32(0, true), 0x04034b50);
    assert.equal(dv.getUint16(8, true), 0); // STORE method
    assert.equal(dv.getUint32(14, true), crc32(payload1));
    assert.equal(dv.getUint32(14, true), 0xcbf43926);
    assert.equal(dv.getUint32(18, true), payload1.length);
    assert.equal(dv.getUint32(22, true), payload1.length);

    // Local header 2 offset = 30 + name1.length + payload1.length
    const off2 = 30 + 'frame_001.txt'.length + payload1.length;
    assert.equal(dv.getUint32(off2, true), 0x04034b50);
    assert.equal(dv.getUint32(off2 + 14, true), crc32(payload2));
    assert.equal(dv.getUint32(off2 + 18, true), payload2.length);

    // EOCD at the end (last 22 bytes)
    const eocdOff = zip.length - 22;
    assert.equal(dv.getUint32(eocdOff, true), 0x06054b50);
    assert.equal(dv.getUint16(eocdOff + 8, true), 2); // total entries on disk
    assert.equal(dv.getUint16(eocdOff + 10, true), 2); // total entries
    const cdOffset = dv.getUint32(eocdOff + 16, true);
    assert.equal(dv.getUint32(cdOffset, true), 0x02014b50); // Central directory signature
  });

  it('builds a valid empty ZIP archive (EOCD only) and re-exports downloadBlob', () => {
    const emptyZip = buildZipArchive([]);
    assert.equal(emptyZip.length, 22);
    const dv = new DataView(emptyZip.buffer, emptyZip.byteOffset, emptyZip.byteLength);
    assert.equal(dv.getUint32(0, true), 0x06054b50);
    assert.equal(dv.getUint16(8, true), 0);
    assert.equal(typeof downloadBlob, 'function');
  });

  it('round-trips continuous colormap gradients accurately and preserves low-chroma hues without fixed-cube rounding bias', () => {
    // 16x16 smooth magma-like gradient (<= 256 unique colors -> adaptive palette reproduces exact RGB)
    const w = 16;
    const h = 16;
    const src = makeRgbaFrame(w, h, (x, y) => {
      const idx = y * w + x;
      return [
        Math.round(8 + (245 * idx) / 255),
        Math.round(6 + 180 * Math.pow(idx / 255, 1.8)),
        Math.round(24 + 130 * Math.sin((idx / 255) * Math.PI)),
        255,
      ];
    });
    const adaptiveGif = encodeAnimatedGif89a(w, h, [{ rgba: src, delayMs: 40 }]);
    const decoded = decodeFirstGifFrameRgb(adaptiveGif);
    let maxErr = 0;
    for (let i = 0; i < w * h; i++) {
      const dr = Math.abs(decoded.rgb[i * 3] - src[i * 4]);
      const dg = Math.abs(decoded.rgb[i * 3 + 1] - src[i * 4 + 1]);
      const db = Math.abs(decoded.rgb[i * 3 + 2] - src[i * 4 + 2]);
      maxErr = Math.max(maxErr, dr, dg, db);
    }
    assert.equal(maxErr, 0, 'adaptive palette must reproduce <=256 colormap colors exactly');

    // Fixed global palette path must use nearest stops (r=42 -> 51, r=214 -> 204) and preserve low-chroma hues
    const probe = makeRgbaFrame(3, 1, (x) => {
      if (x === 0) return [42, 0, 0, 255];
      if (x === 1) return [214, 0, 0, 255];
      return [20, 20, 30, 255];
    });
    const fixedGif = encodeAnimatedGif89a(3, 1, [{ rgba: probe, delayMs: 40 }], { adaptivePalette: false });
    const fixedDecoded = decodeFirstGifFrameRgb(fixedGif);
    assert.equal(fixedDecoded.rgb[0], 51, 'r=42 must quantize to nearest stop 51, not 0');
    assert.equal(fixedDecoded.rgb[3], 204, 'r=214 must quantize to nearest stop 204, not 255');
    assert.ok(
      fixedDecoded.rgb[8] > fixedDecoded.rgb[6],
      'low-chroma rgb(20,20,30) must retain blue hue rather than snapping to neutral gray',
    );
  });

  it('rejects invalid GIF dimensions and truncated RGBA buffers', () => {
    const okBuf = new Uint8ClampedArray(4 * 4 * 4);
    assert.throws(() => encodeAnimatedGif89a(0, 4, [{ rgba: okBuf, delayMs: 40 }]), RangeError);
    assert.throws(() => encodeAnimatedGif89a(-2, 4, [{ rgba: okBuf, delayMs: 40 }]), RangeError);
    assert.throws(() => encodeAnimatedGif89a(4, 1.5, [{ rgba: okBuf, delayMs: 40 }]), RangeError);
    assert.throws(() => encodeAnimatedGif89a(65536, 1, []), RangeError);
    assert.throws(
      () => encodeAnimatedGif89a(4, 4, [{ rgba: new Uint8ClampedArray(4 * 4 * 4 - 1), delayMs: 40 }]),
      RangeError,
    );
  });

  it('sets ZIP UTF-8 flag bit 11 (0x0800), rejects path traversal, and enforces overflow limits', () => {
    const name = 'évol_frame_001.png';
    const data = new Uint8Array([1, 2, 3, 4]);
    const zip = buildZipArchive([{ name, data }]);
    const dv = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    // Local file header general purpose bit flag (offset 6) must have bit 11 (0x0800) set
    assert.equal(dv.getUint16(6, true) & 0x0800, 0x0800);
    // Central directory header general purpose bit flag (offset + 8) must have bit 11 (0x0800) set
    const cdOffset = dv.getUint32(zip.length - 6, true);
    assert.equal(dv.getUint16(cdOffset + 8, true) & 0x0800, 0x0800);

    // Path traversal / absolute path / drive prefix rejection
    for (const badName of ['../evil.png', 'frames/../../evil.png', '/etc/passwd', 'C:\\foo.png', 'a\0b', '']) {
      assert.throws(() => buildZipArchive([{ name: badName, data }]), /Unsafe|Invalid/);
    }

    // Entry count overflow (> 65535) and size/offset overflow checks
    const tooMany = Array.from({ length: MAX_ZIP_ENTRIES + 1 }, (_, i) => ({
      name: `f_${i}.bin`,
      data: new Uint8Array(0),
    }));
    assert.throws(() => buildZipArchive(tooMany), RangeError);
    assert.throws(() => buildZipArchive([{ name: 'big.bin', data: new Uint8Array(64) }], 50), RangeError);
  });
});
