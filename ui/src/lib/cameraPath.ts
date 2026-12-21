/**
 * Camera-path keyframes for the Render Studio movie render.
 *
 * A pose is the viewer's own camera model (portals/cgm/js/viewer3d.js): position, orbit target and up, in scene kpc,
 * plus the perspective FOV. Between keys the camera offset (position - target) is split into a distance and a unit
 * view direction, so an orbit around a fixed target keeps its radius exactly:
 *   target, distance  Catmull-Rom (uniform; phantom end keys reflected, so evenly spaced collinear keys stay linear)
 *   view direction    slerp (shortest arc)
 *   up                slerp, then made orthogonal to the view direction
 *   fov               linear
 * Frame i is at time i / fps, so the sampled path never depends on the display frame rate.
 */

export type Vec3 = [number, number, number];

export interface CameraPose {
  position: Vec3;
  target: Vec3;
  up: Vec3;
  fov: number;
}

export interface CameraKeyframe extends CameraPose {
  /** Seconds from this key to the next one; ignored on the last key. */
  duration: number;
}

export const MIN_KEY_DURATION_S = 0.1;
export const MAX_KEY_DURATION_S = 600;

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
const unit = (a: Vec3): Vec3 => {
  const n = norm(a);
  return Number.isFinite(n) && n > 0 ? [a[0] / n, a[1] / n, a[2] / n] : [0, 0, 1];
};
const safeDuration = (d: number): number => (Number.isFinite(d) && d > 0 ? d : 0);
const isVec3 = (v: unknown): v is Vec3 =>
  Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'number' && Number.isFinite(x));
const finiteVec3 = (v: Vec3, fallback: Vec3): Vec3 => (isVec3(v) ? [v[0], v[1], v[2]] : [fallback[0], fallback[1], fallback[2]]);

function sanitizePose(k: CameraPose): CameraPose {
  const target = finiteVec3(k.target, [0, 0, 0]);
  const position = finiteVec3(k.position, [target[0], target[1], target[2] + 1]);
  const rawUp = finiteVec3(k.up, [0, 0, 1]);
  const upLen = norm(rawUp);
  const up: Vec3 = Number.isFinite(upLen) && upLen > 0 ? rawUp : [0, 0, 1];
  const fov = typeof k.fov === 'number' && Number.isFinite(k.fov) ? k.fov : 40;
  return { position, target, up, fov };
}

function catmullRom(p0: number, p1: number, p2: number, p3: number, u: number): number {
  const u2 = u * u;
  const u3 = u2 * u;
  const res = 0.5 * (2 * p1 + (p2 - p0) * u + (2 * p0 - 5 * p1 + 4 * p2 - p3) * u2 + (3 * p1 - p0 - 3 * p2 + p3) * u3);
  if (Number.isFinite(res)) return res;
  const lin = p1 + (p2 - p1) * u;
  return Number.isFinite(lin) ? lin : Number.isFinite(p1) ? p1 : Number.isFinite(p2) ? p2 : 0;
}

const catmullRom3 = (p0: Vec3, p1: Vec3, p2: Vec3, p3: Vec3, u: number): Vec3 => [
  catmullRom(p0[0], p1[0], p2[0], p3[0], u),
  catmullRom(p0[1], p1[1], p2[1], p3[1], u),
  catmullRom(p0[2], p1[2], p2[2], p3[2], u),
];

/** Slerp between unit vectors a and b. For antipodal inputs it turns about `axisHint` (made orthogonal to a). */
export function slerpUnit(a: Vec3, b: Vec3, u: number, axisHint: Vec3 = [0, 1, 0]): Vec3 {
  const ua = unit(a);
  const ub = unit(b);
  if (Number.isNaN(u)) return ua;
  if (!Number.isFinite(u)) return u > 0 ? ub : ua;
  const c = Math.max(-1, Math.min(1, dot(ua, ub)));
  if (c > 1 - 1e-12) return unit(add(scale(ua, 1 - u), scale(ub, u)));
  if (c < -1 + 1e-12) {
    const hint = finiteVec3(axisHint, [0, 1, 0]);
    let perp = sub(hint, scale(ua, dot(hint, ua)));
    const perpNorm = norm(perp);
    if (!Number.isFinite(perpNorm) || perpNorm < 1e-9) {
      perp = Math.abs(ua[0]) < 0.9 ? cross(ua, [1, 0, 0]) : cross(ua, [0, 1, 0]);
    }
    perp = unit(perp);
    const th = Math.PI * u;
    return unit(add(scale(ua, Math.cos(th)), scale(perp, Math.sin(th))));
  }
  const om = Math.acos(c);
  const s = Math.sin(om);
  if (!Number.isFinite(s) || Math.abs(s) < 1e-9) return unit(add(scale(ua, 1 - u), scale(ub, u)));
  return unit(add(scale(ua, Math.sin((1 - u) * om) / s), scale(ub, Math.sin(u * om) / s)));
}

export function pathDuration(keys: readonly CameraKeyframe[]): number {
  let t = 0;
  for (let i = 0; i < keys.length - 1; i++) t += safeDuration(keys[i].duration);
  return t;
}

/** Number of frames in the movie: frame 0 is the first key, the last frame is the last key. */
export function frameCount(keys: readonly CameraKeyframe[], fps: number): number {
  if (keys.length === 0 || !Number.isFinite(fps) || fps <= 0) return 0;
  const totalFrames = pathDuration(keys) * fps;
  if (!Number.isFinite(totalFrames)) return 0;
  return Math.floor(totalFrames + 1e-9) + 1;
}

