import { API_BASE } from '../api/coreClient';

export type SelectionField =
  | 'log10_nh'
  | 'log10_t'
  | 'log10_z'
  | 'vr_kms'
  | 'vlos_kms'
  | 'b_mag_ug'
  | 'radius_kpc'
  | 'log10_pth'
  | 'log10_entropy_k'
  | 'mach';

export type SelectionPredicate =
  | {
      kind: 'box2d';
      x_field: SelectionField;
      y_field: SelectionField;
      x_min: number;
      x_max: number;
      y_min: number;
      y_max: number;
    }
  | {
      kind: 'polygon2d';
      x_field: SelectionField;
      y_field: SelectionField;
      vertices: Array<[number, number]>;
    }
  | {
      kind: 'range1d';
      field: SelectionField;
      min: number;
      max: number;
    }
  | {
      kind: 'ion_threshold';
      ion: string;
      min_log_n: number;
    };

export type SubsetOp = 'union' | 'intersect' | 'subtract' | 'invert';
export type CombineMode = 'new' | SubsetOp;
export type BrushTool = 'pointer' | 'box' | 'lasso';
export type Highlight3dMode = 'off' | 'dim' | 'isolate';

export interface SelectionSubset {
  id: string;
  name: string;
  color: string;
  predicates: SelectionPredicate[];
  combine_op: SubsetOp;
  enabled: boolean;
  origin?: 'phase' | 'radial' | 'catalog' | 'spectra';
}

export interface SubsetSummary {
  cell_count: number;
  total_cells: number;
  cell_fraction: number;
  mass_fraction: number;
  volume_fraction: number;
  total_mass_msun: number;
  total_volume_kpc3: number;
  mean_log10_nh: number | null;
  median_log10_nh: number | null;
  mean_log10_t: number | null;
  median_log10_t: number | null;
  mean_log10_z: number | null;
  median_log10_z: number | null;
  mean_b_mag_ug: number | null;
  median_b_mag_ug: number | null;
  mean_v_r_kms: number | null;
  median_v_r_kms: number | null;
  bbox_kpc: [number, number, number, number, number, number] | null;
}

export interface PerSubsetSummary {
  id: string;
  name: string;
  color: string;
  combine_op: SubsetOp;
  enabled: boolean;
  summary: SubsetSummary;
}

export interface IonColumnContribution {
  ion: string;
  label: string;
  subset_log_n: number;
  total_log_n: number;
  contribution_frac: number;
}

export interface SubsetIonFluxOverlay {
  ion: string;
  label: string;
  velocity_kms: number[];
  tau_subset: number[];
  flux_subset: number[];
  tau_total: number[];
  flux_total: number[];
}

export interface SelectionEvaluateResponse {
  source_label: string;
  is_synthetic_fallback: boolean;
  half_width_kpc: number;
  combined: SubsetSummary;
  per_subset: PerSubsetSummary[];
  ion_contributions: IonColumnContribution[];
  matched_los_indices: number[];
  matched_sightline_indices: number[];
  preview_cloud_xyz: Array<[number, number, number]>;
  los_is_reference?: boolean;
  subset_ion_profiles?: SubsetIonFluxOverlay[];
  elapsed_ms: number;
}

export interface LosParcelPayload {
  log_nh: number;
  log_t: number;
  log_z: number;
  dl_kpc: number;
  v_los_kms?: number;
  v_r_kms?: number;
  b_mag_ug?: number;
  radius_kpc?: number;
}

export interface EvaluateContext {
  objectId?: string;
  scale?: string;
  suite?: string;
  boxSizeKpc?: number;
  losParcels?: LosParcelPayload[];
  velWindowKms?: number;
  profilePixels?: number;
  bTurbKms?: number;
}

export interface CatalogBrushSelection {
  kind: 'box' | 'lasso';
  mode: 'atlas' | 'supplementary';
  xKey: string;
  yKey: string;
  xMin?: number;
  xMax?: number;
  yMin?: number;
  yMax?: number;
  vertices?: Array<[number, number]>;
  matchedIds: string[];
  totalCount: number;
  color: string;
  label: string;
}

