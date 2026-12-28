/**
 * Bounded Undo / Redo / Clear history stack and pure hit-test / drag / resize
 * geometry helpers for 2D aperture photometry regions (`Observatory2DInspector`
 * and `FitsWorkspace`).
 *
 * Kept DOM-free so every state transition, boundary condition, and geometry
 * transform is unit-testable in isolation.
 */

export interface Region2DMeta {
  label?: string;
  color?: string;
  exclude?: boolean;
}

export type Region2D =
  | ({ kind: 'circle'; cx: number; cy: number; r: number } & Region2DMeta)
  | ({ kind: 'annulus'; cx: number; cy: number; r_inner: number; r_outer: number } & Region2DMeta)
  | ({ kind: 'box'; cx: number; cy: number; width: number; height: number; angle_deg: number } & Region2DMeta)
  | ({ kind: 'ellipse'; cx: number; cy: number; rx: number; ry: number; angle_deg: number } & Region2DMeta)
  | ({ kind: 'polygon'; vertices: Array<[number, number]> } & Region2DMeta)
  | ({ kind: 'slit'; x0: number; y0: number; x1: number; y1: number; width_px: number } & Region2DMeta);

export interface ApertureSnapshot {
  regions: Region2D[];
  activeIndex: number;
}

export type ApertureHitMode = 'move' | 'resize-r' | 'resize-inner' | 'resize-outer';

export interface ApertureHitResult {
  index: number;
  mode: ApertureHitMode;
}

export interface ApertureMapBounds {
  width: number;
  height: number;
}

