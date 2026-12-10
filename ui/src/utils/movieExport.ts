/**
 * Zero-dependency pure-TypeScript Animated GIF89a encoder (256-color Global Color Table +
 * variable-width LZW compression) and Store-mode ZIP builder for crisp PNG frame bundles.
 */

import { crc32, downloadBlob } from './binaryExport';

export { downloadBlob };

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
 * Near-neutral pixels snap to the 40-level grayscale ramp for clean typography & borders,
 * while chromatic pixels round to the nearest 6x6x6 cube stops (midpoints 25.5, 76.5, ...).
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
    if (maxC - minC <= 2) {
      // Truly neutral grayscale -> fine 40-step ramp at 216..255
      const lum = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
      const gi = Math.min(39, Math.max(0, Math.round((lum * 40) / 255 - 0.5)));
      out[i] = 216 + gi;
    } else {
      const ri = Math.min(5, Math.max(0, Math.round((r * 5) / 255)));
      const gi = Math.min(5, Math.max(0, Math.round((g * 5) / 255)));
      const bi = Math.min(5, Math.max(0, Math.round((b * 5) / 255)));
      out[i] = ri * 36 + gi * 6 + bi;
    }
  }
  return out;
}

interface ColorBucket {
  r: number;
  g: number;
  b: number;
  sr: number;
  sg: number;
  sb: number;
  count: number;
}

interface ColorBox {
  buckets: ColorBucket[];
  rMin: number;
  rMax: number;
  gMin: number;
  gMax: number;
  bMin: number;
  bMax: number;
  totalCount: number;
}

function makeColorBox(buckets: ColorBucket[]): ColorBox {
  let rMin = 255;
  let rMax = 0;
  let gMin = 255;
  let gMax = 0;
  let bMin = 255;
  let bMax = 0;
  let totalCount = 0;
  for (let i = 0; i < buckets.length; i++) {
    const bk = buckets[i];
    if (bk.r < rMin) rMin = bk.r;
    if (bk.r > rMax) rMax = bk.r;
    if (bk.g < gMin) gMin = bk.g;
    if (bk.g > gMax) gMax = bk.g;
    if (bk.b < bMin) bMin = bk.b;
    if (bk.b > bMax) bMax = bk.b;
    totalCount += bk.count;
  }
  return { buckets, rMin, rMax, gMin, gMax, bMin, bMax, totalCount };
}

/**
 * Build a 256-color median-cut palette tailored to the provided RGBA frames.
 * Returns exact colors with 0 quantization error when <= 256 unique RGB colors exist.
 */
