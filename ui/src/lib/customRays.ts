/**
 * Two-point custom sightlines picked in the 3D view (portals/shared/js/picker.js inside unified3d).
 *
 * The iframe posts `cgs:custom-ray` {id, p0_kpc, p1_kpc}; the app checks it here and casts it: local objects on
 * the opened snapshot (`POST /api/ray/cast`), hosted catalog objects on their hosted gas cells when
 * those are published (`POST /api/hosted/raycast`). Without cells the cast fails and says so. Every label
 * here is worded from the response (`data_provenance`, `synthetic`, capsule), never from the object type.
 */
import { HOSTED_CELLS_PROVENANCE, type HostedSightlineEntry } from '../api/coreClient';
import { publishesGasCells } from './hostedVizCube';
import type { CosmicObject, RayGeometry, SightlineProvenanceCapsule } from '../types';
import type { Map2DAxisId, ProjectedRay2D } from './fitsWorkspaceSync';

export type Vec3 = [number, number, number];

/** Same limits as picker.js and tngsight.geometry.canonicalize_endpoints. */
export const CUSTOM_RAY_R_MAX_KPC = 395;
export const CUSTOM_RAY_L_MIN_KPC = 20;
export const CUSTOM_RAY_L_MAX_KPC = 800;
export const CUSTOM_RAY_SOURCE = 'custom-two-point';

export const CUSTOM_RAY_NEEDS_CELLS =
  "Custom rays need this object's cell data. Open its HDF5 cutout (Open local data) to cast on the real cells.";

export const NO_HOSTED_CELLS = 'No gas cells are published for this object, so only its stored rays have spectra';

export interface CustomRayRequest {
  id: string;
  p0: Vec3;
  p1: Vec3;
}

export interface CustomRaySupport {
  ok: boolean;
  text: string;
  /** Not a local snapshot: a cold cast may fetch the hosted gas cells first. */
  hosted?: boolean;
}

/** What the last custom-ray cast was actually on, read from the server response. */
export type CustomRayCells = 'simulation' | 'procedural';

export interface CustomRayResult {
  ok: boolean;
  message: string;
  /** Unset when nothing was cast or the response could not say. */
  cells?: CustomRayCells;
  /** The server did not cast (error or unreachable), so a retry can reach real cells; unset when no bundle exists. */
  retry?: boolean;
}

const isLocalObject = (obj: CosmicObject): boolean =>
  Boolean(obj.hdf5Path) || (typeof obj.id === 'string' && obj.id.startsWith('native-'));

/**
 * Whether the active object can cast a custom two-point ray, with the status line the 3D card shows.
 * `lastCells` is what the last cast on this object was actually on (from the response); before any cast the
 * line names the cells a ray will use, or says that none are published. `ok` stays true after a procedural cast so the picker stays usable.
 */
export function customRaySupport(obj: CosmicObject, lastCells?: CustomRayCells | null): CustomRaySupport {
  if (/synthetic|demo/i.test(obj.suite ?? '')) {
    return { ok: false, text: 'Synthetic demo: custom rays need real cell data.' };
  }
  if (obj.scale !== 'CGM' || obj.unit !== 'kpc') {
    return { ok: false, text: 'Two-point rays need a CGM object (20 to 800 kpc).' };
  }
  const hosted = !isLocalObject(obj);
  if (hosted && !publishesGasCells(obj)) return { ok: false, text: NO_HOSTED_CELLS };
  if (lastCells === 'procedural') {
    return {
      ok: true,
      hosted,
      text: 'Last ray: procedural stand-in, not simulation cells.',
    };
  }
  if (hosted) {
    return {
      ok: true,
      hosted,
      text:
        lastCells === 'simulation'
          ? 'Last ray: hosted simulation cells.'
          : "Rays use this object's hosted simulation cells.",
    };
  }
  return { ok: true, text: `Rays use the cells of ${obj.name}.` };
}

const finite3 = (p: unknown): p is Vec3 =>
  Array.isArray(p) &&
  p.length === 3 &&
  typeof p[0] === 'number' &&
  Number.isFinite(p[0]) &&
  typeof p[1] === 'number' &&
  Number.isFinite(p[1]) &&
  typeof p[2] === 'number' &&
  Number.isFinite(p[2]);

