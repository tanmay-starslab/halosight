import '../styles/roi-bundle-panel.css';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { API_BASE } from '../api/client';
import { IONS_16 } from '../data/catalog';
import type { CloudyModelId, CosmicObject, EngineMode, IonTransition } from '../types';
import { escapeHtml } from '../utils/mathFormat';
import { UI_SANS, UI_MONO } from '../utils/typography';
import { BINARY_ACCEPT, isNumericArray, type NumericSeries, readPayload } from '../api/binaryPayload';

export type RoiTabId = '2d-pixels' | '3d-cells' | 'bundle';
export type RoiFluxMode = 'flux' | 'tau';
export type RoiGridSize = 3 | 5 | 8;
export type RoiCellFieldKey = 'log_nh' | 'log_t' | 'log_z';

export interface RoiBoxPayload {
  x0_kpc: number;
  y0_kpc: number;
  x1_kpc: number;
  y1_kpc: number;
  depth_start_frac: number;
  depth_end_frac: number;
  /** Projected 2D scalar pixel values extracted from the active 3D viewport ROI */
  pixelValues?: number[] | Float32Array;
  fieldLabel?: string;
  fieldUnit?: string;
}

export interface RoiHistogramDist {
  field: string;
  unit: string;
  bin_edges: number[];
  bin_centers: number[];
  counts: number[];
  sample_count: number;
  min: number;
  max: number;
  median: number;
  p16: number;
  p84: number;
  iqr: number;
  sigma_clipped_mean: number;
  sigma_clipped_std: number;
}

export interface RoiHistogramResponse {
  sample_count: number;
  n_bins: number;
  log_nh: RoiHistogramDist;
  log_t: RoiHistogramDist;
  log_z: RoiHistogramDist;
  median: number;
  p16: number;
  p84: number;
  sigma_clipped_mean: number;
  /** Server `LoadedSnapshot.source`; `demo-*` means demo gas. */
  snapshot_source?: string;
  synthetic?: boolean;
}

export interface RoiBundleSummary {
  ion_name: string;
  ion_label: string;
  wavelength_a: number;
  v_kms: NumericSeries;
  median_flux: NumericSeries;
  p16_flux: NumericSeries;
  p84_flux: NumericSeries;
  median_tau: NumericSeries;
  p16_tau?: NumericSeries;
  p84_tau?: NumericSeries;
  n_rays: number;
  covering_fraction: number;
  log_n_thresh: number;
  median_log_n: number;
  p16_log_n?: number;
  p84_log_n?: number;
  mean_log_n?: number;
}

export interface RoiBundleResponse {
  summary: RoiBundleSummary;
  grid_n: number;
  ray_fluxes: NumericSeries[];
  ray_taus?: NumericSeries[];
  ray_log_ns: NumericSeries;
  /** Server `LoadedSnapshot.source`; `demo-*` means demo gas. */
  snapshot_source?: string;
  synthetic?: boolean;
  /** Ionization model id of the ion densities. */
  model?: string;
}

export interface RoiBundlePanelOptions {
  apiBase?: string;
  /** Selected ionization model. */
  getCloudyModel?: () => CloudyModelId;
  getActiveObject?: () => CosmicObject | null;
  getEngineMode?: () => EngineMode;
  onClose?: () => void;
  onVisibilityChange?: (visible: boolean) => void;
  onTabChange?: (tab: RoiTabId) => void;
}

const ROI_PANEL_STYLES_ID = 'cgs-roi-bundle-panel-styles';

const DEFAULT_ROI_BOX: RoiBoxPayload = {
  x0_kpc: -45,
  y0_kpc: -45,
  x1_kpc: 45,
  y1_kpc: 45,
  depth_start_frac: 0.0,
  depth_end_frac: 1.0,
  fieldLabel: 'log nH',
  fieldUnit: 'cm⁻³',
};

const CELL_FIELD_META: Record<
  RoiCellFieldKey,
  { short: string; axis: string; unit: string; accentDark: string; accentLight: string }
> = {
  log_nh: {
    short: 'log nH',
    axis: 'log₁₀(nₕ / cm⁻³)',
    unit: 'cm⁻³',
    accentDark: '#dca843',
    accentLight: '#9a6508',
  },
  log_t: {
    short: 'log T',
    axis: 'log10(T / K)',
    unit: 'K',
    accentDark: '#60a5fa',
    accentLight: '#1d4ed8',
  },
  log_z: {
    short: 'log Z/Z☉',
    axis: 'log10(Z / Z☉)',
    unit: 'Z☉',
    accentDark: '#4ade80',
    accentLight: '#15803d',
  },
};

function ensureRoiPanelStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(ROI_PANEL_STYLES_ID)) return;
  const style = document.createElement('style');
  style.id = ROI_PANEL_STYLES_ID;
  style.textContent = `
    .roi-bundle-panel {
      position: fixed;
      right: 16px;
      bottom: 44px;
      width: min(468px, calc(100vw - 32px));
      max-height: min(560px, calc(var(--vh, 100vh) - 96px));
      display: flex;
      flex-direction: column;
      border-radius: 14px;
      background: var(--bg-glass-strong, rgba(15, 17, 24, 0.86));
      backdrop-filter: var(--glass-blur, blur(24px) saturate(175%));
      -webkit-backdrop-filter: var(--glass-blur, blur(24px) saturate(175%));
      border: 1px solid var(--border-strong, rgba(255, 255, 255, 0.18));
      box-shadow: var(--shadow-float, 0 16px 40px rgba(0, 0, 0, 0.62)), var(--glass-specular, inset 0 1px 0 rgba(255, 255, 255, 0.125));
      color: var(--text-primary, #f4f5f7);
      font-family: ${UI_SANS};
      font-size: 13px;
      line-height: 1.4;
      z-index: 65;
      overflow: hidden;
      transition: transform 180ms var(--ease-flow, cubic-bezier(0.22, 1, 0.36, 1)), opacity 160ms ease;
    }
    .roi-bundle-panel.is-docked {
      top: 52px;
      right: 12px;
      bottom: 38px;
      max-height: none;
      width: min(452px, calc(100vw - 24px));
    }
    .roi-bundle-panel.is-collapsed {
      max-height: 46px;
    }
    .roi-bundle-panel.is-collapsed .roi-body,
    .roi-bundle-panel.is-collapsed .roi-footer {
      display: none;
    }
    .roi-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 9px 12px;
      border-bottom: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.09));
      flex-shrink: 0;
    }
    .roi-title-wrap {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
    }
    .roi-title {
      font-size: 13px;
      font-weight: 600;
      letter-spacing: -0.01em;
      color: var(--text-primary, #f4f5f7);
      white-space: nowrap;
    }
    .roi-dims-badge {
      font-size: 11.5px;
      font-weight: 500;
      font-variant-numeric: tabular-nums;
      color: var(--accent-text, #f2cf80);
      background: var(--accent-soft, rgba(217, 164, 65, 0.15));
      border: 1px solid var(--accent-border, rgba(217, 164, 65, 0.46));
      border-radius: 999px;
      padding: 1px 8px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .roi-header-actions {
      display: flex;
      align-items: center;
      gap: 4px;
      flex-shrink: 0;
    }
    .roi-icon-btn {
      width: 26px;
      height: 26px;
      border-radius: 7px;
      display: inline-grid;
      place-items: center;
      color: var(--text-secondary, #c0c6d2);
      background: transparent;
      border: 1px solid transparent;
      font-size: 13px;
      cursor: pointer;
    }
    .roi-icon-btn:hover {
      background: var(--bg-hover, rgba(255, 255, 255, 0.065));
      color: var(--text-primary, #f4f5f7);
      border-color: var(--border-hairline, rgba(255, 255, 255, 0.09));
    }
    .roi-icon-btn.is-active {
      background: var(--accent-soft, rgba(217, 164, 65, 0.15));
      color: var(--accent-text, #f2cf80);
      border-color: var(--accent-border, rgba(217, 164, 65, 0.46));
    }
    .roi-body {
      display: flex;
      flex-direction: column;
      gap: 9px;
      padding: 10px 12px;
      overflow-y: auto;
      min-height: 0;
      flex: 1 1 auto;
    }
    .roi-tabs {
      display: grid;
      grid-template-columns: 0.82fr 0.82fr 1.36fr;
      gap: 3px;
      padding: 3px;
      border-radius: 9px;
      background: var(--bg-surface-2, rgba(26, 28, 36, 0.94));
      border: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.09));
    }
    .roi-tab-btn {
      height: 26px;
      padding: 0 8px;
      border-radius: 6px;
      font-size: 12px;
      font-weight: 500;
      color: var(--text-secondary, #c0c6d2);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .roi-tab-btn:hover {
      color: var(--text-primary, #f4f5f7);
      background: var(--bg-hover, rgba(255, 255, 255, 0.065));
    }
    .roi-tab-btn.is-active {
      background: var(--accent-soft, rgba(217, 164, 65, 0.15));
      color: var(--accent-text, #f2cf80);
      border: 1px solid var(--accent-border, rgba(217, 164, 65, 0.46));
      font-weight: 600;
    }
    .roi-controls-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 6px;
    }
    .roi-control-group {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      min-width: 0;
    }
    .roi-control-label {
      font-size: 11.5px;
      font-weight: 500;
      color: var(--text-muted, #9299a8);
      white-space: nowrap;
    }
    .roi-pill-group {
      display: inline-flex;
      align-items: center;
      gap: 2px;
      padding: 2px;
      border-radius: 7px;
      background: var(--bg-surface-2, rgba(26, 28, 36, 0.94));
      border: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.09));
    }
    .roi-pill-btn {
      height: 24px;
      padding: 0 7px;
      border-radius: 5px;
      font-size: 11.5px;
      font-weight: 500;
      font-variant-numeric: tabular-nums;
      color: var(--text-secondary, #c0c6d2);
      white-space: nowrap;
    }
    .roi-pill-btn:hover {
      color: var(--text-primary, #f4f5f7);
    }
    .roi-pill-btn.is-active {
      background: var(--accent-soft, rgba(217, 164, 65, 0.15));
      color: var(--accent-text, #f2cf80);
      border: 1px solid var(--accent-border, rgba(217, 164, 65, 0.46));
      font-weight: 600;
    }
    .roi-select {
      height: 26px;
      padding: 0 24px 0 8px;
      border-radius: 7px;
      font-size: 12px;
      font-weight: 500;
      color: var(--text-primary, #f4f5f7);
      background: var(--bg-surface-2, rgba(26, 28, 36, 0.94));
      border: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.09));
      font-variant-numeric: tabular-nums;
      cursor: pointer;
    }
    .roi-select:focus-visible,
    .roi-tab-btn:focus-visible,
    .roi-pill-btn:focus-visible,
    .roi-action-btn:focus-visible,
    .roi-icon-btn:focus-visible {
      outline: 2px solid var(--focus-ring, rgba(220, 168, 67, 0.78));
      outline-offset: 1px;
    }
    .roi-canvas-well {
      position: relative;
      width: 100%;
      height: 214px;
      border-radius: 10px;
      background: var(--canvas-bg, #07080b);
      border: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.09));
      overflow: hidden;
      flex-shrink: 0;
    }
    .roi-canvas {
      display: block;
      width: 100%;
      height: 100%;
    }
    .roi-hover-readout {
      position: absolute;
      top: 7px;
      right: 8px;
      padding: 2px 7px;
      border-radius: 6px;
      font-size: 11px;
      font-variant-numeric: tabular-nums;
      background: var(--bg-glass-strong, rgba(15, 17, 24, 0.86));
      border: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.09));
      color: var(--text-primary, #f4f5f7);
      pointer-events: none;
      opacity: 0;
      transition: opacity 120ms ease;
    }
    .roi-hover-readout.is-visible {
      opacity: 1;
    }
    .roi-stats-grid {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 6px;
    }
    .roi-stat-card {
      padding: 6px 8px;
      border-radius: 8px;
      background: var(--bg-surface-2, rgba(26, 28, 36, 0.94));
      border: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.09));
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
    }
    .roi-stat-label {
      font-size: 10.5px;
      font-weight: 500;
      color: var(--text-muted, #9299a8);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .roi-stat-value {
      font-size: 13px;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      color: var(--text-primary, #f4f5f7);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .roi-stat-value.is-accent {
      color: var(--accent-text, #f2cf80);
    }
    .roi-footer {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 8px 12px;
      border-top: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.09));
      flex-shrink: 0;
    }
    .roi-source-tag {
      font-size: 11.5px;
      color: var(--text-muted, #9299a8);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .roi-footer-actions {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
    }
    .roi-action-btn {
      height: 27px;
      padding: 0 10px;
      border-radius: 7px;
      font-size: 12px;
      font-weight: 600;
      color: var(--accent-text, #f2cf80);
      background: var(--accent-soft, rgba(217, 164, 65, 0.15));
      border: 1px solid var(--accent-border, rgba(217, 164, 65, 0.46));
      display: inline-flex;
      align-items: center;
      gap: 5px;
      white-space: nowrap;
    }
    .roi-action-btn:hover {
      background: var(--bg-active, rgba(255, 255, 255, 0.115));
    }
    .roi-thresh-input {
      width: 54px;
      height: 24px;
      padding: 0 6px;
      border-radius: 6px;
      font-size: 11.5px;
      font-variant-numeric: tabular-nums;
      background: var(--bg-surface-2, rgba(26, 28, 36, 0.94));
      border: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.09));
      color: var(--text-primary, #f4f5f7);
      text-align: right;
    }
    .roi-code-chip {
      font-family: ${UI_MONO};
      font-size: 11px;
    }
  
    @media (prefers-reduced-motion: reduce) {
      .roi-bundle-panel,
      .roi-hover-readout {
        animation: none !important;
        transition: none !important;
      }
    }
`;
  document.head.appendChild(style);
}

