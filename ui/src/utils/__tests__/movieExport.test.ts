import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { crc32 } from '../binaryExport';
import {
  buildZipArchive,
  downloadBlob,
  encodeAnimatedGif89a,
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
});
