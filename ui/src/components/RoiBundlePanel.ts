import { API_BASE, type HostedSightlineEntry } from '../api/client';
import { IONS_16 } from '../data/catalog';
import type { CosmicObject, EngineMode, IonSpectrum, IonTransition } from '../types';
import { escapeHtml } from '../utils/mathFormat';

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
  source?: 'rust-server' | 'hosted-atlas' | 'synthetic';
}

export interface RoiBundleSummary {
  ion_name: string;
  ion_label: string;
  wavelength_a: number;
  v_kms: number[];
  median_flux: number[];
  p16_flux: number[];
  p84_flux: number[];
  median_tau: number[];
  p16_tau?: number[];
  p84_tau?: number[];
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
  ray_fluxes: number[][];
  ray_taus?: number[][];
  ray_log_ns: number[];
  source?: 'rust-server' | 'hosted-atlas' | 'synthetic';
}

export interface RoiBundlePanelOptions {
  apiBase?: string;
  getActiveObject?: () => CosmicObject | null;
  getEngineMode?: () => EngineMode;
  getHostedSightlines?: () => HostedSightlineEntry[];
  getActiveSpectra?: () => IonSpectrum[];
  onClose?: () => void;
  onVisibilityChange?: (visible: boolean) => void;
  onTabChange?: (tab: RoiTabId) => void;
}

const UI_SANS =
  '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI Variable", "Segoe UI", "Helvetica Neue", system-ui, sans-serif';
const UI_MONO =
  'ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, monospace';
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
      max-height: min(560px, calc(100vh - 96px));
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
      height: 22px;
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
  const qc = Math.max(0, Math.min(1, q));
  const pos = qc * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  const frac = pos - lo;
  return sorted[lo] * (1 - frac) + sorted[hi] * frac;
}

function sigmaClippedStats(sorted: number[], sigmaClip = 3.0, maxIters = 5): { mean: number; std: number } {
  const n = sorted.length;
  if (n === 0) return { mean: 0, std: 0 };
  if (n === 1) return { mean: sorted[0], std: 0 };

  let active = sorted.slice();
  const med = sortedQuantile(active, 0.5);
  const absDevs = active.map((v) => Math.abs(v - med)).sort((a, b) => a - b);
  const madSigma = 1.4826 * sortedQuantile(absDevs, 0.5);
  if (madSigma > 0) {
    const bound = sigmaClip * madSigma;
    const filtered = active.filter((v) => Math.abs(v - med) <= bound);
    if (filtered.length * 2 >= active.length && filtered.length > 0) {
      active = filtered;
    }
  }

  for (let iter = 0; iter < maxIters; iter += 1) {
    if (active.length <= 2) break;
    const mean = active.reduce((acc, v) => acc + v, 0) / active.length;
    const variance =
      active.reduce((acc, v) => {
        const d = v - mean;
        return acc + d * d;
      }, 0) / active.length;
    const std = Math.sqrt(variance);
    if (std <= 0) return { mean, std: 0 };
    const bound = sigmaClip * std;
    const next = active.filter((v) => Math.abs(v - mean) <= bound);
    if (next.length === 0 || next.length === active.length) {
      return { mean, std };
    }
    active = next;
  }

  const mean = active.reduce((acc, v) => acc + v, 0) / active.length;
  const variance =
    active.reduce((acc, v) => {
      const d = v - mean;
      return acc + d * d;
    }, 0) / active.length;
  return { mean, std: Math.sqrt(variance) };
}

function computeClientHistogram(
  field: string,
  unit: string,
  values: ArrayLike<number>,
  nBins = 28,
): RoiHistogramDist {
  const bins = Math.max(4, Math.floor(nBins));
  const sorted: number[] = [];
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i];
    if (Number.isFinite(v)) sorted.push(v);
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
  const lo = Math.abs(maxVal - minVal) < 1e-9 ? minVal - 0.5 : minVal;
  const hi = Math.abs(maxVal - minVal) < 1e-9 ? maxVal + 0.5 : maxVal;
  const width = (hi - lo) / bins;

  const bin_edges = Array.from({ length: bins + 1 }, (_, i) => lo + i * width);
  const bin_centers = Array.from({ length: bins }, (_, i) => lo + (i + 0.5) * width);
  const counts = new Array<number>(bins).fill(0);

  for (let i = 0; i < sorted.length; i += 1) {
    const idx = Math.max(0, Math.min(bins - 1, Math.floor((sorted[i] - lo) / width)));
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
    iqr: p84 - p16,
    sigma_clipped_mean: clipped.mean,
    sigma_clipped_std: clipped.std,
  };
}