export interface SelectionMask3dPayload {
  active: boolean;
  mode: Highlight3dMode;
  color: string;
  name: string;
  cellCount: number;
  totalCells: number;
  massFraction: number;
  volumeFraction: number;
  halfWidthKpc: number;
  bboxKpc: [number, number, number, number, number, number] | null;
  previewCloudXyz: Array<[number, number, number]>;
  phaseBounds: { logNhMin: number; logNhMax: number; logTMin: number; logTMax: number } | null;
  sourceLabel: string;
}

export interface SelectionState {
  subsets: SelectionSubset[];
  activeTool: BrushTool;
  combineMode: CombineMode;
  highlight3dMode: Highlight3dMode;
  evaluation: SelectionEvaluateResponse | null;
  evaluating: boolean;
  lastError: string | null;
  catalogBrush: CatalogBrushSelection | null;
}

export const MAX_SUBSETS = 6;

export const SUBSET_PALETTE: readonly string[] = [
  '#38bdf8',
  '#f59e0b',
  '#10b981',
  '#f43f5e',
  '#a78bfa',
  '#fb923c',
];

export const SUBSET_OP_SYMBOLS: Record<SubsetOp, string> = {
  union: '∪',
  intersect: '∩',
  subtract: '−',
  invert: '¬',
};

type SelectionListener = (state: SelectionState) => void;

function pointOnSegment2D(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  eps = 1e-9,
): boolean {
  const minX = Math.min(ax, bx) - eps;
  const maxX = Math.max(ax, bx) + eps;
  const minY = Math.min(ay, by) - eps;
  const maxY = Math.max(ay, by) + eps;
  if (px < minX || px > maxX || py < minY || py > maxY) return false;
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  if (len2 <= 1e-20) return Math.hypot(px - ax, py - ay) <= eps;
  const dist = Math.abs((px - ax) * dy - (py - ay) * dx) / Math.sqrt(len2);
  return dist <= eps;
}

