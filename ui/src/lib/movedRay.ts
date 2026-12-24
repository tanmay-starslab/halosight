/**
 * Moving a stored sightline with the b, azimuth and inclination sliders.
 *
 * Three angles do not name a line: a stored ray also has a heading around the disk axis. So a moved ray is
 * the stored one displaced by what the sliders changed, in the library's own convention (tngsight.geometry):
 * inclination from the disk normal, azimuth on the sky from the projected major axis. Sliders back at the
 * stored values give the stored end points exactly.
 */
export type Vec3 = [number, number, number];

export interface RayAngles {
  bKpc: number;
  azimuthDeg: number;
  inclinationDeg: number;
}

const add = (a: Vec3, b: Vec3, s = 1): Vec3 => [a[0] + s * b[0], a[1] + s * b[1], a[2] + s * b[2]];
const mul = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
/** Right-handed rotation of `v` about the unit axis `k` (Rodrigues). */
const turn = (v: Vec3, k: Vec3, deg: number): Vec3 => {
  const t = (deg * Math.PI) / 180;
  return add(add(mul(v, Math.cos(t)), cross(k, v), Math.sin(t)), k, dot(k, v) * (1 - Math.cos(t)));
};

const DISK_AXIS: Vec3 = [0, 0, 1];
/** Below this sine the ray runs along the disk axis and azimuth counts from the x axis. */
const FACE_ON = 1e-4;

/** `from` is what the sliders show for the ray `p0` to `p1` (kpc, disk frame, disk axis along z). */
export function moveRay(p0: Vec3, p1: Vec3, from: RayAngles, to: RayAngles): { p0: Vec3; p1: Vec3 } {
  const dB = to.bKpc - from.bKpc;
  const dAz = to.azimuthDeg - from.azimuthDeg;
  const dInc = to.inclinationDeg - from.inclinationDeg;
  if (dB === 0 && dAz === 0 && dInc === 0) return { p0, p1 };
  const d = add(p1, p0, -1);
  const length = Math.hypot(...d);
  if (!(length > 0)) return { p0, p1 };
  const n = mul(d, 1 / length);
  const start = dot(p0, n);
  const end = dot(p1, n);

  // In-plane heading of the line, and the sky axes the azimuth is measured in.
  const up: Vec3 = n[2] < 0 ? mul(n, -1) : n;
  const sin = Math.hypot(up[0], up[1]);
  const faceOn = sin < FACE_ON;
  const heading: Vec3 = faceOn ? [1, 0, 0] : [up[0] / sin, up[1] / sin, 0];
  const minor: Vec3 = faceOn
    ? cross(n, heading)
    : mul(add(DISK_AXIS, n, -n[2]), 1 / Math.hypot(...add(DISK_AXIS, n, -n[2])));
  const major: Vec3 = faceOn ? heading : cross(n, minor);

  // Closest point to the centre; a ray through the centre has none, so its direction comes from the azimuth.
  let anchor = add(p0, n, -start);
  const b = Math.hypot(...anchor);
  const newB = Math.max(0, b + dB);
  if (b > 1e-6) {
    anchor = turn(mul(anchor, newB / b), n, faceOn ? dAz : -dAz);
  } else {
    const az = (to.azimuthDeg * Math.PI) / 180;
    anchor = mul(add(mul(major, Math.cos(az)), minor, Math.sin(az)), newB);
  }
  const tilt = cross(DISK_AXIS, heading);
  const dir = turn(n, tilt, dInc);
  anchor = turn(anchor, tilt, dInc);
  return { p0: add(anchor, dir, start), p1: add(anchor, dir, end) };
}

/** Inclination and sky azimuth of a line in the disk frame, as the library states them. */
export function rayAngles(p0: Vec3, p1: Vec3): RayAngles {
  const d = add(p1, p0, -1);
  const n = mul(d, 1 / (Math.hypot(...d) || 1));
  const anchor = add(p0, n, -dot(p0, n));
  const sin = Math.hypot(n[0], n[1]);
  const inclinationDeg = (Math.atan2(sin, Math.abs(n[2])) * 180) / Math.PI;
  let az: number;
  if (sin < FACE_ON) {
    az = Math.atan2(dot(anchor, cross(n, [1, 0, 0])), anchor[0]);
  } else {
    const minor = add(DISK_AXIS, n, -n[2]);
    az = Math.atan2(dot(anchor, minor), dot(anchor, cross(n, minor)));
  }
  return { bKpc: Math.hypot(...anchor), azimuthDeg: ((az * 180) / Math.PI + 360) % 360, inclinationDeg };
}

/** The ray three angles name when no stored one is at hand: the library's convention, heading along x. */
export function rayFromAngles(to: RayAngles, halfKpc: number): { p0: Vec3; p1: Vec3 } {
  return moveRay([-halfKpc, 0, 0], [halfKpc, 0, 0], { bKpc: 0, azimuthDeg: 0, inclinationDeg: 90 }, to);
}
