// Pure math for head and tilt control of the 3D view (headctl.js): pose from the Face Landmarker's facial transformation
// matrix, a One Euro filter, the dead zone and sensitivity map, the off-axis (head-coupled) projection and the tilt pose.
// No DOM, no three.js, so tests/js/headctl_unit.mjs runs it in node.
//
// Pose = {yaw, pitch, roll} in degrees, yaw > 0 when the head turns to the person's right, pitch > 0 when they look up;
// {x, y, z} in cm, x to the person's right, y up, z the eye-to-camera distance. MediaPipe's face geometry space is the
// unmirrored camera frame (x to the image right, y up, z toward the viewer), so a face in front of the camera has z < 0,
// the person's right is the image's left (-x), and the face's +z axis tips toward -x when they turn right.

export const D2R = Math.PI / 180, R2D = 180 / Math.PI;

const EYE4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const fin = (v, fb = 0) => (Number.isFinite(v) ? v : fb);
const nz = v => (v === 0 ? 0 : v);
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** Pose from a 4x4 column-major matrix (16 numbers, as MediaPipe's Matrix.data). */
export function poseFromMatrix(m) {
  if (!m || typeof m !== "object" || typeof m.length !== "number" || m.length < 16) return null;
  for (let i = 0; i < 16; i++) if (!Number.isFinite(m[i])) return null;
  const s = Math.hypot(m[0], m[1], m[2]);                   // the canonical face model can carry a uniform scale
  if (!Number.isFinite(s) || s <= 1e-12) return null;
  const r = i => m[i] / s;                                   // r(col*4+row)
  const R10 = r(1), R11 = r(5), R12 = r(9), R02 = r(8), R22 = r(10);
  if (!Number.isFinite(R10) || !Number.isFinite(R11) || !Number.isFinite(R12) || !Number.isFinite(R02) || !Number.isFinite(R22)) return null;
  const pitch = -Math.asin(Math.max(-1, Math.min(1, -R12))) * R2D;   // raw R = Ry(-yaw) Rx(-pitch) Rz(roll)
  const yaw = -Math.atan2(R02, R22) * R2D, roll = Math.atan2(R10, R11) * R2D;
  if (!Number.isFinite(yaw) || !Number.isFinite(pitch) || !Number.isFinite(roll)) return null;
  return {yaw: nz(yaw), pitch: nz(pitch), roll: nz(roll), x: nz(-m[12]), y: nz(m[13]), z: nz(-m[14])};
}

/** The matrix poseFromMatrix inverts (tests, and a check of the angle order). */
export function matrixFromPose(pose = {}, scale = 1) {
  const p = pose && typeof pose === "object" ? pose : {};
  const yaw = fin(p.yaw, 0), pitch = fin(p.pitch, 0), roll = fin(p.roll, 0);
  const x = fin(p.x, 0), y = fin(p.y, 0), z = fin(p.z, 50);
  const sc = Number.isFinite(scale) && scale !== 0 ? scale : 1;
  const [cy, sy, cx, sx, cz, sz] = [-yaw, -yaw, -pitch, -pitch, roll, roll].map((a, i) => (i % 2 ? Math.sin : Math.cos)(a * D2R));
  const Ry = [[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]], Rx = [[1, 0, 0], [0, cx, -sx], [0, sx, cx]], Rz = [[cz, -sz, 0], [sz, cz, 0], [0, 0, 1]];
  const mul = (A, B) => A.map((row, i) => B[0].map((_, j) => row.reduce((t, _, k) => t + A[i][k] * B[k][j], 0)));
  const R = mul(mul(Ry, Rx), Rz), out = Array.from({length: 16}, () => 0);
  for (let c = 0; c < 3; c++) for (let rw = 0; rw < 3; rw++) out[c * 4 + rw] = nz(R[rw][c] * sc);
  out[12] = nz(-x); out[13] = nz(y); out[14] = nz(-z); out[15] = 1;
  return out.every(Number.isFinite) ? out : EYE4.slice();
}

/** One Euro filter (Casiez, Roussel and Vogel 2012): a low-pass whose cutoff rises with speed. t in seconds. */
export function oneEuro(opts = {}) {
  const o = opts && typeof opts === "object" ? opts : {};
  const minCutoff = Number.isFinite(o.minCutoff) && o.minCutoff > 0 ? o.minCutoff : 1;
  const beta = Number.isFinite(o.beta) && o.beta >= 0 ? o.beta : 0.02;
  const dCutoff = Number.isFinite(o.dCutoff) && o.dCutoff > 0 ? o.dCutoff : 1;
  let xPrev = null, dxPrev = 0, tPrev = 0;
  const alpha = (fc, dt) => {
    if (!(fc > 0) || !(dt > 0)) return 0;
    const tau = 2 * Math.PI * fc * dt;
    if (!Number.isFinite(tau)) return 1;
    return tau / (1 + tau);
  };
  return {
    filter(x, t) {
      if (!Number.isFinite(x) || !Number.isFinite(t)) return xPrev === null ? 0 : xPrev;
      if (xPrev === null) { xPrev = x; tPrev = t; return xPrev; }
      if (!(t > tPrev)) return xPrev;
      const dt = t - tPrev, dx = (x - xPrev) / dt;
      if (!Number.isFinite(dx)) return xPrev;
      const aD = alpha(dCutoff, dt);
      const nextDx = aD * dx + (1 - aD) * dxPrev;
      const a = alpha(minCutoff + beta * Math.abs(nextDx), dt);
      const nextX = a * x + (1 - a) * xPrev;
      if (!Number.isFinite(nextDx) || !Number.isFinite(nextX)) return xPrev;
      dxPrev = nextDx; xPrev = nextX; tPrev = t; return xPrev;
    },
    reset() { xPrev = null; dxPrev = 0; tPrev = 0; },
  };
}

/** Dead zone then a linear gain: |v| <= dead gives 0, beyond it the excess times gain (continuous at the edge). */
export const deadGain = (v, dead, gain) => {
  if (!Number.isFinite(v) || !Number.isFinite(dead) || !Number.isFinite(gain)) return 0;
  const d = Math.max(0, dead), av = Math.abs(v);
  if (av <= d) return 0;
  const out = Math.sign(v) * (av - d) * gain;
  return Number.isFinite(out) ? nz(out) : 0;
};
export const clamp = (v, lo, hi) => {
  const a = Number.isFinite(lo) ? lo : -Infinity;
  const b = Number.isFinite(hi) ? hi : Infinity;
  const min = a <= b ? a : b;
  const max = a <= b ? b : a;
  if (typeof v !== "number" || Number.isNaN(v)) {
    if (min <= 0 && max >= 0) return 0;
    return Number.isFinite(min) ? min : Number.isFinite(max) ? max : 0;
  }
  return Math.min(max, Math.max(min, v));
};

/** Orbit mode: pose relative to the neutral pose -> {yaw, pitch} view turn in degrees and a zoom factor (> 1 = farther).
 *  Position mapping: the view follows the head, so a neutral head means the start view. */
export function orbitMap(p, ref, opts = {}) {
  if (!p || typeof p !== "object" || !ref || typeof ref !== "object") return {yaw: 0, pitch: 0, zoom: 1};
  const o = opts && typeof opts === "object" ? opts : {};
  const sens = Number.isFinite(o.sens) && o.sens >= 0 ? o.sens : 1;
  const invert = !!o.invert;
  const dead = Number.isFinite(o.dead) && o.dead >= 0 ? o.dead : 3;
  const gain = Number.isFinite(o.gain) ? o.gain : 2.5;
  const maxDeg = Number.isFinite(o.maxDeg) && o.maxDeg >= 0 ? o.maxDeg : 80;
  const zoomGain = Number.isFinite(o.zoomGain) ? o.zoomGain : 1.5;
  const zoomDead = Number.isFinite(o.zoomDead) && o.zoomDead >= 0 ? o.zoomDead : 0.04;
  const s = invert ? -1 : 1;
  const yaw = nz(clamp(s * deadGain(p.yaw - ref.yaw, dead, gain * sens), -maxDeg, maxDeg));
  const pitch = nz(clamp(s * deadGain(p.pitch - ref.pitch, dead, gain * sens), -maxDeg, maxDeg));
  const zOk = Number.isFinite(ref.z) && ref.z > 0 && Number.isFinite(p.z) && p.z > 0;
  const rawR = zOk ? Math.log(p.z / ref.z) : 0;      // leaning in: r < 0, zoom in
  const r = Number.isFinite(rawR) ? rawR : 0;
  return {yaw, pitch, zoom: Math.exp(clamp(deadGain(r, zoomDead, zoomGain * sens), -10, 10))};
}

/** Window mode: head offset from neutral -> eye offset in units of the screen's half-height (ex, ey) and the eye distance
 *  as a multiple of the start distance (ez). halfCm: the screen's assumed physical half-height. */
export function windowMap(p, ref, opts = {}) {
  if (!p || typeof p !== "object" || !ref || typeof ref !== "object") return {ex: 0, ey: 0, ez: 1};
  const o = opts && typeof opts === "object" ? opts : {};
  const sens = Number.isFinite(o.sens) ? o.sens : 1;
  const invert = !!o.invert;
  const halfCm = Number.isFinite(o.halfCm) && o.halfCm > 0 ? o.halfCm : 10;
  const dead = Number.isFinite(o.dead) && o.dead >= 0 ? o.dead : 0.3;
  const maxH = Number.isFinite(o.maxH) && o.maxH >= 0 ? o.maxH : 1.5;
  const s = invert ? -1 : 1, k = sens / halfCm;
  const zOk = Number.isFinite(ref.z) && ref.z > 0 && Number.isFinite(p.z) && p.z > 0;
  return {
    ex: nz(clamp(s * deadGain(p.x - ref.x, dead, k), -maxH, maxH)),
    ey: nz(clamp(s * deadGain(p.y - ref.y, dead, k), -maxH, maxH)),
    ez: zOk ? clamp(1 + (p.z / ref.z - 1) * sens, 0.4, 2.5) : 1,
  };
}

/** OpenGL perspective matrix for an asymmetric frustum (column-major, as glFrustum and three's makePerspective). */
export function frustum(l, r, b, t, n, f) {
  if (!Number.isFinite(l) || !Number.isFinite(r) || !Number.isFinite(b) || !Number.isFinite(t) || !Number.isFinite(n) || !Number.isFinite(f)) {
    return EYE4.slice();
  }
  const rl = r - l, tb = t - b, fn = f - n;
  if (rl === 0 || tb === 0 || fn === 0) return EYE4.slice();
  const out = [2 * n / rl, 0, 0, 0, 0, 2 * n / tb, 0, 0, (r + l) / rl, (t + b) / tb, -(f + n) / fn, -1, 0, 0, -2 * f * n / fn, 0];
  return out.every(Number.isFinite) ? out.map(nz) : EYE4.slice();
}
/** The symmetric frustum of a vertical field of view (degrees) and aspect, as three's PerspectiveCamera. */
export function symmetric(fovDeg, aspect, n, f) {
  if (!Number.isFinite(fovDeg) || fovDeg <= 0 || fovDeg >= 180 || !Number.isFinite(aspect) || aspect <= 0 || !Number.isFinite(n) || n <= 0 || !Number.isFinite(f) || f <= n) {
    return EYE4.slice();
  }
  const t = n * Math.tan(fovDeg * D2R / 2), r = t * aspect;
  return frustum(-r, r, -t, t, n, f);
}
/** Head-coupled projection: the screen is a window of half-height h (world units) at distance d in front of the start eye,
 *  centred on the view axis. The eye sits at (ex, ey) * h across and ez * d back from it; the frustum passes through the
 *  window's edges, so objects at the window plane do not move on screen and nearer or farther ones show parallax. */
export function offAxis(opts = {}) {
  const o = opts && typeof opts === "object" ? opts : {};
  const ex = fin(o.ex, 0), ey = fin(o.ey, 0);
  const ez = Number.isFinite(o.ez) && o.ez > 0 ? o.ez : 1;
  const {h, d, aspect, near, far} = o;
  if (!Number.isFinite(h) || h <= 0 || !Number.isFinite(d) || d <= 0 || !Number.isFinite(aspect) || aspect <= 0 || !Number.isFinite(near) || near <= 0 || !Number.isFinite(far) || far <= near) {
    return {m: EYE4.slice(), eye: [0, 0, 0]};
  }
  const dist = ez * d, k = near / dist, w = h * aspect, x = ex * h, y = ey * h;
  if (!Number.isFinite(dist) || dist <= 0 || !Number.isFinite(k) || !Number.isFinite(w) || !Number.isFinite(x) || !Number.isFinite(y)) {
    return {m: EYE4.slice(), eye: [0, 0, 0]};
  }
  return {m: frustum((-w - x) * k, (w - x) * k, (-h - y) * k, (h - y) * k, near, far), eye: [nz(x), nz(y), nz(dist - d)]};
}

/** Exponential smoothing step toward a target pose or offset (60 fps render-loop interpolation between tracker frames).
 *  tau: time constant in seconds (~0.045 s = 45 ms); snap: threshold below which cur snaps to target. */
export function stepToward(cur, target, dt, opts = {}) {
  if (!target || typeof target !== "object") return {val: null, moved: false};
  const o = opts && typeof opts === "object" ? opts : {};
  const tau = Number.isFinite(o.tau) && o.tau > 0 ? o.tau : 0.045;
  const snap = Number.isFinite(o.snap) && o.snap >= 0 ? o.snap : 1e-3;
  if (!cur || typeof cur !== "object" || !Number.isFinite(dt) || !(dt > 0) || dt > 0.5) {
    const val = {};
    for (const k of Object.keys(target)) {
      if (FORBIDDEN_KEYS.has(k)) continue;
      const tv = target[k];
      val[k] = Number.isFinite(tv) ? tv : (cur && typeof cur === "object" && Number.isFinite(cur[k]) ? cur[k] : 0);
    }
    return {val, moved: true};
  }
  const a = 1 - Math.exp(-dt / tau), next = {}; let moved = false;
  for (const k of Object.keys(target)) {
    if (FORBIDDEN_KEYS.has(k)) continue;
    const tv = target[k], cv = cur[k];
    if (!Number.isFinite(tv)) { next[k] = Number.isFinite(cv) ? cv : 0; continue; }
    if (!Number.isFinite(cv)) { next[k] = tv; moved = true; continue; }
    const d = tv - cv;
    if (Math.abs(d) > snap) {
      const nv = cv + a * d;
      next[k] = Number.isFinite(nv) ? nv : tv;
      moved = true;
    } else {
      next[k] = tv;
    }
  }
  return {val: next, moved};
}

/** Tilt pose from DeviceOrientationEvent beta (front-back) and gamma (left-right), rotated into screen axes by the screen
 *  orientation angle (0, 90, 180, 270). Tilting the right edge down (gamma up) turns the screen to the right, so the eye
 *  sits to its left; tilting the top toward you (beta up) leaves the eye below the screen's normal. dist: the assumed
 *  viewing distance in cm. Callers subtract the neutral pose, so only changes in tilt matter. */
export function tiltPose(beta, gamma, angle = 0, dist = 40) {
  const b = fin(beta, 0), g = fin(gamma, 0);
  const a = ((fin(angle, 0) % 360) + 360) % 360;
  const distSafe = Number.isFinite(dist) && dist > 0 ? dist : 40;
  const c = Math.round(Math.cos(a * D2R)), s = Math.round(Math.sin(a * D2R));
  const yaw = nz(c * g + s * b), pitch = nz(c * b - s * g), t = v => Math.tan(clamp(v, -60, 60) * D2R);
  return {yaw, pitch, roll: 0, x: nz(-distSafe * t(yaw)), y: nz(-distSafe * t(pitch)), z: distSafe};
}
