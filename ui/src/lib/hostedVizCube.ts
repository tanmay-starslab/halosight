/**
 * 2D Maps from the selected catalog object's own hosted viz pack (`tng50-viz/2` manifest, the same
 * pack the 3D View loads), and the projection of its hosted sightline (catalog `p0`/`p1`) onto them.
 *
 * Manifest contract (manifest_v2.json `encoding`, `frame`, `order`):
 * - cube bytes are log10-u8: q = 0 empty (no gas deposited), q >= 1 -> log10 v = vmin + (q - 1)(vmax - vmin)/254,
 *   q = 1 also encodes v < 10^vmin;
 * - index = i + n (j + n k), voxel centre = -half_kpc + (i + 0.5) voxel_kpc, axes (x_d, y_d, z_d) of the disk frame;
 * - d = R (x_box_kpc - center_kpc) with R = `frame.rows`. Catalog `p0`/`p1` are halo-centred box-frame kpc
 *   (a face-on ray runs along `galaxy.Lhat`), so they are rotated by R before projection.
 */
import {
  formatPhysicalLength,
  getPhysicalRayBounds,
  toServerAssetUrl,
  unitToKpcFactor,
  type HostedSightlineEntry,
} from '../api/coreClient';
import { ionCubeModel } from './ionCubeModel';
import { moveRay, rayAngles, rayFromAngles, type RayAngles } from './movedRay';
import type { CosmicObject, VolumeCube } from '../types';
import type { Map2DAxisId, ProjectedRay2D } from './fitsWorkspaceSync';

type Vec3 = [number, number, number];

export interface HostedVizManifest {
  schema: string;
  galaxy?: {
    sim?: string;
    snapshot?: number;
    redshift?: number;
    subhalo_id?: string | number;
    R200c_kpc?: number;
    [key: string]: unknown;
  };
  encoding?: {
    type?: string;
    empty?: number;
    q_min?: number;
    q_max?: number;
    [key: string]: unknown;
  };
  order?: string;
  frame?: { rows?: Vec3[] };
  levels: Record<string, { half_kpc: number; n: number; voxel_kpc: number }>;
  gas: {
    levels: string[];
    fields: Record<
      string,
      {
        encoding?: string;
        kind?: string;
        /** Optional dataset root (absolute, trailing slash) holding this field's cube files; default is `obj.vizBaseUrl`. */
        base_url?: string;
        vmin?: number;
        vmax?: number;
        cubes: Record<
          string,
          { vmin: number; vmax: number; raw_bytes: number; raw_sha256?: string; gz?: { path: string }; webp?: { paths: string[] } }
        >;
      }
    >;
  };
}

type Rows = [Vec3, Vec3, Vec3];

export interface HostedGasLevelInfo {
  levelKey: string;
  lodIndex: number;
  halfKpc: number;
  n: number;
  voxelKpc: number;
}

/** Disk-frame rotation of every cube returned by `fetchHostedGasCube` (rows of R in d = R (x - c)). */
export const hostedCubeFrame = new WeakMap<VolumeCube, Rows>();

/** Manifest level key (e.g. 'L0'..'L4') of every cube returned by `fetchHostedGasCube`. */
export const hostedCubeLevelKey = new WeakMap<VolumeCube, string>();

export function hasHostedVizPack(obj: CosmicObject): boolean {
  return !obj.hdf5Path && !obj.id.startsWith('native-') && Boolean(obj.vizBaseUrl && obj.vizManifestUrl);
}

/** Decode log10-u8 bytes into the normalised form `computeVolumeProjection2D` expects with range [vmin, vmax]:
 * minVal + data (maxVal - minVal) = log10 v; empty voxels are NaN and add nothing to a column. */
export function decodeLog10U8(raw: Uint8Array): Float32Array<ArrayBuffer> {
  if (raw.length > MAX_HOSTED_VIZ_GUNZIP_BYTES) {
    throw new Error(`hosted cube payload (${raw.length} bytes) exceeds limit (${MAX_HOSTED_VIZ_GUNZIP_BYTES} bytes)`);
  }
  const out = new Float32Array(raw.length);
  for (let i = 0; i < raw.length; i++) {
    const q = raw[i];
    out[i] = q === 0 ? Number.NaN : (q - 1) / 254;
  }
  return out;
}

export const MAX_HOSTED_VIZ_DIM = 512;
export const MAX_HOSTED_VIZ_GUNZIP_BYTES = 128 * 1024 * 1024;
export const MAX_HOSTED_VIZ_MANIFEST_BYTES = 16 * 1024 * 1024;

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const X_FASTEST_ORDER_RE = /^x-fastest(?:[:\s]|$)/;

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const hasOwn = (obj: object, key: string): boolean => Object.prototype.hasOwnProperty.call(obj, key);

function hasValidCubicLevelShape(level: Record<string, unknown>, n: number): boolean {
  for (const key of ['nx', 'ny', 'nz'] as const) {
    if (level[key] !== undefined && (!Number.isInteger(level[key]) || level[key] !== n)) {
      return false;
    }
  }
  if (level.shape !== undefined) {
    if (
      !Array.isArray(level.shape) ||
      level.shape.length !== 3 ||
      !level.shape.every((d) => Number.isInteger(d) && d === n)
    ) {
      return false;
    }
  }
  return true;
}

