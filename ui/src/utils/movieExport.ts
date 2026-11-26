/**
 * Zero-dependency pure-TypeScript Animated GIF89a encoder (256-color Global Color Table +
 * variable-width LZW compression) and Store-mode ZIP builder for crisp PNG frame bundles.
 */

const GIF89A_HEADER = [0x47, 0x49, 0x46, 0x38, 0x39, 0x61]; // "GIF89a"

/**
 * Build a balanced 256-color Global Color Table:
 * - Indices 0..215: 6x6x6 uniform RGB cube (0, 51, 102, 153, 204, 255)
 * - Indices 216..255: 40-step fine neutral grayscale ramp for crisp HUD text & dark backgrounds
 */
function buildGlobalPalette256(): Uint8Array {
  const pal = new Uint8Array(256 * 3);
  let idx = 0;
  for (let r = 0; r < 6; r++) {
    for (let g = 0; g < 6; g++) {
      for (let b = 0; b < 6; b++) {
        pal[idx * 3] = Math.round((r * 255) / 5);
        pal[idx * 3 + 1] = Math.round((g * 255) / 5);
        pal[idx * 3 + 2] = Math.round((b * 255) / 5);
        idx++;
      }
    }
  }
  for (let i = 0; i < 40; i++) {
    const v = Math.round(((i + 0.5) * 255) / 40);
    pal[idx * 3] = v;
    pal[idx * 3 + 1] = v;
    pal[idx * 3 + 2] = v;
    idx++;
  }
  return pal;
}

/**
 * Quantize an RGBA ImageData buffer into 8-bit indices matching `buildGlobalPalette256()`.
 * Near-neutral pixels snap to the 40-level grayscale ramp for clean typography & borders.
 */
function quantizeRgbaToPalette(rgba: Uint8ClampedArray, width: number, height: number): Uint8Array {
  const n = width * height;
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const r = rgba[o];
    const g = rgba[o + 1];
    const b = rgba[o + 2];
    const maxC = r > g ? (r > b ? r : b) : g > b ? g : b;
    const minC = r < g ? (r < b ? r : b) : g < b ? g : b;
    if (maxC - minC <= 10) {
      // Near-neutral grayscale -> fine 40-step ramp at 216..255
      const lum = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
      const gi = Math.min(39, Math.max(0, Math.floor((lum * 40) / 256)));
      out[i] = 216 + gi;
    } else {
      const ri = Math.min(5, Math.floor((r * 6) / 256));
      const gi = Math.min(5, Math.floor((g * 6) / 256));
      const bi = Math.min(5, Math.floor((b * 6) / 256));
      out[i] = ri * 36 + gi * 6 + bi;
    }
  }
  return out;
}

/**
 * Standards-compliant GIF LZW encoder (minCodeSize = 8, clear = 256, eoi = 257, max = 4096)
 * emitting length-prefixed sub-blocks terminated by 0x00.
 */
function lzwEncodeSubBlocks(indices: Uint8Array): Uint8Array {
  const minCodeSize = 8;
  const clearCode = 1 << minCodeSize; // 256
  const eoiCode = clearCode + 1; // 257
  const maxTableSize = 4096;

  // Flat hash-like open-addressed table for (prefix << 8 | suffix) -> code
  const HASH_SIZE = 8192;
  const HASH_MASK = HASH_SIZE - 1;
  const keys = new Int32Array(HASH_SIZE).fill(-1);
  const vals = new Int16Array(HASH_SIZE);

  const bytesOut: number[] = [];
  let bitBuf = 0;
  let bitCount = 0;
  let subBlock: number[] = [];

  const flushSubBlock = (): void => {
    if (subBlock.length === 0) return;
    bytesOut.push(subBlock.length);
    for (let i = 0; i < subBlock.length; i++) bytesOut.push(subBlock[i]);
    subBlock = [];
  };

  const emitCode = (code: number, codeSize: number): void => {
    bitBuf |= code << bitCount;
    bitCount += codeSize;
    while (bitCount >= 8) {
      subBlock.push(bitBuf & 0xff);
      if (subBlock.length === 255) flushSubBlock();
      bitBuf >>= 8;
      bitCount -= 8;
    }
  };

  let codeSize = minCodeSize + 1;
  let nextCode = eoiCode + 1;
  const resetTable = (): void => {
    keys.fill(-1);
    codeSize = minCodeSize + 1;
    nextCode = eoiCode + 1;
  };

  emitCode(clearCode, codeSize);

  if (indices.length > 0) {
    let prefix = indices[0];
    for (let i = 1; i < indices.length; i++) {
      const k = indices[i];
      const composite = (prefix << 8) | k;
      let slot = ((composite * 2654435761) >>> 19) & HASH_MASK;
      let found = -1;
      while (keys[slot] !== -1) {
        if (keys[slot] === composite) {
          found = vals[slot];
          break;
        }
        slot = (slot + 1) & HASH_MASK;
      }

      if (found !== -1) {
        prefix = found;
      } else {
        emitCode(prefix, codeSize);
        if (nextCode < maxTableSize) {
          keys[slot] = composite;
          vals[slot] = nextCode;
          nextCode++;
          if (nextCode > (1 << codeSize) && codeSize < 12) {
            codeSize++;
          }
        } else {
          emitCode(clearCode, codeSize);
          resetTable();
        }
        prefix = k;
      }
    }
    emitCode(prefix, codeSize);
  }

  emitCode(eoiCode, codeSize);
  if (bitCount > 0) {
    subBlock.push(bitBuf & 0xff);
  }
  flushSubBlock();
  bytesOut.push(0x00); // Block terminator

  return new Uint8Array(bytesOut);
}