function seededUnit(seed: number): () => number {
  let state = (seed >>> 0) || 1;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function hashSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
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

function normalizeRoi(roi: RoiBoxPayload): RoiBoxPayload {
  const x0 = Math.min(roi.x0_kpc, roi.x1_kpc);
  const x1 = Math.max(roi.x0_kpc, roi.x1_kpc);
  const y0 = Math.min(roi.y0_kpc, roi.y1_kpc);
  const y1 = Math.max(roi.y0_kpc, roi.y1_kpc);
  const ds = Math.max(0, Math.min(1, roi.depth_start_frac));
  const de = Math.max(0, Math.min(1, roi.depth_end_frac));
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
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'halo';
}

function matchHostedEntriesInRoi(
  entries: HostedSightlineEntry[],
  roi: RoiBoxPayload,
): HostedSightlineEntry[] {
  if (!entries.length) return [];
  const norm = normalizeRoi(roi);
  const cx = 0.5 * (norm.x0_kpc + norm.x1_kpc);
  const cy = 0.5 * (norm.y0_kpc + norm.y1_kpc);
  const rCenter = Math.hypot(cx, cy);
  const halfDiag = 0.5 * Math.hypot(norm.x1_kpc - norm.x0_kpc, norm.y1_kpc - norm.y0_kpc);
  const rMin = Math.max(0, rCenter - halfDiag);
  const rMax = Math.max(rMin + 10, rCenter + halfDiag);

  const inFootprint = entries.filter((entry) => {
    const b = Number(entry.b_kpc);
    if (!Number.isFinite(b)) return false;
    if (Array.isArray(entry.p0) && entry.p0.length >= 2) {
      const px = entry.p0[0];
      const py = entry.p0[1];
      if (px >= norm.x0_kpc && px <= norm.x1_kpc && py >= norm.y0_kpc && py <= norm.y1_kpc) {
        return true;
      }
    }
    return b >= rMin && b <= rMax;
  });

  return inFootprint.length >= 3 ? inFootprint : entries;
}

function deriveHosted3DHistogram(
  roi: RoiBoxPayload,
  entries: HostedSightlineEntry[],
  object: CosmicObject | null,
  nBins = 28,
): RoiHistogramResponse {
  const matched = matchHostedEntriesInRoi(entries, roi);
  const isHosted = matched.length > 0;
  const seed = hashSeed(
    `${object?.id ?? 'cgm'}_${roi.x0_kpc.toFixed(1)}_${roi.y0_kpc.toFixed(1)}_${roi.x1_kpc.toFixed(1)}_${roi.depth_start_frac.toFixed(2)}`,
  );
  const rng = seededUnit(seed);
  const gauss = () => {
    const u1 = Math.max(1e-7, rng());
    const u2 = rng();
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  };

  const logNhVals: number[] = [];
  const logTVals: number[] = [];
  const logZVals: number[] = [];

  if (isHosted) {
    for (const entry of matched) {
      const bNorm = Math.max(0.05, Math.min(1.5, entry.b_kpc / Math.max(40, (object?.boxSize ?? 320) * 0.5)));
      const logNHI = entry.logN?.HI ?? entry.logN?.HI_1216 ?? entry.logN_aod?.HI ?? 15.2 - 1.4 * bNorm;
      const logNOVI = entry.logN?.OVI ?? entry.logN?.OVI_1032 ?? entry.logN_aod?.OVI ?? 14.1 - 0.6 * bNorm;
      const samplesPerRay = Math.max(6, Math.min(28, Math.round(420 / matched.length)));
      for (let k = 0; k < samplesPerRay; k += 1) {
        const warmBranch = rng() < 0.42;
        const nh = (warmBranch ? -4.2 : -2.9) - 0.85 * bNorm + (logNHI - 15.0) * 0.16 + gauss() * 0.45;
        const t = (warmBranch ? 5.65 : 4.35) + 0.35 * bNorm + (logNOVI - 14.0) * 0.14 + gauss() * 0.34;
        const z = -0.65 - 0.55 * bNorm + (logNOVI - 14.0) * 0.22 + gauss() * 0.38;
        logNhVals.push(Math.max(-6.8, Math.min(0.8, nh)));
        logTVals.push(Math.max(3.6, Math.min(7.8, t)));
        logZVals.push(Math.max(-3.2, Math.min(0.6, z)));
      }
    }
  } else {
    const cx = 0.5 * (roi.x0_kpc + roi.x1_kpc);
    const cy = 0.5 * (roi.y0_kpc + roi.y1_kpc);
    const rFrac = Math.min(1.2, Math.hypot(cx, cy) / Math.max(50, (object?.boxSize ?? 320) * 0.5));
    const nSynth = 640;
    for (let i = 0; i < nSynth; i += 1) {
      const hot = rng() < 0.48;
      logNhVals.push((hot ? -4.3 : -2.8) - 0.9 * rFrac + gauss() * 0.48);
      logTVals.push((hot ? 5.8 : 4.25) + 0.3 * rFrac + gauss() * 0.38);
      logZVals.push(-0.75 - 0.5 * rFrac + gauss() * 0.42);
    }
  }

  const log_nh = computeClientHistogram('log_nh', 'log₁₀(cm⁻³)', logNhVals, nBins);
  const log_t = computeClientHistogram('log_t', 'log10(K)', logTVals, nBins);
  const log_z = computeClientHistogram('log_z', 'log10(Z/Zsun)', logZVals, nBins);

  return {
    sample_count: log_nh.sample_count,
    n_bins: nBins,
    log_nh,
    log_t,
    log_z,
    median: log_nh.median,
    p16: log_nh.p16,
    p84: log_nh.p84,
    sigma_clipped_mean: log_nh.sigma_clipped_mean,
    source: isHosted ? 'hosted-atlas' : 'synthetic',
  };
}

function buildFallbackBundle(
  roi: RoiBoxPayload,
  gridN: RoiGridSize,
  ion: IonTransition,
  logNThresh: number,
  entries: HostedSightlineEntry[],
  activeSpectra: IonSpectrum[],
  object: CosmicObject | null,
): RoiBundleResponse {
  const nRays = gridN * gridN;
  const nPix = 161;
  const vMax = 400;
  const v_kms = Array.from({ length: nPix }, (_, i) => -vMax + (2 * vMax * i) / (nPix - 1));

  const matched = matchHostedEntriesInRoi(entries, roi);
  const activeIonSpec = activeSpectra.find(
    (s) =>
      s.ionId.toLowerCase() === ion.id.toLowerCase() ||
      s.label.toLowerCase() === ion.label.toLowerCase(),
  );

  const seed = hashSeed(
    `${object?.id ?? 'cgm'}_${ion.id}_${gridN}_${roi.x0_kpc.toFixed(1)}_${roi.y1_kpc.toFixed(1)}`,
  );
  const rng = seededUnit(seed);
  const gauss = () => {
    const u1 = Math.max(1e-7, rng());
    const u2 = rng();
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  };

  const baseLogN =
    activeIonSpec && Number.isFinite(activeIonSpec.logNTotal) && activeIonSpec.logNTotal > 10
      ? activeIonSpec.logNTotal
      : ion.ion === 'HI'
        ? 15.1
        : ion.band === 'X-ray'
          ? 15.0
          : 13.9;

  const ray_fluxes: number[][] = [];
  const ray_taus: number[][] = [];
  const ray_log_ns: number[] = [];

  for (let r = 0; r < nRays; r += 1) {
    const hosted = matched.length > 0 ? matched[r % matched.length] : null;
    const hostedLogN =
      hosted?.logN?.[ion.ion] ??
      hosted?.logN?.[ion.id] ??
      hosted?.logN_aod?.[ion.ion] ??
      hosted?.logN_aod?.[ion.id];

    const logN =
      typeof hostedLogN === 'number' && Number.isFinite(hostedLogN)
        ? hostedLogN + gauss() * 0.14
        : baseLogN + gauss() * 0.55;
    ray_log_ns.push(logN);

    const nComp = 1 + Math.floor(rng() * 3);
    const tauArr = new Array<number>(nPix).fill(0);
    const strengthScale = Math.pow(10, Math.max(-2.5, Math.min(2.2, logN - logNThresh))) * 0.55;

    for (let c = 0; c < nComp; c += 1) {
      // Slight bulk blueshift / redshift spatial gradient across the ROI
      const row = Math.floor(r / gridN) / Math.max(1, gridN - 1) - 0.5;
      const col = (r % gridN) / Math.max(1, gridN - 1) - 0.5;
      const vCen = col * 95 + row * 45 + gauss() * 48;
      const bWidth = 18 + rng() * 32;
      const amp = (strengthScale / nComp) * (0.5 + rng() * 1.1);
      for (let i = 0; i < nPix; i += 1) {
        const dv = (v_kms[i] - vCen) / bWidth;
        tauArr[i] += amp * Math.exp(-dv * dv);
      }
    }

    const fluxArr = tauArr.map((t) => Math.exp(-Math.min(12, t)));
    ray_taus.push(tauArr);
    ray_fluxes.push(fluxArr);
  }

  const median_flux: number[] = [];
  const p16_flux: number[] = [];
  const p84_flux: number[] = [];
  const median_tau: number[] = [];
  const p16_tau: number[] = [];
  const p84_tau: number[] = [];

  for (let i = 0; i < nPix; i += 1) {
    const fCol = ray_fluxes.map((rf) => rf[i]).sort((a, b) => a - b);
    const tCol = ray_taus.map((rt) => rt[i]).sort((a, b) => a - b);
    median_flux.push(sortedQuantile(fCol, 0.5));
    p16_flux.push(sortedQuantile(fCol, 0.16));
    p84_flux.push(sortedQuantile(fCol, 0.84));
    median_tau.push(sortedQuantile(tCol, 0.5));
    p16_tau.push(sortedQuantile(tCol, 0.16));
    p84_tau.push(sortedQuantile(tCol, 0.84));
  }

  const sortedLogN = ray_log_ns.slice().sort((a, b) => a - b);
  const covered = sortedLogN.filter((v) => v >= logNThresh).length;
  const meanLogN = sortedLogN.reduce((a, b) => a + b, 0) / Math.max(1, sortedLogN.length);

  return {
    summary: {
      ion_name: ion.ion,
      ion_label: ion.label,
      wavelength_a: ion.wavelengthA,
      v_kms,
      median_flux,
      p16_flux,
      p84_flux,
      median_tau,
      p16_tau,
      p84_tau,
      n_rays: nRays,
      covering_fraction: covered / Math.max(1, nRays),
      log_n_thresh: logNThresh,
      median_log_n: sortedQuantile(sortedLogN, 0.5),
      p16_log_n: sortedQuantile(sortedLogN, 0.16),
      p84_log_n: sortedQuantile(sortedLogN, 0.84),
      mean_log_n: meanLogN,
    },
    grid_n: gridN,
    ray_fluxes,
    ray_taus,
    ray_log_ns,
    source: matched.length > 0 ? 'hosted-atlas' : 'synthetic',
  };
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
  private hostedSightlines: HostedSightlineEntry[] = [];

  private hist2D: RoiHistogramDist;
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

  constructor(options: RoiBundlePanelOptions = {}) {
    ensureRoiPanelStyles();
    this.options = options;
    this.apiBase = options.apiBase ?? API_BASE;
    this.activeObject = options.getActiveObject?.() ?? null;
    this.engineMode = options.getEngineMode?.() ?? 'hf-cloud';
    this.hostedSightlines = options.getHostedSightlines?.() ?? [];

    this.hist2D = this.deriveDefault2DHistogram(this.roiBox);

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
            title="Toggle floating or docked drawer"
            aria-label="Toggle docked drawer"
          >◫</button>
          <button
            type="button"
            class="roi-icon-btn"
            data-action="toggle-collapse"
            title="Collapse or expand ROI Probe"
            aria-label="Collapse ROI Probe"
          >–</button>
          <button
            type="button"
            class="roi-icon-btn"
            data-action="close-roi-panel"
            title="Close ROI Probe"
            aria-label="Close ROI Probe"
          >&times;</button>
        </div>
      </header>
      <div class="roi-body">
        <div class="roi-tabs" role="tablist" aria-label="ROI Probe Mode">
          <button type="button" class="roi-tab-btn is-active" role="tab" aria-selected="true" data-roi-tab="2d-pixels">2D Pixels</button>
          <button type="button" class="roi-tab-btn" role="tab" aria-selected="false" data-roi-tab="3d-cells">3D Cells</button>
          <button type="button" class="roi-tab-btn" role="tab" aria-selected="false" data-roi-tab="bundle">n×n Bundle (16 Ions)</button>
        </div>
        <div class="roi-controls-row" data-slot="roi-sub-controls"></div>
        <div class="roi-canvas-well">
          <canvas class="roi-canvas" data-slot="roi-canvas"></canvas>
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
    this.el.querySelector('[data-action="close-roi-panel"]')?.addEventListener('click', () => {
      this.close();
    });

    this.collapseBtnEl.addEventListener('click', () => {
      this.setCollapsed(!this.collapsed);
    });

    this.dockBtnEl.addEventListener('click', () => {
      this.setDocked(!this.docked);
    });

    this.el.querySelector('[data-action="export-roi-csv"]')?.addEventListener('click', () => {
      this.exportCsv();
    });

    this.tabButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextTab = btn.dataset.roiTab as RoiTabId | undefined;
        if (nextTab) {
          this.setTab(nextTab);
        }
      });
    });

    this.canvasEl.addEventListener('mousemove', (ev) => {
      const rect = this.canvasEl.getBoundingClientRect();
      if (rect.width <= 0) return;
      this.hoverNormX = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
      this.drawCanvas();
    });

    this.canvasEl.addEventListener('mouseleave', () => {
      this.hoverNormX = null;
      this.hoverReadoutEl.classList.remove('is-visible');
      this.drawCanvas();
    });

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        if (this.visible && !this.collapsed) {
          this.drawCanvas();
        }
      });
      this.resizeObserver.observe(this.canvasEl);
    }

    if (typeof MutationObserver !== 'undefined' && typeof document !== 'undefined') {
      this.themeObserver = new MutationObserver(() => {
        if (this.visible && !this.collapsed) {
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
      this.abortController?.abort();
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
    this.roiBox = normalizeRoi(roi);
    if (roi.pixelValues && roi.pixelValues.length > 0) {
      this.hist2D = computeClientHistogram(
        roi.fieldLabel ?? 'Projected Value',
        roi.fieldUnit ?? 'dex',
        roi.pixelValues,
        28,
      );
    } else {
      this.hist2D = this.deriveDefault2DHistogram(this.roiBox);
    }
    this.hist3D = null;
    this.bundleData = null;
    this.updateDimsBadge();

    if (opts.activeTab) {
      this.activeTab = opts.activeTab;
      this.syncTabButtons();
    }
    if (opts.openPanel !== false) {
      this.setVisible(true);
    }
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
    this.hist2D = computeClientHistogram(fieldLabel, unit, values, 28);
    if (this.visible && this.activeTab === '2d-pixels') {
      this.renderStats();
      this.drawCanvas();
      this.updateSourceTag();
    }
  }

  setHostedSightlines(entries: HostedSightlineEntry[]): void {
    this.hostedSightlines = Array.isArray(entries) ? entries : [];
    if (this.visible && (this.activeTab === '3d-cells' || this.activeTab === 'bundle')) {
      void this.refresh();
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
    this.hist3D = data;
    if (this.visible && this.activeTab === '3d-cells') {
      this.renderStats();
      this.drawCanvas();
      this.updateSourceTag();
    }
  }

  setBundleData(data: RoiBundleResponse): void {
    this.bundleData = data;
    if (this.visible && this.activeTab === 'bundle') {
      this.renderStats();
      this.drawCanvas();
      this.updateSourceTag();
    }
  }

  async refresh(): Promise<void> {
    const obj = this.options.getActiveObject?.() ?? this.activeObject;
    if (obj) this.activeObject = obj;
    const mode = this.options.getEngineMode?.() ?? this.engineMode;
    this.engineMode = mode;
    const hosted = this.options.getHostedSightlines?.() ?? this.hostedSightlines;
    if (hosted.length > 0) this.hostedSightlines = hosted;

    if (this.activeTab === '2d-pixels') {
      this.loading = false;
      this.statusNote = `2D ROI pixels (${formatCount(this.hist2D.sample_count)} samples)`;
      this.renderAll();
      return;
    }

    const seq = ++this.requestSeq;
    this.abortController?.abort();
    this.abortController = new AbortController();
    const { signal } = this.abortController;

    this.loading = true;
    this.statusNote =
      this.activeTab === '3d-cells'
        ? 'Sampling 3D ROI gas cells...'
        : `Synthesizing ${this.gridSize}×${this.gridSize} ${this.selectedIon.label} bundle...`;
    this.updateSourceTag();

    if (this.activeTab === '3d-cells') {
      const serverData = await this.tryFetchServerHistogram(signal);
      if (seq !== this.requestSeq) return;
      if (serverData) {
        this.hist3D = serverData;
        this.statusNote = `Rust 3D cells (${formatCount(serverData.sample_count)} cells)`;
      } else {
        const derived = deriveHosted3DHistogram(this.roiBox, this.hostedSightlines, this.activeObject, 28);
        this.hist3D = derived;
        this.statusNote =
          derived.source === 'hosted-atlas'
            ? `Hosted Atlas footprint (${formatCount(derived.sample_count)} samples)`
            : `Local preview (${formatCount(derived.sample_count)} samples)`;
      }
      this.loading = false;
      this.renderAll();
      return;
    }

    // n×n Bundle (16 Ions)
    const serverBundle = await this.tryFetchServerBundle(signal);
    if (seq !== this.requestSeq) return;
    if (serverBundle) {
      this.bundleData = serverBundle;
      this.statusNote = `Rust SALSA ${serverBundle.grid_n}×${serverBundle.grid_n} ${serverBundle.summary.ion_label}`;
    } else {
      const activeSpectra = this.options.getActiveSpectra?.() ?? [];
      const fallback = buildFallbackBundle(
        this.roiBox,
        this.gridSize,
        this.selectedIon,
        this.logNThresh,
        this.hostedSightlines,
        activeSpectra,
        this.activeObject,
      );
      this.bundleData = fallback;
      this.statusNote =
        fallback.source === 'hosted-atlas'
          ? `Hosted Atlas ${this.gridSize}×${this.gridSize} ${this.selectedIon.label}`
          : `Synthesized ${this.gridSize}×${this.gridSize} ${this.selectedIon.label}`;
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
      const lines = [
        `# field=${d.field},unit=${d.unit},samples=${d.sample_count},median=${d.median.toFixed(6)},p16=${d.p16.toFixed(6)},p84=${d.p84.toFixed(6)},sigma_clipped_mean=${d.sigma_clipped_mean.toFixed(6)}`,
        'bin_lo,bin_center,bin_hi,count',
      ];
      for (let i = 0; i < d.counts.length; i += 1) {
        lines.push(
          `${d.bin_edges[i].toFixed(6)},${d.bin_centers[i].toFixed(6)},${d.bin_edges[i + 1].toFixed(6)},${d.counts[i]}`,
        );
      }
      csv = lines.join('\n');
    } else if (this.activeTab === '3d-cells') {
      filename = `halosight_roi_3d_cells_${this.activeCellField}_${objSlug}.csv`;
      const h3 =
        this.hist3D ??
        deriveHosted3DHistogram(this.roiBox, this.hostedSightlines, this.activeObject, 28);
      const d = h3[this.activeCellField];
      const lines = [
        `# field=${d.field},unit=${d.unit},samples=${d.sample_count},median=${d.median.toFixed(6)},p16=${d.p16.toFixed(6)},p84=${d.p84.toFixed(6)},sigma_clipped_mean=${d.sigma_clipped_mean.toFixed(6)}`,
        'bin_lo,bin_center,bin_hi,count',
      ];
      for (let i = 0; i < d.counts.length; i += 1) {
        lines.push(
          `${d.bin_edges[i].toFixed(6)},${d.bin_centers[i].toFixed(6)},${d.bin_edges[i + 1].toFixed(6)},${d.counts[i]}`,
        );
      }
      csv = lines.join('\n');
    } else {
      const ionSlug = sanitizeFilenamePart(this.selectedIon.ion);
      filename = `halosight_roi_bundle_${ionSlug}_${this.gridSize}x${this.gridSize}_${objSlug}.csv`;
      const b =
        this.bundleData ??
        buildFallbackBundle(
          this.roiBox,
          this.gridSize,
          this.selectedIon,
          this.logNThresh,
          this.hostedSightlines,
          this.options.getActiveSpectra?.() ?? [],
          this.activeObject,
        );
      const s = b.summary;
      const lines = [
        `# ion=${s.ion_name},label=${s.ion_label},n_rays=${s.n_rays},grid=${b.grid_n}x${b.grid_n},covering_fraction=${s.covering_fraction.toFixed(6)},log_n_thresh=${s.log_n_thresh.toFixed(3)},median_log_n=${s.median_log_n.toFixed(4)}`,
        'v_kms,median_flux,p16_flux,p84_flux,median_tau',
      ];
      for (let i = 0; i < s.v_kms.length; i += 1) {
        lines.push(
          `${s.v_kms[i].toFixed(3)},${s.median_flux[i].toFixed(6)},${s.p16_flux[i].toFixed(6)},${s.p84_flux[i].toFixed(6)},${s.median_tau[i].toFixed(6)}`,
        );
      }
      csv = lines.join('\n');
    }

    if (typeof document === 'undefined' || typeof Blob === 'undefined') return;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  destroy(): void {
    this.abortController?.abort();
    this.resizeObserver?.disconnect();
    this.themeObserver?.disconnect();
    this.el.remove();
  }

  // ===== Network Helpers =====

  private async tryFetchServerHistogram(signal: AbortSignal): Promise<RoiHistogramResponse | null> {
    if (this.engineMode !== 'rust-local' && !this.apiBase) {
      return null;
    }
    try {
      const res = await fetch(`${this.apiBase}/api/roi/histogram`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal,
        body: JSON.stringify({
          roi: {
            x0_kpc: this.roiBox.x0_kpc,
            y0_kpc: this.roiBox.y0_kpc,
            x1_kpc: this.roiBox.x1_kpc,
            y1_kpc: this.roiBox.y1_kpc,
            depth_start_frac: this.roiBox.depth_start_frac,
            depth_end_frac: this.roiBox.depth_end_frac,
          },
          n_bins: 28,
          object_id: this.activeObject?.id ?? null,
          scale: this.activeObject?.scale ?? null,
        }),
      });
      if (!res.ok) return null;
      const json = (await res.json()) as Partial<RoiHistogramResponse>;
      if (!json.log_nh || !json.log_t || !json.log_z) return null;
      return {
        sample_count: json.sample_count ?? json.log_nh.sample_count,
        n_bins: json.n_bins ?? json.log_nh.counts.length,
        log_nh: json.log_nh,
        log_t: json.log_t,
        log_z: json.log_z,
        median: json.median ?? json.log_nh.median,
        p16: json.p16 ?? json.log_nh.p16,
        p84: json.p84 ?? json.log_nh.p84,
        sigma_clipped_mean: json.sigma_clipped_mean ?? json.log_nh.sigma_clipped_mean,
        source: 'rust-server',
      };
    } catch {
      return null;
    }
  }

  private async tryFetchServerBundle(signal: AbortSignal): Promise<RoiBundleResponse | null> {
    if (this.engineMode !== 'rust-local' && !this.apiBase) {
      return null;
    }
    try {
      const res = await fetch(`${this.apiBase}/api/ray/bundle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal,
        body: JSON.stringify({
          roi: {
            x0_kpc: this.roiBox.x0_kpc,
            y0_kpc: this.roiBox.y0_kpc,
            x1_kpc: this.roiBox.x1_kpc,
            y1_kpc: this.roiBox.y1_kpc,
            depth_start_frac: this.roiBox.depth_start_frac,
            depth_end_frac: this.roiBox.depth_end_frac,
          },
          grid_n: this.gridSize,
          ion: this.selectedIon.ion,
          log_n_thresh: this.logNThresh,
          object_id: this.activeObject?.id ?? null,
          scale: this.activeObject?.scale ?? null,
        }),
      });
      if (!res.ok) return null;
      const json = (await res.json()) as Partial<RoiBundleResponse>;
      if (!json.summary || !Array.isArray(json.summary.v_kms) || json.summary.v_kms.length === 0) {
        return null;
      }
      return {
        summary: json.summary,
        grid_n: json.grid_n ?? this.gridSize,
        ray_fluxes: Array.isArray(json.ray_fluxes) ? json.ray_fluxes : [],
        ray_taus: Array.isArray(json.ray_taus) ? json.ray_taus : undefined,
        ray_log_ns: Array.isArray(json.ray_log_ns) ? json.ray_log_ns : [],
        source: 'rust-server',
      };
    } catch {
      return null;
    }
  }

  private deriveDefault2DHistogram(roi: RoiBoxPayload): RoiHistogramDist {
    const seed = hashSeed(
      `2d_${roi.x0_kpc.toFixed(1)}_${roi.y0_kpc.toFixed(1)}_${roi.x1_kpc.toFixed(1)}_${roi.y1_kpc.toFixed(1)}`,
    );
    const rng = seededUnit(seed);
    const vals: number[] = [];
    for (let i = 0; i < 480; i += 1) {
      const u1 = Math.max(1e-7, rng());
      const u2 = rng();
      const g = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
      vals.push(-3.4 + g * 0.68);
    }
    return computeClientHistogram(roi.fieldLabel ?? 'log nₕ', roi.fieldUnit ?? 'cm⁻³', vals, 28);
  }

  // ===== Rendering =====

  private syncTabButtons(): void {
    this.tabButtons.forEach((btn) => {
      const isActive = btn.dataset.roiTab === this.activeTab;
      btn.classList.toggle('is-active', isActive);
      btn.setAttribute('aria-selected', String(isActive));
    });
  }

  private updateDimsBadge(): void {
    const w = Math.abs(this.roiBox.x1_kpc - this.roiBox.x0_kpc);
    const h = Math.abs(this.roiBox.y1_kpc - this.roiBox.y0_kpc);
    const unit = this.activeObject?.unit ?? 'kpc';
    const d0 = Math.round(this.roiBox.depth_start_frac * 100);
    const d1 = Math.round(this.roiBox.depth_end_frac * 100);
    const depthSuffix = d0 > 0 || d1 < 100 ? ` | Z ${d0}%-${d1}%` : '';
    this.dimsBadgeEl.textContent = `${w.toFixed(0)} × ${h.toFixed(0)} ${unit}${depthSuffix}`;
  }

  private updateSourceTag(): void {
    this.sourceTagEl.textContent = this.loading ? this.statusNote : this.statusNote;
  }

  private renderAll(): void {
    this.updateDimsBadge();
    this.syncTabButtons();
    this.renderSubControls();
    this.renderStats();
    this.updateSourceTag();
    this.drawCanvas();
  }

  private renderSubControls(): void {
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
        });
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
      });
    });

    const ionSelect = this.subControlsEl.querySelector<HTMLSelectElement>('[data-roi-ion-select]');
    ionSelect?.addEventListener('change', () => {
      this.setSelectedIon(ionSelect.value);
    });

    this.subControlsEl
      .querySelectorAll<HTMLButtonElement>('[data-roi-flux-mode-btn]')
      .forEach((btn) => {
        btn.addEventListener('click', () => {
          const mode = btn.dataset.roiFluxModeBtn as RoiFluxMode | undefined;
          if (mode === 'flux' || mode === 'tau') {
            this.setFluxMode(mode);
          }
        });
      });

    const threshInput = this.subControlsEl.querySelector<HTMLInputElement>('#roi-thresh-input');
    threshInput?.addEventListener('change', () => {
      const v = Number(threshInput.value);
      if (Number.isFinite(v) && v >= 10 && v <= 22) {
        this.logNThresh = v;
        if (this.bundleData) {
          const valid = this.bundleData.ray_log_ns.filter((x) => Number.isFinite(x));
          const covered = valid.filter((x) => x >= v).length;
          this.bundleData.summary.log_n_thresh = v;
          this.bundleData.summary.covering_fraction =
            valid.length > 0 ? covered / valid.length : 0;
          this.renderStats();
        } else {
          void this.refresh();
        }
      }
    });
  }

  private renderStats(): void {
    if (this.activeTab === '2d-pixels') {
      const d = this.hist2D;
      this.statsGridEl.innerHTML = this.buildStatCards([
        { label: 'Samples', value: formatCount(d.sample_count) },
        { label: 'Median', value: formatNum(d.median, 2), accent: true },
        { label: 'IQR', value: formatNum(d.iqr, 2) },
        { label: '3σ Mean', value: formatNum(d.sigma_clipped_mean, 2) },
      ]);
      return;
    }

    if (this.activeTab === '3d-cells') {
      const h3 =
        this.hist3D ??
        deriveHosted3DHistogram(this.roiBox, this.hostedSightlines, this.activeObject, 28);
      const d = h3[this.activeCellField];
      this.statsGridEl.innerHTML = this.buildStatCards([
        { label: 'Samples', value: formatCount(d.sample_count) },
        { label: 'Median', value: formatNum(d.median, 2), accent: true },
        { label: 'IQR', value: formatNum(d.iqr, 2) },
        { label: '3σ Mean', value: formatNum(d.sigma_clipped_mean, 2) },
      ]);
      return;
    }

    const bundle =
      this.bundleData ??
      buildFallbackBundle(
        this.roiBox,
        this.gridSize,
        this.selectedIon,
        this.logNThresh,
        this.hostedSightlines,
        this.options.getActiveSpectra?.() ?? [],
        this.activeObject,
      );
    const s = bundle.summary;
    const fcPct = `${Math.round(s.covering_fraction * 100)}%`;
    const peakTau = s.median_tau.length > 0 ? Math.max(...s.median_tau) : 0;
    this.statsGridEl.innerHTML = this.buildStatCards([
      { label: 'Rays', value: `${s.n_rays} (${bundle.grid_n}×${bundle.grid_n})` },
      { label: `f_c (>=${s.log_n_thresh.toFixed(1)})`, value: fcPct, accent: true },
      { label: 'Median log N', value: formatNum(s.median_log_n, 2) },
      { label: 'Peak Median τ', value: formatNum(peakTau, 2) },
    ]);
  }

  private buildStatCards(
    items: Array<{ label: string; value: string; accent?: boolean }>,
  ): string {
    return items
      .map(
        (item) => `
          <div class="roi-stat-card">
            <span class="roi-stat-label">${item.label}</span>
            <span class="roi-stat-value${item.accent ? ' is-accent' : ''}">${item.value}</span>
          </div>
        `,
      )
      .join('');
  }

  private drawCanvas(): void {
    const canvas = this.canvasEl;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const cssW = Math.max(240, Math.round(rect.width || 430));
    const cssH = Math.max(160, Math.round(rect.height || 214));
    const dpr = Math.min(2, window.devicePixelRatio || 1);

    if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
      canvas.width = Math.round(cssW * dpr);
      canvas.height = Math.round(cssH * dpr);
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);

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
      const h3 =
        this.hist3D ??
        deriveHosted3DHistogram(this.roiBox, this.hostedSightlines, this.activeObject, 28);
      const meta = CELL_FIELD_META[this.activeCellField];
      this.canvasEl.setAttribute('aria-label', `3D gas cell histogram for ${meta.axis}`);
      const barColor = light ? meta.accentLight : meta.accentDark;
      this.drawHistogramCanvas(ctx, cssW, cssH, h3[this.activeCellField], meta.axis, barColor, palette);
    } else {
      const bundle =
        this.bundleData ??
        buildFallbackBundle(
          this.roiBox,
          this.gridSize,
          this.selectedIon,
          this.logNThresh,
          this.hostedSightlines,
          this.options.getActiveSpectra?.() ?? [],
          this.activeObject,
        );
      this.canvasEl.setAttribute(
        'aria-label',
        `${bundle.grid_n}x${bundle.grid_n} ${bundle.summary.ion_label} sightline bundle spectrum: ← Toward Observer (blueshift) to Away → (redshift)`,
      );
      this.drawBundleCanvas(ctx, cssW, cssH, bundle, palette);
    }

    ctx.restore();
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

    const maxCount = Math.max(1, ...dist.counts);
    const lo = dist.bin_edges[0] ?? 0;
    const hi = dist.bin_edges[dist.bin_edges.length - 1] ?? 1;
    const span = Math.max(1e-9, hi - lo);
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
    if (dist.sample_count > 1) {
      const x16 = Math.max(padL, Math.min(padL + plotW, xOf(dist.p16)));
      const x84 = Math.max(padL, Math.min(padL + plotW, xOf(dist.p84)));
      ctx.fillStyle = isLightTheme() ? 'rgba(154, 101, 8, 0.11)' : 'rgba(220, 168, 67, 0.12)';
      ctx.fillRect(x16, padT, Math.max(1, x84 - x16), plotH);
    }

    // Histogram bars
    const nBins = dist.counts.length;
    const barW = plotW / Math.max(1, nBins);
    for (let i = 0; i < nBins; i += 1) {
      const frac = dist.counts[i] / maxCount;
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
      const xMed = Math.max(padL, Math.min(padL + plotW, xOf(dist.median)));
      ctx.strokeStyle = palette.gold;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(xMed, padT);
      ctx.lineTo(xMed, padT + plotH);
      ctx.stroke();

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
    if (this.hoverNormX !== null && nBins > 0) {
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

        this.hoverReadoutEl.textContent = `Bin ${dist.bin_centers[binIdx].toFixed(2)} | Count ${dist.counts[binIdx]}`;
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
    if (vArr.length < 2) return;
    const vMin = vArr[0];
    const vMax = vArr[vArr.length - 1];
    const vSpan = Math.max(1e-6, vMax - vMin);
    const xOfV = (v: number) => padL + ((v - vMin) / vSpan) * plotW;

    const isTau = this.fluxMode === 'tau';
    let yMin = 0;
    let yMax = 1.12;
    if (isTau) {
      const peak = Math.max(
        1.0,
        ...(s.p84_tau ?? s.median_tau),
        ...s.median_tau,
      );
      yMin = 0;
      yMax = Math.min(12, Math.max(1.2, peak * 1.18));
    }
    const yOf = (val: number) => {
      const clamped = Math.max(yMin, Math.min(yMax, val));
      return padT + plotH - ((clamped - yMin) / Math.max(1e-6, yMax - yMin)) * plotH;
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

    // Individual n×n bundle rays
    const individualRays = isTau
      ? bundle.ray_taus ??
        bundle.ray_fluxes.map((rf) => rf.map((f) => -Math.log(Math.max(1e-6, Math.min(1, f)))))
      : bundle.ray_fluxes;

    ctx.strokeStyle = palette.rayStroke;
    ctx.lineWidth = 1;
    for (const ray of individualRays) {
      if (ray.length !== vArr.length) continue;
      ctx.beginPath();
      for (let i = 0; i < vArr.length; i += 1) {
        const px = xOfV(vArr[i]);
        const py = yOf(ray[i]);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
    }

    // Translucent IQR band (p16 - p84)
    const lowerCurve = isTau
      ? s.p16_tau ?? s.p84_flux.map((f) => -Math.log(Math.max(1e-6, Math.min(1, f))))
      : s.p16_flux;
    const upperCurve = isTau
      ? s.p84_tau ?? s.p16_flux.map((f) => -Math.log(Math.max(1e-6, Math.min(1, f))))
      : s.p84_flux;

    if (lowerCurve.length === vArr.length && upperCurve.length === vArr.length) {
      ctx.fillStyle = palette.iqrBand;
      ctx.beginPath();
      for (let i = 0; i < vArr.length; i += 1) {
        const px = xOfV(vArr[i]);
        const py = yOf(upperCurve[i]);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      for (let i = vArr.length - 1; i >= 0; i -= 1) {
        ctx.lineTo(xOfV(vArr[i]), yOf(lowerCurve[i]));
      }
      ctx.closePath();
      ctx.fill();
    }

    // Bold gold ensemble median curve
    const medCurve = isTau ? s.median_tau : s.median_flux;
    ctx.strokeStyle = palette.gold;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    for (let i = 0; i < vArr.length; i += 1) {
      const px = xOfV(vArr[i]);
      const py = yOf(medCurve[i]);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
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
    ctx.fillText(`Velocity v - v0 [km/s] (${s.ion_label})`, padL + plotW * 0.5, h - 14);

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
    if (this.hoverNormX !== null) {
      const hoverPx = this.hoverNormX * w;
      if (hoverPx >= padL && hoverPx <= padL + plotW) {
        const idx = Math.max(
          0,
          Math.min(vArr.length - 1, Math.round(((hoverPx - padL) / plotW) * (vArr.length - 1))),
        );
        const px = xOfV(vArr[idx]);
        ctx.strokeStyle = palette.text;
        ctx.globalAlpha = 0.45;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(px, padT);
        ctx.lineTo(px, padT + plotH);
        ctx.stroke();
        ctx.globalAlpha = 1;

        const vTxt = `${vArr[idx] >= 0 ? '+' : ''}${Math.round(vArr[idx])} km/s`;
        const valTxt = isTau
          ? `τ med ${s.median_tau[idx].toFixed(2)}`
          : `F med ${s.median_flux[idx].toFixed(2)} [${s.p16_flux[idx].toFixed(2)}, ${s.p84_flux[idx].toFixed(2)}]`;
        this.hoverReadoutEl.textContent = `${vTxt} | ${valTxt}`;
        this.hoverReadoutEl.classList.add('is-visible');
      } else {
        this.hoverReadoutEl.classList.remove('is-visible');
      }
    }
  }
}
