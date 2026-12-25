import { API_BASE } from '../api/client';
import { ModalFocusTrap } from '../lib/modalFocusTrap';
import {
  bindBackdropClickGuard,
  consumeEscapeEvent,
  isEditableKeyTarget,
  isInteractiveSpaceTarget,
} from '../lib/modalOverlayGuard';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
import { store } from '../state/store';
import { getCachedRgbLut256 } from '../utils/canvasPerf';
import { escapeHtml, formatMathHtml } from '../utils/mathFormat';
import { buildZipArchive, downloadBlob, encodeAnimatedGif89a, type GifFrameInput } from '../utils/movieExport';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';

import { sampleRgb, type RgbStop } from '../utils/colorScale';
import { UI_SANS, UI_MONO } from '../utils/typography';
export type TimeSeriesPresetId = 'evolving_cgm_outflow' | 'cluster_merger_shock' | 'local';
export type TimeSeriesFieldId = 'nh' | 'temp' | 'z' | 'ovi' | 'bmag';
export type TimeSeriesViewId = 'face' | 'edge';
export type PlaybackMode = 'loop' | 'boomerang';

export function formatTimeSeriesFieldUnits(raw: string): string {
  return String(raw ?? '')
    .trim()
    .replace(/\blog10\b/g, 'log\u2081\u2080')
    .replace(/cm\^-3/g, 'cm\u207b\u00b3')
    .replace(/\bZsun\b/g, 'Z\u2609')
    .replace(/\bMsun\b/g, 'M\u2609')
    .replace(/\buG\b/g, '\u03bcG');
}

interface EpochDescriptor {
  epoch_idx: number;
  snap_num: number;
  redshift: number;
  scale_factor: number;
  lookback_gyr: number;
  label: string;
  path?: string;
  applied_center_kpc: [number, number, number];
  num_cells: number;
}

interface EpochMetrics {
  epoch_idx: number;
  snap_num: number;
  redshift: number;
  lookback_gyr: number;
  log_mstar: number;
  sfr_msun_yr: number;
  central_ne_cm3: number;
  t_sl_kev: number;
  k0_kev_cm2: number;
  log_n_ovi: number;
  log_n_hi: number;
  frb_dm_pc_cm3: number;
  compton_y: number;
}

interface TimeSeriesSequence {
  sequence_id: string;
  title: string;
  source_kind: string;
  demo_preset?: string;
  grid_size: number;
  half_extent_kpc: number;
  scale_bar_kpc: number;
  recenter_mpb: boolean;
  epochs: EpochDescriptor[];
  metric_track: { epochs: EpochMetrics[] };
}

interface TimeSeriesManifestResponse {
  sequence: TimeSeriesSequence;
  active_field: string;
  active_field_label: string;
  active_field_units: string;
  active_view: string;
  locked_joint_bounds: [number, number];
  cached_frames: number;
  max_cached_frames: number;
  cache_hits: number;
  cache_misses: number;
  cache_evictions: number;
  elapsed_ms: number;
}

interface TimeSeriesFrameResponse {
  sequence_id: string;
  t_float: number;
  epoch_low: number;
  epoch_high: number;
  alpha: number;
  snap_num_interp: number;
  redshift: number;
  lookback_gyr: number;
  field: string;
  field_label: string;
  field_units: string;
  view: string;
  size: number;
  half_extent_kpc: number;
  scale_bar_kpc: number;
  locked_joint_bounds: [number, number];
  values: number[];
  slice_values?: number[];
  slice_locked_bounds?: [number, number];
  metrics: EpochMetrics;
  cached_frames: number;
  max_cached_frames: number;
  cache_hits: number;
  cache_misses: number;
  cache_evictions: number;
  elapsed_ms: number;
}

export interface TimeSeriesStudioModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}


const CMAP_MAGMA: readonly RgbStop[] = [
  [8, 6, 20],
  [54, 20, 108],
  [124, 34, 130],
  [192, 58, 118],
  [244, 104, 88],
  [254, 182, 120],
  [253, 253, 196],
];

const CMAP_INFERNO: readonly RgbStop[] = [
  [5, 4, 16],
  [52, 14, 98],
  [132, 30, 108],
  [202, 66, 70],
  [245, 126, 28],
  [252, 198, 56],
  [252, 255, 164],
];

const CMAP_VIRIDIS: readonly RgbStop[] = [
  [36, 12, 66],
  [59, 64, 132],
  [38, 114, 142],
  [33, 158, 136],
  [94, 201, 98],
  [184, 222, 41],
  [253, 231, 37],
];

const CMAP_PLASMA: readonly RgbStop[] = [
  [13, 8, 135],
  [84, 2, 163],
  [156, 23, 158],
  [204, 71, 120],
  [237, 121, 83],
  [251, 180, 56],
  [240, 249, 33],
];

const CMAP_BFIELD: readonly RgbStop[] = [
  [8, 14, 32],
  [18, 48, 96],
  [22, 102, 148],
  [46, 164, 178],
  [124, 212, 184],
  [224, 234, 156],
  [255, 250, 224],
];

const CMAP_CIVIDIS: readonly RgbStop[] = [
  [0, 32, 76],
  [36, 62, 108],
  [86, 92, 109],
  [124, 123, 120],
  [165, 156, 116],
  [211, 193, 100],
  [253, 234, 69],
];

function getFieldCmap(field: TimeSeriesFieldId, cvdSafe: boolean): readonly RgbStop[] {
  if (cvdSafe) return CMAP_CIVIDIS;
  switch (field) {
    case 'nh':
      return CMAP_MAGMA;
    case 'temp':
      return CMAP_INFERNO;
    case 'z':
      return CMAP_VIRIDIS;
    case 'ovi':
      return CMAP_PLASMA;
    case 'bmag':
      return CMAP_BFIELD;
  }
}

const TS_CMAP_LUT_CACHE = new WeakMap<readonly RgbStop[], Map<number, Uint8ClampedArray>>();
const TS_PERCEPTUAL_GAMMA = 0.88;

function fmtCompact(val: number, digits = 2): string {
  if (!Number.isFinite(val)) return 'N/A';
  if (val === 0) return '0';
  const abs = Math.abs(val);
  if (abs >= 1e4 || abs < 1e-3) return val.toExponential(digits);
  if (abs >= 100) return val.toFixed(1);
  if (abs >= 10) return val.toFixed(2);
  return val.toFixed(digits);
}

