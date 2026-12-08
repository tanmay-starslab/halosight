/**
 * Two-point custom sightlines picked in the 3D view (portals/shared/js/picker.js inside unified3d).
 *
 * The iframe posts `cgs:custom-ray` {id, p0_kpc, p1_kpc}; the app checks it here, casts it on the active
 * object's own cells (`POST /api/ray/cast` on the opened snapshot) and only reports success when the
 * server's provenance capsule says the cells are real. Hosted catalog objects have no cell data in the
 * app, so they get an honest refusal instead of the synthetic stand-in snapshot `/api/spectrum` builds.
 */
import type { HostedSightlineEntry } from '../api/coreClient';
import type { CosmicObject, SightlineProvenanceCapsule } from '../types';
import type { Map2DAxisId, ProjectedRay2D } from './fitsWorkspaceSync';

export type Vec3 = [number, number, number];

/** Same limits as picker.js and tngsight.geometry.canonicalize_endpoints. */
export const CUSTOM_RAY_R_MAX_KPC = 395;
export const CUSTOM_RAY_L_MIN_KPC = 20;
export const CUSTOM_RAY_L_MAX_KPC = 800;
export const CUSTOM_RAY_SOURCE = 'custom-two-point';

export const CUSTOM_RAY_NEEDS_CELLS =
  "Custom rays need this object's cell data. Open its HDF5 cutout (Open local data) to cast on the real cells.";

export interface CustomRayRequest {
  id: string;
  p0: Vec3;
  p1: Vec3;
}

export interface CustomRaySupport {
  ok: boolean;
  text: string;
}

const isLocalObject = (obj: CosmicObject): boolean => Boolean(obj.hdf5Path) || obj.id.startsWith('native-');

/** Whether the active object can cast a custom two-point ray, with the status line the 3D card shows. */
export function customRaySupport(obj: CosmicObject): CustomRaySupport {
  if (/synthetic|demo/i.test(obj.suite)) {
    return { ok: false, text: 'This snapshot is a synthetic demo; custom rays need real cell data.' };
  }
  if (obj.scale !== 'CGM' || obj.unit !== 'kpc') {
    return { ok: false, text: 'Two-point rays use the CGM kpc frame (L 20 to 800 kpc); not available at this scale.' };
  }
  if (!isLocalObject(obj)) {
    return {
      ok: true,
      text: `Rays cast via Hosted Option B (HF) gas cells for ${obj.name}, falling back to procedural preview if no Option B bundle is published yet.`,
    };
  }
  return { ok: true, text: `Rays are cast on the cells of ${obj.name} (local ${obj.suite} snapshot).` };
}

const finite3 = (p: unknown): p is Vec3 =>
  Array.isArray(p) && p.length === 3 && p.every((x) => typeof x === 'number' && Number.isFinite(x));

/** Validate a `cgs:custom-ray` message (it crosses the iframe boundary, so nothing in it is trusted). */
export function validateCustomRay(
  msg: unknown,
): { ok: true; ray: CustomRayRequest } | { ok: false; error: string } {
  const m = (msg ?? {}) as Record<string, unknown>;
  const id = typeof m.id === 'string' ? m.id.trim() : '';
  if (!/^cust_[0-9a-f]{10}$/.test(id)) return { ok: false, error: 'invalid ray id' };
  if (!finite3(m.p0_kpc) || !finite3(m.p1_kpc)) return { ok: false, error: 'endpoints must be 3 finite numbers each' };
  const p0 = [...m.p0_kpc] as Vec3;
  const p1 = [...m.p1_kpc] as Vec3;
  for (const [name, p] of [['p0', p0], ['p1', p1]] as const) {
    const r = Math.hypot(...p);
    if (r > CUSTOM_RAY_R_MAX_KPC + 0.05) {
      return { ok: false, error: `${name}: |p| = ${r.toFixed(1)} kpc exceeds ${CUSTOM_RAY_R_MAX_KPC} kpc` };
    }
  }
  const L = Math.hypot(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]);
  if (!(L >= CUSTOM_RAY_L_MIN_KPC && L <= CUSTOM_RAY_L_MAX_KPC)) {
    return {
      ok: false,
      error: `length ${L.toFixed(1)} kpc outside [${CUSTOM_RAY_L_MIN_KPC}, ${CUSTOM_RAY_L_MAX_KPC}] kpc`,
    };
  }
  return { ok: true, ray: { id, p0, p1 } };
}

