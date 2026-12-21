/**
 * Wave 165A — 3D Viewport Pro-Studio Camera History, Smooth Fly-To Interpolation,
 * Scoped Undo/Redo Shortcut Resolver, and Interactive Adaptive DPR Controller.
 *
 * Kept strictly DOM-free so every state transition, sub-epsilon deduplication,
 * spherical slerp fly-to frame, keyboard guard, and adaptive DPR settle timer
 * is deterministic and unit-testable in isolation.
 */

export type CameraProjectionMode = 'persp' | 'ortho';

export interface CameraSnapshot {
  position: [number, number, number];
  target: [number, number, number];
  up: [number, number, number];
  fov: number;
  projection: CameraProjectionMode;
  orthoZoom?: number;
  orthoTop?: number;
  preset?: string | null;
}

export interface CameraHistoryEpsilon {
  position?: number;
  target?: number;
  up?: number;
  fov?: number;
  orthoZoom?: number;
  orthoTop?: number;
}

export interface CameraHistoryOptions {
  /** Maximum number of camera snapshots retained (default: 50). */
  maxEntries?: number;
  /** Sub-epsilon thresholds for deduplicating jitter / tiny drags. */
  epsilon?: CameraHistoryEpsilon;
}

export interface CameraHistoryShortcutKeyLike {
  key: string;
  code?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
}

export type CameraHistoryShortcutAction = 'undo' | 'redo';

export interface InteractiveDprDirectiveLike {
  dprScale: number;
  interactiveDprScale: number;
}

export interface InteractiveDprControllerOptions {
  /** Settle delay in ms after drag end / wheel burst before restoring full DPR (default: 120). */
  settleMs?: number;
  /** Callback fired on active/restored transitions. */
  onActiveChange: (active: boolean) => void;
  /** Optional timer injectors for deterministic unit testing. */
  scheduleTimer?: (fn: () => void, ms: number) => number;
  cancelTimer?: (id: number) => void;
}

export const DEFAULT_CAMERA_HISTORY_LIMIT = 50;
export const CAMERA_FLY_TO_DURATION_MS = 280;
export const DEFAULT_INTERACTIVE_DPR_CAP = 1.0;
export const DEFAULT_INTERACTIVE_DPR_SETTLE_MS = 120;

export const DEFAULT_CAMERA_EPSILON: Required<CameraHistoryEpsilon> = {
  position: 1e-3,
  target: 1e-3,
  up: 1e-3,
  fov: 1e-2,
  orthoZoom: 1e-3,
  orthoTop: 1e-3,
};

function isFiniteVec3(v: unknown): v is [number, number, number] {
  return (
    Array.isArray(v) &&
    v.length === 3 &&
    typeof v[0] === 'number' &&
    typeof v[1] === 'number' &&
    typeof v[2] === 'number' &&
    Number.isFinite(v[0]) &&
    Number.isFinite(v[1]) &&
    Number.isFinite(v[2])
  );
}

