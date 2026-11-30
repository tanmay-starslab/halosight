import {
  selectionStore,
  type EvaluateContext,
  type SelectionPredicate,
  type SelectionSubset,
} from './selection';
import { extractActiveVelocityRange } from '../lib/velocityBrush';

export type VelocityWindow = readonly [number, number];

export type GasPhaseName = 'cold' | 'cool' | 'warm' | 'hot';

export type VelocitySubsetFilter =
  | { kind: 'phase'; phase: GasPhaseName }
  | { kind: 'temperature'; minLogT: number; maxLogT: number }
  | { kind: 'density'; minLogNh: number; maxLogNh: number }
  | { kind: 'radial_shell'; minKpc: number; maxKpc: number };

export interface BrushableGasCell {
  vLosKms: number;
  logT: number;
  logNh: number;
  radiusKpc?: number;
}

export interface VelocityBrushState {
  velocityWindow: VelocityWindow | null;
  subsetFilter: VelocitySubsetFilter | null;
  ionLabel: string | null;
  origin: 'spectra' | 'phase' | 'radial' | 'catalog' | null;
  active: boolean;
}

export interface SubsetFluxComputation {
  tauSubset: number[];
  tauTotal: number[];
  fluxSubset: number[];
  fluxTotal: number[];
}

export const PHASE_LOG_T_BOUNDS: Record<GasPhaseName, readonly [number, number]> = {
  cold: [-Infinity, 4.0],
  cool: [4.0, 4.7],
  warm: [4.7, 5.7],
  hot: [5.7, Infinity],
};

/** Convert a `VelocitySubsetFilter` into a `SelectionPredicate` compatible with `selectionStore`. */
export function subsetFilterToPredicate(filter: VelocitySubsetFilter): SelectionPredicate {
  switch (filter.kind) {
    case 'phase': {
      const [lo, hi] = PHASE_LOG_T_BOUNDS[filter.phase];
      return {
        kind: 'range1d',
        field: 'log10_t',
        min: Number.isFinite(lo) ? lo : 0.0,
        max: Number.isFinite(hi) ? hi : 10.0,
      };
    }
    case 'temperature':
      return {
        kind: 'range1d',
        field: 'log10_t',
        min: Math.min(filter.minLogT, filter.maxLogT),
        max: Math.max(filter.minLogT, filter.maxLogT),
      };
    case 'density':
      return {
        kind: 'range1d',
        field: 'log10_nh',
        min: Math.min(filter.minLogNh, filter.maxLogNh),
        max: Math.max(filter.minLogNh, filter.maxLogNh),
      };
    case 'radial_shell':
      return {
        kind: 'range1d',
        field: 'radius_kpc',
        min: Math.min(filter.minKpc, filter.maxKpc),
        max: Math.max(filter.minKpc, filter.maxKpc),
      };
  }
}

/** Test whether a single gas cell satisfies an optional `VelocitySubsetFilter`. */
export function matchesSubsetFilter(
  cell: BrushableGasCell,
  filter: VelocitySubsetFilter | null,
): boolean {
  if (!filter) return true;
  switch (filter.kind) {
    case 'phase': {
      const [lo, hi] = PHASE_LOG_T_BOUNDS[filter.phase];
      return cell.logT >= lo && cell.logT < hi;
    }
    case 'temperature': {
      const lo = Math.min(filter.minLogT, filter.maxLogT);
      const hi = Math.max(filter.minLogT, filter.maxLogT);
      return cell.logT >= lo && cell.logT <= hi;
    }
    case 'density': {
      const lo = Math.min(filter.minLogNh, filter.maxLogNh);
      const hi = Math.max(filter.minLogNh, filter.maxLogNh);
      return cell.logNh >= lo && cell.logNh <= hi;
    }
    case 'radial_shell': {
      if (cell.radiusKpc === undefined || !Number.isFinite(cell.radiusKpc)) return false;
      const lo = Math.min(filter.minKpc, filter.maxKpc);
      const hi = Math.max(filter.minKpc, filter.maxKpc);
      return cell.radiusKpc >= lo && cell.radiusKpc <= hi;
    }
  }
}

