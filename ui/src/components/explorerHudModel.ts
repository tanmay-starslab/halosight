/**
 * Pure Explorer HUD logic (no DOM, no CSS) so node tests can pin it.
 */
import type { ActivitySnapshot } from '../state/activityStore';
import type { ExplorerLayerLegend, View3dView } from '../lib/controlGate';
import type { FieldId, IonSpectrum, LosProfileSample, UiMode } from '../types';
import { formatPrettyUnits } from '../utils/mathFormat';
import type { ExplorerLayerId } from './Viewport3D';
import { cssGradient } from '../../../portals/shared/js/colormaps.js';

/**
 * Store field each Explorer layer writes to `activeField`. It must be the first field of
 * EXPLORER_LAYERS[layer] in portals/shared/js/view3d_rules.js (pinned by explorerHudModel.test.ts).
 * null: the layer's quantity (vmag/vlos, Bmag) is not a store FieldId, so the store is left alone
 * rather than being given a different quantity under the layer's name.
 */
export const EXPLORER_LAYER_STORE_FIELD: Readonly<Record<ExplorerLayerId, FieldId | null>> = {
  density: 'nH',
  temperature: 'T',
  starlight: 'nH',
  metals: 'Z',
  velocity: null,
  magnetic: null,
};

/** Candidate viewer species per Explorer layer (mirrors EXPLORER_LAYERS in portals/shared/js/view3d_rules.js). */
export const EXPLORER_LAYER_FIELDS: Readonly<Record<ExplorerLayerId, readonly string[]>> = {
  density: ['nH', 'HI'],
  temperature: ['T'],
  starlight: ['nH', 'HI'],
  metals: ['Z'],
  velocity: ['vmag', 'vlos'],
  magnetic: ['Bmag'],
};

export interface LayerLegendReadout {
  hasData: boolean;
  gradient: string;
  lowLabel: string;
  highLabel: string;
  unitLabel: string;
  tooltip: string;
}

export function formatLegendBound(value: number, isLog: boolean, signed?: boolean): string {
  if (!Number.isFinite(value)) return '—';
  if (!isLog) {
    const rounded = Math.round(value);
    if (rounded < 0) return `−${Math.abs(rounded)}`;
    if (rounded > 0 && signed) return `+${rounded}`;
    return String(rounded);
  }
  const absFixed = Math.abs(value) < 0.005 ? 0 : value;
  const text = Number.isInteger(Number((absFixed * 10).toFixed(6)))
    ? absFixed.toFixed(1)
    : Number(absFixed.toFixed(2)).toString();
  return text.startsWith('-') ? `−${text.slice(1)}` : text;
}

function clampPct(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.max(0, Math.min(100, Math.round(value)));
}

/** Whether the viewer already draws `layer`: a new field replaces the old picture only once its data is in. */
export function layerIsDrawn(layer: ExplorerLayerId, view: Pick<View3dView, 'legend'> | null | undefined): boolean {
  const drawn = view?.legend?.species;
  return typeof drawn === 'string' && EXPLORER_LAYER_FIELDS[layer].includes(drawn);
}

/** Pick the live iframe legend when it matches `layer`, else the iframe's per-layer legend for `layer`. */
export function resolveLayerLegend(
  layer: ExplorerLayerId,
  view: Pick<View3dView, 'mode' | 'legend' | 'explorerLegends'> | null | undefined,
): ExplorerLayerLegend | null {
  if (!view || typeof layer !== 'string' || !Object.hasOwn(EXPLORER_LAYER_FIELDS, layer)) return null;
  const candidates = EXPLORER_LAYER_FIELDS[layer];
  const live = view.legend ?? null;
  if (
    live &&
    typeof live.species === 'string' &&
    candidates.includes(live.species) &&
    (!live.mode || !view.mode || live.mode === view.mode)
  ) {
    return live;
  }
  const perLayer = view.explorerLegends;
  if (perLayer && typeof perLayer === 'object' && Object.hasOwn(perLayer, layer)) {
    return perLayer[layer] ?? null;
  }
  return null;
}