function buildAdaptivePalette256(
  width: number,
  height: number,
  frames: GifFrameInput[],
): { palette: Uint8Array; exactMap: Map<number, number> | null } {
  const n = width * height;
  const exactMap = new Map<number, number>();
  let exceededExact = false;
  for (let f = 0; f < frames.length && !exceededExact; f++) {
    const rgba = frames[f].rgba;
    for (let i = 0; i < n; i++) {
      const o = i * 4;
      const key = (rgba[o] << 16) | (rgba[o + 1] << 8) | rgba[o + 2];
      if (!exactMap.has(key)) {
        if (exactMap.size >= 256) {
          exceededExact = true;
          break;
        }
        exactMap.set(key, exactMap.size);
      }
    }
  }

  if (!exceededExact && exactMap.size > 0) {
    const palette = new Uint8Array(256 * 3);
    for (const [key, idx] of exactMap) {
      palette[idx * 3] = (key >>> 16) & 0xff;
      palette[idx * 3 + 1] = (key >>> 8) & 0xff;
      palette[idx * 3 + 2] = key & 0xff;
    }
    return { palette, exactMap };
  }

  // Sample into a 15-bit RGB555 histogram while preserving full 24-bit weighted centroids.
  const counts = new Uint32Array(32768);
  const sumR = new Float64Array(32768);
  const sumG = new Float64Array(32768);
  const sumB = new Float64Array(32768);
  const totalPixels = n * frames.length;
  const stride = Math.max(1, Math.floor(totalPixels / 131072));

  let globalIdx = 0;
  for (let f = 0; f < frames.length; f++) {
    const rgba = frames[f].rgba;
    for (let i = 0; i < n; i++, globalIdx++) {
      if (globalIdx % stride !== 0) continue;
      const o = i * 4;
      const r = rgba[o];
      const g = rgba[o + 1];
      const b = rgba[o + 2];
      const k15 = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
      counts[k15]++;
      sumR[k15] += r;
      sumG[k15] += g;
      sumB[k15] += b;
    }
  }

  const buckets: ColorBucket[] = [];
  for (let k = 0; k < 32768; k++) {
    const c = counts[k];
    if (c === 0) continue;
    buckets.push({
      r: Math.round(sumR[k] / c),
      g: Math.round(sumG[k] / c),
      b: Math.round(sumB[k] / c),
      sr: sumR[k],
      sg: sumG[k],
      sb: sumB[k],
      count: c,
    });
  }

  if (buckets.length === 0) {
    return { palette: buildGlobalPalette256(), exactMap: null };
  }

  const boxes: ColorBox[] = [makeColorBox(buckets)];
  while (boxes.length < 256) {
    let bestIdx = -1;
    let bestScore = -1;
    for (let i = 0; i < boxes.length; i++) {
      const bx = boxes[i];
      if (bx.buckets.length < 2) continue;
      const span = Math.max(bx.rMax - bx.rMin, bx.gMax - bx.gMin, bx.bMax - bx.bMin);
      const score = span * Math.log2(bx.totalCount + 1);
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
    if (bestIdx === -1) break;

    const target = boxes[bestIdx];
    const rSpan = target.rMax - target.rMin;
    const gSpan = target.gMax - target.gMin;
    const bSpan = target.bMax - target.bMin;
    if (rSpan >= gSpan && rSpan >= bSpan) {
      target.buckets.sort((a, b) => a.r - b.r);
    } else if (gSpan >= rSpan && gSpan >= bSpan) {
      target.buckets.sort((a, b) => a.g - b.g);
    } else {
      target.buckets.sort((a, b) => a.b - b.b);
    }

    const half = target.totalCount / 2;
    let acc = 0;
    let split = 1;
    for (let i = 0; i < target.buckets.length - 1; i++) {
      acc += target.buckets[i].count;
      split = i + 1;
      if (acc >= half) break;
    }

    const left = makeColorBox(target.buckets.slice(0, split));
    const right = makeColorBox(target.buckets.slice(split));
    boxes.splice(bestIdx, 1, left, right);
  }

  const palette = new Uint8Array(256 * 3);
  for (let i = 0; i < boxes.length && i < 256; i++) {
    const bx = boxes[i];
    let sr = 0;
    let sg = 0;
    let sb = 0;
    let cnt = 0;
    for (let j = 0; j < bx.buckets.length; j++) {
      sr += bx.buckets[j].sr;
      sg += bx.buckets[j].sg;
      sb += bx.buckets[j].sb;
      cnt += bx.buckets[j].count;
    }
    palette[i * 3] = Math.min(255, Math.max(0, Math.round(sr / cnt)));
    palette[i * 3 + 1] = Math.min(255, Math.max(0, Math.round(sg / cnt)));
    palette[i * 3 + 2] = Math.min(255, Math.max(0, Math.round(sb / cnt)));
  }
  return { palette, exactMap: null };
}

function quantizeToAdaptivePalette(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  palette: Uint8Array,
  paletteSize: number,
  exactMap: Map<number, number> | null,
  dither: boolean,
): Uint8Array {
  const n = width * height;
  const out = new Uint8Array(n);
  if (exactMap) {
    for (let i = 0; i < n; i++) {
      const o = i * 4;
      const key = (rgba[o] << 16) | (rgba[o + 1] << 8) | rgba[o + 2];
      out[i] = exactMap.get(key) ?? 0;
    }
    return out;
  }

  const cache = new Map<number, number>();
  const nearest = (r: number, g: number, b: number): number => {
    const key = (r << 16) | (g << 8) | b;
    const hit = cache.get(key);
    if (hit !== undefined) return hit;
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let p = 0; p < paletteSize; p++) {
      const po = p * 3;
      const dr = r - palette[po];
      const dg = g - palette[po + 1];
      const db = b - palette[po + 2];
      const d = dr * dr + dg * dg + db * db;
      if (d < bestDist) {
        bestDist = d;
        bestIdx = p;
        if (d === 0) break;
      }
    }
    if (cache.size >= 16384) cache.clear();
    cache.set(key, bestIdx);
    return bestIdx;
  };

  if (!dither) {
    for (let i = 0; i < n; i++) {
      const o = i * 4;
      out[i] = nearest(rgba[o], rgba[o + 1], rgba[o + 2]);
    }
    return out;
  }

  // Floyd-Steinberg dithering in working float buffer
  const work = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const w = i * 3;
    work[w] = rgba[o];
    work[w + 1] = rgba[o + 1];
    work[w + 2] = rgba[o + 2];
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const w = idx * 3;
      const r = Math.min(255, Math.max(0, Math.round(work[w])));
      const g = Math.min(255, Math.max(0, Math.round(work[w + 1])));
      const b = Math.min(255, Math.max(0, Math.round(work[w + 2])));
      const pi = nearest(r, g, b);
      out[idx] = pi;
      const po = pi * 3;
      const er = r - palette[po];
      const eg = g - palette[po + 1];
      const eb = b - palette[po + 2];
      const diffuse = (nx: number, ny: number, weight: number) => {
        if (nx < 0 || nx >= width || ny >= height) return;
        const nw = (ny * width + nx) * 3;
        work[nw] += er * weight;
        work[nw + 1] += eg * weight;
        work[nw + 2] += eb * weight;
      };
      diffuse(x + 1, y, 7 / 16);
      diffuse(x - 1, y + 1, 3 / 16);
      diffuse(x, y + 1, 5 / 16);
      diffuse(x + 1, y + 1, 1 / 16);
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

export interface GifEncodeOptions {
  /** Use a 256-color median-cut adaptive palette derived from frames (default: true). */
  adaptivePalette?: boolean;
  /** Apply Floyd-Steinberg dithering during quantization (default: false). */
  dither?: boolean;
}

/**
 * Encode a sequence of RGBA frames into a valid looping Animated GIF89a byte array.
 */
export function encodeAnimatedGif89a(
  width: number,
  height: number,
  frames: GifFrameInput[],
  options: GifEncodeOptions = {},
): Uint8Array {
  if (!Number.isInteger(width) || width < 1 || width > 65535) {
    throw new RangeError(`GIF width must be an integer in 1..65535 (got ${width})`);
  }
  if (!Number.isInteger(height) || height < 1 || height > 65535) {
    throw new RangeError(`GIF height must be an integer in 1..65535 (got ${height})`);
  }
  const minRgbaLen = width * height * 4;
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    if (!f || !f.rgba || f.rgba.length < minRgbaLen) {
      throw new RangeError(
        `GIF frame ${i} RGBA buffer too short: expected >= ${minRgbaLen}, got ${f?.rgba?.length ?? 0}`,
      );
    }
  }

  const useAdaptive = options.adaptivePalette !== false && frames.length > 0;
  const dither = options.dither === true;
  const adaptive = useAdaptive ? buildAdaptivePalette256(width, height, frames) : null;
  const palette = adaptive ? adaptive.palette : buildGlobalPalette256();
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
    const rawDelay = Number.isFinite(frame.delayMs) ? frame.delayMs : 100;
    const delayCs = Math.max(2, Math.min(65535, Math.round(rawDelay / 10)));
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

    const indexed = adaptive
      ? quantizeToAdaptivePalette(frame.rgba, width, height, palette, 256, adaptive.exactMap, dither)
      : quantizeRgbaToPalette(frame.rgba, width, height);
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

export interface ZipEntryInput {
  name: string;
  data: Uint8Array;
}

const ZIP_UTF8_FLAG = 0x0800;
export const MAX_ZIP_ENTRIES = 0xffff;
export const MAX_ZIP_ARCHIVE_BYTES = 0xffffffff;

function sanitizeZipEntryName(rawName: string): string {
  if (typeof rawName !== 'string' || rawName.length === 0 || rawName.includes('\0')) {
    throw new Error('Invalid ZIP entry name');
  }
  if (rawName.startsWith('/') || rawName.startsWith('\\')) {
    throw new Error(`Unsafe absolute ZIP entry path: ${rawName}`);
  }
  const normalized = rawName.replace(/\\/g, '/');
  if (/^[A-Za-z]:/.test(normalized)) {
    throw new Error(`Unsafe drive prefix in ZIP entry path: ${rawName}`);
  }
  const parts = normalized.split('/');
  if (parts.some((p) => p === '' || p === '.' || p === '..')) {
    throw new Error(`Unsafe ZIP entry path segment: ${rawName}`);
  }
  return parts.join('/');
}

/**
 * Build a standard uncompressed (STORE) ZIP archive from named binary files (e.g. PNG frames).
 */
export function buildZipArchive(
  entries: ZipEntryInput[],
  maxArchiveBytes: number = MAX_ZIP_ARCHIVE_BYTES,
): Uint8Array {
  if (entries.length > MAX_ZIP_ENTRIES) {
    throw new RangeError(`ZIP entry count ${entries.length} exceeds 16-bit limit (${MAX_ZIP_ENTRIES})`);
  }
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let localOffset = 0;

  for (const entry of entries) {
    const safeName = sanitizeZipEntryName(entry.name);
    const nameBytes = encoder.encode(safeName);
    if (nameBytes.length > 0xffff) {
      throw new RangeError(`ZIP entry name exceeds 65535 UTF-8 bytes: ${safeName}`);
    }
    const size = entry.data.length;
    if (size > 0xffffffff) {
      throw new RangeError(`ZIP entry ${safeName} exceeds 4 GiB limit`);
    }
    const nextOffset = localOffset + 30 + nameBytes.length + size;
    if (localOffset > maxArchiveBytes || nextOffset > maxArchiveBytes) {
      throw new RangeError(`ZIP archive exceeds 32-bit offset limit (${maxArchiveBytes} bytes)`);
    }
    const crc = crc32(entry.data);

    const localHdr = new ArrayBuffer(30 + nameBytes.length);
    const lv = new DataView(localHdr);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, ZIP_UTF8_FLAG, true);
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
    cv.setUint16(8, ZIP_UTF8_FLAG, true);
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
    localOffset = nextOffset;
  }

  let centralSize = 0;
  for (const c of centralParts) centralSize += c.length;
  const totalLen = localOffset + centralSize + 22;
  if (centralSize > maxArchiveBytes || totalLen > maxArchiveBytes) {
    throw new RangeError(`ZIP archive total size ${totalLen} exceeds 32-bit limit (${maxArchiveBytes} bytes)`);
  }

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