export interface ApertureShortcutKeyLike {
  key: string;
  code?: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

export type ApertureShortcutAction = 'undo' | 'redo' | 'delete';

export const DEFAULT_APERTURE_HISTORY_LIMIT = 50;
const MAX_APERTURE_HISTORY_LIMIT = 10_000;

function normalizeMaxSize(maxSize: number): number {
  if (typeof maxSize !== 'number' || !Number.isFinite(maxSize)) {
    return DEFAULT_APERTURE_HISTORY_LIMIT;
  }
  return Math.min(MAX_APERTURE_HISTORY_LIMIT, Math.max(1, Math.floor(maxSize)));
}

function normalizeZero(v: number): number {
  return v === 0 ? 0 : v;
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function pickRegionMeta(region: Region2DMeta): Region2DMeta {
  const meta: Region2DMeta = {};
  if (typeof region.label === 'string') meta.label = region.label;
  if (typeof region.color === 'string') meta.color = region.color;
  if (typeof region.exclude === 'boolean') meta.exclude = region.exclude;
  return meta;
}

function sanitizeRegion(raw: unknown): Region2D | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const kind = r.kind;
  if (typeof kind !== 'string') return null;
  const meta = pickRegionMeta(r as Region2DMeta);
  switch (kind) {
    case 'circle':
      if (!isFiniteNum(r.cx) || !isFiniteNum(r.cy) || !isFiniteNum(r.r) || r.r < 0) return null;
      return { kind: 'circle', cx: normalizeZero(r.cx), cy: normalizeZero(r.cy), r: normalizeZero(r.r), ...meta };
    case 'annulus':
      if (
        !isFiniteNum(r.cx) ||
        !isFiniteNum(r.cy) ||
        !isFiniteNum(r.r_inner) ||
        !isFiniteNum(r.r_outer) ||
        r.r_inner < 0 ||
        r.r_outer < r.r_inner
      ) {
        return null;
      }
      return {
        kind: 'annulus',
        cx: normalizeZero(r.cx),
        cy: normalizeZero(r.cy),
        r_inner: normalizeZero(r.r_inner),
        r_outer: normalizeZero(r.r_outer),
        ...meta,
      };
    case 'box':
      if (
        !isFiniteNum(r.cx) ||
        !isFiniteNum(r.cy) ||
        !isFiniteNum(r.width) ||
        !isFiniteNum(r.height) ||
        !isFiniteNum(r.angle_deg) ||
        r.width < 0 ||
        r.height < 0
      ) {
        return null;
      }
      return {
        kind: 'box',
        cx: normalizeZero(r.cx),
        cy: normalizeZero(r.cy),
        width: normalizeZero(r.width),
        height: normalizeZero(r.height),
        angle_deg: normalizeZero(r.angle_deg),
        ...meta,
      };
    case 'ellipse':
      if (
        !isFiniteNum(r.cx) ||
        !isFiniteNum(r.cy) ||
        !isFiniteNum(r.rx) ||
        !isFiniteNum(r.ry) ||
        !isFiniteNum(r.angle_deg) ||
        r.rx < 0 ||
        r.ry < 0
      ) {
        return null;
      }
      return {
        kind: 'ellipse',
        cx: normalizeZero(r.cx),
        cy: normalizeZero(r.cy),
        rx: normalizeZero(r.rx),
        ry: normalizeZero(r.ry),
        angle_deg: normalizeZero(r.angle_deg),
        ...meta,
      };
    case 'slit':
      if (
        !isFiniteNum(r.x0) ||
        !isFiniteNum(r.y0) ||
        !isFiniteNum(r.x1) ||
        !isFiniteNum(r.y1) ||
        !isFiniteNum(r.width_px) ||
        r.width_px < 0
      ) {
        return null;
      }
      return {
        kind: 'slit',
        x0: normalizeZero(r.x0),
        y0: normalizeZero(r.y0),
        x1: normalizeZero(r.x1),
        y1: normalizeZero(r.y1),
        width_px: normalizeZero(r.width_px),
        ...meta,
      };
    case 'polygon': {
      if (!Array.isArray(r.vertices)) return null;
      const vertices: Array<[number, number]> = [];
      for (const v of r.vertices) {
        if (!Array.isArray(v) || v.length < 2 || !isFiniteNum(v[0]) || !isFiniteNum(v[1])) {
          return null;
        }
        vertices.push([normalizeZero(v[0]), normalizeZero(v[1])]);
      }
      return { kind: 'polygon', vertices, ...meta };
    }
    default:
      return null;
  }
}

export function cloneRegion<T extends Region2D>(region: T): T {
  const sanitized = sanitizeRegion(region);
  if (sanitized) return sanitized as T;
  if (!region || typeof region !== 'object') {
    return { kind: 'polygon', vertices: [] } as unknown as T;
  }
  const meta = pickRegionMeta(region);
  if (region.kind === 'polygon') {
    const rawVerts = Array.isArray(region.vertices) ? region.vertices : [];
    const vertices: Array<[number, number]> = [];
    for (const v of rawVerts) {
      if (Array.isArray(v) && v.length >= 2 && isFiniteNum(v[0]) && isFiniteNum(v[1])) {
        vertices.push([normalizeZero(v[0]), normalizeZero(v[1])]);
      }
    }
    return { kind: 'polygon', vertices, ...meta } as T;
  }
  switch (region.kind) {
    case 'circle':
      return { kind: 'circle', cx: region.cx, cy: region.cy, r: region.r, ...meta } as T;
    case 'annulus':
      return {
        kind: 'annulus',
        cx: region.cx,
        cy: region.cy,
        r_inner: region.r_inner,
        r_outer: region.r_outer,
        ...meta,
      } as T;
    case 'box':
      return {
        kind: 'box',
        cx: region.cx,
        cy: region.cy,
        width: region.width,
        height: region.height,
        angle_deg: region.angle_deg,
        ...meta,
      } as T;
    case 'ellipse':
      return {
        kind: 'ellipse',
        cx: region.cx,
        cy: region.cy,
        rx: region.rx,
        ry: region.ry,
        angle_deg: region.angle_deg,
        ...meta,
      } as T;
    case 'slit':
      return {
        kind: 'slit',
        x0: region.x0,
        y0: region.y0,
        x1: region.x1,
        y1: region.y1,
        width_px: region.width_px,
        ...meta,
      } as T;
    default:
      return { kind: 'polygon', vertices: [], ...meta } as unknown as T;
  }
}

/** Same region on another pixel grid: centres go to `x * scale + ox`, `y * scale + oy`, sizes by `scale`. */
export function rescaleRegion(region: Region2D, scale: number, ox: number, oy: number): Region2D {
  const r = cloneRegion(region);
  const at = (x: number, y: number): [number, number] => [x * scale + ox, y * scale + oy];
  if (r.kind === 'polygon') return { ...r, vertices: r.vertices.map(([x, y]) => at(x, y)) };
  if (r.kind === 'slit') {
    const [x0, y0] = at(r.x0, r.y0);
    const [x1, y1] = at(r.x1, r.y1);
    return { ...r, x0, y0, x1, y1, width_px: r.width_px * scale };
  }
  const [cx, cy] = at(r.cx, r.cy);
  if (r.kind === 'circle') return { ...r, cx, cy, r: r.r * scale };
  if (r.kind === 'annulus') return { ...r, cx, cy, r_inner: r.r_inner * scale, r_outer: r.r_outer * scale };
  if (r.kind === 'box') return { ...r, cx, cy, width: r.width * scale, height: r.height * scale };
  return { ...r, cx, cy, rx: r.rx * scale, ry: r.ry * scale };
}

/** Pixel window `[x0, y0, x1, y1]` (ends excluded) of a `w` by `h` map that holds every pixel of the region. */
export function regionPixelWindow(region: Region2D, w: number, h: number): [number, number, number, number] {
  let pts: Array<readonly [number, number]>;
  let pad = 0;
  switch (region.kind) {
    case 'polygon':
      pts = region.vertices;
      break;
    case 'slit':
      pts = [[region.x0, region.y0], [region.x1, region.y1]];
      pad = Math.max(1, region.width_px);
      break;
    default:
      pts = [[region.cx, region.cy]];
      if (region.kind === 'circle') pad = region.r;
      else if (region.kind === 'annulus') pad = Math.max(region.r_inner, region.r_outer);
      else if (region.kind === 'ellipse') pad = Math.max(region.rx, region.ry);
      else pad = Math.hypot(region.width, region.height) / 2;
  }
  // The server reads one pixel beyond the outline; the second one allows for rounding.
  const range = (axis: 0 | 1, size: number): [number, number] => {
    let lo = Infinity;
    let hi = -Infinity;
    for (const p of pts) {
      lo = Math.min(lo, p[axis] - pad);
      hi = Math.max(hi, p[axis] + pad);
    }
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) return [0, 1];
    const start = Math.min(size - 1, Math.max(0, Math.floor(lo) - 2));
    return [start, Math.max(start + 1, Math.min(size, Math.ceil(hi) + 2))];
  };
  const [x0, x1] = range(0, w);
  const [y0, y1] = range(1, h);
  return [x0, y0, x1, y1];
}