function isSafeRelativeAssetPath(path: unknown, allowQueryOrFragment: boolean): path is string {
  if (typeof path !== 'string' || path.length === 0) return false;
  if (/\.\.|%2e|%5c|\\/i.test(path) || path.startsWith('/') || path.includes(':')) return false;
  if (!allowQueryOrFragment && /[?#]/.test(path)) return false;
  return true;
}

const manifestCache = new Map<string, Promise<HostedVizManifest>>();
const resolvedManifestCache = new Map<string, HostedVizManifest>();

export function clearHostedVizManifestCache(): void {
  manifestCache.clear();
  resolvedManifestCache.clear();
}

/**
 * Axis-to-velocity-cube mapping matching `ProjectionCamera::from_view_name` (`right × up = +los`):
 * - `xy`: `los = +z` -> `+vz`, `sigvz`
 * - `xz`: `los = -y` -> `-vy`, `sigvy`
 * - `yz`: `los = +x` -> `+vx`, `sigvx`
 */
export function hostedAxisVelocityFields(axis: Map2DAxisId): {
  velKey: 'vx' | 'vy' | 'vz';
  sigKey: 'sigvx' | 'sigvy' | 'sigvz';
  sign: 1 | -1;
} {
  if (axis === 'xz') return { velKey: 'vy', sigKey: 'sigvy', sign: -1 };
  if (axis === 'yz') return { velKey: 'vx', sigKey: 'sigvx', sign: 1 };
  return { velKey: 'vz', sigKey: 'sigvz', sign: 1 };
}

function manifestHasAllFields(m: HostedVizManifest, fieldKeys: readonly string[]): boolean {
  for (const fk of fieldKeys) {
    if (typeof fk !== 'string' || !hasOwn(m.gas.fields, fk)) return false;
    const entry = m.gas.fields[fk];
    if (!isPlainObject(entry) || !isPlainObject(entry.cubes)) return false;
    const hasCube = m.gas.levels.some((lk) => {
      if (typeof lk !== 'string' || !hasOwn(m.levels, lk) || !hasOwn(entry.cubes, lk)) return false;
      const lvl = m.levels[lk];
      const spec = entry.cubes[lk];
      return Boolean(
        isPlainObject(lvl) &&
          isPlainObject(spec) &&
          ((typeof spec.gz?.path === 'string' && spec.gz.path.length > 0) ||
            (Array.isArray(spec.webp?.paths) && spec.webp.paths.length > 0)),
      );
    });
    if (!hasCube) return false;
  }
  return true;
}

/** Synchronous check against the already-loaded manifest cache (returns false if not loaded yet). */
export function peekHostedManifestHasFields(obj: CosmicObject, fieldKeys: readonly string[]): boolean {
  if (!hasHostedVizPack(obj) || !obj.vizManifestUrl) return false;
  const m = resolvedManifestCache.get(obj.vizManifestUrl);
  if (!m) return false;
  return manifestHasAllFields(m, fieldKeys);
}

/** Check whether `obj`'s hosted `manifest_v2.json` lists usable cubes for all `fieldKeys`. */
export async function hasHostedManifestFields(
  obj: CosmicObject,
  fieldKeys: readonly string[],
  signal: AbortSignal,
): Promise<boolean> {
  if (!hasHostedVizPack(obj) || !obj.vizManifestUrl) return false;
  try {
    const m = await loadManifest(obj.vizManifestUrl, signal);
    validateHostedManifestGalaxy(m, obj);
    return manifestHasAllFields(m, fieldKeys);
  } catch {
    return false;
  }
}

/** Ion model of `obj`'s hosted cubes of `field`, as its manifest records it; '' for a gas field. */
export async function hostedIonModel(obj: CosmicObject, field: string, signal: AbortSignal): Promise<string> {
  return obj.vizManifestUrl ? ionCubeModel(await loadManifest(obj.vizManifestUrl, signal), field) : '';
}

function loadManifest(url: string, signal: AbortSignal): Promise<HostedVizManifest> {
  if (signal.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));
  let task = manifestCache.get(url);
  if (!task) {
    task = (async () => {
      const res = await fetch(toServerAssetUrl(url), { signal });
      if (!res.ok) throw new Error(`manifest HTTP ${res.status}`);
      const bytes = await readResponseBytesBounded(res, MAX_HOSTED_VIZ_MANIFEST_BYTES);
      let parsed: unknown;
      try {
        parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      } catch {
        throw new Error('hosted viz manifest is not valid JSON');
      }
      if (!isPlainObject(parsed)) {
        throw new Error('hosted viz manifest root must be an object');
      }
      const m = parsed as unknown as HostedVizManifest;
      if (m.schema !== 'tng50-viz/2') {
        throw new Error(`unsupported hosted viz manifest schema: ${String(m.schema ?? 'missing')}`);
      }
      if (m.encoding !== undefined) {
        if (!isPlainObject(m.encoding) || m.encoding.type !== 'log10-u8') {
          const encType = isPlainObject(m.encoding) ? m.encoding.type : undefined;
          throw new Error(`unsupported hosted viz manifest encoding: ${String(encType ?? 'missing')}`);
        }
        if (
          (m.encoding.empty !== undefined && m.encoding.empty !== 0) ||
          (m.encoding.q_min !== undefined && m.encoding.q_min !== 1) ||
          (m.encoding.q_max !== undefined && m.encoding.q_max !== 255)
        ) {
          throw new Error('unsupported hosted viz manifest log10-u8 quantization parameters');
        }
      }
      if (m.order !== undefined && (typeof m.order !== 'string' || !X_FASTEST_ORDER_RE.test(m.order.trim()))) {
        throw new Error(`unsupported hosted viz manifest voxel order: ${String(m.order)}`);
      }
      if (
        !isPlainObject(m.gas) ||
        !isPlainObject(m.gas.fields) ||
        !Array.isArray(m.gas.levels) ||
        !m.gas.levels.every((lk) => typeof lk === 'string') ||
        !isPlainObject(m.levels)
      ) {
        throw new Error('manifest has no gas cubes');
      }
      resolvedManifestCache.set(url, m);
      return m;
    })();
    task.catch(() => manifestCache.delete(url));
    manifestCache.set(url, task);
  }
  return new Promise<HostedVizManifest>((resolve, reject) => {
    const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });
    task!.then(
      (val) => {
        signal.removeEventListener('abort', onAbort);
        resolve(val);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

export async function gunzipIfNeeded(
  buf: Uint8Array<ArrayBuffer>,
  maxBytes: number = MAX_HOSTED_VIZ_GUNZIP_BYTES,
): Promise<Uint8Array<ArrayBuffer>> {
  if (!Number.isFinite(maxBytes) || Math.floor(maxBytes) < 1) {
    throw new Error(`Invalid gzip byte limit (${maxBytes})`);
  }
  const cap = Math.floor(maxBytes);
  // The proxy may already have removed the gzip layer (Content-Encoding), so test the magic bytes.
  if (buf.length < 2 || buf[0] !== 0x1f || buf[1] !== 0x8b) {
    if (buf.length > cap) {
      throw new Error(`Payload exceeds limit (${cap} bytes)`);
    }
    return buf;
  }
  if (buf.length < 18) {
    throw new Error(`Truncated gzip payload (${buf.length} bytes)`);
  }
  if (buf[2] !== 0x08) {
    throw new Error(`Unsupported gzip compression method (0x${buf[2].toString(16).padStart(2, '0')})`);
  }
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('Gzip decompression is unavailable in this browser runtime');
  }
  const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > cap) {
        await reader.cancel().catch(() => {});
        throw new Error(`Decompressed gzip payload exceeds limit (${cap} bytes)`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(new ArrayBuffer(total));
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * Gas WebP atlas (manifest `formats.webp`: ceil(n / 64) parts of 16 x 4 slices, R = G = B = q) to raw x-fastest bytes.
 * `parts` are RGBA pixel arrays of (16 n) x (4 n); part p holds slices k = 64 p + s at x = (s % 16) n, y = floor(s / 16) n.
 */
export function gasAtlasToRaw(parts: ArrayLike<number>[], n: number): Uint8Array<ArrayBuffer> {
  if (!Number.isInteger(n) || n < 1 || n > MAX_HOSTED_VIZ_DIM) {
    throw new Error(`invalid WebP atlas dimension n=${n}`);
  }
  const expectedParts = Math.ceil(n / 64);
  const W = 16 * n;
  const H = 4 * n;
  const expectedPartLen = W * H * 4;
  if (!Array.isArray(parts) || parts.length !== expectedParts) {
    throw new Error('bad WebP atlas parts');
  }
  const isByteArray: boolean[] = [];
  for (let p = 0; p < expectedParts; p++) {
    const part = hasOwn(parts, String(p)) ? parts[p] : undefined;
    if (!part || part.length !== expectedPartLen) {
      throw new Error('bad WebP atlas parts');
    }
    isByteArray.push(part instanceof Uint8Array || part instanceof Uint8ClampedArray);
  }
  const out = new Uint8Array(n * n * n);
  for (let k = 0; k < n; k++) {
    const partIdx = k >> 6;
    const P = parts[partIdx];
    const trustedBytes = isByteArray[partIdx];
    const s = k & 63;
    const x0 = (s & 15) * n;
    const y0 = (s >> 4) * n;
    for (let j = 0; j < n; j++) {
      let src = ((y0 + j) * W + x0) * 4;
      const dst = n * (j + n * k);
      if (trustedBytes) {
        for (let i = 0; i < n; i++, src += 4) out[dst + i] = P[src];
      } else {
        for (let i = 0; i < n; i++, src += 4) {
          const v = P[src];
          if (!Number.isInteger(v) || v < 0 || v > 255) {
            throw new Error(`invalid WebP atlas voxel value ${String(v)} at slice ${k}`);
          }
          out[dst + i] = v;
        }
      }
    }
  }
  return out;
}

async function webpPixels(
  blob: Blob,
  expectedWidth?: number,
  expectedHeight?: number,
): Promise<Uint8ClampedArray> {
  const bmp = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  try {
    if (
      !Number.isInteger(bmp.width) ||
      !Number.isInteger(bmp.height) ||
      bmp.width < 1 ||
      bmp.height < 1 ||
      bmp.width > 16 * MAX_HOSTED_VIZ_DIM ||
      bmp.height > 4 * MAX_HOSTED_VIZ_DIM
    ) {
      throw new Error(`invalid WebP atlas bitmap dimensions ${bmp.width}x${bmp.height}`);
    }
    if (
      expectedWidth !== undefined &&
      expectedHeight !== undefined &&
      (bmp.width !== expectedWidth || bmp.height !== expectedHeight)
    ) {
      throw new Error(
        `WebP atlas bitmap dimensions ${bmp.width}x${bmp.height} != expected ${expectedWidth}x${expectedHeight}`,
      );
    }
    if (typeof OffscreenCanvas !== 'undefined') {
      const cv = new OffscreenCanvas(bmp.width, bmp.height);
      const g = cv.getContext('2d', { willReadFrequently: true });
      if (!g) throw new Error('no 2d context for WebP decode');
      g.drawImage(bmp, 0, 0);
      return g.getImageData(0, 0, cv.width, cv.height).data;
    }
    if (typeof document !== 'undefined') {
      const cv = document.createElement('canvas');
      cv.width = bmp.width;
      cv.height = bmp.height;
      const g = cv.getContext('2d', { willReadFrequently: true });
      if (!g) throw new Error('no 2d context for WebP decode');
      g.drawImage(bmp, 0, 0);
      return g.getImageData(0, 0, cv.width, cv.height).data;
    }
    throw new Error('no canvas implementation available for WebP decode');
  } finally {
    bmp.close();
  }
}

const HOSTED_FIELD_BASE_PREFIX = 'https://huggingface.co/datasets/tanmay-starslab/';

/** Directory a field's cube files live in: its own `base_url` (derived cubes in a separate dataset), else the object's pack. */
function fieldBaseUrl(obj: CosmicObject, fieldEntry: { base_url?: string } | undefined): string {
  const b = fieldEntry?.base_url;
  if (b === undefined) return obj.vizBaseUrl ?? '';
  if (
    typeof b !== 'string' ||
    !b.startsWith(HOSTED_FIELD_BASE_PREFIX) ||
    !b.endsWith('/') ||
    /\.\.|%2e|%5c|[?#\\]/i.test(b)
  ) {
    throw new Error(`hosted field base_url '${String(b)}' is not a tanmay-starslab dataset directory`);
  }
  return b;
}

/** URL of one cube file; a `..`/encoded-dot path would let fetch() normalise out of the allowed dataset prefix. */
function fieldFileUrl(obj: CosmicObject, fieldEntry: { base_url?: string } | undefined, path: string): string {
  const base = fieldBaseUrl(obj, fieldEntry);
  if (!isSafeRelativeAssetPath(path, fieldEntry?.base_url === undefined)) {
    throw new Error(`hosted field path '${String(path)}' escapes its base_url`);
  }
  return `${base}${path}`;
}

async function fetchBytes(url: string, signal: AbortSignal): Promise<Response> {
  const res = await fetch(toServerAssetUrl(url), { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res;
}

async function readResponseBytesBounded(
  res: Response,
  maxBytes: number,
): Promise<Uint8Array<ArrayBuffer>> {
  if (!Number.isFinite(maxBytes) || Math.floor(maxBytes) < 1) {
    throw new Error(`Invalid hosted payload byte limit (${maxBytes})`);
  }
  const cap = Math.floor(maxBytes);
  const cl = res.headers?.get?.('content-length');
  if (cl !== null && cl !== undefined && cl.trim() !== '') {
    const parsedLen = Number(cl);
    if (Number.isFinite(parsedLen) && parsedLen > cap) {
      throw new Error(`Hosted cube Content-Length (${parsedLen}) exceeds limit (${cap} bytes)`);
    }
  }
  if (!res.body || typeof res.body.getReader !== 'function') {
    const arr = new Uint8Array(await res.arrayBuffer());
    if (arr.length > cap) {
      throw new Error(`Hosted cube payload (${arr.length}) exceeds limit (${cap} bytes)`);
    }
    return arr;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > cap) {
        await reader.cancel().catch(() => {});
        throw new Error(`Hosted cube payload exceeds limit (${cap} bytes)`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(new ArrayBuffer(total));
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** Pure-JS SHA-256 fallback for insecure HTTP contexts where `crypto.subtle` is undefined. */
export function sha256Js(u8: Uint8Array): string {
  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const n = u8.length;
  const fullBlocksEnd = n & ~63;
  const tailLen = (((n + 9 + 63) >> 6) * 64) - fullBlocksEnd;
  const tail = new Uint8Array(tailLen);
  tail.set(u8.subarray(fullBlocksEnd));
  tail[n & 63] = 0x80;
  const bits = n * 8;
  const dv = new DataView(tail.buffer);
  dv.setUint32(tail.length - 8, Math.floor(bits / 2 ** 32), false);
  dv.setUint32(tail.length - 4, bits >>> 0, false);

  const W = new Uint32Array(64);
  const block = (b: Uint8Array, o: number) => {
    for (let t = 0; t < 16; t++) {
      W[t] = (b[o + 4 * t] << 24) | (b[o + 4 * t + 1] << 16) | (b[o + 4 * t + 2] << 8) | b[o + 4 * t + 3];
    }
    for (let t = 16; t < 64; t++) {
      const x = W[t - 15];
      const y = W[t - 2];
      W[t] =
        ((((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3)) +
          W[t - 7] +
          (((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10)) +
          W[t - 16]) |
        0;
    }
    let [a, bb, c, d, e, f, g, h] = H;
    for (let t = 0; t < 64; t++) {
      const s1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + s1 + ch + SHA256_K[t] + W[t]) | 0;
      const s0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & bb) ^ (a & c) ^ (bb & c);
      const t2 = (s0 + maj) | 0;
      h = g;
      g = f;
      f = e;
      e = (d + t1) | 0;
      d = c;
      c = bb;
      bb = a;
      a = (t1 + t2) | 0;
    }
    H[0] = (H[0] + a) | 0;
    H[1] = (H[1] + bb) | 0;
    H[2] = (H[2] + c) | 0;
    H[3] = (H[3] + d) | 0;
    H[4] = (H[4] + e) | 0;
    H[5] = (H[5] + f) | 0;
    H[6] = (H[6] + g) | 0;
    H[7] = (H[7] + h) | 0;
  };

  for (let o = 0; o + 64 <= fullBlocksEnd; o += 64) block(u8, o);
  for (let o = 0; o < tail.length; o += 64) block(tail, o);
  return Array.from(H, (x) => (x >>> 0).toString(16).padStart(8, '0')).join('');
}

export async function sha256Hex(buf: Uint8Array<ArrayBuffer>): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (subtle) {
    const digest = await subtle.digest('SHA-256', buf);
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  }
  return sha256Js(buf);
}

function validateHostedManifestGalaxy(m: HostedVizManifest, obj: CosmicObject): void {
  if (m.galaxy === undefined || m.galaxy === null) return;
  if (!isPlainObject(m.galaxy)) {
    throw new Error('hosted manifest has invalid galaxy metadata');
  }
  if (m.galaxy.subhalo_id !== undefined && m.galaxy.subhalo_id !== null) {
    const subId = m.galaxy.subhalo_id;
    const validSubIdType = typeof subId === 'string' || (typeof subId === 'number' && Number.isInteger(subId) && subId >= 0);
    if (!validSubIdType) {
      throw new Error(`hosted manifest has invalid galaxy.subhalo_id=${String(subId)}`);
    }
    const manifestId = String(subId).trim();
    const rawId = (obj.rawId ?? obj.id.replace(/^(ism|cgm|icm|igm)-/i, '')).trim();
    if (!manifestId || (manifestId !== rawId && manifestId !== obj.id.trim())) {
      throw new Error(`hosted manifest galaxy.subhalo_id=${manifestId} does not match ${obj.id}`);
    }
  }
  if (m.galaxy.redshift !== undefined && m.galaxy.redshift !== null) {
    if (typeof m.galaxy.redshift !== 'number' || !Number.isFinite(m.galaxy.redshift) || m.galaxy.redshift < 0) {
      throw new Error(`hosted manifest has invalid galaxy.redshift=${String(m.galaxy.redshift)}`);
    }
    if (Number.isFinite(obj.redshift) && Math.abs(m.galaxy.redshift - obj.redshift) > 1e-3) {
      throw new Error(
        `hosted manifest galaxy.redshift=${m.galaxy.redshift} does not match ${obj.id} redshift=${obj.redshift}`,
      );
    }
  }
  if (m.galaxy.snapshot !== undefined && m.galaxy.snapshot !== null) {
    if (typeof m.galaxy.snapshot !== 'number' || !Number.isInteger(m.galaxy.snapshot) || m.galaxy.snapshot < 0) {
      throw new Error(`hosted manifest has invalid galaxy.snapshot=${String(m.galaxy.snapshot)}`);
    }
  }
}

function readRows(m: HostedVizManifest): Rows {
  const rows = m.frame?.rows;
  if (!Array.isArray(rows) || rows.length !== 3 || !rows.every((r) => Array.isArray(r) && r.length === 3 && r.every(Number.isFinite))) {
    throw new Error('manifest has no disk-frame rotation');
  }
  const det =
    rows[0][0] * (rows[1][1] * rows[2][2] - rows[1][2] * rows[2][1]) -
    rows[0][1] * (rows[1][0] * rows[2][2] - rows[1][2] * rows[2][0]) +
    rows[0][2] * (rows[1][0] * rows[2][1] - rows[1][1] * rows[2][0]);
  if (!Number.isFinite(det) || Math.abs(det) < 1e-9) {
    throw new Error('manifest disk-frame rotation is singular');
  }
  return rows as Rows;
}

/**
 * Whether rays can be cast through a hosted object. The cosmic-web volumes and the DREAMS zooms
 * publish sightlines and cubes but no `gas.cgs1`.
 * shortcut: checked against the hosted folders by hand, read it from the catalog once that records it.
 */
export function publishesGasCells(obj: CosmicObject): boolean {
  return obj.scale !== 'IGM' && !obj.suite.startsWith('DREAMS-');
}

/**
 * A library ray as a cast through the object's hosted gas cells: endpoints rotated into the disk
 * frame, and swapped. The library's velocities run opposite to `p0` to `p1` (measured in all 16
 * families whose cells are published), and a cast's velocity is positive along its direction.
 * Rejects when the manifest states no frame: unrotated, the ray would cross other gas.
 */
export async function libraryRayForCast(
  obj: CosmicObject,
  ends: { p0: Vec3; p1: Vec3 },
  signal: AbortSignal,
): Promise<{ p0: Vec3; p1: Vec3 }> {
  const rows = await diskRows(obj, signal);
  return { p0: rotate(rows, ends.p1), p1: rotate(rows, ends.p0) };
}

async function diskRows(obj: CosmicObject, signal: AbortSignal): Promise<Rows> {
  if (!obj.vizManifestUrl) throw new Error('this object states no frame for its gas cells');
  const m = await loadManifest(obj.vizManifestUrl, signal);
  validateHostedManifestGalaxy(m, obj);
  return readRows(m);
}

/**
 * A library ray after its sliders moved from `from` to `to`; without a library ray at hand, the ray `to`
 * names in the library's convention. `cells` is for the cast (as `libraryRayForCast`), `box` for drawing
 * beside the library's own rays.
 */
export async function moveLibraryRay(
  obj: CosmicObject,
  base: { p0: Vec3; p1: Vec3; from: RayAngles } | null,
  to: RayAngles,
  halfKpc: number,
  signal: AbortSignal,
): Promise<{ cells: { p0: Vec3; p1: Vec3 }; box: { p0: Vec3; p1: Vec3 } }> {
  const rows = await diskRows(obj, signal);
  // The angles are read along the stored direction, so the swap for the cast comes last.
  const disk = base
    ? moveRay(rotate(rows, base.p0), rotate(rows, base.p1), base.from, to)
    : rayFromAngles(to, halfKpc);
  const back = (p: Vec3): Vec3 => [
    rows[0][0] * p[0] + rows[1][0] * p[1] + rows[2][0] * p[2],
    rows[0][1] * p[0] + rows[1][1] * p[1] + rows[2][1] * p[2],
    rows[0][2] * p[0] + rows[1][2] * p[1] + rows[2][2] * p[2],
  ];
  return { cells: { p0: disk.p1, p1: disk.p0 }, box: { p0: back(disk.p0), p1: back(disk.p1) } };
}

/** Writes the true inclination on catalogue entries that state none, from their end points. */
export async function fillInclinations(
  obj: CosmicObject,
  entries: HostedSightlineEntry[],
  signal: AbortSignal,
): Promise<void> {
  if (!entries.some((e) => typeof e.inclination_deg !== 'number' && e.p0 && e.p1)) return;
  const rows = await diskRows(obj, signal);
  for (const e of entries) {
    if (typeof e.inclination_deg === 'number' || !e.p0 || !e.p1) continue;
    e.inclination_deg = rayAngles(rotate(rows, e.p0), rotate(rows, e.p1)).inclinationDeg;
  }
}

/**
 * List all valid hosted gas levels available for `fieldKey` in `obj`'s manifest,
 * sorted coarsest to finest (descending `halfKpc`).
 */
export async function listHostedGasLevels(
  obj: CosmicObject,
  fieldKey: string,
  signal: AbortSignal,
): Promise<HostedGasLevelInfo[]> {
  if (!obj.vizManifestUrl || typeof fieldKey !== 'string' || !fieldKey) return [];
  const m = await loadManifest(obj.vizManifestUrl, signal);
  validateHostedManifestGalaxy(m, obj);
  if (!hasOwn(m.gas.fields, fieldKey)) return [];
  const fieldEntry = m.gas.fields[fieldKey];
  if (!isPlainObject(fieldEntry) || !isPlainObject(fieldEntry.cubes)) return [];
  const fieldEncoding = fieldEntry.encoding !== undefined ? fieldEntry.encoding : (m.encoding?.type ?? 'log10-u8');
  if (fieldEncoding !== 'log10-u8' && fieldEncoding !== 'log') return [];
  const fieldCubes = fieldEntry.cubes;
  const out: HostedGasLevelInfo[] = [];
  for (let idx = 0; idx < m.gas.levels.length; idx++) {
    const lk = m.gas.levels[idx];
    if (typeof lk !== 'string' || !hasOwn(m.levels, lk) || !hasOwn(fieldCubes, lk)) continue;
    const candLevel = m.levels[lk];
    const candSpec = fieldCubes[lk];
    if (
      !isPlainObject(candLevel) ||
      !isPlainObject(candSpec) ||
      !(
        (typeof candSpec.gz?.path === 'string' && candSpec.gz.path.length > 0) ||
        (Array.isArray(candSpec.webp?.paths) && candSpec.webp.paths.length > 0)
      )
    ) {
      continue;
    }
    if (!Number.isFinite(candLevel.half_kpc) || candLevel.half_kpc <= 0) continue;
    if (!Number.isInteger(candLevel.n) || candLevel.n < 1 || candLevel.n > MAX_HOSTED_VIZ_DIM) continue;
    if (!hasValidCubicLevelShape(candLevel, candLevel.n)) continue;
    if (
      candLevel.voxel_kpc !== undefined &&
      (!Number.isFinite(candLevel.voxel_kpc) ||
        candLevel.voxel_kpc <= 0 ||
        Math.abs(candLevel.voxel_kpc - (2 * candLevel.half_kpc) / candLevel.n) > 1e-6 * candLevel.half_kpc)
    ) {
      continue;
    }
    if (
      !Number.isFinite(candSpec.vmin) ||
      !Number.isFinite(candSpec.vmax) ||
      !(candSpec.vmax > candSpec.vmin) ||
      !Number.isFinite(candSpec.vmax - candSpec.vmin) ||
      !(candSpec.vmax - candSpec.vmin > 0)
    ) {
      continue;
    }
    const expectedBytes = candLevel.n * candLevel.n * candLevel.n;
    if (candSpec.raw_bytes !== undefined && (!Number.isInteger(candSpec.raw_bytes) || candSpec.raw_bytes !== expectedBytes)) {
      continue;
    }
    const voxelKpc =
      Number.isFinite(candLevel.voxel_kpc) && candLevel.voxel_kpc > 0
        ? candLevel.voxel_kpc
        : (2 * candLevel.half_kpc) / candLevel.n;
    out.push({
      levelKey: lk,
      lodIndex: idx,
      halfKpc: candLevel.half_kpc,
      n: candLevel.n,
      voxelKpc,
    });
  }
  out.sort((a, b) => b.halfKpc - a.halfKpc);
  return out;
}

/**
 * Pick the finest nested hosted level `Lk` (k >= 1, finer than the coarsest level `levels[0]`)
 * whose footprint `[-h_k, +h_k]^2` both contains the visible half-width (`visibleHalfKpc <= h_k`)
 * and overlaps the visible viewport centered at `(centerOffsetX, centerOffsetY)` in kpc.
 * Returns `null` when L0 should be displayed alone.
 */
export function selectHostedLevelForViewport(
  levels: readonly HostedGasLevelInfo[],
  visibleHalfKpc: number,
  centerOffsetX = 0,
  centerOffsetY = 0,
): HostedGasLevelInfo | null {
  if (
    levels.length < 2 ||
    !Number.isFinite(visibleHalfKpc) ||
    visibleHalfKpc <= 0 ||
    !Number.isFinite(centerOffsetX) ||
    !Number.isFinite(centerOffsetY)
  ) {
    return null;
  }
  // Ensure coarsest-to-finest ordering even if caller did not sort.
  const sorted = [...levels].sort((a, b) => b.halfKpc - a.halfKpc);
  let best: HostedGasLevelInfo | null = null;
  for (let i = 1; i < sorted.length; i++) {
    const lv = sorted[i];
    if (!(lv.halfKpc > 0) || !(lv.halfKpc < sorted[0].halfKpc)) continue;
    // Visible half-width fits inside level Lk (allow tiny floating-point tolerance).
    if (visibleHalfKpc > lv.halfKpc * (1 + 1e-6)) continue;
    // Visible viewport overlaps Lk's [-h_k, +h_k]^2 footprint.
    const overlapsX = Math.abs(centerOffsetX) - visibleHalfKpc < lv.halfKpc;
    const overlapsY = Math.abs(centerOffsetY) - visibleHalfKpc < lv.halfKpc;
    if (overlapsX && overlapsY) {
      best = lv;
    }
  }
  return best;
}

/**
 * Fetch, verify (length n^3 and raw_sha256) and decode a hosted gas cube of `fieldKey` (a manifest
 * `gas.fields` key, e.g. nH, OVI, T) for `obj`. When `levelKey` is omitted, selects the coarsest
 * available level (whole halo, L0); when provided, fetches that specific nested level (L1–L4).
 * Throws on any missing or corrupt piece; never synthesises data.
 */
export async function fetchHostedGasCube(
  obj: CosmicObject,
  fieldKey: string,
  signal: AbortSignal,
  levelKey?: string,
): Promise<VolumeCube> {
  if (!obj?.vizManifestUrl || typeof obj.vizManifestUrl !== 'string') {
    throw new Error('hosted object has no vizManifestUrl');
  }
  if (!fieldKey || typeof fieldKey !== 'string') {
    throw new Error('invalid hosted gas field key');
  }
  const m = await loadManifest(obj.vizManifestUrl, signal);
  validateHostedManifestGalaxy(m, obj);
  const fieldEntry = hasOwn(m.gas.fields, fieldKey) ? m.gas.fields[fieldKey] : undefined;
  if (fieldEntry !== undefined && !isPlainObject(fieldEntry)) {
    throw new Error(`hosted ${fieldKey} field entry is invalid`);
  }
  const fieldEncoding =
    fieldEntry?.encoding !== undefined ? fieldEntry.encoding : (m.encoding?.type ?? 'log10-u8');
  const isLinearEncoding = fieldEncoding === 'linear' || fieldEncoding === 'linear-u8';
  if (fieldEntry && !isLinearEncoding && fieldEncoding !== 'log10-u8' && fieldEncoding !== 'log') {
    throw new Error(
      `hosted ${fieldKey} cube has unsupported encoding '${String(fieldEncoding)}' (expected log10-u8 or linear)`,
    );
  }
  const fieldCubes = isPlainObject(fieldEntry?.cubes) ? fieldEntry.cubes : undefined;
  let chosenIdx = -1;
  let chosenKey = '';
  let level: { half_kpc: number; n: number; voxel_kpc: number } | undefined;
  let spec:
    | { vmin: number; vmax: number; raw_bytes: number; raw_sha256?: string; gz?: { path: string }; webp?: { paths: string[] } }
    | undefined;
  if (levelKey !== undefined) {
    const idx = m.gas.levels.indexOf(levelKey);
    const candLevel = hasOwn(m.levels, levelKey) ? m.levels[levelKey] : undefined;
    const candSpec = fieldCubes && hasOwn(fieldCubes, levelKey) ? fieldCubes[levelKey] : undefined;
    if (
      idx >= 0 &&
      isPlainObject(candLevel) &&
      isPlainObject(candSpec) &&
      ((typeof candSpec.gz?.path === 'string' && candSpec.gz.path.length > 0) ||
        (Array.isArray(candSpec.webp?.paths) && candSpec.webp.paths.length > 0))
    ) {
      chosenIdx = idx;
      chosenKey = levelKey;
      level = candLevel;
      spec = candSpec;
    }
  } else {
    for (let idx = 0; idx < m.gas.levels.length; idx++) {
      const lk = m.gas.levels[idx];
      if (typeof lk !== 'string' || !hasOwn(m.levels, lk) || !fieldCubes || !hasOwn(fieldCubes, lk)) continue;
      const candLevel = m.levels[lk];
      const candSpec = fieldCubes[lk];
      if (
        isPlainObject(candLevel) &&
        isPlainObject(candSpec) &&
        ((typeof candSpec.gz?.path === 'string' && candSpec.gz.path.length > 0) ||
          (Array.isArray(candSpec.webp?.paths) && candSpec.webp.paths.length > 0))
      ) {
        const candValidHalf = Number.isFinite(candLevel.half_kpc) && candLevel.half_kpc > 0;
        const curValidHalf = level ? Number.isFinite(level.half_kpc) && level.half_kpc > 0 : false;
        if (!level || (candValidHalf && (!curValidHalf || candLevel.half_kpc > level.half_kpc))) {
          chosenIdx = idx;
          chosenKey = lk;
          level = candLevel;
          spec = candSpec;
        }
      }
    }
  }
  if (!level || !spec) {
    throw new Error(levelKey !== undefined ? `no hosted ${fieldKey} cube at level ${levelKey}` : `no hosted ${fieldKey} cube`);
  }
  const n = level.n;
  if (!Number.isInteger(n) || n < 1 || n > MAX_HOSTED_VIZ_DIM) {
    throw new Error(`hosted ${fieldKey} cube has invalid dimension n=${n}`);
  }
  if (!hasValidCubicLevelShape(level, n)) {
    throw new Error(`hosted ${fieldKey} cube declares non-cubic dimensions for n=${n}`);
  }
  if (!Number.isFinite(level.half_kpc) || level.half_kpc <= 0) {
    throw new Error(`hosted ${fieldKey} cube has invalid half_kpc=${level.half_kpc}`);
  }
  if (!Number.isFinite(spec.vmin) || !Number.isFinite(spec.vmax)) {
    throw new Error(`hosted ${fieldKey} cube has non-finite vmin/vmax`);
  }
  if (!(spec.vmax > spec.vmin) || !Number.isFinite(spec.vmax - spec.vmin) || !(spec.vmax - spec.vmin > 0)) {
    throw new Error(`hosted ${fieldKey} cube has vmax (${spec.vmax}) <= vmin (${spec.vmin})`);
  }
  if (
    level.voxel_kpc !== undefined &&
    (!Number.isFinite(level.voxel_kpc) ||
      level.voxel_kpc <= 0 ||
      Math.abs(level.voxel_kpc - (2 * level.half_kpc) / n) > 1e-6 * level.half_kpc)
  ) {
    throw new Error(`hosted ${fieldKey} cube has invalid voxel_kpc=${String(level.voxel_kpc)}`);
  }
  const expectedBytes = n * n * n;
  if (!Number.isSafeInteger(expectedBytes) || expectedBytes < 1 || expectedBytes > MAX_HOSTED_VIZ_GUNZIP_BYTES) {
    throw new Error(`hosted ${fieldKey} cube exceeds byte limit for n=${n}`);
  }
  if (spec.raw_bytes !== undefined && (!Number.isInteger(spec.raw_bytes) || spec.raw_bytes !== expectedBytes)) {
    throw new Error(`hosted ${fieldKey} cube manifest raw_bytes=${String(spec.raw_bytes)} != ${expectedBytes}`);
  }
  if (spec.raw_sha256 !== undefined && spec.raw_sha256 !== null) {
    if (typeof spec.raw_sha256 !== 'string' || !SHA256_HEX_RE.test(spec.raw_sha256)) {
      throw new Error(`hosted ${fieldKey} cube has invalid raw_sha256`);
    }
  }
  const rawGzPath = spec.gz?.path;
  const gzUrl =
    rawGzPath !== undefined && rawGzPath !== null && rawGzPath !== ''
      ? fieldFileUrl(obj, fieldEntry, rawGzPath)
      : null;
  const t0 = performance.now();
  let raw: Uint8Array<ArrayBuffer>;
  try {
    if (!gzUrl) throw new Error('no gz');
    const maxCompressedBytes = Math.min(
      MAX_HOSTED_VIZ_GUNZIP_BYTES,
      expectedBytes + Math.max(4096, Math.ceil(expectedBytes * 0.1)),
    );
    const resp = await fetchBytes(gzUrl, signal);
    const compressedOrRaw = await readResponseBytesBounded(resp, maxCompressedBytes);
    raw = await gunzipIfNeeded(compressedOrRaw, expectedBytes);
  } catch (err) {
    // Some packs ship only the WebP atlas (the 3D View's primary format).
    if (signal.aborted || !Array.isArray(spec.webp?.paths) || spec.webp.paths.length === 0) throw err;
    const expectedParts = Math.ceil(n / 64);
    if (spec.webp.paths.length !== expectedParts) {
      throw new Error(`hosted ${fieldKey} cube webp atlas has ${spec.webp.paths.length} parts, expected ${expectedParts}`);
    }
    const rawPartBytes = 256 * n * n;
    const maxWebpPartBytes = Math.min(
      MAX_HOSTED_VIZ_GUNZIP_BYTES,
      rawPartBytes + Math.max(65536, Math.ceil(rawPartBytes * 0.1)),
    );
    const webpUrls = spec.webp.paths.map((p) => fieldFileUrl(obj, fieldEntry, p));
    const blobs = await Promise.all(
      webpUrls.map(async (u) => {
        const resp = await fetchBytes(u, signal);
        const bytes = await readResponseBytesBounded(resp, maxWebpPartBytes);
        return new Blob([bytes]);
      }),
    );
    raw = gasAtlasToRaw(await Promise.all(blobs.map((b) => webpPixels(b, 16 * n, 4 * n))), n);
  }
  if (raw.length !== expectedBytes) throw new Error(`${fieldKey} cube has ${raw.length} bytes, expected ${expectedBytes}`);
  if (spec.raw_sha256 && (await sha256Hex(raw)) !== spec.raw_sha256) throw new Error(`${fieldKey} cube failed its sha256 check`);
  const toKpc = unitToKpcFactor(getPhysicalRayBounds(obj).unit);
  const halfExtent = level.half_kpc / toKpc;
  if (!Number.isFinite(toKpc) || toKpc <= 0 || !Number.isFinite(halfExtent) || halfExtent <= 0) {
    throw new Error(`hosted ${fieldKey} cube has invalid halfExtent for unit ${String(obj.unit)}`);
  }
  const rows = readRows(m);
  const cube: VolumeCube = {
    dim: n,
    data: decodeLog10U8(raw),
    field: fieldKey,
    center: [0, 0, 0],
    halfExtent,
    unit: obj.unit,
    lodLevel: Math.max(0, chosenIdx),
    minVal: spec.vmin,
    maxVal: spec.vmax,
    latencyMs: performance.now() - t0,
    source: 'hf-cloud',
    ionizationModel: ionCubeModel(m, fieldKey) || undefined,
    isLinear: isLinearEncoding,
  };
  hostedCubeFrame.set(cube, rows);
  if (chosenKey) hostedCubeLevelKey.set(cube, chosenKey);
  return cube;
}

function rotate(rows: Rows, p: Vec3): Vec3 {
  return [
    rows[0][0] * p[0] + rows[0][1] * p[1] + rows[0][2] * p[2],
    rows[1][0] * p[0] + rows[1][1] * p[1] + rows[1][2] * p[2],
    rows[2][0] * p[0] + rows[2][1] * p[1] + rows[2][2] * p[2],
  ];
}

/**
 * Project a hosted sightline (box-frame `p0`, `p1` in kpc about the halo centre) onto a disk-frame 2D map
 * of half-extent `mapHalfKpc`. Same output contract as `projectRayTo2DMap`; `bNorm` is the true 3D impact
 * parameter (closest approach of the infinite line to the centre) over `mapHalfKpc`.
 */
export function projectHostedRayTo2D(
  p0: Vec3,
  p1: Vec3,
  rows: Rows,
  axis: Map2DAxisId,
  mapHalfKpc: number,
): ProjectedRay2D {
  if (!Number.isFinite(mapHalfKpc) || mapHalfKpc <= 0) {
    throw new Error(`invalid mapHalfKpc=${mapHalfKpc}; expected finite positive number`);
  }
  const isVec3 = (v: unknown): v is Vec3 =>
    Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'number' && Number.isFinite(x));
  if (!isVec3(p0) || !isVec3(p1)) {
    throw new Error('invalid sightline endpoints; expected finite 3-vectors');
  }
  if (!Array.isArray(rows) || rows.length !== 3 || !rows.every(isVec3)) {
    throw new Error('invalid disk-frame rotation; expected finite 3x3 matrix');
  }
  const a = rotate(rows, p0);
  const b = rotate(rows, p1);
  if (!a.every(Number.isFinite) || !b.every(Number.isFinite)) {
    throw new Error('sightline rotation overflowed to non-finite coordinates');
  }
  let ux = 0;
  let uy = 0;
  let uz = 0;
  let hasDir = false;
  const d: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const dLen = Math.hypot(d[0], d[1], d[2]);
  if (Number.isFinite(dLen)) {
    if (dLen > 0) {
      ux = d[0] / dLen;
      uy = d[1] / dLen;
      uz = d[2] / dLen;
      hasDir = true;
    }
  } else {
    const maxCoord = Math.max(
      Math.abs(a[0]),
      Math.abs(a[1]),
      Math.abs(a[2]),
      Math.abs(b[0]),
      Math.abs(b[1]),
      Math.abs(b[2]),
    );
    if (maxCoord > 0) {
      const sx = b[0] / maxCoord - a[0] / maxCoord;
      const sy = b[1] / maxCoord - a[1] / maxCoord;
      const sz = b[2] / maxCoord - a[2] / maxCoord;
      const sLen = Math.hypot(sx, sy, sz);
      if (Number.isFinite(sLen) && sLen > 0) {
        ux = sx / sLen;
        uy = sy / sLen;
        uz = sz / sLen;
        hasDir = true;
      }
    }
  }
  let c: Vec3 = [a[0], a[1], a[2]];
  if (hasDir) {
    const tUnit = -(a[0] * ux + a[1] * uy + a[2] * uz);
    if (Number.isFinite(tUnit)) {
      c = [
        a[0] + (ux === 0 ? 0 : tUnit * ux),
        a[1] + (uy === 0 ? 0 : tUnit * uy),
        a[2] + (uz === 0 ? 0 : tUnit * uz),
      ];
    } else {
      const maxA = Math.max(Math.abs(a[0]), Math.abs(a[1]), Math.abs(a[2]));
      const axScaled = a[0] / maxA;
      const ayScaled = a[1] / maxA;
      const azScaled = a[2] / maxA;
      const tScaled = -(axScaled * ux + ayScaled * uy + azScaled * uz);
      c = [
        (axScaled + tScaled * ux) * maxA,
        (ayScaled + tScaled * uy) * maxA,
        (azScaled + tScaled * uz) * maxA,
      ];
    }
  }
  const pick = (v: Vec3): [number, number] =>
    axis === 'xy' ? [v[0], v[1]] : axis === 'xz' ? [v[0], v[2]] : [v[1], v[2]];
  const [cx, cy] = pick(c);
  const [ax, ay] = pick(a);
  const [bx, by] = pick(b);
  const [dx, dy] = pick([ux, uy, uz]);
  const nx = cx / mapHalfKpc;
  const ny = cy / mapHalfKpc;
  return {
    nx,
    ny,
    bNorm: Math.hypot(c[0], c[1], c[2]) / mapHalfKpc,
    bProjNorm: Math.hypot(nx, ny),
    dirX: dx,
    dirY: dy,
    startNx: ax / mapHalfKpc,
    startNy: ay / mapHalfKpc,
    endNx: bx / mapHalfKpc,
    endNy: by / mapHalfKpc,
    inBounds: Math.abs(nx) <= 1 && Math.abs(ny) <= 1,
  };
}

/** The one impact-parameter formatter for hosted sightlines (Spectra header and 2D Maps tag). */
export function formatHostedImpactKpc(
  bKpc: number,
  obj: Pick<CosmicObject, 'scale' | 'boxSize' | 'unit'>,
  compact = false,
): string {
  const unit = getPhysicalRayBounds(obj).unit;
  const toKpc = unitToKpcFactor(unit);
  return formatPhysicalLength(toKpc > 0 ? bKpc / toKpc : bKpc, unit, compact);
}