function ensureStyles(): void {
  if (typeof document === 'undefined' || !document.head) return;
  if (document.getElementById('cgs-timeseries-studio-styles')) return;
  const style = document.createElement('style');
  style.id = 'cgs-timeseries-studio-styles';
  style.textContent = `
    .ts-backdrop {
      align-items: center;
      padding: 10px;
      z-index: var(--z-modal, 200);
    }
    .ts-card {
      width: min(1320px, calc(100vw - 20px));
      height: min(812px, calc(var(--vh, 100vh) - 20px));
      max-height: calc(var(--vh, 100vh) - 20px);
      background: rgba(13, 17, 25, 0.985);
      border: 1px solid var(--border-strong);
      border-radius: 14px;
      box-shadow: 0 24px 68px rgba(0, 0, 0, 0.58);
      display: flex;
      flex-direction: column;
      overflow: hidden;
      color: var(--text-primary);
      font-family: ${UI_SANS};
    }
    [data-theme='light'] .ts-card {
      background: #faf9f5;
      border-color: rgba(17, 19, 24, 0.18);
      box-shadow: 0 20px 56px rgba(17, 19, 24, 0.22);
      color: #111318;
    }
    .ts-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 8px 12px;
      border-bottom: 1px solid var(--border-hairline);
      flex-shrink: 0;
    }
    .ts-title-group {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
      flex: 1 1 auto;
    }
    .ts-icon-badge {
      width: 24px;
      height: 24px;
      border-radius: 6px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      background: color-mix(in srgb, var(--gold) 18%, transparent);
      color: var(--gold);
      flex-shrink: 0;
    }
    .ts-title {
      font-size: 13.5px;
      font-weight: 650;
      letter-spacing: -0.015em;
      margin: 0;
      white-space: nowrap;
    }
    .ts-pill {
      font-size: 10.5px;
      font-family: ${UI_MONO};
      color: var(--text-secondary);
      padding: 2px 8px;
      border-radius: 999px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-elevated);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    [data-theme='light'] .ts-pill {
      background: #efede6;
      color: #374151;
      border-color: rgba(17, 19, 24, 0.13);
    }
    .ts-pill-locked {
      color: var(--gold);
      border-color: color-mix(in srgb, var(--gold) 45%, transparent);
      background: color-mix(in srgb, var(--gold) 11%, transparent);
    }
    [data-theme='light'] .ts-pill-locked {
      color: #8a5a00;
      border-color: rgba(154, 103, 0, 0.32);
      background: rgba(217, 155, 38, 0.12);
    }
    .ts-header-right {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
    }
    .ts-btn {
      font-size: 11px;
      font-weight: 500;
      min-height: 24px;
      min-width: 24px;
      padding: 4px 9px;
      border-radius: 6px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-elevated);
      color: var(--text-secondary);
      display: inline-flex;
      align-items: center;
      gap: 5px;
      white-space: nowrap;
      cursor: pointer;
      transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease;
    }
    .ts-btn:hover:not(:disabled) {
      color: var(--text-primary);
      border-color: var(--border-strong);
      background: var(--bg-hover);
    }
    .ts-btn:disabled {
      opacity: 0.55;
      cursor: wait;
    }
    .ts-btn-primary {
      background: color-mix(in srgb, var(--gold) 22%, var(--bg-panel));
      border-color: color-mix(in srgb, var(--gold) 52%, transparent);
      color: var(--text-primary);
      font-weight: 600;
    }
    [data-theme='light'] .ts-btn {
      background: #f2f0ea;
      color: #2f3545;
      border-color: rgba(17, 19, 24, 0.15);
    }
    [data-theme='light'] .ts-btn:hover:not(:disabled) {
      background: #e7e4dc;
      color: #111318;
    }
    [data-theme='light'] .ts-btn-primary {
      background: #fff8e6;
      border-color: rgba(154, 103, 0, 0.36);
      color: #6b4500;
    }
    .ts-subbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 6px 12px;
      border-bottom: 1px solid var(--border-hairline);
      background: color-mix(in srgb, var(--bg-panel) 72%, transparent);
      flex-shrink: 0;
      flex-wrap: wrap;
    }
    [data-theme='light'] .ts-subbar {
      background: #f4f2ec;
      border-color: rgba(17, 19, 24, 0.1);
    }
    .ts-controls-row {
      display: flex;
      align-items: center;
      gap: 7px;
      flex-wrap: wrap;
      min-width: 0;
    }
    .ts-select {
      font-size: 11px;
      font-weight: 500;
      min-height: 24px;
      padding: 4px 8px;
      border-radius: 6px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-elevated);
      color: var(--text-primary);
      cursor: pointer;
    }
    [data-theme='light'] .ts-select {
      background: #ffffff;
      color: #111318;
      border-color: rgba(17, 19, 24, 0.16);
    }
    .ts-seg {
      display: inline-flex;
      align-items: center;
      gap: 2px;
      padding: 2px;
      border-radius: 7px;
      background: var(--bg-elevated);
      border: 1px solid var(--border-hairline);
    }
    [data-theme='light'] .ts-seg {
      background: #efede6;
      border-color: rgba(17, 19, 24, 0.13);
    }
    .ts-seg-btn {
      font-size: 11px;
      font-weight: 500;
      min-height: 24px;
      min-width: 24px;
      padding: 3px 8px;
      border-radius: 5px;
      color: var(--text-secondary);
      white-space: nowrap;
      cursor: pointer;
      border: 1px solid transparent;
      background: transparent;
    }
    .ts-seg-btn:hover {
      color: var(--text-primary);
      background: var(--bg-hover);
    }
    .ts-seg-btn.active {
      background: color-mix(in srgb, var(--gold) 22%, var(--bg-panel));
      border-color: color-mix(in srgb, var(--gold) 50%, transparent);
      color: var(--text-primary);
      font-weight: 650;
    }
    [data-theme='light'] .ts-seg-btn.active {
      background: #ffffff;
      border-color: rgba(17, 19, 24, 0.16);
      color: #111318;
      box-shadow: 0 1px 2px rgba(17, 19, 24, 0.14);
    }
    .ts-local-drawer {
      display: none;
      align-items: center;
      gap: 8px;
      padding: 6px 12px;
      border-bottom: 1px solid var(--border-hairline);
      background: color-mix(in srgb, var(--bg-elevated) 85%, transparent);
      flex-shrink: 0;
    }
    .ts-local-drawer.open {
      display: flex;
    }
    .ts-local-input {
      flex: 1 1 auto;
      font-size: 11px;
      font-family: ${UI_MONO};
      padding: 5px 8px;
      border-radius: 6px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-panel);
      color: var(--text-primary);
      min-width: 220px;
    }
    [data-theme='light'] .ts-local-input {
      background: #ffffff;
      color: #111318;
      border-color: rgba(17, 19, 24, 0.18);
    }
    .ts-stage {
      flex: 1 1 auto;
      min-height: 0;
      display: grid;
      grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr);
      gap: 10px;
      padding: 10px 12px;
      overflow: hidden;
    }
    .ts-viewport-col {
      display: flex;
      flex-direction: column;
      gap: 7px;
      min-height: 0;
      min-width: 0;
    }
    .ts-canvas-frame {
      flex: 1 1 auto;
      min-height: 0;
      position: relative;
      border-radius: 10px;
      border: 1px solid var(--border-hairline);
      background: #070910;
      overflow: hidden;
    }
    [data-theme='light'] .ts-canvas-frame {
      border-color: rgba(17, 19, 24, 0.16);
    }
    .ts-main-canvas {
      width: 100%;
      height: 100%;
      display: block;
    }
    .ts-viewport-skeleton {
      position: absolute;
      inset: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 20px;
      background: rgba(7, 9, 16, 0.88);
      pointer-events: none;
      z-index: 2;
    }
    .ts-viewport-skeleton[hidden] {
      display: none;
    }
    .ts-viewport-skeleton > .cgs-skeleton-stack {
      max-width: 340px;
    }
    [data-theme='light'] .ts-viewport-skeleton {
      background: rgba(244, 242, 236, 0.92);
    }
    .ts-readout-strip {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      padding: 5px 9px;
      border-radius: 7px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-elevated);
      font-family: ${UI_MONO};
      font-size: 10.5px;
      font-variant-numeric: tabular-nums;
      color: var(--text-secondary);
      flex-shrink: 0;
      overflow: hidden;
    }
    [data-theme='light'] .ts-readout-strip {
      background: #f2f0ea;
      color: #374151;
      border-color: rgba(17, 19, 24, 0.12);
    }
    .ts-readout-item {
      display: inline-flex;
      align-items: baseline;
      gap: 4px;
      white-space: nowrap;
    }
    .ts-readout-item b {
      color: var(--text-primary);
      font-weight: 650;
    }
    [data-theme='light'] .ts-readout-item b {
      color: #111318;
    }
    .ts-readout-sep {
      width: 1px;
      height: 11px;
      background: var(--border-hairline);
      flex-shrink: 0;
    }
    .ts-sparks-col {
      display: grid;
      grid-template-rows: repeat(3, minmax(0, 1fr));
      gap: 8px;
      min-height: 0;
      min-width: 0;
    }
    .ts-spark-card {
      display: flex;
      flex-direction: column;
      min-height: 0;
      border-radius: 9px;
      border: 1px solid var(--border-hairline);
      background: color-mix(in srgb, var(--bg-elevated) 75%, transparent);
      padding: 6px 9px 5px;
      overflow: hidden;
    }
    [data-theme='light'] .ts-spark-card {
      background: #ffffff;
      border-color: rgba(17, 19, 24, 0.13);
    }
    .ts-spark-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 3px;
      flex-shrink: 0;
    }
    .ts-spark-title {
      font-size: 11px;
      font-weight: 650;
      letter-spacing: -0.01em;
      white-space: nowrap;
    }
    .ts-spark-vals {
      display: inline-flex;
      align-items: center;
      gap: 9px;
      font-family: ${UI_MONO};
      font-size: 10.5px;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }
    .ts-spark-badge {
      display: inline-flex;
      align-items: center;
      gap: 4px;
    }
    .ts-swatch {
      width: 7px;
      height: 7px;
      border-radius: 2px;
      display: inline-block;
      flex-shrink: 0;
    }
    .ts-spark-canvas-wrap {
      flex: 1 1 auto;
      min-height: 0;
      position: relative;
      cursor: ew-resize;
    }
    .ts-spark-canvas {
      width: 100%;
      height: 100%;
      display: block;
    }
    .ts-transport {
      display: flex;
      flex-direction: column;
      gap: 6px;
      padding: 8px 12px 10px;
      border-top: 1px solid var(--border-hairline);
      background: color-mix(in srgb, var(--bg-panel) 84%, transparent);
      flex-shrink: 0;
    }
    [data-theme='light'] .ts-transport {
      background: #f4f2ec;
      border-color: rgba(17, 19, 24, 0.12);
    }
    .ts-transport-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
    .ts-transport-left,
    .ts-transport-right {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .ts-time-readout {
      font-family: ${UI_MONO};
      font-size: 11px;
      font-variant-numeric: tabular-nums;
      color: var(--text-primary);
      padding: 3px 9px;
      border-radius: 6px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-elevated);
      white-space: nowrap;
    }
    [data-theme='light'] .ts-time-readout {
      background: #ffffff;
      color: #111318;
      border-color: rgba(17, 19, 24, 0.15);
    }
    .ts-scrubber-wrap {
      display: flex;
      flex-direction: column;
      gap: 3px;
    }
    .ts-scrubber {
      width: 100%;
      height: 6px;
      accent-color: var(--gold);
      cursor: pointer;
      margin: 0;
    }
    .ts-epoch-ticks {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 2px;
      font-family: ${UI_MONO};
      font-size: 9.5px;
      font-variant-numeric: tabular-nums;
      color: var(--text-muted);
      user-select: none;
    }
    [data-theme='light'] .ts-epoch-ticks {
      color: #4b5263;
    }
    .ts-epoch-tick {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 1px;
      cursor: pointer;
      min-height: 24px;
      min-width: 24px;
      padding: 1px 3px;
      border-radius: 4px;
      border: none;
      background: transparent;
      color: inherit;
      font: inherit;
    }
    .ts-epoch-tick:hover {
      color: var(--text-primary);
      background: var(--bg-hover);
    }
    .ts-epoch-tick.active {
      color: var(--gold);
      font-weight: 700;
    }
    [data-theme='light'] .ts-epoch-tick.active {
      color: #8a5a00;
    }
    .ts-tick-sub {
      font-size: 8.5px;
      opacity: 0.78;
    }
    .ts-export-status {
      font-size: 10.5px;
      font-family: ${UI_MONO};
      color: var(--gold);
      white-space: nowrap;
    }
    [data-theme='light'] .ts-export-status {
      color: #8a5a00;
    }
  
    @media (prefers-reduced-motion: reduce) {
      .ts-btn {
        animation: none !important;
        transition: none !important;
      }
    }
`;
  document.head.appendChild(style);
}

/**
 * Compute pixel length and label for the burned-in physical kpc scale bar.
 * Returns null if extent, scale bar, or plot size is non-positive or non-finite
 * so the canvas never computes NaN widths or renders "NaN kpc".
 */
export function computeScaleBarLayout(
  halfExtentKpc: number,
  scaleBarKpc: number,
  plotSide: number,
): { barPx: number; label: string } | null {
  const totalExtentKpc = 2 * halfExtentKpc;
  if (
    !Number.isFinite(totalExtentKpc) ||
    totalExtentKpc <= 0 ||
    !Number.isFinite(scaleBarKpc) ||
    scaleBarKpc <= 0 ||
    !Number.isFinite(plotSide) ||
    plotSide <= 0
  ) {
    return null;
  }
  const rawBarPx = (scaleBarKpc / totalExtentKpc) * plotSide;
  if (!Number.isFinite(rawBarPx) || rawBarPx <= 0) {
    return null;
  }
  const barPx = Math.max(28, Math.min(plotSide * 0.4, rawBarPx));
  return {
    barPx,
    label: `${scaleBarKpc.toFixed(0)} kpc`,
  };
}

const VALID_TS_PRESETS: ReadonlySet<string> = new Set([
  'evolving_cgm_outflow',
  'cluster_merger_shock',
  'local',
]);
const VALID_TS_FIELDS: ReadonlySet<string> = new Set(['nh', 'temp', 'z', 'ovi', 'bmag']);
const VALID_TS_VIEWS: ReadonlySet<string> = new Set(['face', 'edge']);

function sanitizeTsError(raw: string): string {
  const cleaned = raw.replace(/[\r\n\t]+/g, ' ').trim();
  if (!cleaned) return 'Unknown error';
  return cleaned.length > 240 ? `${cleaned.slice(0, 237)}...` : cleaned;
}

function fmtFiniteFixed(val: unknown, digits: number, fallback = 'N/A'): string {
  return typeof val === 'number' && Number.isFinite(val) ? val.toFixed(digits) : fallback;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v));
}

export class TimeSeriesStudioModal {
  readonly el: HTMLElement;
  private openState = false;
  private preset: TimeSeriesPresetId = 'evolving_cgm_outflow';
  private field: TimeSeriesFieldId = 'nh';
  private view: TimeSeriesViewId = 'edge';
  private tFloat = 0;
  private playing = false;
  private playDirection = 1;
  private playbackMode: PlaybackMode = 'loop';
  private fps = 12;
  private smoothSubframes = true;
  private showOrbitHud = true;
  private exporting = false;

  private manifest: TimeSeriesManifestResponse | null = null;
  private activeFrame: TimeSeriesFrameResponse | null = null;
  private openRequestSeq = 0;
  private frameRequestSeq = 0;
  private openAbort: AbortController | null = null;
  private frameAbort: AbortController | null = null;
  private exportAbort: AbortController | null = null;
  private unsubStore: (() => void) | null = null;
  private listenerAbort = new AbortController();
  private unbindBackdropClick: (() => void) | null = null;
  private redrawRafId: number | null = null;
  private focusRafId: number | null = null;
  private windowKeyBound = false;
  private previouslyFocused: HTMLElement | null = null;
  private playTimer: number | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private readonly onWindowKeyDown = (e: KeyboardEvent): void => {
    if (!this.openState || this.destroyed || e.defaultPrevented) return;
    if (e.key === 'Escape') {
      if (e.isComposing || e.keyCode === 229) return;
      consumeEscapeEvent(e);
      this.close();
      return;
    }
    const tag = (document.activeElement?.tagName ?? '').toLowerCase();
    if (
      tag === 'input' ||
      tag === 'textarea' ||
      tag === 'select' ||
      isEditableKeyTarget(document.activeElement) ||
      isEditableKeyTarget(e.target)
    ) {
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.code === 'Space') {
      if (isInteractiveSpaceTarget(document.activeElement) || isInteractiveSpaceTarget(e.target)) {
        return;
      }
      e.preventDefault();
      this.togglePlayback();
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      this.stopPlayback();
      this.setTFloat(this.tFloat - (this.smoothSubframes ? 0.25 : 1.0));
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      this.stopPlayback();
      this.setTFloat(this.tFloat + (this.smoothSubframes ? 0.25 : 1.0));
    }
  };
  private offscreenCanvas: HTMLCanvasElement | null;
  private offscreenCtx: CanvasRenderingContext2D | null;
  private offscreenImageData: ImageData | null = null;
  private destroyed = false;
  private mainCanvasCssW = 0;
  private mainCanvasCssH = 0;