function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function dedupeNonEmptyIds(ids: readonly string[]): string[] {
  if (!Array.isArray(ids)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of ids) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function clonePredicate(pred: SelectionPredicate): SelectionPredicate {
  if (pred.kind === 'polygon2d') {
    return {
      ...pred,
      vertices: Array.isArray(pred.vertices)
        ? pred.vertices.map(([x, y]) => [x, y] as [number, number])
        : [],
    };
  }
  return { ...pred };
}

function cloneSubset(sub: SelectionSubset): SelectionSubset {
  return {
    ...sub,
    predicates: Array.isArray(sub.predicates) ? sub.predicates.map(clonePredicate) : [],
  };
}

function cloneCatalogBrush(brush: CatalogBrushSelection): CatalogBrushSelection {
  const matchedIds = dedupeNonEmptyIds(brush.matchedIds);
  const rawTotal = brush.totalCount;
  const totalCount =
    typeof rawTotal === 'number' && Number.isFinite(rawTotal) && rawTotal >= 0
      ? Math.max(matchedIds.length, Math.trunc(rawTotal))
      : matchedIds.length;
  return {
    ...brush,
    matchedIds,
    totalCount,
    ...(brush.vertices
      ? { vertices: brush.vertices.map(([x, y]) => [x, y] as [number, number]) }
      : {}),
  };
}

function cloneSubsetSummary(summary: SubsetSummary): SubsetSummary {
  return {
    ...summary,
    bbox_kpc: summary.bbox_kpc
      ? ([...summary.bbox_kpc] as [number, number, number, number, number, number])
      : null,
  };
}

function cloneEvaluation(ev: SelectionEvaluateResponse): SelectionEvaluateResponse {
  return {
    ...ev,
    combined: cloneSubsetSummary(ev.combined),
    per_subset: Array.isArray(ev.per_subset)
      ? ev.per_subset.map((p) => ({ ...p, summary: cloneSubsetSummary(p.summary) }))
      : [],
    ion_contributions: Array.isArray(ev.ion_contributions)
      ? ev.ion_contributions.map((c) => ({ ...c }))
      : [],
    matched_los_indices: Array.isArray(ev.matched_los_indices)
      ? [...ev.matched_los_indices]
      : [],
    matched_sightline_indices: Array.isArray(ev.matched_sightline_indices)
      ? [...ev.matched_sightline_indices]
      : [],
    preview_cloud_xyz: Array.isArray(ev.preview_cloud_xyz)
      ? ev.preview_cloud_xyz.map(([x, y, z]) => [x, y, z] as [number, number, number])
      : [],
    ...(ev.subset_ion_profiles
      ? {
          subset_ion_profiles: ev.subset_ion_profiles.map((p) => ({
            ...p,
            velocity_kms: Array.isArray(p.velocity_kms) ? [...p.velocity_kms] : [],
            tau_subset: Array.isArray(p.tau_subset) ? [...p.tau_subset] : [],
            flux_subset: Array.isArray(p.flux_subset) ? [...p.flux_subset] : [],
            tau_total: Array.isArray(p.tau_total) ? [...p.tau_total] : [],
            flux_total: Array.isArray(p.flux_total) ? [...p.flux_total] : [],
          })),
        }
      : {}),
  };
}

function cloneSelectionState(state: SelectionState): SelectionState {
  return {
    ...state,
    subsets: state.subsets.map(cloneSubset),
    evaluation: state.evaluation ? cloneEvaluation(state.evaluation) : null,
    catalogBrush: state.catalogBrush ? cloneCatalogBrush(state.catalogBrush) : null,
  };
}

export function pointInPolygon2D(
  px: number,
  py: number,
  vertices: ReadonlyArray<readonly [number, number]>,
): boolean {
  if (vertices.length < 3 || !Number.isFinite(px) || !Number.isFinite(py)) return false;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < vertices.length; i++) {
    const [vx, vy] = vertices[i];
    if (!Number.isFinite(vx) || !Number.isFinite(vy)) return false;
    if (vx < minX) minX = vx;
    if (vx > maxX) maxX = vx;
    if (vy < minY) minY = vy;
    if (vy > maxY) maxY = vy;
  }
  const eps = 1e-9;
  if (px < minX - eps || px > maxX + eps || py < minY - eps || py > maxY + eps) {
    return false;
  }
  let inside = false;
  let j = vertices.length - 1;
  for (let i = 0; i < vertices.length; i++) {
    const [xi, yi] = vertices[i];
    const [xj, yj] = vertices[j];
    if (pointOnSegment2D(px, py, xi, yi, xj, yj, eps)) return true;
    const crosses = yi > py !== yj > py;
    if (crosses) {
      const xInt = xi + ((py - yi) * (xj - xi)) / (yj - yi);
      if (px < xInt) inside = !inside;
    }
    j = i;
  }
  return inside;
}

export type PointFieldRecord = Partial<Record<SelectionField, number>>;

export function evaluatePredicateOnPoint(
  pred: SelectionPredicate,
  fields: PointFieldRecord,
): boolean {
  if (pred.kind === 'box2d') {
    if (!hasOwn(fields, pred.x_field) || !hasOwn(fields, pred.y_field)) return false;
    const x = fields[pred.x_field];
    const y = fields[pred.y_field];
    if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) {
      return false;
    }
    const xLo = Math.min(pred.x_min, pred.x_max);
    const xHi = Math.max(pred.x_min, pred.x_max);
    const yLo = Math.min(pred.y_min, pred.y_max);
    const yHi = Math.max(pred.y_min, pred.y_max);
    return x >= xLo && x <= xHi && y >= yLo && y <= yHi;
  }
  if (pred.kind === 'polygon2d') {
    if (!hasOwn(fields, pred.x_field) || !hasOwn(fields, pred.y_field)) return false;
    const x = fields[pred.x_field];
    const y = fields[pred.y_field];
    if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) {
      return false;
    }
    return pointInPolygon2D(x, y, pred.vertices);
  }
  if (pred.kind === 'range1d') {
    if (!hasOwn(fields, pred.field)) return false;
    const v = fields[pred.field];
    if (typeof v !== 'number' || !Number.isFinite(v)) return false;
    const lo = Math.min(pred.min, pred.max);
    const hi = Math.max(pred.min, pred.max);
    return v >= lo && v <= hi;
  }
  return true;
}

