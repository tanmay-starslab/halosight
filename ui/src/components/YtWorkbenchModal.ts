/**
 * HaloSight Phase B1: Full Native yt Workbench GUI (`YtWorkbenchModal`).
 *
 * Step-by-step visual workbench backed by `/api/yt-workbench/*` and the
 * persistent `scripts/yt_workbench_worker.py` daemon:
 *   1. Local Dataset Browser (`yt.load()`) & Metadata Inspector
 *   2. Visual Data Container & `cut_region` / Boolean Builder
 *   3. AST-Whitelisted `unyt`-Validated Derived Field Editor
 *   4. Interactive 6-Mode Plot & Hover Readout Canvas (FRB / 1D Profile / Stats)
 *   5. 1-Click PEP 8 `import yt` Script & Jupyter Notebook Export
 */

import { API_BASE, notifyEnvMutationCompleted } from '../api/client';
import { triggerBlobDownload } from '../lib/exportUtils';
import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { bindBackdropClickGuard } from '../lib/modalOverlayGuard';
import { workspaceRouter } from '../state/workspaceRouter';
import { escapeHtml } from '../utils/mathFormat';
import { safeExp, safeFixed, safeRoundLocale } from '../utils/safeFormat';

import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
export const YT_PLOT_MODES = [
  'slice',
  'projection',
  'profile_1d',
  'phase_2d',
  'particle',
  'volume_stats',
] as const;

export type YtPlotMode = (typeof YT_PLOT_MODES)[number];

export const YT_CONTAINER_KINDS = [
  'all_data',
  'sphere',
  'disk',
  'box',
  'ray',
  'ortho_ray',
  'cut_region',
  'boolean',
] as const;

export type YtContainerKind = (typeof YT_CONTAINER_KINDS)[number];

export const YT_COMPARISON_OPS = ['<', '<=', '>', '>=', '==', '!='] as const;
export type YtComparisonOp = (typeof YT_COMPARISON_OPS)[number];

export const YT_BOOLEAN_OPS = ['AND', 'OR', 'NOT'] as const;
export type YtBooleanOp = (typeof YT_BOOLEAN_OPS)[number];

export const YT_COLORMAPS = [
  'viridis',
  'inferno',
  'magma',
  'plasma',
  'cividis',
  'coolwarm',
  'RdBu_r',
  'cubehelix',
] as const;

export interface YtDerivedFieldPreset {
  id: string;
  label: string;
  ftype: string;
  name: string;
  formula: string;
  units: string;
  aliases: Record<string, [string, string]>;
}

export const YT_DERIVED_FIELD_PRESETS: readonly YtDerivedFieldPreset[] = [
  {
    id: 'thermal_pressure_over_kb',
    label: 'Thermal Pressure (P / kB)',
    ftype: 'gas',
    name: 'thermal_pressure_over_kb',
    formula: '(rho / (0.6 * m_p)) * T',
    units: 'K/cm**3',
    aliases: {
      rho: ['gas', 'density'],
      T: ['gas', 'temperature'],
    },
  },
  {
    id: 'gas_entropy_kev_cm2',
    label: 'Gas Entropy K (keV cm2)',
    ftype: 'gas',
    name: 'gas_entropy_kev_cm2',
    formula: '(k_B * T) / ((rho / (1.16 * m_p)) ** (2 / 3))',
    units: 'keV*cm**2',
    aliases: {
      rho: ['gas', 'density'],
      T: ['gas', 'temperature'],
    },
  },
  {
    id: 'sound_speed_kms',
    label: 'Adiabatic Sound Speed (km/s)',
    ftype: 'gas',
    name: 'sound_speed_kms',
    formula: 'sqrt((5 / 3) * k_B * T / (0.6 * m_p))',
    units: 'km/s',
    aliases: {
      T: ['gas', 'temperature'],
    },
  },
  {
    id: 'density_contrast',
    label: 'Log Density Contrast',
    ftype: 'gas',
    name: 'density_contrast',
    formula: 'log10(maximum(rho / rho_0, 1e-12))',
    units: 'dimensionless',
    aliases: {
      rho: ['gas', 'density'],
    },
  },
];

export interface YtCutCondition {
  field: [string, string];
  op: YtComparisonOp;
  value: number;
  units: string;
}

export interface YtContainerAst {
  kind: YtContainerKind;
  center?: 'c' | 'max' | 'min' | [number, number, number];
  center_units?: string;
  radius?: number;
  radius_units?: string;
  normal?: [number, number, number];
  height?: number;
  height_units?: string;
  left_edge?: [number, number, number];
  right_edge?: [number, number, number];
  start_point?: [number, number, number];
  end_point?: [number, number, number];
  axis?: 'x' | 'y' | 'z';
  coords?: [number, number];
  units?: string;
  source?: YtContainerAst;
  combinator?: 'and' | 'or';
  conditions?: YtCutCondition[];
  op?: YtBooleanOp;
  children?: YtContainerAst[];
}

export interface YtDerivedFieldSpec {
  ftype: string;
  name: string;
  formula: string;
  units: string;
  aliases: Record<string, [string, string]>;
  sampling_type: 'local' | 'cell' | 'particle';
}

export interface YtPlotSpec {
  mode: YtPlotMode;
  field: [string, string];
  axis: 'x' | 'y' | 'z';
  center?: 'c' | 'max' | 'min' | [number, number, number] | null;
  center_units?: string | null;
  width?: number | null;
  width_units?: string | null;
  weight_field?: [string, string] | null;
  method: 'integrate' | 'mip' | 'sum';
  colormap: string;
  log_scale: boolean;
  resolution: number;
  x_field?: [string, string];
  y_field?: [string, string];
  z_field?: [string, string];
  n_bins: number;
  x_log: boolean;
  y_log: boolean;
  ptype?: string;
}

export interface YtExecuteRequest {
  dataset_id?: string;
  path?: string;
  container: YtContainerAst;
  derived_fields: YtDerivedFieldSpec[];
  plot: YtPlotSpec;
}

export interface YtStatusResponse {
  yt_available: boolean;
  unyt_available: boolean;
  yt_version: string | null;
  unyt_version: string | null;
  python_executable: string | null;
  worker_script_available: boolean;
  supported_frontends: Array<{ code: string; frontend: string; pattern: string }>;
  install_command: string;
}

export interface YtBrowseEntry {
  name: string;
  path: string;
  is_dir: boolean;
  size_bytes: number;
  yt_dataset_hint?: {
    detected: boolean;
    code: string;
    entrypoint_path: string;
    badge: string;
  };
}

export interface YtBrowseResponse {
  current_path: string;
  parent_path: string | null;
  roots: string[];
  entries: YtBrowseEntry[];
}

export interface YtDatasetMetadata {
  dataset_id: string;
  basename: string;
  frontend: string;
  sim_code_label: string;
  dimensionality: number;
  geometry: string;
  cosmological_simulation: boolean;
  current_redshift: number | null;
  current_time: { value: number; units: string };
  domain_left_edge: { values: [number, number, number]; units: string };
  domain_right_edge: { values: [number, number, number]; units: string };
  domain_width_kpc: [number, number, number];
  domain_center_kpc: [number, number, number];
  field_list: Array<[string, string]>;
  derived_field_list: Array<[string, string]>;
  field_catalog: Array<{
    ftype: string;
    name: string;
    units: string;
    sampling_type: string;
    is_derived: boolean;
  }>;
  particle_types: string[];
  particle_counts: Record<string, number>;
  amr_stats: { max_level: number | null; num_grids: number | null };
}

export interface YtFrbAxesBounds {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface YtFrbPayload {
  width: number;
  height: number;
  values: Array<Array<number | null>>;
  xmin: number;
  xmax: number;
  ymin: number;
  ymax: number;
  x_label: string;
  y_label: string;
  x_units: string;
  y_units: string;
  z_units: string;
  vmin: number;
  vmax: number;
  log_scale: boolean;
  axes_bounds?: YtFrbAxesBounds;
}

export interface YtVolumeStatsPayload {
  cell_count: number;
  total_mass_msun: number | null;
  volume_kpc3: number | null;
  field_min: number;
  field_max: number;
  field_mean: number;
  field_median: number;
  field_std: number;
  field_units: string;
  histogram_edges: number[];
  histogram_counts: number[];
}

export interface YtExecuteResponse {
  dataset_id: string;
  mode: YtPlotMode;
  field: [string, string];
  registered_derived_fields: Array<{
    field: [string, string];
    formula: string;
    units: string;
    inferred_units: string;
  }>;
  png_base64: string | null;
  frb: YtFrbPayload | null;
  profile_1d: {
    x_centers: Array<number | null>;
    y_values: Array<number | null>;
    x_label: string;
    x_units: string;
    y_label: string;
    y_units: string;
  } | null;
  volume_stats: YtVolumeStatsPayload | null;
  python_script: string;
  notebook_json: Record<string, unknown>;
}

export interface FrbHoverReadout {
  x: number;
  y: number;
  value: number | null;
  xLabel: string;
  yLabel: string;
  xUnits: string;
  yUnits: string;
  zUnits: string;
}

export function defaultYtExecuteRequest(): YtExecuteRequest {
  return {
    container: { kind: 'all_data' },
    derived_fields: [],
    plot: {
      mode: 'slice',
      field: ['gas', 'density'],
      axis: 'z',
      center: null,
      center_units: null,
      width: null,
      width_units: null,
      weight_field: null,
      method: 'integrate',
      colormap: 'viridis',
      log_scale: true,
      resolution: 256,
      x_field: ['index', 'radius'],
      y_field: ['gas', 'temperature'],
      z_field: ['gas', 'mass'],
      n_bins: 64,
      x_log: true,
      y_log: true,
      ptype: 'all',
    },
  };
}

export interface YtPlotControlValues {
  mode: YtPlotMode;
  ftype: string;
  fname: string;
  axis: 'x' | 'y' | 'z';
  method: 'integrate' | 'mip' | 'sum';
  colormap: string;
  resolution: number;
  xFtype?: string;
  xFname?: string;
  yFtype?: string;
  yFname?: string;
  x_field?: [string, string];
  y_field?: [string, string];
  weight_field?: [string, string] | null;
  n_bins?: number;
  log_scale?: boolean;
  ptype?: string;
  nBins?: number;
  logScale?: boolean;
  xLog?: boolean;
  yLog?: boolean;
  weightFtype?: string;
  weightFname?: string;
  width?: number | null;
  widthUnits?: string | null;
  center?: 'c' | 'max' | 'min' | [number, number, number] | null;
  centerUnits?: string | null;
}

const VALID_PLOT_MODES: ReadonlySet<YtPlotMode> = new Set(YT_PLOT_MODES);
const VALID_CONTAINER_KINDS: ReadonlySet<YtContainerKind> = new Set(YT_CONTAINER_KINDS);
const VALID_COMPARISON_OPS: ReadonlySet<YtComparisonOp> = new Set(YT_COMPARISON_OPS);
const VALID_BOOLEAN_OPS: ReadonlySet<YtBooleanOp> = new Set(YT_BOOLEAN_OPS);
const VALID_AXES: ReadonlySet<'x' | 'y' | 'z'> = new Set(['x', 'y', 'z']);
const VALID_METHODS: ReadonlySet<'integrate' | 'mip' | 'sum'> = new Set(['integrate', 'mip', 'sum']);
const VALID_STEP_TABS: ReadonlySet<StepTabId> = new Set(['dataset', 'container', 'derived', 'plot', 'export']);
const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_ERROR_LEN = 320;

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function clampInt(raw: unknown, min: number, max: number, fallback: number): number {
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function safePositive(raw: unknown, fallback: number): number {
  const n = typeof raw === 'number' ? raw : Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function isValidCoordTuple(v: unknown): v is [number, number, number] {
  return (
    Array.isArray(v) &&
    v.length === 3 &&
    v.every((x) => typeof x === 'number' && Number.isFinite(x))
  );
}

function sanitizeErrorMsg(err: unknown, fallback = 'Operation failed'): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : String(err ?? '');
  let cleaned = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) cleaned += raw[i];
  }
  const trimmed = cleaned.trim();
  if (!trimmed) return fallback;
  return trimmed.length > MAX_ERROR_LEN ? `${trimmed.slice(0, MAX_ERROR_LEN)}...` : trimmed;
}

function parseValidatedAliases(raw: string): Record<string, [string, string]> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const out: Record<string, [string, string]> = Object.create(null) as Record<string, [string, string]>;
  for (const [k, v] of Object.entries(parsed)) {
    if (!k.trim() || FORBIDDEN_KEYS.has(k)) return null;
    if (
      !Array.isArray(v) ||
      v.length !== 2 ||
      typeof v[0] !== 'string' ||
      typeof v[1] !== 'string' ||
      !v[0].trim() ||
      !v[1].trim()
    ) {
      return null;
    }
    out[k] = [v[0].trim(), v[1].trim()];
  }
  return out;
}

