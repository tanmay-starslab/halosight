import { API_BASE } from '../api/client';
import { store } from '../state/store';
import { uisfx } from '../utils/uisfx';
import { drawMathText, formatMathHtml, escapeHtml } from '../utils/mathFormat';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { sampleRgb, type RgbStop } from '../utils/colorScale';
import { downloadTextFile } from '../lib/exportUtils';
import { UI_SANS, UI_MONO } from '../utils/typography';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
export type IgmEorTabId = 'lya_p1d' | 'thermal_tau' | 'eor_power' | 'eor_tomo';
export type IgmSourceId = 'synthetic_igm' | 'active';
export type P1dAxisUnit = 'velocity' | 'comoving';
export type SpinRegimeId = 'saturated' | 'cold_absorption' | 'equilibrium';

interface LyaP1dBin {
  k_s_km: number;
  k_h_mpc: number;
  p1d_km_s: number;
  p1d_err_km_s: number;
  delta2_1d: number;
  delta2_1d_err: number;
  p1d_comoving_hmpc: number;
  n_modes: number;
}

interface FluxPdfBin {
  flux_center: number;
  flux_min: number;
  flux_max: number;
  pdf: number;
  count: number;
}

interface DarkGapBin {
  length_center_hmpc: number;
  length_min_hmpc: number;
  length_max_hmpc: number;
  count: number;
  fraction: number;
}

interface DarkGapStats {
  flux_threshold: number;
  total_gaps: number;
  max_gap_hmpc: number;
  mean_gap_hmpc: number;
  dark_pixel_fraction: number;
  bins: DarkGapBin[];
}

interface HeiiHiOpacityStats {
  eta_median: number;
  eta_p16: number;
  eta_p84: number;
  tau_heii_eff: number;
  tau_hi_eff: number;
  uv_slope_alpha: number;
  regime_label: string;
}

interface ThermalStateFit {
  t0_k: number;
  t0_err_k: number;
  gamma: number;
  gamma_err: number;
  r_squared: number;
  n_fit_cells: number;
  log_delta_min: number;
  log_delta_max: number;
  log_t_min: number;
  log_t_max: number;
  grid_nx: number;
  grid_ny: number;
  hist_2d: number[];
}

interface P1dScorecard {
  dataset_id: string;
  label: string;
  benchmark_redshift: number;
  chi2: number;
  dof: number;
  chi2_reduced: number;
  status: string;
}

interface TauEffEvolutionPoint {
  redshift: number;
  tau_eff_empirical: number;
  mean_flux_empirical: number;
}

interface SampleSkewerPreview {
  v_kms: number[];
  flux_hi: number[];
  tau_hi: number[];
  flux_heii: number[];
}

interface LyaForestResult {
  source: string;
  snapshot_name: string;
  redshift: number;
  n_skewers: number;
  n_pixels: number;
  box_length_hmpc: number;
  velocity_length_kms: number;
  dv_kms: number;
  mean_flux_raw: number;
  tau_eff_raw: number;
  rescaled: boolean;
  tau_rescale_factor: number;
  tau_eff_target: number;
  mean_flux: number;
  tau_eff: number;
  p1d_bins: LyaP1dBin[];
  flux_pdf: FluxPdfBin[];
  dark_gaps: DarkGapStats;
  heii_ratio: HeiiHiOpacityStats;
  thermal_state: ThermalStateFit;
  scorecards: P1dScorecard[];
  tau_evolution_track: TauEffEvolutionPoint[];
  sample_skewer: SampleSkewerPreview;
  elapsed_ms: number;
}

interface Power21cmSphericalBin {
  k_h_mpc: number;
  p21_mk2_hmpc3: number;
  delta2_21_mk2: number;
  delta2_21_err_mk2: number;
  n_modes: number;
}

interface Power21cmCylindrical {
  n_perp: number;
  n_par: number;
  k_perp_centers: number[];
  k_par_centers: number[];
  p21_grid: number[];
  delta2_grid: number[];
  wedge_slope_horizon: number;
  wedge_slope_fov: number;
  fov_deg: number;
  eor_window_mode_fraction: number;
}

interface BubbleSizeBin {
  r_center_hmpc: number;
  r_min_hmpc: number;
  r_max_hmpc: number;
  r_dp_dr: number;
  count: number;
}

interface BubbleSizeDistribution {
  n_rays: number;
  r_peak_hmpc: number;
  r_mean_hmpc: number;
  r_median_hmpc: number;
  bins: BubbleSizeBin[];
}

interface EorLimitScorecard {
  observatory: string;
  reference: string;
  limit_redshift: number;
  k_h_mpc: number;
  upper_limit_mk2: number;
  model_delta2_mk2: number;
  margin_factor: number;
  compatible: boolean;
}

interface Eor21cmResult {
  redshift: number;
  grid_n: number;
  box_size_hmpc: number;
  voxel_size_hmpc: number;
  mean_x_hii: number;
  mean_x_hi: number;
  spin_regime: SpinRegimeId;
  spin_regime_label: string;
  t_cmb_k: number;
  t_spin_k: number;
  include_rsd: boolean;
  tb_mean_mk: number;
  tb_rms_mk: number;
  tb_min_mk: number;
  tb_max_mk: number;
  spherical_power: Power21cmSphericalBin[];
  cylindrical_power: Power21cmCylindrical;
  bubble_dist: BubbleSizeDistribution;
  limit_scorecards: EorLimitScorecard[];
  slice_tb_mk: number[];
  slice_x_hii: number[];
  elapsed_ms: number;
}

interface P1dBenchmarkPoint {
  k_s_km: number;
  k_h_mpc: number;
  delta2_1d: number;
  delta2_1d_err: number;
  p1d_km_s: number;
}

interface P1dBenchmarkDataset {
  id: string;
  label: string;
  survey: string;
  method: string;
  reference: string;
  bibtex_key: string;
  redshift: number;
  points: P1dBenchmarkPoint[];
}

interface TauEffBenchmarkPoint {
  redshift: number;
  tau_eff: number;
  tau_eff_err: number;
  mean_flux: number;
  survey: string;
  reference: string;
}

interface Eor21cmUpperLimit {
  id: string;
  observatory: string;
  reference: string;
  bibtex_key: string;
  redshift: number;
  k_h_mpc: number;
  delta2_upper_mk2: number;
  is_best_limit: boolean;
}

interface BibtexReference {
  key: string;
  citation: string;
  journal: string;
  year: number;
  bibtex: string;
}

interface Ska1LowSensitivityPoint {
  k_h_mpc: number;
  delta2_sens_mk2: number;
  redshift: number;
}

interface IgmEorBenchmarksBundle {
  desi_edr_fft: P1dBenchmarkDataset[];
  desi_edr_qmle: P1dBenchmarkDataset[];
  eboss_dr14: P1dBenchmarkDataset[];
  tau_eff_becker13: TauEffBenchmarkPoint[];
  tau_eff_bosman22: TauEffBenchmarkPoint[];
  eor_21cm_limits: Eor21cmUpperLimit[];
  ska1_low_sensitivity?: Ska1LowSensitivityPoint[];
  references: BibtexReference[];
}

export interface IgmEorModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}


const CMAP_INFERNO: readonly RgbStop[] = [
  [8, 6, 22],
  [48, 14, 96],
  [114, 24, 114],
  [178, 48, 92],
  [226, 88, 52],
  [249, 152, 24],
  [252, 212, 62],
  [253, 252, 186],
];

const CMAP_CIVIDIS: readonly RgbStop[] = [
  [0, 34, 78],
  [56, 78, 110],
  [122, 122, 120],
  [189, 173, 102],
  [253, 231, 55],
];

const CMAP_EOR_DIVERGING: readonly RgbStop[] = [
  [30, 88, 196],
  [56, 154, 224],
  [14, 22, 36],
  [212, 92, 34],
  [249, 184, 54],
  [255, 246, 200],
];

let stylesInjected = false;
function ensureIgmEorStyles(): void {
  if (stylesInjected || typeof document === 'undefined') return;
  stylesInjected = true;
  if (document.getElementById('cgs-igm-eor-styles')) return;
  const style = document.createElement('style');
  style.id = 'cgs-igm-eor-styles';
  style.textContent = `
    .igm-backdrop {
      align-items: center;
      padding: 12px;
    }
    .igm-card {
      width: min(1360px, calc(100vw - 24px));
      height: min(850px, calc(var(--vh, 100vh) - 24px));
      max-height: calc(var(--vh, 100vh) - 24px);
      background: var(--bg-glass-strong);
      backdrop-filter: var(--glass-blur);
      -webkit-backdrop-filter: var(--glass-blur);
      border: 1px solid var(--border-strong);
      border-radius: 14px;
      box-shadow: var(--shadow-modal), var(--glass-specular);
      color: var(--text-primary);
      display: flex;
      flex-direction: column;
      overflow: hidden;
      outline: none;
    }
    .modal-backdrop.open .igm-card {
      animation: modal-glass-in 200ms var(--ease-flow) both;
    }
    .igm-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 7px 12px;
      min-height: 44px;
      max-height: 54px;
      border-bottom: 1px solid var(--border-hairline);
      flex-shrink: 0;
      flex-wrap: nowrap;
      overflow: hidden;
    }
    .igm-header-left {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
      flex-shrink: 1;
    }
    .igm-header-icon {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 24px;
      height: 24px;
      border-radius: 6px;
      background: var(--accent-soft);
      border: 1px solid var(--accent-border);
      color: var(--accent-text);
      flex-shrink: 0;
    }
    .igm-title {
      margin: 0;
      font-size: 13.5px;
      font-weight: 600;
      letter-spacing: -0.015em;
      color: var(--text-primary);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .igm-status {
      font-size: 10.5px;
      color: var(--text-muted);
      white-space: nowrap;
      flex-shrink: 0;
    }
    .igm-header-controls {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
    }
    .igm-tabs {
      display: flex;
      align-items: center;
      gap: 4px;
      padding: 6px 12px;
      border-bottom: 1px solid var(--border-hairline);
      background: var(--bg-panel);
      flex-shrink: 0;
      flex-wrap: wrap;
    }
    .igm-tab-btn {
      height: 28px;
      padding: 0 11px;
      border-radius: 7px;
      border: 1px solid transparent;
      background: transparent;
      color: var(--text-secondary);
      font-size: 11.5px;
      font-weight: 500;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 5px;
      transition: background 140ms ease, color 140ms ease, border-color 140ms ease;
    }
    .igm-tab-btn:hover {
      background: var(--bg-hover);
      color: var(--text-primary);
    }
    .igm-tab-btn.active {
      background: var(--accent-soft);
      border-color: var(--accent-border);
      color: var(--accent-text);
      font-weight: 600;
    }
    .igm-toolbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 6px 12px;
      border-bottom: 1px solid var(--border-hairline);
      background: var(--bg-surface);
      flex-shrink: 0;
      flex-wrap: wrap;
    }
    .igm-ctrl-group {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .igm-ctrl-label {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      font-size: 11px;
      color: var(--text-secondary);
      white-space: nowrap;
    }
    .igm-select {
      height: 26px;
      padding: 0 7px;
      border-radius: 6px;
      border: 1px solid var(--border-strong);
      background: var(--bg-input);
      color: var(--text-primary);
      font-size: 11px;
      cursor: pointer;
    }
    .igm-range {
      width: 96px;
      accent-color: var(--accent);
      cursor: pointer;
    }
    .igm-val-pill {
      font-family: ${UI_MONO};
      font-size: 10.5px;
      color: var(--text-primary);
      background: var(--bg-elevated);
      border: 1px solid var(--border-hairline);
      border-radius: 4px;
      padding: 1px 5px;
      min-width: 40px;
      text-align: center;
    }
    .igm-seg {
      display: inline-flex;
      border: 1px solid var(--border-strong);
      border-radius: 6px;
      overflow: hidden;
      background: var(--bg-input);
    }
    .igm-seg-btn {
      min-width: 24px;
      min-height: 24px;
      height: 24px;
      padding: 0 8px;
      border: none;
      background: transparent;
      color: var(--text-secondary);
      font-size: 10.5px;
      font-weight: 500;
      cursor: pointer;
      white-space: nowrap;
    }
    .igm-seg-btn.active {
      background: var(--accent-soft);
      color: var(--accent-text);
      font-weight: 600;
    }
    .igm-toggle-btn {
      height: 26px;
      padding: 0 9px;
      border-radius: 6px;
      border: 1px solid var(--border-strong);
      background: var(--bg-input);
      color: var(--text-secondary);
      font-size: 11px;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 5px;
    }
    .igm-toggle-btn.active {
      background: var(--accent-soft);
      border-color: var(--accent-border);
      color: var(--accent-text);
      font-weight: 600;
    }
    .igm-action-btn {
      height: 26px;
      padding: 0 9px;
      border-radius: 6px;
      border: 1px solid var(--border-strong);
      background: var(--bg-elevated);
      color: var(--text-primary);
      font-size: 11px;
      font-weight: 500;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 4px;
    }
    .igm-action-btn:hover {
      border-color: var(--accent-border);
      color: var(--accent-text);
    }
    .igm-kpi-strip {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(130px, 1fr));
      gap: 6px;
      padding: 6px 12px;
      border-bottom: 1px solid var(--border-hairline);
      background: var(--bg-panel);
      flex-shrink: 0;
    }
    .igm-kpi {
      background: var(--bg-elevated);
      border: 1px solid var(--border-hairline);
      border-radius: 7px;
      padding: 5px 8px;
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
    }
    .igm-kpi-label {
      font-size: 10px;
      color: var(--text-muted);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .igm-kpi-val {
      font-family: ${UI_MONO};
      font-size: 12px;
      font-weight: 600;
      color: var(--text-primary);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .igm-body {
      flex: 1;
      min-height: 0;
      padding: 10px 12px;
      overflow: auto;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .igm-tab-pane {
      display: none;
      flex: 1;
      min-height: 0;
      flex-direction: column;
      gap: 10px;
    }
    .igm-tab-pane.active {
      display: flex;
    }
    .igm-split-2 {
      display: grid;
      grid-template-columns: 1.55fr 1fr;
      gap: 10px;
      flex: 1;
      min-height: 360px;
    }
    .igm-split-even {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 10px;
      flex: 1;
      min-height: 320px;
    }
    .igm-split-3 {
      display: grid;
      grid-template-columns: 1fr 1fr 0.95fr;
      gap: 10px;
      min-height: 195px;
    }
    .igm-col-stack {
      display: flex;
      flex-direction: column;
      gap: 10px;
      min-height: 0;
    }
    .igm-panel {
      background: var(--bg-elevated);
      border: 1px solid var(--border-hairline);
      border-radius: 10px;
      display: flex;
      flex-direction: column;
      min-height: 0;
      overflow: hidden;
    }
    .igm-panel-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 6px 10px;
      border-bottom: 1px solid var(--border-hairline);
      flex-shrink: 0;
    }
    .igm-panel-title {
      font-size: 11.5px;
      font-weight: 600;
      color: var(--text-primary);
    }
    .igm-panel-readout {
      font-family: ${UI_MONO};
      font-size: 10.5px;
      color: var(--text-secondary);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .igm-canvas-wrap {
      position: relative;
      flex: 1;
      min-height: 165px;
      width: 100%;
      overflow: hidden;
    }
    .igm-canvas {
      position: absolute;
      inset: 0;
      display: block;
      width: 100%;
      height: 100%;
    }
    .igm-scorecard-list {
      padding: 8px 10px;
      display: flex;
      flex-direction: column;
      gap: 6px;
      overflow: auto;
    }
    .igm-score-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 6px 8px;
      border-radius: 7px;
      background: var(--bg-panel);
      border: 1px solid var(--border-hairline);
      font-size: 11px;
    }
    .igm-score-meta {
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
    }
    .igm-score-name {
      font-weight: 600;
      color: var(--text-primary);
    }
    .igm-score-sub {
      font-size: 10px;
      color: var(--text-muted);
      font-family: ${UI_MONO};
    }
    .igm-badge {
      padding: 2px 7px;
      border-radius: 999px;
      font-size: 10px;
      font-weight: 600;
      white-space: nowrap;
    }
    .igm-badge-ok {
      background: rgba(16, 185, 129, 0.16);
      color: #10b981;
      border: 1px solid rgba(16, 185, 129, 0.35);
    }
    .igm-badge-warn {
      background: rgba(245, 158, 11, 0.16);
      color: #f59e0b;
      border: 1px solid rgba(245, 158, 11, 0.35);
    }
    .igm-badge-bad {
      background: rgba(239, 68, 68, 0.16);
      color: #ef4444;
      border: 1px solid rgba(239, 68, 68, 0.35);
    }
    [data-theme="light"] .igm-badge-ok {
      background: rgba(5, 150, 105, 0.12);
      color: #047857;
      border-color: rgba(5, 150, 105, 0.35);
    }
    [data-theme="light"] .igm-badge-warn {
      background: rgba(180, 83, 9, 0.12);
      color: #92400e;
      border-color: rgba(180, 83, 9, 0.35);
    }
    [data-theme="light"] .igm-badge-bad {
      background: rgba(185, 28, 28, 0.12);
      color: #991b1b;
      border-color: rgba(185, 28, 28, 0.35);
    }
    .igm-heii-card {
      padding: 10px 12px;
      display: flex;
      flex-direction: column;
      gap: 7px;
      font-size: 11.5px;
      color: var(--text-secondary);
    }
    .igm-heii-big {
      font-family: ${UI_MONO};
      font-size: 20px;
      font-weight: 700;
      color: var(--text-primary);
    }
    .igm-heii-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 6px;
    }
    .igm-heii-cell {
      background: var(--bg-panel);
      border: 1px solid var(--border-hairline);
      border-radius: 6px;
      padding: 5px 7px;
    }
    .igm-heii-cell-k {
      font-size: 9.5px;
      color: var(--text-muted);
    }
    .igm-heii-cell-v {
      font-family: ${UI_MONO};
      font-size: 11.5px;
      font-weight: 600;
      color: var(--text-primary);
    }
    @media (max-width: 960px) {
      .igm-split-2, .igm-split-even, .igm-split-3 {
        grid-template-columns: 1fr;
      }
    }
  
    @media (prefers-reduced-motion: reduce) {
      .modal-backdrop.open .igm-card,
      .igm-tab-btn {
        animation: none !important;
        transition: none !important;
      }
    }
`;
  document.head.appendChild(style);
}