export function evaluateSubsetsOnPoints<T>(
  subsets: readonly SelectionSubset[],
  items: readonly T[],
  extract: (item: T) => PointFieldRecord,
): boolean[] {
  const n = items.length;
  const enabled = subsets.filter((s) => s.enabled);
  if (n === 0 || enabled.length === 0) {
    return new Array<boolean>(n).fill(false);
  }

  let acc: boolean[] | null = null;
  for (const sub of enabled) {
    const hasPreds = sub.predicates.length > 0;
    const local = new Array<boolean>(n);
    if (!hasPreds) {
      local.fill(false);
    } else {
      for (let i = 0; i < n; i++) {
        const fields = extract(items[i]);
        let ok = true;
        for (let p = 0; p < sub.predicates.length; p++) {
          if (!evaluatePredicateOnPoint(sub.predicates[p], fields)) {
            ok = false;
            break;
          }
        }
        local[i] = ok;
      }
    }

    if (acc === null) {
      if (sub.combine_op === 'invert') {
        acc = hasPreds ? local.map((v) => !v) : new Array<boolean>(n).fill(true);
      } else if (sub.combine_op === 'subtract') {
        acc = new Array<boolean>(n).fill(false);
      } else {
        acc = local;
      }
    } else {
      const next = new Array<boolean>(n);
      if (sub.combine_op === 'union') {
        for (let i = 0; i < n; i++) next[i] = acc[i] || local[i];
      } else if (sub.combine_op === 'intersect') {
        for (let i = 0; i < n; i++) next[i] = acc[i] && local[i];
      } else if (sub.combine_op === 'subtract') {
        for (let i = 0; i < n; i++) next[i] = acc[i] && !local[i];
      } else {
        if (hasPreds) {
          for (let i = 0; i < n; i++) next[i] = acc[i] && !local[i];
        } else {
          for (let i = 0; i < n; i++) next[i] = !acc[i];
        }
      }
      acc = next;
    }
  }
  return acc ?? new Array<boolean>(n).fill(false);
}

export function inferSubsetName(pred: SelectionPredicate, index: number): string {
  if (
    (pred.kind === 'box2d' || pred.kind === 'polygon2d') &&
    pred.x_field === 'log10_nh' &&
    pred.y_field === 'log10_t'
  ) {
    let cx = -3.5;
    let cy = 5.0;
    if (pred.kind === 'box2d') {
      cx = 0.5 * (pred.x_min + pred.x_max);
      cy = 0.5 * (pred.y_min + pred.y_max);
    } else if (pred.vertices.length > 0) {
      let sx = 0;
      let sy = 0;
      for (const [vx, vy] of pred.vertices) {
        sx += vx;
        sy += vy;
      }
      cx = sx / pred.vertices.length;
      cy = sy / pred.vertices.length;
    }
    if (cy < 4.5 && cx > -1.0) return 'Cold Dense Disk';
    if (cy < 4.5) return 'Cool Inflow';
    if (cy < 5.75) return 'Warm-Hot O VI';
    if (cy < 6.45) return 'Hot Virial Halo';
    return 'Shocked / ICM';
  }
  if (pred.kind === 'range1d' && pred.field === 'vlos_kms') {
    const lo = Math.round(Math.min(pred.min, pred.max));
    const hi = Math.round(Math.max(pred.min, pred.max));
    return `v [${lo}, ${hi}] km/s`;
  }
  if (pred.kind === 'range1d' && pred.field === 'radius_kpc') {
    const hi = Math.max(pred.min, pred.max);
    return hi <= 60 ? 'Inner Halo' : 'Outer CGM';
  }
  if (pred.kind === 'box2d' && pred.x_field === 'radius_kpc') {
    const hi = Math.max(pred.x_min, pred.x_max);
    return hi <= 60 ? 'Inner Sightlines' : 'Outer Sightlines';
  }
  return `Subset ${index + 1}`;
}