const copyPose = (k: CameraPose): CameraPose => sanitizePose(k);

/** Camera pose at time t seconds along the path (clamped to the path). Exact key poses at key times. */
export function poseAtTime(keys: readonly CameraKeyframe[], t: number): CameraPose {
  if (keys.length === 0) throw new Error('camera path has no keyframes');
  if (keys.length === 1 || Number.isNaN(t) || t <= 0) return copyPose(keys[0]);
  if (t === Infinity) return copyPose(keys[keys.length - 1]);
  let start = 0;
  let i = 0;
  while (i < keys.length - 1 && t >= start + safeDuration(keys[i].duration)) {
    start += safeDuration(keys[i].duration);
    i++;
  }
  if (i >= keys.length - 1) return copyPose(keys[keys.length - 1]);
  const segDur = safeDuration(keys[i].duration);
  if (segDur <= 0) return copyPose(keys[i + 1]);
  const u = (t - start) / segDur;
  if (Number.isNaN(u) || u <= 0) return copyPose(keys[i]);
  if (u >= 1) return copyPose(keys[i + 1]);
  const k1 = sanitizePose(keys[i]);
  const k2 = sanitizePose(keys[i + 1]);
  const k0 = i > 0 ? sanitizePose(keys[i - 1]) : null;
  const k3 = i + 2 < keys.length ? sanitizePose(keys[i + 2]) : null;
  const reflect = (a: Vec3, b: Vec3): Vec3 => {
    const r = sub(scale(a, 2), b);
    return isVec3(r) ? r : [a[0], a[1], a[2]];
  };
  const t0 = k0 ? k0.target : reflect(k1.target, k2.target);
  const t3 = k3 ? k3.target : reflect(k2.target, k1.target);
  const target = catmullRom3(t0, k1.target, k2.target, t3, u);
  const d = (k: CameraPose) => {
    const len = norm(sub(k.position, k.target));
    return Number.isFinite(len) ? len : 1;
  };
  const d1 = d(k1);
  const d2 = d(k2);
  const d0Raw = k0 ? d(k0) : 2 * d1 - d2;
  const d3Raw = k3 ? d(k3) : 2 * d2 - d1;
  const d0 = Number.isFinite(d0Raw) ? d0Raw : d1;
  const d3 = Number.isFinite(d3Raw) ? d3Raw : d2;
  const rawDist = catmullRom(d0, d1, d2, d3, u);
  const dist = Math.max(1e-9, Number.isFinite(rawDist) ? rawDist : 1);
  const v1 = unit(sub(k1.position, k1.target));
  const v2 = unit(sub(k2.position, k2.target));
  const orthogonalTo = (candidate: Vec3, v: Vec3): Vec3 | null => {
    const proj = sub(candidate, scale(v, dot(candidate, v)));
    const projNorm = norm(proj);
    return Number.isFinite(projNorm) && projNorm >= 1e-6 ? unit(proj) : null;
  };
  const view = slerpUnit(v1, v2, u, k1.up);
  const upRaw = slerpUnit(unit(k1.up), unit(k2.up), u, view);
  const up =
    orthogonalTo(upRaw, view) ??
    orthogonalTo(unit(k1.up), view) ??
    orthogonalTo(unit(k2.up), view) ??
    orthogonalTo([0, 0, 1], view) ??
    orthogonalTo([0, 1, 0], view) ??
    orthogonalTo([1, 0, 0], view) ??
    [0, 1, 0];
  const rawPosition = add(target, scale(view, dist));
  const position = isVec3(rawPosition) ? rawPosition : k1.position;
  const rawFov = k1.fov + (k2.fov - k1.fov) * u;
  return {
    position,
    target,
    up,
    fov: Number.isFinite(rawFov) ? rawFov : k1.fov,
  };
}

export function poseAtFrame(keys: readonly CameraKeyframe[], fps: number, frame: number): CameraPose {
  if (keys.length === 0) throw new Error('camera path has no keyframes');
  if (!Number.isFinite(fps) || fps <= 0 || Number.isNaN(frame) || frame <= 0) {
    return poseAtTime(keys, 0);
  }
  if (frame === Infinity) return poseAtTime(keys, Infinity);
  return poseAtTime(keys, frame / fps);
}

/** Validate a pose reported by the viewer iframe; returns null if anything is missing or non-finite. */
export function parseCameraPose(raw: unknown): CameraPose | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (!isVec3(r.position) || !isVec3(r.target) || !isVec3(r.up)) return null;
  if (typeof r.fov !== 'number' || !Number.isFinite(r.fov) || r.fov <= 0 || r.fov >= 180) return null;
  const upLen = norm(r.up);
  const offsetLen = norm(sub(r.position, r.target));
  if (!Number.isFinite(upLen) || upLen === 0 || !Number.isFinite(offsetLen) || offsetLen === 0) return null;
  return copyPose({ position: r.position, target: r.target, up: r.up, fov: r.fov });
}

export function clampKeyDuration(s: number): number {
  if (!Number.isFinite(s)) return 2;
  return Math.min(MAX_KEY_DURATION_S, Math.max(MIN_KEY_DURATION_S, s));
}