export function cloneRegions(regions: readonly Region2D[]): Region2D[] {
  if (!Array.isArray(regions)) return [];
  const out: Region2D[] = [];
  for (const r of regions) {
    const clean = sanitizeRegion(r);
    if (clean) out.push(clean);
  }
  return out;
}

function numClose(a: number, b: number, eps = 1e-6): boolean {
  if (Number.isNaN(a) && Number.isNaN(b)) return true;
  if (!Number.isFinite(a) || !Number.isFinite(b)) return a === b;
  const safeEps = Number.isFinite(eps) && eps >= 0 ? eps : 1e-6;
  return Math.abs(a - b) <= safeEps;
}

export function regionEquals(a: Region2D, b: Region2D): boolean {
  if (!a || typeof a !== 'object' || !b || typeof b !== 'object') return false;
  if (a.kind !== b.kind) return false;
  if (a.label !== b.label || a.color !== b.color || (a.exclude === true) !== (b.exclude === true)) {
    return false;
  }
  switch (a.kind) {
    case 'circle': {
      const bb = b as Extract<Region2D, { kind: 'circle' }>;
      return numClose(a.cx, bb.cx) && numClose(a.cy, bb.cy) && numClose(a.r, bb.r);
    }
    case 'annulus': {
      const bb = b as Extract<Region2D, { kind: 'annulus' }>;
      return (
        numClose(a.cx, bb.cx) &&
        numClose(a.cy, bb.cy) &&
        numClose(a.r_inner, bb.r_inner) &&
        numClose(a.r_outer, bb.r_outer)
      );
    }
    case 'box': {
      const bb = b as Extract<Region2D, { kind: 'box' }>;
      return (
        numClose(a.cx, bb.cx) &&
        numClose(a.cy, bb.cy) &&
        numClose(a.width, bb.width) &&
        numClose(a.height, bb.height) &&
        numClose(a.angle_deg, bb.angle_deg)
      );
    }
    case 'ellipse': {
      const bb = b as Extract<Region2D, { kind: 'ellipse' }>;
      return (
        numClose(a.cx, bb.cx) &&
        numClose(a.cy, bb.cy) &&
        numClose(a.rx, bb.rx) &&
        numClose(a.ry, bb.ry) &&
        numClose(a.angle_deg, bb.angle_deg)
      );
    }
    case 'slit': {
      const bb = b as Extract<Region2D, { kind: 'slit' }>;
      return (
        numClose(a.x0, bb.x0) &&
        numClose(a.y0, bb.y0) &&
        numClose(a.x1, bb.x1) &&
        numClose(a.y1, bb.y1) &&
        numClose(a.width_px, bb.width_px)
      );
    }
    case 'polygon': {
      const bb = b as Extract<Region2D, { kind: 'polygon' }>;
      if (!Array.isArray(a.vertices) || !Array.isArray(bb.vertices)) return false;
      if (a.vertices.length !== bb.vertices.length) return false;
      for (let i = 0; i < a.vertices.length; i++) {
        const va = a.vertices[i];
        const vb = bb.vertices[i];
        if (!Array.isArray(va) || !Array.isArray(vb) || va.length < 2 || vb.length < 2) {
          return false;
        }
        if (!numClose(va[0], vb[0]) || !numClose(va[1], vb[1])) {
          return false;
        }
      }
      return true;
    }
    default:
      return false;
  }
}