function extractPhaseBounds(
  subsets: readonly SelectionSubset[],
): { logNhMin: number; logNhMax: number; logTMin: number; logTMax: number } | null {
  let xMin = Infinity;
  let xMax = -Infinity;
  let yMin = Infinity;
  let yMax = -Infinity;
  let found = false;
  for (const s of subsets) {
    if (!s.enabled) continue;
    for (const p of s.predicates) {
      if (p.kind === 'box2d' && p.x_field === 'log10_nh' && p.y_field === 'log10_t') {
        xMin = Math.min(xMin, p.x_min, p.x_max);
        xMax = Math.max(xMax, p.x_min, p.x_max);
        yMin = Math.min(yMin, p.y_min, p.y_max);
        yMax = Math.max(yMax, p.y_min, p.y_max);
        found = true;
      } else if (p.kind === 'polygon2d' && p.x_field === 'log10_nh' && p.y_field === 'log10_t') {
        for (const [vx, vy] of p.vertices) {
          xMin = Math.min(xMin, vx);
          xMax = Math.max(xMax, vx);
          yMin = Math.min(yMin, vy);
          yMax = Math.max(yMax, vy);
          found = true;
        }
      }
    }
  }
  if (!found || !Number.isFinite(xMin) || !Number.isFinite(yMin)) return null;
  return { logNhMin: xMin, logNhMax: xMax, logTMin: yMin, logTMax: yMax };
}

class SelectionStore {
  private state: SelectionState = {
    subsets: [],
    activeTool: 'pointer',
    combineMode: 'new',
    highlight3dMode: 'dim',
    evaluation: null,
    evaluating: false,
    lastError: null,
    catalogBrush: null,
  };

  private listeners = new Set<SelectionListener>();
  private seq = 0;
  private evalAbort: AbortController | null = null;
  private evalReqSeq = 0;
  private lastContext: EvaluateContext = {};

  get(): SelectionState {
    return cloneSelectionState(this.state);
  }

  subscribe(listener: SelectionListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    for (const fn of this.listeners) {
      try {
        fn(cloneSelectionState(this.state));
      } catch {
        // isolate UI subscribers
      }
    }
  }

  hasActiveSubsets(): boolean {
    return this.state.subsets.some((s) => s.enabled);
  }

  setTool(tool: BrushTool): void {
    if (this.state.activeTool === tool) return;
    this.state = { ...this.state, activeTool: tool };
    this.emit();
  }

  setCombineMode(mode: CombineMode): void {
    if (this.state.combineMode === mode) return;
    this.state = { ...this.state, combineMode: mode };
    this.emit();
  }

  setHighlight3dMode(mode: Highlight3dMode): void {
    if (this.state.highlight3dMode === mode) return;
    this.state = { ...this.state, highlight3dMode: mode };
    this.emit();
    this.broadcast3dMask();
  }