export class IgmEorModal {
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
  private _focusTrap: ModalFocusTrap | null = null;
  readonly el: HTMLElement;
  private readonly opts: IgmEorModalOptions;

  private openState = false;
  private activeTab: IgmEorTabId = 'lya_p1d';

  // Ly-alpha parameters
  private lyaSource: IgmSourceId = 'synthetic_igm';
  private lyaRedshift = 3.0;
  private lyaSkewers = 64;
  private kMinSKm: number | null = null;
  private kMaxSKm: number | null = null;
  private rescaleTau = true;
  private p1dUnit: P1dAxisUnit = 'velocity';

  // 21 cm EoR parameters
  private eorRedshift = 8.0;
  private meanXHii = 0.45;
  private spinRegime: SpinRegimeId = 'saturated';
  private fovDeg = 45.0;
  private includeRsd = true;

  // Data caches
  private benchmarks: IgmEorBenchmarksBundle | null = null;
  private lyaData: LyaForestResult | null = null;
  private eorData: Eor21cmResult | null = null;
  private lyaError: string | null = null;
  private eorError: string | null = null;

  private lyaAbort: AbortController | null = null;
  private eorAbort: AbortController | null = null;
  private lyaSeq = 0;
  private eorSeq = 0;
  private debounceTimer: number | null = null;
  private dirtyLya = false;
  private dirtyEor = false;

  // DOM slots
  private statusEl!: HTMLElement;
  private kpiStripEl!: HTMLElement;
  private lyaToolbarEl!: HTMLElement;
  private eorToolbarEl!: HTMLElement;
  private scorecardsEl!: HTMLElement;
  private heiiCardEl!: HTMLElement;
  private eorLimitsEl!: HTMLElement;

  // Canvases
  private p1dCanvas!: HTMLCanvasElement;
  private skewerCanvas!: HTMLCanvasElement;
  private tauCanvas!: HTMLCanvasElement;
  private tdeltaCanvas!: HTMLCanvasElement;
  private pdfCanvas!: HTMLCanvasElement;
  private gapCanvas!: HTMLCanvasElement;
  private eorSphCanvas!: HTMLCanvasElement;
  private eorCylCanvas!: HTMLCanvasElement;
  private eorSliceCanvas!: HTMLCanvasElement;
  private eorBubbleCanvas!: HTMLCanvasElement;

  private ro: ResizeObserver | null = null;
  private unsubStore: (() => void) | null = null;

  constructor(opts: IgmEorModalOptions = {}) {
    ensureIgmEorStyles();
    this.opts = opts;
    this.el = document.createElement('div');
    this.el.id = 'igm-eor-modal';
    this.el.className = 'modal-backdrop igm-backdrop';
    this.el.setAttribute('data-igm-eor-modal', '');
    this.el.setAttribute('aria-hidden', 'true');

    this.render();
    this.bindEvents();

    this.unsubStore = store.subscribe((_state, changed) => {
      if (!this.openState) return;
      if (changed.has('theme') || changed.has('colorblindSafe')) {
        this.redrawActiveTab();
      }
    });
  }