function pushU16LE(out: number[], v: number): void {
  out.push(v & 0xff, (v >> 8) & 0xff);
}

export interface GifFrameInput {
  rgba: Uint8ClampedArray;
  delayMs: number;
}

/**
 * Encode a sequence of RGBA frames into a valid looping Animated GIF89a byte array.
 */
export function encodeAnimatedGif89a(
  width: number,
  height: number,
  frames: GifFrameInput[],
): Uint8Array {
  const palette = buildGlobalPalette256();
  const chunks: Uint8Array[] = [];

  // 1. Header ("GIF89a") + Logical Screen Descriptor (7 bytes)
  const header: number[] = [...GIF89A_HEADER];
  pushU16LE(header, width);
  pushU16LE(header, height);
  // Packed field: Global Color Table = 1, Color Res = 7 (8-bit), Sort = 0, Size = 7 (256 colors) -> 0xF7
  header.push(0xf7, 0x00, 0x00);
  chunks.push(new Uint8Array(header));

  // 2. Global Color Table (768 bytes)
  chunks.push(palette);

  // 3. NETSCAPE2.0 Application Extension for infinite looping
  chunks.push(
    new Uint8Array([
      0x21, 0xff, 0x0b,
      0x4e, 0x45, 0x54, 0x53, 0x43, 0x41, 0x50, 0x45, 0x32, 0x2e, 0x30,
      0x03, 0x01, 0x00, 0x00, 0x00,
    ]),
  );

  // 4. Per-frame Graphic Control Extension + Image Descriptor + LZW stream
  for (const frame of frames) {
    const delayCs = Math.max(2, Math.min(65535, Math.round(frame.delayMs / 10)));
    const gce = [0x21, 0xf9, 0x04, 0x04, delayCs & 0xff, (delayCs >> 8) & 0xff, 0x00, 0x00];
    chunks.push(new Uint8Array(gce));

    const imgDesc: number[] = [0x2c];
    pushU16LE(imgDesc, 0);
    pushU16LE(imgDesc, 0);
    pushU16LE(imgDesc, width);
    pushU16LE(imgDesc, height);
    imgDesc.push(0x00); // No local color table, non-interlaced
    imgDesc.push(0x08); // LZW minimum code size = 8
    chunks.push(new Uint8Array(imgDesc));

    const indexed = quantizeRgbaToPalette(frame.rgba, width, height);
    chunks.push(lzwEncodeSubBlocks(indexed));
  }

  // 5. GIF Trailer
  chunks.push(new Uint8Array([0x3b]));

  let totalLen = 0;
  for (const c of chunks) totalLen += c.length;
  const merged = new Uint8Array(totalLen);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.length;
  }
  return merged;
}

// ================================================================================================
// Zero-Dependency Store-Mode ZIP Archive Builder (for crisp numbered PNG frame bundles)
// ================================================================================================

const CRC32_TABLE: Uint32Array = (() => {
  const tbl = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    tbl[i] = c >>> 0;
  }
  return tbl;
})();

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc = CRC32_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export interface ZipEntryInput {
  name: string;
  data: Uint8Array;
}

/**
 * Build a standard uncompressed (STORE) ZIP archive from named binary files (e.g. PNG frames).
 */
export function buildZipArchive(entries: ZipEntryInput[]): Uint8Array {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let localOffset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const crc = crc32(entry.data);
    const size = entry.data.length;

    const localHdr = new ArrayBuffer(30 + nameBytes.length);
    const lv = new DataView(localHdr);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0, true);
    lv.setUint16(8, 0, true); // STORE
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    new Uint8Array(localHdr, 30).set(nameBytes);

    localParts.push(new Uint8Array(localHdr), entry.data);

    const centralHdr = new ArrayBuffer(46 + nameBytes.length);
    const cv = new DataView(centralHdr);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0, true);
    cv.setUint16(10, 0, true); // STORE
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, localOffset, true);
    new Uint8Array(centralHdr, 46).set(nameBytes);

    centralParts.push(new Uint8Array(centralHdr));
    localOffset += 30 + nameBytes.length + size;
  }

  let centralSize = 0;
  for (const c of centralParts) centralSize += c.length;

  const eocd = new ArrayBuffer(22);
  const ev = new DataView(eocd);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, localOffset, true);
  ev.setUint16(20, 0, true);

  const totalLen = localOffset + centralSize + 22;
  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const p of localParts) {
    out.set(p, pos);
    pos += p.length;
  }
  for (const c of centralParts) {
    out.set(c, pos);
    pos += c.length;
  }
  out.set(new Uint8Array(eocd), pos);
  return out;
}

export function downloadBlob(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}