  addPredicateBrush(
    predicate: SelectionPredicate,
    opts?: { name?: string; origin?: 'phase' | 'radial' | 'catalog' | 'spectra'; context?: EvaluateContext },
  ): SelectionSubset {
    const mode = this.state.combineMode;
    const isReplace = mode === 'new' || this.state.subsets.length === 0;
    const nextIdx = isReplace ? 0 : Math.min(this.state.subsets.length, MAX_SUBSETS - 1);
    const usedColors = new Set(isReplace ? [] : this.state.subsets.map((s) => s.color));
    const color =
      SUBSET_PALETTE.find((c) => !usedColors.has(c)) ??
      SUBSET_PALETTE[nextIdx % SUBSET_PALETTE.length];

    const op: SubsetOp = isReplace ? 'union' : mode;
    const clonedPredicate = clonePredicate(predicate);
    const rawName = typeof opts?.name === 'string' && opts.name.trim().length > 0 ? opts.name : null;
    const subset: SelectionSubset = {
      id: `sub-${++this.seq}`,
      name: rawName ?? inferSubsetName(clonedPredicate, nextIdx),
      color,
      predicates: [clonedPredicate],
      combine_op: op,
      enabled: true,
      origin: opts?.origin ?? 'phase',
    };

    const nextSubsets = isReplace
      ? [subset]
      : this.state.subsets.length >= MAX_SUBSETS
        ? [...this.state.subsets.slice(0, MAX_SUBSETS - 1), subset]
        : [...this.state.subsets, subset];

    const next3dMode: Highlight3dMode =
      this.state.highlight3dMode === 'off' ? 'dim' : this.state.highlight3dMode;

    this.state = {
      ...this.state,
      subsets: nextSubsets,
      highlight3dMode: next3dMode,
      lastError: null,
    };
    this.emit();
    if (opts?.context) {
      this.lastContext = { ...opts.context };
    }
    void this.evaluateWithBackend(opts?.context ? { ...opts.context } : this.lastContext);
    return cloneSubset(subset);
  }

  /**
   * GlueViz-style bidirectional velocity-window brush from SpectraPane (Shift+Drag).
   * Creates or combines a `range1d` predicate on `vlos_kms` with `origin: 'spectra'`
   * and broadcasts `cgs-set-subset-mask` to `Viewport3D.ts`.
   */
  brushVelocityRange(
    vMinKms: number,
    vMaxKms: number,
    ionLabel?: string,
    context?: EvaluateContext,
  ): SelectionSubset {
    const lo = Math.min(vMinKms, vMaxKms);
    const hi = Math.max(vMinKms, vMaxKms);
    const shortIon = ionLabel ? ionLabel.replace(/\s+\d+(?:\.\d+)?$/, '').trim() : '';
    const loTxt = `${lo >= 0 ? '+' : ''}${Math.round(lo)}`;
    const hiTxt = `${hi >= 0 ? '+' : ''}${Math.round(hi)}`;
    const name = shortIon
      ? `${shortIon} [${loTxt}, ${hiTxt}] km/s`
      : `v [${loTxt}, ${hiTxt}] km/s`;
    const subset = this.addPredicateBrush(
      {
        kind: 'range1d',
        field: 'vlos_kms',
        min: lo,
        max: hi,
      },
      {
        name,
        origin: 'spectra',
        context,
      },
    );
    this.broadcast3dMask();
    return subset;
  }

  invertCurrentSelection(context?: EvaluateContext): void {
    if (this.state.subsets.length === 0) return;
    const existing = this.state.subsets;
    const last = existing[existing.length - 1];
    // Toggle unary invert cleanly if last subset is already an empty-predicate Invert
    let nextSubsets: SelectionSubset[];
    if (last.combine_op === 'invert' && last.predicates.length === 0) {
      nextSubsets = existing.slice(0, -1);
    } else if (existing.length === 1) {
      nextSubsets = [
        {
          ...existing[0],
          combine_op: existing[0].combine_op === 'invert' ? 'union' : 'invert',
        },
      ];
    } else {
      const inv: SelectionSubset = {
        id: `sub-${++this.seq}`,
        name: 'Invert Stack',
        color: SUBSET_PALETTE[existing.length % SUBSET_PALETTE.length],
        predicates: [],
        combine_op: 'invert',
        enabled: true,
        origin: 'phase',
      };
      nextSubsets =
        existing.length >= MAX_SUBSETS
          ? [...existing.slice(0, MAX_SUBSETS - 1), inv]
          : [...existing, inv];
    }
    this.state = { ...this.state, subsets: nextSubsets };
    this.emit();
    void this.evaluateWithBackend(context ?? this.lastContext);
  }