  private render(): void {
    this.el.innerHTML = `
      <div
        class="igm-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cgs-igm-eor-title"
        tabindex="-1"
        data-igm-eor-dialog
      >
        <div class="igm-header">
          <div class="igm-header-left">
            <span class="igm-header-icon">${iconSvg('morph-web', 15)}</span>
            <h2 id="cgs-igm-eor-title" class="igm-title">
              ${formatMathHtml('High-$z$ IGM Ly$\\alpha$ $P_{\\rm 1D}(k)$ & 21 cm EoR Observatory')}
            </h2>
            <span class="igm-status mono" data-slot="igm-status" role="status" aria-live="polite">Ready</span>
          </div>

          <div class="igm-header-controls">
            <button
              type="button"
              class="igm-action-btn"
              data-igm-export="csv"
              data-cursor="pointer"
              data-tip-title="Export CSV Table"
              data-tip="Download Ly-alpha P_1D(k) and 21 cm Delta^2_21(k) summary data as CSV."
            >
              ${iconSvg('download', 12)}
              <span>CSV</span>
            </button>
            <button
              type="button"
              class="igm-action-btn"
              data-igm-export="latex"
              data-cursor="pointer"
              data-tip-title="Export ApJ LaTeX Table"
              data-tip="Copy publication-ready AAS/ApJ deluxetable with DESI/eBOSS/HERA citations."
            >
              <span>ApJ LaTeX</span>
            </button>
            <button
              type="button"
              class="igm-action-btn"
              data-igm-export="bibtex"
              data-cursor="pointer"
              data-tip-title="Copy Benchmark BibTeX"
              data-tip="Copy BibTeX citations for Ravoux+23, Karacayli+24, Chabanier+19, Bosman+22, Becker+13, Furlanetto+06, HERA, LOFAR, and MWA."
            >
              <span>BibTeX</span>
            </button>
            <button
              type="button"
              class="icon-btn"
              data-igm-close
              data-cursor="pointer"
              aria-label="Close IGM and 21 cm EoR Observatory"
              data-tooltip="Close (Esc)"
            >
              ${iconSvg('close', 14)}
            </button>
          </div>
        </div>

        <div class="igm-tabs" role="tablist" aria-label="IGM and EoR Observatory Tabs">
          <button
            type="button"
            class="igm-tab-btn active"
            role="tab" tabindex="0"
            aria-selected="true"
            data-igm-tab="lya_p1d"
            data-cursor="pointer"
            data-tip-title="Ly-alpha 1D Flux Power Spectrum"
            data-tip="Log-log k_par P_1D / pi with DESI EDR (Ravoux+23, Karacayli+24) and eBOSS DR14 (Chabanier+19) overlays."
          >
            ${formatMathHtml('1. Ly$\\alpha$ $P_{\\rm 1D}(k)$')}
          </button>
          <button
            type="button"
            class="igm-tab-btn"
            role="tab" tabindex="-1"
            aria-selected="false"
            data-igm-tab="thermal_tau"
            data-cursor="pointer"
            data-tip-title="Optical Depth & Thermal State"
            data-tip="Effective optical depth tau_eff(z) vs Becker+13 & XQR-30 Bosman+22, T-Delta contour, flux PDF, dark gaps, and He II / H I opacity ratio."
          >
            ${formatMathHtml('2. $\\tau_{\\rm eff}(z)$ & Thermal State')}
          </button>
          <button
            type="button"
            class="igm-tab-btn"
            role="tab" tabindex="-1"
            aria-selected="false"
            data-igm-tab="eor_power"
            data-cursor="pointer"
            data-tip-title="21 cm EoR Power Spectrum & Wedge"
            data-tip="Spherical Delta^2_21(k) vs HERA/LOFAR/MWA upper limits and 2D cylindrical P(k_perp, k_par) foreground-wedge horizon."
          >
            ${formatMathHtml('3. 21 cm EoR $\\Delta^2_{21}(k)$ & Wedge')}
          </button>
          <button
            type="button"
            class="igm-tab-btn"
            role="tab" tabindex="-1"
            aria-selected="false"
            data-igm-tab="eor_tomo"
            data-cursor="pointer"
            data-tip-title="EoR Ionized Bubble Tomography"
            data-tip="2D delta T_b tomographic slice map, x_HII ionization slider, spin-temperature regime, and Mesinger & Furlanetto (2007) bubble sizes."
          >
            ${formatMathHtml('4. EoR Bubble Tomography')}
          </button>
        </div>

        <!-- Ly-alpha Controls Toolbar (Tabs 1 & 2) -->
        <div class="igm-toolbar" data-slot="igm-lya-toolbar">
          <div class="igm-ctrl-group">
            <label class="igm-ctrl-label">
              <span>Source</span>
              <select class="igm-select" data-igm-lya-source data-cursor="pointer" aria-label="IGM Ly-alpha source">
                <option value="synthetic_igm" selected>Synthetic High-z IGM</option>
                <option value="active">Active Snapshot</option>
              </select>
            </label>

            <label
              class="igm-ctrl-label"
              data-tip-title="Ly-alpha Forest Redshift"
              data-tip="Select redshift z in [2.2, 6.0] spanning DESI/eBOSS forest to XQR-30 late reionization."
            >
              <span>${formatMathHtml('$z$')}</span>
              <input
                type="range"
                class="igm-range"
                data-igm-lya-z
                min="2.2"
                max="6.0"
                step="0.2"
                value="3.0"
                aria-label="Ly-alpha forest redshift z"
              />
              <span class="igm-val-pill" data-slot="igm-lya-z-val">3.0</span>
            </label>

            <button
              type="button"
              class="igm-toggle-btn active"
              data-igm-rescale-tau
              data-cursor="pointer"
              aria-pressed="true"
              data-tip-title="Bisection Optical-Depth Rescaling"
              data-tip="Rescale tau -> A tau via bisection to match Becker+13 / Bosman+22 empirical tau_eff(z) to < 1e-4."
            >
              ${formatMathHtml('Rescale $\\tau_{\\rm eff}(z)$: ON')}
            </button>

            <div class="igm-seg" role="group" aria-label="Wavenumber units">
              <button type="button" class="igm-seg-btn active" data-igm-p1d-unit="velocity" data-cursor="pointer" aria-pressed="true">
                s km<sup>&minus;1</sup>
              </button>
              <button type="button" class="igm-seg-btn" data-igm-p1d-unit="comoving" data-cursor="pointer" aria-pressed="false">
                h Mpc<sup>&minus;1</sup>
              </button>
            </div>
          </div>

          <div class="igm-ctrl-group">
            <span class="igm-ctrl-label mono" data-slot="igm-lya-meta">${formatMathHtml('64 skewers | 512 px | 40 $h^{-1}\\,\\mathrm{Mpc}$')}</span>
          </div>
        </div>

        <!-- 21 cm EoR Controls Toolbar (Tabs 3 & 4) -->
        <div class="igm-toolbar" data-slot="igm-eor-toolbar" style="display:none;">
          <div class="igm-ctrl-group">
            <label
              class="igm-ctrl-label"
              data-tip-title="EoR Redshift"
              data-tip="21 cm reionization redshift z in [6.0, 12.0] controlling H(z), D_M(z), T_CMB(z), and horizon wedge slope."
            >
              <span>${formatMathHtml('$z_{\\rm EoR}$')}</span>
              <input
                type="range"
                class="igm-range"
                data-igm-eor-z
                min="6.0"
                max="12.0"
                step="0.5"
                value="8.0"
                aria-label="Epoch of Reionization redshift z_EoR"
              />
              <span class="igm-val-pill" data-slot="igm-eor-z-val">8.0</span>
            </label>

            <label
              class="igm-ctrl-label"
              data-tip-title="Volume-Averaged Ionized Fraction"
              data-tip="Control excursion-set ionized bubble filling factor x_HII (neutral fraction x_HI = 1 - x_HII)."
            >
              <span>${formatMathHtml('$x_{\\rm HII}$')}</span>
              <input
                type="range"
                class="igm-range"
                data-igm-xhii
                min="0.00"
                max="0.95"
                step="0.05"
                value="0.45"
                aria-label="Volume-averaged ionized fraction x_HII"
              />
              <span class="igm-val-pill" data-slot="igm-xhii-val">0.45</span>
            </label>

            <div class="igm-seg" role="group" aria-label="21 cm spin temperature regime">
              <button
                type="button"
                class="igm-seg-btn active"
                data-igm-spin="saturated"
                data-cursor="pointer"
                aria-pressed="true"
                data-tip-title="Saturated Emission"
                data-tip="X-ray heated IGM with T_s >> T_CMB: positive delta T_b emission."
              >
                ${formatMathHtml('$T_s \\gg T_{\\rm CMB}$')}
              </button>
              <button
                type="button"
                class="igm-seg-btn"
                data-igm-spin="cold_absorption"
                data-cursor="pointer"
                aria-pressed="false"
                data-tip-title="Cold Absorption"
                data-tip="Adiabatically cooled IGM with T_s < T_CMB: deep negative delta T_b absorption."
              >
                ${formatMathHtml('$T_s < T_{\\rm CMB}$')}
              </button>
              <button
                type="button"
                class="igm-seg-btn"
                data-igm-spin="equilibrium"
                data-cursor="pointer"
                aria-pressed="false"
                data-tip-title="CMB Equilibrium Null"
                data-tip="T_s = T_CMB null test where 21 cm brightness temperature vanishes identically."
              >
                ${formatMathHtml('$T_s = T_{\\rm CMB}$')}
              </button>
            </div>

            <label
              class="igm-ctrl-label"
              data-tip-title="Instrument Field-of-View Foreground Wedge"
              data-tip="Adjust primary-beam FoV angle theta_fov (15 to 90 deg) for the chromatic foreground-wedge slope."
            >
              <span>${formatMathHtml('$\\theta_{\\rm fov}$')}</span>
              <input
                type="range"
                class="igm-range"
                data-igm-fov
                min="15"
                max="90"
                step="5"
                value="45"
              />
              <span class="igm-val-pill" data-slot="igm-fov-val">45°</span>
            </label>

            <button
              type="button"
              class="igm-toggle-btn active"
              data-igm-rsd
              data-cursor="pointer"
              aria-pressed="true"
              data-tip-title="Redshift-Space Distortions"
              data-tip="Toggle Zel'dovich peculiar velocity gradient term [1 + (1/H) dv∥/dr∥]⁻¹."
            >
              RSD: ON
            </button>
          </div>
        </div>

        <div class="igm-kpi-strip" data-slot="igm-kpi-strip"></div>

        <div class="igm-body">
          <!-- TAB 1: Ly-alpha P_1D(k) -->
          <div class="igm-tab-pane active" data-igm-pane="lya_p1d">
            <div class="igm-split-2">
              <section class="igm-panel">
                <div class="igm-panel-head">
                  <span class="igm-panel-title">
                    ${formatMathHtml('1D Ly$\\alpha$ Flux Power Spectrum $k_{∥} P_{\\rm 1D}(k_{∥})/\\pi$')}
                  </span>
                  <span class="igm-panel-readout" data-slot="igm-p1d-readout">
                    DESI EDR (Ravoux+23 / Karaçaylı+24) | eBOSS DR14 (Chabanier+19)
                  </span>
                </div>
                <div class="igm-canvas-wrap">
                  <canvas role="img" class="igm-canvas" data-slot="igm-p1d-canvas" data-cursor="crosshair" aria-label="Igm Eor igm p1d plot"></canvas>
                </div>
              </section>

              <div class="igm-col-stack">
                <section class="igm-panel" style="flex:1;">
                  <div class="igm-panel-head">
                    <span class="igm-panel-title">
                      ${formatMathHtml('Benchmark $\\chi^2_\\nu$ Scorecard')}
                    </span>
                    <span class="igm-panel-readout">Nearest redshift bin</span>
                  </div>
                  <div class="igm-scorecard-list" data-slot="igm-scorecards"></div>
                </section>

                <section class="igm-panel" style="flex:1;">
                  <div class="igm-panel-head">
                    <span class="igm-panel-title">
                      ${formatMathHtml('Sample Sightline Skewer $F(v) = e^{-\\tau(v)}$')}
                    </span>
                    <span class="igm-panel-readout">${formatMathHtml('H I 1216 Å vs He II 304 Å')}</span>
                  </div>
                  <div class="igm-canvas-wrap">
                    <canvas role="img" class="igm-canvas" data-slot="igm-skewer-canvas" data-cursor="crosshair" aria-label="Igm Eor igm skewer plot"></canvas>
                  </div>
                </section>
              </div>
            </div>
          </div>

          <!-- TAB 2: tau_eff(z) & Thermal State -->
          <div class="igm-tab-pane" data-igm-pane="thermal_tau">
            <div class="igm-split-even">
              <section class="igm-panel">
                <div class="igm-panel-head">
                  <span class="igm-panel-title">
                    ${formatMathHtml('Effective Optical Depth Evolution $\\tau_{\\rm eff}(z)$')}
                  </span>
                  <span class="igm-panel-readout">Becker+13 (SDSS) | Bosman+22 (XQR-30)</span>
                </div>
                <div class="igm-canvas-wrap">
                  <canvas role="img" class="igm-canvas" data-slot="igm-tau-canvas" data-cursor="crosshair" aria-label="Igm Eor igm tau plot"></canvas>
                </div>
              </section>

              <section class="igm-panel">
                <div class="igm-panel-head">
                  <span class="igm-panel-title">
                    ${formatMathHtml('IGM Thermal State $T(\\Delta) = T_0\\,\\Delta^{\\gamma - 1}$ (Hui & Gnedin 1997)')}
                  </span>
                  <span class="igm-panel-readout" data-slot="igm-tdelta-readout">
                    ${formatMathHtml('Fit over $-0.5 \\le \\log_{10}\\Delta \\le 0.5$')}
                  </span>
                </div>
                <div class="igm-canvas-wrap">
                  <canvas role="img" class="igm-canvas" data-slot="igm-tdelta-canvas" data-cursor="crosshair" aria-label="Igm Eor igm tdelta plot"></canvas>
                </div>
              </section>
            </div>

            <div class="igm-split-3">
              <section class="igm-panel">
                <div class="igm-panel-head">
                  <span class="igm-panel-title">${formatMathHtml('Transmitted Flux PDF $P(F)$')}</span>
                  <span class="igm-panel-readout">${formatMathHtml('∫$_0^1 P(F)\\,dF = 1$')}</span>
                </div>
                <div class="igm-canvas-wrap">
                  <canvas role="img" class="igm-canvas" data-slot="igm-pdf-canvas" data-cursor="crosshair" aria-label="Igm Eor igm pdf plot"></canvas>
                </div>
              </section>

              <section class="igm-panel">
                <div class="igm-panel-head">
                  <span class="igm-panel-title">${formatMathHtml('Dark-Gap Distribution ($F < 0.05$)')}</span>
                  <span class="igm-panel-readout" data-slot="igm-gap-readout">Neutral-island probe</span>
                </div>
                <div class="igm-canvas-wrap">
                  <canvas role="img" class="igm-canvas" data-slot="igm-gap-canvas" data-cursor="crosshair" aria-label="Igm Eor igm gap plot"></canvas>
                </div>
              </section>

              <section class="igm-panel">
                <div class="igm-panel-head">
                  <span class="igm-panel-title">${formatMathHtml('He II 304 Å / H I 1216 Å Opacity')}</span>
                  <span class="igm-panel-readout">${formatMathHtml('$\\eta = N_{\\rm HeII}/N_{\\rm HI}$')}</span>
                </div>
                <div class="igm-heii-card" data-slot="igm-heii-card"></div>
              </section>
            </div>
          </div>

          <!-- TAB 3: 21 cm EoR Delta^2_21(k) & Foreground Wedge -->
          <div class="igm-tab-pane" data-igm-pane="eor_power">
            <div class="igm-split-even">
              <div class="igm-col-stack">
                <section class="igm-panel" style="flex:1.4;">
                  <div class="igm-panel-head">
                    <span class="igm-panel-title">
                      ${formatMathHtml('Spherical 21 cm Power Spectrum $\\Delta^2_{21}(k)$ [mK$^2$]')}
                    </span>
                    <span class="igm-panel-readout">HERA | LOFAR | MWA Limits + SKA1-Low</span>
                  </div>
                  <div class="igm-canvas-wrap">
                    <canvas role="img" class="igm-canvas" data-slot="igm-eor-sph-canvas" data-cursor="crosshair" aria-label="Igm Eor igm eor sph plot"></canvas>
                  </div>
                </section>

                <section class="igm-panel" style="flex:0.85;">
                  <div class="igm-panel-head">
                    <span class="igm-panel-title">Observatory Upper-Limit Compatibility Scorecard</span>
                    <span class="igm-panel-readout">Margin = Limit / Model</span>
                  </div>
                  <div class="igm-scorecard-list" data-slot="igm-eor-limits"></div>
                </section>
              </div>

              <section class="igm-panel">
                <div class="igm-panel-head">
                  <span class="igm-panel-title">
                    ${formatMathHtml('2D Cylindrical $P_{21}(k_{⊥}, k_{∥})$ & Foreground Wedge')}
                  </span>
                  <span class="igm-panel-readout" data-slot="igm-wedge-readout">
                    EoR Window vs Chromatic Horizon
                  </span>
                </div>
                <div class="igm-canvas-wrap">
                  <canvas role="img" class="igm-canvas" data-slot="igm-eor-cyl-canvas" data-cursor="crosshair" aria-label="Igm Eor igm eor cyl plot"></canvas>
                </div>
              </section>
            </div>
          </div>

          <!-- TAB 4: EoR Bubble Tomography -->
          <div class="igm-tab-pane" data-igm-pane="eor_tomo">
            <div class="igm-split-even">
              <section class="igm-panel">
                <div class="igm-panel-head">
                  <span class="igm-panel-title">
                    ${formatMathHtml('2D Differential Brightness Temperature Slice $\\delta T_b(x, z)$ [mK]')}
                  </span>
                  <span class="igm-panel-readout" data-slot="igm-slice-readout">
                    Furlanetto, Oh & Briggs (2006)
                  </span>
                </div>
                <div class="igm-canvas-wrap">
                  <canvas role="img" class="igm-canvas" data-slot="igm-eor-slice-canvas" data-cursor="crosshair" aria-label="Igm Eor igm eor midplane slice plot"></canvas>
                </div>
              </section>

              <section class="igm-panel">
                <div class="igm-panel-head">
                  <span class="igm-panel-title">
                    ${formatMathHtml('Mean-Free-Path Ionized Bubble Size Distribution $R\\,dP/dR$')}
                  </span>
                  <span class="igm-panel-readout" data-slot="igm-bubble-readout">
                    Mesinger & Furlanetto (2007)
                  </span>
                </div>
                <div class="igm-canvas-wrap">
                  <canvas role="img" class="igm-canvas" data-slot="igm-eor-bubble-canvas" data-cursor="crosshair" aria-label="Igm Eor igm eor bubble plot"></canvas>
                </div>
              </section>
            </div>
          </div>
        </div>
      </div>
    `;

    this.statusEl = this.el.querySelector('[data-slot="igm-status"]')!;
    this.kpiStripEl = this.el.querySelector('[data-slot="igm-kpi-strip"]')!;
    this.lyaToolbarEl = this.el.querySelector('[data-slot="igm-lya-toolbar"]')!;
    this.eorToolbarEl = this.el.querySelector('[data-slot="igm-eor-toolbar"]')!;
    this.scorecardsEl = this.el.querySelector('[data-slot="igm-scorecards"]')!;
    this.heiiCardEl = this.el.querySelector('[data-slot="igm-heii-card"]')!;
    this.eorLimitsEl = this.el.querySelector('[data-slot="igm-eor-limits"]')!;

    this.p1dCanvas = this.el.querySelector('[data-slot="igm-p1d-canvas"]')!;
    this.skewerCanvas = this.el.querySelector('[data-slot="igm-skewer-canvas"]')!;
    this.tauCanvas = this.el.querySelector('[data-slot="igm-tau-canvas"]')!;
    this.tdeltaCanvas = this.el.querySelector('[data-slot="igm-tdelta-canvas"]')!;
    this.pdfCanvas = this.el.querySelector('[data-slot="igm-pdf-canvas"]')!;
    this.gapCanvas = this.el.querySelector('[data-slot="igm-gap-canvas"]')!;
    this.eorSphCanvas = this.el.querySelector('[data-slot="igm-eor-sph-canvas"]')!;
    this.eorCylCanvas = this.el.querySelector('[data-slot="igm-eor-cyl-canvas"]')!;
    this.eorSliceCanvas = this.el.querySelector('[data-slot="igm-eor-slice-canvas"]')!;
    this.eorBubbleCanvas = this.el.querySelector('[data-slot="igm-eor-bubble-canvas"]')!;
  }