export function regionsEqual(a: readonly Region2D[], b: readonly Region2D[]): boolean {
  if (!Array.isArray(a) || !Array.isArray(b)) return false;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!regionEquals(a[i], b[i])) return false;
  }
  return true;
}

export function snapshotsEqual(a: ApertureSnapshot, b: ApertureSnapshot): boolean {
  if (!a || typeof a !== 'object' || !b || typeof b !== 'object') return false;
  return a.activeIndex === b.activeIndex && regionsEqual(a.regions, b.regions);
}

function cloneSnapshot(snap: ApertureSnapshot): ApertureSnapshot {
  if (!snap || typeof snap !== 'object') {
    return { regions: [], activeIndex: -1 };
  }
  const rawRegions = snap.regions;
  if (!Array.isArray(rawRegions) || rawRegions.length === 0) {
    return { regions: [], activeIndex: -1 };
  }
  const rawActive = snap.activeIndex;
  const hasValidActiveNum =
    typeof rawActive === 'number' && Number.isFinite(rawActive) && rawActive >= 0;
  const origIdx = hasValidActiveNum ? Math.floor(rawActive) : -1;

  const regions: Region2D[] = [];
  let remappedActive = -1;
  for (let i = 0; i < rawRegions.length; i++) {
    const clean = sanitizeRegion(rawRegions[i]);
    if (!clean) continue;
    if (i === origIdx) {
      remappedActive = regions.length;
    }
    regions.push(clean);
  }

  let activeIndex = -1;
  if (regions.length > 0 && hasValidActiveNum) {
    if (origIdx < rawRegions.length) {
      activeIndex = remappedActive;
    } else {
      activeIndex = regions.length - 1;
    }
  }
  return {
    regions,
    activeIndex: activeIndex === 0 ? 0 : activeIndex,
  };
}

/**
 * Bounded immutable-snapshot history stack for 2D apertures & regions.
 * Every committed state is deep-cloned so live pointer drags never mutate
 * previously recorded snapshots.
 */