function isLightTheme(): boolean {
  if (typeof document === 'undefined') return false;
  return document.documentElement.getAttribute('data-theme') === 'light';
}

function sortedQuantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0];
  const qc = Number.isFinite(q) ? Math.max(0, Math.min(1, q)) : 0.5;
  const pos = qc * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  const frac = pos - lo;
  return sorted[lo] * (1 - frac) + sorted[hi] * frac;
}

function safeStd(active: number[], mean: number): number {
  if (active.length <= 1) return 0;
  let maxDev = 0;
  for (let i = 0; i < active.length; i += 1) {
    const d = Math.abs(active[i] - mean);
    if (d > maxDev) maxDev = d;
  }
  if (!Number.isFinite(maxDev) || maxDev === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < active.length; i += 1) {
    const r = (active[i] - mean) / maxDev;
    sumSq += r * r;
  }
  return maxDev * Math.sqrt(sumSq / active.length);
}

function sigmaClippedStats(sorted: number[], sigmaClip = 3.0, maxIters = 5): { mean: number; std: number } {
  const n = sorted.length;
  if (n === 0) return { mean: 0, std: 0 };
  if (n === 1) return { mean: sorted[0], std: 0 };

  let active = sorted.slice();
  const med = sortedQuantile(active, 0.5);
  const absDevs = active.map((v) => Math.abs(v - med)).sort((a, b) => a - b);
  const madSigma = 1.4826 * sortedQuantile(absDevs, 0.5);
  if (Number.isFinite(madSigma) && madSigma > 0) {
    const bound = sigmaClip * madSigma;
    const filtered = active.filter((v) => Math.abs(v - med) <= bound);
    if (filtered.length * 2 >= active.length && filtered.length > 0) {
      active = filtered;
    }
  }

  for (let iter = 0; iter < maxIters; iter += 1) {
    if (active.length <= 2) break;
    const mean = active.reduce((acc, v) => acc + v, 0) / active.length;
    if (!Number.isFinite(mean)) return { mean: med, std: 0 };
    const std = safeStd(active, mean);
    if (!Number.isFinite(std) || std <= 0) return { mean, std: 0 };
    const bound = sigmaClip * std;
    const next = active.filter((v) => Math.abs(v - mean) <= bound);
    if (next.length === 0 || next.length === active.length) {
      return { mean, std };
    }
    active = next;
  }

  const mean = active.reduce((acc, v) => acc + v, 0) / active.length;
  if (!Number.isFinite(mean)) return { mean: med, std: 0 };
  return { mean, std: safeStd(active, mean) };
}

export function computeClientHistogram(
  field: string,
  unit: string,
  values: ArrayLike<number> | null | undefined,
  nBins = 28,
): RoiHistogramDist {
  const bins = Number.isFinite(nBins) ? Math.max(4, Math.floor(nBins)) : 28;
  const sorted: number[] = [];
  const len = values && typeof values.length === 'number' && Number.isFinite(values.length) ? values.length : 0;
  for (let i = 0; i < len; i += 1) {
    const v = values![i];
    if (typeof v === 'number' && Number.isFinite(v)) sorted.push(v);
  }
  sorted.sort((a, b) => a - b);

  if (sorted.length === 0) {
    const bin_edges = Array.from({ length: bins + 1 }, (_, i) => i / bins);
    const bin_centers = Array.from({ length: bins }, (_, i) => (i + 0.5) / bins);
    return {
      field,
      unit,
      bin_edges,
      bin_centers,
      counts: new Array<number>(bins).fill(0),
      sample_count: 0,
      min: 0,
      max: 0,
      median: 0,
      p16: 0,
      p84: 0,
      iqr: 0,
      sigma_clipped_mean: 0,
      sigma_clipped_std: 0,
    };
  }

  const minVal = sorted[0];
  const maxVal = sorted[sorted.length - 1];
  const rawRange = maxVal - minVal;
  const nearConstant = Number.isFinite(rawRange) && rawRange < 1e-9;
  const lo = nearConstant ? minVal - 0.5 : minVal;
  const hi = nearConstant ? maxVal + 0.5 : maxVal;
  const paddedRange = hi - lo;
  const width = paddedRange / bins;
  const useUnitFallback =
    !Number.isFinite(rawRange) || !Number.isFinite(paddedRange) || !Number.isFinite(width) || width <= 0;

  const bin_edges = useUnitFallback
    ? Array.from({ length: bins + 1 }, (_, i) => i / bins)
    : Array.from({ length: bins + 1 }, (_, i) => lo + i * width);
  const bin_centers = useUnitFallback
    ? Array.from({ length: bins }, (_, i) => (i + 0.5) / bins)
    : Array.from({ length: bins }, (_, i) => lo + (i + 0.5) * width);
  const counts = new Array<number>(bins).fill(0);

  for (let i = 0; i < sorted.length; i += 1) {
    const idx = useUnitFallback
      ? Math.min(bins - 1, Math.floor((i / sorted.length) * bins))
      : Math.max(0, Math.min(bins - 1, Math.floor((sorted[i] - lo) / width)));
    counts[idx] += 1;
  }

  const median = sortedQuantile(sorted, 0.5);
  const p16 = sortedQuantile(sorted, 0.16);
  const p84 = sortedQuantile(sorted, 0.84);
  const clipped = sigmaClippedStats(sorted, 3.0, 5);

  return {
    field,
    unit,
    bin_edges,
    bin_centers,
    counts,
    sample_count: sorted.length,
    min: minVal,
    max: maxVal,
    median,
    p16,
    p84,
    iqr: Number.isFinite(p84 - p16) ? p84 - p16 : 0,
    sigma_clipped_mean: clipped.mean,
    sigma_clipped_std: clipped.std,
  };
}


function resolveIonTransition(ionNameOrId: string): IonTransition {
  const key = String(ionNameOrId ?? '').trim().toLowerCase();
  const matched =
    IONS_16.find(
      (item) =>
        item.ion.toLowerCase() === key ||
        item.id.toLowerCase() === key ||
        item.label.toLowerCase() === key,
    ) ?? IONS_16[9]; // Default to OVI 1032 if unrecognized
  return matched;
}