/** Merge plot control inputs into the active plot spec, syncing `z_field` in `phase_2d` mode. */
export function applyPlotControlsToSpec(
  prev: YtPlotSpec,
  controls: YtPlotControlValues,
): YtPlotSpec {
  const mode: YtPlotMode = VALID_PLOT_MODES.has(controls.mode) ? controls.mode : prev.mode;
  const axis: 'x' | 'y' | 'z' = VALID_AXES.has(controls.axis) ? controls.axis : prev.axis;
  const method: 'integrate' | 'mip' | 'sum' = VALID_METHODS.has(controls.method)
    ? controls.method
    : prev.method;
  const selectedField: [string, string] = [controls.ftype, controls.fname];
  const explicitX =
    controls.x_field ??
    (controls.xFtype && controls.xFname
      ? ([controls.xFtype, controls.xFname] as [string, string])
      : undefined);
  let nextXField = explicitX ?? prev.x_field;
  if (mode === 'profile_1d' && !explicitX && !prev.x_field) {
    nextXField = ['index', 'radius'];
  } else if (
    mode === 'phase_2d' &&
    !explicitX &&
    (!prev.x_field || (prev.x_field[0] === 'index' && prev.x_field[1] === 'radius'))
  ) {
    nextXField = ['gas', 'density'];
  }
  const nextYField: [string, string] | undefined =
    controls.y_field ??
    (controls.yFtype && controls.yFname
      ? [controls.yFtype, controls.yFname]
      : prev.y_field);
  const nextWeight: [string, string] | null =
    controls.weight_field !== undefined
      ? controls.weight_field
      : controls.weightFtype && controls.weightFname
        ? [controls.weightFtype, controls.weightFname]
        : controls.weightFtype === '' || controls.weightFname === ''
          ? null
          : (prev.weight_field ?? null);

  const safeResolution = clampInt(
    controls.resolution,
    64,
    1024,
    clampInt(prev.resolution, 64, 1024, 256),
  );
  const safeBins = clampInt(
    controls.n_bins ?? controls.nBins ?? prev.n_bins,
    8,
    256,
    clampInt(prev.n_bins, 8, 256, 64),
  );
  const safeWidth =
    controls.width === undefined
      ? (prev.width ?? null)
      : typeof controls.width === 'number' && Number.isFinite(controls.width) && controls.width > 0
        ? controls.width
        : null;
  const safeCenter =
    controls.center === undefined
      ? (prev.center ?? null)
      : controls.center === null ||
          controls.center === 'c' ||
          controls.center === 'max' ||
          controls.center === 'min' ||
          isValidCoordTuple(controls.center)
        ? controls.center
        : (prev.center ?? null);

  return {
    ...prev,
    mode,
    field: selectedField,
    ...(mode === 'phase_2d' ? { z_field: selectedField } : {}),
    ...(nextXField ? { x_field: nextXField } : {}),
    ...(nextYField ? { y_field: nextYField } : {}),
    ...(nextWeight !== undefined ? { weight_field: nextWeight } : {}),
    axis,
    method,
    colormap: controls.colormap,
    resolution: safeResolution,
    n_bins: safeBins,
    log_scale: controls.log_scale ?? controls.logScale ?? prev.log_scale,
    x_log: controls.xLog ?? prev.x_log,
    y_log: controls.yLog ?? prev.y_log,
    ptype: controls.ptype ?? prev.ptype,
    width: safeWidth,
    width_units:
      safeWidth === null
        ? null
        : controls.widthUnits !== undefined
          ? controls.widthUnits
          : (prev.width_units ?? null),
    center: safeCenter,
    center_units:
      controls.centerUnits !== undefined ? controls.centerUnits : (prev.center_units ?? null),
  };
}

/** Sample a 2D FRB array at normalized canvas coordinates (nx, ny in [0, 1]). */
export function sampleFrbAtNormalized(
  frb: YtFrbPayload,
  nx: number,
  ny: number,
): FrbHoverReadout | null {
  if (
    !frb ||
    !Array.isArray(frb.values) ||
    !Number.isFinite(frb.width) ||
    !Number.isFinite(frb.height) ||
    frb.width <= 0 ||
    frb.height <= 0 ||
    frb.values.length === 0 ||
    !Number.isFinite(nx) ||
    !Number.isFinite(ny) ||
    !Number.isFinite(frb.xmin) ||
    !Number.isFinite(frb.xmax) ||
    !Number.isFinite(frb.ymin) ||
    !Number.isFinite(frb.ymax)
  ) {
    return null;
  }
  const w = Math.floor(frb.width);
  const h = Math.floor(frb.height);
  if (w <= 0 || h <= 0) return null;
  let cx: number;
  let cy: number;
  const ab = frb.axes_bounds;
  if (
    ab &&
    Number.isFinite(ab.left) &&
    Number.isFinite(ab.right) &&
    Number.isFinite(ab.top) &&
    Number.isFinite(ab.bottom) &&
    ab.right > ab.left &&
    ab.bottom > ab.top
  ) {
    if (nx < ab.left || nx > ab.right || ny < ab.top || ny > ab.bottom) {
      return null;
    }
    cx = Math.max(0, Math.min(1, (nx - ab.left) / (ab.right - ab.left)));
    cy = Math.max(0, Math.min(1, (ny - ab.top) / (ab.bottom - ab.top)));
  } else {
    cx = Math.max(0, Math.min(1, nx));
    cy = Math.max(0, Math.min(1, ny));
  }
  const col = Math.max(0, Math.min(w - 1, Math.floor(cx * w)));
  // Canvas y=0 is top, FRB origin is lower (y=0 bottom)
  const row = Math.max(0, Math.min(h - 1, frb.values.length - 1, Math.floor((1 - cy) * h)));
  const rowArr = frb.values[row];
  const rawVal = Array.isArray(rowArr) && col < rowArr.length ? rowArr[col] : null;
  const val = typeof rawVal === 'number' && Number.isFinite(rawVal) ? rawVal : null;
  const physX = frb.xmin + cx * (frb.xmax - frb.xmin);
  const physY = frb.ymin + (1 - cy) * (frb.ymax - frb.ymin);
  if (!Number.isFinite(physX) || !Number.isFinite(physY)) return null;
  return {
    x: physX,
    y: physY,
    value: val,
    xLabel: frb.x_label,
    yLabel: frb.y_label,
    xUnits: frb.x_units,
    yUnits: frb.y_units,
    zUnits: frb.z_units,
  };
}

export const YT_WORKBENCH_BIBTEX = `@article{Turk2011yt,
  author  = {Turk, Matthew J. and Smith, Britton D. and Oishi, Jeffrey S. and Skory, Stephen and Skillman, Samuel W. and Abel, Tom and Norman, Michael L.},
  title   = {yt: A Multi-code Analysis Toolkit for Astrophysical Simulation Data},
  journal = {ApJS},
  year    = {2011},
  volume  = {192},
  number  = {1},
  pages   = {9},
  doi     = {10.1088/0067-0049/192/1/9}
}`;

export interface YtWorkbenchModalOptions {
  onNotify?: (title: string, subtitle?: string) => void;
  onPopOut?: () => void;
  onOpenSettings?: () => void;
}

type StepTabId = 'dataset' | 'container' | 'derived' | 'plot' | 'export';

function ensureYtWorkbenchStyles(): void {
  if (typeof document === 'undefined') return;
  if (document.getElementById('yt-workbench-modal-styles')) return;
  const style = document.createElement('style');
  style.id = 'yt-workbench-modal-styles';
  style.textContent = `
    .ytwb-backdrop {
      position: fixed;
      inset: 0;
      z-index: var(--z-modal);
      display: none;
      align-items: center;
      justify-content: center;
      background: rgba(6, 10, 18, 0.76);
      backdrop-filter: blur(8px);
      padding: 18px;
    }
    .ytwb-backdrop.open { display: flex; }
    .ytwb-dialog {
      width: min(1240px, 96vw);
      height: min(860px, 92vh);
      display: flex;
      flex-direction: column;
      background: var(--bg-surface, #111827);
      color: var(--text-primary, #f1f5f9);
      border: 1px solid var(--border-strong, rgba(148, 163, 184, 0.25));
      border-radius: 14px;
      box-shadow: 0 24px 64px rgba(0, 0, 0, 0.55);
      overflow: hidden;
    }
    .ytwb-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 14px 20px;
      background: var(--bg-surface-2, #161f30);
      border-bottom: 1px solid var(--border-hairline, rgba(148, 163, 184, 0.16));
    }
    .ytwb-title-block { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
    .ytwb-title { margin: 0; font-size: 16px; font-weight: 700; letter-spacing: -0.01em; }
    .ytwb-pill {
      display: inline-flex; align-items: center; gap: 6px;
      font-size: 11.5px; font-weight: 600; padding: 3px 10px; border-radius: 999px;
      border: 1px solid var(--border-hairline, rgba(148, 163, 184, 0.22));
      background: var(--bg-canvas, #0b1120); color: var(--text-secondary, #cbd5e1);
    }
    .ytwb-pill.ok { border-color: rgba(16, 185, 129, 0.45); color: #6ee7b7; }
    .ytwb-pill.warn { border-color: rgba(245, 158, 11, 0.5); color: #fcd34d; }
    .ytwb-header-actions { display: flex; align-items: center; gap: 8px; }
    .ytwb-btn {
      appearance: none; cursor: pointer;
      min-height: 24px; min-width: 24px;
      padding: 6px 12px; border-radius: 8px; font-size: 12.5px; font-weight: 600;
      border: 1px solid var(--border-hairline, rgba(148, 163, 184, 0.24));
      background: var(--bg-surface, #1e293b); color: var(--text-primary, #f1f5f9);
      transition: background 120ms ease, border-color 120ms ease, transform 90ms ease;
    }
    .ytwb-btn:hover { background: var(--bg-hover, #273549); }
    .ytwb-btn:focus-visible { outline: 2px solid var(--accent-primary-text, #38bdf8); outline-offset: 2px; }
    .ytwb-btn-primary {
      background: var(--accent-primary, #0284c7); border-color: transparent; color: #ffffff;
    }
    .ytwb-btn-primary:hover { background: #0369a1; }
    .ytwb-btn-sm { padding: 4px 9px; font-size: 11.5px; }
    .ytwb-tabs {
      display: flex; gap: 6px; padding: 10px 20px;
      background: var(--bg-surface, #111827);
      border-bottom: 1px solid var(--border-hairline, rgba(148, 163, 184, 0.16));
      overflow-x: auto;
    }
    .ytwb-tab {
      appearance: none; cursor: pointer;
      min-height: 24px; min-width: 24px;
      padding: 7px 14px; border-radius: 8px; font-size: 12.5px; font-weight: 600;
      border: 1px solid transparent; background: transparent;
      color: var(--text-secondary, #cbd5e1); white-space: nowrap;
    }
    .ytwb-tab[aria-selected="true"] {
      background: var(--bg-surface-2, #1e293b);
      border-color: var(--accent-primary-text, #38bdf8);
      color: var(--text-primary, #ffffff);
    }
    .ytwb-tab:focus-visible { outline: 2px solid var(--accent-primary-text, #38bdf8); outline-offset: 2px; }
    .ytwb-banner {
      display: none; padding: 10px 20px;
      background: rgba(245, 158, 11, 0.12);
      border-bottom: 1px solid rgba(245, 158, 11, 0.35);
      color: #fde68a; font-size: 12.5px;
      align-items: center; justify-content: space-between; gap: 12px;
    }
    .ytwb-banner.visible { display: flex; }
    .ytwb-body {
      flex: 1; min-height: 0; overflow-y: auto; padding: 18px 20px;
      display: flex; flex-direction: column; gap: 16px;
    }
    .ytwb-pane { display: none; flex-direction: column; gap: 14px; }
    .ytwb-pane.active { display: flex; }
    .ytwb-grid-2 {
      display: grid; grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr); gap: 16px;
    }
    @media (max-width: 860px) {
      .ytwb-grid-2 { grid-template-columns: 1fr; }
    }
    .ytwb-card {
      background: var(--bg-surface-2, #161f30);
      border: 1px solid var(--border-hairline, rgba(148, 163, 184, 0.18));
      border-radius: 10px; padding: 14px 16px;
      display: flex; flex-direction: column; gap: 10px;
    }
    .ytwb-card h3 { margin: 0; font-size: 13.5px; font-weight: 700; color: var(--text-primary, #f8fafc); }
    .ytwb-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .ytwb-field-label {
      display: flex; flex-direction: column; gap: 4px;
      font-size: 11.5px; font-weight: 600; color: var(--text-secondary, #cbd5e1);
      flex: 1; min-width: 120px;
    }
    .ytwb-input, .ytwb-select, .ytwb-textarea {
      width: 100%; box-sizing: border-box;
      padding: 6px 10px; border-radius: 7px; font-size: 12.5px;
      background: var(--bg-canvas, #0b1120); color: var(--text-primary, #f8fafc);
      border: 1px solid var(--border-hairline, rgba(148, 163, 184, 0.25));
      font-family: inherit;
    }
    .ytwb-input:focus-visible, .ytwb-select:focus-visible, .ytwb-textarea:focus-visible {
      outline: 2px solid var(--accent-primary-text, #38bdf8); outline-offset: 1px;
    }
    .ytwb-mono { font-family: var(--font-mono); font-size: 12px; }
    .ytwb-browser-list {
      max-height: 290px; overflow-y: auto; display: flex; flex-direction: column; gap: 4px;
      border: 1px solid var(--border-hairline, rgba(148, 163, 184, 0.15));
      border-radius: 8px; padding: 6px; background: var(--bg-canvas, #0b1120);
    }
    .ytwb-browser-item {
      display: flex; align-items: center; justify-content: space-between; gap: 8px;
      min-height: 24px;
      padding: 6px 8px; border-radius: 6px; cursor: pointer;
      border: 1px solid transparent; background: transparent;
      color: var(--text-primary, #f1f5f9); text-align: left; font-size: 12.5px;
    }
    .ytwb-browser-item:hover { background: var(--bg-hover, #1e293b); }
    .ytwb-browser-item:focus-visible { outline: 2px solid var(--accent-primary-text, #38bdf8); }
    .ytwb-badge {
      font-size: 10.5px; font-weight: 700; padding: 2px 7px; border-radius: 999px;
      background: rgba(56, 189, 248, 0.16); color: #7dd3fc;
      border: 1px solid rgba(56, 189, 248, 0.35);
    }
    .ytwb-meta-grid {
      display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px;
    }
    .ytwb-kv {
      background: var(--bg-canvas, #0b1120); border-radius: 7px; padding: 8px 10px;
      border: 1px solid var(--border-hairline, rgba(148, 163, 184, 0.14));
    }
    .ytwb-kv-k { font-size: 10.5px; text-transform: uppercase; letter-spacing: 0.04em; color: var(--text-muted, #94a3b8); }
    .ytwb-kv-v { font-size: 12.5px; font-weight: 600; color: var(--text-primary, #f8fafc); margin-top: 2px; word-break: break-word; }
    .ytwb-canvas-wrap {
      position: relative; background: #0b0f16; border-radius: 10px;
      border: 1px solid var(--border-hairline, rgba(148, 163, 184, 0.22));
      min-height: 360px; display: flex; align-items: center; justify-content: center;
      overflow: hidden;
    }
    .ytwb-canvas {
      display: block; width: auto; height: auto; max-width: 100%; max-height: 460px;
      object-fit: contain; cursor: crosshair;
    }
    .ytwb-hud {
      position: absolute; left: 12px; bottom: 12px;
      padding: 6px 10px; border-radius: 7px;
      background: rgba(11, 17, 32, 0.88);
      border: 1px solid rgba(148, 163, 184, 0.3);
      color: #e2e8f0; font-size: 11.5px;
      pointer-events: none;
    }
    .ytwb-code-pre {
      margin: 0; padding: 12px 14px; border-radius: 8px;
      background: var(--bg-canvas, #0b1120);
      border: 1px solid var(--border-hairline, rgba(148, 163, 184, 0.18));
      color: #e2e8f0; font-size: 12px; line-height: 1.5;
      overflow: auto; max-height: 380px; white-space: pre;
    }
    .ytwb-error {
      display: none; padding: 9px 12px; border-radius: 8px;
      background: rgba(239, 68, 68, 0.14); border: 1px solid rgba(239, 68, 68, 0.4);
      color: #fecaca; font-size: 12.5px;
    }
    .ytwb-error.visible { display: block; }
    [data-theme="light"] .ytwb-pill.ok {
      border-color: rgba(5, 150, 105, 0.45); background: rgba(16, 185, 129, 0.12); color: #065f46;
    }
    [data-theme="light"] .ytwb-pill.warn {
      border-color: rgba(217, 119, 6, 0.48); background: rgba(245, 158, 11, 0.14); color: #92400e;
    }
    [data-theme="light"] .ytwb-banner {
      background: rgba(245, 158, 11, 0.14); border-bottom-color: rgba(217, 119, 6, 0.35); color: #78350f;
    }
    [data-theme="light"] .ytwb-badge {
      background: rgba(2, 132, 199, 0.12); border-color: rgba(2, 132, 199, 0.35); color: #0369a1;
    }
    [data-theme="light"] .ytwb-error {
      background: rgba(220, 38, 38, 0.1); border-color: rgba(220, 38, 38, 0.38); color: #991b1b;
    }
    [data-theme="light"] .ytwb-code-pre {
      color: #0f172a;
    }
    [data-theme="light"] .ytwb-hud {
      background: rgba(255, 255, 255, 0.94); border-color: rgba(15, 23, 42, 0.2); color: #0f172a;
    }
    @media (prefers-reduced-motion: reduce) {
      .ytwb-btn { transition: none; }
    }
  `;
  document.head.appendChild(style);
}

