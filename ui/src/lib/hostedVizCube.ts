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
import { formatPhysicalLength, getPhysicalRayBounds, toServerAssetUrl, unitToKpcFactor } from '../api/client';
import type { CosmicObject, VolumeCube } from '../types';
import type { Map2DAxisId, ProjectedRay2D } from './fitsWorkspaceSync';

type Vec3 = [number, number, number];

export interface HostedVizManifest {
  schema: string;
  frame?: { rows?: Vec3[] };
  levels: Record<string, { half_kpc: number; n: number; voxel_kpc: number }>;
  gas: {
    levels: string[];
    fields: Record<
      string,
      { cubes: Record<string, { vmin: number; vmax: number; raw_bytes: number; raw_sha256?: string; gz?: { path: string } }> }
    >;
  };
}

type Rows = [Vec3, Vec3, Vec3];

/** Disk-frame rotation of every cube returned by `fetchHostedGasCube` (rows of R in d = R (x - c)). */
export const hostedCubeFrame = new WeakMap<VolumeCube, Rows>();

export function hasHostedVizPack(obj: CosmicObject): boolean {
  return !obj.hdf5Path && !obj.id.startsWith('native-') && Boolean(obj.vizBaseUrl && obj.vizManifestUrl);
}

/** Decode log10-u8 bytes into the normalised form `computeVolumeProjection2D` expects with range [vmin, vmax]:
 * minVal + data (maxVal - minVal) = log10 v; empty voxels are NaN and add nothing to a column. */
export function decodeLog10U8(raw: Uint8Array): Float32Array<ArrayBuffer> {
  const out = new Float32Array(raw.length);
  for (let i = 0; i < raw.length; i++) {
    const q = raw[i];
    out[i] = q === 0 ? Number.NaN : (q - 1) / 254;
  }
  return out;
}

const manifestCache = new Map<string, Promise<HostedVizManifest>>();

function loadManifest(url: string, signal: AbortSignal): Promise<HostedVizManifest> {
  let task = manifestCache.get(url);
  if (!task) {
    task = (async () => {
      const res = await fetch(toServerAssetUrl(url));
      if (!res.ok) throw new Error(`manifest HTTP ${res.status}`);
      const m = (await res.json()) as HostedVizManifest;
      if (!m?.gas?.fields || !Array.isArray(m.gas.levels) || !m.levels) throw new Error('manifest has no gas cubes');
      return m;
    })();
    task.catch(() => manifestCache.delete(url));
    manifestCache.set(url, task);
  }
  if (signal.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));
  return task;
}

async function gunzipIfNeeded(buf: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  // The proxy may already have removed the gzip layer (Content-Encoding), so test the magic bytes.
  if (buf.length < 2 || buf[0] !== 0x1f || buf[1] !== 0x8b) return buf;
  const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function sha256Hex(buf: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

function readRows(m: HostedVizManifest): Rows {
  const rows = m.frame?.rows;
  if (!Array.isArray(rows) || rows.length !== 3 || !rows.every((r) => Array.isArray(r) && r.length === 3 && r.every(Number.isFinite))) {
    throw new Error('manifest has no disk-frame rotation');
  }
  return rows as Rows;
}

/**
 * Fetch, verify (length n^3 and raw_sha256) and decode the coarsest-level gas cube of `fieldKey` (a manifest
 * `gas.fields` key, e.g. nH, OVI, T) for `obj`. Throws on any missing or corrupt piece; never synthesises data.
 * shortcut: always the coarsest level (whole halo); the finer zoom levels are not used for 2D maps yet.
 */
export async function fetchHostedGasCube(obj: CosmicObject, fieldKey: string, signal: AbortSignal): Promise<VolumeCube> {
  const m = await loadManifest(obj.vizManifestUrl!, signal);
  const levelKey = m.gas.levels[0];
  const level = m.levels[levelKey];
  const spec = m.gas.fields[fieldKey]?.cubes?.[levelKey];
  if (!level || !spec?.gz?.path) throw new Error(`no hosted ${fieldKey} cube`);
  const n = level.n;
  const t0 = performance.now();
  const res = await fetch(toServerAssetUrl(`${obj.vizBaseUrl}${spec.gz.path}`), { signal });
  if (!res.ok) throw new Error(`${fieldKey} cube HTTP ${res.status}`);
  const raw = await gunzipIfNeeded(new Uint8Array(await res.arrayBuffer()));
  if (raw.length !== n * n * n) throw new Error(`${fieldKey} cube has ${raw.length} bytes, expected ${n ** 3}`);
  if (spec.raw_sha256 && (await sha256Hex(raw)) !== spec.raw_sha256) throw new Error(`${fieldKey} cube failed its sha256 check`);
  const toKpc = unitToKpcFactor(getPhysicalRayBounds(obj).unit);
  const rows = readRows(m);
  const cube: VolumeCube = {
    dim: n,
    data: decodeLog10U8(raw),
    field: fieldKey,
    center: [0, 0, 0],
    halfExtent: level.half_kpc / toKpc,
    unit: obj.unit,
    lodLevel: 0,
    minVal: spec.vmin,
    maxVal: spec.vmax,
    latencyMs: performance.now() - t0,
    source: 'hf-cloud',
  };
  hostedCubeFrame.set(cube, rows);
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
  const a = rotate(rows, p0);
  const b = rotate(rows, p1);
  const d: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const d2 = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
  const t = d2 > 0 ? -(a[0] * d[0] + a[1] * d[1] + a[2] * d[2]) / d2 : 0;
  const c: Vec3 = [a[0] + t * d[0], a[1] + t * d[1], a[2] + t * d[2]];
  const pick = (v: Vec3): [number, number] =>
    axis === 'xy' ? [v[0], v[1]] : axis === 'xz' ? [v[0], v[2]] : [v[1], v[2]];
  const [cx, cy] = pick(c);
  const [ax, ay] = pick(a);
  const [bx, by] = pick(b);
  const len = Math.sqrt(d2) || 1;
  const [dx, dy] = pick(d);
  const nx = cx / mapHalfKpc;
  const ny = cy / mapHalfKpc;
  return {
    nx,
    ny,
    bNorm: Math.hypot(c[0], c[1], c[2]) / mapHalfKpc,
    bProjNorm: Math.hypot(nx, ny),
    dirX: dx / len,
    dirY: dy / len,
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