/** Test whether a gas cell matches the active velocity window and optional subset filter. */
export function matchesVelocityBrush(
  cell: BrushableGasCell,
  brush: Pick<VelocityBrushState, 'velocityWindow' | 'subsetFilter'>,
): boolean {
  if (brush.velocityWindow) {
    const [lo, hi] = brush.velocityWindow;
    if (cell.vLosKms < lo || cell.vLosKms > hi) return false;
  }
  return matchesSubsetFilter(cell, brush.subsetFilter);
}

/** Return a boolean selection mask for `cells` under the given brush state. */
export function filterCellsByBrush(
  cells: readonly BrushableGasCell[],
  brush: Pick<VelocityBrushState, 'velocityWindow' | 'subsetFilter'>,
): boolean[] {
  return cells.map((cell) => matchesVelocityBrush(cell, brush));
}

/**
 * Compute exact subset-isolated optical depth and normalized flux:
 *   tau_subset(v) = sum_{i in subset} tau_i(v)
 *   F_subset(v)   = exp(-tau_subset(v))
 *   F_total(v)    = exp(-tau_total(v))
 * Because tau_i(v) >= 0, this physically guarantees F_subset(v) >= F_total(v)
 * for every pixel and exact identity F_subset(v) === F_total(v) when all cells are selected.
 */
export function computeSubsetFluxProfile(
  tauPerCell: readonly (readonly number[])[],
  selectedMask: readonly boolean[],
): SubsetFluxComputation {
  const nPixels = tauPerCell[0]?.length ?? 0;
  const tauSubset = new Array<number>(nPixels).fill(0);
  const tauTotal = new Array<number>(nPixels).fill(0);

  for (let c = 0; c < tauPerCell.length; c++) {
    const cellTau = tauPerCell[c];
    const inSubset = Boolean(selectedMask[c]);
    const len = Math.min(nPixels, cellTau.length);
    for (let p = 0; p < len; p++) {
      const val = Number.isFinite(cellTau[p]) && cellTau[p] > 0 ? cellTau[p] : 0;
      tauTotal[p] += val;
      if (inSubset) {
        tauSubset[p] += val;
      }
    }
  }

  const fluxSubset = tauSubset.map((t) => Math.exp(-t));
  const fluxTotal = tauTotal.map((t) => Math.exp(-t));
  return { tauSubset, tauTotal, fluxSubset, fluxTotal };
}

type VelocityBrushListener = (state: VelocityBrushState) => void;

export class VelocityBrushStore {
  private state: VelocityBrushState = {
    velocityWindow: null,
    subsetFilter: null,
    ionLabel: null,
    origin: null,
    active: false,
  };
  private listeners = new Set<VelocityBrushListener>();
  private syncingFromSelection = false;
  private unsubSelection: (() => void) | null = null;

  constructor(bindSelectionStore = true) {
    if (bindSelectionStore) {
      this.unsubSelection = selectionStore.subscribe((sel) => {
        if (this.syncingFromSelection) return;
        const enabled = sel.subsets.filter((s) => s.enabled);
        if (enabled.length === 0) {
          if (this.state.active || this.state.velocityWindow !== null || this.state.subsetFilter !== null) {
            this.state = {
              velocityWindow: null,
              subsetFilter: null,
              ionLabel: null,
              origin: null,
              active: false,
            };
            this.emit();
          }
          return;
        }
        const activeVel = extractActiveVelocityRange(enabled);
        const last = enabled[enabled.length - 1];
        const nextWin: VelocityWindow | null = activeVel ? [activeVel.vMin, activeVel.vMax] : null;
        const prevWin = this.state.velocityWindow;
        const winChanged =
          (prevWin === null) !== (nextWin === null) ||
          (prevWin !== null &&
            nextWin !== null &&
            (prevWin[0] !== nextWin[0] || prevWin[1] !== nextWin[1]));
        const nextOrigin = last?.origin ?? null;
        if (winChanged || this.state.origin !== nextOrigin || !this.state.active) {
          this.state = {
            ...this.state,
            velocityWindow: nextWin,
            origin: nextOrigin,
            active: true,
          };
          this.emit();
        }
      });
    }
  }