/** Format the active Explorer layer's colorbar gradient, range, and units strictly from the 3D iframe state. */
export function buildLayerLegendReadout(
  layer: ExplorerLayerId,
  view: Pick<View3dView, 'mode' | 'legend' | 'explorerLegends'> | null | undefined,
): LayerLegendReadout {
  const empty: LayerLegendReadout = {
    hasData: false,
    gradient: '',
    lowLabel: '—',
    highLabel: '—',
    unitLabel: '',
    tooltip: 'Waiting for 3D viewer colour scale',
  };
  const legend = resolveLayerLegend(layer, view);
  if (
    !legend ||
    typeof legend.cmap !== 'string' ||
    !legend.cmap.trim() ||
    !Number.isFinite(legend.lo) ||
    !Number.isFinite(legend.hi)
  ) {
    return empty;
  }
  const cmap = legend.cmap.trim();
  let gradient = '';
  try {
    gradient = cssGradient(cmap);
  } catch {
    return empty;
  }
  const prettyUnits = formatPrettyUnits(typeof legend.units === 'string' ? legend.units : '');
  const unitLabel = legend.isLog
    ? (prettyUnits ? `log₁₀ ${prettyUnits}` : 'log₁₀')
    : prettyUnits;
  const lowLabel = formatLegendBound(legend.lo, legend.isLog, legend.signed);
  const highLabel = formatLegendBound(legend.hi, legend.isLog, legend.signed);
  const words =
    Array.isArray(legend.words) &&
    legend.words.length === 2 &&
    typeof legend.words[0] === 'string' &&
    typeof legend.words[1] === 'string'
      ? ` (${legend.words[0]} to ${legend.words[1]})`
      : '';
  const unitPart = unitLabel ? ` ${unitLabel}` : '';
  const species = typeof legend.species === 'string' ? legend.species : layer;
  return {
    hasData: true,
    gradient,
    lowLabel,
    highLabel,
    unitLabel,
    tooltip: `${species}: ${lowLabel} to ${highLabel}${unitPart}${words}; ${cmap}`,
  };
}

export interface ActivityChipReadout {
  visible: boolean;
  busy: boolean;
  label: string;
  progressPct: number | null;
  tooltip: string;
}

/** Concise HUD status chip summary for active background downloads or AI tasks. */
export function buildActivityChipReadout(
  snap: Pick<ActivitySnapshot, 'isOpen' | 'totalActiveCount' | 'archiveDownloads' | 'agentTasks'>,
): ActivityChipReadout {
  if (!snap || typeof snap !== 'object') {
    return {
      visible: false,
      busy: false,
      label: '',
      progressPct: null,
      tooltip: 'Background activity',
    };
  }
  const activeCount =
    typeof snap.totalActiveCount === 'number' && Number.isFinite(snap.totalActiveCount) && snap.totalActiveCount > 0
      ? Math.floor(snap.totalActiveCount)
      : 0;
  if (activeCount <= 0 && !snap.isOpen) {
    return {
      visible: false,
      busy: false,
      label: '',
      progressPct: null,
      tooltip: 'Background activity',
    };
  }
  if (activeCount <= 0) {
    return {
      visible: true,
      busy: false,
      label: 'Activity',
      progressPct: null,
      tooltip: 'Inspect live background activity, downloads, and tasks',
    };
  }

  const archives = Array.isArray(snap.archiveDownloads) ? snap.archiveDownloads : [];
  const tasks = Array.isArray(snap.agentTasks) ? snap.agentTasks : [];
  const activeArchive = archives.find(
    (j) => j && (j.status === 'downloading' || j.status === 'pending'),
  );
  const activeTask = tasks.find(
    (t) => t && (t.status === 'running' || t.status === 'queued' || t.status === 'pending'),
  );

  let label = `${activeCount} active job${activeCount === 1 ? '' : 's'}`;
  let progressPct: number | null = null;
  let detail = '';

  if (activeCount === 1 && activeTask) {
    progressPct = clampPct(activeTask.progress);
    const title =
      typeof activeTask.title === 'string' && activeTask.title.trim().length > 0
        ? activeTask.title.trim()
        : 'Task';
    const shortTitle = title.length > 22 ? `${title.slice(0, 21)}…` : title;
    label = progressPct !== null ? `${shortTitle} (${progressPct}%)` : shortTitle;
    const summary = typeof activeTask.summary === 'string' ? activeTask.summary.trim() : '';
    detail = summary ? `${title}: ${summary}` : title;
  } else if (activeCount === 1 && activeArchive) {
    progressPct = clampPct(activeArchive.progressPct);
    const base =
      typeof activeArchive.sim === 'string' && activeArchive.sim.trim().length > 0
        ? activeArchive.sim.trim()
        : 'Archive';
    label = progressPct !== null ? `${base} (${progressPct}%)` : `${base} download`;
    detail = typeof activeArchive.filename === 'string' ? activeArchive.filename : '';
  } else if (activeTask && clampPct(activeTask.progress) !== null) {
    progressPct = clampPct(activeTask.progress);
    detail = `${activeCount} background jobs running`;
  } else if (activeArchive && clampPct(activeArchive.progressPct) !== null) {
    progressPct = clampPct(activeArchive.progressPct);
    detail = `${activeCount} background jobs running`;
  }

  return {
    visible: true,
    busy: true,
    label,
    progressPct,
    tooltip: detail ? `${detail} (click to inspect)` : 'Background jobs running (click to inspect)',
  };
}