  // DOM refs
  private presetSelect: HTMLSelectElement | null = null;
  private localDrawer: HTMLElement | null = null;
  private localInput: HTMLInputElement | null = null;
  private statusPill: HTMLElement | null = null;
  private lockedBadge: HTMLElement | null = null;
  private exportStatusEl: HTMLElement | null = null;
  private mainCanvas: HTMLCanvasElement | null = null;
  private viewportSkeleton: HTMLElement | null = null;
  private readoutStrip: HTMLElement | null = null;
  private sparkCanvases: Array<HTMLCanvasElement | null> = [];
  private sparkValSlots: Array<HTMLElement | null> = [];
  private playBtn: HTMLButtonElement | null = null;
  private modeBtn: HTMLButtonElement | null = null;
  private smoothBtn: HTMLButtonElement | null = null;
  private orbitBtn: HTMLButtonElement | null = null;
  private fpsSelect: HTMLSelectElement | null = null;
  private timeReadout: HTMLElement | null = null;
  private scrubber: HTMLInputElement | null = null;
  private ticksWrap: HTMLElement | null = null;

  constructor(private options: TimeSeriesStudioModalOptions = {}) {
    ensureStyles();
    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop ts-backdrop';
    this.el.setAttribute('aria-hidden', 'true');
    this.offscreenCanvas = document.createElement('canvas');
    this.offscreenCtx = this.offscreenCanvas.getContext('2d');
    this.renderShell();
    this.bindEvents();
    this.unsubStore = store.subscribe((_st, changed) => {
      if (
        !this.destroyed &&
        this.openState &&
        (changed.has('theme') || changed.has('colorblindSafe'))
      ) {
        this.redrawAll();
      }
    });
  }