/** Catalog entry for a custom ray: exact endpoints plus the closest-approach b and angles derived from them. */
export function customRayEntry(ray: CustomRayRequest): HostedSightlineEntry {
  const { p0, p1 } = ray;
  const d: Vec3 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
  const L = Math.hypot(...d);
  const n: Vec3 = [d[0] / L, d[1] / L, d[2] / L];
  const t = -(p0[0] * n[0] + p0[1] * n[1] + p0[2] * n[2]);
  const c: Vec3 = [p0[0] + t * n[0], p0[1] + t * n[1], p0[2] + t * n[2]];
  const az = (Math.atan2(c[1], c[0]) * 180) / Math.PI;
  const inc = (Math.acos(Math.min(1, Math.abs(n[2]))) * 180) / Math.PI;
  return {
    id: ray.id,
    orientation: 'custom',
    b_kpc: Math.hypot(...c),
    azimuth_deg: (az + 360) % 360,
    inclination_deg: Math.max(5, Math.min(175, inc)),
    source: CUSTOM_RAY_SOURCE,
    p0: [...p0] as Vec3,
    p1: [...p1] as Vec3,
  };
}

/** Whether the selected local sightline (not the ray sliders) supplies the b shown in Spectra: a survey, or a lone custom ray. */
export const localSurveyOwnsImpact = (entries: HostedSightlineEntry[]): boolean =>
  entries.length > 1 || entries[0]?.source === CUSTOM_RAY_SOURCE;

export const customRayProvenanceLabel = (n: number): string =>
  n > 1 ? `Custom two-point ray on local cells (${n} rays this session)` : 'Custom two-point ray on local cells';

/** Success only when the server cast on real cells (local HDF5 or Hosted Option B); a client fallback or a Synthetic snapshot is a failure. */
export function customRayOutcome(res: {
  source: string | null;
  provenanceCapsule?: SightlineProvenanceCapsule | null;
  serverSource?: string | null;
  serverSynthetic?: boolean;
  fallbackReason?: string | null;
  error?: string | null;
}): { ok: boolean; message: string } {
  if (res.source !== 'rust-local') {
    return { ok: false, message: `the server did not cast the ray${res.error ? ` (${res.error})` : ''}` };
  }
  const fmt = res.provenanceCapsule?.snapshot_format ?? '';
  if (!fmt) return { ok: false, message: 'the server returned no snapshot provenance, so the cells cannot be confirmed' };
  if (/synthetic/i.test(fmt) || res.serverSynthetic === true) {
    if (res.fallbackReason) {
      return {
        ok: false,
        message: `No Hosted Option B bundle yet (${res.fallbackReason}); showing procedural preview`,
      };
    }
    return { ok: false, message: 'the server cast on a synthetic snapshot, not real cells' };
  }
  if (res.serverSource === 'hosted_option_b') {
    return { ok: true, message: `cast on Hosted Option B (HF) ${fmt} cells` };
  }
  return { ok: true, message: `cast on ${fmt} cells` };
}

/** Project exact endpoints (kpc, map centre at the origin) onto a 2D map plane, same axes as projectRayTo2DMap. */
export function projectEndpointsTo2DMap(
  p0: Vec3,
  p1: Vec3,
  axis: Map2DAxisId,
  mapHalfExtentKpc: number,
): ProjectedRay2D {
  const h = mapHalfExtentKpc > 0 ? mapHalfExtentKpc : 1;
  const u = (p: Vec3) => (axis === 'yz' ? p[1] : p[0]) / h;
  const v = (p: Vec3) => (axis === 'xy' ? p[1] : p[2]) / h;
  const d: Vec3 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
  const L2 = d[0] * d[0] + d[1] * d[1] + d[2] * d[2] || 1;
  const t = Math.max(0, Math.min(1, -(p0[0] * d[0] + p0[1] * d[1] + p0[2] * d[2]) / L2));
  const c: Vec3 = [p0[0] + t * d[0], p0[1] + t * d[1], p0[2] + t * d[2]];
  const nx = u(c);
  const ny = v(c);
  const startNx = u(p0);
  const startNy = v(p0);
  const endNx = u(p1);
  const endNy = v(p1);
  const dl = Math.hypot(endNx - startNx, endNy - startNy) || 1;
  return {
    nx,
    ny,
    bNorm: Math.hypot(...c) / h,
    bProjNorm: Math.hypot(nx, ny),
    dirX: (endNx - startNx) / dl,
    dirY: (endNy - startNy) / dl,
    startNx,
    startNy,
    endNx,
    endNy,
    inBounds: Math.abs(nx) <= 1 && Math.abs(ny) <= 1,
  };
}

/* Custom rays cast this session, by object, so the 2D map can draw the exact segment Spectra and 3D use. */
const castRays = new Map<string, HostedSightlineEntry>();
export function rememberCustomRay(objectId: string, entry: HostedSightlineEntry): void {
  castRays.set(`${objectId}|${entry.id}`, entry);
}
export function customRayFor(objectId: string, sid: string | null): HostedSightlineEntry | null {
  return sid ? castRays.get(`${objectId}|${sid}`) ?? null : null;
}