const cleanVec3 = (p: Vec3): Vec3 => [p[0] === 0 ? 0 : p[0], p[1] === 0 ? 0 : p[1], p[2] === 0 ? 0 : p[2]];

const normalizeAzimuthDeg = (deg: number): number => {
  if (!Number.isFinite(deg)) return 0;
  const norm = ((deg % 360) + 360) % 360;
  return norm === 360 || norm === 0 ? 0 : norm;
};

/** Compute unit direction without overflow on extreme finite endpoints; null when zero-length or degenerate. */
const unitDirection = (p0: Vec3, p1: Vec3): { n: Vec3; L: number; scaled: boolean } | null => {
  let d: Vec3 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
  let L = Math.hypot(d[0], d[1], d[2]);
  let scaled = false;
  if (!Number.isFinite(L)) {
    // 0.25 ensures |d[i]| <= 0.5 * MAX_VALUE so sqrt(3) * 0.5 * MAX_VALUE < MAX_VALUE never overflows hypot.
    d = [p1[0] * 0.25 - p0[0] * 0.25, p1[1] * 0.25 - p0[1] * 0.25, p1[2] * 0.25 - p0[2] * 0.25];
    L = Math.hypot(d[0], d[1], d[2]);
    scaled = true;
  }
  if (!Number.isFinite(L) || L === 0) return null;
  const n: Vec3 = [d[0] / L, d[1] / L, d[2] / L];
  if (!finite3(n)) return null;
  return { n, L, scaled };
};

/** Validate a `cgs:custom-ray` message (it crosses the iframe boundary, so nothing in it is trusted). */
export function validateCustomRay(
  msg: unknown,
): { ok: true; ray: CustomRayRequest } | { ok: false; error: string } {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
    return { ok: false, error: 'invalid ray id' };
  }
  const m = msg as Record<string, unknown>;
  const id = typeof m.id === 'string' ? m.id.trim() : '';
  if (!/^cust_[0-9a-f]{10}$/.test(id)) return { ok: false, error: 'invalid ray id' };
  if (!finite3(m.p0_kpc) || !finite3(m.p1_kpc)) return { ok: false, error: 'endpoints must be 3 finite numbers each' };
  const p0 = cleanVec3(m.p0_kpc);
  const p1 = cleanVec3(m.p1_kpc);
  for (const [name, p] of [['p0', p0], ['p1', p1]] as const) {
    const r = Math.hypot(...p);
    if (!(r <= CUSTOM_RAY_R_MAX_KPC + 0.05)) {
      return { ok: false, error: `${name}: |p| = ${r.toFixed(1)} kpc exceeds ${CUSTOM_RAY_R_MAX_KPC} kpc` };
    }
  }
  const L = Math.hypot(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]);
  if (!(Number.isFinite(L) && L >= CUSTOM_RAY_L_MIN_KPC && L <= CUSTOM_RAY_L_MAX_KPC)) {
    return {
      ok: false,
      error: `length ${L.toFixed(1)} kpc outside [${CUSTOM_RAY_L_MIN_KPC}, ${CUSTOM_RAY_L_MAX_KPC}] kpc`,
    };
  }
  return { ok: true, ray: { id, p0, p1 } };
}