function vec3Dist(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function vec3Sub(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
): [number, number, number] {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function vec3Len(v: readonly [number, number, number]): number {
  return Math.hypot(v[0], v[1], v[2]);
}

function vec3Normalize(
  v: readonly [number, number, number],
  fallback: readonly [number, number, number] = [0, 0, 1],
): [number, number, number] {
  if (!isFiniteVec3(v)) {
    return [fallback[0], fallback[1], fallback[2]];
  }
  const len = vec3Len(v);
  if (!Number.isFinite(len) || len <= 1e-9) {
    return [fallback[0], fallback[1], fallback[2]];
  }
  return [v[0] / len, v[1] / len, v[2] / len];
}

function vec3Dot(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function vec3Cross(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
): [number, number, number] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function clamp(v: number, lo: number, hi: number): number {
  if (Number.isNaN(v)) return lo;
  return v < lo ? lo : v > hi ? hi : v;
}

function safeEps(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
}

/**
 * Rotate unit vector `v` around unit axis `axis` by `angleRad` (Rodrigues' formula).
 */
function rotateAroundAxis(
  v: readonly [number, number, number],
  axis: readonly [number, number, number],
  angleRad: number,
): [number, number, number] {
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  const kDotV = vec3Dot(axis, v);
  const kCrossV = vec3Cross(axis, v);
  return [
    v[0] * c + kCrossV[0] * s + axis[0] * kDotV * (1 - c),
    v[1] * c + kCrossV[1] * s + axis[1] * kDotV * (1 - c),
    v[2] * c + kCrossV[2] * s + axis[2] * kDotV * (1 - c),
  ];
}

/**
 * Spherical linear interpolation between two unit direction vectors.
 * Handles near-identical and antipodal vectors without NaN or gimbal-lock flips.
 */
function slerpUnitVec3(
  d0: readonly [number, number, number],
  d1: readonly [number, number, number],
  t: number,
  fallbackAxis: readonly [number, number, number] = [0, 1, 0],
): [number, number, number] {
  const dot = clamp(vec3Dot(d0, d1), -1, 1);
  if (dot > 0.9998) {
    return vec3Normalize([lerp(d0[0], d1[0], t), lerp(d0[1], d1[1], t), lerp(d0[2], d1[2], t)], d1);
  }
  if (dot < -0.9998) {
    let axis = vec3Cross(d0, fallbackAxis);
    if (vec3Len(axis) < 1e-6) {
      axis = vec3Cross(d0, [0, 1, 0]);
    }
    if (vec3Len(axis) < 1e-6) {
      axis = vec3Cross(d0, [1, 0, 0]);
    }
    const unitAxis = vec3Normalize(axis, [0, 1, 0]);
    return vec3Normalize(rotateAroundAxis(d0, unitAxis, Math.PI * t), d1);
  }
  const omega = Math.acos(dot);
  const sinO = Math.sin(omega);
  const w0 = Math.sin((1 - t) * omega) / sinO;
  const w1 = Math.sin(t * omega) / sinO;
  return vec3Normalize(
    [d0[0] * w0 + d1[0] * w1, d0[1] * w0 + d1[1] * w1, d0[2] * w0 + d1[2] * w1],
    d1,
  );
}

/**
 * Validate and defensively clone a camera snapshot.
 * Returns `null` if required vectors are malformed or degenerate.
 */
export function cloneCameraSnapshot(snap: CameraSnapshot): CameraSnapshot {
  const out: CameraSnapshot = {
    position: [snap.position[0], snap.position[1], snap.position[2]],
    target: [snap.target[0], snap.target[1], snap.target[2]],
    up: [snap.up[0], snap.up[1], snap.up[2]],
    fov: snap.fov,
    projection: snap.projection === 'ortho' ? 'ortho' : 'persp',
  };
  if (typeof snap.orthoZoom === 'number' && Number.isFinite(snap.orthoZoom) && snap.orthoZoom > 0) {
    out.orthoZoom = snap.orthoZoom;
  }
  if (typeof snap.orthoTop === 'number' && Number.isFinite(snap.orthoTop) && snap.orthoTop > 0) {
    out.orthoTop = snap.orthoTop;
  }
  if (typeof snap.preset === 'string' || snap.preset === null) {
    out.preset = snap.preset;
  }
  return out;
}

export function isValidCameraSnapshot(snap: unknown): snap is CameraSnapshot {
  if (!snap || typeof snap !== 'object') return false;
  const r = snap as Record<string, unknown>;
  if (!isFiniteVec3(r.position) || !isFiniteVec3(r.target) || !isFiniteVec3(r.up)) return false;
  const dist = vec3Dist(r.position, r.target);
  if (!Number.isFinite(dist) || dist <= 1e-9) return false;
  const upLen = vec3Len(r.up);
  if (!Number.isFinite(upLen) || upLen <= 1e-9) return false;
  if (typeof r.fov !== 'number' || !Number.isFinite(r.fov) || r.fov <= 0) return false;
  if (r.projection !== 'persp' && r.projection !== 'ortho') return false;
  if (r.orthoZoom !== undefined && (typeof r.orthoZoom !== 'number' || !Number.isFinite(r.orthoZoom) || r.orthoZoom <= 0)) {
    return false;
  }
  if (r.orthoTop !== undefined && (typeof r.orthoTop !== 'number' || !Number.isFinite(r.orthoTop) || r.orthoTop <= 0)) {
    return false;
  }
  if (r.preset !== undefined && r.preset !== null && typeof r.preset !== 'string') return false;
  return true;
}

/**
 * Compare two camera snapshots within sub-epsilon tolerance so tiny pointer
 * jitter or duplicate postMessage echoes do not pollute the undo stack.
 */
export function cameraSnapshotEquals(
  a: CameraSnapshot,
  b: CameraSnapshot,
  epsilon?: CameraHistoryEpsilon,
): boolean {
  if (!isValidCameraSnapshot(a) || !isValidCameraSnapshot(b)) return false;
  const eps: Required<CameraHistoryEpsilon> = {
    position: safeEps(epsilon?.position, DEFAULT_CAMERA_EPSILON.position),
    target: safeEps(epsilon?.target, DEFAULT_CAMERA_EPSILON.target),
    up: safeEps(epsilon?.up, DEFAULT_CAMERA_EPSILON.up),
    fov: safeEps(epsilon?.fov, DEFAULT_CAMERA_EPSILON.fov),
    orthoZoom: safeEps(epsilon?.orthoZoom, DEFAULT_CAMERA_EPSILON.orthoZoom),
    orthoTop: safeEps(epsilon?.orthoTop, DEFAULT_CAMERA_EPSILON.orthoTop),
  };

  if (a.projection !== b.projection) return false;
  if (Math.abs(a.fov - b.fov) > eps.fov) return false;

  // Scale position/target tolerance slightly for large distances so sub-millimeter
  // jitter at 1000 kpc is still treated as identical while small-scale moves record.
  const distScale = Math.max(1, vec3Dist(a.position, a.target) * 1e-4);
  if (!Number.isFinite(distScale)) return false;
  if (vec3Dist(a.position, b.position) > eps.position * distScale) return false;
  if (vec3Dist(a.target, b.target) > eps.target * distScale) return false;

  const ua = vec3Normalize(a.up);
  const ub = vec3Normalize(b.up);
  if (vec3Dist(ua, ub) > eps.up) return false;

  if (a.orthoZoom !== undefined || b.orthoZoom !== undefined) {
    if (a.orthoZoom === undefined || b.orthoZoom === undefined) return false;
    if (Math.abs(a.orthoZoom - b.orthoZoom) > eps.orthoZoom) return false;
  }
  if (a.orthoTop !== undefined || b.orthoTop !== undefined) {
    if (a.orthoTop === undefined || b.orthoTop === undefined) return false;
    if (Math.abs(a.orthoTop - b.orthoTop) > eps.orthoTop) return false;
  }
  return true;
}

/**
 * Bounded 3D camera history stack (default 50 snapshots) with sub-epsilon
 * deduplication and redo-branch truncation on new user moves.
 */
export class CameraHistory {
  private readonly maxEntries: number;
  private readonly epsilon: CameraHistoryEpsilon;
  private stack: CameraSnapshot[] = [];
  private cursor = -1;

  constructor(options?: CameraHistoryOptions | number) {
    if (typeof options === 'number') {
      this.maxEntries = Math.max(2, Math.floor(Number.isFinite(options) ? options : DEFAULT_CAMERA_HISTORY_LIMIT));
      this.epsilon = {};
    } else {
      const rawMax = options?.maxEntries ?? DEFAULT_CAMERA_HISTORY_LIMIT;
      this.maxEntries = Math.max(2, Math.floor(Number.isFinite(rawMax) ? rawMax : DEFAULT_CAMERA_HISTORY_LIMIT));
      this.epsilon = options?.epsilon ? { ...options.epsilon } : {};
    }
  }

  /**
   * Record a camera snapshot. Returns `true` if a new entry was pushed, or
   * `false` if the snapshot was invalid or within epsilon of the current entry.
   */
  record(snapshot: CameraSnapshot): boolean {
    if (!isValidCameraSnapshot(snapshot)) return false;
    const cloned = cloneCameraSnapshot(snapshot);
    const cur = this.cursor >= 0 ? this.stack[this.cursor] : null;
    if (cur && cameraSnapshotEquals(cur, cloned, this.epsilon)) {
      return false;
    }
    // Truncate any forward redo branch when recording a new camera move.
    if (this.cursor < this.stack.length - 1) {
      this.stack = this.stack.slice(0, this.cursor + 1);
    }
    this.stack.push(cloned);
    if (this.stack.length > this.maxEntries) {
      const overflow = this.stack.length - this.maxEntries;
      this.stack = this.stack.slice(overflow);
    }
    this.cursor = this.stack.length - 1;
    return true;
  }

  /** Alias for `record(snapshot)`. */
  push(snapshot: CameraSnapshot): boolean {
    return this.record(snapshot);
  }

  canUndo(): boolean {
    return this.cursor > 0;
  }

  canRedo(): boolean {
    return this.cursor >= 0 && this.cursor < this.stack.length - 1;
  }

  undo(): CameraSnapshot | null {
    if (!this.canUndo()) return null;
    this.cursor -= 1;
    return cloneCameraSnapshot(this.stack[this.cursor]);
  }

  redo(): CameraSnapshot | null {
    if (!this.canRedo()) return null;
    this.cursor += 1;
    return cloneCameraSnapshot(this.stack[this.cursor]);
  }

  current(): CameraSnapshot | null {
    if (this.cursor < 0 || this.cursor >= this.stack.length) return null;
    return cloneCameraSnapshot(this.stack[this.cursor]);
  }

  size(): number {
    return this.stack.length;
  }

  index(): number {
    return this.cursor;
  }

  getMaxEntries(): number {
    return this.maxEntries;
  }

  entries(): CameraSnapshot[] {
    return this.stack.map((entry) => cloneCameraSnapshot(entry));
  }

  clear(): void {
    this.stack = [];
    this.cursor = -1;
  }
}

/**
 * Cubic ease-out curve (`1 - (1 - t)^3`), clamped to `[0, 1]`.
 */
export function cubicEaseOut(rawT: number): number {
  const t = clamp(rawT, 0, 1);
  const inv = 1 - t;
  return 1 - inv * inv * inv;
}

/**
 * Smoothly interpolate between two `CameraSnapshot` poses using cubic ease-out
 * and spherical direction slerp around the interpolated target so the camera
 * glides along an arc rather than cutting straight through the galaxy core.
 */
export function interpolateCameraSnapshot(
  from: CameraSnapshot,
  to: CameraSnapshot,
  rawT: number,
): CameraSnapshot {
  if (Number.isNaN(rawT) || rawT <= 0) return cloneCameraSnapshot(from);
  if (rawT >= 1) return cloneCameraSnapshot(to);

  const e = cubicEaseOut(rawT);

  const off0 = vec3Sub(from.position, from.target);
  const off1 = vec3Sub(to.position, to.target);
  const r0 = Math.max(1e-6, vec3Len(off0));
  const r1 = Math.max(1e-6, vec3Len(off1));
  const dir0 = vec3Normalize(off0, [0, 0, 1]);
  const dir1 = vec3Normalize(off1, [0, 0, 1]);

  const target: [number, number, number] = [
    lerp(from.target[0], to.target[0], e),
    lerp(from.target[1], to.target[1], e),
    lerp(from.target[2], to.target[2], e),
  ];
  const dir = slerpUnitVec3(dir0, dir1, e, vec3Normalize(from.up, [0, 1, 0]));
  const radius = lerp(r0, r1, e);
  const position: [number, number, number] = [
    target[0] + dir[0] * radius,
    target[1] + dir[1] * radius,
    target[2] + dir[2] * radius,
  ];

  const up0 = vec3Normalize(from.up, [0, 1, 0]);
  const up1 = vec3Normalize(to.up, [0, 1, 0]);
  const up = slerpUnitVec3(up0, up1, e, dir);

  const out: CameraSnapshot = {
    position,
    target,
    up,
    fov: lerp(from.fov, to.fov, e),
    projection: e < 0.5 ? from.projection : to.projection,
    preset: to.preset,
  };

  if (from.orthoZoom !== undefined && to.orthoZoom !== undefined) {
    out.orthoZoom = lerp(from.orthoZoom, to.orthoZoom, e);
  } else if (to.orthoZoom !== undefined) {
    out.orthoZoom = to.orthoZoom;
  } else if (from.orthoZoom !== undefined) {
    out.orthoZoom = from.orthoZoom;
  }

  if (from.orthoTop !== undefined && to.orthoTop !== undefined) {
    out.orthoTop = lerp(from.orthoTop, to.orthoTop, e);
  } else if (to.orthoTop !== undefined) {
    out.orthoTop = to.orthoTop;
  } else if (from.orthoTop !== undefined) {
    out.orthoTop = from.orthoTop;
  }

  return out;
}

/**
 * Resolve scoped 3D camera history keyboard shortcuts:
 * - `Ctrl/Cmd + Z` -> `'undo'`
 * - `Ctrl/Cmd + Shift + Z` or `Ctrl + Y` -> `'redo'`
 *
 * Returns `null` when Alt is held or the key is unrelated.
 */
export function resolveCameraHistoryShortcut(
  ev: CameraHistoryShortcutKeyLike,
): CameraHistoryShortcutAction | null {
  if (ev.altKey) return null;
  const mod = Boolean(ev.ctrlKey || ev.metaKey);
  if (!mod) return null;

  const key = (ev.key || '').toLowerCase();
  if (key === 'z') {
    return ev.shiftKey ? 'redo' : 'undo';
  }
  if (key === 'y' && ev.ctrlKey && !ev.metaKey && !ev.shiftKey) {
    return 'redo';
  }
  return null;
}

/**
 * Compute an interactive anti-lag adaptive quality directive by capping the
 * render DPR to `min(base.dprScale, interactiveCap)` during active orbit/pan/zoom
 * interactions (useful over SSH port-forwarding or software WebGL).
 */
export function computeInteractiveDprDirective<T extends InteractiveDprDirectiveLike>(
  base: T,
  interactiveCap = DEFAULT_INTERACTIVE_DPR_CAP,
): T {
  const cap = clamp(interactiveCap, 0.5, 2.0);
  const rawDpr = Number.isFinite(base.dprScale) ? base.dprScale : cap;
  const nextDpr = Math.max(0.5, Math.min(rawDpr, cap));
  const rawInteractive = Number.isFinite(base.interactiveDprScale) ? base.interactiveDprScale : nextDpr;
  const nextInteractiveDpr = Math.max(0.5, Math.min(rawInteractive, nextDpr));
  return {
    ...base,
    dprScale: nextDpr,
    interactiveDprScale: nextInteractiveDpr,
  };
}

/**
 * Coordinates interactive DPR scaling during active pointer drag or wheel zoom
 * bursts, smoothly restoring full crisp HiDPI DPR after `settleMs` (~120ms) of
 * inactivity.
 */
export class InteractiveDprController {
  private readonly settleMs: number;
  private readonly onActiveChange: (active: boolean) => void;
  private readonly scheduleTimer: (fn: () => void, ms: number) => number;
  private readonly cancelTimer: (id: number) => void;
  private dragging = false;
  private active = false;
  private settleTimer: number | null = null;
  private disposed = false;

  constructor(opts: InteractiveDprControllerOptions) {
    const rawSettle = opts.settleMs;
    this.settleMs =
      typeof rawSettle === 'number' && Number.isFinite(rawSettle)
        ? Math.max(0, Math.round(rawSettle))
        : DEFAULT_INTERACTIVE_DPR_SETTLE_MS;
    this.onActiveChange = opts.onActiveChange;
    this.scheduleTimer =
      opts.scheduleTimer ??
      ((fn, ms) => (typeof window !== 'undefined' ? window.setTimeout(fn, ms) : Number(setTimeout(fn, ms))));
    this.cancelTimer =
      opts.cancelTimer ??
      ((id) => {
        if (typeof window !== 'undefined') window.clearTimeout(id);
        else clearTimeout(id);
      });
  }

  private clearSettleTimer(): void {
    if (this.settleTimer !== null) {
      this.cancelTimer(this.settleTimer);
      this.settleTimer = null;
    }
  }

  private setActive(next: boolean): void {
    if (this.disposed || this.active === next) return;
    this.active = next;
    this.onActiveChange(next);
  }

  private scheduleRestore(): void {
    this.clearSettleTimer();
    if (this.disposed || this.dragging || !this.active) return;
    this.settleTimer = this.scheduleTimer(() => {
      this.settleTimer = null;
      if (!this.dragging) {
        this.setActive(false);
      }
    }, this.settleMs);
  }

  /** Call on pointerdown inside the 3D viewport to enter low-DPR drag mode. */
  beginDrag(): void {
    if (this.disposed) return;
    this.dragging = true;
    this.clearSettleTimer();
    this.setActive(true);
  }

  /** Call on pointerup / pointercancel to schedule crisp HiDPI DPR restoration. */
  endDrag(): void {
    if (this.disposed) return;
    if (!this.dragging) return;
    this.dragging = false;
    this.scheduleRestore();
  }

  /** Call on wheel zoom bursts to temporarily drop DPR and debounce restoration. */
  pulseWheel(): void {
    if (this.disposed) return;
    this.setActive(true);
    if (!this.dragging) {
      this.scheduleRestore();
    }
  }

  isActive(): boolean {
    return this.active;
  }

  isDragging(): boolean {
    return this.dragging;
  }

  dispose(): void {
    this.disposed = true;
    this.dragging = false;
    this.clearSettleTimer();
    this.active = false;
  }
}