export class YtWorkbenchModal {
  private _rovingTablistCleanups: Array<() => void> = [];
  private _bindRovingTablists(): void {
    this._unbindRovingTablists();
    if (typeof this.el?.querySelectorAll !== 'function') return;
    this._rovingTablistCleanups = Array.from(
      this.el.querySelectorAll<HTMLElement>('[role="tablist"]'),
    ).map((tl) => bindRovingTablist(tl));
  }
  private _unbindRovingTablists(): void {
    if (Array.isArray(this._rovingTablistCleanups)) {
      for (const fn of this._rovingTablistCleanups) fn();
    }
    this._rovingTablistCleanups = [];
  }
  public readonly el: HTMLElement;
  private readonly opts: YtWorkbenchModalOptions;
  private backdropEl: HTMLDivElement | null = null;
  private isOpenFlag = false;
  private destroyed = false;
  private backdropClickCleanup: (() => void) | null = null;
  private activePlotImage: HTMLImageElement | null = null;

  private status: YtStatusResponse | null = null;
  private browseData: YtBrowseResponse | null = null;
  private loadedDataset: YtDatasetMetadata | null = null;
  private requestState: YtExecuteRequest = defaultYtExecuteRequest();
  private lastResult: YtExecuteResponse | null = null;
  private browseError: string | null = null;
  private statusError: string | null = null;
  private loadError: string | null = null;

  private statusAbort: AbortController | null = null;
  private browseAbort: AbortController | null = null;
  private loadAbort: AbortController | null = null;
  private execAbort: AbortController | null = null;
  private installAbort: AbortController | null = null;
  private statusRequestGen = 0;
  private browseRequestGen = 0;
  private loadRequestGen = 0;
  private execRequestGen = 0;
  private installRequestGen = 0;

  private focusTrap: ModalFocusTrap | null = null;
  private busyTokens = new Set<symbol>();
  private plotImageFailed = false;

  constructor(opts: YtWorkbenchModalOptions = {}) {
    this.opts = opts;
    if (typeof document !== 'undefined') {
      ensureYtWorkbenchStyles();
      const backdrop = document.createElement('div');
      backdrop.className = 'ytwb-backdrop';
      backdrop.setAttribute('data-modal', 'yt-workbench');
      backdrop.setAttribute('aria-hidden', 'true');
      this.backdropEl = backdrop;
      this.el = backdrop;
    } else {
      this.el = {} as HTMLElement;
    }
  }

  public isOpen(): boolean {
    return this.isOpenFlag;
  }

  private detachPlotImage(): void {
    if (this.activePlotImage) {
      this.activePlotImage.onload = null;
      this.activePlotImage.onerror = null;
      this.activePlotImage = null;
    }
  }

  private syncBusyAttr(): void {
    const dialog = this.q<HTMLElement>('.ytwb-dialog');
    dialog?.setAttribute('aria-busy', this.busyTokens.size > 0 ? 'true' : 'false');
  }

  private beginBusy(): symbol {
    const token = Symbol('ytwb-busy');
    this.busyTokens.add(token);
    this.syncBusyAttr();
    return token;
  }

  private endBusy(token: symbol): void {
    this.busyTokens.delete(token);
    this.syncBusyAttr();
  }

  private clearAllBusy(): void {
    this.busyTokens.clear();
    this.syncBusyAttr();
  }

  private resetInstallButton(): void {
    const btn = this.q<HTMLButtonElement>('[data-action="install-cgm-env"]');
    if (btn) {
      btn.disabled = false;
      btn.textContent = 'Install Managed cgm Env';
    }
  }

  public abortPendingRequests(): void {
    const hadExec = this.execAbort !== null;
    this.statusAbort?.abort();
    this.statusAbort = null;
    this.browseAbort?.abort();
    this.browseAbort = null;
    this.loadAbort?.abort();
    this.loadAbort = null;
    this.execAbort?.abort();
    this.execAbort = null;
    this.installAbort?.abort();
    this.installAbort = null;
    this.statusRequestGen += 1;
    this.browseRequestGen += 1;
    this.loadRequestGen += 1;
    this.execRequestGen += 1;
    this.installRequestGen += 1;
    this.detachPlotImage();
    this.clearAllBusy();
    this.resetInstallButton();
    if (hadExec) {
      const hud = this.q<HTMLDivElement>('[data-slot="hover-hud"]');
      if (hud && hud.textContent === 'Executing in yt worker...') {
        hud.textContent = this.lastResult
          ? 'Execution cancelled'
          : 'Load a dataset and click Execute in yt to render';
      }
    }
  }

  public open(opts?: { popout?: boolean }): void {
    if (this.destroyed) return;
    if (opts?.popout) {
      workspaceRouter.popOutToolkit('yt-workbench');
      return;
    }
    ensureYtWorkbenchStyles();
    if (this.backdropEl && !this.backdropEl.hasChildNodes()) {
      this.buildDom();
    }
    if (!this.backdropEl) return;
    if (!this.backdropEl.isConnected && typeof document !== 'undefined') {
      document.body.appendChild(this.backdropEl);
    }
    this.isOpenFlag = true;
    this.backdropEl.classList.add('open');
    this.backdropEl.setAttribute('aria-hidden', 'false');
    if (!this.backdropClickCleanup) {
      this.backdropClickCleanup = bindBackdropClickGuard(this.backdropEl, () => this.close());
    }
    (this.focusTrap ??= new ModalFocusTrap(this.backdropEl, {
      onEscape: () => this.close(),
    })).activate();
    void this.refreshStatus();
    void this.browseDirectory();
    this._bindRovingTablists();
  }

  public openWithPath(path: string): void {
    if (this.destroyed) return;
    this.open();
    const trimmed = typeof path === 'string' ? path.trim() : '';
    if (!trimmed) return;
    const input = this.q<HTMLInputElement>('[data-input="dataset-path"]');
    if (input) input.value = trimmed;
    void this.loadDataset(trimmed);
  }