/** Next option index for Explorer object picker listbox keyboard navigation. */
export function nextPickerOptionIndex(
  currentIdx: number,
  count: number,
  key: 'ArrowDown' | 'ArrowUp' | 'Home' | 'End',
): number {
  if (!Number.isFinite(count) || count <= 0) return -1;
  const total = Math.floor(count);
  if (total <= 0) return -1;
  if (key === 'Home') return 0;
  if (key === 'End') return total - 1;
  const idx = Number.isFinite(currentIdx) ? Math.trunc(currentIdx) : -1;
  if (key === 'ArrowDown') return idx < 0 || idx >= total ? 0 : (idx + 1) % total;
  return idx <= 0 || idx >= total ? total - 1 : idx - 1;
}

/** The layer that shows `field` (the first match; starlight shares nH with density), or null. */
export function explorerLayerForField(field: FieldId): ExplorerLayerId | null {
  if (field === 'HI') return 'density';
  for (const [layer, f] of Object.entries(EXPLORER_LAYER_STORE_FIELD) as [ExplorerLayerId, FieldId | null][]) {
    if (f === field) return layer;
  }
  return null;
}

/**
 * Layer to show when Explorer is entered. Keeps the current layer unless research changed
 * activeField since that layer was picked and some layer shows the new field.
 */
export function explorerEntryLayer(
  current: ExplorerLayerId,
  activeField: FieldId,
  fieldAtSelect: FieldId | null,
): ExplorerLayerId {
  if (typeof current !== 'string' || !Object.hasOwn(EXPLORER_LAYER_STORE_FIELD, current)) {
    return explorerLayerForField(activeField) ?? 'density';
  }
  if (EXPLORER_LAYER_STORE_FIELD[current] === activeField || activeField === fieldAtSelect) return current;
  return explorerLayerForField(activeField) ?? current;
}

export const ELEMENT_PLAIN_NAME: Record<string, string> = {
  HI: 'Hydrogen',
  OI: 'Oxygen',
  MgII: 'Magnesium',
  FeII: 'Iron',
  SiII: 'Silicon',
  SiIII: 'Silicon',
  SiIV: 'Silicon',
  SII: 'Sulfur',
  CII: 'Carbon',
  CIII: 'Carbon',
  CIV: 'Carbon',
  NV: 'Nitrogen',
  OVI: 'Oxygen',
  OVII: 'Oxygen',
  OVIII: 'Oxygen',
  NeVIII: 'Neon',
  NeIX: 'Neon',
  MgX: 'Magnesium',
  FeXVII: 'Iron',
};

export type SpectraSource = 'rust-local' | 'hf-cloud' | 'synthetic';

/** Detail of the window event SpectraPane dispatches when a cast settles. */
export interface SpectraCastDetail {
  objectId: string;
  source: SpectraSource | null;
  /** True when the Rust server synthesized spectra from a procedural/demo snapshot instead of real simulation cells. */
  procedural?: boolean;
  spectra: IonSpectrum[];
  losProfile: LosProfileSample[] | null;
  /** Impact parameter of the sightline actually used (hosted catalog match), in kpc; null when it is the store ray. */
  hostedImpactKpc: number | null;
  error: string | null;
}
export const SPECTRA_CAST_EVENT = 'cgs:spectra-cast';

export const SPECTRA_SOURCE_LABEL: Readonly<Record<SpectraSource, string>> = {
  'rust-local': 'Local server spectra',
  'hf-cloud': 'Hosted catalog spectra',
  synthetic: 'Synthetic preview, no server',
};

export interface BeamChip {
  name: string;
  tooltip: string;
}

export interface BeamReadout {
  chips: BeamChip[];
  sourceLabel: string;
  /** Range of log T over the sightline cells, only when the cast returned a line-of-sight profile. */
  temperature: string | null;
}

/** Two significant figures, so cold ISM cells (tens of K) do not round to 0 K. */
function formatKelvin(logT: number): string | null {
  if (!Number.isFinite(logT)) return null;
  const sig2 = (x: number): string => Number(x.toPrecision(2)).toLocaleString('en-US');
  const t = 10 ** logT;
  if (!Number.isFinite(t) || t <= 0) return null;
  return t >= 1e6 ? `${sig2(t / 1e6)} million K` : `${sig2(t)} K`;
}

/**
 * Beam card content from one settled cast. Elements are ranked by the strongest ion column the cast
 * returned; there is no detection threshold, so nothing is called detected, and an empty cast lists nothing.
 */