  get(): VelocityBrushState {
    return this.state;
  }

  subscribe(listener: VelocityBrushListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    for (const fn of this.listeners) {
      fn(this.state);
    }
  }

  setVelocityWindow(
    vMinKms: number,
    vMaxKms: number,
    opts?: {
      ionLabel?: string;
      subsetFilter?: VelocitySubsetFilter | null;
      context?: EvaluateContext;
    },
  ): SelectionSubset | null {
    if (!Number.isFinite(vMinKms) || !Number.isFinite(vMaxKms)) return null;
    const lo = Math.min(vMinKms, vMaxKms);
    const hi = Math.max(vMinKms, vMaxKms);
    if (hi - lo <= 0) return null;

    const nextFilter = opts?.subsetFilter !== undefined ? opts.subsetFilter : this.state.subsetFilter;
    this.state = {
      velocityWindow: [lo, hi],
      subsetFilter: nextFilter,
      ionLabel: opts?.ionLabel ?? this.state.ionLabel,
      origin: 'spectra',
      active: true,
    };

    let subset: SelectionSubset | null = null;
    this.syncingFromSelection = true;
    try {
      subset = selectionStore.brushVelocityRange(lo, hi, opts?.ionLabel, opts?.context);
      if (nextFilter) {
        const prevMode = selectionStore.get().combineMode;
        selectionStore.setCombineMode('intersect');
        selectionStore.addPredicateBrush(subsetFilterToPredicate(nextFilter), {
          origin: 'spectra',
          context: opts?.context,
        });
        selectionStore.setCombineMode(prevMode);
      }
    } finally {
      this.syncingFromSelection = false;
    }

    this.emit();
    return subset;
  }

  setSubsetFilter(
    filter: VelocitySubsetFilter | null,
    context?: EvaluateContext,
  ): void {
    const prevWin = this.state.velocityWindow;
    this.state = {
      ...this.state,
      subsetFilter: filter,
      active: Boolean(prevWin || filter),
    };

    if (prevWin) {
      this.setVelocityWindow(prevWin[0], prevWin[1], {
        ionLabel: this.state.ionLabel ?? undefined,
        subsetFilter: filter,
        context,
      });
      return;
    }

    this.syncingFromSelection = true;
    try {
      if (filter) {
        selectionStore.addPredicateBrush(subsetFilterToPredicate(filter), {
          origin: 'spectra',
          context,
        });
      } else {
        selectionStore.clearAll();
      }
    } finally {
      this.syncingFromSelection = false;
    }
    this.emit();
  }

  clear(): void {
    const hadState =
      this.state.active ||
      this.state.velocityWindow !== null ||
      this.state.subsetFilter !== null ||
      selectionStore.hasActiveSubsets();
    this.state = {
      velocityWindow: null,
      subsetFilter: null,
      ionLabel: null,
      origin: null,
      active: false,
    };
    this.syncingFromSelection = true;
    try {
      if (selectionStore.hasActiveSubsets()) {
        selectionStore.clearAll();
      }
    } finally {
      this.syncingFromSelection = false;
    }
    if (hadState) {
      this.emit();
    }
  }

  handleKeyDown(ev: { key: string }): boolean {
    if (ev.key === 'Escape' && (this.state.active || selectionStore.hasActiveSubsets())) {
      this.clear();
      return true;
    }
    return false;
  }

  dispose(): void {
    this.unsubSelection?.();
    this.unsubSelection = null;
    this.listeners.clear();
  }
}

export const velocityBrushStore = new VelocityBrushStore(true);