function defaultThresholdForIon(ion: IonTransition): number {
  if (ion.ion === 'HI') return 14.0;
  if (ion.band === 'X-ray') return 14.5;
  return 13.5;
}

function finiteOr(val: unknown, fallback: number): number {
  return typeof val === 'number' && Number.isFinite(val) ? val : fallback;
}

function fmtCsvNum(val: unknown, digits: number): string {
  return typeof val === 'number' && Number.isFinite(val) ? val.toFixed(digits) : '';
}

function cleanCsvComment(val: unknown): string {
  return String(val ?? '').replace(/[\r\n,]+/g, ' ').trim();
}

function isValidHistogramDist(d: unknown): d is RoiHistogramDist {
  if (!d || typeof d !== 'object') return false;
  const obj = d as Record<string, unknown>;
  return (
    Array.isArray(obj.counts) &&
    Array.isArray(obj.bin_edges) &&
    Array.isArray(obj.bin_centers) &&
    obj.counts.length > 0 &&
    obj.bin_edges.length >= 2 &&
    obj.bin_centers.length > 0
  );
}

function isValidBundleResponse(r: unknown): r is RoiBundleResponse {
  if (!r || typeof r !== 'object') return false;
  const obj = r as Record<string, unknown>;
  if (!obj.summary || typeof obj.summary !== 'object') return false;
  const s = obj.summary as Record<string, unknown>;
  return isNumericArray(s.v_kms) && s.v_kms.length > 0;
}

function normalizeRoi(roi: RoiBoxPayload): RoiBoxPayload {
  const rx0 = finiteOr(roi.x0_kpc, DEFAULT_ROI_BOX.x0_kpc);
  const rx1 = finiteOr(roi.x1_kpc, DEFAULT_ROI_BOX.x1_kpc);
  const ry0 = finiteOr(roi.y0_kpc, DEFAULT_ROI_BOX.y0_kpc);
  const ry1 = finiteOr(roi.y1_kpc, DEFAULT_ROI_BOX.y1_kpc);
  const x0 = Math.min(rx0, rx1);
  const x1 = Math.max(rx0, rx1);
  const y0 = Math.min(ry0, ry1);
  const y1 = Math.max(ry0, ry1);
  const ds = Math.max(0, Math.min(1, finiteOr(roi.depth_start_frac, DEFAULT_ROI_BOX.depth_start_frac)));
  const de = Math.max(0, Math.min(1, finiteOr(roi.depth_end_frac, DEFAULT_ROI_BOX.depth_end_frac)));
  return {
    ...roi,
    x0_kpc: x0,
    y0_kpc: y0,
    x1_kpc: x1,
    y1_kpc: y1,
    depth_start_frac: Math.min(ds, de),
    depth_end_frac: Math.max(ds, de),
  };
}

function formatNum(v: number, digits = 2): string {
  if (!Number.isFinite(v)) return '--';
  return v.toFixed(digits);
}

function formatCount(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0';
  return Math.round(n).toLocaleString('en-US');
}

function sanitizeFilenamePart(raw: string): string {
  if (typeof raw !== 'string') return 'halo';
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'halo';
}

const HOSTED_NO_CELLS_NOTE = 'No simulation cells for this object. Open a local snapshot to cast rays.';
const NO_SNAPSHOT_NOTE = 'No snapshot loaded on the server.';
const SERVER_FAILED_NOTE = 'Server unavailable.';
const NO_PIXELS_NOTE = 'Drag an ROI on the 3D view.';

function roiRequestBox(r: RoiBoxPayload) {
  const { x0_kpc, y0_kpc, x1_kpc, y1_kpc, depth_start_frac, depth_end_frac } = r;
  return { x0_kpc, y0_kpc, x1_kpc, y1_kpc, depth_start_frac, depth_end_frac };
}

/** Label for real server output; synthetic snapshots (demo presets) say so. */
export function provenanceLabel(res: { synthetic?: boolean }): string {
  return res.synthetic ? 'Synthetic demo snapshot' : 'Ray cast';
}

export class RoiBundlePanel {
  readonly el: HTMLElement;

  private readonly apiBase: string;
  private readonly options: RoiBundlePanelOptions;

  private visible = false;
  private collapsed = false;
  private docked = false;
  private activeTab: RoiTabId = '2d-pixels';
  private activeCellField: RoiCellFieldKey = 'log_nh';
  private fluxMode: RoiFluxMode = 'flux';
  private gridSize: RoiGridSize = 5;
  private selectedIon: IonTransition = resolveIonTransition('OVI');
  private logNThresh = defaultThresholdForIon(this.selectedIon);

  private roiBox: RoiBoxPayload = { ...DEFAULT_ROI_BOX };
  private activeObject: CosmicObject | null = null;
  private engineMode: EngineMode = 'hf-cloud';

  /** Null until the viewport sends real ROI pixel samples. */
  private hist2D: RoiHistogramDist | null = null;
  private hist3D: RoiHistogramResponse | null = null;
  private bundleData: RoiBundleResponse | null = null;
  private loading = false;
  private statusNote = 'Ready';
  private requestSeq = 0;

  private hoverNormX: number | null = null;

  private dimsBadgeEl!: HTMLElement;
  private tabButtons!: NodeListOf<HTMLButtonElement>;
  private subControlsEl!: HTMLElement;
  private canvasEl!: HTMLCanvasElement;
  private hoverReadoutEl!: HTMLElement;
  private statsGridEl!: HTMLElement;
  private sourceTagEl!: HTMLElement;
  private collapseBtnEl!: HTMLButtonElement;
  private dockBtnEl!: HTMLButtonElement;

  private resizeObserver: ResizeObserver | null = null;
  private themeObserver: MutationObserver | null = null;
  private abortController: AbortController | null = null;
  private listenerAbort = new AbortController();
  private subControlsAbort: AbortController | null = null;
  private unbindTablist: (() => void) | null = null;
  private revokeTimers = new Map<number, string>();
  private destroyed = false;

  constructor(options: RoiBundlePanelOptions = {}) {
    ensureRoiPanelStyles();
    this.options = options;
    this.apiBase = options.apiBase ?? API_BASE;
    this.activeObject = options.getActiveObject?.() ?? null;
    this.engineMode = options.getEngineMode?.() ?? 'hf-cloud';

    this.el = document.createElement('aside');
    this.el.id = 'roi-bundle-panel';
    this.el.className = 'roi-bundle-panel';
    this.el.setAttribute('data-roi-panel', '');
    this.el.setAttribute('role', 'region');
    this.el.setAttribute('aria-label', 'Interactive 3D ROI Probe and 16-Ion Sightline Bundle');
    this.el.setAttribute('aria-hidden', 'true');
    this.el.hidden = true;

    this.buildDom();
    this.bindEvents();
    this.renderAll();
  }

  private buildDom(): void {
    this.el.innerHTML = `
      <header class="roi-header">
        <div class="roi-title-wrap">
          <span class="roi-title">ROI Probe</span>
          <span class="roi-dims-badge" data-slot="roi-dims">90 × 90 kpc</span>
        </div>
        <div class="roi-header-actions">
          <button
            type="button"
            class="roi-icon-btn"
            data-action="toggle-dock"
            data-tooltip="Toggle floating or docked drawer"
            aria-label="Toggle docked drawer"
          >◫</button>
          <button
            type="button"
            class="roi-icon-btn"
            data-action="toggle-collapse"
            data-tooltip="Collapse or expand ROI Probe"
            aria-label="Collapse ROI Probe"
          >–</button>
          <button
            type="button"
            class="roi-icon-btn"
            data-action="close-roi-panel"
            data-tooltip="Close ROI Probe"
            aria-label="Close ROI Probe"
          >&times;</button>
        </div>
      </header>
      <div class="roi-body">
        <div class="roi-tabs" role="tablist" aria-label="ROI Probe Mode">
          <button type="button" class="roi-tab-btn is-active" role="tab" tabindex="0" aria-selected="true" data-roi-tab="2d-pixels">2D Pixels</button>
          <button type="button" class="roi-tab-btn" role="tab" tabindex="-1" aria-selected="false" data-roi-tab="3d-cells">3D Cells</button>
          <button type="button" class="roi-tab-btn" role="tab" tabindex="-1" aria-selected="false" data-roi-tab="bundle">n×n Bundle (16 Ions)</button>
        </div>
        <div class="roi-controls-row" data-slot="roi-sub-controls"></div>
        <div class="roi-canvas-well">
          <canvas role="img" class="roi-canvas" data-slot="roi-canvas" aria-label="Roi Bundle roi plot"></canvas>
          <div class="roi-hover-readout" data-slot="roi-hover"></div>
        </div>
        <div class="roi-stats-grid" data-slot="roi-stats"></div>
      </div>
      <footer class="roi-footer">
        <span class="roi-source-tag" data-slot="roi-source">Drag ROI on 3D view</span>
        <div class="roi-footer-actions">
          <button type="button" class="roi-action-btn" data-action="export-roi-csv">Export CSV</button>
        </div>
      </footer>
    `;

    this.dimsBadgeEl = this.el.querySelector('[data-slot="roi-dims"]')!;
    this.tabButtons = this.el.querySelectorAll<HTMLButtonElement>('[data-roi-tab]');
    this.subControlsEl = this.el.querySelector('[data-slot="roi-sub-controls"]')!;
    this.canvasEl = this.el.querySelector<HTMLCanvasElement>('[data-slot="roi-canvas"]')!;
    this.hoverReadoutEl = this.el.querySelector('[data-slot="roi-hover"]')!;
    this.statsGridEl = this.el.querySelector('[data-slot="roi-stats"]')!;
    this.sourceTagEl = this.el.querySelector('[data-slot="roi-source"]')!;
    this.collapseBtnEl = this.el.querySelector<HTMLButtonElement>('[data-action="toggle-collapse"]')!;
    this.dockBtnEl = this.el.querySelector<HTMLButtonElement>('[data-action="toggle-dock"]')!;
  }