  private bindEvents(): void {
    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) {
        this.close();
      }
    });

    this.el.querySelector('[data-igm-close]')?.addEventListener('click', () => this.close());

    // Tab switching
    this.el.querySelectorAll<HTMLButtonElement>('[data-igm-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.igmTab as IgmEorTabId;
        if (tab && tab !== this.activeTab) {
          uisfx.play('select');
          this.setActiveTab(tab);
        }
      });
    });

    // Ly-alpha source
    const srcSel = this.el.querySelector<HTMLSelectElement>('[data-igm-lya-source]');
    srcSel?.addEventListener('change', () => {
      this.lyaSource = (srcSel.value as IgmSourceId) || 'synthetic_igm';
      uisfx.play('select');
      void this.fetchLya();
    });

    // Ly-alpha redshift slider
    const lyaZInput = this.el.querySelector<HTMLInputElement>('[data-igm-lya-z]');
    const lyaZVal = this.el.querySelector<HTMLElement>('[data-slot="igm-lya-z-val"]');
    lyaZInput?.addEventListener('input', () => {
      this.lyaRedshift = Number(lyaZInput.value);
      if (lyaZVal) lyaZVal.textContent = this.lyaRedshift.toFixed(1);
      this.scheduleFetch('lya');
    });

    // Rescale tau_eff toggle
    const rescaleBtn = this.el.querySelector<HTMLButtonElement>('[data-igm-rescale-tau]');
    rescaleBtn?.addEventListener('click', () => {
      this.rescaleTau = !this.rescaleTau;
      rescaleBtn.classList.toggle('active', this.rescaleTau);
      rescaleBtn.setAttribute('aria-pressed', String(this.rescaleTau));
      rescaleBtn.innerHTML = formatMathHtml(
        `Rescale $\\tau_{\\rm eff}(z)$: ${this.rescaleTau ? 'ON' : 'OFF'}`,
      );
      uisfx.play(this.rescaleTau ? 'toggle-on' : 'toggle-off');
      void this.fetchLya();
    });

    // P_1D unit toggle
    this.el.querySelectorAll<HTMLButtonElement>('[data-igm-p1d-unit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const u = btn.dataset.igmP1dUnit as P1dAxisUnit;
        if (!u || u === this.p1dUnit) return;
        this.p1dUnit = u;
        this.el.querySelectorAll<HTMLButtonElement>('[data-igm-p1d-unit]').forEach((b) => {
          const active = b.dataset.igmP1dUnit === u;
          b.classList.toggle('active', active);
          b.setAttribute('aria-pressed', String(active));
        });
        uisfx.play('select');
        this.drawP1dPlot();
      });
    });

    // 21 cm EoR sliders
    const eorZInput = this.el.querySelector<HTMLInputElement>('[data-igm-eor-z]');
    const eorZVal = this.el.querySelector<HTMLElement>('[data-slot="igm-eor-z-val"]');
    eorZInput?.addEventListener('input', () => {
      this.eorRedshift = Number(eorZInput.value);
      if (eorZVal) eorZVal.textContent = this.eorRedshift.toFixed(1);
      this.scheduleFetch('eor');
    });

    const xhiiInput = this.el.querySelector<HTMLInputElement>('[data-igm-xhii]');
    const xhiiVal = this.el.querySelector<HTMLElement>('[data-slot="igm-xhii-val"]');
    xhiiInput?.addEventListener('input', () => {
      this.meanXHii = Number(xhiiInput.value);
      if (xhiiVal) xhiiVal.textContent = this.meanXHii.toFixed(2);
      this.scheduleFetch('eor');
    });

    const fovInput = this.el.querySelector<HTMLInputElement>('[data-igm-fov]');
    const fovVal = this.el.querySelector<HTMLElement>('[data-slot="igm-fov-val"]');
    fovInput?.addEventListener('input', () => {
      this.fovDeg = Number(fovInput.value);
      if (fovVal) fovVal.textContent = `${this.fovDeg.toFixed(0)}°`;
      this.scheduleFetch('eor');
    });

    // Spin temperature regime buttons
    this.el.querySelectorAll<HTMLButtonElement>('[data-igm-spin]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const regime = btn.dataset.igmSpin as SpinRegimeId;
        if (!regime || regime === this.spinRegime) return;
        this.spinRegime = regime;
        this.el.querySelectorAll<HTMLButtonElement>('[data-igm-spin]').forEach((b) => {
          const active = b.dataset.igmSpin === regime;
          b.classList.toggle('active', active);
          b.setAttribute('aria-pressed', String(active));
        });
        uisfx.play('select');
        void this.fetchEor();
      });
    });

    // RSD toggle
    const rsdBtn = this.el.querySelector<HTMLButtonElement>('[data-igm-rsd]');
    rsdBtn?.addEventListener('click', () => {
      this.includeRsd = !this.includeRsd;
      rsdBtn.classList.toggle('active', this.includeRsd);
      rsdBtn.setAttribute('aria-pressed', String(this.includeRsd));
      rsdBtn.textContent = `RSD: ${this.includeRsd ? 'ON' : 'OFF'}`;
      uisfx.play(this.includeRsd ? 'toggle-on' : 'toggle-off');
      void this.fetchEor();
    });

    // Exports
    this.el.querySelectorAll<HTMLButtonElement>('[data-igm-export]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const kind = btn.dataset.igmExport;
        if (kind === 'csv' || kind === 'latex') {
          void this.handleExport(kind);
        } else if (kind === 'bibtex') {
          this.handleCopyBibtex();
        }
      });
    });

    // ResizeObserver for crisp high-DPI canvases
    const card = this.el.querySelector('.igm-card');
    if (card && typeof ResizeObserver !== 'undefined') {
      this.ro = new ResizeObserver(() => {
        if (this.openState) {
          this.redrawActiveTab();
        }
      });
      this.ro.observe(card);
    }
  }

  private scheduleFetch(which: 'lya' | 'eor'): void {
    if (which === 'lya') {
      this.dirtyLya = true;
    } else {
      this.dirtyEor = true;
    }
    if (this.debounceTimer !== null) {
      window.clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = window.setTimeout(() => {
      this.debounceTimer = null;
      if (which === 'lya') {
        void this.fetchLya();
      } else {
        void this.fetchEor();
      }
    }, 90);
  }

  isOpen(): boolean {
    return this.openState;
  }

  open(tab?: IgmEorTabId): void {
    (this._focusTrap ??= new ModalFocusTrap(this.el)).activate();
    if (tab) {
      this.activeTab = tab;
    }
    this.openState = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    uisfx.play('popover-open');
    this.syncTabChrome();

    const dialog = this.el.querySelector<HTMLElement>('[data-igm-eor-dialog]');
    requestAnimationFrame(() => dialog?.focus());

    void this.ensureInitialLoad();
      this._bindRovingTablists();
  }

  /** Apply recorded macro parameters (redshift, n_skewers, k_min_s_km, k_max_s_km) and recompute. */
  applyMacroParams(params: {
    redshift?: number;
    nSkewers?: number;
    kMinSKm?: number;
    kMaxSKm?: number;
  }): void {
    this.activeTab = 'lya_p1d';
    if (typeof params.redshift === 'number' && Number.isFinite(params.redshift) && params.redshift >= 0) {
      this.lyaRedshift = Number(params.redshift.toFixed(2));
      const lyaZInput = this.el.querySelector<HTMLInputElement>('[data-igm-lya-z]');
      const lyaZVal = this.el.querySelector<HTMLElement>('[data-slot="igm-lya-z-val"]');
      if (lyaZInput) lyaZInput.value = String(this.lyaRedshift);
      if (lyaZVal) lyaZVal.textContent = this.lyaRedshift.toFixed(1);
    }
    if (typeof params.nSkewers === 'number' && Number.isFinite(params.nSkewers) && params.nSkewers > 0) {
      this.lyaSkewers = Math.max(4, Math.min(512, Math.round(params.nSkewers)));
    }
    if (typeof params.kMinSKm === 'number' && Number.isFinite(params.kMinSKm) && params.kMinSKm > 0) {
      this.kMinSKm = params.kMinSKm;
    }
    if (typeof params.kMaxSKm === 'number' && Number.isFinite(params.kMaxSKm) && params.kMaxSKm > 0) {
      this.kMaxSKm = params.kMaxSKm;
    }
    this.syncTabChrome();
    if (this.openState) {
      void this.fetchLya();
    }
  }

  close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    if (this.debounceTimer !== null) {
      window.clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!this.openState) return;
    this.openState = false;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    if (!opts?.silent) {
      uisfx.play('popover-close');
      this.opts.onClose?.();
    }
  }

  setActiveTab(tab: IgmEorTabId): void {
    this.activeTab = tab;
    this.syncTabChrome();
    this.updateKpiStrip();
    requestAnimationFrame(() => this.redrawActiveTab());
  }

  private syncTabChrome(): void {
    syncRovingTablistState(Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-igm-tab]')), (btn) => btn.dataset.igmTab === this.activeTab);
    this.el.querySelectorAll<HTMLElement>('[data-igm-pane]').forEach((pane) => {
      pane.classList.toggle('active', pane.dataset.igmPane === this.activeTab);
    });
    const isLyaTab = this.activeTab === 'lya_p1d' || this.activeTab === 'thermal_tau';
    this.lyaToolbarEl.style.display = isLyaTab ? 'flex' : 'none';
    this.eorToolbarEl.style.display = isLyaTab ? 'none' : 'flex';
  }

  private async ensureInitialLoad(): Promise<void> {
    const tasks: Promise<void>[] = [];
    if (!this.benchmarks) {
      tasks.push(this.fetchBenchmarks());
    }
    if (!this.lyaData || this.dirtyLya) {
      tasks.push(this.fetchLya());
    }
    if (!this.eorData || this.dirtyEor) {
      tasks.push(this.fetchEor());
    }
    if (tasks.length > 0) {
      await Promise.all(tasks);
    } else {
      this.updateKpiStrip();
      this.redrawActiveTab();
    }
  }

  private async fetchBenchmarks(): Promise<void> {
    try {
      const resp = await fetch(`${API_BASE}/api/igm/benchmarks`);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      this.benchmarks = (await resp.json()) as IgmEorBenchmarksBundle;
      if (this.openState) this.redrawActiveTab();
    } catch (err) {
      this.statusEl.textContent = `Benchmark error: ${String(err)}`;
    }
  }

  private async fetchLya(): Promise<void> {
    this.dirtyLya = false;
    this.lyaAbort?.abort();
    const ctrl = new AbortController();
    this.lyaAbort = ctrl;
    const seq = ++this.lyaSeq;
    this.lyaError = null;
    this.statusEl.textContent = 'Computing Ly-alpha FFT...';
    if (!this.lyaData) {
      this.updateKpiStrip();
      this.scorecardsEl.innerHTML = renderSkeletonCardStack({
        label: 'Loading Ly-alpha benchmark scorecards',
        cards: [
          { titleWidth: 52, lineWidths: [82], compact: true },
          { titleWidth: 44, lineWidths: [74], compact: true },
        ],
      });
      this.heiiCardEl.innerHTML = renderSkeletonLines({
        label: 'Loading He II to H I opacity diagnostics',
        widths: [46, 78, 64, 72],
        includeTitle: true,
        compact: true,
      });
    }

    try {
      const resp = await fetch(`${API_BASE}/api/igm/lya-p1d`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({
          source: this.lyaSource,
          redshift: this.lyaRedshift,
          n_skewers: this.lyaSkewers,
          n_pixels: 512,
          box_length_hmpc: 40.0,
          rescale_tau_eff: this.rescaleTau,
          ...(this.kMinSKm !== null ? { k_min_s_km: this.kMinSKm } : {}),
          ...(this.kMaxSKm !== null ? { k_max_s_km: this.kMaxSKm } : {}),
        }),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const json = (await resp.json()) as LyaForestResult;
      if (seq !== this.lyaSeq) return;
      this.lyaData = json;
      this.statusEl.textContent = `Ly-alpha ready (${json.elapsed_ms.toFixed(1)} ms)`;
      this.renderLyaCards();
      this.updateKpiStrip();
      this.redrawActiveTab();
    } catch (err) {
      if ((err as Error).name === 'AbortError' || seq !== this.lyaSeq) return;
      this.lyaError = String(err);
      this.statusEl.textContent = `Error: ${this.lyaError}`;
      if (!this.lyaData) {
        const msg = escapeHtml(this.lyaError);
        this.scorecardsEl.innerHTML = `<div class="igm-score-row">${msg}</div>`;
        this.heiiCardEl.innerHTML = `<div style="font-size:11px;color:var(--text-secondary);">${msg}</div>`;
        this.updateKpiStrip();
      }
    }
  }

  private async fetchEor(): Promise<void> {
    this.dirtyEor = false;
    this.eorAbort?.abort();
    const ctrl = new AbortController();
    this.eorAbort = ctrl;
    const seq = ++this.eorSeq;
    this.eorError = null;
    this.statusEl.textContent = 'Computing 3D 21 cm EoR FFT...';
    if (!this.eorData) {
      this.updateKpiStrip();
      this.eorLimitsEl.innerHTML = renderSkeletonCardStack({
        label: 'Loading 21 cm observatory upper limits',
        cards: [
          { titleWidth: 50, lineWidths: [84], compact: true },
          { titleWidth: 42, lineWidths: [72], compact: true },
        ],
      });
    }

    try {
      const resp = await fetch(`${API_BASE}/api/igm/eor-21cm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({
          redshift: this.eorRedshift,
          grid_n: 32,
          box_size_hmpc: 150.0,
          mean_x_hii: this.meanXHii,
          spin_regime: this.spinRegime,
          fov_deg: this.fovDeg,
          include_rsd: this.includeRsd,
        }),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const json = (await resp.json()) as Eor21cmResult;
      if (seq !== this.eorSeq) return;
      this.eorData = json;
      this.statusEl.textContent = `21 cm EoR ready (${json.elapsed_ms.toFixed(1)} ms)`;
      this.renderEorCards();
      this.updateKpiStrip();
      this.redrawActiveTab();
    } catch (err) {
      if ((err as Error).name === 'AbortError' || seq !== this.eorSeq) return;
      this.eorError = String(err);
      this.statusEl.textContent = `Error: ${this.eorError}`;
      if (!this.eorData) {
        const msg = escapeHtml(this.eorError);
        this.eorLimitsEl.innerHTML = `<div class="igm-score-row">${msg}</div>`;
        this.updateKpiStrip();
      }
    }
  }

  private async handleExport(format: 'csv' | 'latex'): Promise<void> {
    try {
      const resp = await fetch(`${API_BASE}/api/igm/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          format,
          scope: 'combined',
          lya: {
            source: this.lyaSource,
            redshift: this.lyaRedshift,
            rescale_tau_eff: this.rescaleTau,
          },
          eor: {
            redshift: this.eorRedshift,
            mean_x_hii: this.meanXHii,
            spin_regime: this.spinRegime,
            fov_deg: this.fovDeg,
            include_rsd: this.includeRsd,
          },
        }),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = (await resp.json()) as { filename: string; content: string };
      if (format === 'csv') {
        downloadTextFile(data.content, data.filename, 'text/csv;charset=utf-8');
        this.opts.onNotify?.('Exported IGM/EoR CSV', data.filename);
      } else {
        await navigator.clipboard?.writeText(data.content).catch(() => {});
        downloadTextFile(data.content, data.filename, 'application/x-tex;charset=utf-8');
        this.opts.onNotify?.('Exported ApJ LaTeX Table', 'Copied & downloaded .tex');
      }
      uisfx.play('select');
    } catch (err) {
      this.opts.onNotify?.('Export failed', String(err));
    }
  }

  private handleCopyBibtex(): void {
    if (!this.benchmarks) return;
    const text = this.benchmarks.references.map((r) => r.bibtex).join('\n\n');
    void navigator.clipboard?.writeText(text).catch(() => {});
    downloadTextFile(text, 'halosight_igm_eor_references.bib', 'application/x-bibtex;charset=utf-8');
    uisfx.play('select');
    this.opts.onNotify?.('Exported IGM/EoR BibTeX', `${this.benchmarks.references.length} papers`);
  }

  private updateKpiStrip(): void {
    const isLya = this.activeTab === 'lya_p1d' || this.activeTab === 'thermal_tau';
    if (isLya) {
      const d = this.lyaData;
      if (!d) {
        if (this.lyaError) {
          this.kpiStripEl.innerHTML = `<div class="igm-kpi" style="grid-column:1/-1"><span class="igm-kpi-label">Status</span><span class="igm-kpi-val">${escapeHtml(this.lyaError)}</span></div>`;
          return;
        }
        this.kpiStripEl.innerHTML = `<div style="grid-column:1/-1">${renderSkeletonLines({
          label: 'Loading Ly-alpha forest metrics',
          widths: [58, 86],
          includeTitle: true,
          compact: true,
        })}</div>`;
        return;
      }
      this.kpiStripEl.innerHTML = `
        <div class="igm-kpi" data-tip-title="Mean Transmitted Flux" data-tip="Volume-averaged transmitted flux F_bar = <exp(-tau)> across all sightlines.">
          <span class="igm-kpi-label">${formatMathHtml('Mean Flux $\\bar{F}(z)$')}</span>
          <span class="igm-kpi-val">${d.mean_flux.toFixed(4)}</span>
        </div>
        <div class="igm-kpi" data-tip-title="Effective Optical Depth" data-tip="tau_eff = -ln(F_bar). Bisection rescale factor A = ${d.tau_rescale_factor.toFixed(3)}.">
          <span class="igm-kpi-label">${formatMathHtml('$\\tau_{\\rm eff}(z)$ (Rescale $A$)')}</span>
          <span class="igm-kpi-val">${d.tau_eff.toFixed(3)} (${d.tau_rescale_factor.toFixed(2)}x)</span>
        </div>
        <div class="igm-kpi" data-tip-title="Mean-Density IGM Temperature" data-tip="Hui & Gnedin (1997) fitted temperature T_0 at Delta = 1.">
          <span class="igm-kpi-label">${formatMathHtml('Thermal $T_0$ [K]')}</span>
          <span class="igm-kpi-val">${Math.round(d.thermal_state.t0_k).toLocaleString()} ± ${Math.round(d.thermal_state.t0_err_k)}</span>
        </div>
        <div class="igm-kpi" data-tip-title="Temperature-Density Slope" data-tip="Power-law index gamma in T(Delta) = T_0 Delta^(gamma - 1).">
          <span class="igm-kpi-label">${formatMathHtml('Slope $\\gamma$ ($R^2$)')}</span>
          <span class="igm-kpi-val">${d.thermal_state.gamma.toFixed(3)} ± ${d.thermal_state.gamma_err.toFixed(3)}</span>
        </div>
        <div class="igm-kpi" data-tip-title="Longest Dark Gap" data-tip="Maximum contiguous stretch with F < 0.05 in comoving h⁻¹ Mpc.">
          <span class="igm-kpi-label">Max Dark Gap</span>
          <span class="igm-kpi-val">${d.dark_gaps.max_gap_hmpc.toFixed(1)} h⁻¹ Mpc</span>
        </div>
        <div class="igm-kpi" data-tip-title="He II / H I Opacity Ratio" data-tip="Median η = N(He II) / N(H I) = 4 τ(He II) / τ(H I) probing UV background hardness.">
          <span class="igm-kpi-label">${formatMathHtml('He II / H I $\\eta$')}</span>
          <span class="igm-kpi-val">${d.heii_ratio.eta_median.toFixed(0)} [${d.heii_ratio.eta_p16.toFixed(0)}–${d.heii_ratio.eta_p84.toFixed(0)}]</span>
        </div>
      `;
    } else {
      const e = this.eorData;
      if (!e) {
        if (this.eorError) {
          this.kpiStripEl.innerHTML = `<div class="igm-kpi" style="grid-column:1/-1"><span class="igm-kpi-label">Status</span><span class="igm-kpi-val">${escapeHtml(this.eorError)}</span></div>`;
          return;
        }
        this.kpiStripEl.innerHTML = `<div style="grid-column:1/-1">${renderSkeletonLines({
          label: 'Loading 21 cm EoR metrics',
          widths: [56, 84],
          includeTitle: true,
          compact: true,
        })}</div>`;
        return;
      }
      const peakD2 = e.spherical_power.reduce((m, b) => Math.max(m, b.delta2_21_mk2), 0);
      this.kpiStripEl.innerHTML = `
        <div class="igm-kpi" data-tip-title="Global 21 cm Brightness Temperature" data-tip="Volume-averaged differential brightness temperature <delta T_b> in mK.">
          <span class="igm-kpi-label">${formatMathHtml('⟨$\\delta T_b$⟩ [mK]')}</span>
          <span class="igm-kpi-val">${e.tb_mean_mk >= 0 ? '+' : ''}${e.tb_mean_mk.toFixed(2)} mK</span>
        </div>
        <div class="igm-kpi" data-tip-title="21 cm RMS Fluctuation" data-tip="Spatial standard deviation sigma(delta T_b) across the 3D EoR cube.">
          <span class="igm-kpi-label">${formatMathHtml('$\\sigma(\\delta T_b)$ [mK]')}</span>
          <span class="igm-kpi-val">${e.tb_rms_mk.toFixed(2)} mK</span>
        </div>
        <div class="igm-kpi" data-tip-title="Neutral Hydrogen Fraction" data-tip="Volume-averaged neutral fraction x_HI = 1 - x_HII.">
          <span class="igm-kpi-label">${formatMathHtml('$x_{\\rm HI}$ / $x_{\\rm HII}$')}</span>
          <span class="igm-kpi-val">${e.mean_x_hi.toFixed(2)} / ${e.mean_x_hii.toFixed(2)}</span>
        </div>
        <div class="igm-kpi" data-tip-title="Peak 21 cm Power" data-tip="Maximum spherical dimensionless 21 cm power spectrum Δ²₂₁(k) in mK².">
          <span class="igm-kpi-label">${formatMathHtml('Peak $\\Delta^2_{21}(k)$')}</span>
          <span class="igm-kpi-val">${peakD2.toFixed(2)} mK²</span>
        </div>
        <div class="igm-kpi" data-tip-title="Characteristic Bubble Radius" data-tip="Peak of Mesinger & Furlanetto (2007) mean-free-path ionized bubble distribution R dP/dR.">
          <span class="igm-kpi-label">${formatMathHtml('Bubble $R_{\\rm peak}$')}</span>
          <span class="igm-kpi-val">${e.bubble_dist.r_peak_hmpc.toFixed(1)} h⁻¹ Mpc</span>
        </div>
        <div class="igm-kpi" data-tip-title="EoR Window Fraction" data-tip="Fraction of cylindrical modes above the instrument FoV foreground wedge line.">
          <span class="igm-kpi-label">EoR Window Modes</span>
          <span class="igm-kpi-val">${(e.cylindrical_power.eor_window_mode_fraction * 100).toFixed(1)}% (m=${e.cylindrical_power.wedge_slope_fov.toFixed(2)})</span>
        </div>
      `;
    }
  }

  private renderLyaCards(): void {
    const d = this.lyaData;
    if (!d) return;

    const metaEl = this.el.querySelector('[data-slot="igm-lya-meta"]');
    if (metaEl) {
      metaEl.innerHTML = formatMathHtml(
        `${d.n_skewers} skewers | ${d.n_pixels} px | ${d.box_length_hmpc.toFixed(0)} $h^{-1}\\,\\mathrm{Mpc}$ | ${escapeHtml(d.source)}`,
      );
    }

    const gapReadout = this.el.querySelector('[data-slot="igm-gap-readout"]');
    if (gapReadout) {
      gapReadout.textContent = `${d.dark_gaps.total_gaps} gaps | dark ${(d.dark_gaps.dark_pixel_fraction * 100).toFixed(1)}%`;
    }

    const tdReadout = this.el.querySelector('[data-slot="igm-tdelta-readout"]');
    if (tdReadout) {
      tdReadout.innerHTML = formatMathHtml(
        `$T_0 = ${Math.round(d.thermal_state.t0_k).toLocaleString()}\\,\\mathrm{K}$, $\\gamma = ${d.thermal_state.gamma.toFixed(2)}$ ($R^2 = ${d.thermal_state.r_squared.toFixed(2)}$)`,
      );
    }

    // Scorecards
    if (d.scorecards.length === 0) {
      this.scorecardsEl.innerHTML = `<div class="igm-score-row">No overlapping k bins at z = ${d.redshift.toFixed(1)}</div>`;
    } else {
      this.scorecardsEl.innerHTML = d.scorecards
        .map((sc) => {
          const cls =
            sc.status === 'Excellent'
              ? 'igm-badge-ok'
              : sc.status === 'Consistent'
                ? 'igm-badge-warn'
                : 'igm-badge-bad';
          return `
            <div class="igm-score-row">
              <div class="igm-score-meta">
                <span class="igm-score-name">${escapeHtml(sc.label)}</span>
                <span class="igm-score-sub">${formatMathHtml(`$\\chi^2 = ${sc.chi2.toFixed(1)}$ | dof = ${sc.dof} | $\\chi^2_\\nu = ${sc.chi2_reduced.toFixed(2)}$`)}</span>
              </div>
              <span class="igm-badge ${cls}">${escapeHtml(sc.status)}</span>
            </div>
          `;
        })
        .join('');
    }

    // He II / H I opacity ratio card
    const he = d.heii_ratio;
    this.heiiCardEl.innerHTML = `
      <div class="igm-heii-big">${formatMathHtml(`$\\eta = ${he.eta_median.toFixed(0)}$`)}</div>
      <div style="font-size:11px;color:var(--text-secondary);">${escapeHtml(he.regime_label)}</div>
      <div class="igm-heii-grid">
        <div class="igm-heii-cell">
          <div class="igm-heii-cell-k">16th–84th Percentile</div>
          <div class="igm-heii-cell-v">${he.eta_p16.toFixed(0)} – ${he.eta_p84.toFixed(0)}</div>
        </div>
        <div class="igm-heii-cell">
          <div class="igm-heii-cell-k">${formatMathHtml('UV Slope $\\alpha_{\\rm UV}$')}</div>
          <div class="igm-heii-cell-v">${he.uv_slope_alpha.toFixed(2)}</div>
        </div>
        <div class="igm-heii-cell">
          <div class="igm-heii-cell-k">${formatMathHtml('$\\tau_{\\rm eff}$ (He II 304 Å)')}</div>
          <div class="igm-heii-cell-v">${he.tau_heii_eff.toFixed(2)}</div>
        </div>
        <div class="igm-heii-cell">
          <div class="igm-heii-cell-k">${formatMathHtml('$\\tau_{\\rm eff}$ (H I 1216 Å)')}</div>
          <div class="igm-heii-cell-v">${he.tau_hi_eff.toFixed(3)}</div>
        </div>
      </div>
    `;
  }

  private renderEorCards(): void {
    const e = this.eorData;
    if (!e) return;

    const wedgeEl = this.el.querySelector('[data-slot="igm-wedge-readout"]');
    if (wedgeEl) {
      wedgeEl.textContent = `Horizon m=${e.cylindrical_power.wedge_slope_horizon.toFixed(2)} | FoV (${e.cylindrical_power.fov_deg.toFixed(0)}°) m=${e.cylindrical_power.wedge_slope_fov.toFixed(2)}`;
    }

    const sliceEl = this.el.querySelector('[data-slot="igm-slice-readout"]');
    if (sliceEl) {
      sliceEl.innerHTML = formatMathHtml(
        `Range [${e.tb_min_mk.toFixed(1)}, ${e.tb_max_mk.toFixed(1)}] mK | ${e.box_size_hmpc.toFixed(0)} $h^{-1}\\,\\mathrm{Mpc}$`,
      );
    }

    const bubEl = this.el.querySelector('[data-slot="igm-bubble-readout"]');
    if (bubEl) {
      bubEl.innerHTML = formatMathHtml(
        `$R_{\\rm peak} = ${e.bubble_dist.r_peak_hmpc.toFixed(1)}$ | $R_{\\rm mean} = ${e.bubble_dist.r_mean_hmpc.toFixed(1)}\\,h^{-1}\\,\\mathrm{Mpc}$`,
      );
    }

    this.eorLimitsEl.innerHTML = e.limit_scorecards
      .map((sc) => {
        const cls = sc.compatible ? 'igm-badge-ok' : 'igm-badge-bad';
        const label = sc.compatible ? `Compatible (${sc.margin_factor.toFixed(1)}x)` : 'Exceeds Limit';
        return `
          <div class="igm-score-row">
            <div class="igm-score-meta">
              <span class="igm-score-name">${escapeHtml(sc.observatory)} (z=${sc.limit_redshift.toFixed(1)})</span>
              <span class="igm-score-sub">k=${sc.k_h_mpc.toFixed(2)} h/Mpc | Limit < ${sc.upper_limit_mk2.toFixed(0)} mK² | Model ${sc.model_delta2_mk2.toFixed(1)} mK²</span>
            </div>
            <span class="igm-badge ${cls}">${label}</span>
          </div>
        `;
      })
      .join('');
  }

  private themePalette(): {
    isLight: boolean;
    cvd: boolean;
    bg: string;
    grid: string;
    axis: string;
    text: string;
    muted: string;
    primary: string;
    primaryFill: string;
    secondary: string;
    accent1: string;
    accent2: string;
    accent3: string;
  } {
    const state = store.get();
    const isLight = state.theme === 'light';
    const cvd = state.colorblindSafe;
    return {
      isLight,
      cvd,
      bg: isLight ? '#fafaf7' : '#0b0e16',
      grid: isLight ? 'rgba(15,23,42,0.10)' : 'rgba(255,255,255,0.08)',
      axis: isLight ? 'rgba(15,23,42,0.42)' : 'rgba(255,255,255,0.34)',
      text: isLight ? '#0f172a' : '#e5e7eb',
      muted: isLight ? '#475569' : '#94a3b8',
      primary: isLight ? '#0369a1' : '#38bdf8',
      primaryFill: isLight ? 'rgba(3,105,161,0.16)' : 'rgba(56,189,248,0.20)',
      secondary: isLight ? '#b45309' : '#fbbf24',
      accent1: isLight ? '#be123c' : '#fb7185',
      accent2: isLight ? '#047857' : '#34d399',
      accent3: isLight ? '#6d28d9' : '#a78bfa',
    };
  }

  private prepCanvas(canvas: HTMLCanvasElement): {
    ctx: CanvasRenderingContext2D;
    w: number;
    h: number;
  } | null {
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(120, Math.floor(rect.width));
    const h = Math.max(100, Math.floor(rect.height));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w, h };
  }

  private redrawActiveTab(): void {
    if (!this.openState) return;
    switch (this.activeTab) {
      case 'lya_p1d':
        this.drawP1dPlot();
        this.drawSkewerPlot();
        break;
      case 'thermal_tau':
        this.drawTauEffPlot();
        this.drawTDeltaPlot();
        this.drawFluxPdfPlot();
        this.drawDarkGapPlot();
        break;
      case 'eor_power':
        this.drawEorSphericalPlot();
        this.drawEorCylindricalPlot();
        break;
      case 'eor_tomo':
        this.drawEorSlicePlot();
        this.drawEorBubblePlot();
        break;
    }
  }

  // ==========================================================================
  // TAB 1 PLOTS: Ly-alpha P_1D(k) & Sample Skewer
  // ==========================================================================

  private drawP1dPlot(): void {
    const prep = this.prepCanvas(this.p1dCanvas);
    if (!prep) return;
    const { ctx, w, h } = prep;
    const pal = this.themePalette();

    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, w, h);

    const d = this.lyaData;
    if (!d || d.p1d_bins.length === 0) {
      ctx.fillStyle = pal.muted;
      ctx.font = `12px ${UI_SANS}`;
      ctx.fillText('Computing Ly-alpha 1D power spectrum...', 24, h / 2);
      return;
    }

    const pad = { l: 56, r: 18, t: 20, b: 40 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    const isCom = this.p1dUnit === 'comoving';
    const xMin = isCom ? 0.08 : 0.0008;
    const xMax = isCom ? 8.0 : 0.06;
    const yMin = 0.005;
    const yMax = 0.8;

    const lxMin = Math.log10(xMin);
    const lxMax = Math.log10(xMax);
    const lyMin = Math.log10(yMin);
    const lyMax = Math.log10(yMax);

    const toX = (k: number) => pad.l + ((Math.log10(Math.max(k, 1e-9)) - lxMin) / (lxMax - lxMin)) * pw;
    const toY = (v: number) => pad.t + (1 - (Math.log10(Math.max(v, 1e-9)) - lyMin) / (lyMax - lyMin)) * ph;

    // Gridlines
    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 1;
    for (let e = Math.ceil(lxMin); e <= Math.floor(lxMax); e++) {
      const gx = toX(10 ** e);
      ctx.beginPath();
      ctx.moveTo(gx, pad.t);
      ctx.lineTo(gx, pad.t + ph);
      ctx.stroke();
      drawMathText(ctx, `10^{${e}}`, gx, pad.t + ph + 15, {
        color: pal.muted,
        size: 10,
        family: UI_MONO,
        align: 'center',
      });
    }
    for (let e = Math.ceil(lyMin); e <= Math.floor(lyMax); e++) {
      const gy = toY(10 ** e);
      ctx.beginPath();
      ctx.moveTo(pad.l, gy);
      ctx.lineTo(pad.l + pw, gy);
      ctx.stroke();
      drawMathText(ctx, `10^{${e}}`, pad.l - 6, gy + 3, {
        color: pal.muted,
        size: 10,
        family: UI_MONO,
        align: 'right',
      });
    }

    // Plot border
    ctx.strokeStyle = pal.axis;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l, pad.t, pw, ph);
    ctx.clip();

    // Benchmark overlays (nearest z for each survey)
    const legendItems: Array<{ label: string; color: string; shape: 'line' | 'circle' | 'square' | 'diamond' }> = [
      { label: `Model (z = ${d.redshift.toFixed(1)})`, color: pal.primary, shape: 'line' },
    ];

    const drawBenchmark = (
      list: P1dBenchmarkDataset[] | undefined,
      color: string,
      shape: 'circle' | 'square' | 'diamond',
    ) => {
      if (!list || list.length === 0) return;
      const ds = list.reduce((best, cur) =>
        Math.abs(cur.redshift - d.redshift) < Math.abs(best.redshift - d.redshift) ? cur : best,
      );
      legendItems.push({ label: ds.label, color, shape });
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = 1.2;
      for (const pt of ds.points) {
        const kv = isCom ? pt.k_h_mpc : pt.k_s_km;
        const px = toX(kv);
        const py = toY(pt.delta2_1d);
        const pyHi = toY(pt.delta2_1d + pt.delta2_1d_err);
        const pyLo = toY(Math.max(pt.delta2_1d - pt.delta2_1d_err, 1e-4));
        ctx.beginPath();
        ctx.moveTo(px, pyHi);
        ctx.lineTo(px, pyLo);
        ctx.stroke();

        ctx.beginPath();
        if (shape === 'circle') {
          ctx.arc(px, py, 3.2, 0, Math.PI * 2);
          ctx.fill();
        } else if (shape === 'square') {
          ctx.fillRect(px - 2.8, py - 2.8, 5.6, 5.6);
        } else {
          ctx.moveTo(px, py - 3.6);
          ctx.lineTo(px + 3.6, py);
          ctx.lineTo(px, py + 3.6);
          ctx.lineTo(px - 3.6, py);
          ctx.closePath();
          ctx.fill();
        }
      }
    };

    if (this.benchmarks) {
      drawBenchmark(this.benchmarks.desi_edr_fft, pal.secondary, 'circle');
      drawBenchmark(this.benchmarks.desi_edr_qmle, pal.accent2, 'diamond');
      drawBenchmark(this.benchmarks.eboss_dr14, pal.accent1, 'square');
    }

    // Model 1-sigma jackknife band
    const valid = d.p1d_bins.filter((b) => b.delta2_1d > 1e-5);
    if (valid.length >= 2) {
      ctx.fillStyle = pal.primaryFill;
      ctx.beginPath();
      valid.forEach((b, idx) => {
        const px = toX(isCom ? b.k_h_mpc : b.k_s_km);
        const py = toY(b.delta2_1d + b.delta2_1d_err);
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      for (let i = valid.length - 1; i >= 0; i--) {
        const b = valid[i];
        const px = toX(isCom ? b.k_h_mpc : b.k_s_km);
        const py = toY(Math.max(b.delta2_1d - b.delta2_1d_err, 1e-4));
        ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();

      // Model curve
      ctx.strokeStyle = pal.primary;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      valid.forEach((b, idx) => {
        const px = toX(isCom ? b.k_h_mpc : b.k_s_km);
        const py = toY(b.delta2_1d);
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
    }

    ctx.restore();

    // Axis titles
    ctx.fillStyle = pal.text;
    ctx.font = `11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    drawMathText(
      ctx,
      isCom ? 'k_{com} [h Mpc^{-1}]' : 'k_{∥} [s km^{-1}]',
      pad.l + pw / 2,
      h - 8,
      { color: pal.text, size: 11, align: 'center' },
    );

    ctx.save();
    ctx.translate(14, pad.t + ph / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'k_{∥} P_{1D}(k_{∥}) / π', 0, 0, {
      color: pal.text,
      size: 11,
      align: 'center',
    });
    ctx.restore();

    // Legend box (bottom-left inside plot)
    const lx = pad.l + 10;
    const ly = pad.t + ph - legendItems.length * 16 - 8;
    ctx.fillStyle = pal.isLight ? 'rgba(255,255,255,0.86)' : 'rgba(11,14,22,0.82)';
    ctx.strokeStyle = pal.axis;
    ctx.lineWidth = 0.8;
    ctx.fillRect(lx - 4, ly - 4, 178, legendItems.length * 16 + 8);
    ctx.strokeRect(lx - 4, ly - 4, 178, legendItems.length * 16 + 8);

    legendItems.forEach((it, idx) => {
      const y = ly + idx * 16 + 8;
      ctx.strokeStyle = it.color;
      ctx.fillStyle = it.color;
      if (it.shape === 'line') {
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(lx + 2, y);
        ctx.lineTo(lx + 16, y);
        ctx.stroke();
      } else if (it.shape === 'circle') {
        ctx.beginPath();
        ctx.arc(lx + 9, y, 3.2, 0, Math.PI * 2);
        ctx.fill();
      } else if (it.shape === 'square') {
        ctx.fillRect(lx + 6, y - 3, 6, 6);
      } else {
        ctx.beginPath();
        ctx.moveTo(lx + 9, y - 3.6);
        ctx.lineTo(lx + 12.6, y);
        ctx.lineTo(lx + 9, y + 3.6);
        ctx.lineTo(lx + 5.4, y);
        ctx.closePath();
        ctx.fill();
      }
      ctx.fillStyle = pal.text;
      ctx.font = `10px ${UI_SANS}`;
      ctx.textAlign = 'left';
      ctx.fillText(it.label, lx + 22, y + 3.5);
    });
  }

  private drawSkewerPlot(): void {
    const prep = this.prepCanvas(this.skewerCanvas);
    if (!prep) return;
    const { ctx, w, h } = prep;
    const pal = this.themePalette();

    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, w, h);

    const sk = this.lyaData?.sample_skewer;
    if (!sk || sk.v_kms.length < 2) return;

    const pad = { l: 42, r: 12, t: 14, b: 30 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;
    const vMax = sk.v_kms[sk.v_kms.length - 1] || 1;
    const toX = (v: number) => pad.l + (v / vMax) * pw;
    const toY = (f: number) => pad.t + (1 - Math.max(0, Math.min(1.05, f)) / 1.05) * ph;

    // Grid & dark-gap threshold
    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 1;
    for (const fv of [0.0, 0.5, 1.0]) {
      const y = toY(fv);
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(pad.l + pw, y);
      ctx.stroke();
      ctx.fillStyle = pal.muted;
      ctx.font = `9.5px ${UI_MONO}`;
      ctx.textAlign = 'right';
      ctx.fillText(fv.toFixed(1), pad.l - 5, y + 3);
    }

    // F = 0.05 dark-gap line
    ctx.save();
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = pal.accent1;
    ctx.lineWidth = 1;
    const yGap = toY(0.05);
    ctx.beginPath();
    ctx.moveTo(pad.l, yGap);
    ctx.lineTo(pad.l + pw, yGap);
    ctx.stroke();
    ctx.restore();

    // He II flux
    ctx.strokeStyle = pal.accent3;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    sk.v_kms.forEach((v, i) => {
      const x = toX(v);
      const y = toY(sk.flux_heii[i]);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // H I Ly-alpha flux
    ctx.strokeStyle = pal.primary;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    sk.v_kms.forEach((v, i) => {
      const x = toX(v);
      const y = toY(sk.flux_hi[i]);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    ctx.strokeStyle = pal.axis;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    ctx.fillStyle = pal.muted;
    ctx.font = `10px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText(`Velocity [0 to ${Math.round(vMax)} km/s]`, pad.l + pw / 2, h - 7);
  }

  // ==========================================================================
  // TAB 2 PLOTS: tau_eff(z), T-Delta Contour, Flux PDF, Dark Gaps
  // ==========================================================================

  private drawTauEffPlot(): void {
    const prep = this.prepCanvas(this.tauCanvas);
    if (!prep) return;
    const { ctx, w, h } = prep;
    const pal = this.themePalette();

    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, w, h);

    const d = this.lyaData;
    if (!d) return;

    const pad = { l: 48, r: 16, t: 16, b: 36 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    const zMin = 2.0;
    const zMax = 6.2;
    const tMin = 0.0;
    const tMax = 6.0;
    const toX = (z: number) => pad.l + ((z - zMin) / (zMax - zMin)) * pw;
    const toY = (t: number) => pad.t + (1 - (t - tMin) / (tMax - tMin)) * ph;

    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 1;
    for (let z = 2; z <= 6; z++) {
      const gx = toX(z);
      ctx.beginPath();
      ctx.moveTo(gx, pad.t);
      ctx.lineTo(gx, pad.t + ph);
      ctx.stroke();
      ctx.fillStyle = pal.muted;
      ctx.font = `10px ${UI_MONO}`;
      ctx.textAlign = 'center';
      ctx.fillText(z.toFixed(1), gx, pad.t + ph + 14);
    }
    for (let t = 0; t <= 6; t += 1) {
      const gy = toY(t);
      ctx.beginPath();
      ctx.moveTo(pad.l, gy);
      ctx.lineTo(pad.l + pw, gy);
      ctx.stroke();
      ctx.fillStyle = pal.muted;
      ctx.font = `10px ${UI_MONO}`;
      ctx.textAlign = 'right';
      ctx.fillText(t.toFixed(0), pad.l - 6, gy + 3);
    }

    // Smooth empirical track
    ctx.strokeStyle = pal.primary;
    ctx.lineWidth = 2;
    ctx.beginPath();
    d.tau_evolution_track.forEach((pt, idx) => {
      const x = toX(pt.redshift);
      const y = toY(Math.min(pt.tau_eff_empirical, tMax));
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Becker+13 & Bosman+22 points
    const plotPts = (pts: TauEffBenchmarkPoint[] | undefined, color: string) => {
      if (!pts) return;
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = 1.2;
      for (const p of pts) {
        const x = toX(p.redshift);
        const y = toY(p.tau_eff);
        const yHi = toY(Math.min(p.tau_eff + p.tau_eff_err, tMax));
        const yLo = toY(Math.max(p.tau_eff - p.tau_eff_err, tMin));
        ctx.beginPath();
        ctx.moveTo(x, yHi);
        ctx.lineTo(x, yLo);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(x, y, 3, 0, Math.PI * 2);
        ctx.fill();
      }
    };
    if (this.benchmarks) {
      plotPts(this.benchmarks.tau_eff_becker13, pal.secondary);
      plotPts(this.benchmarks.tau_eff_bosman22, pal.accent1);
    }

    // Active simulation point (star/ring)
    const ax = toX(d.redshift);
    const ay = toY(Math.min(d.tau_eff, tMax));
    ctx.strokeStyle = pal.accent2;
    ctx.fillStyle = pal.accent2;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(ax, ay, 5.5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(ax, ay, 2.5, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = pal.axis;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    drawMathText(ctx, 'Redshift z', pad.l + pw / 2, h - 7, {
      color: pal.text,
      size: 10.5,
      align: 'center',
    });
    ctx.save();
    ctx.translate(13, pad.t + ph / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'τ_{eff}(z)', 0, 0, { color: pal.text, size: 10.5, align: 'center' });
    ctx.restore();

    // Compact legend top-left
    const lx = pad.l + 10;
    const ly = pad.t + 14;
    const rows = [
      { c: pal.secondary, t: 'Becker+13 (SDSS DR7)' },
      { c: pal.accent1, t: 'Bosman+22 (XQR-30)' },
      { c: pal.accent2, t: `Active z=${d.redshift.toFixed(1)} (tau=${d.tau_eff.toFixed(2)})` },
    ];
    rows.forEach((r, idx) => {
      ctx.fillStyle = r.c;
      ctx.beginPath();
      ctx.arc(lx + 4, ly + idx * 14, 3, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = pal.text;
      ctx.font = `10px ${UI_SANS}`;
      ctx.textAlign = 'left';
      ctx.fillText(r.t, lx + 12, ly + idx * 14 + 3);
    });
  }

  private drawTDeltaPlot(): void {
    const prep = this.prepCanvas(this.tdeltaCanvas);
    if (!prep) return;
    const { ctx, w, h } = prep;
    const pal = this.themePalette();

    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, w, h);

    const ts = this.lyaData?.thermal_state;
    if (!ts || ts.hist_2d.length === 0) return;

    const pad = { l: 48, r: 16, t: 16, b: 36 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    const { grid_nx: nx, grid_ny: ny, log_delta_min: x0, log_delta_max: x1, log_t_min: y0, log_t_max: y1 } = ts;
    const cmap = pal.cvd ? CMAP_CIVIDIS : CMAP_INFERNO;

    // Draw 2D density-temperature histogram cells
    const cw = pw / nx;
    const ch = ph / ny;
    for (let iy = 0; iy < ny; iy++) {
      for (let ix = 0; ix < nx; ix++) {
        const val = ts.hist_2d[iy * nx + ix];
        if (val <= 0.002) continue;
        const norm = Math.pow(val, 0.45);
        const [r, g, b] = sampleRgb(cmap, norm);
        ctx.fillStyle = `rgb(${r},${g},${b})`;
        const px = pad.l + ix * cw;
        const py = pad.t + ph - (iy + 1) * ch;
        ctx.fillRect(px, py, cw + 0.6, ch + 0.6);
      }
    }

    const toX = (ld: number) => pad.l + ((ld - x0) / (x1 - x0)) * pw;
    const toY = (lt: number) => pad.t + (1 - (lt - y0) / (y1 - y0)) * ph;

    // Fit range vertical guides (-0.5 and +0.5)
    ctx.save();
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = pal.isLight ? 'rgba(15,23,42,0.45)' : 'rgba(255,255,255,0.38)';
    ctx.lineWidth = 1;
    for (const ld of [-0.5, 0.5]) {
      const gx = toX(ld);
      ctx.beginPath();
      ctx.moveTo(gx, pad.t);
      ctx.lineTo(gx, pad.t + ph);
      ctx.stroke();
    }
    ctx.restore();

    // Fitted Hui & Gnedin (1997) power law line
    const logT0 = Math.log10(Math.max(ts.t0_k, 100));
    const slope = ts.gamma - 1.0;
    ctx.strokeStyle = pal.isLight ? '#0f172a' : '#38bdf8';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(toX(-0.8), toY(logT0 + slope * -0.8));
    ctx.lineTo(toX(1.2), toY(logT0 + slope * 1.2));
    ctx.stroke();

    // Ticks
    ctx.strokeStyle = pal.axis;
    ctx.strokeRect(pad.l, pad.t, pw, ph);
    ctx.fillStyle = pal.muted;
    ctx.font = `10px ${UI_MONO}`;
    for (const ld of [-1.0, 0.0, 1.0, 2.0]) {
      const gx = toX(ld);
      ctx.textAlign = 'center';
      ctx.fillText(ld.toFixed(0), gx, pad.t + ph + 14);
    }
    for (const lt of [3.5, 4.0, 4.5, 5.0, 5.5]) {
      const gy = toY(lt);
      ctx.textAlign = 'right';
      ctx.fillText(lt.toFixed(1), pad.l - 5, gy + 3);
    }

    drawMathText(ctx, 'log10(Δ)', pad.l + pw / 2, h - 7, {
      color: pal.text,
      size: 10.5,
      align: 'center',
    });
    ctx.save();
    ctx.translate(13, pad.t + ph / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'log10(T / K)', 0, 0, { color: pal.text, size: 10.5, align: 'center' });
    ctx.restore();
  }

  private drawFluxPdfPlot(): void {
    const prep = this.prepCanvas(this.pdfCanvas);
    if (!prep) return;
    const { ctx, w, h } = prep;
    const pal = this.themePalette();

    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, w, h);

    const pdf = this.lyaData?.flux_pdf;
    if (!pdf || pdf.length === 0) return;

    const pad = { l: 38, r: 10, t: 12, b: 28 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;
    const yMax = Math.max(1.5, ...pdf.map((b) => b.pdf)) * 1.12;
    const bw = pw / pdf.length;

    ctx.fillStyle = pal.primaryFill;
    ctx.strokeStyle = pal.primary;
    ctx.lineWidth = 1.2;
    pdf.forEach((b, i) => {
      const bh = (b.pdf / yMax) * ph;
      const x = pad.l + i * bw;
      const y = pad.t + ph - bh;
      ctx.fillRect(x + 1, y, Math.max(2, bw - 2), bh);
      ctx.strokeRect(x + 1, y, Math.max(2, bw - 2), bh);
    });

    ctx.strokeStyle = pal.axis;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    ctx.fillStyle = pal.muted;
    ctx.font = `9.5px ${UI_MONO}`;
    ctx.textAlign = 'center';
    for (const f of [0.0, 0.5, 1.0]) {
      ctx.fillText(f.toFixed(1), pad.l + f * pw, pad.t + ph + 12);
    }
    ctx.textAlign = 'right';
    ctx.fillText(yMax.toFixed(1), pad.l - 4, pad.t + 8);
    ctx.fillText('0.0', pad.l - 4, pad.t + ph);
    ctx.textAlign = 'center';
    ctx.fillText('Transmitted Flux F', pad.l + pw / 2, h - 4);
  }

  private drawDarkGapPlot(): void {
    const prep = this.prepCanvas(this.gapCanvas);
    if (!prep) return;
    const { ctx, w, h } = prep;
    const pal = this.themePalette();

    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, w, h);

    const dg = this.lyaData?.dark_gaps;
    if (!dg || dg.bins.length === 0) return;

    const pad = { l: 38, r: 10, t: 12, b: 28 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;
    const maxFrac = Math.max(0.1, ...dg.bins.map((b) => b.fraction)) * 1.15;
    const bw = pw / dg.bins.length;

    ctx.fillStyle = pal.isLight ? 'rgba(190,18,60,0.20)' : 'rgba(251,113,133,0.24)';
    ctx.strokeStyle = pal.accent1;
    ctx.lineWidth = 1.2;
    dg.bins.forEach((b, i) => {
      const bh = (b.fraction / maxFrac) * ph;
      const x = pad.l + i * bw;
      const y = pad.t + ph - bh;
      ctx.fillRect(x + 1, y, Math.max(2, bw - 2), bh);
      ctx.strokeRect(x + 1, y, Math.max(2, bw - 2), bh);
    });

    ctx.strokeStyle = pal.axis;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    const maxL = dg.bins[dg.bins.length - 1].length_max_hmpc;
    ctx.fillStyle = pal.muted;
    ctx.font = `9.5px ${UI_MONO}`;
    ctx.textAlign = 'left';
    ctx.fillText('0', pad.l, pad.t + ph + 12);
    ctx.textAlign = 'right';
    ctx.fillText(`${maxL.toFixed(0)}`, pad.l + pw, pad.t + ph + 12);
    ctx.fillText(`${(maxFrac * 100).toFixed(0)}%`, pad.l - 4, pad.t + 8);
    drawMathText(ctx, 'Gap Length [h^{-1} Mpc]', pad.l + pw / 2, h - 4, {
      color: pal.muted,
      size: 9.5,
      align: 'center',
    });
  }

  // ==========================================================================
  // TAB 3 PLOTS: 21 cm Spherical Delta^2_21(k) & 2D Cylindrical Wedge
  // ==========================================================================

  private drawEorSphericalPlot(): void {
    const prep = this.prepCanvas(this.eorSphCanvas);
    if (!prep) return;
    const { ctx, w, h } = prep;
    const pal = this.themePalette();

    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, w, h);

    const e = this.eorData;
    if (!e || e.spherical_power.length === 0) return;

    const pad = { l: 54, r: 16, t: 18, b: 38 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    const lxMin = Math.log10(0.04);
    const lxMax = Math.log10(1.2);
    const lyMin = Math.log10(0.1);
    const lyMax = Math.log10(4.0e4);

    const toX = (k: number) => pad.l + ((Math.log10(Math.max(k, 1e-6)) - lxMin) / (lxMax - lxMin)) * pw;
    const toY = (v: number) => pad.t + (1 - (Math.log10(Math.max(v, 1e-6)) - lyMin) / (lyMax - lyMin)) * ph;

    // Grid
    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 1;
    for (const kv of [0.05, 0.1, 0.2, 0.5, 1.0]) {
      const gx = toX(kv);
      ctx.beginPath();
      ctx.moveTo(gx, pad.t);
      ctx.lineTo(gx, pad.t + ph);
      ctx.stroke();
      ctx.fillStyle = pal.muted;
      ctx.font = `10px ${UI_MONO}`;
      ctx.textAlign = 'center';
      ctx.fillText(kv.toString(), gx, pad.t + ph + 14);
    }
    for (let ep = -1; ep <= 4; ep++) {
      const gy = toY(10 ** ep);
      ctx.beginPath();
      ctx.moveTo(pad.l, gy);
      ctx.lineTo(pad.l + pw, gy);
      ctx.stroke();
      drawMathText(ctx, `10^{${ep}}`, pad.l - 6, gy + 3, {
        color: pal.muted,
        size: 10,
        family: UI_MONO,
        align: 'right',
      });
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l, pad.t, pw, ph);
    ctx.clip();

    // SKA1-Low 1000-hr thermal noise sensitivity curve (Koopmans et al. 2015)
    const skaCurve = this.benchmarks?.ska1_low_sensitivity;
    if (skaCurve && skaCurve.length >= 2) {
      ctx.save();
      ctx.setLineDash([5, 4]);
      ctx.strokeStyle = pal.accent2;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      skaCurve.forEach((pt, idx) => {
        const px = toX(pt.k_h_mpc);
        const py = toY(pt.delta2_sens_mk2);
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
      ctx.restore();
    }

    // Observational upper-limit downward arrows (HERA, LOFAR, MWA)
    if (this.benchmarks) {
      for (const lim of this.benchmarks.eor_21cm_limits) {
        const color =
          lim.observatory.includes('HERA')
            ? pal.accent1
            : lim.observatory.includes('LOFAR')
              ? pal.accent3
              : pal.secondary;
        const px = toX(lim.k_h_mpc);
        const py = toY(lim.delta2_upper_mk2);
        ctx.strokeStyle = color;
        ctx.fillStyle = color;
        ctx.lineWidth = 1.6;
        // Horizontal bar + downward arrow
        ctx.beginPath();
        ctx.moveTo(px - 5, py);
        ctx.lineTo(px + 5, py);
        ctx.moveTo(px, py);
        ctx.lineTo(px, py + 12);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(px, py + 14);
        ctx.lineTo(px - 3.5, py + 8);
        ctx.lineTo(px + 3.5, py + 8);
        ctx.closePath();
        ctx.fill();
      }
    }

    // Model Delta^2_21(k)
    const valid = e.spherical_power.filter((b) => b.delta2_21_mk2 > 1e-4);
    if (valid.length >= 2) {
      ctx.fillStyle = pal.primaryFill;
      ctx.beginPath();
      valid.forEach((b, idx) => {
        const px = toX(b.k_h_mpc);
        const py = toY(b.delta2_21_mk2 + b.delta2_21_err_mk2);
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      for (let i = valid.length - 1; i >= 0; i--) {
        const b = valid[i];
        ctx.lineTo(toX(b.k_h_mpc), toY(Math.max(b.delta2_21_mk2 - b.delta2_21_err_mk2, 0.05)));
      }
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = pal.primary;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      valid.forEach((b, idx) => {
        const px = toX(b.k_h_mpc);
        const py = toY(b.delta2_21_mk2);
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
    } else {
      ctx.fillStyle = pal.muted;
      ctx.font = `11px ${UI_SANS}`;
      ctx.textAlign = 'center';
      drawMathText(ctx, 'Null 21 cm signal (δT_{b} = 0)', pad.l + pw / 2, pad.t + ph / 2, { align: 'center', size: 11, color: pal.muted });
    }

    ctx.restore();

    ctx.strokeStyle = pal.axis;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    drawMathText(ctx, 'k [h Mpc^{-1}]', pad.l + pw / 2, h - 8, {
      color: pal.text,
      size: 10.5,
      align: 'center',
    });
    ctx.save();
    ctx.translate(13, pad.t + ph / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Δ^{2}_{21}(k) [mK^{2}]', 0, 0, {
      color: pal.text,
      size: 10.5,
      align: 'center',
    });
    ctx.restore();

    // Legend
    const leg = [
      { c: pal.primary, t: `Model z=${e.redshift.toFixed(1)} (x_HII=${e.mean_x_hii.toFixed(2)})` },
      { c: pal.accent1, t: 'HERA Phase I (Abdurashidova+23)' },
      { c: pal.accent3, t: 'LOFAR (Mertens+20)' },
      { c: pal.secondary, t: 'MWA (Trott+20)' },
      { c: pal.accent2, t: 'SKA1-Low 1000 hr (Koopmans+15)' },
    ];
    leg.forEach((it, idx) => {
      const y = pad.t + 14 + idx * 14;
      ctx.fillStyle = it.c;
      ctx.fillRect(pad.l + 8, y - 4, 8, 4);
      ctx.fillStyle = pal.text;
      ctx.font = `9.5px ${UI_SANS}`;
      ctx.textAlign = 'left';
      ctx.fillText(it.t, pad.l + 20, y + 1);
    });
  }

  private drawEorCylindricalPlot(): void {
    const prep = this.prepCanvas(this.eorCylCanvas);
    if (!prep) return;
    const { ctx, w, h } = prep;
    const pal = this.themePalette();

    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, w, h);

    const cyl = this.eorData?.cylindrical_power;
    if (!cyl || cyl.p21_grid.length === 0) return;

    const pad = { l: 54, r: 18, t: 20, b: 40 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    const positiveVals = cyl.p21_grid.filter((v) => v > 1e-8).map((v) => Math.log10(v));
    const vMin = positiveVals.length > 0 ? Math.min(...positiveVals) : 0;
    const vMax = positiveVals.length > 0 ? Math.max(...positiveVals) : 4;
    const span = Math.max(vMax - vMin, 1.0);

    const cmap = pal.cvd ? CMAP_CIVIDIS : CMAP_INFERNO;
    const cw = pw / cyl.n_perp;
    const ch = ph / cyl.n_par;

    for (let iy = 0; iy < cyl.n_par; iy++) {
      for (let ix = 0; ix < cyl.n_perp; ix++) {
        const val = cyl.p21_grid[iy * cyl.n_perp + ix];
        const t = val > 1e-8 ? (Math.log10(val) - vMin) / span : 0;
        const [r, g, b] = sampleRgb(cmap, t);
        ctx.fillStyle = `rgb(${r},${g},${b})`;
        ctx.fillRect(pad.l + ix * cw, pad.t + ph - (iy + 1) * ch, cw + 0.6, ch + 0.6);
      }
    }

    const kpMin = cyl.k_perp_centers[0] * 0.88;
    const kpMax = cyl.k_perp_centers[cyl.n_perp - 1] * 1.12;
    const lkMin = Math.log10(kpMin);
    const lkMax = Math.log10(kpMax);
    const toX = (k: number) => pad.l + ((Math.log10(Math.max(k, 1e-6)) - lkMin) / (lkMax - lkMin)) * pw;
    const toY = (k: number) => pad.t + (1 - (Math.log10(Math.max(k, 1e-6)) - lkMin) / (lkMax - lkMin)) * ph;

    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l, pad.t, pw, ph);
    ctx.clip();

    const drawWedgeLine = (slope: number, color: string, dashed: boolean) => {
      ctx.save();
      if (dashed) ctx.setLineDash([6, 4]);
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      for (let i = 0; i <= 40; i++) {
        const kPerp = 10 ** (lkMin + (i / 40) * (lkMax - lkMin));
        const kPar = slope * kPerp;
        const px = toX(kPerp);
        const py = toY(kPar);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
      ctx.restore();
    };

    // Horizon limit (90 deg, dashed white/gold) and FoV line (solid cyan)
    drawWedgeLine(cyl.wedge_slope_horizon, '#fbbf24', true);
    drawWedgeLine(cyl.wedge_slope_fov, '#38bdf8', false);

    // Region annotations with translucent dark scrims for WCAG AA contrast on bright colormap cells
    ctx.font = `bold 11px ${UI_SANS}`;
    const eorLabel = 'EoR Window (Clean)';
    const wedgeLabel = 'Foreground Wedge';
    const eorW = ctx.measureText(eorLabel).width;
    const wedgeW = ctx.measureText(wedgeLabel).width;
    ctx.fillStyle = 'rgba(10, 14, 22, 0.72)';
    ctx.fillRect(pad.l + 6, pad.t + 8, eorW + 8, 17);
    ctx.fillRect(pad.l + pw - wedgeW - 14, pad.t + ph - 24, wedgeW + 8, 17);
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'left';
    ctx.fillText(eorLabel, pad.l + 10, pad.t + 20);
    ctx.fillStyle = '#fde68a';
    ctx.textAlign = 'right';
    ctx.fillText(wedgeLabel, pad.l + pw - 10, pad.t + ph - 12);

    ctx.restore();

    ctx.strokeStyle = pal.axis;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    ctx.fillStyle = pal.muted;
    ctx.font = `10px ${UI_MONO}`;
    for (const kv of [0.05, 0.1, 0.2, 0.5]) {
      if (kv >= kpMin && kv <= kpMax) {
        ctx.textAlign = 'center';
        ctx.fillText(kv.toString(), toX(kv), pad.t + ph + 14);
        ctx.textAlign = 'right';
        ctx.fillText(kv.toString(), pad.l - 5, toY(kv) + 3);
      }
    }

    drawMathText(ctx, 'k_{⊥} [h Mpc^{-1}]', pad.l + pw / 2, h - 8, {
      color: pal.text,
      size: 10.5,
      align: 'center',
    });
    ctx.save();
    ctx.translate(14, pad.t + ph / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'k_{∥} [h Mpc^{-1}]', 0, 0, {
      color: pal.text,
      size: 10.5,
      align: 'center',
    });
    ctx.restore();
  }

  // ==========================================================================
  // TAB 4 PLOTS: 2D delta T_b Slice & Bubble Size Distribution R dP/dR
  // ==========================================================================

  private drawEorSlicePlot(): void {
    const prep = this.prepCanvas(this.eorSliceCanvas);
    if (!prep) return;
    const { ctx, w, h } = prep;
    const pal = this.themePalette();

    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, w, h);

    const e = this.eorData;
    if (!e || e.slice_tb_mk.length === 0) return;

    const pad = { l: 42, r: 58, t: 18, b: 36 };
    const side = Math.max(80, Math.min(w - pad.l - pad.r, h - pad.t - pad.b));
    const ox = pad.l + (w - pad.l - pad.r - side) / 2;
    const oy = pad.t + (h - pad.t - pad.b - side) / 2;

    const n = e.grid_n;
    const cell = side / n;
    const absMax = Math.max(25.0, Math.abs(e.tb_min_mk), Math.abs(e.tb_max_mk));
    const cmap = pal.cvd ? CMAP_CIVIDIS : CMAP_EOR_DIVERGING;

    for (let iy = 0; iy < n; iy++) {
      for (let ix = 0; ix < n; ix++) {
        const tb = e.slice_tb_mk[iy * n + ix];
        const t = 0.5 + 0.5 * (tb / absMax);
        const [r, g, b] = sampleRgb(cmap, t);
        ctx.fillStyle = `rgb(${r},${g},${b})`;
        ctx.fillRect(ox + ix * cell, oy + (n - 1 - iy) * cell, cell + 0.6, cell + 0.6);
      }
    }

    // Draw ionized bubble boundary highlights (where x_HII transitions across 0.5)
    ctx.strokeStyle = 'rgba(255,255,255,0.42)';
    ctx.lineWidth = 0.8;
    for (let iy = 0; iy < n; iy++) {
      for (let ix = 0; ix < n; ix++) {
        const cur = e.slice_x_hii[iy * n + ix] > 0.5;
        const px = ox + ix * cell;
        const py = oy + (n - 1 - iy) * cell;
        if (ix + 1 < n && (e.slice_x_hii[iy * n + (ix + 1)] > 0.5) !== cur) {
          ctx.beginPath();
          ctx.moveTo(px + cell, py);
          ctx.lineTo(px + cell, py + cell);
          ctx.stroke();
        }
        if (iy + 1 < n && (e.slice_x_hii[(iy + 1) * n + ix] > 0.5) !== cur) {
          ctx.beginPath();
          ctx.moveTo(px, py);
          ctx.lineTo(px + cell, py);
          ctx.stroke();
        }
      }
    }

    ctx.strokeStyle = pal.axis;
    ctx.strokeRect(ox, oy, side, side);

    // Colorbar on right
    const cbX = ox + side + 12;
    const cbW = 12;
    for (let i = 0; i < side; i++) {
      const t = 1 - i / side;
      const [r, g, b] = sampleRgb(cmap, t);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(cbX, oy + i, cbW, 1.5);
    }
    ctx.strokeStyle = pal.axis;
    ctx.strokeRect(cbX, oy, cbW, side);

    ctx.fillStyle = pal.muted;
    ctx.font = `9.5px ${UI_MONO}`;
    ctx.textAlign = 'left';
    ctx.fillText(`+${absMax.toFixed(0)}`, cbX + cbW + 4, oy + 8);
    ctx.fillText('0 mK', cbX + cbW + 4, oy + side / 2 + 3);
    ctx.fillText(`-${absMax.toFixed(0)}`, cbX + cbW + 4, oy + side);

    drawMathText(ctx, `x [0 to ${e.box_size_hmpc.toFixed(0)} h^{-1} Mpc]`, ox + side / 2, oy + side + 20, {
      color: pal.text,
      size: 10.5,
      align: 'center',
    });
  }

  private drawEorBubblePlot(): void {
    const prep = this.prepCanvas(this.eorBubbleCanvas);
    if (!prep) return;
    const { ctx, w, h } = prep;
    const pal = this.themePalette();

    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, w, h);

    const bd = this.eorData?.bubble_dist;
    if (!bd || bd.bins.length === 0) return;

    const pad = { l: 50, r: 16, t: 18, b: 38 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    const rMin = bd.bins[0].r_min_hmpc;
    const rMax = bd.bins[bd.bins.length - 1].r_max_hmpc;
    const lrMin = Math.log10(Math.max(rMin, 0.5));
    const lrMax = Math.log10(Math.max(rMax, 50));
    const yMax = Math.max(0.25, ...bd.bins.map((b) => b.r_dp_dr)) * 1.18;

    const toX = (r: number) => pad.l + ((Math.log10(Math.max(r, 0.1)) - lrMin) / (lrMax - lrMin)) * pw;
    const toY = (v: number) => pad.t + (1 - v / yMax) * ph;

    // Gridlines
    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 1;
    for (const rv of [2, 5, 10, 20, 50, 100]) {
      if (rv >= rMin && rv <= rMax) {
        const gx = toX(rv);
        ctx.beginPath();
        ctx.moveTo(gx, pad.t);
        ctx.lineTo(gx, pad.t + ph);
        ctx.stroke();
        ctx.fillStyle = pal.muted;
        ctx.font = `10px ${UI_MONO}`;
        ctx.textAlign = 'center';
        ctx.fillText(rv.toString(), gx, pad.t + ph + 14);
      }
    }
    for (let i = 0; i <= 4; i++) {
      const yv = (i / 4) * yMax;
      const gy = toY(yv);
      ctx.beginPath();
      ctx.moveTo(pad.l, gy);
      ctx.lineTo(pad.l + pw, gy);
      ctx.stroke();
      ctx.fillStyle = pal.muted;
      ctx.font = `10px ${UI_MONO}`;
      ctx.textAlign = 'right';
      ctx.fillText(yv.toFixed(2), pad.l - 5, gy + 3);
    }

    if (bd.n_rays > 0) {
      // Filled area under R dP/dR curve
      ctx.fillStyle = pal.primaryFill;
      ctx.beginPath();
      ctx.moveTo(toX(bd.bins[0].r_center_hmpc), pad.t + ph);
      bd.bins.forEach((b) => {
        ctx.lineTo(toX(b.r_center_hmpc), toY(b.r_dp_dr));
      });
      ctx.lineTo(toX(bd.bins[bd.bins.length - 1].r_center_hmpc), pad.t + ph);
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = pal.primary;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      bd.bins.forEach((b, i) => {
        const px = toX(b.r_center_hmpc);
        const py = toY(b.r_dp_dr);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();

      // Peak & Mean vertical lines
      ctx.save();
      ctx.setLineDash([4, 3]);
      ctx.strokeStyle = pal.secondary;
      ctx.lineWidth = 1.6;
      const xPeak = toX(bd.r_peak_hmpc);
      ctx.beginPath();
      ctx.moveTo(xPeak, pad.t);
      ctx.lineTo(xPeak, pad.t + ph);
      ctx.stroke();
      ctx.restore();

      drawMathText(
        ctx,
        `R_{peak} = ${bd.r_peak_hmpc.toFixed(1)} h^{-1} Mpc`,
        Math.min(xPeak + 5, pad.l + pw - 135),
        pad.t + 16,
        { color: pal.secondary, size: 10, family: UI_MONO, align: 'left' },
      );
    } else {
      ctx.fillStyle = pal.muted;
      ctx.font = `11px ${UI_SANS}`;
      ctx.textAlign = 'center';
      drawMathText(ctx, 'Fully neutral box (x_{HII} = 0.00): no ionized bubbles', pad.l + pw / 2, pad.t + ph / 2, { align: 'center', size: 11, color: pal.muted });
    }

    ctx.strokeStyle = pal.axis;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    drawMathText(ctx, 'Ionized Bubble Radius R [h^{-1} Mpc]', pad.l + pw / 2, h - 8, {
      color: pal.text,
      size: 10.5,
      align: 'center',
    });
    ctx.save();
    ctx.translate(14, pad.t + ph / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'R dP / dR', 0, 0, { color: pal.text, size: 10.5, align: 'center' });
    ctx.restore();
  }

  destroy(): void {
    this._unbindRovingTablists();
    if (this.debounceTimer !== null) {
      window.clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.ro?.disconnect();
    this.unsubStore?.();
    this.lyaAbort?.abort();
    this.eorAbort?.abort();
  }
}