  public close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    this.backdropClickCleanup?.();
    this.backdropClickCleanup = null;
    this.focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    this.isOpenFlag = false;
    this.abortPendingRequests();
    if (!this.status) {
      this.clearColdSkeletonsOnError('status');
    }
    if (!this.browseData) {
      this.clearColdSkeletonsOnError('browse');
    }
    if (!this.loadedDataset) {
      this.clearColdSkeletonsOnError('load');
    }
    this.backdropEl?.classList.remove('open');
    this.backdropEl?.setAttribute('aria-hidden', 'true');
  }

  public destroy(): void {
    this.destroyed = true;
    this.close({ silent: true });
    this.focusTrap?.destroy();
    this.focusTrap = null;
    this.backdropEl?.remove();
  }

  private buildDom(): void {
    if (typeof document === 'undefined' || !this.backdropEl) return;
    const backdrop = this.backdropEl;

    backdrop.innerHTML = `
      <div class="ytwb-dialog" role="dialog" aria-modal="true" aria-labelledby="ytwb-title" tabindex="-1">
        <div class="ytwb-header">
          <div class="ytwb-title-block">
            <h2 class="ytwb-title" id="ytwb-title">Native yt Workbench</h2>
            <span class="ytwb-pill" data-slot="status-pill">Checking yt environment...</span>
            <span class="ytwb-pill" data-slot="dataset-pill">No dataset loaded</span>
          </div>
          <div class="ytwb-header-actions">
            <button type="button" class="ytwb-btn ytwb-btn-sm" data-action="refresh-status" data-cursor="pointer" data-tooltip="Re-probe local Python yt and unyt packages">Refresh Status</button>
            <button type="button" class="ytwb-btn ytwb-btn-sm" data-action="popout" data-cursor="pointer" data-tooltip="Open Native yt Workbench in a dedicated pop-out view">Pop Out</button>
            <button type="button" class="ytwb-btn ytwb-btn-sm" data-action="close" data-cursor="pointer" aria-label="Close Native yt Workbench" data-tooltip="Close dialog (Esc)">Close</button>
          </div>
        </div>

        <div class="ytwb-banner" data-slot="missing-yt-banner" role="status">
          <span data-slot="missing-yt-msg">yt and unyt were not detected in the active Python environment. Install the managed <code class="ytwb-mono">cgm</code> environment or run <code class="ytwb-mono">pip install yt unyt</code>.</span>
          <div class="ytwb-row">
            <button type="button" class="ytwb-btn ytwb-btn-sm ytwb-btn-primary" data-action="install-cgm-env" data-cursor="pointer" data-tooltip="Install the isolated uv-managed cgm toolkit environment (yt + unyt)">Install Managed cgm Env</button>
            <button type="button" class="ytwb-btn ytwb-btn-sm" data-action="copy-install" data-cursor="pointer" data-tooltip="Copy pip install command">Copy Install Command</button>
          </div>
        </div>

        <div class="ytwb-tabs" role="tablist" aria-label="yt Workbench workflow steps">
          <button type="button" class="ytwb-tab active" role="tab" id="ytwb-tab-dataset" data-tab="dataset" data-cursor="pointer" aria-selected="true" aria-controls="ytwb-panel-dataset" tabindex="0" data-tooltip="Browse local simulation outputs and open with yt.load()">1. Dataset Browser</button>
          <button type="button" class="ytwb-tab" role="tab" id="ytwb-tab-container" data-tab="container" data-cursor="pointer" aria-selected="false" aria-controls="ytwb-panel-container" tabindex="-1" data-tooltip="Build declarative yt data containers, cut_region filters, and boolean regions">2. Container Builder</button>
          <button type="button" class="ytwb-tab" role="tab" id="ytwb-tab-derived" data-tab="derived" data-cursor="pointer" aria-selected="false" aria-controls="ytwb-panel-derived" tabindex="-1" data-tooltip="Define AST-whitelisted unyt-validated derived fields">3. Derived Fields</button>
          <button type="button" class="ytwb-tab" role="tab" id="ytwb-tab-plot" data-tab="plot" data-cursor="pointer" aria-selected="false" aria-controls="ytwb-panel-plot" tabindex="-1" data-tooltip="Render Slice, Projection, 1D Profile, 2D Phase, Particle, or Volume Stats with live hover readout">4. Plot Canvas</button>
          <button type="button" class="ytwb-tab" role="tab" id="ytwb-tab-export" data-tab="export" data-cursor="pointer" aria-selected="false" aria-controls="ytwb-panel-export" tabindex="-1" data-tooltip="Inspect and export reproducible PEP 8 import yt scripts and Jupyter notebooks">5. Script Export</button>
        </div>

        <div class="ytwb-body">
          <div class="ytwb-error" data-slot="error-box" role="alert"></div>

          <!-- Step 1: Local Dataset Browser -->
          <section class="ytwb-pane active" id="ytwb-panel-dataset" data-pane="dataset" role="tabpanel" aria-labelledby="ytwb-tab-dataset">
            <div class="ytwb-grid-2">
              <div class="ytwb-card">
                <h3>Local Simulation Dataset Browser</h3>
                <div class="ytwb-row">
                  <input type="text" class="ytwb-input ytwb-mono" data-input="dataset-path" placeholder="/path/to/DD0010/DD0010 or snap_099.0.hdf5" aria-label="Local dataset path" />
                  <button type="button" class="ytwb-btn ytwb-btn-primary" data-action="load-dataset" data-cursor="pointer" data-tooltip="Call yt.load() on the confined local path">Load Dataset</button>
                </div>
                <div class="ytwb-row">
                  <button type="button" class="ytwb-btn ytwb-btn-sm" data-action="browse-up" data-cursor="pointer" data-tooltip="Navigate to parent directory">Up Directory</button>
                  <span class="ytwb-mono" data-slot="browse-cwd" style="font-size:11.5px;color:var(--text-muted,#94a3b8);"></span>
                </div>
                <div class="ytwb-browser-list" data-slot="browse-list" aria-label="Directory entries"></div>
              </div>

              <div class="ytwb-card">
                <h3>Dataset Metadata Inspector</h3>
                <div class="ytwb-meta-grid" data-slot="dataset-meta">
                  <div class="ytwb-kv"><div class="ytwb-kv-k">Frontend</div><div class="ytwb-kv-v">Not loaded</div></div>
                  <div class="ytwb-kv"><div class="ytwb-kv-k">Redshift / Time</div><div class="ytwb-kv-v">Not loaded</div></div>
                  <div class="ytwb-kv"><div class="ytwb-kv-k">Domain Edges</div><div class="ytwb-kv-v">Not loaded</div></div>
                  <div class="ytwb-kv"><div class="ytwb-kv-k">Fields / Particles</div><div class="ytwb-kv-v">Not loaded</div></div>
                </div>
                <div class="ytwb-card" style="padding:10px 12px;">
                  <h3>Supported Simulation Frontends</h3>
                  <div class="ytwb-row" data-slot="frontends-list"></div>
                </div>
              </div>
            </div>
          </section>

          <!-- Step 2: Visual Data Container & cut_region Builder -->
          <section class="ytwb-pane" id="ytwb-panel-container" data-pane="container" role="tabpanel" aria-labelledby="ytwb-tab-container" hidden>
            <div class="ytwb-grid-2">
              <div class="ytwb-card">
                <h3>Declarative Data Container Builder</h3>
                <div class="ytwb-row">
                  <label class="ytwb-field-label">Container Kind
                    <select class="ytwb-select" data-input="container-kind" data-cursor="pointer">
                      ${YT_CONTAINER_KINDS.map((k) => `<option value="${k}">${k}</option>`).join('')}
                    </select>
                  </label>
                  <label class="ytwb-field-label" data-slot="radius-wrap">Radius
                    <input type="number" step="any" class="ytwb-input" data-input="container-radius" value="0.25" />
                  </label>
                  <label class="ytwb-field-label" data-slot="radius-units-wrap">Units
                    <input type="text" class="ytwb-input" data-input="container-units" value="code_length" />
                  </label>
                </div>
                <div class="ytwb-row" data-slot="center-wrap" style="display:none;">
                  <label class="ytwb-field-label">Center
                    <select class="ytwb-select" data-input="container-center-mode" data-cursor="pointer">
                      <option value="c">Domain Center (c)</option>
                      <option value="max">Density Peak (max)</option>
                      <option value="min">Density Min (min)</option>
                      <option value="coords">Coordinates [x,y,z]</option>
                    </select>
                  </label>
                  <label class="ytwb-field-label" data-slot="center-coords-wrap" style="display:none;">Center X,Y,Z
                    <span class="ytwb-row">
                      <input type="number" step="any" class="ytwb-input" style="width:70px" data-input="container-cx" value="0.5" aria-label="Center X" />
                      <input type="number" step="any" class="ytwb-input" style="width:70px" data-input="container-cy" value="0.5" aria-label="Center Y" />
                      <input type="number" step="any" class="ytwb-input" style="width:70px" data-input="container-cz" value="0.5" aria-label="Center Z" />
                    </span>
                  </label>
                  <label class="ytwb-field-label" data-slot="center-units-wrap" style="display:none;">Center Units
                    <input type="text" class="ytwb-input ytwb-mono" style="width:100px" data-input="container-center-units" value="code_length" />
                  </label>
                </div>
                <div class="ytwb-row" data-slot="disk-wrap" style="display:none;">
                  <label class="ytwb-field-label">Disk Normal [nx,ny,nz]
                    <span class="ytwb-row">
                      <input type="number" step="any" class="ytwb-input" style="width:60px" data-input="disk-nx" value="0" aria-label="Disk normal X" />
                      <input type="number" step="any" class="ytwb-input" style="width:60px" data-input="disk-ny" value="0" aria-label="Disk normal Y" />
                      <input type="number" step="any" class="ytwb-input" style="width:60px" data-input="disk-nz" value="1" aria-label="Disk normal Z" />
                    </span>
                  </label>
                  <label class="ytwb-field-label">Disk Height
                    <input type="number" step="any" class="ytwb-input" style="width:85px" data-input="disk-height" value="0.1" />
                  </label>
                  <label class="ytwb-field-label">Height Units
                    <input type="text" class="ytwb-input ytwb-mono" style="width:95px" data-input="disk-height-units" value="code_length" />
                  </label>
                </div>
                <div class="ytwb-row" data-slot="box-wrap" style="display:none;">
                  <label class="ytwb-field-label">Left Edge [x,y,z]
                    <span class="ytwb-row">
                      <input type="number" step="any" class="ytwb-input" style="width:68px" data-input="box-x0" value="0.25" aria-label="Box left X" />
                      <input type="number" step="any" class="ytwb-input" style="width:68px" data-input="box-y0" value="0.25" aria-label="Box left Y" />
                      <input type="number" step="any" class="ytwb-input" style="width:68px" data-input="box-z0" value="0.25" aria-label="Box left Z" />
                    </span>
                  </label>
                  <label class="ytwb-field-label">Right Edge [x,y,z]
                    <span class="ytwb-row">
                      <input type="number" step="any" class="ytwb-input" style="width:68px" data-input="box-x1" value="0.75" aria-label="Box right X" />
                      <input type="number" step="any" class="ytwb-input" style="width:68px" data-input="box-y1" value="0.75" aria-label="Box right Y" />
                      <input type="number" step="any" class="ytwb-input" style="width:68px" data-input="box-z1" value="0.75" aria-label="Box right Z" />
                    </span>
                  </label>
                </div>
                <div class="ytwb-row" data-slot="ray-wrap" style="display:none;">
                  <label class="ytwb-field-label">Start Point [x,y,z]
                    <span class="ytwb-row">
                      <input type="number" step="any" class="ytwb-input" style="width:68px" data-input="ray-x0" value="0.1" aria-label="Ray start X" />
                      <input type="number" step="any" class="ytwb-input" style="width:68px" data-input="ray-y0" value="0.5" aria-label="Ray start Y" />
                      <input type="number" step="any" class="ytwb-input" style="width:68px" data-input="ray-z0" value="0.5" aria-label="Ray start Z" />
                    </span>
                  </label>
                  <label class="ytwb-field-label">End Point [x,y,z]
                    <span class="ytwb-row">
                      <input type="number" step="any" class="ytwb-input" style="width:68px" data-input="ray-x1" value="0.9" aria-label="Ray end X" />
                      <input type="number" step="any" class="ytwb-input" style="width:68px" data-input="ray-y1" value="0.5" aria-label="Ray end Y" />
                      <input type="number" step="any" class="ytwb-input" style="width:68px" data-input="ray-z1" value="0.5" aria-label="Ray end Z" />
                    </span>
                  </label>
                </div>
                <div class="ytwb-row" data-slot="ortho-ray-wrap" style="display:none;">
                  <label class="ytwb-field-label">Ray Axis
                    <select class="ytwb-select" data-input="ortho-axis" data-cursor="pointer">
                      <option value="x">x</option>
                      <option value="y">y</option>
                      <option value="z">z</option>
                    </select>
                  </label>
                  <label class="ytwb-field-label">Transverse Coords
                    <span class="ytwb-row">
                      <input type="number" step="any" class="ytwb-input" style="width:75px" data-input="ortho-c1" value="0.5" aria-label="Ortho ray coordinate 1" />
                      <input type="number" step="any" class="ytwb-input" style="width:75px" data-input="ortho-c2" value="0.5" aria-label="Ortho ray coordinate 2" />
                    </span>
                  </label>
                </div>
                <div class="ytwb-row" data-slot="boolean-wrap" style="display:none;">
                  <label class="ytwb-field-label">Boolean Operation
                    <select class="ytwb-select" data-input="boolean-op" data-cursor="pointer">
                      <option value="AND">AND (Intersection)</option>
                      <option value="OR">OR (Union)</option>
                      <option value="NOT">NOT (Complement / Difference)</option>
                    </select>
                  </label>
                  <label class="ytwb-field-label">Child A
                    <select class="ytwb-select" data-input="boolean-child-a" data-cursor="pointer">
                      <option value="sphere" selected>sphere</option>
                      <option value="box">box</option>
                      <option value="disk">disk</option>
                      <option value="all_data">all_data</option>
                    </select>
                  </label>
                  <label class="ytwb-field-label">Child B
                    <select class="ytwb-select" data-input="boolean-child-b" data-cursor="pointer">
                      <option value="box" selected>box</option>
                      <option value="sphere">sphere</option>
                      <option value="disk">disk</option>
                      <option value="all_data">all_data</option>
                    </select>
                  </label>
                </div>
                <div class="ytwb-card" data-slot="cut-region-wrap" style="display:none;">
                  <div class="ytwb-row" style="justify-content:space-between;">
                    <h3>cut_region Predicates</h3>
                    <div class="ytwb-row">
                      <select class="ytwb-select" data-input="cut-combinator" aria-label="Cut region predicate combinator" data-cursor="pointer" style="width:auto;">
                        <option value="and">Match ALL (AND)</option>
                        <option value="or">Match ANY (OR)</option>
                      </select>
                      <button type="button" class="ytwb-btn ytwb-btn-sm" data-action="add-condition" data-cursor="pointer" data-tooltip="Add a validated cut_region comparison condition">Add Condition</button>
                    </div>
                  </div>
                  <div data-slot="cut-conditions-list" style="display:flex;flex-direction:column;gap:6px;"></div>
                </div>
              </div>

              <div class="ytwb-card">
                <h3>Compiled Container JSON AST</h3>
                <pre class="ytwb-code-pre ytwb-mono" data-slot="container-ast-preview"></pre>
              </div>
            </div>
          </section>

          <!-- Step 3: Derived Field Editor -->
          <section class="ytwb-pane" id="ytwb-panel-derived" data-pane="derived" role="tabpanel" aria-labelledby="ytwb-tab-derived" hidden>
            <div class="ytwb-grid-2">
              <div class="ytwb-card">
                <h3>AST-Whitelisted Derived Field Editor</h3>
                <div class="ytwb-row">
                  <label class="ytwb-field-label">Astrophysics Preset
                    <select class="ytwb-select" data-input="df-preset" data-cursor="pointer">
                      <option value="">Custom formula</option>
                      ${YT_DERIVED_FIELD_PRESETS.map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.label)}</option>`).join('')}
                    </select>
                  </label>
                </div>
                <div class="ytwb-row">
                  <label class="ytwb-field-label">Field Name
                    <input type="text" class="ytwb-input ytwb-mono" data-input="df-name" placeholder="thermal_pressure_over_kb" />
                  </label>
                  <label class="ytwb-field-label">Target unyt Units
                    <input type="text" class="ytwb-input ytwb-mono" data-input="df-units" placeholder="K/cm**3" />
                  </label>
                </div>
                <label class="ytwb-field-label">Formula (zero eval, strict math AST + unyt constants: k_B, m_p, m_e, G, c, Z_sun, pi)
                  <input type="text" class="ytwb-input ytwb-mono" data-input="df-formula" placeholder="(rho / (0.6 * m_p)) * T" />
                </label>
                <label class="ytwb-field-label">Variable Aliases (JSON map of alias to [ftype, fname])
                  <input type="text" class="ytwb-input ytwb-mono" data-input="df-aliases" value='{"rho":["gas","density"],"T":["gas","temperature"]}' />
                </label>
                <div class="ytwb-row">
                  <button type="button" class="ytwb-btn ytwb-btn-primary" data-action="add-derived-field" data-cursor="pointer" data-tooltip="Queue this derived field for unyt validation and yt execution">Add Derived Field</button>
                </div>
              </div>

              <div class="ytwb-card">
                <h3>Queued Derived Fields</h3>
                <div data-slot="derived-fields-list" style="display:flex;flex-direction:column;gap:8px;">
                  <span style="font-size:12.5px;color:var(--text-muted,#94a3b8);">No custom derived fields added yet.</span>
                </div>
              </div>
            </div>
          </section>

          <!-- Step 4: Interactive Plot & Hover Readout Canvas -->
          <section class="ytwb-pane" id="ytwb-panel-plot" data-pane="plot" role="tabpanel" aria-labelledby="ytwb-tab-plot" hidden>
            <div class="ytwb-card">
              <div class="ytwb-row">
                <label class="ytwb-field-label">Plot Mode
                  <select class="ytwb-select" data-input="plot-mode" data-cursor="pointer">
                    <option value="slice">Slice Plot</option>
                    <option value="projection">Projection Plot</option>
                    <option value="profile_1d">1D Profile</option>
                    <option value="phase_2d">2D Phase Diagram</option>
                    <option value="particle">Particle Map</option>
                    <option value="volume_stats">Volume Statistics</option>
                  </select>
                </label>
                <label class="ytwb-field-label">Field Type
                  <input type="text" class="ytwb-input ytwb-mono" data-input="plot-ftype" value="gas" />
                </label>
                <label class="ytwb-field-label">Field Name
                  <input type="text" class="ytwb-input ytwb-mono" data-input="plot-fname" value="density" />
                </label>
                <label class="ytwb-field-label">Axis
                  <select class="ytwb-select" data-input="plot-axis" data-cursor="pointer">
                    <option value="z">z</option>
                    <option value="x">x</option>
                    <option value="y">y</option>
                  </select>
                </label>
                <label class="ytwb-field-label">Projection Method
                  <select class="ytwb-select" data-input="plot-method" data-cursor="pointer">
                    <option value="integrate">integrate</option>
                    <option value="mip">mip (Maximum Intensity)</option>
                    <option value="sum">sum</option>
                  </select>
                </label>
                <label class="ytwb-field-label">Colormap
                  <select class="ytwb-select" data-input="plot-cmap" data-cursor="pointer">
                    ${YT_COLORMAPS.map((c) => `<option value="${c}">${c}</option>`).join('')}
                  </select>
                </label>
                <label class="ytwb-field-label">Resolution
                  <input type="number" min="64" max="1024" step="64" class="ytwb-input" data-input="plot-res" value="256" />
                </label>
                <label class="ytwb-field-label">X Field (Profile/Phase)
                  <input type="text" class="ytwb-input ytwb-mono" data-input="plot-xfield" value="index:radius" />
                </label>
                <label class="ytwb-field-label">Y Field (Profile/Phase)
                  <input type="text" class="ytwb-input ytwb-mono" data-input="plot-yfield" value="gas:temperature" />
                </label>
                <label class="ytwb-field-label">Weight Field (opt)
                  <input type="text" class="ytwb-input ytwb-mono" data-input="plot-wfield" placeholder="gas:cell_mass" />
                </label>
                <label class="ytwb-field-label">Bins
                  <input type="number" min="8" max="256" step="8" class="ytwb-input" style="width:76px" data-input="plot-nbins" value="64" />
                </label>
                <label class="ytwb-field-label">Particle Type
                  <input type="text" class="ytwb-input ytwb-mono" style="width:90px" data-input="plot-ptype" value="all" />
                </label>
                <label class="ytwb-field-label" data-cursor="pointer" style="flex-direction:row;align-items:center;gap:6px;align-self:flex-end;">
                  <input type="checkbox" data-input="plot-logscale" data-cursor="pointer" checked />
                  <span>Log Scale</span>
                </label>
                <div style="align-self:flex-end;">
                  <button type="button" class="ytwb-btn ytwb-btn-primary" data-action="execute-yt" data-cursor="pointer" data-tooltip="Execute declarative container, derived fields, and plot in persistent yt worker">Execute in yt</button>
                </div>
              </div>
              <div class="ytwb-row">
                <label class="ytwb-field-label">Width (opt)
                  <span class="ytwb-row">
                    <input type="number" step="any" class="ytwb-input" style="width:75px" data-input="plot-width" placeholder="auto" aria-label="Plot width" />
                    <input type="text" class="ytwb-input ytwb-mono" style="width:85px" data-input="plot-width-units" value="code_length" aria-label="Plot width units" />
                  </span>
                </label>
                <label class="ytwb-field-label">Plot Center
                  <select class="ytwb-select" data-input="plot-center-mode" data-cursor="pointer">
                    <option value="domain">Domain Center</option>
                    <option value="max">Density Peak</option>
                    <option value="min">Density Min</option>
                    <option value="coords">Coordinates</option>
                  </select>
                </label>
                <span class="ytwb-row" data-slot="plot-center-coords-wrap" style="display:none;">
                  <input type="number" step="any" class="ytwb-input" style="width:65px" data-input="plot-cx" value="0.5" aria-label="Plot center X" />
                  <input type="number" step="any" class="ytwb-input" style="width:65px" data-input="plot-cy" value="0.5" aria-label="Plot center Y" />
                  <input type="number" step="any" class="ytwb-input" style="width:65px" data-input="plot-cz" value="0.5" aria-label="Plot center Z" />
                  <input type="text" class="ytwb-input ytwb-mono" style="width:90px" data-input="plot-center-units" value="code_length" aria-label="Plot center units" />
                </span>
                <label class="ytwb-row" data-cursor="pointer" style="font-size:12px;align-self:flex-end;">
                  <input type="checkbox" data-input="plot-x-log" data-cursor="pointer" checked /> X Log
                </label>
                <label class="ytwb-row" data-cursor="pointer" style="font-size:12px;align-self:flex-end;">
                  <input type="checkbox" data-input="plot-y-log" data-cursor="pointer" checked /> Y Log
                </label>
              </div>
            </div>

            <div class="ytwb-canvas-wrap" data-slot="canvas-wrap">
              <canvas role="img" class="ytwb-canvas" data-slot="plot-canvas" data-cursor="crosshair" width="560" height="460" aria-label="Interactive yt plot canvas"></canvas>
              <div class="ytwb-hud ytwb-mono" data-slot="hover-hud">Load a dataset and click Execute in yt to render</div>
            </div>

            <div class="ytwb-meta-grid" data-slot="volume-stats-grid" style="display:none;"></div>
          </section>

          <!-- Step 5: 1-Click Script & Notebook Export -->
          <section class="ytwb-pane" id="ytwb-panel-export" data-pane="export" role="tabpanel" aria-labelledby="ytwb-tab-export" hidden>
            <div class="ytwb-card">
              <div class="ytwb-row" style="justify-content:space-between;">
                <h3>Reproducible PEP 8 import yt Script</h3>
                <div class="ytwb-row">
                  <button type="button" class="ytwb-btn ytwb-btn-sm" data-action="copy-script" data-cursor="pointer" data-tooltip="Copy Python script to clipboard">Copy Script</button>
                  <button type="button" class="ytwb-btn ytwb-btn-sm" data-action="download-py" data-cursor="pointer" data-tooltip="Download standalone .py script">Download .py</button>
                  <button type="button" class="ytwb-btn ytwb-btn-sm" data-action="download-ipynb" data-cursor="pointer" data-tooltip="Download Jupyter Notebook (.ipynb)">Download .ipynb</button>
                  <button type="button" class="ytwb-btn ytwb-btn-sm" data-action="copy-bibtex" data-cursor="pointer" data-tooltip="Copy Turk et al. (2011) BibTeX citation">Copy BibTeX</button>
                </div>
              </div>
              <pre class="ytwb-code-pre ytwb-mono" data-slot="script-preview"># Execute a yt workbench query to generate the exact reproducible script.</pre>
            </div>
          </section>
        </div>
      </div>
    `;

    this.wireEvents();
    this.updateContainerAstPreview();
  }

  private q<T extends HTMLElement>(sel: string): T | null {
    return this.backdropEl?.querySelector<T>(sel) ?? null;
  }

  private setError(msg: string | null): void {
    const box = this.q<HTMLDivElement>('[data-slot="error-box"]');
    if (!box) return;
    if (msg) {
      box.textContent = sanitizeErrorMsg(msg);
      box.classList.add('visible');
    } else {
      box.textContent = '';
      box.classList.remove('visible');
    }
  }

  private switchTab(tab: StepTabId): void {
    if (!VALID_STEP_TABS.has(tab)) return;
    const tabs = Array.from(
      this.backdropEl?.querySelectorAll<HTMLButtonElement>('[data-tab]') ?? [],
    );
    syncRovingTablistState(tabs, (btn) => btn.dataset.tab === tab);
    this.backdropEl?.querySelectorAll<HTMLElement>('[data-pane]').forEach((pane) => {
      const isActive = pane.dataset.pane === tab;
      pane.classList.toggle('active', isActive);
      pane.hidden = !isActive;
    });
  }

  private wireEvents(): void {
    if (!this.backdropEl) return;

    this.backdropEl.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (this.destroyed) return;
        const t = btn.dataset.tab as StepTabId | undefined;
        if (t && VALID_STEP_TABS.has(t)) this.switchTab(t);
      });
    });

    this.q('[data-action="close"]')?.addEventListener('click', () => {
      if (!this.destroyed) this.close();
    });
    this.q('[data-action="popout"]')?.addEventListener('click', () => {
      if (this.destroyed) return;
      if (this.opts.onPopOut) {
        this.opts.onPopOut();
      } else {
        workspaceRouter.popOutToolkit('yt-workbench');
      }
    });
    this.q('[data-action="refresh-status"]')?.addEventListener('click', () => {
      if (!this.destroyed) void this.refreshStatus(true);
    });
    this.q('[data-action="install-cgm-env"]')?.addEventListener('click', () => {
      if (!this.destroyed) void this.installManagedCgmEnv();
    });
    this.q('[data-action="copy-install"]')?.addEventListener('click', () => {
      if (!this.destroyed) void this.copyText('pip install yt unyt', 'Install command');
    });
    this.q('[data-action="load-dataset"]')?.addEventListener('click', () => {
      if (this.destroyed) return;
      const path = this.q<HTMLInputElement>('[data-input="dataset-path"]')?.value.trim() ?? '';
      if (path) void this.loadDataset(path);
    });
    this.q<HTMLInputElement>('[data-input="dataset-path"]')?.addEventListener('keydown', (ev) => {
      if (this.destroyed || ev.key !== 'Enter') return;
      const path = (ev.target as HTMLInputElement).value.trim();
      if (path) {
        ev.preventDefault();
        void this.loadDataset(path);
      }
    });
    this.q('[data-action="browse-up"]')?.addEventListener('click', () => {
      if (!this.destroyed && this.browseData?.parent_path) {
        void this.browseDirectory(this.browseData.parent_path);
      }
    });

    // Container controls
    for (const sel of [
      '[data-input="container-kind"]',
      '[data-input="container-center-mode"]',
      '[data-input="boolean-op"]',
      '[data-input="boolean-child-a"]',
      '[data-input="boolean-child-b"]',
      '[data-input="cut-combinator"]',
      '[data-input="ortho-axis"]',
    ]) {
      this.q(sel)?.addEventListener('change', () => {
        if (!this.destroyed) this.syncContainerFromInputs();
      });
    }
    for (const sel of [
      '[data-input="container-radius"]',
      '[data-input="container-units"]',
      '[data-input="container-cx"]',
      '[data-input="container-cy"]',
      '[data-input="container-cz"]',
      '[data-input="container-center-units"]',
      '[data-input="disk-nx"]',
      '[data-input="disk-ny"]',
      '[data-input="disk-nz"]',
      '[data-input="disk-height"]',
      '[data-input="disk-height-units"]',
      '[data-input="box-x0"]',
      '[data-input="box-y0"]',
      '[data-input="box-z0"]',
      '[data-input="box-x1"]',
      '[data-input="box-y1"]',
      '[data-input="box-z1"]',
      '[data-input="ray-x0"]',
      '[data-input="ray-y0"]',
      '[data-input="ray-z0"]',
      '[data-input="ray-x1"]',
      '[data-input="ray-y1"]',
      '[data-input="ray-z1"]',
      '[data-input="ortho-c1"]',
      '[data-input="ortho-c2"]',
    ]) {
      this.q(sel)?.addEventListener('input', () => {
        if (!this.destroyed) this.syncContainerFromInputs();
      });
    }
    this.q<HTMLSelectElement>('[data-input="plot-mode"]')?.addEventListener('change', (ev) => {
      if (this.destroyed) return;
      const m = (ev.target as HTMLSelectElement).value as YtPlotMode;
      const xf = this.q<HTMLInputElement>('[data-input="plot-xfield"]');
      if (xf) {
        const cur = xf.value.trim();
        if (m === 'profile_1d' && (cur === 'gas:density' || cur === '')) {
          xf.value = 'index:radius';
        } else if (m === 'phase_2d' && (cur === 'index:radius' || cur === '')) {
          xf.value = 'gas:density';
        }
      }
    });
    this.q<HTMLSelectElement>('[data-input="plot-center-mode"]')?.addEventListener('change', (ev) => {
      if (this.destroyed) return;
      const wrap = this.q<HTMLElement>('[data-slot="plot-center-coords-wrap"]');
      if (wrap) {
        wrap.style.display = (ev.target as HTMLSelectElement).value === 'coords' ? 'flex' : 'none';
      }
    });
    this.q('[data-action="add-condition"]')?.addEventListener('click', () => {
      if (this.destroyed || this.requestState.container.kind !== 'cut_region') return;
      const conds = this.requestState.container.conditions ?? [];
      conds.push({
        field: ['gas', 'temperature'],
        op: '>',
        value: 1e4,
        units: 'K',
      });
      this.requestState.container.conditions = conds;
      this.renderCutConditions();
      this.updateContainerAstPreview();
    });

    // Derived field preset & add
    this.q<HTMLSelectElement>('[data-input="df-preset"]')?.addEventListener('change', (ev) => {
      if (this.destroyed) return;
      const id = (ev.target as HTMLSelectElement).value;
      const preset = YT_DERIVED_FIELD_PRESETS.find((p) => p.id === id);
      if (!preset) return;
      const nameEl = this.q<HTMLInputElement>('[data-input="df-name"]');
      const unitsEl = this.q<HTMLInputElement>('[data-input="df-units"]');
      const formulaEl = this.q<HTMLInputElement>('[data-input="df-formula"]');
      const aliasesEl = this.q<HTMLInputElement>('[data-input="df-aliases"]');
      if (nameEl) nameEl.value = preset.name;
      if (unitsEl) unitsEl.value = preset.units;
      if (formulaEl) formulaEl.value = preset.formula;
      if (aliasesEl) aliasesEl.value = JSON.stringify(preset.aliases);
    });

    this.q('[data-action="add-derived-field"]')?.addEventListener('click', () => {
      if (this.destroyed) return;
      const name = this.q<HTMLInputElement>('[data-input="df-name"]')?.value.trim() ?? '';
      const units = this.q<HTMLInputElement>('[data-input="df-units"]')?.value.trim() || 'dimensionless';
      const formula = this.q<HTMLInputElement>('[data-input="df-formula"]')?.value.trim() ?? '';
      const aliasesRaw = this.q<HTMLInputElement>('[data-input="df-aliases"]')?.value.trim() || '{}';
      if (!name || !formula) {
        this.setError('Derived field name and formula are required.');
        return;
      }
      const aliases = parseValidatedAliases(aliasesRaw);
      if (!aliases) {
        this.setError('Variable aliases must be a valid JSON object mapping alias names to [ftype, fname].');
        return;
      }
      this.setError(null);
      this.requestState.derived_fields.push({
        ftype: 'gas',
        name,
        formula,
        units,
        aliases,
        sampling_type: 'local',
      });
      this.renderDerivedFieldsList();
    });

    // Execute plot
    this.q('[data-action="execute-yt"]')?.addEventListener('click', () => {
      if (!this.destroyed) void this.executeWorkbench();
    });

    // Interactive hover readout on plot canvas
    const canvas = this.q<HTMLCanvasElement>('[data-slot="plot-canvas"]');
    canvas?.addEventListener('mousemove', (ev) => {
      if (this.destroyed || !this.isOpenFlag || this.plotImageFailed) return;
      const frb = this.lastResult?.frb;
      const hud = this.q<HTMLDivElement>('[data-slot="hover-hud"]');
      if (!isPlainRecord(frb) || !hud || !canvas) return;
      const rect = canvas.getBoundingClientRect();
      if (!Number.isFinite(rect.width) || !Number.isFinite(rect.height) || rect.width <= 0 || rect.height <= 0) return;
      const nx = (ev.clientX - rect.left) / rect.width;
      const ny = (ev.clientY - rect.top) / rect.height;
      const sample = sampleFrbAtNormalized(frb, nx, ny);
      if (!sample) {
        const xLabel = String(frb.x_label ?? 'x');
        const yLabel = String(frb.y_label ?? 'y');
        const zUnits = String(frb.z_units ?? '');
        hud.textContent = `Hover over plot data region for live (${xLabel}, ${yLabel}) -> value [${zUnits}] readout`;
        return;
      }
      const valStr = sample.value !== null && Number.isFinite(sample.value) ? sample.value.toExponential(3) : 'NaN';
      hud.textContent = `${sample.xLabel}=${safeFixed(sample.x, 3)} ${sample.xUnits}, ${sample.yLabel}=${safeFixed(sample.y, 3)} ${sample.yUnits}, value=${valStr} ${sample.zUnits}`;
    });

    // Export actions
    this.q('[data-action="copy-script"]')?.addEventListener('click', () => {
      if (!this.destroyed && this.lastResult?.python_script) {
        void this.copyText(this.lastResult.python_script, 'yt Python script');
      }
    });
    this.q('[data-action="download-py"]')?.addEventListener('click', () => {
      if (!this.destroyed && this.lastResult?.python_script) {
        const blob = new Blob([this.lastResult.python_script], { type: 'text/x-python' });
        triggerBlobDownload(blob, 'halosight_yt_workbench.py');
      }
    });
    this.q('[data-action="download-ipynb"]')?.addEventListener('click', () => {
      if (!this.destroyed && this.lastResult?.notebook_json) {
        try {
          const blob = new Blob([JSON.stringify(this.lastResult.notebook_json, null, 2)], {
            type: 'application/x-ipynb+json',
          });
          triggerBlobDownload(blob, 'halosight_yt_workbench.ipynb');
        } catch (err) {
          this.setError(`Notebook export failed: ${sanitizeErrorMsg(err)}`);
        }
      }
    });
    this.q('[data-action="copy-bibtex"]')?.addEventListener('click', () => {
      if (!this.destroyed) void this.copyText(YT_WORKBENCH_BIBTEX, 'Turk et al. (2011) BibTeX');
    });
  }

  private async installManagedCgmEnv(): Promise<void> {
    if (this.destroyed) return;
    this.installAbort?.abort();
    const ac = new AbortController();
    this.installAbort = ac;
    const gen = ++this.installRequestGen;
    const btn = this.q<HTMLButtonElement>('[data-action="install-cgm-env"]');
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Installing cgm env...';
    }
    const busyToken = this.beginBusy();
    try {
      const resp = await fetch(`${API_BASE}/api/envs/cgm/install`, {
        method: 'POST',
        signal: ac.signal,
      });
      if (this.destroyed || ac.signal.aborted || gen !== this.installRequestGen) return;
      if (!resp.ok) {
        const body = (await resp.json().catch(() => null)) as { error?: unknown } | null;
        if (this.destroyed || ac.signal.aborted || gen !== this.installRequestGen) return;
        const msg =
          typeof body?.error === 'string' && body.error.trim()
            ? body.error
            : `Failed to start cgm env install (HTTP ${resp.status})`;
        this.setError(msg);
      } else {
        notifyEnvMutationCompleted();
        this.setError(null);
        this.opts.onNotify?.('Started managed cgm env install', 'Refresh Status once installation completes');
        await this.refreshStatus(true);
      }
    } catch (err) {
      if (this.destroyed || ac.signal.aborted || gen !== this.installRequestGen || (err as Error)?.name === 'AbortError') return;
      this.setError(`Failed to install cgm env: ${sanitizeErrorMsg(err)}`);
    } finally {
      if (this.installAbort === ac) this.installAbort = null;
      this.endBusy(busyToken);
      if (gen === this.installRequestGen) {
        this.resetInstallButton();
      }
    }
  }

  private async copyText(text: string, label: string): Promise<void> {
    if (this.destroyed) return;
    try {
      if (typeof navigator === 'undefined' || typeof navigator.clipboard?.writeText !== 'function') {
        throw new Error('Clipboard API unavailable');
      }
      await navigator.clipboard.writeText(text);
      if (!this.destroyed) this.opts.onNotify?.(`Copied ${label}`, 'Ready to paste');
    } catch {
      if (!this.destroyed) this.opts.onNotify?.(`Copy failed for ${label}`, 'Clipboard permission unavailable');
    }
  }

  private readNum(sel: string, fallback: number): number {
    const raw = this.q<HTMLInputElement>(sel)?.value;
    if (raw === undefined || raw.trim() === '') return fallback;
    const v = Number(raw);
    return Number.isFinite(v) ? v : fallback;
  }

  private buildSimpleContainerAst(
    kind: 'sphere' | 'box' | 'disk' | 'all_data',
    center: 'c' | 'max' | 'min' | [number, number, number],
    centerUnits: string,
    radius: number,
    units: string,
  ): YtContainerAst {
    if (kind === 'all_data') return { kind: 'all_data' };
    if (kind === 'sphere') {
      const safeRadius = safePositive(radius, 0.25);
      return {
        kind: 'sphere',
        center,
        ...(Array.isArray(center) ? { center_units: centerUnits } : {}),
        radius: safeRadius,
        radius_units: units,
      };
    }
    if (kind === 'disk') {
      const safeRadius = safePositive(radius, 0.25);
      return {
        kind: 'disk',
        center,
        ...(Array.isArray(center) ? { center_units: centerUnits } : {}),
        normal: [
          this.readNum('[data-input="disk-nx"]', 0),
          this.readNum('[data-input="disk-ny"]', 0),
          this.readNum('[data-input="disk-nz"]', 1),
        ],
        radius: safeRadius,
        radius_units: units,
        height: safePositive(this.readNum('[data-input="disk-height"]', safeRadius * 0.4), safeRadius * 0.4),
        height_units:
          this.q<HTMLInputElement>('[data-input="disk-height-units"]')?.value.trim() || units,
      };
    }
    return {
      kind: 'box',
      left_edge: [
        this.readNum('[data-input="box-x0"]', 0.25),
        this.readNum('[data-input="box-y0"]', 0.25),
        this.readNum('[data-input="box-z0"]', 0.25),
      ],
      right_edge: [
        this.readNum('[data-input="box-x1"]', 0.75),
        this.readNum('[data-input="box-y1"]', 0.75),
        this.readNum('[data-input="box-z1"]', 0.75),
      ],
      units,
    };
  }

  private syncContainerFromInputs(): void {
    const rawKind = (this.q<HTMLSelectElement>('[data-input="container-kind"]')?.value ?? 'all_data') as YtContainerKind;
    const kind: YtContainerKind = VALID_CONTAINER_KINDS.has(rawKind) ? rawKind : 'all_data';
    const radius = safePositive(this.readNum('[data-input="container-radius"]', 0.25), 0.25);
    const units = this.q<HTMLInputElement>('[data-input="container-units"]')?.value.trim() || 'code_length';
    const rawCenterMode = this.q<HTMLSelectElement>('[data-input="container-center-mode"]')?.value ?? 'c';
    const centerMode =
      rawCenterMode === 'c' || rawCenterMode === 'max' || rawCenterMode === 'min' || rawCenterMode === 'coords'
        ? rawCenterMode
        : 'c';
    const centerUnits =
      this.q<HTMLInputElement>('[data-input="container-center-units"]')?.value.trim() || 'code_length';
    const center: 'c' | 'max' | 'min' | [number, number, number] =
      centerMode === 'coords'
        ? [
            this.readNum('[data-input="container-cx"]', 0.5),
            this.readNum('[data-input="container-cy"]', 0.5),
            this.readNum('[data-input="container-cz"]', 0.5),
          ]
        : (centerMode as 'c' | 'max' | 'min');
    const rawBoolOp = (this.q<HTMLSelectElement>('[data-input="boolean-op"]')?.value ?? 'AND') as YtBooleanOp;
    const boolOp: YtBooleanOp = VALID_BOOLEAN_OPS.has(rawBoolOp) ? rawBoolOp : 'AND';
    const rawCombinator = this.q<HTMLSelectElement>('[data-input="cut-combinator"]')?.value ?? 'and';
    const combinator: 'and' | 'or' = rawCombinator === 'or' ? 'or' : 'and';

    const showCenter = kind === 'sphere' || kind === 'disk' || kind === 'boolean';
    const setVis = (slot: string, visible: boolean) => {
      const el = this.q<HTMLElement>(`[data-slot="${slot}"]`);
      if (el) el.style.display = visible ? 'flex' : 'none';
    };
    setVis('radius-wrap', kind === 'sphere' || kind === 'disk' || kind === 'boolean');
    setVis('radius-units-wrap', kind !== 'all_data' && kind !== 'cut_region');
    setVis('center-wrap', showCenter);
    setVis('center-coords-wrap', showCenter && centerMode === 'coords');
    setVis('center-units-wrap', showCenter && centerMode === 'coords');
    setVis('disk-wrap', kind === 'disk');
    setVis('box-wrap', kind === 'box');
    setVis('ray-wrap', kind === 'ray');
    setVis('ortho-ray-wrap', kind === 'ortho_ray');
    setVis('cut-region-wrap', kind === 'cut_region');
    setVis('boolean-wrap', kind === 'boolean');

    if (kind === 'all_data') {
      this.requestState.container = { kind: 'all_data' };
    } else if (kind === 'sphere' || kind === 'disk' || kind === 'box') {
      this.requestState.container = this.buildSimpleContainerAst(
        kind,
        center,
        centerUnits,
        radius,
        units,
      );
    } else if (kind === 'ray') {
      this.requestState.container = {
        kind: 'ray',
        start_point: [
          this.readNum('[data-input="ray-x0"]', 0.1),
          this.readNum('[data-input="ray-y0"]', 0.5),
          this.readNum('[data-input="ray-z0"]', 0.5),
        ],
        end_point: [
          this.readNum('[data-input="ray-x1"]', 0.9),
          this.readNum('[data-input="ray-y1"]', 0.5),
          this.readNum('[data-input="ray-z1"]', 0.5),
        ],
        units,
      };
    } else if (kind === 'ortho_ray') {
      const rawAxis = (this.q<HTMLSelectElement>('[data-input="ortho-axis"]')?.value ?? 'x') as 'x' | 'y' | 'z';
      const axis: 'x' | 'y' | 'z' = VALID_AXES.has(rawAxis) ? rawAxis : 'x';
      this.requestState.container = {
        kind: 'ortho_ray',
        axis,
        coords: [
          this.readNum('[data-input="ortho-c1"]', 0.5),
          this.readNum('[data-input="ortho-c2"]', 0.5),
        ],
        units,
      };
    } else if (kind === 'cut_region') {
      const existing =
        this.requestState.container.kind === 'cut_region' && this.requestState.container.conditions
          ? this.requestState.container.conditions
          : [{ field: ['gas', 'temperature'] as [string, string], op: '>' as YtComparisonOp, value: 1e4, units: 'K' }];
      this.requestState.container = {
        kind: 'cut_region',
        source: { kind: 'all_data' },
        combinator,
        conditions: existing,
      };
      this.renderCutConditions();
    } else if (kind === 'boolean') {
      const childAKind = (this.q<HTMLSelectElement>('[data-input="boolean-child-a"]')?.value ?? 'sphere') as
        | 'sphere'
        | 'box'
        | 'disk'
        | 'all_data';
      const childBKind = (this.q<HTMLSelectElement>('[data-input="boolean-child-b"]')?.value ?? 'box') as
        | 'sphere'
        | 'box'
        | 'disk'
        | 'all_data';
      this.requestState.container = {
        kind: 'boolean',
        op: boolOp,
        children: [
          this.buildSimpleContainerAst(childAKind, center, centerUnits, radius, units),
          this.buildSimpleContainerAst(childBKind, center, centerUnits, radius, units),
        ],
      };
    }
    this.updateContainerAstPreview();
  }

  private renderCutConditions(): void {
    const list = this.q<HTMLDivElement>('[data-slot="cut-conditions-list"]');
    if (!list || this.requestState.container.kind !== 'cut_region') return;
    const conds = this.requestState.container.conditions ?? [];
    list.innerHTML = '';
    conds.forEach((cond, idx) => {
      const row = document.createElement('div');
      row.className = 'ytwb-row';
      const safeVal = Number.isFinite(cond.value) ? cond.value : 0;
      row.innerHTML = `
        <input type="text" class="ytwb-input ytwb-mono" style="width:80px" value="${escapeHtml(cond.field[0])}" aria-label="Condition field type" />
        <input type="text" class="ytwb-input ytwb-mono" style="width:120px" value="${escapeHtml(cond.field[1])}" aria-label="Condition field" />
        <select class="ytwb-select" style="width:72px" data-cursor="pointer" aria-label="Comparison operator">
          ${YT_COMPARISON_OPS.map((o) => `<option value="${o}" ${o === cond.op ? 'selected' : ''}>${escapeHtml(o)}</option>`).join('')}
        </select>
        <input type="number" step="any" class="ytwb-input" style="width:100px" value="${safeVal}" aria-label="Threshold value" />
        <input type="text" class="ytwb-input ytwb-mono" style="width:80px" value="${escapeHtml(cond.units)}" aria-label="Units" />
        <button type="button" class="ytwb-btn ytwb-btn-sm" data-cursor="pointer" aria-label="Remove condition ${idx + 1}" data-tooltip="Remove condition">Remove</button>
      `;
      const [ftypeIn, fieldIn, opSel, valIn, unitIn, remBtn] = Array.from(row.children) as [
        HTMLInputElement,
        HTMLInputElement,
        HTMLSelectElement,
        HTMLInputElement,
        HTMLInputElement,
        HTMLButtonElement,
      ];
      ftypeIn.addEventListener('input', () => {
        if (this.destroyed) return;
        cond.field = [ftypeIn.value.trim() || 'gas', cond.field[1]];
        this.updateContainerAstPreview();
      });
      fieldIn.addEventListener('input', () => {
        if (this.destroyed) return;
        cond.field = [cond.field[0], fieldIn.value.trim() || 'density'];
        this.updateContainerAstPreview();
      });
      opSel.addEventListener('change', () => {
        if (this.destroyed) return;
        const nextOp = opSel.value as YtComparisonOp;
        if (VALID_COMPARISON_OPS.has(nextOp)) cond.op = nextOp;
        this.updateContainerAstPreview();
      });
      valIn.addEventListener('input', () => {
        if (this.destroyed) return;
        const v = Number(valIn.value);
        if (Number.isFinite(v)) cond.value = v;
        this.updateContainerAstPreview();
      });
      unitIn.addEventListener('input', () => {
        if (this.destroyed) return;
        cond.units = unitIn.value.trim();
        this.updateContainerAstPreview();
      });
      remBtn.addEventListener('click', () => {
        if (this.destroyed) return;
        conds.splice(idx, 1);
        this.renderCutConditions();
        this.updateContainerAstPreview();
      });
      list.appendChild(row);
    });
  }

  private renderDerivedFieldsList(): void {
    const list = this.q<HTMLDivElement>('[data-slot="derived-fields-list"]');
    if (!list) return;
    if (this.requestState.derived_fields.length === 0) {
      list.innerHTML = '<span style="font-size:12.5px;color:var(--text-muted,#94a3b8);">No custom derived fields added yet.</span>';
      return;
    }
    list.innerHTML = '';
    this.requestState.derived_fields.forEach((df, idx) => {
      const card = document.createElement('div');
      card.className = 'ytwb-kv';
      card.innerHTML = `
        <div class="ytwb-row" style="justify-content:space-between;">
          <strong class="ytwb-mono">(${escapeHtml(df.ftype)}, ${escapeHtml(df.name)}) [${escapeHtml(df.units)}]</strong>
          <button type="button" class="ytwb-btn ytwb-btn-sm" data-cursor="pointer" aria-label="Remove derived field ${escapeHtml(df.name)}" data-tooltip="Remove derived field">Remove</button>
        </div>
        <div class="ytwb-mono" style="margin-top:4px;color:var(--text-secondary,#cbd5e1);">${escapeHtml(df.formula)}</div>
      `;
      card.querySelector('button')?.addEventListener('click', () => {
        if (this.destroyed) return;
        this.requestState.derived_fields.splice(idx, 1);
        this.renderDerivedFieldsList();
      });
      list.appendChild(card);
    });
  }

  private updateContainerAstPreview(): void {
    const pre = this.q<HTMLPreElement>('[data-slot="container-ast-preview"]');
    if (pre) {
      pre.textContent = JSON.stringify(this.requestState.container, null, 2);
    }
  }

  private renderColdSkeletons(scope: 'status' | 'browse' | 'load'): void {
    if (scope === 'status') {
      if (this.statusError) return;
      const frontendsEl = this.q<HTMLDivElement>('[data-slot="frontends-list"]');
      if (frontendsEl) {
        frontendsEl.innerHTML = renderSkeletonLines({
          label: 'Probing yt and unyt simulation frontends',
          widths: [74, 56],
          compact: true,
        });
      }
    } else if (scope === 'browse') {
      if (this.browseError) return;
      const listEl = this.q<HTMLDivElement>('[data-slot="browse-list"]');
      if (listEl) {
        listEl.innerHTML = renderSkeletonCardStack({
          label: 'Browsing local simulation datasets',
          cards: [
            { titleWidth: 52, lineWidths: [80], compact: true },
            { titleWidth: 44, lineWidths: [72], compact: true },
            { titleWidth: 60, lineWidths: [68], compact: true },
          ],
        });
      }
    } else if (scope === 'load') {
      if (this.loadError) return;
      const metaEl = this.q<HTMLDivElement>('[data-slot="dataset-meta"]');
      if (metaEl) {
        metaEl.innerHTML = `<div style="grid-column:1 / -1">${renderSkeletonCardStack({
          label: 'Inspecting yt dataset metadata',
          cards: [
            { titleWidth: 44, lineWidths: [78, 60], compact: true },
          ],
        })}</div>`;
      }
    }
  }

  private clearColdSkeletonsOnError(scope: 'status' | 'browse' | 'load'): void {
    if (scope === 'status') {
      const frontendsEl = this.q<HTMLDivElement>('[data-slot="frontends-list"]');
      if (frontendsEl && frontendsEl.querySelector('.cgs-skeleton-stack')) {
        frontendsEl.innerHTML = '';
      }
    } else if (scope === 'browse') {
      const listEl = this.q<HTMLDivElement>('[data-slot="browse-list"]');
      if (listEl && listEl.querySelector('.cgs-skeleton-stack')) {
        listEl.innerHTML =
          '<div style="padding:8px;font-size:12px;color:var(--text-muted,#94a3b8);">Directory listing unavailable. Enter a confined dataset path above.</div>';
      }
    } else if (scope === 'load') {
      const metaEl = this.q<HTMLDivElement>('[data-slot="dataset-meta"]');
      if (metaEl && metaEl.querySelector('.cgs-skeleton-stack')) {
        metaEl.innerHTML = `
          <div class="ytwb-kv"><div class="ytwb-kv-k">Frontend</div><div class="ytwb-kv-v">Not loaded</div></div>
          <div class="ytwb-kv"><div class="ytwb-kv-k">Redshift / Time</div><div class="ytwb-kv-v">Not loaded</div></div>
          <div class="ytwb-kv"><div class="ytwb-kv-k">Domain Edges</div><div class="ytwb-kv-v">Not loaded</div></div>
          <div class="ytwb-kv"><div class="ytwb-kv-k">Fields / Particles</div><div class="ytwb-kv-v">Not loaded</div></div>
        `;
      }
    }
  }

  private async refreshStatus(force = false): Promise<void> {
    if (this.destroyed) return;
    this.statusAbort?.abort();
    const ac = new AbortController();
    this.statusAbort = ac;
    const gen = ++this.statusRequestGen;

    this.statusError = null;
    if (!this.status) {
      this.renderColdSkeletons('status');
    }

    try {
      const url = `${API_BASE}/api/yt-workbench/status${force ? '?refresh=1' : ''}`;
      const resp = await fetch(url, { signal: ac.signal });
      if (this.destroyed || ac.signal.aborted || gen !== this.statusRequestGen) return;
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = (await resp.json().catch(() => null)) as YtStatusResponse | null;
      if (this.destroyed || ac.signal.aborted || gen !== this.statusRequestGen) return;
      if (!isPlainRecord(data)) {
        throw new Error('Malformed status response payload');
      }
      this.status = data;
      this.statusError = null;
      this.renderStatus();
    } catch (err) {
      if (this.destroyed || ac.signal.aborted || gen !== this.statusRequestGen || (err as Error)?.name === 'AbortError') return;
      this.statusError = sanitizeErrorMsg(err);
      if (!this.status) {
        this.clearColdSkeletonsOnError('status');
      }
      const pill = this.q<HTMLSpanElement>('[data-slot="status-pill"]');
      if (pill) {
        pill.textContent = 'yt status probe failed';
        pill.className = 'ytwb-pill warn';
      }
    } finally {
      if (this.statusAbort === ac) this.statusAbort = null;
    }
  }

  private renderStatus(): void {
    const pill = this.q<HTMLSpanElement>('[data-slot="status-pill"]');
    const banner = this.q<HTMLDivElement>('[data-slot="missing-yt-banner"]');
    const frontendsEl = this.q<HTMLDivElement>('[data-slot="frontends-list"]');
    if (!this.status) return;

    if (pill) {
      if (this.status.yt_available && this.status.unyt_available) {
        pill.textContent = `yt ${this.status.yt_version ?? 'installed'}, unyt ${this.status.unyt_version ?? 'installed'}`;
        pill.className = 'ytwb-pill ok';
      } else {
        pill.textContent = 'yt not installed';
        pill.className = 'ytwb-pill warn';
      }
    }
    if (banner) {
      banner.classList.toggle('visible', !(this.status.yt_available && this.status.unyt_available));
    }
    if (frontendsEl) {
      const frontends = Array.isArray(this.status.supported_frontends)
        ? this.status.supported_frontends.filter((f) => isPlainRecord(f))
        : [];
      frontendsEl.innerHTML = frontends
        .map(
          (f) =>
            `<span class="ytwb-badge" data-tooltip="${escapeHtml(String(f.frontend ?? ''))}: ${escapeHtml(String(f.pattern ?? ''))}">${escapeHtml(String(f.code ?? ''))}</span>`,
        )
        .join('');
    }
  }

  private async browseDirectory(path?: string): Promise<void> {
    if (this.destroyed) return;
    this.browseAbort?.abort();
    const ac = new AbortController();
    this.browseAbort = ac;
    const gen = ++this.browseRequestGen;
    this.browseError = null;
    if (!this.browseData) {
      this.renderColdSkeletons('browse');
    }
    try {
      const qs = path ? `?path=${encodeURIComponent(path)}` : '';
      const resp = await fetch(`${API_BASE}/api/yt-workbench/browse${qs}`, { signal: ac.signal });
      if (this.destroyed || ac.signal.aborted || gen !== this.browseRequestGen || !this.isOpenFlag) return;
      if (!resp.ok) {
        this.browseError = `HTTP ${resp.status}`;
        if (!this.browseData) {
          this.clearColdSkeletonsOnError('browse');
        }
        return;
      }
      const data = (await resp.json().catch(() => null)) as YtBrowseResponse | null;
      if (this.destroyed || ac.signal.aborted || gen !== this.browseRequestGen || !this.isOpenFlag) return;
      if (!isPlainRecord(data) || !Array.isArray(data.entries)) {
        this.browseError = 'Malformed directory listing payload';
        if (!this.browseData) {
          this.clearColdSkeletonsOnError('browse');
        }
        return;
      }
      this.browseData = data;
      this.browseError = null;
      this.renderBrowser();
    } catch (err) {
      if (this.destroyed || ac.signal.aborted || gen !== this.browseRequestGen || (err as Error)?.name === 'AbortError') return;
      this.browseError = sanitizeErrorMsg(err);
      if (!this.browseData) {
        this.clearColdSkeletonsOnError('browse');
      }
      // Non-fatal; user can still type confined path manually
    } finally {
      if (this.browseAbort === ac) this.browseAbort = null;
    }
  }

  private renderBrowser(): void {
    const cwdEl = this.q<HTMLSpanElement>('[data-slot="browse-cwd"]');
    const listEl = this.q<HTMLDivElement>('[data-slot="browse-list"]');
    if (!this.browseData || !listEl) return;
    if (cwdEl) cwdEl.textContent = String(this.browseData.current_path ?? '');
    listEl.innerHTML = '';

    const entries = Array.isArray(this.browseData.entries) ? this.browseData.entries : [];
    if (entries.length === 0) {
      listEl.innerHTML = '<div style="padding:8px;font-size:12px;color:var(--text-muted,#94a3b8);">Empty directory</div>';
      return;
    }

    for (const entry of entries) {
      if (!isPlainRecord(entry)) continue;
      const rawHint = entry.yt_dataset_hint;
      const hint =
        isPlainRecord(rawHint) && rawHint.detected !== false
          ? rawHint
          : null;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ytwb-browser-item';
      btn.setAttribute('data-cursor', 'pointer');
      const badgeHtml = hint
        ? `<span class="ytwb-badge">${escapeHtml(String(hint.badge ?? 'Dataset'))}</span>`
        : entry.is_dir
          ? '<span style="font-size:11px;color:var(--text-muted,#94a3b8);">DIR</span>'
          : '';
      btn.innerHTML = `<span class="ytwb-mono">${escapeHtml(String(entry.name ?? ''))}</span>${badgeHtml}`;
      btn.addEventListener('click', () => {
        if (this.destroyed) return;
        const hintPath = typeof hint?.entrypoint_path === 'string' ? hint.entrypoint_path : '';
        const rawEntryPath = typeof entry.path === 'string' ? entry.path : '';
        const entryPath = hintPath || rawEntryPath;
        if (hint && entryPath) {
          const input = this.q<HTMLInputElement>('[data-input="dataset-path"]');
          if (input) input.value = entryPath;
          void this.loadDataset(entryPath);
        } else if (entry.is_dir && rawEntryPath) {
          void this.browseDirectory(rawEntryPath);
        } else if (rawEntryPath) {
          const input = this.q<HTMLInputElement>('[data-input="dataset-path"]');
          if (input) input.value = rawEntryPath;
        }
      });
      listEl.appendChild(btn);
    }
  }

  private clearExecuteResultDisplay(): void {
    this.lastResult = null;
    this.plotImageFailed = false;
    this.detachPlotImage();
    this.execAbort?.abort();
    this.execAbort = null;
    this.execRequestGen += 1;

    const canvas = this.q<HTMLCanvasElement>('[data-slot="plot-canvas"]');
    if (canvas) {
      const ctx = canvas.getContext('2d');
      ctx?.clearRect(0, 0, canvas.width, canvas.height);
    }
    const hud = this.q<HTMLDivElement>('[data-slot="hover-hud"]');
    if (hud) {
      hud.textContent = 'Load a dataset and click Execute in yt to render';
    }
    const scriptPre = this.q<HTMLPreElement>('[data-slot="script-preview"]');
    if (scriptPre) {
      scriptPre.textContent = '# Execute a yt workbench query to generate the exact reproducible script.';
    }
    const statsGrid = this.q<HTMLDivElement>('[data-slot="volume-stats-grid"]');
    if (statsGrid) {
      statsGrid.innerHTML = '';
      statsGrid.style.display = 'none';
    }
  }

  private async loadDataset(path: string): Promise<void> {
    if (this.destroyed) return;
    this.loadAbort?.abort();
    const ac = new AbortController();
    this.loadAbort = ac;
    const gen = ++this.loadRequestGen;
    this.setError(null);
    this.loadError = null;
    const busyToken = this.beginBusy();
    if (!this.loadedDataset) {
      this.renderColdSkeletons('load');
    }

    try {
      const resp = await fetch(`${API_BASE}/api/yt-workbench/load`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path }),
        signal: ac.signal,
      });
      if (this.destroyed || ac.signal.aborted || gen !== this.loadRequestGen) return;
      const body = (await resp.json().catch(() => null)) as (YtDatasetMetadata & { error?: unknown }) | null;
      if (this.destroyed || ac.signal.aborted || gen !== this.loadRequestGen) return;
      if (!resp.ok) {
        const errMsg =
          typeof body?.error === 'string' && body.error.trim()
            ? body.error
            : `Failed to load dataset (HTTP ${resp.status})`;
        this.loadError = errMsg;
        if (!this.loadedDataset) {
          this.clearColdSkeletonsOnError('load');
        }
        this.setError(this.loadError);
        return;
      }
      if (!isPlainRecord(body) || typeof body.dataset_id !== 'string') {
        this.loadError = 'Malformed dataset metadata payload';
        if (!this.loadedDataset) {
          this.clearColdSkeletonsOnError('load');
        }
        this.setError(this.loadError);
        return;
      }
      this.clearExecuteResultDisplay();
      this.loadedDataset = body;
      this.loadError = null;
      this.requestState.dataset_id = body.dataset_id;
      this.requestState.path = path;
      this.renderDatasetMeta();
      this.opts.onNotify?.(
        'yt Dataset Loaded',
        `${String(body.basename ?? '')} (${String(body.sim_code_label ?? '')})`,
      );
    } catch (err) {
      if ((err as Error).name === 'AbortError') {
        if (gen === this.loadRequestGen && !this.loadedDataset) {
          this.clearColdSkeletonsOnError('load');
        }
        return;
      }
      if (this.destroyed || ac.signal.aborted || gen !== this.loadRequestGen) return;
      this.loadError = `Dataset load failed: ${sanitizeErrorMsg(err)}`;
      if (!this.loadedDataset) {
        this.clearColdSkeletonsOnError('load');
      }
      this.setError(this.loadError);
    } finally {
      if (this.loadAbort === ac) this.loadAbort = null;
      this.endBusy(busyToken);
    }
  }

  private renderDatasetMeta(): void {
    const metaEl = this.q<HTMLDivElement>('[data-slot="dataset-meta"]');
    const dsPill = this.q<HTMLSpanElement>('[data-slot="dataset-pill"]');
    if (!this.loadedDataset || !metaEl) return;
    const ds = this.loadedDataset;
    if (dsPill) {
      dsPill.textContent = `${String(ds.basename ?? '')} (${String(ds.sim_code_label ?? '')})`;
      dsPill.className = 'ytwb-pill ok';
    }
    const zText =
      ds.cosmological_simulation && ds.current_redshift !== null
        ? `z = ${safeFixed(ds.current_redshift, 4)}`
        : `t = ${safeFixed(ds.current_time?.value, 3)} ${String(ds.current_time?.units ?? '')}`.trim();
    const widthText = Array.isArray(ds.domain_width_kpc)
      ? ds.domain_width_kpc.map((v) => safeFixed(v, 2)).join(' x ')
      : '\u2014';
    const nativeCount = Array.isArray(ds.field_list) ? ds.field_list.length : 0;
    const derivedCount = Array.isArray(ds.derived_field_list) ? ds.derived_field_list.length : 0;
    const ptypeCount = Array.isArray(ds.particle_types) ? ds.particle_types.length : 0;
    metaEl.innerHTML = `
      <div class="ytwb-kv"><div class="ytwb-kv-k">Frontend</div><div class="ytwb-kv-v">${escapeHtml(String(ds.frontend ?? ''))} (${escapeHtml(String(ds.sim_code_label ?? ''))})</div></div>
      <div class="ytwb-kv"><div class="ytwb-kv-k">Epoch</div><div class="ytwb-kv-v">${escapeHtml(zText)}</div></div>
      <div class="ytwb-kv"><div class="ytwb-kv-k">Domain Width (kpc)</div><div class="ytwb-kv-v">${widthText}</div></div>
      <div class="ytwb-kv"><div class="ytwb-kv-k">Fields and Particles</div><div class="ytwb-kv-v">${nativeCount} native, ${derivedCount} derived, ${ptypeCount} particle types</div></div>
    `;
  }

  private async executeWorkbench(): Promise<void> {
    if (this.destroyed) return;
    this.execAbort?.abort();
    const ac = new AbortController();
    this.execAbort = ac;
    const gen = ++this.execRequestGen;
    this.setError(null);
    const busyToken = this.beginBusy();

    const rawMode = (this.q<HTMLSelectElement>('[data-input="plot-mode"]')?.value ?? 'slice') as YtPlotMode;
    const mode: YtPlotMode = VALID_PLOT_MODES.has(rawMode) ? rawMode : 'slice';
    const ftype = this.q<HTMLInputElement>('[data-input="plot-ftype"]')?.value.trim() || 'gas';
    const fname = this.q<HTMLInputElement>('[data-input="plot-fname"]')?.value.trim() || 'density';
    const rawAxis = (this.q<HTMLSelectElement>('[data-input="plot-axis"]')?.value ?? 'z') as 'x' | 'y' | 'z';
    const axis: 'x' | 'y' | 'z' = VALID_AXES.has(rawAxis) ? rawAxis : 'z';
    const rawMethod = (this.q<HTMLSelectElement>('[data-input="plot-method"]')?.value ?? 'integrate') as
      | 'integrate'
      | 'mip'
      | 'sum';
    const method: 'integrate' | 'mip' | 'sum' = VALID_METHODS.has(rawMethod) ? rawMethod : 'integrate';
    const colormap = this.q<HTMLSelectElement>('[data-input="plot-cmap"]')?.value ?? 'viridis';
    const resolution = clampInt(this.q<HTMLInputElement>('[data-input="plot-res"]')?.value ?? 256, 64, 1024, 256);
    const xLog = this.q<HTMLInputElement>('[data-input="plot-x-log"]')?.checked ?? true;
    const yLog = this.q<HTMLInputElement>('[data-input="plot-y-log"]')?.checked ?? true;
    const widthRaw = this.q<HTMLInputElement>('[data-input="plot-width"]')?.value.trim() ?? '';
    const widthVal = widthRaw ? Number(widthRaw) : null;
    const width = widthVal !== null && Number.isFinite(widthVal) && widthVal > 0 ? widthVal : null;
    const widthUnits =
      width !== null
        ? this.q<HTMLInputElement>('[data-input="plot-width-units"]')?.value.trim() || 'code_length'
        : null;
    const plotCenterMode = this.q<HTMLSelectElement>('[data-input="plot-center-mode"]')?.value ?? 'domain';
    const plotCenter: 'c' | 'max' | 'min' | [number, number, number] | null =
      plotCenterMode === 'domain'
        ? null
        : plotCenterMode === 'coords'
          ? [
              this.readNum('[data-input="plot-cx"]', 0.5),
              this.readNum('[data-input="plot-cy"]', 0.5),
              this.readNum('[data-input="plot-cz"]', 0.5),
            ]
          : plotCenterMode === 'max' || plotCenterMode === 'min'
            ? plotCenterMode
            : null;
    const plotCenterUnits =
      plotCenterMode === 'coords'
        ? this.q<HTMLInputElement>('[data-input="plot-center-units"]')?.value.trim() || 'code_length'
        : null;

    const parseFieldTuple = (raw: string | undefined): [string, string] | null => {
      const trimmed = (raw ?? '').trim();
      if (!trimmed) return null;
      const parts = trimmed.split(':').map((s) => s.trim()).filter(Boolean);
      if (parts.length === 2) return [parts[0], parts[1]];
      return [ftype, trimmed];
    };
    const xField = parseFieldTuple(this.q<HTMLInputElement>('[data-input="plot-xfield"]')?.value) ?? undefined;
    const yField = parseFieldTuple(this.q<HTMLInputElement>('[data-input="plot-yfield"]')?.value) ?? undefined;
    const wRaw = this.q<HTMLInputElement>('[data-input="plot-wfield"]')?.value;
    const weightField = wRaw && wRaw.trim() ? parseFieldTuple(wRaw) : null;
    const nBins = clampInt(this.q<HTMLInputElement>('[data-input="plot-nbins"]')?.value ?? 64, 8, 256, 64);
    const ptype = this.q<HTMLInputElement>('[data-input="plot-ptype"]')?.value.trim() || 'all';
    const logScale = this.q<HTMLInputElement>('[data-input="plot-logscale"]')?.checked ?? true;

    this.requestState.plot = applyPlotControlsToSpec(this.requestState.plot, {
      mode,
      ftype,
      fname,
      axis,
      method,
      colormap,
      resolution,
      x_field: xField,
      y_field: yField,
      weight_field: weightField,
      n_bins: nBins,
      log_scale: logScale,
      xLog,
      yLog,
      ptype,
      width,
      widthUnits,
      center: plotCenter,
      centerUnits: plotCenterUnits,
    });

    const hud = this.q<HTMLDivElement>('[data-slot="hover-hud"]');
    if (hud) hud.textContent = 'Executing in yt worker...';

    try {
      const resp = await fetch(`${API_BASE}/api/yt-workbench/execute`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(this.requestState),
        signal: ac.signal,
      });
      if (this.destroyed || ac.signal.aborted || gen !== this.execRequestGen) return;
      const body = (await resp.json().catch(() => null)) as (YtExecuteResponse & { error?: unknown }) | null;
      if (this.destroyed || ac.signal.aborted || gen !== this.execRequestGen) return;
      if (!resp.ok) {
        const errMsg =
          typeof body?.error === 'string' && body.error.trim()
            ? body.error
            : `yt execution failed (HTTP ${resp.status})`;
        this.setError(errMsg);
        if (hud) hud.textContent = 'Execution failed';
        return;
      }
      if (!isPlainRecord(body)) {
        this.setError('Malformed yt execution response payload');
        if (hud) hud.textContent = 'Execution failed';
        return;
      }
      this.lastResult = body;
      this.renderExecuteResult(body, gen);
    } catch (err) {
      if (this.destroyed || ac.signal.aborted || gen !== this.execRequestGen || (err as Error)?.name === 'AbortError') return;
      this.setError(`yt execution error: ${sanitizeErrorMsg(err)}`);
      if (hud) hud.textContent = 'Execution failed';
    } finally {
      if (this.execAbort === ac) this.execAbort = null;
      this.endBusy(busyToken);
    }
  }

  private renderExecuteResult(res: YtExecuteResponse, gen: number = this.execRequestGen): void {
    this.plotImageFailed = false;
    this.detachPlotImage();
    const canvas = this.q<HTMLCanvasElement>('[data-slot="plot-canvas"]');
    const hud = this.q<HTMLDivElement>('[data-slot="hover-hud"]');
    const scriptPre = this.q<HTMLPreElement>('[data-slot="script-preview"]');
    const statsGrid = this.q<HTMLDivElement>('[data-slot="volume-stats-grid"]');

    if (scriptPre) {
      scriptPre.textContent = typeof res.python_script === 'string' ? res.python_script : '';
    }

    if (canvas && typeof res.png_base64 === 'string' && res.png_base64.length > 0) {
      const img = new Image();
      this.activePlotImage = img;
      img.onload = () => {
        if (this.activePlotImage === img) this.activePlotImage = null;
        if (this.destroyed || !this.isOpenFlag || gen !== this.execRequestGen) return;
        if (!Number.isFinite(img.width) || !Number.isFinite(img.height) || img.width <= 0 || img.height <= 0) {
          return;
        }
        const rawDpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
        const dpr = Number.isFinite(rawDpr) && rawDpr > 0 ? Math.min(rawDpr, 4) : 1;
        canvas.width = Math.round(img.width * dpr);
        canvas.height = Math.round(img.height * dpr);
        const maxH = 460;
        const wrapW = canvas.parentElement?.clientWidth || img.width;
        const maxW = wrapW > 0 ? wrapW : img.width;
        const scale = Math.min(1, maxH / Math.max(img.height, 1), maxW / Math.max(img.width, 1));
        canvas.style.width = `${Math.round(img.width * scale)}px`;
        canvas.style.height = `${Math.round(img.height * scale)}px`;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.clearRect(0, 0, img.width, img.height);
          ctx.drawImage(img, 0, 0);
        }
      };
      img.onerror = () => {
        if (this.activePlotImage === img) this.activePlotImage = null;
        if (this.destroyed || !this.isOpenFlag || gen !== this.execRequestGen) return;
        this.plotImageFailed = true;
        const ctx = canvas.getContext('2d');
        ctx?.clearRect(0, 0, canvas.width, canvas.height);
        this.setError('Failed to decode rendered plot image.');
        if (hud) hud.textContent = 'Failed to decode rendered plot image.';
      };
      img.src = `data:image/png;base64,${res.png_base64}`;
    } else if (canvas) {
      const ctx = canvas.getContext('2d');
      ctx?.clearRect(0, 0, canvas.width, canvas.height);
    }

    if (hud) {
      const f0 = Array.isArray(res.field) ? String(res.field[0] ?? '') : '';
      const f1 = Array.isArray(res.field) ? String(res.field[1] ?? '') : '';
      const frb = isPlainRecord(res.frb) ? res.frb : null;
      hud.textContent = frb
        ? `Hover over plot for live (${String(frb.x_label ?? 'x')}, ${String(frb.y_label ?? 'y')}) -> value [${String(frb.z_units ?? '')}] readout`
        : `Rendered ${String(res.mode ?? 'plot')} for (${f0}, ${f1})`;
    }

    if (statsGrid) {
      if (isPlainRecord(res.volume_stats)) {
        const st = res.volume_stats;
        const units = escapeHtml(String(st.field_units ?? ''));
        statsGrid.style.display = 'grid';
        statsGrid.innerHTML = `
          <div class="ytwb-kv"><div class="ytwb-kv-k">Cell Count</div><div class="ytwb-kv-v">${safeRoundLocale(st.cell_count)}</div></div>
          <div class="ytwb-kv"><div class="ytwb-kv-k">Mean / Median</div><div class="ytwb-kv-v">${safeExp(st.field_mean, 3)} / ${safeExp(st.field_median, 3)} ${units}</div></div>
          <div class="ytwb-kv"><div class="ytwb-kv-k">Min / Max</div><div class="ytwb-kv-v">${safeExp(st.field_min, 3)} / ${safeExp(st.field_max, 3)} ${units}</div></div>
          <div class="ytwb-kv"><div class="ytwb-kv-k">Std Dev</div><div class="ytwb-kv-v">${safeExp(st.field_std, 3)} ${units}</div></div>
        `;
      } else {
        statsGrid.innerHTML = '';
        statsGrid.style.display = 'none';
      }
    }
  }
}
