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

export function cloneRegion<T extends Region2D>(region: T): T {
  if (region.kind === 'polygon') {
    return {
      ...region,
      vertices: region.vertices.map(([x, y]): [number, number] => [x, y]),
    };
  }
  return { ...region };
}

export function cloneRegions(regions: readonly Region2D[]): Region2D[] {
  return regions.map((r) => cloneRegion(r));
}

function numClose(a: number, b: number, eps = 1e-6): boolean {
  if (Number.isNaN(a) && Number.isNaN(b)) return true;
  return Math.abs(a - b) <= eps;
}

export function regionEquals(a: Region2D, b: Region2D): boolean {
  if (a.kind !== b.kind) return false;
  if (a.label !== b.label || a.color !== b.color || Boolean(a.exclude) !== Boolean(b.exclude)) {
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
      if (a.vertices.length !== bb.vertices.length) return false;
      for (let i = 0; i < a.vertices.length; i++) {
        if (!numClose(a.vertices[i][0], bb.vertices[i][0]) || !numClose(a.vertices[i][1], bb.vertices[i][1])) {
          return false;
        }
      }
      return true;
    }
  }
}

export function regionsEqual(a: readonly Region2D[], b: readonly Region2D[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!regionEquals(a[i], b[i])) return false;
  }
  return true;
}

export function snapshotsEqual(a: ApertureSnapshot, b: ApertureSnapshot): boolean {
  return a.activeIndex === b.activeIndex && regionsEqual(a.regions, b.regions);
}

function normalizeActiveIndex(regions: readonly Region2D[], activeIndex: number): number {
  if (regions.length === 0) return -1;
  if (!Number.isFinite(activeIndex) || activeIndex < 0) return -1;
  return Math.min(regions.length - 1, Math.floor(activeIndex));
}