  private bindEvents(): void {
    const signal = this.listenerAbort.signal;
    this.unbindTablist = bindRovingTablist(this.el.querySelector<HTMLElement>('.roi-tabs[role="tablist"]'));
    this.el.querySelector('[data-action="close-roi-panel"]')?.addEventListener('click', () => {
      this.close();
    }, { signal });

    this.collapseBtnEl.addEventListener('click', () => {
      this.setCollapsed(!this.collapsed);
    }, { signal });

    this.dockBtnEl.addEventListener('click', () => {
      this.setDocked(!this.docked);
    }, { signal });

    this.el.querySelector('[data-action="export-roi-csv"]')?.addEventListener('click', () => {
      this.exportCsv();
    }, { signal });

    this.tabButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextTab = btn.dataset.roiTab as RoiTabId | undefined;
        if (nextTab) {
          this.setTab(nextTab);
        }
      }, { signal });
    });

    this.canvasEl.addEventListener('mousemove', (ev) => {
      if (this.destroyed) return;
      const rect = this.canvasEl.getBoundingClientRect();
      if (!Number.isFinite(rect.width) || rect.width <= 0) return;
      this.hoverNormX = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
      this.drawCanvas();
    }, { signal });

    this.canvasEl.addEventListener('mouseleave', () => {
      if (this.destroyed) return;
      this.hoverNormX = null;
      this.hoverReadoutEl.classList.remove('is-visible');
      this.drawCanvas();
    }, { signal });

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        if (!this.destroyed && this.visible && !this.collapsed) {
          this.drawCanvas();
        }
      });
      this.resizeObserver.observe(this.canvasEl);
    }

    if (typeof MutationObserver !== 'undefined' && typeof document !== 'undefined') {
      this.themeObserver = new MutationObserver(() => {
        if (!this.destroyed && this.visible && !this.collapsed) {
          this.drawCanvas();
        }
      });
      this.themeObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-theme'],
      });
    }
  }

  // ===== Public API =====

  isVisible(): boolean {
    return this.visible;
  }

  setVisible(visible: boolean): void {
    const next = Boolean(visible);
    if (this.visible === next) return;
    this.visible = next;
    this.el.hidden = !next;
    this.el.setAttribute('aria-hidden', String(!next));
    if (next) {
      this.collapsed = false;
      this.el.classList.remove('is-collapsed');
      this.collapseBtnEl.textContent = '–';
      this.renderAll();
      void this.refresh();
    } else {
      this.requestSeq += 1;
      this.loading = false;
      this.abortController?.abort();
      this.abortController = null;
      this.options.onClose?.();
    }
    this.options.onVisibilityChange?.(this.visible);
  }

  open(initialTab?: RoiTabId): void {
    if (initialTab) {
      this.activeTab = initialTab;
      this.syncTabButtons();
    }
    this.setVisible(true);
  }

  close(): void {
    this.setVisible(false);
  }

  toggle(): boolean {
    this.setVisible(!this.visible);
    return this.visible;
  }

  setCollapsed(collapsed: boolean): void {
    this.collapsed = Boolean(collapsed);
    this.el.classList.toggle('is-collapsed', this.collapsed);
    this.collapseBtnEl.textContent = this.collapsed ? '+' : '–';
    if (!this.collapsed && this.visible) {
      this.drawCanvas();
    }
  }

  setDocked(docked: boolean): void {
    this.docked = Boolean(docked);
    this.el.classList.toggle('is-docked', this.docked);
    this.dockBtnEl.classList.toggle('is-active', this.docked);
    if (this.visible && !this.collapsed) {
      this.drawCanvas();
    }
  }

  setTab(tab: RoiTabId): void {
    if (this.activeTab === tab) return;
    this.activeTab = tab;
    this.hoverNormX = null;
    this.hoverReadoutEl.classList.remove('is-visible');
    this.syncTabButtons();
    this.renderSubControls();
    this.renderStats();
    this.drawCanvas();
    this.options.onTabChange?.(tab);
    if (this.visible) {
      void this.refresh();
    }
  }

  setFluxMode(mode: RoiFluxMode): void {
    if (this.fluxMode === mode) return;
    this.fluxMode = mode;
    this.renderSubControls();
    this.drawCanvas();
  }

  setGridSize(n: RoiGridSize): void {
    if (this.gridSize === n) return;
    this.gridSize = n;
    this.renderSubControls();
    if (this.visible && this.activeTab === 'bundle') {
      void this.refresh();
    }
  }

  setSelectedIon(ionNameOrId: string): void {
    const resolved = resolveIonTransition(ionNameOrId);
    if (this.selectedIon.id === resolved.id) return;
    this.selectedIon = resolved;
    this.logNThresh = defaultThresholdForIon(resolved);
    this.renderSubControls();
    if (this.visible && this.activeTab === 'bundle') {
      void this.refresh();
    }
  }

  setRoiBox(
    roi: RoiBoxPayload,
    opts: { openPanel?: boolean; activeTab?: RoiTabId } = {},
  ): void {
    if (!roi || typeof roi !== 'object') return;
    this.roiBox = normalizeRoi(roi);
    if (roi.pixelValues && typeof roi.pixelValues.length === 'number' && roi.pixelValues.length > 0) {
      this.hist2D = computeClientHistogram(
        roi.fieldLabel ?? 'Projected Value',
        roi.fieldUnit ?? 'dex',
        roi.pixelValues,
        28,
      );
    } else {
      this.hist2D = null;
    }
    this.hist3D = null;
    this.bundleData = null;
    this.updateDimsBadge();

    if (opts.activeTab) {
      this.activeTab = opts.activeTab;
      this.syncTabButtons();
    }
    const wasVisible = this.visible;
    if (opts.openPanel !== false) {
      this.setVisible(true);
    }
    if (!wasVisible && this.visible) return;
    this.renderAll();
    if (this.visible) {
      void this.refresh();
    }
  }

  set2DPixelSamples(values: ArrayLike<number>, fieldLabel = 'Projected Value', unit = 'dex'): void {
    this.roiBox = {
      ...this.roiBox,
      fieldLabel,
      fieldUnit: unit,
    };
    this.hist2D = computeClientHistogram(fieldLabel, unit, values ?? [], 28);
    if (this.visible && this.activeTab === '2d-pixels') {
      this.renderStats();
      this.drawCanvas();
      this.updateSourceTag();
    }
  }


  setActiveObject(obj: CosmicObject | null, engineMode?: EngineMode): void {
    this.activeObject = obj;
    if (engineMode) {
      this.engineMode = engineMode;
    }
    this.hist3D = null;
    this.bundleData = null;
    if (this.visible) {
      void this.refresh();
    }
  }

  setHistogramData(data: RoiHistogramResponse): void {
    if (
      !data ||
      typeof data !== 'object' ||
      !isValidHistogramDist(data.log_nh) ||
      !isValidHistogramDist(data.log_t) ||
      !isValidHistogramDist(data.log_z)
    ) {
      this.hist3D = null;
    } else {
      this.hist3D = data;
    }
    if (this.visible && this.activeTab === '3d-cells') {
      this.renderStats();
      this.drawCanvas();
      this.updateSourceTag();
    }
  }

  setBundleData(data: RoiBundleResponse): void {
    if (!isValidBundleResponse(data)) {
      this.bundleData = null;
    } else {
      this.bundleData = {
        ...data,
        grid_n: Number.isFinite(data.grid_n) && data.grid_n > 0 ? data.grid_n : this.gridSize,
        summary: {
          ...data.summary,
          median_flux: isNumericArray(data.summary.median_flux) ? data.summary.median_flux : [],
          p16_flux: isNumericArray(data.summary.p16_flux) ? data.summary.p16_flux : [],
          p84_flux: isNumericArray(data.summary.p84_flux) ? data.summary.p84_flux : [],
          median_tau: isNumericArray(data.summary.median_tau) ? data.summary.median_tau : [],
        },
        ray_fluxes: Array.isArray(data.ray_fluxes) ? data.ray_fluxes : [],
        ray_taus: Array.isArray(data.ray_taus) ? data.ray_taus : undefined,
        ray_log_ns: isNumericArray(data.ray_log_ns) ? data.ray_log_ns : [],
      };
    }
    if (this.visible && this.activeTab === 'bundle') {
      this.renderStats();
      this.drawCanvas();
      this.updateSourceTag();
    }
  }

  async refresh(): Promise<void> {
    if (this.destroyed) return;
    const obj = this.options.getActiveObject?.() ?? this.activeObject;
    if (obj) this.activeObject = obj;
    const mode = this.options.getEngineMode?.() ?? this.engineMode;
    this.engineMode = mode;

    if (this.activeTab === '2d-pixels') {
      this.loading = false;
      this.statusNote = this.hist2D
        ? `2D ROI pixels (${formatCount(this.hist2D.sample_count)} samples)`
        : NO_PIXELS_NOTE;
      this.renderAll();
      return;
    }

    const seq = ++this.requestSeq;
    this.abortController?.abort();
    this.abortController = new AbortController();

    this.loading = true;
    this.statusNote =
      this.activeTab === '3d-cells'
        ? 'Sampling 3D ROI gas cells...'
        : `Casting ${this.gridSize}×${this.gridSize} ${this.selectedIon.label} bundle...`;
    this.updateSourceTag();

    if (this.activeTab === '3d-cells') {
      const res = await this.fetchServer<RoiHistogramResponse>('/api/roi/histogram', { n_bins: 28 });
      if (this.destroyed || seq !== this.requestSeq) return;
      if (
        !res ||
        typeof res === 'string' ||
        !isValidHistogramDist(res.log_nh) ||
        !isValidHistogramDist(res.log_t) ||
        !isValidHistogramDist(res.log_z)
      ) {
        this.hist3D = null;
        this.statusNote = typeof res === 'string' ? res : SERVER_FAILED_NOTE;
      } else {
        this.hist3D = res;
        this.statusNote = `${provenanceLabel(res)} ${formatCount(res.sample_count)} cells`;
      }
      this.loading = false;
      this.renderAll();
      return;
    }

    // n×n Bundle (16 Ions)
    const res = await this.fetchServer<RoiBundleResponse>('/api/ray/bundle', {
      grid_n: this.gridSize,
      ion: this.selectedIon.ion,
      log_n_thresh: this.logNThresh,
      model: this.options.getCloudyModel?.(),
    });
    if (this.destroyed || seq !== this.requestSeq) return;
    if (!res || typeof res === 'string' || !isValidBundleResponse(res)) {
      this.bundleData = null;
      this.statusNote = typeof res === 'string' ? res : SERVER_FAILED_NOTE;
    } else {
      this.bundleData = {
        ...res,
        grid_n: Number.isFinite(res.grid_n) && res.grid_n > 0 ? res.grid_n : this.gridSize,
        summary: {
          ...res.summary,
          median_flux: isNumericArray(res.summary.median_flux) ? res.summary.median_flux : [],
          p16_flux: isNumericArray(res.summary.p16_flux) ? res.summary.p16_flux : [],
          p84_flux: isNumericArray(res.summary.p84_flux) ? res.summary.p84_flux : [],
          median_tau: isNumericArray(res.summary.median_tau) ? res.summary.median_tau : [],
        },
        ray_fluxes: Array.isArray(res.ray_fluxes) ? res.ray_fluxes : [],
        ray_taus: Array.isArray(res.ray_taus) ? res.ray_taus : undefined,
        ray_log_ns: isNumericArray(res.ray_log_ns) ? res.ray_log_ns : [],
      };
      this.statusNote = `${provenanceLabel(res)} ${this.bundleData.grid_n}×${this.bundleData.grid_n} ${res.summary.ion_label ?? this.selectedIon.label}${res.model ? `, ${res.model}` : ''}`;
    }
    this.loading = false;
    this.renderAll();
  }

  exportCsv(): void {
    const objSlug = sanitizeFilenamePart(this.activeObject?.id ?? 'object');
    let filename = `halosight_roi_${objSlug}.csv`;
    let csv = '';

    if (this.activeTab === '2d-pixels') {
      filename = `halosight_roi_2d_pixels_${objSlug}.csv`;
      const d = this.hist2D;
      if (!d) return;
      const lines = [
        `# field=${cleanCsvComment(d.field)},unit=${cleanCsvComment(d.unit)},samples=${formatCount(d.sample_count).replace(/,/g, '')},median=${fmtCsvNum(d.median, 6)},p16=${fmtCsvNum(d.p16, 6)},p84=${fmtCsvNum(d.p84, 6)},sigma_clipped_mean=${fmtCsvNum(d.sigma_clipped_mean, 6)}`,
        'bin_lo,bin_center,bin_hi,count',
      ];
      const n = Math.min(d.counts.length, d.bin_centers.length, Math.max(0, d.bin_edges.length - 1));
      for (let i = 0; i < n; i += 1) {
        lines.push(
          `${fmtCsvNum(d.bin_edges[i], 6)},${fmtCsvNum(d.bin_centers[i], 6)},${fmtCsvNum(d.bin_edges[i + 1], 6)},${Number.isFinite(d.counts[i]) ? d.counts[i] : 0}`,
        );
      }
      csv = lines.join('\n');
    } else if (this.activeTab === '3d-cells') {
      filename = `halosight_roi_3d_cells_${this.activeCellField}_${objSlug}.csv`;
      if (!this.hist3D) return;
      const d = this.hist3D[this.activeCellField];
      if (!isValidHistogramDist(d)) return;
      const lines = [
        `# field=${cleanCsvComment(d.field)},unit=${cleanCsvComment(d.unit)},samples=${formatCount(d.sample_count).replace(/,/g, '')},median=${fmtCsvNum(d.median, 6)},p16=${fmtCsvNum(d.p16, 6)},p84=${fmtCsvNum(d.p84, 6)},sigma_clipped_mean=${fmtCsvNum(d.sigma_clipped_mean, 6)}`,
        'bin_lo,bin_center,bin_hi,count',
      ];
      const n = Math.min(d.counts.length, d.bin_centers.length, Math.max(0, d.bin_edges.length - 1));
      for (let i = 0; i < n; i += 1) {
        lines.push(
          `${fmtCsvNum(d.bin_edges[i], 6)},${fmtCsvNum(d.bin_centers[i], 6)},${fmtCsvNum(d.bin_edges[i + 1], 6)},${Number.isFinite(d.counts[i]) ? d.counts[i] : 0}`,
        );
      }
      csv = lines.join('\n');
    } else {
      const ionSlug = sanitizeFilenamePart(this.selectedIon.ion);
      filename = `halosight_roi_bundle_${ionSlug}_${this.gridSize}x${this.gridSize}_${objSlug}.csv`;
      const b = this.bundleData;
      if (!b || !b.summary || !isNumericArray(b.summary.v_kms)) return;
      const s = b.summary;
      const lines = [
        `# ion=${cleanCsvComment(s.ion_name)},label=${cleanCsvComment(s.ion_label)},n_rays=${Number.isFinite(s.n_rays) ? s.n_rays : 0},grid=${b.grid_n}x${b.grid_n},covering_fraction=${fmtCsvNum(s.covering_fraction, 6)},log_n_thresh=${fmtCsvNum(s.log_n_thresh, 3)},median_log_n=${fmtCsvNum(s.median_log_n, 4)}`,
        'v_kms,median_flux,p16_flux,p84_flux,median_tau',
      ];
      const n = Math.min(
        s.v_kms.length,
        isNumericArray(s.median_flux) ? s.median_flux.length : 0,
        isNumericArray(s.p16_flux) ? s.p16_flux.length : 0,
        isNumericArray(s.p84_flux) ? s.p84_flux.length : 0,
        isNumericArray(s.median_tau) ? s.median_tau.length : 0,
      );
      for (let i = 0; i < n; i += 1) {
        lines.push(
          `${fmtCsvNum(s.v_kms[i], 3)},${fmtCsvNum(s.median_flux[i], 6)},${fmtCsvNum(s.p16_flux[i], 6)},${fmtCsvNum(s.p84_flux[i], 6)},${fmtCsvNum(s.median_tau[i], 6)}`,
        );
      }
      csv = lines.join('\n');
    }

    if (
      typeof document === 'undefined' ||
      typeof Blob === 'undefined' ||
      typeof URL === 'undefined' ||
      typeof URL.createObjectURL !== 'function'
    ) {
      return;
    }
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    const timerFn = typeof window !== 'undefined' && typeof window.setTimeout === 'function'
      ? window.setTimeout.bind(window)
      : setTimeout;
    const timerId = timerFn(() => {
      this.revokeTimers.delete(timerId as unknown as number);
      try {
        URL.revokeObjectURL(url);
      } catch {
        // ignore revocation failures in torn-down environments
      }
    }, 1000) as unknown as number;
    this.revokeTimers.set(timerId, url);
  }

  destroy(): void {
    this.destroyed = true;
    this.requestSeq += 1;
    this.abortController?.abort();
    this.abortController = null;
    this.listenerAbort.abort();
    this.subControlsAbort?.abort();
    this.subControlsAbort = null;
    this.unbindTablist?.();
    this.unbindTablist = null;
    const clearFn = typeof window !== 'undefined' && typeof window.clearTimeout === 'function'
      ? window.clearTimeout.bind(window)
      : clearTimeout;
    for (const [timerId, url] of this.revokeTimers) {
      clearFn(timerId);
      try {
        if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
          URL.revokeObjectURL(url);
        }
      } catch {
        // ignore
      }
    }
    this.revokeTimers.clear();
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.themeObserver?.disconnect();
    this.themeObserver = null;
    this.el.remove();
  }

  // ===== Network Helpers =====

  /** Local snapshots live in the server (`state.loaded`); hosted catalog objects have no cells there.
   *  Same predicate as the store's engine mode, but keyed on the object so a hosted object never
   *  borrows another file's cells. */
  private isLocalObject(): boolean {
    const obj = this.activeObject;
    return Boolean(obj?.hdf5Path) || (typeof obj?.id === 'string' && obj.id.startsWith('native-'));
  }

  /** POST an ROI request for the loaded snapshot; returns the payload or the reason it cannot be shown. */
  private async fetchServer<T extends { snapshot_source?: string }>(
    path: string,
    extra: Record<string, unknown>,
  ): Promise<T | string> {
    if (!this.isLocalObject()) return HOSTED_NO_CELLS_NOTE;
    try {
      const res = await fetch(`${this.apiBase}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: BINARY_ACCEPT },
        signal: this.abortController?.signal,
        // No object_id: the opened file is meant.
        body: JSON.stringify({ roi: roiRequestBox(this.roiBox), ...extra }),
      });
      if (res.status === 412) return NO_SNAPSHOT_NOTE;
      if (!res.ok) return SERVER_FAILED_NOTE;
      const json = await readPayload<T>(res);
      // Fail closed: a payload without provenance (older server) is not shown as a ray cast.
      if (!json || typeof json !== 'object' || typeof json.snapshot_source !== 'string') return SERVER_FAILED_NOTE;
      // an older server's stand-in for a catalog id
      if (json.snapshot_source.startsWith('rust-object:')) return NO_SNAPSHOT_NOTE;
      return json;
    } catch {
      return SERVER_FAILED_NOTE;
    }
  }

  // ===== Rendering =====

  private syncTabButtons(): void {
    syncRovingTablistState(Array.from(this.tabButtons), (btn) => btn.dataset.roiTab === this.activeTab);
    this.tabButtons.forEach((btn) => {
      btn.classList.toggle('is-active', ((btn) => btn.dataset.roiTab === this.activeTab)(btn));
    });
  }

  private updateDimsBadge(): void {
    const w = Math.abs(this.roiBox.x1_kpc - this.roiBox.x0_kpc);
    const h = Math.abs(this.roiBox.y1_kpc - this.roiBox.y0_kpc);
    const unit = this.activeObject?.unit ?? 'kpc';
    const d0 = Math.round(this.roiBox.depth_start_frac * 100);
    const d1 = Math.round(this.roiBox.depth_end_frac * 100);
    const depthSuffix = d0 > 0 || d1 < 100 ? `, Z ${d0}%-${d1}%` : '';
    this.dimsBadgeEl.textContent = `${w.toFixed(0)} × ${h.toFixed(0)} ${unit}${depthSuffix}`;
  }

  private updateSourceTag(): void {
    this.sourceTagEl.textContent = this.loading ? this.statusNote : this.statusNote;
  }

  private renderAll(): void {
    const exportBtn = this.el.querySelector<HTMLButtonElement>('[data-action="export-roi-csv"]');
    if (exportBtn) {
      exportBtn.disabled =
        (this.activeTab === '2d-pixels' && !this.hist2D) ||
        (this.activeTab === '3d-cells' && !this.hist3D) ||
        (this.activeTab === 'bundle' && !this.bundleData);
    }
    this.updateDimsBadge();
    this.syncTabButtons();
    this.renderSubControls();
    this.renderStats();
    this.updateSourceTag();
    this.drawCanvas();
  }

  private renderSubControls(): void {
    this.subControlsAbort?.abort();
    this.subControlsAbort = new AbortController();
    const signal = this.subControlsAbort.signal;

    if (this.activeTab === '2d-pixels') {
      const label = this.roiBox.fieldLabel ?? 'Projected Field';
      const unit = this.roiBox.fieldUnit ?? 'dex';
      this.subControlsEl.innerHTML = `
        <div class="roi-control-group">
          <span class="roi-control-label">Sky Footprint</span>
          <span class="roi-code-chip">[${this.roiBox.x0_kpc.toFixed(0)}, ${this.roiBox.x1_kpc.toFixed(0)}] × [${this.roiBox.y0_kpc.toFixed(0)}, ${this.roiBox.y1_kpc.toFixed(0)}]</span>
        </div>
        <div class="roi-control-group">
          <span class="roi-control-label">${escapeHtml(label)} (${escapeHtml(unit)})</span>
        </div>
      `;
      return;
    }

    if (this.activeTab === '3d-cells') {
      const fields: RoiCellFieldKey[] = ['log_nh', 'log_t', 'log_z'];
      const pills = fields
        .map((key) => {
          const active = key === this.activeCellField ? ' is-active' : '';
          return `<button type="button" class="roi-pill-btn${active}" data-cell-field="${key}">${CELL_FIELD_META[key].short}</button>`;
        })
        .join('');
      const d0 = Math.round(this.roiBox.depth_start_frac * 100);
      const d1 = Math.round(this.roiBox.depth_end_frac * 100);
      this.subControlsEl.innerHTML = `
        <div class="roi-control-group">
          <span class="roi-control-label">Gas Field</span>
          <div class="roi-pill-group" role="group" aria-label="3D Gas Field">${pills}</div>
        </div>
        <div class="roi-control-group">
          <span class="roi-control-label">Depth Slab ${d0}% to ${d1}%</span>
        </div>
      `;
      this.subControlsEl.querySelectorAll<HTMLButtonElement>('[data-cell-field]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const next = btn.dataset.cellField as RoiCellFieldKey | undefined;
          if (next && next !== this.activeCellField) {
            this.activeCellField = next;
            this.renderSubControls();
            this.renderStats();
            this.drawCanvas();
          }
        }, { signal });
      });
      return;
    }

    // n×n Bundle (16 Ions)
    const gridSizes: RoiGridSize[] = [3, 5, 8];
    const gridPills = gridSizes
      .map((n) => {
        const active = n === this.gridSize ? ' is-active' : '';
        return `<button type="button" class="roi-pill-btn${active}" data-grid-size="${n}">${n}×${n}</button>`;
      })
      .join('');

    const bands: Array<'UV' | 'EUV' | 'X-ray'> = ['UV', 'EUV', 'X-ray'];
    const ionOptionsHtml = bands
      .map((band) => {
        const items = IONS_16.filter((item) => item.band === band)
          .map((item) => {
            const selected = item.id === this.selectedIon.id ? ' selected' : '';
            return `<option value="${item.id}"${selected}>${item.label} (${item.band})</option>`;
          })
          .join('');
        return `<optgroup label="${band}">${items}</optgroup>`;
      })
      .join('');

    this.subControlsEl.innerHTML = `
      <div class="roi-control-group">
        <span class="roi-control-label">Grid</span>
        <div class="roi-pill-group" role="group" aria-label="Bundle Grid Size">${gridPills}</div>
      </div>
      <div class="roi-control-group">
        <label class="roi-control-label" for="roi-ion-select">Ion</label>
        <select id="roi-ion-select" class="roi-select" data-roi-ion-select aria-label="Select absorption ion">
          ${ionOptionsHtml}
        </select>
      </div>
      <div class="roi-control-group">
        <div class="roi-pill-group" role="group" aria-label="Spectral Display Mode" data-roi-flux-mode="${this.fluxMode}">
          <button type="button" class="roi-pill-btn${this.fluxMode === 'flux' ? ' is-active' : ''}" data-roi-flux-mode-btn="flux">Flux F(v)</button>
          <button type="button" class="roi-pill-btn${this.fluxMode === 'tau' ? ' is-active' : ''}" data-roi-flux-mode-btn="tau">Optical Depth τ(v)</button>
        </div>
      </div>
      <div class="roi-control-group">
        <label class="roi-control-label" for="roi-thresh-input">log N th</label>
        <input
          id="roi-thresh-input"
          type="number"
          class="roi-thresh-input"
          step="0.2"
          min="11.0"
          max="21.0"
          value="${this.logNThresh.toFixed(1)}"
          aria-label="Covering fraction column density threshold"
        />
      </div>
    `;

    this.subControlsEl.querySelectorAll<HTMLButtonElement>('[data-grid-size]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = Number(btn.dataset.gridSize) as RoiGridSize;
        if (val === 3 || val === 5 || val === 8) {
          this.setGridSize(val);
        }
      }, { signal });
    });

    const ionSelect = this.subControlsEl.querySelector<HTMLSelectElement>('[data-roi-ion-select]');
    ionSelect?.addEventListener('change', () => {
      this.setSelectedIon(ionSelect.value);
    }, { signal });

    this.subControlsEl
      .querySelectorAll<HTMLButtonElement>('[data-roi-flux-mode-btn]')
      .forEach((btn) => {
        btn.addEventListener('click', () => {
          const mode = btn.dataset.roiFluxModeBtn as RoiFluxMode | undefined;
          if (mode === 'flux' || mode === 'tau') {
            this.setFluxMode(mode);
          }
        }, { signal });
      });

    const threshInput = this.subControlsEl.querySelector<HTMLInputElement>('#roi-thresh-input');
    threshInput?.addEventListener('change', () => {
      const v = Number(threshInput.value);
      if (Number.isFinite(v) && v >= 10 && v <= 22) {
        this.logNThresh = v;
        if (this.bundleData) {
          const rayLogNs = isNumericArray(this.bundleData.ray_log_ns) ? this.bundleData.ray_log_ns : [];
          let validCount = 0;
          let coveredCount = 0;
          for (let i = 0; i < rayLogNs.length; i += 1) {
            const x = rayLogNs[i];
            if (!Number.isFinite(x)) continue;
            validCount += 1;
            if (x >= v) coveredCount += 1;
          }
          this.bundleData.summary.log_n_thresh = v;
          this.bundleData.summary.covering_fraction =
            validCount > 0 ? coveredCount / validCount : 0;
          this.renderStats();
        } else {
          void this.refresh();
        }
      }
    }, { signal });
  }

  private renderStats(): void {
    if (this.activeTab === '2d-pixels') {
      const d = this.hist2D;
      if (!d) {
        this.statsGridEl.innerHTML = '';
        return;
      }
      this.statsGridEl.innerHTML = this.buildStatCards([
        { label: 'Samples', value: formatCount(d.sample_count) },
        { label: 'Median', value: formatNum(d.median, 2), accent: true },
        { label: 'IQR', value: formatNum(d.iqr, 2) },
        { label: '3σ Mean', value: formatNum(d.sigma_clipped_mean, 2) },
      ]);
      return;
    }

    if (this.activeTab === '3d-cells') {
      if (!this.hist3D) {
        this.statsGridEl.innerHTML = '';
        return;
      }
      const d = this.hist3D[this.activeCellField];
      this.statsGridEl.innerHTML = this.buildStatCards([
        { label: 'Samples', value: formatCount(d.sample_count) },
        { label: 'Median', value: formatNum(d.median, 2), accent: true },
        { label: 'IQR', value: formatNum(d.iqr, 2) },
        { label: '3σ Mean', value: formatNum(d.sigma_clipped_mean, 2) },
      ]);
      return;
    }

    const bundle = this.bundleData;
    if (!bundle) {
      this.statsGridEl.innerHTML = '';
      return;
    }
    const s = bundle.summary;
    const fcPct = Number.isFinite(s.covering_fraction)
      ? `${Math.round(Math.max(0, Math.min(1, s.covering_fraction)) * 100)}%`
      : '--';
    let peakTau = 0;
    let hasTau = false;
    const medTau = isNumericArray(s.median_tau) ? s.median_tau : [];
    for (let i = 0; i < medTau.length; i += 1) {
      const v = medTau[i];
      if (!Number.isFinite(v)) continue;
      if (!hasTau || v > peakTau) {
        peakTau = v;
        hasTau = true;
      }
    }
    const nRaysLabel = Number.isFinite(s.n_rays) ? String(s.n_rays) : '0';
    this.statsGridEl.innerHTML = this.buildStatCards([
      { label: 'Rays', value: `${nRaysLabel} (${bundle.grid_n}×${bundle.grid_n})` },
      { label: `f_c (>=${formatNum(s.log_n_thresh, 1)})`, value: fcPct, accent: true },
      { label: 'Median log N', value: formatNum(s.median_log_n, 2) },
      { label: 'Peak Median τ', value: hasTau ? formatNum(peakTau, 2) : '--' },
    ]);
  }

  private buildStatCards(
    items: Array<{ label: string; value: string; accent?: boolean }>,
  ): string {
    return items
      .map(
        (item) => `
          <div class="roi-stat-card">
            <span class="roi-stat-label">${escapeHtml(item.label)}</span>
            <span class="roi-stat-value${item.accent ? ' is-accent' : ''}">${escapeHtml(item.value)}</span>
          </div>
        `,
      )
      .join('');
  }

  private drawCanvas(): void {
    const canvas = this.canvasEl;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const cssW = Math.max(240, Math.round(Number.isFinite(rect.width) && rect.width > 0 ? rect.width : 430));
    const cssH = Math.max(160, Math.round(Number.isFinite(rect.height) && rect.height > 0 ? rect.height : 214));
    const rawDpr = typeof window !== 'undefined' ? window.devicePixelRatio : 1;
    const dpr = Number.isFinite(rawDpr) && rawDpr > 0 ? Math.min(2, rawDpr) : 1;

    if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
      canvas.width = Math.round(cssW * dpr);
      canvas.height = Math.round(cssH * dpr);
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const light = isLightTheme();
    const palette = {
      bg: light ? '#ebebe5' : '#07080b',
      grid: light ? 'rgba(17, 19, 24, 0.10)' : 'rgba(255, 255, 255, 0.08)',
      axis: light ? 'rgba(17, 19, 24, 0.34)' : 'rgba(255, 255, 255, 0.24)',
      text: light ? '#111318' : '#e6e8ee',
      muted: light ? '#4b515e' : '#9299a8',
      gold: light ? '#9a6508' : '#dca843',
      goldFill: light ? 'rgba(154, 101, 8, 0.20)' : 'rgba(220, 168, 67, 0.22)',
      rayStroke: light ? 'rgba(30, 41, 59, 0.16)' : 'rgba(186, 200, 224, 0.17)',
      iqrBand: light ? 'rgba(154, 101, 8, 0.20)' : 'rgba(220, 168, 67, 0.20)',
      emerald: light ? '#15803d' : '#4ade80',
    };

    ctx.fillStyle = palette.bg;
    ctx.fillRect(0, 0, cssW, cssH);

    if (this.activeTab === '2d-pixels') {
      if (!this.hist2D) {
        this.drawUnavailable(ctx, cssW, cssH, palette.muted);
        ctx.restore();
        return;
      }
      this.canvasEl.setAttribute(
        'aria-label',
        `2D pixel histogram for ${this.roiBox.fieldLabel ?? 'projected field'}`,
      );
      this.drawHistogramCanvas(
        ctx,
        cssW,
        cssH,
        this.hist2D,
        `${this.roiBox.fieldLabel ?? 'Projected Value'} (${this.roiBox.fieldUnit ?? 'dex'})`,
        palette.gold,
        palette,
      );
    } else if (this.activeTab === '3d-cells') {
      const h3 = this.hist3D;
      if (!h3) {
        this.drawUnavailable(ctx, cssW, cssH, palette.muted);
        ctx.restore();
        return;
      }
      const meta = CELL_FIELD_META[this.activeCellField];
      this.canvasEl.setAttribute('aria-label', `3D gas cell histogram for ${meta.axis}`);
      const barColor = light ? meta.accentLight : meta.accentDark;
      this.drawHistogramCanvas(ctx, cssW, cssH, h3[this.activeCellField], meta.axis, barColor, palette);
    } else {
      const bundle = this.bundleData;
      if (!bundle) {
        this.drawUnavailable(ctx, cssW, cssH, palette.muted);
        ctx.restore();
        return;
      }
      this.canvasEl.setAttribute(
        'aria-label',
        `${bundle.grid_n}x${bundle.grid_n} ${bundle.summary.ion_label} sightline bundle spectrum: ← Toward Observer (blueshift) to Away → (redshift)`,
      );
      this.drawBundleCanvas(ctx, cssW, cssH, bundle, palette);
    }

    ctx.restore();
  }

  private drawUnavailable(ctx: CanvasRenderingContext2D, w: number, h: number, color: string): void {
    const msg = this.loading ? '' : this.statusNote;
    this.canvasEl.setAttribute('aria-label', msg || 'Loading');
    ctx.fillStyle = color;
    ctx.font = `12px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(msg, w * 0.5, h * 0.5, w - 24);
  }

  private drawHistogramCanvas(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    dist: RoiHistogramDist,
    xAxisLabel: string,
    barColor: string,
    palette: {
      grid: string;
      axis: string;
      text: string;
      muted: string;
      gold: string;
      emerald: string;
    },
  ): void {
    const padL = 44;
    const padR = 14;
    const padT = 18;
    const padB = 34;
    const plotW = Math.max(40, w - padL - padR);
    const plotH = Math.max(40, h - padT - padB);

    const counts = Array.isArray(dist.counts) ? dist.counts : [];
    const binEdges = Array.isArray(dist.bin_edges) ? dist.bin_edges : [];
    const binCenters = Array.isArray(dist.bin_centers) ? dist.bin_centers : [];
    let maxCount = 1;
    for (let i = 0; i < counts.length; i += 1) {
      const c = counts[i];
      if (Number.isFinite(c) && c > maxCount) maxCount = c;
    }
    const loRaw = binEdges[0];
    const hiRaw = binEdges[binEdges.length - 1];
    const lo = Number.isFinite(loRaw) ? loRaw : 0;
    const hi = Number.isFinite(hiRaw) ? hiRaw : lo + 1;
    const rawSpan = hi - lo;
    const span = Number.isFinite(rawSpan) && rawSpan > 1e-9 ? rawSpan : 1;
    const xOf = (val: number) => padL + ((val - lo) / span) * plotW;

    // Horizontal grid lines
    ctx.strokeStyle = palette.grid;
    ctx.lineWidth = 1;
    for (let g = 0; g <= 3; g += 1) {
      const y = padT + (plotH * g) / 3;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
    }

    // IQR shaded band (p16 - p84)
    if (dist.sample_count > 1 && Number.isFinite(dist.p16) && Number.isFinite(dist.p84)) {
      const x16 = Math.max(padL, Math.min(padL + plotW, xOf(dist.p16)));
      const x84 = Math.max(padL, Math.min(padL + plotW, xOf(dist.p84)));
      ctx.fillStyle = isLightTheme() ? 'rgba(154, 101, 8, 0.11)' : 'rgba(220, 168, 67, 0.12)';
      ctx.fillRect(x16, padT, Math.max(1, x84 - x16), plotH);
    }

    // Histogram bars
    const nBins = counts.length;
    const barW = plotW / Math.max(1, nBins);
    for (let i = 0; i < nBins; i += 1) {
      const rawC = counts[i];
      const safeC = Number.isFinite(rawC) && rawC > 0 ? rawC : 0;
      const frac = safeC / maxCount;
      const bh = frac * plotH;
      const bx = padL + i * barW;
      const by = padT + plotH - bh;
      ctx.fillStyle = barColor;
      ctx.globalAlpha = 0.78;
      ctx.fillRect(bx + 0.6, by, Math.max(1, barW - 1.2), bh);
      ctx.globalAlpha = 1.0;
    }

    // Median vertical line & 3σ-clipped mean marker
    if (dist.sample_count > 0) {
      if (Number.isFinite(dist.median)) {
        const xMed = Math.max(padL, Math.min(padL + plotW, xOf(dist.median)));
        ctx.strokeStyle = palette.gold;
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(xMed, padT);
        ctx.lineTo(xMed, padT + plotH);
        ctx.stroke();
      }

      if (Number.isFinite(dist.sigma_clipped_mean)) {
        const xMean = Math.max(padL, Math.min(padL + plotW, xOf(dist.sigma_clipped_mean)));
        ctx.strokeStyle = palette.emerald;
        ctx.lineWidth = 1.2;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(xMean, padT);
        ctx.lineTo(xMean, padT + plotH);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    // Axes frame
    ctx.strokeStyle = palette.axis;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padL, padT);
    ctx.lineTo(padL, padT + plotH);
    ctx.lineTo(padL + plotW, padT + plotH);
    ctx.stroke();

    // X ticks & label
    ctx.fillStyle = palette.muted;
    ctx.font = `11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let t = 0; t <= 4; t += 1) {
      const xv = lo + (span * t) / 4;
      const xp = padL + (plotW * t) / 4;
      ctx.fillText(xv.toFixed(1), xp, padT + plotH + 5);
    }

    ctx.fillStyle = palette.text;
    ctx.font = `500 11px ${UI_SANS}`;
    ctx.fillText(xAxisLabel, padL + plotW * 0.5, h - 14);

    // Y axis count labels
    ctx.fillStyle = palette.muted;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(maxCount), padL - 6, padT + 4);
    ctx.fillText(String(Math.round(maxCount * 0.5)), padL - 6, padT + plotH * 0.5);
    ctx.fillText('0', padL - 6, padT + plotH);

    // Hover crosshair + bin readout
    if (this.hoverNormX !== null && Number.isFinite(this.hoverNormX) && nBins > 0) {
      const hoverPx = this.hoverNormX * w;
      if (hoverPx >= padL && hoverPx <= padL + plotW) {
        const binIdx = Math.max(
          0,
          Math.min(nBins - 1, Math.floor(((hoverPx - padL) / plotW) * nBins)),
        );
        ctx.strokeStyle = palette.text;
        ctx.globalAlpha = 0.45;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(hoverPx, padT);
        ctx.lineTo(hoverPx, padT + plotH);
        ctx.stroke();
        ctx.globalAlpha = 1;

        this.hoverReadoutEl.textContent = `Bin ${formatNum(binCenters[binIdx], 2)}, Count ${formatCount(counts[binIdx])}`;
        this.hoverReadoutEl.classList.add('is-visible');
      } else {
        this.hoverReadoutEl.classList.remove('is-visible');
      }
    }
  }

  private drawBundleCanvas(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    bundle: RoiBundleResponse,
    palette: {
      grid: string;
      axis: string;
      text: string;
      muted: string;
      gold: string;
      rayStroke: string;
      iqrBand: string;
    },
  ): void {
    const s = bundle.summary;
    const padL = 42;
    const padR = 14;
    const padT = 22;
    const padB = 34;
    const plotW = Math.max(40, w - padL - padR);
    const plotH = Math.max(40, h - padT - padB);

    const vArr = s.v_kms;
    if (!isNumericArray(vArr) || vArr.length < 2) return;
    const vMin = vArr[0];
    const vMax = vArr[vArr.length - 1];
    if (!Number.isFinite(vMin) || !Number.isFinite(vMax)) return;
    const rawVSpan = vMax - vMin;
    const vSpan = Number.isFinite(rawVSpan) && rawVSpan > 1e-6 ? rawVSpan : 1;
    const xOfV = (v: number) => padL + ((v - vMin) / vSpan) * plotW;

    const isTau = this.fluxMode === 'tau';
    const medTauArr = isNumericArray(s.median_tau) ? s.median_tau : [];
    const medFluxArr = isNumericArray(s.median_flux) ? s.median_flux : [];
    const p16FluxArr = isNumericArray(s.p16_flux) ? s.p16_flux : [];
    const p84FluxArr = isNumericArray(s.p84_flux) ? s.p84_flux : [];
    const p16TauArr = isNumericArray(s.p16_tau) ? s.p16_tau : null;
    const p84TauArr = isNumericArray(s.p84_tau) ? s.p84_tau : null;

    let yMin = 0;
    let yMax = 1.12;
    if (isTau) {
      let peak = 1.0;
      const scanA = p84TauArr ?? medTauArr;
      for (let i = 0; i < scanA.length; i += 1) {
        if (Number.isFinite(scanA[i]) && scanA[i] > peak) peak = scanA[i];
      }
      for (let i = 0; i < medTauArr.length; i += 1) {
        if (Number.isFinite(medTauArr[i]) && medTauArr[i] > peak) peak = medTauArr[i];
      }
      yMin = 0;
      yMax = Math.min(12, Math.max(1.2, peak * 1.18));
    }
    const ySpan = Math.max(1e-6, yMax - yMin);
    const yOf = (val: number) => {
      const clamped = Math.max(yMin, Math.min(yMax, val));
      return padT + plotH - ((clamped - yMin) / ySpan) * plotH;
    };

    // Grid lines
    ctx.strokeStyle = palette.grid;
    ctx.lineWidth = 1;
    for (let g = 0; g <= 4; g += 1) {
      const y = padT + (plotH * g) / 4;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
    }

    // Systemic velocity v = 0 dashed vertical guide
    if (vMin < 0 && vMax > 0) {
      const x0 = xOfV(0);
      ctx.strokeStyle = palette.axis;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(x0, padT);
      ctx.lineTo(x0, padT + plotH);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Continuum F = 1.0 guide in flux mode
    if (!isTau) {
      const y1 = yOf(1.0);
      ctx.strokeStyle = palette.axis;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(padL, y1);
      ctx.lineTo(padL + plotW, y1);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    const toTauSafe = (f: number): number =>
      Number.isFinite(f) ? -Math.log(Math.max(1e-6, Math.min(1, f))) : NaN;

    // Individual n×n bundle rays
    const rawRayFluxes = Array.isArray(bundle.ray_fluxes) ? bundle.ray_fluxes : [];
    const rawRayTaus = Array.isArray(bundle.ray_taus) ? bundle.ray_taus : null;
    const individualRays = isTau
      ? rawRayTaus ?? rawRayFluxes.map((rf) => (isNumericArray(rf) ? Array.from(rf, toTauSafe) : []))
      : rawRayFluxes;

    ctx.strokeStyle = palette.rayStroke;
    ctx.lineWidth = 1;
    for (const ray of individualRays) {
      if (!isNumericArray(ray) || ray.length !== vArr.length) continue;
      ctx.beginPath();
      let started = false;
      for (let i = 0; i < vArr.length; i += 1) {
        const vx = vArr[i];
        const ry = ray[i];
        if (!Number.isFinite(vx) || !Number.isFinite(ry)) {
          started = false;
          continue;
        }
        const px = xOfV(vx);
        const py = yOf(ry);
        if (!started) {
          ctx.moveTo(px, py);
          started = true;
        } else {
          ctx.lineTo(px, py);
        }
      }
      ctx.stroke();
    }

    // Translucent IQR band (p16 - p84)
    const lowerCurve = isTau ? p16TauArr ?? Array.from(p84FluxArr, toTauSafe) : p16FluxArr;
    const upperCurve = isTau ? p84TauArr ?? Array.from(p16FluxArr, toTauSafe) : p84FluxArr;

    if (lowerCurve.length === vArr.length && upperCurve.length === vArr.length) {
      ctx.fillStyle = palette.iqrBand;
      let startIdx = 0;
      while (startIdx < vArr.length) {
        while (
          startIdx < vArr.length &&
          (!Number.isFinite(vArr[startIdx]) ||
            !Number.isFinite(lowerCurve[startIdx]) ||
            !Number.isFinite(upperCurve[startIdx]))
        ) {
          startIdx += 1;
        }
        if (startIdx >= vArr.length) break;
        let endIdx = startIdx;
        while (
          endIdx < vArr.length &&
          Number.isFinite(vArr[endIdx]) &&
          Number.isFinite(lowerCurve[endIdx]) &&
          Number.isFinite(upperCurve[endIdx])
        ) {
          endIdx += 1;
        }
        if (endIdx - startIdx >= 2) {
          ctx.beginPath();
          for (let i = startIdx; i < endIdx; i += 1) {
            const px = xOfV(vArr[i]);
            const py = yOf(upperCurve[i]);
            if (i === startIdx) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          for (let i = endIdx - 1; i >= startIdx; i -= 1) {
            ctx.lineTo(xOfV(vArr[i]), yOf(lowerCurve[i]));
          }
          ctx.closePath();
          ctx.fill();
        }
        startIdx = endIdx + 1;
      }
    }

    // Bold gold ensemble median curve
    const medCurve = isTau ? medTauArr : medFluxArr;
    ctx.strokeStyle = palette.gold;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    let medStarted = false;
    for (let i = 0; i < vArr.length && i < medCurve.length; i += 1) {
      const vx = vArr[i];
      const my = medCurve[i];
      if (!Number.isFinite(vx) || !Number.isFinite(my)) {
        medStarted = false;
        continue;
      }
      const px = xOfV(vx);
      const py = yOf(my);
      if (!medStarted) {
        ctx.moveTo(px, py);
        medStarted = true;
      } else {
        ctx.lineTo(px, py);
      }
    }
    ctx.stroke();

    // Axes frame
    ctx.strokeStyle = palette.axis;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padL, padT);
    ctx.lineTo(padL, padT + plotH);
    ctx.lineTo(padL + plotW, padT + plotH);
    ctx.stroke();

    // Directional velocity markers: ← Toward Observer  |  Away →
    ctx.fillStyle = palette.muted;
    ctx.font = `600 10.5px ${UI_SANS}`;
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
    ctx.fillText('← Toward Observer', padL + 4, 5);
    ctx.textAlign = 'right';
    ctx.fillText('Away →', padL + plotW - 4, 5);

    // X ticks
    ctx.fillStyle = palette.muted;
    ctx.font = `11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let t = 0; t <= 4; t += 1) {
      const vv = vMin + (vSpan * t) / 4;
      const xp = padL + (plotW * t) / 4;
      const sign = vv > 0 ? '+' : '';
      ctx.fillText(`${sign}${Math.round(vv)}`, xp, padT + plotH + 5);
    }

    ctx.fillStyle = palette.text;
    ctx.font = `500 11px ${UI_SANS}`;
    ctx.fillText(`Velocity v - v0 [km/s] (${s.ion_label ?? this.selectedIon.label})`, padL + plotW * 0.5, h - 14);

    // Y ticks
    ctx.fillStyle = palette.muted;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    if (isTau) {
      ctx.fillText(yMax.toFixed(1), padL - 6, padT + 4);
      ctx.fillText((yMax * 0.5).toFixed(1), padL - 6, padT + plotH * 0.5);
      ctx.fillText('0.0', padL - 6, padT + plotH);
    } else {
      ctx.fillText('1.0', padL - 6, yOf(1.0));
      ctx.fillText('0.5', padL - 6, yOf(0.5));
      ctx.fillText('0.0', padL - 6, yOf(0.0));
    }

    // Hover crosshair + readout
    if (this.hoverNormX !== null && Number.isFinite(this.hoverNormX)) {
      const hoverPx = this.hoverNormX * w;
      if (hoverPx >= padL && hoverPx <= padL + plotW) {
        const idx = Math.max(
          0,
          Math.min(vArr.length - 1, Math.round(((hoverPx - padL) / plotW) * (vArr.length - 1))),
        );
        const vx = vArr[idx];
        if (!Number.isFinite(vx)) {
          this.hoverReadoutEl.classList.remove('is-visible');
          return;
        }
        const px = xOfV(vx);
        ctx.strokeStyle = palette.text;
        ctx.globalAlpha = 0.45;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(px, padT);
        ctx.lineTo(px, padT + plotH);
        ctx.stroke();
        ctx.globalAlpha = 1;

        const vTxt = `${vx >= 0 ? '+' : ''}${Math.round(vx)} km/s`;
        const valTxt = isTau
          ? `τ med ${formatNum(medTauArr[idx], 2)}`
          : `F med ${formatNum(medFluxArr[idx], 2)} [${formatNum(p16FluxArr[idx], 2)}, ${formatNum(p84FluxArr[idx], 2)}]`;
        this.hoverReadoutEl.textContent = `${vTxt}, ${valTxt}`;
        this.hoverReadoutEl.classList.add('is-visible');
      } else {
        this.hoverReadoutEl.classList.remove('is-visible');
      }
    }
  }
}