export class ApertureHistory {
  private readonly _maxSize: number;
  private undoStack: ApertureSnapshot[] = [];
  private redoStack: ApertureSnapshot[] = [];
  private present: ApertureSnapshot;

  constructor(maxSize = DEFAULT_APERTURE_HISTORY_LIMIT, initial?: ApertureSnapshot) {
    this._maxSize = normalizeMaxSize(maxSize);
    this.present = initial
      ? cloneSnapshot(initial)
      : { regions: [], activeIndex: -1 };
  }

  get maxSize(): number {
    return this._maxSize;
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  get undoCount(): number {
    return this.undoStack.length;
  }

  get redoCount(): number {
    return this.redoStack.length;
  }

  get count(): number {
    return this.present.regions.length;
  }

  current(): ApertureSnapshot {
    return cloneSnapshot(this.present);
  }

  /**
   * Commit a new snapshot. Returns `false` if the snapshot is identical to
   * the current state (preventing duplicate no-op undo entries).
   */
  commit(regions: readonly Region2D[], activeIndex: number): boolean {
    const next = cloneSnapshot({ regions: regions as Region2D[], activeIndex });
    if (snapshotsEqual(this.present, next)) {
      return false;
    }
    this.undoStack.push(cloneSnapshot(this.present));
    if (this.undoStack.length > this._maxSize) {
      this.undoStack.splice(0, this.undoStack.length - this._maxSize);
    }
    this.present = next;
    this.redoStack = [];
    return true;
  }

  /** Add a new region, select it, and commit a single history snapshot. */
  add(region: Region2D): ApertureSnapshot {
    const clean = sanitizeRegion(region);
    if (!clean) return this.current();
    const nextRegions = [...cloneRegions(this.present.regions), clean];
    this.commit(nextRegions, nextRegions.length - 1);
    return this.current();
  }

  /** Replace an existing region at `index` and commit a single history snapshot. */
  updateAt(index: number, region: Region2D, activeIndex?: number): ApertureSnapshot | null {
    if (!Number.isInteger(index) || index < 0 || index >= this.present.regions.length) return null;
    const clean = sanitizeRegion(region);
    if (!clean) return null;
    const nextRegions = cloneRegions(this.present.regions);
    nextRegions[index] = clean;
    const nextActive = activeIndex !== undefined ? activeIndex : index;
    const changed = this.commit(nextRegions, nextActive);
    return changed ? this.current() : null;
  }

  /** Delete the region at `index` and commit a single history snapshot. */
  deleteAt(index: number): ApertureSnapshot | null {
    if (!Number.isInteger(index) || index < 0 || index >= this.present.regions.length) return null;
    const nextRegions = cloneRegions(this.present.regions);
    nextRegions.splice(index, 1);
    const nextActive =
      nextRegions.length === 0 ? -1 : Math.min(index, nextRegions.length - 1);
    this.commit(nextRegions, nextActive);
    return this.current();
  }

  /** Clear all regions as a single undoable history step. */
  clear(): ApertureSnapshot | null {
    if (this.present.regions.length === 0 && this.present.activeIndex === -1) {
      return null;
    }
    return this.commit([], -1) ? this.current() : null;
  }

  /** Step backward one snapshot. Returns the restored snapshot or `null`. */
  undo(): ApertureSnapshot | null {
    const prev = this.undoStack.pop();
    if (!prev) return null;
    this.redoStack.push(cloneSnapshot(this.present));
    if (this.redoStack.length > this._maxSize) {
      this.redoStack.splice(0, this.redoStack.length - this._maxSize);
    }
    this.present = cloneSnapshot(prev);
    return this.current();
  }

  /** Step forward one snapshot. Returns the restored snapshot or `null`. */
  redo(): ApertureSnapshot | null {
    const next = this.redoStack.pop();
    if (!next) return null;
    this.undoStack.push(cloneSnapshot(this.present));
    if (this.undoStack.length > this._maxSize) {
      this.undoStack.splice(0, this.undoStack.length - this._maxSize);
    }
    this.present = cloneSnapshot(next);
    return this.current();
  }

  /** Moves every recorded state to another pixel grid, so undo keeps sizes on the sky or in kpc. */
  mapRegions(fn: (region: Region2D) => Region2D): void {
    const conv = (s: ApertureSnapshot): ApertureSnapshot => ({ ...s, regions: s.regions.map(fn) });
    this.present = conv(this.present);
    this.undoStack = this.undoStack.map(conv);
    this.redoStack = this.redoStack.map(conv);
  }

  /** Reset present state and clear both undo and redo stacks. */
  reset(initial?: ApertureSnapshot): void {
    this.undoStack = [];
    this.redoStack = [];
    this.present = initial
      ? cloneSnapshot(initial)
      : { regions: [], activeIndex: -1 };
  }
}

function pointInPolygon(px: number, py: number, vertices: readonly [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = vertices.length - 1; i < vertices.length; j = i++) {
    const [xi, yi] = vertices[i];
    const [xj, yj] = vertices[j];
    const intersect = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function distToSegment(px: number, py: number, x0: number, y0: number, x1: number, y1: number): number {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-12) return Math.hypot(px - x0, py - y0);
  const t = Math.max(0, Math.min(1, ((px - x0) * dx + (py - y0) * dy) / lenSq));
  return Math.hypot(px - (x0 + t * dx), py - (y0 + t * dy));
}

function hitTestSingleRegion(
  reg: Region2D,
  px: number,
  py: number,
  hitTolPx: number,
  handlesOnly: boolean,
): ApertureHitMode | null {
  const clean = sanitizeRegion(reg);
  if (!clean) return null;
  const tol = Number.isFinite(hitTolPx) ? Math.max(1, hitTolPx) : 1;
  switch (clean.kind) {
    case 'circle': {
      const dist = Math.hypot(px - clean.cx, py - clean.cy);
      const rimTol = Math.min(tol, Math.max(1, clean.r * 0.35));
      if (Math.abs(dist - clean.r) <= rimTol) return 'resize-r';
      if (!handlesOnly && dist <= clean.r) return 'move';
      return null;
    }
    case 'annulus': {
      const dist = Math.hypot(px - clean.cx, py - clean.cy);
      const gap = Math.max(1, clean.r_outer - clean.r_inner);
      const rimTol = Math.min(tol, Math.max(1, Math.min(clean.r_inner * 0.35, gap * 0.4)));
      const dIn = Math.abs(dist - clean.r_inner);
      const dOut = Math.abs(dist - clean.r_outer);
      if (dIn <= rimTol || dOut <= rimTol) {
        return dIn <= dOut ? 'resize-inner' : 'resize-outer';
      }
      if (!handlesOnly && dist <= clean.r_outer) return 'move';
      return null;
    }
    case 'box': {
      if (handlesOnly) return null;
      const rad = (-clean.angle_deg * Math.PI) / 180;
      const dx = px - clean.cx;
      const dy = py - clean.cy;
      const lx = dx * Math.cos(rad) - dy * Math.sin(rad);
      const ly = dx * Math.sin(rad) + dy * Math.cos(rad);
      return Math.abs(lx) <= clean.width * 0.5 && Math.abs(ly) <= clean.height * 0.5 ? 'move' : null;
    }
    case 'ellipse': {
      if (handlesOnly) return null;
      const rad = (-clean.angle_deg * Math.PI) / 180;
      const dx = px - clean.cx;
      const dy = py - clean.cy;
      const lx = dx * Math.cos(rad) - dy * Math.sin(rad);
      const ly = dx * Math.sin(rad) + dy * Math.cos(rad);
      const rx = Math.max(1e-6, clean.rx);
      const ry = Math.max(1e-6, clean.ry);
      return (lx * lx) / (rx * rx) + (ly * ly) / (ry * ry) <= 1 ? 'move' : null;
    }
    case 'slit': {
      if (handlesOnly) return null;
      const d = distToSegment(px, py, clean.x0, clean.y0, clean.x1, clean.y1);
      return d <= Math.max(tol, clean.width_px * 0.5) ? 'move' : null;
    }
    case 'polygon': {
      if (handlesOnly) return null;
      return clean.vertices.length >= 3 && pointInPolygon(px, py, clean.vertices) ? 'move' : null;
    }
  }
}

/**
 * Hit-test drawn regions in map pixel coordinates.
 * Prioritizes resize rims on the currently active region so users can resize
 * even tightly overlapping apertures without accidentally grabbing another.
 */
export function hitTestApertureRegions(
  regions: readonly Region2D[],
  px: number,
  py: number,
  hitTolPx: number,
  activeIndex = -1,
): ApertureHitResult | null {
  if (!Array.isArray(regions) || !Number.isFinite(px) || !Number.isFinite(py)) return null;
  if (Number.isInteger(activeIndex) && activeIndex >= 0 && activeIndex < regions.length) {
    const handleHit = hitTestSingleRegion(regions[activeIndex], px, py, hitTolPx, true);
    if (handleHit) return { index: activeIndex, mode: handleHit };
  }
  for (let i = regions.length - 1; i >= 0; i--) {
    const mode = hitTestSingleRegion(regions[i], px, py, hitTolPx, false);
    if (mode) return { index: i, mode };
  }
  return null;
}

function clampCoord(val: number, max?: number): number {
  if (max === undefined || !Number.isFinite(max) || max <= 0) return normalizeZero(val);
  return normalizeZero(Math.max(0, Math.min(max, val)));
}

function addFiniteCoord(coord: number, delta: number, max?: number): number {
  if (max !== undefined && Number.isFinite(max) && max > 0) {
    return clampCoord(coord + delta, max);
  }
  const sum = coord + delta;
  return Number.isFinite(sum) ? normalizeZero(sum) : normalizeZero(coord);
}

/** Translate a region by `(dx, dy)` in map pixel coordinates. */
export function translateRegion(
  region: Region2D,
  dx: number,
  dy: number,
  bounds?: ApertureMapBounds,
): Region2D {
  const base = cloneRegion(region);
  const safeDx = Number.isFinite(dx) ? dx : 0;
  const safeDy = Number.isFinite(dy) ? dy : 0;
  const maxW = bounds && isFiniteNum(bounds.width) && bounds.width > 0 ? bounds.width : undefined;
  const maxH = bounds && isFiniteNum(bounds.height) && bounds.height > 0 ? bounds.height : undefined;
  switch (base.kind) {
    case 'circle':
    case 'annulus':
    case 'box':
    case 'ellipse':
      return {
        ...base,
        cx: isFiniteNum(base.cx) ? addFiniteCoord(base.cx, safeDx, maxW) : base.cx,
        cy: isFiniteNum(base.cy) ? addFiniteCoord(base.cy, safeDy, maxH) : base.cy,
      };
    case 'slit': {
      if (!isFiniteNum(base.x0) || !isFiniteNum(base.y0) || !isFiniteNum(base.x1) || !isFiniteNum(base.y1)) {
        return base;
      }
      let effDx = safeDx;
      let effDy = safeDy;
      if (maxW !== undefined) {
        const minX = Math.min(base.x0, base.x1);
        const maxX = Math.max(base.x0, base.x1);
        effDx = Math.max(-minX, Math.min(maxW - maxX, effDx));
      }
      if (maxH !== undefined) {
        const minY = Math.min(base.y0, base.y1);
        const maxY = Math.max(base.y0, base.y1);
        effDy = Math.max(-minY, Math.min(maxH - maxY, effDy));
      }
      const nx0 = base.x0 + effDx;
      const ny0 = base.y0 + effDy;
      const nx1 = base.x1 + effDx;
      const ny1 = base.y1 + effDy;
      if (!Number.isFinite(nx0) || !Number.isFinite(ny0) || !Number.isFinite(nx1) || !Number.isFinite(ny1)) {
        return base;
      }
      return {
        ...base,
        x0: normalizeZero(nx0),
        y0: normalizeZero(ny0),
        x1: normalizeZero(nx1),
        y1: normalizeZero(ny1),
      };
    }
    case 'polygon': {
      let effDx = safeDx;
      let effDy = safeDy;
      if (base.vertices.length > 0 && (maxW !== undefined || maxH !== undefined)) {
        let minX = Infinity;
        let maxX = -Infinity;
        let minY = Infinity;
        let maxY = -Infinity;
        for (const [vx, vy] of base.vertices) {
          if (vx < minX) minX = vx;
          if (vx > maxX) maxX = vx;
          if (vy < minY) minY = vy;
          if (vy > maxY) maxY = vy;
        }
        if (maxW !== undefined) {
          effDx = Math.max(-minX, Math.min(maxW - maxX, effDx));
        }
        if (maxH !== undefined) {
          effDy = Math.max(-minY, Math.min(maxH - maxY, effDy));
        }
      }
      const vertices: Array<[number, number]> = [];
      for (const [vx, vy] of base.vertices) {
        const nx = vx + effDx;
        const ny = vy + effDy;
        if (!Number.isFinite(nx) || !Number.isFinite(ny)) {
          return base;
        }
        vertices.push([normalizeZero(nx), normalizeZero(ny)]);
      }
      return {
        ...base,
        vertices,
      };
    }
  }
}

/** Resize a circle or annulus aperture based on the current pointer pixel position. */
export function resizeRegion(
  region: Region2D,
  mode: Exclude<ApertureHitMode, 'move'>,
  px: number,
  py: number,
  bounds?: ApertureMapBounds,
): Region2D {
  const base = cloneRegion(region);
  if (!Number.isFinite(px) || !Number.isFinite(py)) {
    return base;
  }
  const hasValidBounds =
    Boolean(bounds) &&
    isFiniteNum(bounds!.width) &&
    isFiniteNum(bounds!.height) &&
    bounds!.width > 0 &&
    bounds!.height > 0;
  const maxR = hasValidBounds ? Math.max(4, Math.hypot(bounds!.width, bounds!.height)) : 1e6;
  if (base.kind === 'circle' && mode === 'resize-r' && isFiniteNum(base.cx) && isFiniteNum(base.cy)) {
    const r = Math.max(1.5, Math.min(maxR, Math.hypot(px - base.cx, py - base.cy)));
    return { ...base, r: normalizeZero(r) };
  }
  if (
    base.kind === 'annulus' &&
    isFiniteNum(base.cx) &&
    isFiniteNum(base.cy) &&
    isFiniteNum(base.r_inner) &&
    isFiniteNum(base.r_outer)
  ) {
    const dist = Math.hypot(px - base.cx, py - base.cy);
    if (mode === 'resize-inner') {
      const maxInner = Math.max(0, base.r_outer - 1.0);
      const minInner = Math.min(1.0, maxInner);
      const r_inner = Math.max(minInner, Math.min(maxInner, dist));
      return { ...base, r_inner: normalizeZero(r_inner) };
    }
    if (mode === 'resize-outer') {
      const r_outer = Math.max(base.r_inner + 1.0, Math.min(maxR, dist));
      return { ...base, r_outer: normalizeZero(r_outer) };
    }
  }
  return base;
}

/**
 * Pure keyboard shortcut classifier for 2D aperture actions.
 * - `Ctrl/Cmd+Z` -> `'undo'`
 * - `Ctrl/Cmd+Shift+Z` or `Ctrl+Y` -> `'redo'`
 * - `Delete` / `Backspace` (unmodified) -> `'delete'`
 */
export function matchApertureShortcut(e: ApertureShortcutKeyLike): ApertureShortcutAction | null {
  if (!e || typeof e !== 'object') return null;
  const key = typeof e.key === 'string' ? e.key : '';
  const lower = key.toLowerCase();
  if ((e.ctrlKey || e.metaKey) && !e.altKey) {
    if (lower === 'z') {
      return e.shiftKey ? 'redo' : 'undo';
    }
    if (lower === 'y' && !e.shiftKey) {
      return 'redo';
    }
    return null;
  }
  if (!e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
    if (key === 'Delete' || key === 'Backspace') {
      return 'delete';
    }
  }
  return null;
}