export function buildBeamReadout(detail: SpectraCastDetail, maxChips = 5): BeamReadout {
  if (!detail || typeof detail !== 'object') {
    return { chips: [], sourceLabel: '', temperature: null };
  }
  const spectra = Array.isArray(detail.spectra) ? detail.spectra : [];
  const best = new Map<string, IonSpectrum>();
  for (const sp of spectra) {
    if (!sp || !Number.isFinite(sp.logNTotal) || typeof sp.ionId !== 'string') continue;
    const prefix = sp.ionId.split('_')[0];
    if (!prefix || !Object.hasOwn(ELEMENT_PLAIN_NAME, prefix)) continue;
    const name = ELEMENT_PLAIN_NAME[prefix];
    const prev = best.get(name);
    if (!prev || sp.logNTotal > prev.logNTotal) best.set(name, sp);
  }
  const limit = Number.isFinite(maxChips) ? Math.max(0, Math.floor(maxChips)) : 5;
  const chips = Array.from(best.entries())
    .sort((a, b) => b[1].logNTotal - a[1].logNTotal)
    .slice(0, limit)
    .map(([name, sp]) => ({
      name,
      tooltip: `${typeof sp.label === 'string' && sp.label.trim() ? sp.label : sp.ionId}: log N = ${sp.logNTotal.toFixed(2)}`,
    }));

  let temperature: string | null = null;
  // raycast.rs writes log_t = 0 for non-finite T and clamps T below 1 K to it: not a measured temperature.
  let lo = Infinity;
  let hi = -Infinity;
  const profile = Array.isArray(detail.losProfile) ? detail.losProfile : [];
  for (const s of profile) {
    if (!s || typeof s.log_t !== 'number' || !Number.isFinite(s.log_t) || s.log_t <= 0) continue;
    const t = 10 ** s.log_t;
    if (!Number.isFinite(t) || t <= 0) continue;
    if (s.log_t < lo) lo = s.log_t;
    if (s.log_t > hi) hi = s.log_t;
  }
  if (Number.isFinite(lo) && Number.isFinite(hi)) {
    const loStr = formatKelvin(lo);
    const hiStr = formatKelvin(hi);
    if (loStr && hiStr) {
      temperature = lo === hi ? loStr : `${loStr} to ${hiStr}`;
    }
  }
  const sourceLabel =
    detail.source === 'rust-local' && detail.procedural
      ? 'Procedural model, not simulation data'
      : typeof detail.source === 'string' && Object.hasOwn(SPECTRA_SOURCE_LABEL, detail.source)
        ? SPECTRA_SOURCE_LABEL[detail.source]
        : '';
  return {
    chips,
    sourceLabel,
    temperature,
  };
}

/**
 * Wiring shared by every path that turns Explorer on (header button, Shift+E, hash navigation, Labs mission,
 * command palette): when the store enters explorer, run the same entry work setUiMode does and mount the HUD.
 * If the HUD cannot load, fall back to research instead of staying in a half-explorer state.
 */
export function wireExplorerEntry(deps: {
  subscribe: (fn: (state: { uiMode: UiMode }, changed: Set<string>) => void) => void;
  onEnter: () => void;
  mount: () => Promise<unknown>;
  fallback: () => void;
}): void {
  if (!deps || typeof deps.subscribe !== 'function') return;
  deps.subscribe((state, changed) => {
    if (!state || !changed || typeof changed.has !== 'function') return;
    if (!changed.has('uiMode') || state.uiMode !== 'explorer') return;
    deps.onEnter();
    try {
      Promise.resolve(deps.mount()).catch(() => deps.fallback());
    } catch {
      deps.fallback();
    }
  });
}

/** SpectraPane calls this when a cast settles (success or failure); aborted casts dispatch nothing. */
export function dispatchSpectraCast(detail: SpectraCastDetail): void {
  if (
    typeof window !== 'undefined' &&
    typeof window.dispatchEvent === 'function' &&
    typeof CustomEvent === 'function'
  ) {
    window.dispatchEvent(new CustomEvent<SpectraCastDetail>(SPECTRA_CAST_EVENT, { detail }));
  }
}

/** What the beam card may show: only a settled cast of the active object counts. */
export function beamCardState(
  pending: boolean,
  cast: SpectraCastDetail | null,
  activeObjectId: string,
): 'pending' | 'error' | 'ready' {
  if (pending || !cast || !activeObjectId || cast.objectId !== activeObjectId) return 'pending';
  const hasSpectra = Array.isArray(cast.spectra) && cast.spectra.length > 0;
  return cast.error && !hasSpectra ? 'error' : 'ready';
}