  toggleSubset(id: string): void {
    if (typeof id !== 'string' || id.trim().length === 0) return;
    if (!this.state.subsets.some((s) => s.id === id)) return;
    const next = this.state.subsets.map((s) =>
      s.id === id ? { ...s, enabled: !s.enabled } : s,
    );
    if (next.some((s) => s.enabled)) {
      this.state = { ...this.state, subsets: next };
      this.emit();
      void this.evaluateWithBackend(this.lastContext);
    } else {
      this.evalAbort?.abort();
      this.evalAbort = null;
      this.evalReqSeq += 1;
      this.state = {
        ...this.state,
        subsets: next,
        evaluation: null,
        evaluating: false,
        lastError: null,
      };
      this.emit();
      this.broadcast3dMask();
    }
  }

  cycleSubsetOp(id: string): void {
    if (typeof id !== 'string' || id.trim().length === 0) return;
    if (!this.state.subsets.some((s) => s.id === id)) return;
    const order: SubsetOp[] = ['union', 'intersect', 'subtract', 'invert'];
    const next = this.state.subsets.map((s) => {
      if (s.id !== id) return s;
      const idx = order.indexOf(s.combine_op);
      const nextOp = order[(idx + 1) % order.length];
      return { ...s, combine_op: nextOp };
    });
    this.state = { ...this.state, subsets: next };
    this.emit();
    if (next.some((s) => s.enabled)) {
      void this.evaluateWithBackend(this.lastContext);
    }
  }

  removeSubset(id: string): void {
    if (typeof id !== 'string' || id.trim().length === 0) return;
    const next = this.state.subsets.filter((s) => s.id !== id);
    if (next.length === this.state.subsets.length) return;
    if (next.length === 0) {
      this.clearAll();
      return;
    }
    this.state = { ...this.state, subsets: next };
    this.emit();
    void this.evaluateWithBackend(this.lastContext);
  }

  setCatalogBrush(brush: CatalogBrushSelection | null): void {
    this.state = { ...this.state, catalogBrush: brush ? cloneCatalogBrush(brush) : null };
    this.emit();
  }

  clearAll(): void {
    this.evalAbort?.abort();
    this.evalAbort = null;
    this.evalReqSeq += 1;
    this.state = {
      ...this.state,
      subsets: [],
      evaluation: null,
      evaluating: false,
      lastError: null,
      catalogBrush: null,
    };
    this.emit();
    this.broadcast3dMask();
  }