/** Catalog entry for a custom ray: exact endpoints plus the closest-approach b and angles derived from them. */
export function customRayEntry(ray: CustomRayRequest): HostedSightlineEntry {
  const id = typeof ray?.id === 'string' ? ray.id : '';
  if (!finite3(ray?.p0) || !finite3(ray?.p1)) {
    return {
      id,
      orientation: 'custom',
      b_kpc: 0,
      azimuth_deg: 0,
      inclination_deg: 90,
      source: CUSTOM_RAY_SOURCE,
      p0: [0, 0, 0],
      p1: [0, 0, 0],
    };
  }
  const p0 = cleanVec3(ray.p0);
  const p1 = cleanVec3(ray.p1);
  const dir = unitDirection(p0, p1);
  let c: Vec3 = p0;
  let inc = 90;
  if (dir) {
    const { n, scaled } = dir;
    const pBase: Vec3 = scaled ? [p0[0] * 0.25, p0[1] * 0.25, p0[2] * 0.25] : p0;
    const t = -(pBase[0] * n[0] + pBase[1] * n[1] + pBase[2] * n[2]);
    const cBase: Vec3 = [pBase[0] + t * n[0], pBase[1] + t * n[1], pBase[2] + t * n[2]];
    const cRaw: Vec3 = scaled ? [cBase[0] * 4, cBase[1] * 4, cBase[2] * 4] : cBase;
    if (finite3(cRaw)) c = cleanVec3(cRaw);
    const incRaw = (Math.acos(Math.min(1, Math.abs(n[2]))) * 180) / Math.PI;
    if (Number.isFinite(incRaw)) inc = incRaw;
  }
  const bRaw = Math.hypot(c[0], c[1], c[2]);
  const az = (Math.atan2(c[1], c[0]) * 180) / Math.PI;
  return {
    id,
    orientation: 'custom',
    b_kpc: Number.isFinite(bRaw) ? bRaw : 0,
    azimuth_deg: normalizeAzimuthDeg(az),
    inclination_deg: Math.max(5, Math.min(175, inc)),
    source: CUSTOM_RAY_SOURCE,
    p0,
    p1,
  };
}

/** Whether the selected local sightline (not the ray sliders) supplies the b shown in Spectra: a survey, or a lone custom ray. */
export const localSurveyOwnsImpact = (entries: HostedSightlineEntry[]): boolean => {
  if (!Array.isArray(entries)) return false;
  let count = 0;
  let first: HostedSightlineEntry | undefined;
  const seenIds = new Set<string>();
  for (const e of entries) {
    if (!e || typeof e !== 'object' || Array.isArray(e)) continue;
    if (typeof e.id === 'string' && e.id.length > 0) {
      if (seenIds.has(e.id)) continue;
      seenIds.add(e.id);
    }
    if (count === 0) first = e;
    count += 1;
  }
  return count > 1 || first?.source === CUSTOM_RAY_SOURCE;
};

const sessionRayCount = (n: number): number => (Number.isFinite(n) && n > 1 ? Math.floor(n) : 1);

export const customRayProvenanceLabel = (n: number): string => {
  const count = sessionRayCount(n);
  return count > 1 ? `Custom two-point ray on local cells (${count} rays this session)` : 'Custom two-point ray on local cells';
};

/** Label and cache status for a hosted object's custom ray, from what its cast was on (`undefined`: not cast yet, `null`: cast but unconfirmed). */
export function hostedCustomRayMeta(
  cells: CustomRayCells | null | undefined,
  n: number,
): { provenanceLabel: string; cacheStatus: string } {
  const rayCount = sessionRayCount(n);
  const count = rayCount > 1 ? ` (${rayCount} rays this session)` : '';
  if (cells === 'simulation') {
    return { provenanceLabel: `${HOSTED_CELLS_PROVENANCE}, custom ray${count}`, cacheStatus: 'HOSTED-CELLS' };
  }
  if (cells === 'procedural') {
    return {
      provenanceLabel: `Procedural stand-in custom ray, not simulation data${count}`,
      cacheStatus: 'PROCEDURAL-STAND-IN',
    };
  }
  if (cells === null) {
    return { provenanceLabel: `Custom two-point ray, cells unconfirmed${count}`, cacheStatus: 'UNCONFIRMED' };
  }
  return { provenanceLabel: `Custom two-point ray, casting${count}`, cacheStatus: 'PENDING' };
}

/**
 * Success only when the server cast on real cells (a local file or hosted cells). The server's explicit
 * `data_provenance` is read first; a procedural value, a Synthetic capsule or `synthetic: true` each mean the
 * procedural stand-in.
 */