  private cancelPendingRafs(): void {
    if (this.redrawRafId !== null) {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.redrawRafId);
      this.redrawRafId = null;
    }
    if (this.focusRafId !== null) {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.focusRafId);
      this.focusRafId = null;
    }
  }

  private scheduleRedraw(): void {
    if (this.redrawRafId !== null) {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.redrawRafId);
      this.redrawRafId = null;
    }
    if (this.destroyed || !this.openState) return;
    if (typeof requestAnimationFrame !== 'function') {
      this.redrawAll();
      return;
    }
    this.redrawRafId = requestAnimationFrame(() => {
      this.redrawRafId = null;
      if (this.destroyed || !this.openState) return;
      this.redrawAll();
    });
  }

  private static isAbortError(err: unknown): boolean {
    return (
      (err instanceof DOMException && err.name === 'AbortError') ||
      (err instanceof Error && err.name === 'AbortError') ||
      (typeof err === 'object' && err !== null && (err as { name?: string }).name === 'AbortError')
    );
  }

  private abortPendingRequests(): void {
    this.openRequestSeq += 1;
    this.frameRequestSeq += 1;
    this.openAbort?.abort();
    this.openAbort = null;
    this.frameAbort?.abort();
    this.frameAbort = null;
    this.exportAbort?.abort();
    this.exportAbort = null;
  }

  private focusTrap: ModalFocusTrap | null = null;

  isOpen(): boolean {
    return this.openState;
  }

  open(): void {
    if (this.openState || this.destroyed) return;
    this.previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.openState = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    (this.focusTrap ??= new ModalFocusTrap(this.el, {
      onEscape: () => this.close(),
    })).activate({ focusFirst: false });
    this.unbindBackdropClick?.();
    this.unbindBackdropClick = bindBackdropClickGuard(this.el, () => this.close());
    if (!this.windowKeyBound && typeof window !== 'undefined') {
      window.addEventListener('keydown', this.onWindowKeyDown);
      this.windowKeyBound = true;
    }
    const dialog = this.el.querySelector<HTMLElement>('.ts-card');
    if (dialog) {
      if (!dialog.hasAttribute('tabindex')) dialog.setAttribute('tabindex', '-1');
      const firstFocusable = dialog.querySelector<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      try {
        (firstFocusable ?? dialog).focus();
      } catch {
        // Ignore focus errors in headless DOMs
      }
    }
    uisfx.play('popover-open');
    if (!this.manifest) {
      void this.openSequence();
    } else {
      this.scheduleRedraw();
    }
  }

  close(opts?: { silent?: boolean }): void {
    this.cancelPendingRafs();
    this.unbindBackdropClick?.();
    this.unbindBackdropClick = null;
    if (this.windowKeyBound && typeof window !== 'undefined') {
      window.removeEventListener('keydown', this.onWindowKeyDown);
      this.windowKeyBound = false;
    }
    this.stopPlayback();
    this.abortPendingRequests();
    if (!this.openState) return;
    this.focusTrap?.deactivate({ restoreFocus: false });
    this.openState = false;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    const prev = this.previouslyFocused;
    this.previouslyFocused = null;
    if (!opts?.silent && prev && prev.isConnected && typeof document !== 'undefined' && document.contains(prev)) {
      try {
        prev.focus({ preventScroll: true });
      } catch {
        // Ignore focus errors during restore
      }
    }
    if (!opts?.silent) {
      uisfx.play('popover-close');
    }
    this.options.onClose?.();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.cancelPendingRafs();
    this.unbindBackdropClick?.();
    this.unbindBackdropClick = null;
    this.listenerAbort.abort();
    this.focusTrap?.destroy();
    this.focusTrap = null;
    this.stopPlayback();
    this.abortPendingRequests();
    this.unsubStore?.();
    this.unsubStore = null;
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', this.onWindowKeyDown);
    }
    this.windowKeyBound = false;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.openState = false;
    this.previouslyFocused = null;
    this.manifest = null;
    this.activeFrame = null;
    if (this.offscreenCanvas) {
      this.offscreenCanvas.width = 0;
      this.offscreenCanvas.height = 0;
      this.offscreenCanvas = null;
    }
    this.offscreenCtx = null;
    this.offscreenImageData = null;
    if (this.mainCanvas) {
      this.mainCanvas.width = 0;
      this.mainCanvas.height = 0;
    }
    for (const sc of this.sparkCanvases) {
      if (sc) {
        sc.width = 0;
        sc.height = 0;
      }
    }
    this.sparkCanvases = [];
    this.sparkValSlots = [];
    this.el.remove();
  }

  private renderShell(): void {
    this.el.innerHTML = `
      <div class="ts-card" role="dialog" aria-modal="true" aria-label="Evolution Time-Series and Movie">
        <div class="ts-header">
          <div class="ts-title-group">
            <span class="ts-icon-badge">${iconSvg('timeseries', 15)}</span>
            <h2 class="ts-title">Evolution Time-Series &amp; Movie</h2>
            <span class="ts-pill" data-slot="status-pill" role="status" aria-live="polite">Initializing</span>
            <span class="ts-pill ts-pill-locked" data-slot="locked-badge">Locked Range</span>
          </div>
          <div class="ts-header-right">
            <span class="ts-export-status" data-slot="export-status" role="status" aria-live="polite"></span>
            <button type="button" class="ts-btn" data-cursor="pointer" data-action="export-webm" data-tooltip="Record WebM movie using MediaRecorder">
              ${iconSvg('download', 12)}<span>Export WebM</span>
            </button>
            <button type="button" class="ts-btn ts-btn-primary" data-cursor="pointer" data-action="export-gif" data-tooltip="Encode 256-color Animated GIF89a with burned-in HUD">
              ${iconSvg('download', 12)}<span>Export GIF</span>
            </button>
            <button type="button" class="ts-btn" data-cursor="pointer" data-action="export-pngs" data-tooltip="Export numbered PNG frames ZIP archive">
              ${iconSvg('download', 12)}<span>Export PNGs</span>
            </button>
            <button type="button" class="icon-btn-flat" data-cursor="pointer" data-action="close" aria-label="Close Time-Series" data-tooltip="Close (Esc)">
              ${iconSvg('close', 14)}
            </button>
          </div>
        </div>

        <div class="ts-subbar">
          <div class="ts-controls-row">
            <select class="ts-select" data-cursor="pointer" data-slot="preset-select" aria-label="Evolution Sequence Preset">
              <option value="evolving_cgm_outflow">Demo: evolving CGM outflow (z = 2.0 -&gt; 0.0)</option>
              <option value="cluster_merger_shock">Demo: cluster merger shock (z = 1.5 -&gt; 0.0)</option>
              <option value="local">Load Local Snapshot Directory / Glob...</option>
            </select>

            <div class="ts-seg" role="group" aria-label="Physical Field">
              <button type="button" class="ts-seg-btn active" data-cursor="pointer" data-field="nh" aria-pressed="true">nH</button>
              <button type="button" class="ts-seg-btn" data-cursor="pointer" data-field="temp" aria-pressed="false">T</button>
              <button type="button" class="ts-seg-btn" data-cursor="pointer" data-field="z" aria-pressed="false">Z</button>
              <button type="button" class="ts-seg-btn" data-cursor="pointer" data-field="ovi" aria-pressed="false">O VI</button>
              <button type="button" class="ts-seg-btn" data-cursor="pointer" data-field="bmag" aria-pressed="false">|B|</button>
            </div>

            <div class="ts-seg" role="group" aria-label="Camera Orientation">
              <button type="button" class="ts-seg-btn" data-cursor="pointer" data-view="face" aria-pressed="false">Face-on</button>
              <button type="button" class="ts-seg-btn active" data-cursor="pointer" data-view="edge" aria-pressed="true">Edge-on</button>
            </div>
          </div>

          <div class="ts-controls-row">
            <button type="button" class="ts-btn" data-cursor="pointer" data-action="toggle-orbit" aria-pressed="true" data-tooltip="Display smooth orbit angle telemetry in viewport HUD">
              Orbit HUD: On
            </button>
          </div>
        </div>

        <div class="ts-local-drawer" data-slot="local-drawer" aria-hidden="true">
          <input
            type="text"
            class="ts-local-input"
            data-slot="local-input"
            placeholder="/path/to/subbox/*.hdf5 or /path/to/snapdirs/ (comma-separated paths also supported)"
            aria-label="Local snapshot directory or glob pattern"
          />
          <button type="button" class="ts-btn ts-btn-primary" data-cursor="pointer" data-action="load-local">Load Sequence</button>
        </div>

        <div class="ts-stage">
          <div class="ts-viewport-col">
            <div class="ts-canvas-frame">
              <canvas class="ts-main-canvas" data-slot="main-canvas" role="img" aria-label="Time-series evolution viewport" data-cursor="crosshair"></canvas>
              <div class="ts-viewport-skeleton" data-slot="viewport-skeleton">
                ${renderSkeletonCardStack({
                  label: 'Loading time-series evolution sequence',
                  cards: [
                    { titleWidth: 48, lineWidths: [86, 68] },
                    { titleWidth: 36, lineWidths: [74, 52], compact: true },
                  ],
                })}
              </div>
            </div>
            <div class="ts-readout-strip" data-slot="readout-strip">
              ${renderSkeletonLines({
                label: 'Loading epoch telemetry metrics',
                widths: [78],
                compact: true,
              })}
            </div>
          </div>

          <div class="ts-sparks-col">
            <div class="ts-spark-card">
              <div class="ts-spark-head">
                <span class="ts-spark-title">SFR &amp; log N(O VI)</span>
                <span class="ts-spark-vals" data-spark-vals="0"></span>
              </div>
              <div class="ts-spark-canvas-wrap" data-spark-wrap="0" data-cursor="ew-resize">
                <canvas class="ts-spark-canvas" data-spark-canvas="0" role="img" aria-label="SFR and log N O VI sparkline" data-cursor="crosshair"></canvas>
              </div>
            </div>

            <div class="ts-spark-card">
              <div class="ts-spark-head">
                <span class="ts-spark-title">Central <i>n</i><sub>e</sub> &amp; <i>T</i><sub>sl</sub></span>
                <span class="ts-spark-vals" data-spark-vals="1"></span>
              </div>
              <div class="ts-spark-canvas-wrap" data-spark-wrap="1" data-cursor="ew-resize">
                <canvas class="ts-spark-canvas" data-spark-canvas="1" role="img" aria-label="Central electron density and temperature sparkline" data-cursor="crosshair"></canvas>
              </div>
            </div>

            <div class="ts-spark-card">
              <div class="ts-spark-head">
                <span class="ts-spark-title">FRB DM &amp; Compton-y</span>
                <span class="ts-spark-vals" data-spark-vals="2"></span>
              </div>
              <div class="ts-spark-canvas-wrap" data-spark-wrap="2" data-cursor="ew-resize">
                <canvas class="ts-spark-canvas" data-spark-canvas="2" role="img" aria-label="FRB dispersion measure and Compton-y sparkline" data-cursor="crosshair"></canvas>
              </div>
            </div>
          </div>
        </div>

        <div class="ts-transport">
          <div class="ts-transport-row">
            <div class="ts-transport-left">
              <button type="button" class="ts-btn ts-btn-primary" data-cursor="pointer" data-action="play-pause" aria-pressed="false" data-tooltip="Play or Pause (Space)">
                Play
              </button>
              <button type="button" class="ts-btn" data-cursor="pointer" data-action="step-back" data-tooltip="Step Backward">Prev</button>
              <button type="button" class="ts-btn" data-cursor="pointer" data-action="step-fwd" data-tooltip="Step Forward">Next</button>
              <button type="button" class="ts-btn" data-cursor="pointer" data-action="toggle-mode" data-tooltip="Toggle Loop or Boomerang playback">
                Mode: Loop
              </button>
              <select class="ts-select" data-cursor="pointer" data-slot="fps-select" aria-label="Playback FPS">
                <option value="6">6 fps</option>
                <option value="12" selected>12 fps</option>
                <option value="24">24 fps</option>
                <option value="30">30 fps</option>
              </select>
              <button type="button" class="ts-btn" data-cursor="pointer" data-action="toggle-smooth" aria-pressed="true" data-tooltip="4x temporal subframe interpolation">
                4x Subframes: On
              </button>
            </div>
            <div class="ts-transport-right">
              <span class="ts-time-readout" data-slot="time-readout">z = 2.00, t_lb = 10.51 Gyr, t = 0.00 / 7.00</span>
            </div>
          </div>

          <div class="ts-scrubber-wrap">
            <input
              type="range"
              class="ts-scrubber"
              data-cursor="pointer"
              data-slot="scrubber"
              min="0"
              max="7"
              step="0.05"
              value="0"
              aria-label="Cosmic Time and Redshift Scrubber"
            />
            <div class="ts-epoch-ticks" data-slot="epoch-ticks">
              ${renderSkeletonLines({
                label: 'Loading evolution epoch timeline',
                widths: [92],
                compact: true,
              })}
            </div>
          </div>
        </div>
      </div>
    `;

    this.presetSelect = this.el.querySelector<HTMLSelectElement>('[data-slot="preset-select"]');
    this.localDrawer = this.el.querySelector<HTMLElement>('[data-slot="local-drawer"]');
    this.localInput = this.el.querySelector<HTMLInputElement>('[data-slot="local-input"]');
    this.statusPill = this.el.querySelector<HTMLElement>('[data-slot="status-pill"]');
    this.lockedBadge = this.el.querySelector<HTMLElement>('[data-slot="locked-badge"]');
    this.exportStatusEl = this.el.querySelector<HTMLElement>('[data-slot="export-status"]');
    this.mainCanvas = this.el.querySelector<HTMLCanvasElement>('[data-slot="main-canvas"]');
    this.viewportSkeleton = this.el.querySelector<HTMLElement>('[data-slot="viewport-skeleton"]');
    this.readoutStrip = this.el.querySelector<HTMLElement>('[data-slot="readout-strip"]');
    this.sparkCanvases = [0, 1, 2].map(
      (i) => this.el.querySelector<HTMLCanvasElement>(`[data-spark-canvas="${i}"]`),
    );
    this.sparkValSlots = [0, 1, 2].map(
      (i) => this.el.querySelector<HTMLElement>(`[data-spark-vals="${i}"]`),
    );
    this.playBtn = this.el.querySelector<HTMLButtonElement>('[data-action="play-pause"]');
    this.modeBtn = this.el.querySelector<HTMLButtonElement>('[data-action="toggle-mode"]');
    this.smoothBtn = this.el.querySelector<HTMLButtonElement>('[data-action="toggle-smooth"]');
    this.orbitBtn = this.el.querySelector<HTMLButtonElement>('[data-action="toggle-orbit"]');
    this.fpsSelect = this.el.querySelector<HTMLSelectElement>('[data-slot="fps-select"]');
    this.timeReadout = this.el.querySelector<HTMLElement>('[data-slot="time-readout"]');
    this.scrubber = this.el.querySelector<HTMLInputElement>('[data-slot="scrubber"]');
    this.ticksWrap = this.el.querySelector<HTMLElement>('[data-slot="epoch-ticks"]');
  }

  private bindEvents(): void {
    const signal = this.listenerAbort.signal;

    this.el.querySelector('[data-action="close"]')?.addEventListener(
      'click',
      () => this.close(),
      { signal },
    );

    this.presetSelect?.addEventListener(
      'change',
      () => {
        if (this.destroyed || !this.presetSelect) return;
        const rawVal = this.presetSelect.value;
        if (!VALID_TS_PRESETS.has(rawVal)) {
          this.presetSelect.value = this.preset;
          return;
        }
        const val = rawVal as TimeSeriesPresetId;
        this.preset = val;
        const isLocal = val === 'local';
        this.localDrawer?.classList.toggle('open', isLocal);
        this.localDrawer?.setAttribute('aria-hidden', isLocal ? 'false' : 'true');
        if (!isLocal) {
          if (this.focusRafId !== null && typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(this.focusRafId);
            this.focusRafId = null;
          }
          this.stopPlayback();
          // Default to Face-on for cluster merger shock so twin bow shocks shine immediately
          if (val === 'cluster_merger_shock') {
            this.view = 'face';
            this.syncViewButtons();
          } else if (val === 'evolving_cgm_outflow') {
            this.view = 'edge';
            this.syncViewButtons();
          }
          this.tFloat = 0;
          void this.openSequence();
        } else if (typeof requestAnimationFrame === 'function') {
          if (this.focusRafId !== null) cancelAnimationFrame(this.focusRafId);
          this.focusRafId = requestAnimationFrame(() => {
            this.focusRafId = null;
            if (!this.destroyed && this.openState && this.preset === 'local') {
              this.localInput?.focus();
            }
          });
        } else {
          this.localInput?.focus();
        }
      },
      { signal },
    );

    this.el.querySelector('[data-action="load-local"]')?.addEventListener(
      'click',
      () => {
        if (this.destroyed || !this.localInput) return;
        const raw = this.localInput.value.trim();
        if (!raw) {
          this.options.onNotify?.('Enter a snapshot directory or glob pattern');
          return;
        }
        this.stopPlayback();
        this.tFloat = 0;
        if (raw.includes(',')) {
          const paths = raw
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);
          if (paths.length === 0) {
            this.options.onNotify?.('Enter a snapshot directory or glob pattern');
            return;
          }
          void this.openSequence({ paths });
        } else {
          void this.openSequence({ dir_glob: raw });
        }
      },
      { signal },
    );

    this.el.querySelectorAll<HTMLButtonElement>('[data-field]').forEach((btn) => {
      btn.addEventListener(
        'click',
        () => {
          if (this.destroyed) return;
          const rawField = btn.dataset.field ?? '';
          if (!VALID_TS_FIELDS.has(rawField)) return;
          const f = rawField as TimeSeriesFieldId;
          if (f === this.field) return;
          uisfx.play('click');
          this.field = f;
          this.syncFieldButtons();
          void this.fetchFrame(this.tFloat);
        },
        { signal },
      );
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-view]').forEach((btn) => {
      btn.addEventListener(
        'click',
        () => {
          if (this.destroyed) return;
          const rawView = btn.dataset.view ?? '';
          if (!VALID_TS_VIEWS.has(rawView)) return;
          const v = rawView as TimeSeriesViewId;
          if (v === this.view) return;
          uisfx.play('click');
          this.view = v;
          this.syncViewButtons();
          void this.fetchFrame(this.tFloat);
        },
        { signal },
      );
    });

    this.playBtn?.addEventListener(
      'click',
      () => {
        if (this.destroyed) return;
        uisfx.play('click');
        this.togglePlayback();
      },
      { signal },
    );

    this.el.querySelector('[data-action="step-back"]')?.addEventListener(
      'click',
      () => {
        if (this.destroyed) return;
        uisfx.play('click');
        this.stopPlayback();
        const step = this.smoothSubframes ? 0.25 : 1.0;
        this.setTFloat(this.tFloat - step);
      },
      { signal },
    );

    this.el.querySelector('[data-action="step-fwd"]')?.addEventListener(
      'click',
      () => {
        if (this.destroyed) return;
        uisfx.play('click');
        this.stopPlayback();
        const step = this.smoothSubframes ? 0.25 : 1.0;
        this.setTFloat(this.tFloat + step);
      },
      { signal },
    );

    this.modeBtn?.addEventListener(
      'click',
      () => {
        if (this.destroyed || !this.modeBtn) return;
        uisfx.play('click');
        this.playbackMode = this.playbackMode === 'loop' ? 'boomerang' : 'loop';
        this.modeBtn.textContent =
          this.playbackMode === 'loop' ? 'Mode: Loop' : 'Mode: Boomerang';
      },
      { signal },
    );

    this.smoothBtn?.addEventListener(
      'click',
      () => {
        if (this.destroyed || !this.smoothBtn) return;
        uisfx.play('click');
        this.smoothSubframes = !this.smoothSubframes;
        this.smoothBtn.setAttribute('aria-pressed', String(this.smoothSubframes));
        this.smoothBtn.textContent = this.smoothSubframes ? '4x Subframes: On' : '4x Subframes: Off';
        if (this.scrubber) this.scrubber.step = this.smoothSubframes ? '0.05' : '1';
      },
      { signal },
    );

    this.orbitBtn?.addEventListener(
      'click',
      () => {
        if (this.destroyed || !this.orbitBtn) return;
        uisfx.play('click');
        this.showOrbitHud = !this.showOrbitHud;
        this.orbitBtn.setAttribute('aria-pressed', String(this.showOrbitHud));
        this.orbitBtn.textContent = this.showOrbitHud ? 'Orbit HUD: On' : 'Orbit HUD: Off';
        this.redrawMainViewport();
      },
      { signal },
    );

    this.fpsSelect?.addEventListener(
      'change',
      () => {
        if (this.destroyed || !this.fpsSelect) return;
        const parsed = Number(this.fpsSelect.value);
        if (Number.isFinite(parsed) && parsed > 0) {
          this.fps = Math.max(1, Math.min(60, Math.round(parsed)));
          if (this.playing) {
            this.stopPlayback();
            this.startPlayback();
          }
        } else {
          this.fpsSelect.value = String(this.fps);
        }
      },
      { signal },
    );

    this.scrubber?.addEventListener(
      'input',
      () => {
        if (this.destroyed || !this.scrubber) return;
        this.stopPlayback();
        const val = Number(this.scrubber.value);
        if (Number.isFinite(val)) {
          this.setTFloat(val);
        }
      },
      { signal },
    );

    this.el.querySelector('[data-action="export-webm"]')?.addEventListener(
      'click',
      () => {
        void this.exportWebM();
      },
      { signal },
    );
    this.el.querySelector('[data-action="export-gif"]')?.addEventListener(
      'click',
      () => {
        void this.exportAnimatedGif();
      },
      { signal },
    );
    this.el.querySelector('[data-action="export-pngs"]')?.addEventListener(
      'click',
      () => {
        void this.exportPngFrames();
      },
      { signal },
    );

    // Delegated epoch-tick click handler avoids re-binding listeners on every manifest load
    this.ticksWrap?.addEventListener(
      'click',
      (e) => {
        if (this.destroyed) return;
        const target = e.target;
        if (!(target instanceof Element)) return;
        const btn = target.closest<HTMLButtonElement>('[data-epoch-idx]');
        if (!btn) return;
        uisfx.play('click');
        this.stopPlayback();
        const idx = Number(btn.dataset.epochIdx);
        if (Number.isFinite(idx)) this.setTFloat(idx);
      },
      { signal },
    );

    // Click/drag directly on any sparkline to scrub cosmic time
    this.el.querySelectorAll<HTMLElement>('[data-spark-wrap]').forEach((wrap) => {
      let dragging = false;
      const stopDrag = () => {
        dragging = false;
      };
      const scrubFromPointer = (clientX: number) => {
        if (this.destroyed || !this.openState || !Number.isFinite(clientX)) return;
        const maxT = this.maxT();
        if (maxT <= 0) return;
        const rect = wrap.getBoundingClientRect();
        if (!Number.isFinite(rect.width) || rect.width <= 0) return;
        const padL = 42;
        const padR = 42;
        const plotW = Math.max(10, rect.width - padL - padR);
        const frac = Math.max(0, Math.min(1, (clientX - rect.left - padL) / plotW));
        this.stopPlayback();
        this.setTFloat(frac * maxT);
      };
      wrap.addEventListener(
        'pointerdown',
        (e) => {
          if (this.destroyed) return;
          dragging = true;
          try {
            wrap.setPointerCapture?.(e.pointerId);
          } catch {
            // Ignore synthetic pointers without active pointer capture
          }
          scrubFromPointer(e.clientX);
        },
        { signal },
      );
      wrap.addEventListener(
        'pointermove',
        (e) => {
          if (dragging) scrubFromPointer(e.clientX);
        },
        { signal },
      );
      wrap.addEventListener('pointerup', stopDrag, { signal });
      wrap.addEventListener('pointercancel', stopDrag, { signal });
      wrap.addEventListener('lostpointercapture', stopDrag, { signal });
    });

    const stage = this.el.querySelector('.ts-stage');
    if (stage && typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        this.mainCanvasCssW = 0;
        this.mainCanvasCssH = 0;
        if (!this.destroyed && this.openState) this.redrawAll();
      });
      this.resizeObserver.observe(stage);
    }
  }

  private maxT(): number {
    const epochs = this.manifest?.sequence?.epochs;
    const n = Array.isArray(epochs) ? epochs.length : 8;
    return Math.max(0, n - 1);
  }

  private syncFieldButtons(): void {
    this.el.querySelectorAll<HTMLButtonElement>('[data-field]').forEach((b) => {
      const active = b.dataset.field === this.field;
      b.classList.toggle('active', active);
      b.setAttribute('aria-pressed', String(active));
    });
  }

  private syncViewButtons(): void {
    this.el.querySelectorAll<HTMLButtonElement>('[data-view]').forEach((b) => {
      const active = b.dataset.view === this.view;
      b.classList.toggle('active', active);
      b.setAttribute('aria-pressed', String(active));
    });
  }

  private togglePlayback(): void {
    if (this.playing) {
      this.stopPlayback();
    } else {
      this.startPlayback();
    }
  }

  private startPlayback(): void {
    if (this.playing || !this.manifest || this.destroyed || !this.openState) return;
    const maxT = this.maxT();
    if (maxT <= 0) return;
    this.playing = true;
    if (this.playBtn) {
      this.playBtn.textContent = 'Pause';
      this.playBtn.setAttribute('aria-pressed', 'true');
    }
    const safeFps = Number.isFinite(this.fps) && this.fps > 0 ? Math.min(60, this.fps) : 12;
    const intervalMs = Math.max(25, Math.round(1000 / safeFps));
    const step = this.smoothSubframes ? 0.25 : 1.0;

    const tick = () => {
      if (!this.playing || this.destroyed || !this.openState) return;
      const curMaxT = this.maxT();
      if (curMaxT <= 0) {
        this.stopPlayback();
        return;
      }
      let next = this.tFloat + step * this.playDirection;
      if (this.playbackMode === 'loop') {
        if (next > curMaxT + 1e-6) next = 0;
        if (next < 0) next = curMaxT;
      } else {
        if (next >= curMaxT) {
          next = curMaxT;
          this.playDirection = -1;
        } else if (next <= 0) {
          next = 0;
          this.playDirection = 1;
        }
      }
      this.setTFloat(Number(next.toFixed(3)));
      this.playTimer = window.setTimeout(tick, intervalMs);
    };
    this.playTimer = window.setTimeout(tick, intervalMs);
  }

  private stopPlayback(): void {
    this.playing = false;
    if (this.playBtn) {
      this.playBtn.textContent = 'Play';
      this.playBtn.setAttribute('aria-pressed', 'false');
    }
    if (this.playTimer !== null) {
      window.clearTimeout(this.playTimer);
      this.playTimer = null;
    }
  }

  private setTFloat(raw: number): void {
    if (this.destroyed || !Number.isFinite(raw)) return;
    const maxT = this.maxT();
    this.tFloat = Math.max(0, Math.min(maxT, raw));
    if (this.scrubber) this.scrubber.value = String(this.tFloat);
    this.updateEpochTickHighlight();
    this.redrawSparklines();
    void this.fetchFrame(this.tFloat);
  }

  private async openSequence(localOpts?: { paths?: string[]; dir_glob?: string }): Promise<void> {
    if (this.destroyed || !this.openState) return;
    if (this.preset === 'local' && !localOpts) return; // no files named yet, and no demo asked for
    if (this.statusPill) this.statusPill.textContent = 'Building sequence...';
    if (!this.activeFrame && this.viewportSkeleton) {
      this.viewportSkeleton.hidden = false;
    }
    const body: Record<string, unknown> = {
      field: this.field,
      view: this.view,
      grid_size: 96,
      max_cached_frames: 12,
      recenter_mpb: true,
    };
    if (localOpts?.paths) {
      body.paths = localOpts.paths;
    } else if (localOpts?.dir_glob) {
      body.dir_glob = localOpts.dir_glob;
    } else {
      body.demo_preset = this.preset;
    }

    this.openAbort?.abort();
    const controller = new AbortController();
    this.openAbort = controller;
    const seq = ++this.openRequestSeq;

    try {
      const resp = await fetch(`${API_BASE}/api/timeseries/open`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify(body),
      });
      if (this.destroyed || seq !== this.openRequestSeq || controller.signal.aborted) return;
      const json = (await resp.json().catch(() => null)) as
        | (TimeSeriesManifestResponse & { error?: unknown })
        | null;
      if (this.destroyed || seq !== this.openRequestSeq || controller.signal.aborted) return;
      const errField =
        isPlainObject(json) && typeof json.error === 'string' && json.error.trim()
          ? json.error.trim()
          : null;
      if (!resp.ok || errField) {
        throw new Error(errField ?? `HTTP ${resp.status}`);
      }
      if (!isPlainObject(json) || !isPlainObject(json.sequence) || !Array.isArray(json.sequence.epochs)) {
        throw new Error('Malformed time-series manifest');
      }
      this.manifest = json;
      const maxT = Math.max(0, json.sequence.epochs.length - 1);
      if (this.scrubber) this.scrubber.max = String(maxT);
      this.tFloat = Number.isFinite(this.tFloat) ? Math.max(0, Math.min(this.tFloat, maxT)) : 0;
      if (this.scrubber) this.scrubber.value = String(this.tFloat);
      this.renderEpochTicks();
      this.updateHeaderMeta(
        json.locked_joint_bounds,
        json.active_field_units,
        json.cached_frames,
        json.max_cached_frames,
      );
      await this.fetchFrame(this.tFloat);
    } catch (err) {
      if (
        this.destroyed ||
        seq !== this.openRequestSeq ||
        controller.signal.aborted ||
        TimeSeriesStudioModal.isAbortError(err)
      ) {
        return;
      }
      const msg = sanitizeTsError(err instanceof Error ? err.message : String(err));
      if (!this.activeFrame) {
        if (this.viewportSkeleton) this.viewportSkeleton.hidden = true;
        if (this.readoutStrip) {
          this.readoutStrip.innerHTML =
            '<span class="ts-readout-item">Sequence telemetry unavailable.</span>';
        }
      }
      if (!this.manifest && this.ticksWrap) {
        this.ticksWrap.innerHTML = '';
      }
      if (this.statusPill) this.statusPill.textContent = `Error: ${msg}`;
      this.options.onNotify?.('Failed to open time-series sequence', msg);
    } finally {
      if (this.openAbort === controller) {
        this.openAbort = null;
      }
    }
  }

  private async fetchFrame(tVal: number): Promise<TimeSeriesFrameResponse | null> {
    if (this.destroyed || !Number.isFinite(tVal)) return null;
    this.frameAbort?.abort();
    const controller = new AbortController();
    this.frameAbort = controller;
    const seq = ++this.frameRequestSeq;
    try {
      const resp = await fetch(`${API_BASE}/api/timeseries/frame`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          t_float: tVal,
          field: this.field,
          view: this.view,
          include_slice: false,
        }),
      });
      if (this.destroyed || seq !== this.frameRequestSeq || controller.signal.aborted) return null;
      const json = (await resp.json().catch(() => null)) as
        | (TimeSeriesFrameResponse & { error?: unknown })
        | null;
      if (this.destroyed || seq !== this.frameRequestSeq || controller.signal.aborted) return null;
      const errField =
        isPlainObject(json) && typeof json.error === 'string' && json.error.trim()
          ? json.error.trim()
          : null;
      if (!resp.ok || errField) {
        throw new Error(errField ?? `HTTP ${resp.status}`);
      }
      if (!isPlainObject(json)) {
        throw new Error('Malformed epoch frame response');
      }
      this.activeFrame = json;
      if (this.viewportSkeleton) this.viewportSkeleton.hidden = true;
      this.updateHeaderMeta(
        json.locked_joint_bounds,
        json.field_units,
        json.cached_frames,
        json.max_cached_frames,
      );
      this.updateReadouts(json);
      this.redrawAll();
      return json;
    } catch (err) {
      if (
        this.destroyed ||
        seq !== this.frameRequestSeq ||
        controller.signal.aborted ||
        TimeSeriesStudioModal.isAbortError(err)
      ) {
        return null;
      }
      const msg = sanitizeTsError(err instanceof Error ? err.message : String(err));
      if (!this.activeFrame) {
        if (this.viewportSkeleton) this.viewportSkeleton.hidden = true;
        if (this.readoutStrip) {
          this.readoutStrip.innerHTML =
            '<span class="ts-readout-item">Epoch telemetry unavailable.</span>';
        }
      }
      if (this.statusPill) this.statusPill.textContent = `Frame error: ${msg}`;
      return null;
    } finally {
      if (this.frameAbort === controller) {
        this.frameAbort = null;
      }
    }
  }

  private updateHeaderMeta(
    bounds: [number, number],
    units: string,
    cached: number,
    maxCached: number,
  ): void {
    const epochs = this.manifest?.sequence?.epochs;
    const nEpochs = Array.isArray(epochs) ? epochs.length : 0;
    const safeCached = Number.isFinite(cached) ? Math.max(0, Math.round(cached)) : 0;
    const safeMaxCached = Number.isFinite(maxCached) ? Math.max(0, Math.round(maxCached)) : 0;
    if (this.statusPill) {
      this.statusPill.textContent = `${nEpochs} epochs, Cache ${safeCached}/${safeMaxCached}, MPB Locked`;
    }
    if (this.lockedBadge) {
      const b0 = Array.isArray(bounds) ? fmtFiniteFixed(bounds[0], 2) : 'N/A';
      const b1 = Array.isArray(bounds) ? fmtFiniteFixed(bounds[1], 2) : 'N/A';
      this.lockedBadge.textContent = `Locked [${b0}, ${b1}] ${formatTimeSeriesFieldUnits(units)}`;
    }
  }

  private updateReadouts(frame: TimeSeriesFrameResponse): void {
    const maxT = this.maxT();
    if (this.timeReadout) {
      this.timeReadout.textContent = `z = ${fmtFiniteFixed(frame.redshift, 2)}, t_lb = ${fmtFiniteFixed(frame.lookback_gyr, 2)} Gyr, t = ${fmtFiniteFixed(frame.t_float, 2)} / ${maxT.toFixed(2)}`;
    }

    const m = isPlainObject(frame.metrics) ? frame.metrics : null;
    if (!this.readoutStrip) return;
    if (!m) {
      this.readoutStrip.innerHTML =
        '<span class="ts-readout-item">Epoch telemetry unavailable.</span>';
      return;
    }
    this.readoutStrip.innerHTML = `
      <span class="ts-readout-item"><span>log M*</span><b>${fmtFiniteFixed(m.log_mstar, 2)}</b></span>
      <span class="ts-readout-sep"></span>
      <span class="ts-readout-item"><span>SFR</span><b>${fmtCompact(m.sfr_msun_yr, 1)}</b></span>
      <span class="ts-readout-sep"></span>
      <span class="ts-readout-item"><span>log N(OVI)</span><b>${fmtFiniteFixed(m.log_n_ovi, 2)}</b></span>
      <span class="ts-readout-sep"></span>
      <span class="ts-readout-item"><span><i>T</i><sub>sl</sub></span><b>${fmtCompact(m.t_sl_kev, 2)} keV</b></span>
      <span class="ts-readout-sep"></span>
      <span class="ts-readout-item"><span><i>K</i><sub>0</sub></span><b>${fmtCompact(m.k0_kev_cm2, 1)}</b></span>
      <span class="ts-readout-sep"></span>
      <span class="ts-readout-item"><span>DM</span><b>${fmtCompact(m.frb_dm_pc_cm3, 0)}</b></span>
    `;
  }

  private renderEpochTicks(): void {
    if (!this.ticksWrap) return;
    const rawEpochs = this.manifest?.sequence?.epochs;
    const epochs = (Array.isArray(rawEpochs) ? rawEpochs : []).filter(
      (ep): ep is EpochDescriptor => isPlainObject(ep),
    );
    this.ticksWrap.innerHTML = epochs
      .map((ep) => {
        const idx = Number.isFinite(ep.epoch_idx) ? String(ep.epoch_idx) : '0';
        const snap = Number.isFinite(ep.snap_num) ? String(ep.snap_num) : '0';
        return `
          <button type="button" class="ts-epoch-tick" data-cursor="pointer" data-epoch-idx="${escapeHtml(idx)}" data-tooltip="Jump to Snap ${escapeHtml(snap)}">
            <span>z=${fmtFiniteFixed(ep.redshift, 2)}</span>
            <span class="ts-tick-sub">${fmtFiniteFixed(ep.lookback_gyr, 1)} Gyr</span>
          </button>
        `;
      })
      .join('');
    this.updateEpochTickHighlight();
  }

  private updateEpochTickHighlight(): void {
    if (!this.ticksWrap) return;
    const nearest = Math.round(this.tFloat);
    this.ticksWrap.querySelectorAll<HTMLButtonElement>('[data-epoch-idx]').forEach((btn) => {
      const active = Number(btn.dataset.epochIdx) === nearest;
      btn.classList.toggle('active', active);
      if (active) {
        btn.setAttribute('aria-current', 'step');
      } else {
        btn.removeAttribute('aria-current');
      }
    });
  }

  private redrawAll(): void {
    if (this.destroyed) return;
    this.redrawMainViewport();
    this.redrawSparklines();
  }

  private renderFrameToCanvas(
    canvas: HTMLCanvasElement,
    frame: TimeSeriesFrameResponse,
    targetW?: number,
    targetH?: number,
    dprOverride?: number,
  ): void {
    if (!canvas || !frame) return;
    const rawDpr = dprOverride ?? (targetW ? 1 : (window.devicePixelRatio || 1));
    const dpr = Number.isFinite(rawDpr) && rawDpr > 0 ? Math.min(2, rawDpr) : 1;
    let cssW: number;
    let cssH: number;
    if (targetW !== undefined && targetH !== undefined) {
      cssW = Number.isFinite(targetW) && targetW > 0 ? targetW : 320;
      cssH = Number.isFinite(targetH) && targetH > 0 ? targetH : 240;
    } else if (canvas === this.mainCanvas && this.mainCanvasCssW > 0 && this.mainCanvasCssH > 0) {
      cssW = targetW ?? this.mainCanvasCssW;
      cssH = targetH ?? this.mainCanvasCssH;
    } else {
      const rect = canvas.getBoundingClientRect();
      const measuredW = Math.max(320, Math.round(Number.isFinite(rect.width) ? rect.width : 320));
      const measuredH = Math.max(240, Math.round(Number.isFinite(rect.height) ? rect.height : 240));
      if (canvas === this.mainCanvas && rect.width > 0 && rect.height > 0) {
        this.mainCanvasCssW = measuredW;
        this.mainCanvasCssH = measuredH;
      }
      cssW = targetW ?? measuredW;
      cssH = targetH ?? measuredH;
    }
    const pxW = Math.round(cssW * dpr);
    const pxH = Math.round(cssH * dpr);
    if (canvas.width !== pxW || canvas.height !== pxH) {
      canvas.width = pxW;
      canvas.height = pxH;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#070910';
    ctx.fillRect(0, 0, cssW, cssH);

    // Reserve right strip for crisp vertical colorbar
    const cbMargin = 64;
    const availW = Math.max(120, cssW - cbMargin);
    const plotSide = Math.min(availW - 14, cssH - 16);
    if (!Number.isFinite(plotSide) || plotSide <= 0) {
      ctx.restore();
      return;
    }
    const plotX = Math.round((availW - plotSide) * 0.5);
    const plotY = Math.round((cssH - plotSide) * 0.5);

    if (!this.offscreenCanvas || !this.offscreenCtx) {
      ctx.restore();
      return;
    }
    const n = frame.size;
    if (!Number.isInteger(n) || n <= 0 || n > 2048) {
      ctx.restore();
      return;
    }
    if (this.offscreenCanvas.width !== n || this.offscreenCanvas.height !== n) {
      this.offscreenCanvas.width = n;
      this.offscreenCanvas.height = n;
      this.offscreenImageData = null;
    }
    if (
      !this.offscreenImageData ||
      this.offscreenImageData.width !== n ||
      this.offscreenImageData.height !== n
    ) {
      this.offscreenImageData = this.offscreenCtx.createImageData(n, n);
    }
    const imgData = this.offscreenImageData;
    const cmap = getFieldCmap(this.field, store.get().colorblindSafe);
    // Precomputed 256-entry LUT with perceptual gamma (0.88) baked in — zero per-pixel Math.pow or tuple allocations
    const lut = getCachedRgbLut256(
      TS_CMAP_LUT_CACHE,
      cmap,
      (t) => sampleRgb(cmap, t),
      TS_PERCEPTUAL_GAMMA,
    );
    const rawBounds = Array.isArray(frame.locked_joint_bounds) ? frame.locked_joint_bounds : [0, 1];
    const lo = Number.isFinite(rawBounds[0]) ? rawBounds[0] : 0;
    const hi = Number.isFinite(rawBounds[1]) && rawBounds[1] > lo ? rawBounds[1] : lo + 1;
    const invSpan = 1 / Math.max(1e-5, hi - lo);
    const vals = frame.values && typeof frame.values.length === 'number' ? frame.values : [];
    const valsLen = vals.length;
    const data = imgData.data;
    const total = n * n;

    for (let i = 0; i < total; i++) {
      const v = i < valsLen ? vals[i] : Number.NaN;
      let lutIdx = 0;
      if (Number.isFinite(v)) {
        const norm = (v - lo) * invSpan;
        lutIdx = norm <= 0 ? 0 : norm >= 1 ? 255 : (norm * 255 + 0.5) | 0;
      }
      const l = lutIdx * 3;
      const o = i * 4;
      data[o] = lut[l];
      data[o + 1] = lut[l + 1];
      data[o + 2] = lut[l + 2];
      data[o + 3] = 255;
    }
    this.offscreenCtx.putImageData(imgData, 0, 0);

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(this.offscreenCanvas, plotX, plotY, plotSide, plotSide);

    // Subtle viewport border
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.lineWidth = 1;
    ctx.strokeRect(plotX + 0.5, plotY + 0.5, plotSide - 1, plotSide - 1);

    // Burned-in Top-Left HUD (Sequence title, z, t_lb, optional orbit angle)
    const maxT = this.maxT();
    const orbitDeg = maxT > 0 && Number.isFinite(frame.t_float) ? (frame.t_float / maxT) * 180.0 : 0;
    const hudLines = [
      `${String(frame.field_label ?? '')} (${frame.view === 'edge' ? 'Edge-on' : 'Face-on'})`,
      `z = ${fmtFiniteFixed(frame.redshift, 2)}   t_lb = ${fmtFiniteFixed(frame.lookback_gyr, 2)} Gyr`,
    ];
    if (this.showOrbitHud) {
      hudLines.push(`Snap ${fmtFiniteFixed(frame.snap_num_interp, 1)}   Orbit ${fmtFiniteFixed(orbitDeg, 0)} deg`);
    } else {
      hudLines.push(`Snap ${fmtFiniteFixed(frame.snap_num_interp, 1)}   Frame ${fmtFiniteFixed(frame.t_float, 2)}/${maxT.toFixed(1)}`);
    }

    const hudPadX = 9;
    const hudPadY = 7;
    const lineH = 14;
    const hudBoxW = 248;
    const hudBoxH = hudPadY * 2 + hudLines.length * lineH;
    ctx.fillStyle = 'rgba(8, 11, 18, 0.72)';
    ctx.fillRect(plotX + 8, plotY + 8, hudBoxW, hudBoxH);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.strokeRect(plotX + 8.5, plotY + 8.5, hudBoxW - 1, hudBoxH - 1);

    ctx.textBaseline = 'top';
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.fillStyle = '#f8fafc';
    ctx.fillText(hudLines[0], plotX + 8 + hudPadX, plotY + 8 + hudPadY);
    ctx.font = `600 11px ${UI_MONO}`;
    ctx.fillStyle = '#f6c86a';
    ctx.fillText(hudLines[1], plotX + 8 + hudPadX, plotY + 8 + hudPadY + lineH);
    ctx.font = `500 10px ${UI_MONO}`;
    ctx.fillStyle = 'rgba(226, 232, 240, 0.85)';
    ctx.fillText(hudLines[2], plotX + 8 + hudPadX, plotY + 8 + hudPadY + lineH * 2);

    // Burned-in Bottom-Left physical kpc scale bar
    const scaleBar = computeScaleBarLayout(frame.half_extent_kpc, frame.scale_bar_kpc, plotSide);
    if (scaleBar) {
      const { barPx, label } = scaleBar;
      const barX = plotX + 14;
      const barY = plotY + plotSide - 18;
      ctx.fillStyle = 'rgba(8, 11, 18, 0.65)';
      ctx.fillRect(barX - 6, barY - 16, barPx + 12, 24);
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(barX, barY);
      ctx.lineTo(barX + barPx, barY);
      ctx.moveTo(barX, barY - 3);
      ctx.lineTo(barX, barY + 3);
      ctx.moveTo(barX + barPx, barY - 3);
      ctx.lineTo(barX + barPx, barY + 3);
      ctx.stroke();
      ctx.font = `600 10px ${UI_MONO}`;
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.fillText(label, barX + barPx * 0.5, barY - 4);
      ctx.textAlign = 'left';
    }

    // Burned-in Right Locked Global Colorbar
    const cbX = plotX + plotSide + 12;
    const cbW = 12;
    const cbY = plotY + 24;
    const cbH = Math.max(80, plotSide - 42);
    for (let y = 0; y < cbH; y++) {
      const frac = 1 - y / Math.max(1, cbH - 1);
      const [r, g, b] = sampleRgb(cmap, Math.pow(frac, 0.88));
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(cbX, cbY + y, cbW, 1.5);
    }
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
    ctx.lineWidth = 1;
    ctx.strokeRect(cbX + 0.5, cbY + 0.5, cbW - 1, cbH - 1);

    ctx.font = `500 9.5px ${UI_MONO}`;
    ctx.fillStyle = '#cbd5e1';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const ticks = 4;
    for (let k = 0; k <= ticks; k++) {
      const f = k / ticks;
      const val = hi - f * (hi - lo);
      const ty = cbY + f * cbH;
      ctx.fillText(val.toFixed(1), cbX + cbW + 5, ty);
    }
    ctx.font = `500 9px ${UI_SANS}`;
    ctx.fillStyle = 'rgba(203, 213, 225, 0.78)';
    ctx.textBaseline = 'bottom';
    ctx.fillText(formatTimeSeriesFieldUnits(frame.field_units), cbX - 2, cbY - 5);

    ctx.restore();
  }

  private redrawMainViewport(): void {
    if (!this.activeFrame || !this.mainCanvas) return;
    this.renderFrameToCanvas(this.mainCanvas, this.activeFrame);
  }

  private redrawSparklines(): void {
    const rawEpochs = this.manifest?.sequence?.metric_track?.epochs;
    const epochs = (Array.isArray(rawEpochs) ? rawEpochs : []).filter(
      (e): e is EpochMetrics => isPlainObject(e),
    );
    if (epochs.length === 0) return;

    const isLight = store.get().theme === 'light';
    const cvd = store.get().colorblindSafe;

    const specs: Array<{
      slot: number;
      aLabel: string;
      bLabel: string;
      aColor: string;
      bColor: string;
      aVals: number[];
      bVals: number[];
      aFmt: (v: number) => string;
      bFmt: (v: number) => string;
    }> = [
      {
        slot: 0,
        aLabel: 'SFR',
        bLabel: 'log N(OVI)',
        aColor: cvd ? '#e69f00' : '#f5b942',
        bColor: cvd ? '#0072b2' : '#38bdf8',
        aVals: epochs.map((e) => e.sfr_msun_yr),
        bVals: epochs.map((e) => e.log_n_ovi),
        aFmt: (v) => `${fmtCompact(v, 1)} M\u2609 yr\u207b\u00b9`,
        bFmt: (v) => fmtFiniteFixed(v, 2),
      },
      {
        slot: 1,
        aLabel: 'n_e,0',
        bLabel: 'T_sl',
        aColor: cvd ? '#009e73' : '#34d399',
        bColor: cvd ? '#d55e00' : '#fb7185',
        aVals: epochs.map((e) => e.central_ne_cm3),
        bVals: epochs.map((e) => e.t_sl_kev),
        aFmt: (v) => `${fmtCompact(v, 3)} cm⁻³`,
        bFmt: (v) => `${fmtCompact(v, 2)} keV`,
      },
      {
        slot: 2,
        aLabel: 'FRB DM',
        bLabel: 'Compton-y',
        aColor: cvd ? '#56b4e9' : '#a78bfa',
        bColor: cvd ? '#cc79a7' : '#fb923c',
        aVals: epochs.map((e) => e.frb_dm_pc_cm3),
        bVals: epochs.map((e) => e.compton_y),
        aFmt: (v) => `${fmtCompact(v, 0)} pc cm⁻³`,
        bFmt: (v) => fmtCompact(v, 2),
      },
    ];

    const n = epochs.length;
    const maxT = Math.max(1, n - 1);
    const tClamped = Math.max(0, Math.min(n - 1, this.tFloat));
    const lo = Math.min(n - 1, Math.floor(tClamped));
    const hi = Math.min(n - 1, lo + 1);
    const alpha = tClamped - lo;
    const safeLerp = (arr: number[]): number => {
      const v0 = arr[lo];
      const v1 = arr[hi];
      if (Number.isFinite(v0) && Number.isFinite(v1)) return (1 - alpha) * v0 + alpha * v1;
      if (Number.isFinite(v0)) return v0;
      if (Number.isFinite(v1)) return v1;
      return Number.NaN;
    };

    for (const sp of specs) {
      const aCur = safeLerp(sp.aVals);
      const bCur = safeLerp(sp.bVals);
      const slotEl = this.sparkValSlots[sp.slot];
      if (slotEl) {
        slotEl.innerHTML = `
          <span class="ts-spark-badge"><span class="ts-swatch" style="background:${sp.aColor}"></span><span>${formatMathHtml(sp.aLabel)} ${escapeHtml(sp.aFmt(aCur))}</span></span>
          <span class="ts-spark-badge"><span class="ts-swatch" style="background:${sp.bColor}"></span><span>${formatMathHtml(sp.bLabel)} ${escapeHtml(sp.bFmt(bCur))}</span></span>
        `;
      }

      const canvas = this.sparkCanvases[sp.slot];
      if (!canvas) continue;
      const rect = canvas.getBoundingClientRect();
      const rawDpr = window.devicePixelRatio || 1;
      const dpr = Number.isFinite(rawDpr) && rawDpr > 0 ? Math.min(2, rawDpr) : 1;
      const w = Math.max(200, Math.round(Number.isFinite(rect.width) ? rect.width : 200));
      const h = Math.max(68, Math.round(Number.isFinite(rect.height) ? rect.height : 68));
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) continue;

      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const padL = 42;
      const padR = 44;
      const padT = 8;
      const padB = 18;
      const pw = Math.max(20, w - padL - padR);
      const ph = Math.max(20, h - padT - padB);

      // Subtle plot grid
      ctx.strokeStyle = isLight ? 'rgba(17, 19, 24, 0.08)' : 'rgba(255, 255, 255, 0.07)';
      ctx.lineWidth = 1;
      for (let g = 0; g <= 2; g++) {
        const gy = padT + (g / 2) * ph;
        ctx.beginPath();
        ctx.moveTo(padL, gy);
        ctx.lineTo(padL + pw, gy);
        ctx.stroke();
      }

      const rangeOf = (arr: number[]): [number, number] => {
        let mn = Number.POSITIVE_INFINITY;
        let mx = Number.NEGATIVE_INFINITY;
        for (const v of arr) {
          if (!Number.isFinite(v)) continue;
          if (v < mn) mn = v;
          if (v > mx) mx = v;
        }
        if (!Number.isFinite(mn) || !Number.isFinite(mx)) return [0, 1];
        if (Math.abs(mx - mn) < 1e-12) {
          const pad = Math.abs(mn) * 0.15 + 1e-6;
          return [mn - pad, mx + pad];
        }
        const pad = (mx - mn) * 0.12;
        const loPadded = mn >= 0 ? Math.max(0, mn - pad) : mn - pad;
        return [loPadded, mx + pad];
      };

      const [aMin, aMax] = rangeOf(sp.aVals);
      const [bMin, bMax] = rangeOf(sp.bVals);

      const xFor = (tIdx: number) => padL + (tIdx / maxT) * pw;
      const yFor = (val: number, mn: number, mx: number) =>
        padT + (1 - (val - mn) / Math.max(1e-12, mx - mn)) * ph;

      const drawSeries = (arr: number[], mn: number, mx: number, color: string, fillAlpha: number) => {
        ctx.beginPath();
        let started = false;
        let firstX = padL;
        let lastX = padL;
        for (let i = 0; i < arr.length; i++) {
          const v = arr[i];
          if (!Number.isFinite(v)) {
            started = false;
            continue;
          }
          const x = xFor(i);
          const y = yFor(v, mn, mx);
          if (!started) {
            ctx.moveTo(x, y);
            started = true;
            if (fillAlpha > 0 && i === 0) firstX = x;
          } else {
            ctx.lineTo(x, y);
          }
          lastX = x;
        }
        ctx.strokeStyle = color;
        ctx.lineWidth = 2;
        ctx.stroke();

        // Subtle area fill under curve A when all points are contiguous finite values
        if (fillAlpha > 0 && started && arr.every((v) => Number.isFinite(v))) {
          ctx.lineTo(lastX, padT + ph);
          ctx.lineTo(firstX, padT + ph);
          ctx.closePath();
          ctx.fillStyle = color;
          ctx.globalAlpha = fillAlpha;
          ctx.fill();
          ctx.globalAlpha = 1;
        }
      };

      drawSeries(sp.aVals, aMin, aMax, sp.aColor, isLight ? 0.08 : 0.12);
      drawSeries(sp.bVals, bMin, bMax, sp.bColor, 0);

      // Axis min/max ticks
      ctx.font = `500 9px ${UI_MONO}`;
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'right';
      ctx.fillStyle = sp.aColor;
      ctx.fillText(fmtCompact(aMax, 1), padL - 5, padT + 2);
      ctx.fillText(fmtCompact(aMin, 1), padL - 5, padT + ph - 1);

      ctx.textAlign = 'left';
      ctx.fillStyle = sp.bColor;
      ctx.fillText(fmtCompact(bMax, 1), padL + pw + 5, padT + 2);
      ctx.fillText(fmtCompact(bMin, 1), padL + pw + 5, padT + ph - 1);

      // Cosmic-time X-axis labels
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillStyle = isLight ? '#4b5263' : '#94a3b8';
      ctx.fillText(`z=${fmtFiniteFixed(epochs[0].redshift, 1)}`, padL, padT + ph + 4);
      const midIdx = Math.floor(n / 2);
      ctx.fillText(`z=${fmtFiniteFixed(epochs[midIdx].redshift, 1)}`, xFor(midIdx), padT + ph + 4);
      ctx.fillText(`z=${fmtFiniteFixed(epochs[n - 1].redshift, 1)}`, padL + pw, padT + ph + 4);

      // Bold vertical playhead cursor in lockstep with cosmic-time scrubber
      const curX = xFor(tClamped);
      ctx.strokeStyle = isLight ? '#9a6700' : '#f6c86a';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(curX, padT - 2);
      ctx.lineTo(curX, padT + ph + 2);
      ctx.stroke();

      // Highlight dots on both curves at current fractional t_float
      const ay = Number.isFinite(aCur) ? yFor(aCur, aMin, aMax) : Number.NaN;
      const by = Number.isFinite(bCur) ? yFor(bCur, bMin, bMax) : Number.NaN;
      for (const [cy, col] of [
        [ay, sp.aColor],
        [by, sp.bColor],
      ] as const) {
        if (!Number.isFinite(cy)) continue;
        ctx.beginPath();
        ctx.arc(curX, cy, 3.8, 0, Math.PI * 2);
        ctx.fillStyle = col;
        ctx.fill();
        ctx.strokeStyle = isLight ? '#ffffff' : '#0b0e16';
        ctx.lineWidth = 1.4;
        ctx.stroke();
      }

      ctx.restore();
    }
  }

  private buildExportTimestamps(): number[] {
    const maxT = this.maxT();
    const step = this.smoothSubframes ? 0.25 : 1.0;
    const out: number[] = [];
    for (let t = 0; t <= maxT + 1e-6; t += step) {
      out.push(Number(Math.min(maxT, t).toFixed(3)));
    }
    return out;
  }

  private setExportBusy(busy: boolean, statusText = ''): void {
    this.exporting = busy;
    if (this.exportStatusEl) this.exportStatusEl.textContent = statusText;
    if (typeof this.el?.querySelectorAll === 'function') {
      this.el
        .querySelectorAll<HTMLButtonElement>(
          '[data-action="export-webm"], [data-action="export-gif"], [data-action="export-pngs"]',
        )
        .forEach((b) => {
          b.disabled = busy;
        });
    }
  }

  private async fetchAllExportFrames(
    timestamps: number[],
    outerController?: AbortController,
  ): Promise<TimeSeriesFrameResponse[]> {
    const controller = outerController ?? new AbortController();
    if (!outerController) {
      this.exportAbort?.abort();
      this.exportAbort = controller;
    }
    const frames: TimeSeriesFrameResponse[] = [];
    try {
      for (let i = 0; i < timestamps.length; i++) {
        throwIfModalExportAborted(this, controller.signal);
        if (this.exportStatusEl) {
          this.exportStatusEl.textContent = `Rendering ${i + 1}/${timestamps.length}...`;
        }
        const resp = await fetch(`${API_BASE}/api/timeseries/frame`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            t_float: timestamps[i],
            field: this.field,
            view: this.view,
            include_slice: false,
          }),
        });
        throwIfModalExportAborted(this, controller.signal);
        if (!resp.ok) throw new Error(`HTTP ${resp.status} at t=${timestamps[i]}`);
        const json = (await resp.json().catch(() => null)) as
          | (TimeSeriesFrameResponse & { error?: unknown })
          | null;
        throwIfModalExportAborted(this, controller.signal);
        const errField =
          isPlainObject(json) && typeof json.error === 'string' && json.error.trim()
            ? json.error.trim()
            : null;
        if (errField) throw new Error(errField);
        if (!isPlainObject(json)) {
          throw new Error(`Malformed frame response at t=${timestamps[i]}`);
        }
        frames.push(json);
      }
      return frames;
    } finally {
      if (!outerController && this.exportAbort === controller) {
        this.exportAbort = null;
      }
    }
  }

  /**
   * 1-Click Pure-TypeScript Animated GIF89a export with burned-in z, t_lb, kpc scale bar, and colorbar.
   */
  async exportAnimatedGif(): Promise<Uint8Array | null> {
    if (this.exporting || !this.manifest || this.destroyed || this.openState === false) return null;
    this.stopPlayback();
    this.setExportBusy(true, 'Preparing GIF89a...');
    this.exportAbort?.abort();
    const controller = new AbortController();
    this.exportAbort = controller;
    let scratch: HTMLCanvasElement | null = null;
    try {
      const timestamps = this.buildExportTimestamps();
      const frames = await this.fetchAllExportFrames(timestamps, controller);
      throwIfModalExportAborted(this, controller.signal);

      const exportW = 480;
      const exportH = 420;
      scratch = document.createElement('canvas');
      scratch.width = exportW;
      scratch.height = exportH;
      const sctx = scratch.getContext('2d');
      if (!sctx) throw new Error('2D canvas context unavailable');
      const fps = Number.isFinite(this.fps) && this.fps > 0 ? this.fps : 12;
      const delayMs = Math.max(20, Math.round(1000 / fps));

      const gifFrames: GifFrameInput[] = [];
      for (let i = 0; i < frames.length; i++) {
        throwIfModalExportAborted(this, controller.signal);
        if (this.exportStatusEl) {
          this.exportStatusEl.textContent = `Encoding GIF ${i + 1}/${frames.length}...`;
        }
        this.renderFrameToCanvas(scratch, frames[i], exportW, exportH);
        const rgba = sctx.getImageData(0, 0, exportW, exportH).data;
        gifFrames.push({ rgba, delayMs });
        frames[i] = undefined as unknown as TimeSeriesFrameResponse;
      }
      frames.length = 0;

      throwIfModalExportAborted(this, controller.signal);
      const bytes = encodeAnimatedGif89a(exportW, exportH, gifFrames);
      gifFrames.length = 0;
      throwIfModalExportAborted(this, controller.signal);

      const blob = new Blob([bytes.buffer as ArrayBuffer], { type: 'image/gif' });
      const fname = `halosight_evolution_${this.preset}_${this.field}_${this.view}.gif`;
      downloadBlob(fname, blob);
      uisfx.play('select');
      this.options.onNotify?.(
        'Exported Animated GIF89a',
        `${fname} (${timestamps.length} frames, ${(bytes.length / 1024).toFixed(1)} KB)`,
      );
      return bytes;
    } catch (err) {
      if (TimeSeriesStudioModal.isAbortError(err)) return null;
      const msg = sanitizeTsError(err instanceof Error ? err.message : String(err));
      this.options.onNotify?.('GIF export failed', msg);
      return null;
    } finally {
      if (scratch) {
        scratch.width = 0;
        scratch.height = 0;
        scratch = null;
      }
      if (this.exportAbort === controller) {
        this.exportAbort = null;
      }
      this.setExportBusy(false, '');
    }
  }

  /**
   * 1-Click WebM movie export using `canvas.captureStream` + `MediaRecorder`.
   */
  async exportWebM(): Promise<void> {
    if (this.exporting || !this.manifest || this.destroyed || this.openState === false) return;
    if (typeof MediaRecorder === 'undefined' || typeof this.mainCanvas?.captureStream !== 'function') {
      this.options.onNotify?.(
        'WebM MediaRecorder unavailable',
        'Use Export GIF or Export PNGs in this browser',
      );
      return;
    }
    this.stopPlayback();
    this.setExportBusy(true, 'Recording WebM...');
    this.exportAbort?.abort();
    const controller = new AbortController();
    this.exportAbort = controller;
    let stream: MediaStream | null = null;
    let recorder: MediaRecorder | null = null;
    let scratch: HTMLCanvasElement | null = null;
    try {
      const timestamps = this.buildExportTimestamps();
      const frames = await this.fetchAllExportFrames(timestamps, controller);
      throwIfModalExportAborted(this, controller.signal);

      const exportW = 640;
      const exportH = 540;
      scratch = document.createElement('canvas');
      scratch.width = exportW;
      scratch.height = exportH;

      const mimeCandidates = [
        'video/webm;codecs=vp9',
        'video/webm;codecs=vp8',
        'video/webm',
      ];
      const mimeType = mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) ?? '';
      const fps = Number.isFinite(this.fps) && this.fps > 0 ? this.fps : 12;
      stream = scratch.captureStream(fps);
      recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      const activeRecorder = recorder;
      const chunks: BlobPart[] = [];
      activeRecorder.ondataavailable = (ev) => {
        if (ev?.data && ev.data.size > 0) chunks.push(ev.data);
      };
      const done = new Promise<Blob>((resolve, reject) => {
        activeRecorder.onstop = () => resolve(new Blob(chunks, { type: mimeType || 'video/webm' }));
        activeRecorder.onerror = (ev) => {
          const recErr = (ev as Event & { error?: DOMException | Error }).error;
          reject(recErr instanceof Error ? recErr : new Error('MediaRecorder failed'));
        };
      });
      // Prevent unhandled rejection if recorder.onerror fires while rendering frames
      done.catch(() => {});

      activeRecorder.start();
      const frameDelay = Math.max(1, Math.round(1000 / fps));
      for (let i = 0; i < frames.length; i++) {
        throwIfModalExportAborted(this, controller.signal);
        if (this.exportStatusEl) {
          this.exportStatusEl.textContent = `Recording WebM ${i + 1}/${frames.length}...`;
        }
        this.renderFrameToCanvas(scratch, frames[i], exportW, exportH);
        frames[i] = undefined as unknown as TimeSeriesFrameResponse;
        await sleepWithExportSignal(frameDelay, this, controller.signal);
      }
      frames.length = 0;
      throwIfModalExportAborted(this, controller.signal);

      if (activeRecorder.state !== 'inactive') {
        activeRecorder.stop();
      }
      const blob = await done;
      throwIfModalExportAborted(this, controller.signal);

      const fname = `halosight_evolution_${this.preset}_${this.field}_${this.view}.webm`;
      downloadBlob(fname, blob);
      uisfx.play('select');
      this.options.onNotify?.(
        'Exported WebM Movie',
        `${fname} (${timestamps.length} frames, ${(blob.size / 1024).toFixed(1)} KB)`,
      );
    } catch (err) {
      if (TimeSeriesStudioModal.isAbortError(err)) return;
      const msg = sanitizeTsError(err instanceof Error ? err.message : String(err));
      this.options.onNotify?.('WebM export failed', msg);
    } finally {
      if (recorder && recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch {
          // Ignore stop errors during cleanup if recorder already errored or stopped
        }
      }
      stream?.getTracks().forEach((t) => t.stop());
      if (scratch) {
        scratch.width = 0;
        scratch.height = 0;
        scratch = null;
      }
      if (this.exportAbort === controller) {
        this.exportAbort = null;
      }
      this.setExportBusy(false, '');
    }
  }

  /**
   * 1-Click numbered crisp PNG frame bundle export as an uncompressed ZIP archive.
   */
  async exportPngFrames(): Promise<void> {
    if (this.exporting || !this.manifest || this.destroyed || this.openState === false) return;
    this.stopPlayback();
    this.setExportBusy(true, 'Exporting PNG frames...');
    this.exportAbort?.abort();
    const controller = new AbortController();
    this.exportAbort = controller;
    let scratch: HTMLCanvasElement | null = null;
    try {
      const timestamps = this.buildExportTimestamps();
      const frames = await this.fetchAllExportFrames(timestamps, controller);
      throwIfModalExportAborted(this, controller.signal);

      const scale = 2;
      const exportW = 720;
      const exportH = 620;
      scratch = document.createElement('canvas');
      scratch.width = exportW * scale;
      scratch.height = exportH * scale;
      const exportScratch = scratch;

      const zipEntries: Array<{ name: string; data: Uint8Array }> = [];
      for (let i = 0; i < frames.length; i++) {
        throwIfModalExportAborted(this, controller.signal);
        if (this.exportStatusEl) {
          this.exportStatusEl.textContent = `Encoding PNG ${i + 1}/${frames.length}...`;
        }
        this.renderFrameToCanvas(scratch, frames[i], exportW, exportH, scale);
        const redshift = Number.isFinite(frames[i].redshift) ? frames[i].redshift : 0;
        frames[i] = undefined as unknown as TimeSeriesFrameResponse;
        const pngBlob = await new Promise<Blob | null>((resolve) =>
          exportScratch.toBlob((b) => resolve(b), 'image/png'),
        );
        throwIfModalExportAborted(this, controller.signal);
        if (!pngBlob) continue;
        const buf = new Uint8Array(await pngBlob.arrayBuffer());
        throwIfModalExportAborted(this, controller.signal);
        const idxStr = String(i).padStart(3, '0');
        const zStr = redshift.toFixed(2).replace('.', 'p');
        zipEntries.push({
          name: `frame_${idxStr}_z${zStr}_${this.field}_${this.view}.png`,
          data: buf,
        });
      }
      frames.length = 0;

      throwIfModalExportAborted(this, controller.signal);
      const zipBytes = buildZipArchive(zipEntries);
      zipEntries.length = 0;
      throwIfModalExportAborted(this, controller.signal);

      const blob = new Blob([zipBytes.buffer as ArrayBuffer], { type: 'application/zip' });
      const fname = `halosight_evolution_pngs_${this.preset}_${this.field}_${this.view}.zip`;
      downloadBlob(fname, blob);
      uisfx.play('select');
      this.options.onNotify?.(
        'Exported PNG Frame Bundle',
        `${fname} (${timestamps.length} crisp PNG frames)`,
      );
    } catch (err) {
      if (TimeSeriesStudioModal.isAbortError(err)) return;
      const msg = sanitizeTsError(err instanceof Error ? err.message : String(err));
      this.options.onNotify?.('PNG frame export failed', msg);
    } finally {
      if (scratch) {
        scratch.width = 0;
        scratch.height = 0;
        scratch = null;
      }
      if (this.exportAbort === controller) {
        this.exportAbort = null;
      }
      this.setExportBusy(false, '');
    }
  }
}

interface ExportAbortCheckable {
  destroyed?: boolean;
  openState?: boolean;
}

function throwIfModalExportAborted(modal: unknown, signal?: AbortSignal): void {
  const m = modal as ExportAbortCheckable;
  if (signal?.aborted || m.destroyed || m.openState === false) {
    throw new DOMException('Export aborted', 'AbortError');
  }
}

function sleepWithExportSignal(ms: number, modal: unknown, signal?: AbortSignal): Promise<void> {
  const m = modal as ExportAbortCheckable;
  if (signal?.aborted || m.destroyed || m.openState === false) {
    return Promise.reject(new DOMException('Export aborted', 'AbortError'));
  }
  const safeMs = Number.isFinite(ms) && ms > 0 ? ms : 1;
  return new Promise((resolve, reject) => {
    const clear = typeof window.clearTimeout === 'function' ? window.clearTimeout.bind(window) : clearTimeout;
    const onAbort = () => {
      clear(timer);
      reject(new DOMException('Export aborted', 'AbortError'));
    };
    const timer = window.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, safeMs);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