  async evaluateWithBackend(context: EvaluateContext = {}): Promise<SelectionEvaluateResponse | null> {
    this.lastContext = { ...this.lastContext, ...context };
    const enabled = this.state.subsets.filter((s) => s.enabled);
    if (enabled.length === 0) {
      this.evalAbort?.abort();
      this.evalAbort = null;
      this.evalReqSeq += 1;
      this.state = { ...this.state, evaluation: null, evaluating: false, lastError: null };
      this.emit();
      this.broadcast3dMask();
      return null;
    }

    this.evalAbort?.abort();
    const ctrl = new AbortController();
    this.evalAbort = ctrl;
    const reqId = ++this.evalReqSeq;

    this.state = { ...this.state, evaluating: true, lastError: null };
    this.emit();

    const body = {
      subsets: this.state.subsets.map((s) => ({
        id: s.id,
        name: s.name,
        color: s.color,
        predicates: s.predicates,
        combine_op: s.combine_op,
        enabled: s.enabled,
      })),
      los_parcels: this.lastContext.losParcels,
      object_id: this.lastContext.objectId,
      scale: this.lastContext.scale,
      suite: this.lastContext.suite,
      box_size_kpc: this.lastContext.boxSizeKpc,
      vel_window_kms: this.lastContext.velWindowKms,
      profile_pixels: this.lastContext.profilePixels,
      b_turb_kms: this.lastContext.bTurbKms,
    };

    try {
      const resp = await fetch(`${API_BASE}/api/selection/evaluate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
      const rawData = (await resp.json()) as SelectionEvaluateResponse;
      if (reqId !== this.evalReqSeq || ctrl.signal.aborted) return null;
      const data = cloneEvaluation(rawData);
      if (this.evalAbort === ctrl) this.evalAbort = null;
      this.state = {
        ...this.state,
        evaluation: data,
        evaluating: false,
        lastError: null,
      };
      this.emit();
      this.broadcast3dMask();
      return cloneEvaluation(data);
    } catch (err) {
      if (reqId !== this.evalReqSeq || ctrl.signal.aborted) return null;
      if (this.evalAbort === ctrl) this.evalAbort = null;
      this.state = {
        ...this.state,
        evaluating: false,
        lastError: err instanceof Error ? err.message : 'Selection evaluation failed',
      };
      this.emit();
      this.broadcast3dMask();
      return null;
    }
  }

  broadcast3dMask(): void {
    if (typeof window === 'undefined') return;
    const enabled = this.state.subsets.filter((s) => s.enabled);
    const active = enabled.length > 0 && this.state.highlight3dMode !== 'off';
    const primary = enabled[enabled.length - 1] ?? enabled[0] ?? null;
    const ev = this.state.evaluation;

    const payload: SelectionMask3dPayload = {
      active,
      mode: active ? this.state.highlight3dMode : 'off',
      color: primary?.color ?? '#38bdf8',
      name:
        enabled.length === 1
          ? enabled[0].name
          : enabled.length > 1
            ? `${enabled.length} Linked Subsets`
            : '',
      cellCount: ev?.combined.cell_count ?? 0,
      totalCells: ev?.combined.total_cells ?? 0,
      massFraction: ev?.combined.mass_fraction ?? 0,
      volumeFraction: ev?.combined.volume_fraction ?? 0,
      halfWidthKpc: ev?.half_width_kpc ?? (this.lastContext.boxSizeKpc ? this.lastContext.boxSizeKpc * 0.5 : 200),
      bboxKpc: ev?.combined.bbox_kpc
        ? ([...ev.combined.bbox_kpc] as [number, number, number, number, number, number])
        : null,
      previewCloudXyz: Array.isArray(ev?.preview_cloud_xyz)
        ? ev.preview_cloud_xyz.map(([x, y, z]) => [x, y, z] as [number, number, number])
        : [],
      phaseBounds: extractPhaseBounds(enabled),
      sourceLabel: ev?.source_label ?? '',
    };

    window.dispatchEvent(
      new CustomEvent<SelectionMask3dPayload>('cgs-set-subset-mask', { detail: payload }),
    );
  }

  async exportSubset(format: 'csv' | 'json' = 'csv', context?: EvaluateContext): Promise<boolean> {
    const ctx = { ...this.lastContext, ...(context ?? {}) };
    if (!this.hasActiveSubsets()) return false;

    const body = {
      subsets: this.state.subsets.map((s) => ({
        id: s.id,
        name: s.name,
        color: s.color,
        predicates: s.predicates,
        combine_op: s.combine_op,
        enabled: s.enabled,
      })),
      format,
      max_rows: 25000,
      los_parcels: ctx.losParcels,
      object_id: ctx.objectId,
      scale: ctx.scale,
      suite: ctx.suite,
      box_size_kpc: ctx.boxSizeKpc,
    };

    try {
      const resp = await fetch(`${API_BASE}/api/selection/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!resp.ok) return false;
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = format === 'json' ? 'halosight-linked-subset.json' : 'halosight-linked-subset.csv';
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      return true;
    } catch {
      return false;
    }
  }
}

export const selectionStore = new SelectionStore();