export function customRayOutcome(res: {
  source: string | null;
  provenanceCapsule?: SightlineProvenanceCapsule | null;
  serverSource?: string | null;
  serverSynthetic?: boolean;
  dataProvenance?: string | null;
  fallbackReason?: string | null;
  error?: string | null;
  retry?: boolean;
}): CustomRayResult {
  if (!res || typeof res !== 'object') {
    return { ok: false, message: 'the server did not cast the ray' };
  }
  const procedural = (message: string): CustomRayResult => ({
    ok: false,
    message: res.fallbackReason
      ? `No hosted simulation cells (${res.fallbackReason}); ${message}`
      : message,
    cells: 'procedural',
  });
  if (res.source !== 'rust-local') {
    return {
      ok: false,
      message: `the server did not cast the ray${res.error ? ` (${res.error})` : ''}`,
      ...(res.retry ? { retry: true } : {}),
    };
  }
  const rawFmt = res.provenanceCapsule?.snapshot_format;
  const fmt = typeof rawFmt === 'string' ? rawFmt.trim() : '';
  const hasDataProvenance = typeof res.dataProvenance === 'string';
  const dataProvenance = hasDataProvenance ? (res.dataProvenance as string).trim() : '';
  if (dataProvenance === 'procedural_stand_in' || /synthetic/i.test(fmt) || res.serverSynthetic === true) {
    return procedural('spectra are the procedural stand-in, not simulation data');
  }
  if (hasDataProvenance && dataProvenance !== 'simulation_cells') {
    return {
      ok: false,
      message: `the server reported ${dataProvenance || 'empty data_provenance'}, not a cast on simulation cells`,
    };
  }
  if (!fmt) return { ok: false, message: 'the server returned no snapshot provenance, so the cells cannot be confirmed' };
  if (res.serverSource === 'hosted_option_b') {
    return { ok: true, message: `cast on hosted simulation cells (${fmt})`, cells: 'simulation' };
  }
  return { ok: true, message: `cast on ${fmt} cells`, cells: 'simulation' };
}