function cloneSnapshot(snap: ApertureSnapshot): ApertureSnapshot {
  const regions = cloneRegions(snap.regions);
  return {
    regions,
    activeIndex: normalizeActiveIndex(regions, snap.activeIndex),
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
    this._maxSize = Math.max(1, Math.floor(Number.isFinite(maxSize) ? maxSize : DEFAULT_APERTURE_HISTORY_LIMIT));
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
    const nextRegions = [...cloneRegions(this.present.regions), cloneRegion(region)];
    this.commit(nextRegions, nextRegions.length - 1);
    return this.current();
  }

  /** Replace an existing region at `index` and commit a single history snapshot. */
  updateAt(index: number, region: Region2D, activeIndex?: number): ApertureSnapshot | null {
    if (index < 0 || index >= this.present.regions.length) return null;
    const nextRegions = cloneRegions(this.present.regions);
    nextRegions[index] = cloneRegion(region);
    const nextActive = activeIndex !== undefined ? activeIndex : index;
    const changed = this.commit(nextRegions, nextActive);
    return changed ? this.current() : null;
  }

  /** Delete the region at `index` and commit a single history snapshot. */
  deleteAt(index: number): ApertureSnapshot | null {
    if (index < 0 || index >= this.present.regions.length) return null;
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
    this.commit([], -1);
    return this.current();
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
    const intersect = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi;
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
  const tol = Math.max(1, hitTolPx);
  switch (reg.kind) {
    case 'circle': {
      const dist = Math.hypot(px - reg.cx, py - reg.cy);
      const rimTol = Math.min(tol, Math.max(1, reg.r * 0.35));
      if (Math.abs(dist - reg.r) <= rimTol) return 'resize-r';
      if (!handlesOnly && dist <= reg.r) return 'move';
      return null;
    }
    case 'annulus': {
      const dist = Math.hypot(px - reg.cx, py - reg.cy);
      const gap = Math.max(1, reg.r_outer - reg.r_inner);
      const rimTol = Math.min(tol, Math.max(1, Math.min(reg.r_inner * 0.35, gap * 0.4)));
      const dIn = Math.abs(dist - reg.r_inner);
      const dOut = Math.abs(dist - reg.r_outer);
      if (dIn <= rimTol || dOut <= rimTol) {
        return dIn <= dOut ? 'resize-inner' : 'resize-outer';
      }
      if (!handlesOnly && dist <= reg.r_outer) return 'move';
      return null;
    }
    case 'box': {
      if (handlesOnly) return null;
      const rad = (-reg.angle_deg * Math.PI) / 180;
      const dx = px - reg.cx;
      const dy = py - reg.cy;
      const lx = dx * Math.cos(rad) - dy * Math.sin(rad);
      const ly = dx * Math.sin(rad) + dy * Math.cos(rad);
      return Math.abs(lx) <= reg.width * 0.5 && Math.abs(ly) <= reg.height * 0.5 ? 'move' : null;
    }
    case 'ellipse': {
      if (handlesOnly) return null;
      const rad = (-reg.angle_deg * Math.PI) / 180;
      const dx = px - reg.cx;
      const dy = py - reg.cy;
      const lx = dx * Math.cos(rad) - dy * Math.sin(rad);
      const ly = dx * Math.sin(rad) + dy * Math.cos(rad);
      const rx = Math.max(1e-6, reg.rx);
      const ry = Math.max(1e-6, reg.ry);
      return (lx * lx) / (rx * rx) + (ly * ly) / (ry * ry) <= 1 ? 'move' : null;
    }
    case 'slit': {
      if (handlesOnly) return null;
      const d = distToSegment(px, py, reg.x0, reg.y0, reg.x1, reg.y1);
      return d <= Math.max(tol, reg.width_px * 0.5) ? 'move' : null;
    }
    case 'polygon': {
      if (handlesOnly) return null;
      return reg.vertices.length >= 3 && pointInPolygon(px, py, reg.vertices) ? 'move' : null;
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
  if (activeIndex >= 0 && activeIndex < regions.length) {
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
  if (max === undefined || !Number.isFinite(max) || max <= 0) return val;
  return Math.max(0, Math.min(max, val));
}

/** Translate a region by `(dx, dy)` in map pixel coordinates. */
export function translateRegion(
  region: Region2D,
  dx: number,
  dy: number,
  bounds?: ApertureMapBounds,
): Region2D {
  const maxW = bounds?.width;
  const maxH = bounds?.height;
  switch (region.kind) {
    case 'circle':
    case 'annulus':
    case 'box':
    case 'ellipse':
      return {
        ...region,
        cx: clampCoord(region.cx + dx, maxW),
        cy: clampCoord(region.cy + dy, maxH),
      };
    case 'slit': {
      let effDx = dx;
      let effDy = dy;
      if (maxW !== undefined && maxW > 0) {
        const minX = Math.min(region.x0, region.x1);
        const maxX = Math.max(region.x0, region.x1);
        effDx = Math.max(-minX, Math.min(maxW - maxX, effDx));
      }
      if (maxH !== undefined && maxH > 0) {
        const minY = Math.min(region.y0, region.y1);
        const maxY = Math.max(region.y0, region.y1);
        effDy = Math.max(-minY, Math.min(maxH - maxY, effDy));
      }
      return {
        ...region,
        x0: region.x0 + effDx,
        y0: region.y0 + effDy,
        x1: region.x1 + effDx,
        y1: region.y1 + effDy,
      };
    }
    case 'polygon': {
      let effDx = dx;
      let effDy = dy;
      if (bounds && region.vertices.length > 0) {
        let minX = Infinity;
        let maxX = -Infinity;
        let minY = Infinity;
        let maxY = -Infinity;
        for (const [vx, vy] of region.vertices) {
          if (vx < minX) minX = vx;
          if (vx > maxX) maxX = vx;
          if (vy < minY) minY = vy;
          if (vy > maxY) maxY = vy;
        }
        effDx = Math.max(-minX, Math.min(bounds.width - maxX, effDx));
        effDy = Math.max(-minY, Math.min(bounds.height - maxY, effDy));
      }
      return {
        ...region,
        vertices: region.vertices.map(([vx, vy]): [number, number] => [vx + effDx, vy + effDy]),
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
  const maxR = bounds ? Math.max(4, Math.hypot(bounds.width, bounds.height)) : 1e6;
  if (region.kind === 'circle' && mode === 'resize-r') {
    const r = Math.max(1.5, Math.min(maxR, Math.hypot(px - region.cx, py - region.cy)));
    return { ...region, r };
  }
  if (region.kind === 'annulus') {
    const dist = Math.hypot(px - region.cx, py - region.cy);
    if (mode === 'resize-inner') {
      const r_inner = Math.max(1.0, Math.min(Math.max(1.0, region.r_outer - 1.0), dist));
      return { ...region, r_inner };
    }
    if (mode === 'resize-outer') {
      const r_outer = Math.max(region.r_inner + 1.0, Math.min(maxR, dist));
      return { ...region, r_outer };
    }
  }
  return cloneRegion(region);
}

/**
 * Pure keyboard shortcut classifier for 2D aperture actions.
 * - `Ctrl/Cmd+Z` -> `'undo'`
 * - `Ctrl/Cmd+Shift+Z` or `Ctrl+Y` -> `'redo'`
 * - `Delete` / `Backspace` (unmodified) -> `'delete'`
 */
export function matchApertureShortcut(e: ApertureShortcutKeyLike): ApertureShortcutAction | null {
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