/** Project exact endpoints (kpc, map centre at the origin) onto a 2D map plane, same axes as projectRayTo2DMap. */
export function projectEndpointsTo2DMap(
  p0: Vec3,
  p1: Vec3,
  axis: Map2DAxisId,
  mapHalfExtentKpc: number,
): ProjectedRay2D {
  if (!finite3(p0) || !finite3(p1)) {
    return {
      nx: 0,
      ny: 0,
      bNorm: 0,
      bProjNorm: 0,
      dirX: 0,
      dirY: 0,
      startNx: 0,
      startNy: 0,
      endNx: 0,
      endNy: 0,
      inBounds: false,
    };
  }
  const h = Number.isFinite(mapHalfExtentKpc) && mapHalfExtentKpc > 0 ? mapHalfExtentKpc : 1;
  const u = (p: Vec3) => (axis === 'yz' ? p[1] : p[0]) / h;
  const v = (p: Vec3) => (axis === 'xy' ? p[1] : p[2]) / h;
  const dir = unitDirection(p0, p1);
  let c: Vec3 = p0;
  if (dir) {
    const { n, L, scaled } = dir;
    const pBase: Vec3 = scaled ? [p0[0] * 0.25, p0[1] * 0.25, p0[2] * 0.25] : p0;
    const s = -(pBase[0] * n[0] + pBase[1] * n[1] + pBase[2] * n[2]);
    const t = Number.isFinite(s) ? Math.max(0, Math.min(1, s / L)) : 0;
    const dStep: Vec3 = scaled
      ? [p1[0] * 0.25 - p0[0] * 0.25, p1[1] * 0.25 - p0[1] * 0.25, p1[2] * 0.25 - p0[2] * 0.25]
      : [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
    const cRaw: Vec3 = scaled
      ? [(pBase[0] + t * dStep[0]) * 4, (pBase[1] + t * dStep[1]) * 4, (pBase[2] + t * dStep[2]) * 4]
      : [p0[0] + t * dStep[0], p0[1] + t * dStep[1], p0[2] + t * dStep[2]];
    if (finite3(cRaw)) c = cRaw;
  }
  const rawNx = u(c);
  const rawNy = v(c);
  const rawStartNx = u(p0);
  const rawStartNy = v(p0);
  const rawEndNx = u(p1);
  const rawEndNy = v(p1);
  const nx = Number.isFinite(rawNx) ? rawNx : 0;
  const ny = Number.isFinite(rawNy) ? rawNy : 0;
  const startNx = Number.isFinite(rawStartNx) ? rawStartNx : 0;
  const startNy = Number.isFinite(rawStartNy) ? rawStartNy : 0;
  const endNx = Number.isFinite(rawEndNx) ? rawEndNx : 0;
  const endNy = Number.isFinite(rawEndNy) ? rawEndNy : 0;
  const dx = endNx - startNx;
  const dy = endNy - startNy;
  const dl = Math.hypot(dx, dy);
  const dirOk = Number.isFinite(dl) && dl > 0;
  const rawBNorm = Math.hypot(c[0], c[1], c[2]) / h;
  const rawBProjNorm = Math.hypot(rawNx, rawNy);
  return {
    nx,
    ny,
    bNorm: Number.isFinite(rawBNorm) ? rawBNorm : 0,
    bProjNorm: Number.isFinite(rawBProjNorm) ? rawBProjNorm : 0,
    dirX: dirOk ? dx / dl : 0,
    dirY: dirOk ? dy / dl : 0,
    startNx,
    startNy,
    endNx,
    endNy,
    inBounds: Number.isFinite(rawNx) && Number.isFinite(rawNy) && Math.abs(rawNx) <= 1 && Math.abs(rawNy) <= 1,
  };
}

/* Custom rays cast this session, by object, so the 2D map can draw the exact segment Spectra and 3D use. */
const castRays = new Map<string, Map<string, HostedSightlineEntry>>();
export function rememberCustomRay(objectId: string, entry: HostedSightlineEntry): void {
  if (typeof objectId !== 'string' || objectId.length === 0) return;
  if (!entry || typeof entry !== 'object' || typeof entry.id !== 'string' || entry.id.length === 0) return;
  if (!Number.isFinite(entry.b_kpc)) return;
  if (entry.azimuth_deg !== undefined && !Number.isFinite(entry.azimuth_deg)) return;
  if (entry.inclination_deg !== undefined && !Number.isFinite(entry.inclination_deg)) return;
  if (entry.p0 !== undefined && !finite3(entry.p0)) return;
  if (entry.p1 !== undefined && !finite3(entry.p1)) return;
  let byObject = castRays.get(objectId);
  if (!byObject) {
    byObject = new Map<string, HostedSightlineEntry>();
    castRays.set(objectId, byObject);
  }
  byObject.set(entry.id, entry);
}
export function customRayFor(objectId: string, sid: string | null): HostedSightlineEntry | null {
  if (typeof objectId !== 'string' || objectId.length === 0 || typeof sid !== 'string' || sid.length === 0) {
    return null;
  }
  return castRays.get(objectId)?.get(sid) ?? null;
}

/** The 3D page names the one slider that moved. */
export const isRaySlider = (k: unknown): k is keyof RayGeometry =>
  k === 'impactB' || k === 'azimuthDeg' || k === 'inclinationDeg';

/* The line a ray without an id is cast on, in the frame of the cells, so 3D, the 2D map and Analysis draw that line
   and not one of their own. */
export const CAST_LINE_EVENT = 'cgs:cast-line';
export interface CastLine {
  p0: Vec3;
  p1: Vec3;
  b_kpc: number;
}
let castLine: { objectId: string; ray: RayGeometry; line: CastLine } | null = null;
export function rememberCastLine(objectId: string, ray: RayGeometry, line: CastLine): void {
  const shown = castLineFor(objectId, ray);
  castLine = { objectId, ray: { ...ray }, line };
  // The cast names the same line again: nothing to draw anew.
  if (shown && String([shown.p0, shown.p1]) === String([line.p0, line.p1])) return;
  window.dispatchEvent(new CustomEvent(CAST_LINE_EVENT));
}
/** The line cast for this object and these slider values; null when they have moved on. */
export function castLineFor(objectId: string, ray: RayGeometry): CastLine | null {
  const c = castLine;
  if (!c || c.objectId !== objectId) return null;
  const same =
    c.ray.impactB === ray.impactB && c.ray.azimuthDeg === ray.azimuthDeg && c.ray.inclinationDeg === ray.inclinationDeg;
  return same ? c.line : null;
}
