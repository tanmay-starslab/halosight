/**
 * Wave 54A (GitHub Issue #220) — Automated Blind Absorption-Line Finder,
 * Doublet Identifier & BIC Multi-Component Voigt Fitter (`BlindFinderModal`).
 *
 * 4 crisp high-DPI `<canvas>` & publication-table tabs with `formatMathHtml` / `drawMathText`,
 * universal `data-tip-*` tooltips, and WCAG AAA Dark Obsidian & Light Alabaster contrast:
 *   1. Continuum & Matched-Filter Detections
 *   2. Doublet Redshift Ranker
 *   3. BIC Auto-Voigt Deblender
 *   4. Publication Line-List Export (CSV & ApJ `deluxetable*`)
 */

import { API_BASE } from '../api/client';
import { copyTextToClipboard } from '../lib/kinematics';
import { store } from '../state/store';
import type { IonSpectrum } from '../types';
import { setupHiDpiCanvas } from '../utils/canvasHiDpi';
import { drawMathText, escapeHtml, formatMathHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { downloadTextFile as triggerDownload } from '../lib/exportUtils';
import { UI_SANS, UI_MONO } from '../utils/typography';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
export type BlindFinderTabId = 'continuum' | 'ranker' | 'deblend' | 'export';
export type BlindFinderPresetId =
  | 'cos_ovi_civ'
  | 'hires_mgii_feii'
  | 'uves_civ_siiv'
  | 'active_sightline'
  | 'uploaded';

export interface BlindFinderModalOptions {
  getActiveSpectra?: () => IonSpectrum[];
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}

interface ContinuumEstimate {
  continuum: number[];
  continuum_err: number[];
  flux_norm: number[];
  flux_norm_err: number[];
  kept_mask: boolean[];
  poly_order: number;
  iterations: number;
  kept_fraction: number;
  continuum_chi2_red: number;
  continuum_rms: number;
}

interface DetectedLine {
  index: number;
  lambda_obs_a: number;
  lambda_err_a: number;
  lambda_min_a: number;
  lambda_max_a: number;
  pix_start: number;
  pix_end: number;
  significance_sigma: number;
  best_scale_kms: number;
  ew_obs_a: number;
  ew_obs_err_a: number;
  fwhm_a: number;
  fwhm_kms: number;
  v_min_kms: number;
  v_max_kms: number;
  flux_min: number;
  peak_tau_a: number;
}

interface MatchedFilterResult {
  snr_profile: number[];
  best_scale_kms: number[];
  filter_scales_kms: number[];
  sigma_thresh: number;
  detections: DetectedLine[];
}

interface MatchedSystemLine {
  detection_index: number;
  line_id: string;
  ion: string;
  label: string;
  lambda_rest_a: number;
  lambda_expected_a: number;
  lambda_obs_a: number;
  delta_v_kms: number;
  significance_sigma: number;
  ew_rest_ma: number;
  ew_rest_err_ma: number;
  is_saturated?: boolean;
}

interface DoubletRatioCheck {
  doublet_name: string;
  ion: string;
  strong_line_id: string;
  weak_line_id: string;
  ew_ratio: number;
  ew_ratio_err: number;
  expected_thin_ratio: number;
  ratio_consistent: boolean;
  regime_label: string;
}

interface CandidateAbsorberSystem {
  rank: number;
  z_abs: number;
  z_err: number;
  score: number;
  confidence: string;
  primary_ion: string;
  primary_doublet_label: string;
  primary_line_ids: string[];
  matched_line_count: number;
  distinct_ion_count: number;
  rms_delta_v_kms: number;
  combined_significance: number;
  doublet_checks: DoubletRatioCheck[];
  matched_lines: MatchedSystemLine[];
}

interface BicModelPoint {
  n_comp: number;
  chi2: number;
  chi2_red: number;
  bic: number;
  aic: number;
  delta_bic: number | null;
  converged: boolean;
  selected: boolean;
}

interface DeblendedComponent {
  index: number;
  z_comp: number;
  v_center_kms: number;
  v_err_kms: number;
  log10_n_cm2: number;
  log_n_err_dex: number;
  b_kms: number;
  b_err_kms: number;
  ew_rest_ma: number;
  ew_rest_err_ma: number;
  is_saturated?: boolean;
}

interface TransitionFitOutput {
  line_id: string;
  label: string;
  lambda_rest_a: number;
  f_osc: number;
  gamma_s: number;
  vel_kms: number[];
  flux_obs: number[];
  flux_err: number[];
  model_flux: number[];
  residuals_sigma: number[];
  component_fluxes: number[][];
}

interface AutoDeblendResult {
  object_name: string;
  ion: string;
  redshift: number;
  line_ids: string[];
  resolving_power: number | null;
  optimal_n_comp: number;
  delta_bic_threshold: number;
  n_pix: number;
  chi2: number;
  chi2_red: number;
  bic: number;
  aic: number;
  log10_n_total: number;
  log10_n_total_err: number;
  converged: boolean;
  bic_curve: BicModelPoint[];
  bic_null?: number;
  components: DeblendedComponent[];
  transitions: TransitionFitOutput[];
  elapsed_ms: number;
}

interface BlindFindResult {
  source_id: string;
  object_name: string;
  instrument: string;
  resolving_power: number | null;
  wave_a: number[];
  flux_raw: number[];
  flux_err: number[];
  continuum: ContinuumEstimate;
  matched_filter: MatchedFilterResult;
  systems: CandidateAbsorberSystem[];
  top_deblend: AutoDeblendResult | null;
  elapsed_ms: number;
}

interface ExportBundle {
  csv: string;
  latex: string;
  filename_csv: string;
  filename_tex: string;
}

const STYLE_ID = 'cgs-blind-finder-modal-styles';
const MAX_SPECTRUM_UPLOAD_BYTES = 16 * 1024 * 1024;
const VALID_TABS: ReadonlySet<BlindFinderTabId> = new Set([
  'continuum',
  'ranker',
  'deblend',
  'export',
]);
const VALID_PRESETS: ReadonlySet<BlindFinderPresetId> = new Set([
  'cos_ovi_civ',
  'hires_mgii_feii',
  'uves_civ_siiv',
  'active_sightline',
  'uploaded',
]);

function clampNumber(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function safeFixed(value: unknown, digits: number, fallback = '--'): string {
  return typeof value === 'number' && Number.isFinite(value) ? value.toFixed(digits) : fallback;
}

function finiteRange(
  values: readonly number[],
  defaultMin: number,
  defaultMax: number,
): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (Number.isFinite(v)) {
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
  }
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
    return [defaultMin, defaultMax];
  }
  if (hi <= lo) {
    return [lo, lo + 1e-6];
  }
  return [lo, hi];
}

function formatErrorMessage(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  const text = String(err ?? '').trim();
  return text || 'Unexpected error';
}

interface CanvasPalette {
  bg: string;
  plotBg: string;
  grid: string;
  axis: string;
  text: string;
  muted: string;
  flux: string;
  continuum: string;
  contBand: string;
  snrLine: string;
  thresh: string;
  detectShade: string;
  model: string;
  residual: string;
  compColors: string[];
  gold: string;
  emerald: string;
  red: string;
  blue: string;
}

function getCanvasPalette(): CanvasPalette {
  const isLight = document.documentElement.getAttribute('data-theme') === 'light';
  if (isLight) {
    return {
      bg: '#f8fafc',
      plotBg: '#ffffff',
      grid: 'rgba(15, 23, 42, 0.10)',
      axis: 'rgba(15, 23, 42, 0.58)',
      text: '#0f172a',
      muted: '#475569',
      flux: '#334155',
      continuum: '#b45309',
      contBand: 'rgba(180, 83, 9, 0.14)',
      snrLine: '#1d4ed8',
      thresh: '#b91c1c',
      detectShade: 'rgba(29, 78, 216, 0.10)',
      model: '#b91c1c',
      residual: '#0e7490',
      compColors: ['#1d4ed8', '#047857', '#7c3aed', '#b45309', '#be185d', '#0f766e'],
      gold: '#b45309',
      emerald: '#047857',
      red: '#b91c1c',
      blue: '#1d4ed8',
    };
  }
  return {
    bg: '#0c1018',
    plotBg: '#101622',
    grid: 'rgba(148, 163, 184, 0.14)',
    axis: 'rgba(203, 213, 225, 0.56)',
    text: '#f1f5f9',
    muted: '#94a3b8',
    flux: '#cbd5e1',
    continuum: '#fbbf24',
    contBand: 'rgba(251, 191, 36, 0.16)',
    snrLine: '#38bdf8',
    thresh: '#f87171',
    detectShade: 'rgba(56, 189, 248, 0.13)',
    model: '#f87171',
    residual: '#22d3ee',
    compColors: ['#60a5fa', '#34d399', '#c084fc', '#fbbf24', '#fb7185', '#2dd4bf'],
    gold: '#fbbf24',
    emerald: '#34d399',
    red: '#f87171',
    blue: '#60a5fa',
  };
}

export function ensureBlindFinderStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    .bf-backdrop {
      z-index: var(--z-modal, 200);
      padding: 16px;
    }
    .bf-card {
      width: min(1260px, 96vw);
      height: min(89vh, 860px);
      display: flex;
      flex-direction: column;
      border-radius: 14px;
      background: var(--bg-surface-solid);
      border: 1px solid var(--border-strong);
      box-shadow: var(--shadow-modal);
      color: var(--text-primary);
      overflow: hidden;
    }
    .bf-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 11px 16px;
      background: var(--bg-chrome);
      border-bottom: 1px solid var(--border-hairline);
      flex-wrap: wrap;
    }
    .bf-title-wrap {
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
    }
    .bf-title-row {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .bf-title {
      font-size: 14.5px;
      font-weight: 660;
      margin: 0;
      color: var(--text-primary);
    }
    .bf-badge {
      font-family: var(--font-mono);
      font-size: 10.5px;
      font-weight: 620;
      padding: 2px 8px;
      border-radius: 999px;
      background: var(--accent-soft);
      border: 1px solid var(--accent-border);
      color: var(--accent-text);
    }
    .bf-subtitle {
      font-size: 11.5px;
      color: var(--text-secondary);
    }
    .bf-header-right {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .bf-tabs {
      display: inline-flex;
      padding: 3px;
      border-radius: 8px;
      background: var(--bg-surface-2);
      border: 1px solid var(--border-hairline);
      gap: 2px;
      flex-wrap: wrap;
    }
    .bf-tab-btn {
      appearance: none;
      border: 1px solid transparent;
      background: transparent;
      color: var(--text-secondary);
      font-size: 11.5px;
      font-weight: 580;
      padding: 5px 10px;
      border-radius: 6px;
      cursor: pointer;
      white-space: nowrap;
      transition: background 140ms ease, color 140ms ease, border-color 140ms ease;
    }
    .bf-tab-btn:hover {
      background: var(--bg-hover);
      color: var(--text-primary);
    }
    .bf-tab-btn.active {
      background: var(--accent-soft);
      border-color: var(--accent-border);
      color: var(--accent-text);
    }
    .bf-body {
      flex: 1 1 auto;
      min-height: 0;
      display: grid;
      grid-template-columns: 292px minmax(0, 1fr);
      overflow: hidden;
    }
    @media (max-width: 940px) {
      .bf-body {
        grid-template-columns: 1fr;
        overflow-y: auto;
      }
    }
    .bf-controls {
      border-right: 1px solid var(--border-hairline);
      background: var(--bg-surface);
      padding: 11px 12px;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .bf-ctrl-head {
      font-size: 10.5px;
      font-weight: 680;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--text-secondary);
    }
    .bf-select {
      width: 100%;
      box-sizing: border-box;
      padding: 6px 24px 6px 9px;
      border-radius: 7px;
      border: 1px solid var(--border-strong);
      background: var(--bg-surface-solid);
      color: var(--text-primary);
      font-size: 11.5px;
      font-weight: 560;
      text-overflow: ellipsis;
    }
    .bf-slider-group {
      display: flex;
      flex-direction: column;
      gap: 3px;
      padding: 6px 9px;
      border-radius: 8px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-surface-2);
    }
    .bf-slider-top {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 8px;
      font-size: 11.5px;
      color: var(--text-primary);
    }
    .bf-slider-val {
      font-family: var(--font-mono);
      font-size: 11.5px;
      font-weight: 640;
      color: var(--accent-text);
    }
    .bf-range {
      width: 100%;
      accent-color: var(--gold, #d97706);
      cursor: pointer;
    }
    .bf-slider-hint {
      font-size: 10.5px;
      color: var(--text-muted);
    }
    .bf-btn {
      appearance: none;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 5px;
      padding: 6px 11px;
      border-radius: 7px;
      border: 1px solid var(--border-strong);
      background: var(--bg-surface-solid);
      color: var(--text-primary);
      font-size: 11.5px;
      font-weight: 600;
      cursor: pointer;
      white-space: nowrap;
      transition: background 130ms ease, border-color 130ms ease;
    }
    .bf-btn:hover:not(:disabled) {
      background: var(--bg-hover);
      border-color: var(--accent-border);
    }
    .bf-btn:disabled {
      opacity: 0.55;
      cursor: not-allowed;
    }
    .bf-btn-primary {
      background: var(--accent-soft);
      border-color: var(--accent-border);
      color: var(--accent-text);
    }
    .bf-btn-sm {
      padding: 4px 8px;
      font-size: 11px;
    }
    .bf-upload-row {
      display: flex;
      gap: 6px;
      align-items: center;
    }
    .bf-status-box {
      padding: 7px 9px;
      border-radius: 8px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-surface-2);
      font-size: 11px;
      color: var(--text-secondary);
      line-height: 1.45;
    }
    .bf-main {
      display: flex;
      flex-direction: column;
      min-height: 0;
      background: var(--bg-surface-solid);
      overflow-y: auto;
      padding: 12px 15px;
      gap: 11px;
    }
    .bf-kpi-grid {
      display: grid;
      grid-template-columns: repeat(5, minmax(0, 1fr));
      gap: 8px;
    }
    @media (max-width: 1080px) {
      .bf-kpi-grid {
        grid-template-columns: repeat(3, minmax(0, 1fr));
      }
    }
    .bf-kpi-card {
      padding: 7px 10px;
      border-radius: 8px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-surface-2);
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .bf-kpi-label {
      font-size: 10.5px;
      color: var(--text-secondary);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .bf-kpi-val {
      font-family: var(--font-mono);
      font-size: 13.5px;
      font-weight: 680;
      color: var(--text-primary);
    }
    .bf-kpi-sub {
      font-size: 10px;
      color: var(--text-muted);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .bf-panel {
      border-radius: 10px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-surface-2);
      padding: 10px 12px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .bf-panel-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
    .bf-panel-title {
      font-size: 12.5px;
      font-weight: 650;
      color: var(--text-primary);
      margin: 0;
    }
    .bf-panel-note {
      font-size: 11px;
      color: var(--text-secondary);
    }
    .bf-canvas-wrap {
      width: 100%;
      min-height: 390px;
      flex: 1 1 auto;
      position: relative;
    }
    .bf-canvas {
      display: block;
      width: 100%;
      height: 100%;
      min-height: 390px;
      border-radius: 8px;
      border: 1px solid var(--border-hairline);
    }
    .bf-deblend-grid {
      display: grid;
      grid-template-columns: minmax(0, 1.55fr) minmax(260px, 1fr);
      gap: 10px;
      min-height: 380px;
    }
    @media (max-width: 1020px) {
      .bf-deblend-grid {
        grid-template-columns: 1fr;
      }
    }
    .bf-table-wrap {
      width: 100%;
      overflow-x: auto;
      border-radius: 8px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-surface-solid);
    }
    .bf-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 11px;
    }
    .bf-table th {
      text-align: left;
      padding: 6px 7px;
      font-size: 10px;
      font-weight: 650;
      text-transform: uppercase;
      letter-spacing: 0.03em;
      color: var(--text-secondary);
      background: var(--bg-surface-2);
      border-bottom: 1px solid var(--border-hairline);
      white-space: nowrap;
    }
    .bf-table td {
      padding: 6px 7px;
      border-bottom: 1px solid var(--border-hairline);
      color: var(--text-primary);
      vertical-align: middle;
    }
    .bf-table tr:last-child td {
      border-bottom: none;
    }
    .bf-table tbody tr:hover {
      background: var(--bg-hover);
    }
    .bf-table tbody tr.bf-row-selected {
      background: var(--accent-soft);
    }
    .bf-mono {
      font-family: var(--font-mono);
    }
    .bf-conf-badge {
      display: inline-block;
      padding: 2px 7px;
      border-radius: 999px;
      font-size: 10.5px;
      font-weight: 640;
      white-space: nowrap;
    }
    .bf-conf-confirmed {
      background: rgba(16, 185, 129, 0.16);
      border: 1px solid rgba(16, 185, 129, 0.45);
      color: var(--emerald, #10b981);
    }
    .bf-conf-high {
      background: rgba(59, 130, 246, 0.16);
      border: 1px solid rgba(59, 130, 246, 0.45);
      color: var(--blue, #3b82f6);
    }
    .bf-conf-candidate {
      background: rgba(245, 158, 11, 0.16);
      border: 1px solid rgba(245, 158, 11, 0.45);
      color: var(--gold, #d97706);
    }
    .bf-conf-tentative {
      background: var(--bg-surface-2);
      border: 1px solid var(--border-strong);
      color: var(--text-secondary);
    }
    .bf-ratio-bar {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-family: var(--font-mono);
      font-size: 11px;
    }
    .bf-ratio-track {
      width: 58px;
      height: 6px;
      border-radius: 999px;
      background: var(--bg-surface-2);
      border: 1px solid var(--border-hairline);
      position: relative;
      overflow: hidden;
    }
    .bf-ratio-fill {
      height: 100%;
      border-radius: 999px;
    }
    .bf-code-box {
      font-family: var(--font-mono);
      font-size: 11px;
      line-height: 1.45;
      padding: 10px 12px;
      border-radius: 8px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-surface-solid);
      color: var(--text-primary);
      white-space: pre;
      overflow: auto;
      max-height: 220px;
      margin: 0;
    }
    .bf-chip-row {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .bf-chip {
      appearance: none;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 24px;
      min-height: 24px;
      padding: 3px 9px;
      border-radius: 999px;
      border: 1px solid var(--border-strong);
      background: var(--bg-surface-solid);
      color: var(--text-secondary);
      font-size: 11px;
      font-weight: 580;
      cursor: pointer;
    }
    .bf-chip.active {
      background: var(--accent-soft);
      border-color: var(--accent-border);
      color: var(--accent-text);
    }
    .bf-row-select-btn {
      appearance: none;
      display: inline-flex;
      align-items: center;
      min-width: 24px;
      min-height: 24px;
      background: transparent;
      border: none;
      padding: 2px 4px;
      margin: -2px -4px;
      border-radius: 4px;
      color: inherit;
      font: inherit;
      cursor: pointer;
      text-align: left;
    }
    .bf-row-select-btn:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: 2px;
    }
  
    @media (prefers-reduced-motion: reduce) {
      .bf-tab-btn,
      .bf-btn {
        animation: none !important;
        transition: none !important;
      }
    }
`;
  document.head.appendChild(style);
}

export class BlindFinderModal {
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
  private _unsubStore: (() => void) | null = null;
  private listenerAbort = new AbortController();
  private destroyed = false;
  readonly el: HTMLElement;
  private openState = false;
  private activeTab: BlindFinderTabId = 'continuum';
  private preset: BlindFinderPresetId = 'cos_ovi_civ';
  private uploadedText: string | null = null;
  private uploadedName: string | null = null;
  private uploadSeq = 0;
  private activeFileReader: FileReader | null = null;
  private sigmaThresh = 4.0;
  private polyOrder = 5;
  private maxComponents = 6;
  private deltaBicThreshold = 6.0;
  private loading = false;
  private errorMsg: string | null = null;
  private requestSeq = 0;
  private requestAbortCtrl: AbortController | null = null;
  private exportSeq = 0;
  private exportAbortCtrl: AbortController | null = null;
  private exportPromise: Promise<void> | null = null;
  private renderRafId: number | null = null;

  private result: BlindFindResult | null = null;
  private selectedSystemIdx = 0;
  private deblend: AutoDeblendResult | null = null;
  private exportBundle: ExportBundle | null = null;
  private exportPreviewMode: 'latex' | 'csv' = 'latex';

  private mainEl!: HTMLElement;
  private statusEl!: HTMLElement;
  private fileInput!: HTMLInputElement;
  private presetSelect!: HTMLSelectElement;

  constructor(private options: BlindFinderModalOptions = {}) {
    ensureBlindFinderStyles();
    this.el = document.createElement('div');
    this.el.setAttribute('aria-hidden', 'true');
    this.el.className = 'modal-backdrop bf-backdrop';
    this.renderShell();

    this._unsubStore = store.subscribe((_st, changed) => {
      if (!this.destroyed && this.openState && changed.has('theme')) {
        this.renderMain();
      }
    });
  }

  private cancelRenderRaf(): void {
    if (this.renderRafId != null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.renderRafId);
    }
    this.renderRafId = null;
  }

  private cancelPendingWork(): void {
    this.requestAbortCtrl?.abort();
    this.requestAbortCtrl = null;
    this.requestSeq = (this.requestSeq ?? 0) + 1;
    this.exportAbortCtrl?.abort();
    this.exportAbortCtrl = null;
    this.exportPromise = null;
    this.exportSeq = (this.exportSeq ?? 0) + 1;
    this.uploadSeq = (this.uploadSeq ?? 0) + 1;
    if (this.activeFileReader) {
      const reader = this.activeFileReader;
      this.activeFileReader = null;
      try {
        reader.abort();
      } catch {
        // Ignore abort errors from settled FileReader
      }
    }
    this.cancelRenderRaf();
    this.loading = false;
  }

  isOpen(): boolean {
    return this.openState;
  }

  open(initialPreset?: BlindFinderPresetId): void {
    if (this.destroyed) return;
    let presetChanged = false;
    if (
      initialPreset &&
      VALID_PRESETS.has(initialPreset) &&
      (initialPreset !== 'uploaded' || this.uploadedText !== null)
    ) {
      presetChanged = initialPreset !== this.preset;
      this.preset = initialPreset;
      if (
        this.presetSelect &&
        Array.from(this.presetSelect.options).some((opt) => opt.value === initialPreset)
      ) {
        this.presetSelect.value = initialPreset;
      }
    }
    this.openState = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    (this._focusTrap ??= new ModalFocusTrap(this.el, {
      onEscape: () => this.close(),
    })).activate();
    uisfx.play('popover-open');
    if (!this.result || presetChanged) {
      void this.runBlindFind();
    } else {
      this.renderMain();
      if (!this.exportBundle && !this.exportAbortCtrl) {
        void this.refreshExportBundle();
      }
    }
    this._bindRovingTablists();
  }

  close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    this.cancelPendingWork();
    this.el.setAttribute('aria-hidden', 'true');
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!this.openState) return;
    this.openState = false;
    this.el.classList.remove('open');
    if (!opts?.silent) uisfx.play('popover-close');
    this.options.onClose?.();
  }

  private renderShell(): void {
    this.el.innerHTML = `
      <div class="bf-card" role="dialog" aria-modal="true" aria-label="Automated Blind Absorption-Line Finder and BIC Voigt Deblender">
        <div class="bf-header">
          <div class="bf-title-wrap">
            <div class="bf-title-row">
              <h2 class="bf-title">Blind Absorption-Line Finder &amp; BIC Voigt Fitter</h2>
              <span class="bf-badge">VPFIT / linetools</span>
              <span class="bf-badge">Pure Rust + Rayon</span>
            </div>
            <div class="bf-subtitle">${formatMathHtml('Iterative $\\sigma$-clipped continuum, multi-scale matched filter, metal doublet ranker, BIC auto-Voigt deblender')}</div>
          </div>

          <div class="bf-header-right">
            <div class="bf-tabs" role="tablist" aria-label="Blind Finder tabs">
              <button type="button" id="bf-tab-continuum" class="bf-tab-btn active" role="tab" tabindex="0" data-tab="continuum" data-cursor="pointer" aria-selected="true" aria-controls="bf-tabpanel"
                data-tip-title="Continuum & Matched-Filter Detections"
                data-tip="Inspect raw flux, iterative sigma-clipped Chebyshev continuum, and multi-scale matched-filter S/N detections."
              >1. Continuum &amp; Detections</button>
              <button type="button" id="bf-tab-ranker" class="bf-tab-btn" role="tab" tabindex="-1" data-tab="ranker" data-cursor="pointer" aria-selected="false" aria-controls="bf-tabpanel"
                data-tip-title="Doublet Redshift Ranker"
                data-tip="Ranked candidate absorber redshifts with Mg II, C IV, Si IV, O VI, N V, Fe II & H I doublet EW ratio checks."
              >2. Doublet Ranker</button>
              <button type="button" id="bf-tab-deblend" class="bf-tab-btn" role="tab" tabindex="-1" data-tab="deblend" data-cursor="pointer" aria-selected="false" aria-controls="bf-tabpanel"
                data-tip-title="BIC Auto-Voigt Deblender"
                data-tip="Velocity-space multi-component Voigt fit and BIC(k) = chi^2 + 3k ln(N_pix) component selection curve."
              >3. BIC Voigt Deblender</button>
              <button type="button" id="bf-tab-export" class="bf-tab-btn" role="tab" tabindex="-1" data-tab="export" data-cursor="pointer" aria-selected="false" aria-controls="bf-tabpanel"
                data-tip-title="Publication Line-List Export"
                data-tip="Complete Voigt line list table with one-click CSV and ApJ deluxetable* LaTeX export."
              >4. Line-List Export</button>
            </div>
            <button type="button" class="icon-btn" data-action="close" data-cursor="pointer" aria-label="Close Blind Finder" data-tooltip="Close (Esc)">
              ${iconSvg('close', 14)}
            </button>
          </div>
        </div>

        <div class="bf-body">
          <aside class="bf-controls" aria-label="Blind Finder Controls">
            <label class="bf-ctrl-head" for="bf-preset-select">Input Spectrum</label>
            <select id="bf-preset-select" class="bf-select" data-slot="preset" data-cursor="pointer" aria-label="Input spectrum preset"
              data-tip-title="Benchmark Spectrum or Sightline"
              data-tip="Choose a calibrated QSO absorption benchmark (HST/COS, Keck/HIRES, VLT/UVES) or stitch the Active CGS 3D Sightline."
            >
              <option value="cos_ovi_civ">Demo: HST/COS O VI + C IV (z=0.227)</option>
              <option value="hires_mgii_feii">Demo: Keck/HIRES Mg II + Fe II (z=0.654)</option>
              <option value="uves_civ_siiv">Demo: VLT/UVES C IV + Si IV (z=1.425)</option>
              <option value="active_sightline">Active CGS 3D Sightline</option>
            </select>

            <div class="bf-upload-row">
              <button type="button" class="bf-btn bf-btn-sm" style="flex:1;" data-action="upload-spectrum" data-cursor="pointer"
                data-tip-title="Upload ASCII / CSV Spectrum"
                data-tip="Import a 2-column (wave_A, flux) or 3-column (wave_A, flux, err) 1D QSO spectrum."
              >${iconSvg('folder', 12)} <span>Upload ASCII / CSV</span></button>
              <input type="file" accept=".txt,.dat,.csv,.tsv,.ascii" style="display:none;" data-slot="file-input" aria-label="Upload ASCII or CSV spectrum file" />
            </div>

            <div class="bf-ctrl-head" style="margin-top:4px;">Detection &amp; Continuum</div>

            <div class="bf-slider-group"
              data-tip-title="Matched-Filter Significance Threshold"
              data-tip="Minimum multi-scale Gaussian matched-filter S/N required to flag an absorption feature."
              data-tip-physics="Filter bank b = 10, 25, 50, 100 km/s"
            >
              <div class="bf-slider-top">
                <label for="bf-sigma-range">${formatMathHtml('Detection Threshold $\\sigma_{\\rm thresh}$')}</label>
                <span class="bf-slider-val" data-val="sigma">4.0&sigma;</span>
              </div>
              <input id="bf-sigma-range" type="range" class="bf-range" data-input="sigma" min="2.5" max="8.0" step="0.5" value="4.0" aria-label="Detection threshold sigma" />
              <div class="bf-slider-hint">Default 4.0&sigma; (use 5.0&sigma; for strict false-positive rejection)</div>
            </div>

            <div class="bf-slider-group"
              data-tip-title="Chebyshev Continuum Order"
              data-tip="Polynomial degree for iterative asymmetric sigma-clipped continuum fitting (-2 sigma dips, +3.5 sigma cosmic rays)."
            >
              <div class="bf-slider-top">
                <label for="bf-poly-range">${formatMathHtml('Continuum Order $p$')}</label>
                <span class="bf-slider-val" data-val="poly">5</span>
              </div>
              <input id="bf-poly-range" type="range" class="bf-range" data-input="poly" min="1" max="9" step="1" value="5" aria-label="Continuum polynomial order" />
              <div class="bf-slider-hint">Chebyshev basis with 2-px wing dilation</div>
            </div>

            <div class="bf-ctrl-head" style="margin-top:4px;">BIC Voigt Model Selection</div>

            <div class="bf-slider-group"
              data-tip-title="Maximum Voigt Components"
              data-tip="Upper bound on sequential Voigt components evaluated by damped Levenberg-Marquardt."
            >
              <div class="bf-slider-top">
                <label for="bf-maxcomp-range">${formatMathHtml('Max Components $N_{\\max}$')}</label>
                <span class="bf-slider-val" data-val="maxcomp">6</span>
              </div>
              <input id="bf-maxcomp-range" type="range" class="bf-range" data-input="maxcomp" min="1" max="6" step="1" value="6" aria-label="Maximum Voigt components" />
              <div class="bf-slider-hint">Tests k = 1 to N_max with VPFIT-style residual seeding</div>
            </div>

            <div class="bf-slider-group"
              data-tip-title="BIC Stopping Criterion"
              data-tip="Minimum BIC improvement required to accept an additional Voigt component (Kass & Raftery 1995 strong evidence: 6)."
              data-tip-physics="BIC(k) = chi^2 + 3k ln(N_pix); stop when Delta BIC > -thresh"
            >
              <div class="bf-slider-top">
                <label for="bf-dbic-range">${formatMathHtml('Stop $|\\Delta\\mathrm{BIC}|$')}</label>
                <span class="bf-slider-val" data-val="dbic">6.0</span>
              </div>
              <input id="bf-dbic-range" type="range" class="bf-range" data-input="dbic" min="4.0" max="16.0" step="1.0" value="6.0" aria-label="BIC stopping threshold delta BIC" />
              <div class="bf-slider-hint">Stops cleanly when &Delta;BIC &gt; &minus;6</div>
            </div>

            <button type="button" class="bf-btn bf-btn-primary" data-action="run-finder" data-cursor="pointer" style="margin-top:2px;">
              ${iconSvg('search', 13)} <span>Run Blind Finder &amp; BIC Fit</span>
            </button>

            <div class="bf-status-box" data-slot="status" role="status" aria-live="polite">
              Ready to run blind continuum estimation, matched-filter line detection, and doublet redshift ranking.
            </div>
          </aside>

          <section class="bf-main" data-slot="main"><div id="bf-tabpanel" role="tabpanel" aria-labelledby="bf-tab-continuum" style="display:flex;flex-direction:column;gap:11px;flex:1 1 auto;min-height:0;"></div></section>
        </div>
      </div>
    `;

    this.mainEl = this.el.querySelector('[data-slot="main"]')!;
    this.statusEl = this.el.querySelector('[data-slot="status"]')!;
    this.fileInput = this.el.querySelector('[data-slot="file-input"]')!;
    this.presetSelect = this.el.querySelector('[data-slot="preset"]')!;

    const sig = { signal: this.listenerAbort.signal };
    this.el.addEventListener(
      'click',
      (e) => {
        if (e.target === this.el && !e.defaultPrevented) this.close();
      },
      sig,
    );
    this.el.querySelector('[data-action="close"]')?.addEventListener('click', () => this.close(), sig);

    this.el.querySelectorAll<HTMLButtonElement>('.bf-tab-btn').forEach((btn) => {
      btn.addEventListener(
        'click',
        () => {
          const rawTab = btn.dataset.tab as BlindFinderTabId;
          if (!rawTab || !VALID_TABS.has(rawTab) || rawTab === this.activeTab) return;
          uisfx.play('select');
          this.setActiveTab(rawTab);
        },
        sig,
      );
    });

    this.presetSelect.addEventListener(
      'change',
      () => {
        const nextPreset = this.presetSelect.value as BlindFinderPresetId;
        if (!VALID_PRESETS.has(nextPreset) || nextPreset === 'uploaded') return;
        this.uploadSeq += 1;
        if (this.activeFileReader) {
          const reader = this.activeFileReader;
          this.activeFileReader = null;
          try {
            reader.abort();
          } catch {
            // Ignore
          }
        }
        this.preset = nextPreset;
        this.uploadedText = null;
        this.uploadedName = null;
        uisfx.play('select');
        void this.runBlindFind();
      },
      sig,
    );

    this.el.querySelector('[data-action="upload-spectrum"]')?.addEventListener(
      'click',
      () => {
        if (this.destroyed) return;
        this.fileInput.click();
      },
      sig,
    );
    this.fileInput.addEventListener(
      'change',
      () => {
        const file = this.fileInput.files?.[0];
        this.fileInput.value = '';
        if (!file || this.destroyed) return;
        if (file.size === 0) {
          const msg = 'Uploaded spectrum file is empty';
          this.setStatus(`<span style="color:var(--red,#ef4444);">${escapeHtml(msg)}</span>`);
          this.options.onNotify?.('Upload rejected', msg);
          return;
        }
        if (file.size > MAX_SPECTRUM_UPLOAD_BYTES) {
          const maxMb = (MAX_SPECTRUM_UPLOAD_BYTES / (1024 * 1024)).toFixed(0);
          const msg = `Spectrum file exceeds ${maxMb} MB limit`;
          this.setStatus(`<span style="color:var(--red,#ef4444);">${escapeHtml(msg)}</span>`);
          this.options.onNotify?.('Upload rejected', msg);
          return;
        }
        if (this.activeFileReader) {
          try {
            this.activeFileReader.abort();
          } catch {
            // Ignore
          }
        }
        const seq = ++this.uploadSeq;
        const reader = new FileReader();
        this.activeFileReader = reader;
        reader.onload = () => {
          if (this.activeFileReader === reader) this.activeFileReader = null;
          if (this.destroyed || seq !== this.uploadSeq || !this.openState) return;
          const text = typeof reader.result === 'string' ? reader.result : String(reader.result ?? '');
          if (!text.trim()) {
            const msg = 'Uploaded spectrum file is empty';
            this.setStatus(`<span style="color:var(--red,#ef4444);">${escapeHtml(msg)}</span>`);
            this.options.onNotify?.('Upload rejected', msg);
            return;
          }
          this.uploadedText = text;
          this.uploadedName = file.name || 'Uploaded Spectrum';
          this.preset = 'uploaded';
          void this.runBlindFind();
        };
        reader.onerror = () => {
          if (this.activeFileReader === reader) this.activeFileReader = null;
          if (this.destroyed || seq !== this.uploadSeq || !this.openState) return;
          const msg = `Failed to read ${file.name || 'spectrum file'}`;
          this.setStatus(`<span style="color:var(--red,#ef4444);">${escapeHtml(msg)}</span>`);
          this.options.onNotify?.('Upload failed', msg);
        };
        reader.onabort = () => {
          if (this.activeFileReader === reader) this.activeFileReader = null;
        };
        try {
          reader.readAsText(file);
        } catch (err) {
          if (this.activeFileReader === reader) this.activeFileReader = null;
          const msg = formatErrorMessage(err);
          this.setStatus(`<span style="color:var(--red,#ef4444);">${escapeHtml(msg)}</span>`);
          this.options.onNotify?.('Upload failed', msg);
        }
      },
      sig,
    );

    const bindRange = (
      attr: string,
      valAttr: string,
      min: number,
      max: number,
      integer: boolean,
      fmt: (v: number) => string,
      onSet: (v: number) => void,
    ) => {
      const inp = this.el.querySelector<HTMLInputElement>(`[data-input="${attr}"]`);
      const out = this.el.querySelector<HTMLElement>(`[data-val="${valAttr}"]`);
      if (!inp || !out) return;
      inp.addEventListener(
        'input',
        () => {
          const trimmed = inp.value.trim();
          if (!trimmed) return;
          const raw = Number(trimmed);
          if (!Number.isFinite(raw)) return;
          const clamped = clampNumber(raw, min, max);
          const v = integer ? Math.round(clamped) : clamped;
          if (String(v) !== inp.value && (raw < min || raw > max || (integer && !Number.isInteger(raw)))) {
            inp.value = String(v);
          }
          out.innerHTML = fmt(v);
          onSet(v);
        },
        sig,
      );
    };

    bindRange('sigma', 'sigma', 2.5, 8.0, false, (v) => `${v.toFixed(1)}&sigma;`, (v) => {
      this.sigmaThresh = v;
    });
    bindRange('poly', 'poly', 1, 9, true, (v) => `${v}`, (v) => {
      this.polyOrder = v;
    });
    bindRange('maxcomp', 'maxcomp', 1, 6, true, (v) => `${v}`, (v) => {
      this.maxComponents = v;
    });
    bindRange('dbic', 'dbic', 4.0, 16.0, false, (v) => `${v.toFixed(1)}`, (v) => {
      this.deltaBicThreshold = v;
    });

    this.el.querySelector('[data-action="run-finder"]')?.addEventListener(
      'click',
      () => {
        uisfx.play('click');
        void this.runBlindFind();
      },
      sig,
    );
  }

  private setActiveTab(tab: BlindFinderTabId): void {
    if (!VALID_TABS.has(tab)) return;
    this.activeTab = tab;
    syncRovingTablistState(Array.from(this.el.querySelectorAll<HTMLButtonElement>('.bf-tab-btn')), (b) => b.dataset.tab === tab);
    if (tab === 'export' && !this.exportBundle && !this.exportAbortCtrl && this.result) {
      void this.refreshExportBundle();
    }
    this.renderMain();
  }

  private setStatus(html: string): void {
    if (this.statusEl && !this.destroyed) this.statusEl.innerHTML = html;
  }

  private async runBlindFind(): Promise<void> {
    if (this.destroyed) return;
    this.requestAbortCtrl?.abort();
    this.exportAbortCtrl?.abort();
    this.exportAbortCtrl = null;
    this.exportPromise = null;
    this.exportSeq = (this.exportSeq ?? 0) + 1;
    const ctrl = new AbortController();
    this.requestAbortCtrl = ctrl;
    const seq = ++this.requestSeq;
    const isCurrent = () => !this.destroyed && seq === this.requestSeq && !ctrl.signal.aborted;

    this.loading = true;
    this.errorMsg = null;
    this.setStatus('Running iterative continuum fit, matched-filter bank &amp; doublet ranker…');
    this.renderMain();

    try {
      const safeSigma = clampNumber(Number.isFinite(this.sigmaThresh) ? this.sigmaThresh : 4.0, 2.5, 8.0);
      const safePoly = Math.round(clampNumber(Number.isFinite(this.polyOrder) ? this.polyOrder : 5, 1, 9));
      const safeMaxComp = Math.round(
        clampNumber(Number.isFinite(this.maxComponents) ? this.maxComponents : 6, 1, 6),
      );
      const safeDbic = clampNumber(
        Number.isFinite(this.deltaBicThreshold) ? this.deltaBicThreshold : 6.0,
        4.0,
        16.0,
      );
      const body: Record<string, unknown> = {
        sigma_thresh: safeSigma,
        poly_order: safePoly,
        auto_deblend_top: true,
        max_components: safeMaxComp,
        delta_bic_threshold: safeDbic,
      };
      if (this.preset === 'uploaded' && this.uploadedText) {
        body.text = this.uploadedText;
        body.object_name = this.uploadedName ?? 'Uploaded Spectrum';
      } else {
        body.preset = VALID_PRESETS.has(this.preset) && this.preset !== 'uploaded' ? this.preset : 'cos_ovi_civ';
      }

      const resp = await fetch(`${API_BASE}/api/spectra/blind-find`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      if (!isCurrent()) return;
      const json = (await resp.json().catch(() => null)) as (BlindFindResult & { error?: string }) | null;
      if (!isCurrent()) return;
      if (!resp.ok || !json || typeof json !== 'object' || Array.isArray(json)) {
        throw new Error(
          json && typeof json === 'object' && typeof json.error === 'string' && json.error
            ? json.error
            : `HTTP ${resp.status}`,
        );
      }
      this.result = json;
      this.selectedSystemIdx = 0;
      this.deblend = this.result.top_deblend ?? null;
      this.exportBundle = null;

      const detections = Array.isArray(this.result.matched_filter?.detections)
        ? this.result.matched_filter.detections
        : [];
      const systems = Array.isArray(this.result.systems) ? this.result.systems : [];
      const nDet = detections.length;
      const nSys = systems.length;
      const topZ = systems[0]?.z_abs;
      this.setStatus(
        `<strong>${escapeHtml(this.result.object_name ?? 'Spectrum')}</strong><br/>` +
          `${nDet} detections, ${nSys} ranked system${nSys === 1 ? '' : 's'}` +
          (typeof topZ === 'number' && Number.isFinite(topZ) ? `, top z = ${topZ.toFixed(4)}` : '') +
          `<br/>Computed in ${safeFixed(this.result.elapsed_ms, 1)} ms`,
      );
      void this.refreshExportBundle();
    } catch (err) {
      if (!isCurrent()) return;
      this.errorMsg = formatErrorMessage(err);
      this.result = null;
      this.setStatus(`<span style="color:var(--red,#ef4444);">Error: ${escapeHtml(this.errorMsg)}</span>`);
    } finally {
      if (!this.destroyed && seq === this.requestSeq) {
        if (this.requestAbortCtrl === ctrl) this.requestAbortCtrl = null;
        this.loading = false;
        this.renderMain();
      }
    }
  }

  private async deblendSystem(sysIdx: number, overrideLineIds?: string[]): Promise<void> {
    if (this.destroyed || !this.result) return;
    const systems = Array.isArray(this.result.systems) ? this.result.systems : [];
    if (!Number.isInteger(sysIdx) || sysIdx < 0 || sysIdx >= systems.length) return;
    const sys = systems[sysIdx];
    if (!sys || typeof sys.z_abs !== 'number' || !Number.isFinite(sys.z_abs)) return;

    const cleanedOverride = Array.isArray(overrideLineIds)
      ? overrideLineIds.map((id) => String(id).trim()).filter(Boolean)
      : [];
    const fallbackIds = Array.isArray(sys.primary_line_ids)
      ? sys.primary_line_ids.map((id) => String(id).trim()).filter(Boolean)
      : [];
    const lineIds = cleanedOverride.length > 0 ? cleanedOverride : fallbackIds;
    if (lineIds.length === 0) {
      this.setStatus('<span style="color:var(--red,#ef4444);">Deblend error: no transitions selected</span>');
      return;
    }

    this.requestAbortCtrl?.abort();
    this.exportAbortCtrl?.abort();
    this.exportAbortCtrl = null;
    this.exportPromise = null;
    this.exportSeq = (this.exportSeq ?? 0) + 1;
    const ctrl = new AbortController();
    this.requestAbortCtrl = ctrl;
    const seq = ++this.requestSeq;
    const isCurrent = () => !this.destroyed && seq === this.requestSeq && !ctrl.signal.aborted;

    this.selectedSystemIdx = sysIdx;
    this.deblend = null;
    this.exportBundle = null;

    this.loading = true;
    this.errorMsg = null;
    this.setStatus(`Running BIC multi-component Voigt deblender on ${escapeHtml(lineIds.join(' + '))} at z = ${sys.z_abs.toFixed(4)}…`);
    this.setActiveTab('deblend');

    try {
      const resp = await fetch(`${API_BASE}/api/spectra/auto-deblend`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          wave_a: this.result.wave_a,
          flux_norm: this.result.continuum?.flux_norm ?? [],
          flux_norm_err: this.result.continuum?.flux_norm_err ?? [],
          redshift: sys.z_abs,
          line_ids: lineIds,
          resolving_power: this.result.resolving_power,
          v_window_kms: 260.0,
          max_components: Math.round(
            clampNumber(Number.isFinite(this.maxComponents) ? this.maxComponents : 6, 1, 6),
          ),
          delta_bic_threshold: clampNumber(
            Number.isFinite(this.deltaBicThreshold) ? this.deltaBicThreshold : 6.0,
            4.0,
            16.0,
          ),
          object_name: this.result.object_name,
          null_test: true,
        }),
        signal: ctrl.signal,
      });
      if (!isCurrent()) return;
      const json = (await resp.json().catch(() => null)) as (AutoDeblendResult & { error?: string }) | null;
      if (!isCurrent()) return;
      if (!resp.ok || !json || typeof json !== 'object' || Array.isArray(json)) {
        throw new Error(
          json && typeof json === 'object' && typeof json.error === 'string' && json.error
            ? json.error
            : `HTTP ${resp.status}`,
        );
      }
      this.deblend = json;
      this.exportBundle = null;
      const optN = Number.isFinite(this.deblend.optimal_n_comp) ? this.deblend.optimal_n_comp : null;
      const nullSuffix =
        optN === 0 ? ' (null model — no significant absorption)' : '';
      this.setStatus(
        `<strong>BIC Deblend Complete</strong><br/>` +
          `${escapeHtml(typeof this.deblend.ion === 'string' ? this.deblend.ion : '')} at z = ${safeFixed(this.deblend.redshift, 5)}, ` +
          `N_comp = ${optN !== null ? optN : '--'}${nullSuffix}, ` +
          `&chi;&sup2;/&nu; = ${safeFixed(this.deblend.chi2_red, 2)} (${safeFixed(this.deblend.elapsed_ms, 1)} ms)`,
      );
      void this.refreshExportBundle();
    } catch (err) {
      if (!isCurrent()) return;
      this.errorMsg = formatErrorMessage(err);
      this.setStatus(`<span style="color:var(--red,#ef4444);">Deblend error: ${escapeHtml(this.errorMsg)}</span>`);
    } finally {
      if (!this.destroyed && seq === this.requestSeq) {
        if (this.requestAbortCtrl === ctrl) this.requestAbortCtrl = null;
        this.loading = false;
        this.renderMain();
      }
    }
  }

  private refreshExportBundle(): Promise<void> {
    if (this.destroyed || !this.result) return Promise.resolve();
    this.exportAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.exportAbortCtrl = ctrl;
    const seq = (this.exportSeq ?? 0) + 1;
    this.exportSeq = seq;
    const isCurrent = () => !this.destroyed && seq === this.exportSeq && !ctrl.signal.aborted;
    const p = (async () => {
      try {
        const resp = await fetch(`${API_BASE}/api/spectra/finder-export`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            format: 'json',
            payload: {
              object_name: this.result?.object_name,
              instrument: this.result?.instrument,
              systems: this.result?.systems,
              deblend: this.deblend,
            },
          }),
          signal: ctrl.signal,
        });
        if (!isCurrent() || !resp.ok) return;
        const data = (await resp.json().catch(() => null)) as Partial<ExportBundle> | null;
        if (!isCurrent() || !data || typeof data !== 'object' || Array.isArray(data)) return;
        this.exportBundle = {
          csv: typeof data.csv === 'string' ? data.csv : '',
          latex: typeof data.latex === 'string' ? data.latex : '',
          filename_csv:
            typeof data.filename_csv === 'string' && data.filename_csv.trim()
              ? data.filename_csv
              : 'halosight_line_list.csv',
          filename_tex:
            typeof data.filename_tex === 'string' && data.filename_tex.trim()
              ? data.filename_tex
              : 'halosight_line_list.tex',
        };
        if (this.activeTab === 'export' && this.openState) {
          this.renderMain();
        }
      } catch {
        // Non-fatal; UI has fallback copy/export
      } finally {
        if (this.exportAbortCtrl === ctrl) {
          this.exportAbortCtrl = null;
          this.exportPromise = null;
        }
      }
    })();
    this.exportPromise = p;
    return p;
  }

  private renderMain(): void {
    if (!this.mainEl || this.destroyed) return;
    this.cancelRenderRaf();

    const wrapTabPanel = (inner: string) =>
      `<div id="bf-tabpanel" role="tabpanel" aria-labelledby="bf-tab-${this.activeTab}" style="display:flex;flex-direction:column;gap:11px;flex:1 1 auto;min-height:0;">${inner}</div>`;

    if (this.loading && !this.result) {
      this.mainEl.innerHTML = wrapTabPanel(
        `<div class="bf-panel">${renderSkeletonCardStack({
          label: 'Running blind absorption-line finder pipeline',
          cards: [
            { titleWidth: 52, lineWidths: [88, 72] },
            { titleWidth: 44, lineWidths: [78, 64, 54], compact: true },
            { titleWidth: 38, lineWidths: [82, 60], compact: true },
          ],
        })}</div>`,
      );
      return;
    }

    if (this.errorMsg && !this.result) {
      this.mainEl.innerHTML = wrapTabPanel(
        `<div class="bf-panel" role="alert"><div class="bf-panel-title">Pipeline Error</div><div class="bf-panel-note">${escapeHtml(this.errorMsg)}</div></div>`,
      );
      return;
    }

    const res = this.result;
    if (!res) {
      this.mainEl.innerHTML = wrapTabPanel('');
      return;
    }

    const systems = Array.isArray(res.systems) ? res.systems : [];
    const safeIdx =
      Number.isInteger(this.selectedSystemIdx) &&
      this.selectedSystemIdx >= 0 &&
      this.selectedSystemIdx < systems.length
        ? this.selectedSystemIdx
        : 0;
    const topSys = systems[safeIdx] ?? systems[0] ?? null;
    const deb = this.deblend;
    const dets = Array.isArray(res.matched_filter?.detections) ? res.matched_filter.detections : [];
    const maxSig = dets.reduce(
      (acc, d) =>
        d &&
        typeof d === 'object' &&
        typeof d.significance_sigma === 'number' &&
        Number.isFinite(d.significance_sigma)
          ? Math.max(acc, d.significance_sigma)
          : acc,
      0,
    );
    const primaryCheck =
      topSys && Array.isArray(topSys.doublet_checks) ? (topSys.doublet_checks[0] ?? null) : null;
    const safeSigmaLabel = safeFixed(this.sigmaThresh, 1, '4.0');
    const debComps = Array.isArray(deb?.components) ? deb.components : [];
    const debOptN = deb && Number.isFinite(deb.optimal_n_comp) ? deb.optimal_n_comp : null;
    const debLineIds = Array.isArray(deb?.line_ids)
      ? deb.line_ids.map((id) => (typeof id === 'string' ? id : '')).filter(Boolean)
      : [];
    const topLineCount =
      topSys && Number.isFinite(topSys.matched_line_count) ? topSys.matched_line_count : 0;
    const topIonCount =
      topSys && Number.isFinite(topSys.distinct_ion_count) ? topSys.distinct_ion_count : 0;

    const kpiHtml = `
      <div class="bf-kpi-grid">
        <div class="bf-kpi-card"
          data-tip-title="Matched-Filter Detections"
          data-tip="Contiguous absorption features exceeding the configured multi-scale significance threshold."
        >
          <div class="bf-kpi-label">${formatMathHtml('Detections ($\\ge$' + safeSigmaLabel + '$\\sigma$)')}</div>
          <div class="bf-kpi-val">${dets.length} lines</div>
          <div class="bf-kpi-sub">Peak S/N = ${safeFixed(maxSig, 1)}&sigma;, Cont &chi;&sup2;/&nu; = ${safeFixed(res.continuum?.continuum_chi2_red, 2)}</div>
        </div>
        <div class="bf-kpi-card"
          data-tip-title="Top Candidate Redshift"
          data-tip="Highest-ranked absorber redshift from automated doublet/multiplet wavelength cross-correlation."
        >
          <div class="bf-kpi-label">${formatMathHtml('Top Absorber $z_{\\rm abs}$')}</div>
          <div class="bf-kpi-val">${topSys ? safeFixed(topSys.z_abs, 5) : 'None'}</div>
          <div class="bf-kpi-sub">${topSys ? `${escapeHtml(typeof topSys.confidence === 'string' ? topSys.confidence : '')}, ${topLineCount} lines (${topIonCount} ions)` : 'Lower threshold or inspect spectrum'}</div>
        </div>
        <div class="bf-kpi-card"
          data-tip-title="Primary Metal Doublet"
          data-tip="Strongest physically consistent doublet ratio (1:1 saturated to 2:1 optically thin)."
        >
          <div class="bf-kpi-label">Primary Doublet</div>
          <div class="bf-kpi-val">${topSys ? escapeHtml(typeof topSys.primary_doublet_label === 'string' ? topSys.primary_doublet_label : '') : 'N/A'}</div>
          <div class="bf-kpi-sub">${primaryCheck ? `W_b/W_r = ${safeFixed(primaryCheck.ew_ratio, 2)} (${escapeHtml(typeof primaryCheck.regime_label === 'string' ? primaryCheck.regime_label : '')})` : 'No doublet pair'}</div>
        </div>
        <div class="bf-kpi-card"
          data-tip-title="BIC Selected Components"
          data-tip="Optimal Voigt component count minimizing BIC(k) = chi^2 + 3k ln(N_pix) with stopping rule Delta BIC > -6."
        >
          <div class="bf-kpi-label">${formatMathHtml('BIC Optimal $N_{\\rm comp}$')}</div>
          <div class="bf-kpi-val">${deb ? (debOptN === 0 ? '0 comp (null)' : debOptN !== null ? `${debOptN} comp` : '--') : 'Pending'}</div>
          <div class="bf-kpi-sub">${deb ? `BIC = ${safeFixed(deb.bic, 1)}, &chi;&sup2;/&nu; = ${safeFixed(deb.chi2_red, 2)}` : 'Click Deblend System'}</div>
        </div>
        <div class="bf-kpi-card"
          data-tip-title="Total Column Density"
          data-tip="Summed column density across all BIC-selected Voigt components with propagated Jacobian covariance uncertainty."
        >
          <div class="bf-kpi-label">${formatMathHtml('Total $\\log_{10} N$ (cm$^{-2}$)')}</div>
          <div class="bf-kpi-val">${
            !deb
              ? 'N/A'
              : debOptN === 0
                ? 'None'
                : debComps.some((c) => c && typeof c === 'object' && this.isComponentSaturated(c, deb))
                  ? `&gt; ${safeFixed(deb.log10_n_total, 2)}`
                  : `${safeFixed(deb.log10_n_total, 2)} &plusmn; ${safeFixed(deb.log10_n_total_err, 2)}`
          }</div>
          <div class="bf-kpi-sub">${deb ? `${escapeHtml(typeof deb.ion === 'string' ? deb.ion : '')} (${escapeHtml(debLineIds.join(' + '))})` : 'Run deblender'}</div>
        </div>
      </div>
    `;

    const alertHtml = this.errorMsg
      ? `<div class="bf-panel" role="alert"><div class="bf-panel-title">Pipeline Error</div><div class="bf-panel-note">${escapeHtml(this.errorMsg)}</div></div>`
      : '';

    let tabHtml = '';
    if (this.activeTab === 'continuum') {
      tabHtml = this.buildContinuumTabHtml(res);
    } else if (this.activeTab === 'ranker') {
      tabHtml = this.buildRankerTabHtml(res);
    } else if (this.activeTab === 'deblend') {
      tabHtml = this.buildDeblendTabHtml(res, deb);
    } else {
      tabHtml = this.buildExportTabHtml(res, deb);
    }

    this.mainEl.innerHTML = kpiHtml + alertHtml + wrapTabPanel(tabHtml);
    this.wireMainEvents(res);

    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      this.renderRafId = window.requestAnimationFrame(() => {
        this.renderRafId = null;
        if (this.destroyed || !this.openState) return;
        if (this.activeTab === 'continuum') {
          this.drawContinuumAndSnrCanvas(res);
        } else if (this.activeTab === 'deblend' && this.deblend) {
          this.drawVoigtFitCanvas(this.deblend);
          this.drawBicCurveCanvas(this.deblend);
        }
      });
    }
  }

  private buildContinuumTabHtml(res: BlindFindResult): string {
    const dets = Array.isArray(res.matched_filter?.detections) ? res.matched_filter.detections : [];
    const waveLen = Array.isArray(res.wave_a) ? res.wave_a.length : 0;
    const keptPct =
      typeof res.continuum?.kept_fraction === 'number' && Number.isFinite(res.continuum.kept_fraction)
        ? (res.continuum.kept_fraction * 100).toFixed(1)
        : '--';
    const clipIters =
      typeof res.continuum?.iterations === 'number' && Number.isFinite(res.continuum.iterations)
        ? res.continuum.iterations
        : 0;
    const rows = dets
      .slice(0, 12)
      .map((d) => {
        if (!d || typeof d !== 'object') return '';
        const idxLabel = Number.isFinite(d.index) ? `#${d.index + 1}` : '--';
        return `
          <tr>
            <td class="bf-mono">${idxLabel}</td>
            <td class="bf-mono">${safeFixed(d.lambda_obs_a, 2)} &plusmn; ${safeFixed(d.lambda_err_a, 2)}</td>
            <td class="bf-mono">${safeFixed(d.significance_sigma, 1)}&sigma;</td>
            <td class="bf-mono">${typeof d.ew_obs_a === 'number' && Number.isFinite(d.ew_obs_a) ? (d.ew_obs_a * 1000).toFixed(1) : '--'} &plusmn; ${typeof d.ew_obs_err_a === 'number' && Number.isFinite(d.ew_obs_err_a) ? (d.ew_obs_err_a * 1000).toFixed(1) : '--'}</td>
            <td class="bf-mono">${safeFixed(d.fwhm_kms, 1)}</td>
            <td class="bf-mono">${safeFixed(d.best_scale_kms, 0)}</td>
            <td class="bf-mono">${safeFixed(d.flux_min, 3)}</td>
          </tr>
        `;
      })
      .join('');

    return `
      <div class="bf-panel" style="flex:1 1 auto;">
        <div class="bf-panel-head">
          <h3 class="bf-panel-title">${formatMathHtml('Raw Flux, Iterative $\\sigma$-Clipped Continuum $C(\\lambda)$ & Matched-Filter $S/N(\\lambda)$')}</h3>
          <span class="bf-panel-note">${escapeHtml(typeof res.instrument === 'string' ? res.instrument : '')}, ${waveLen} px, Kept ${keptPct}% continuum px, ${clipIters} clip iters</span>
        </div>
        <div class="bf-canvas-wrap">
          <canvas role="img" class="bf-canvas" data-canvas="continuum" data-cursor="crosshair" aria-label="Blind Finder continuum plot"></canvas>
        </div>
      </div>

      <div class="bf-panel">
        <div class="bf-panel-head">
          <h3 class="bf-panel-title">Detected Absorption Features (${dets.length} total)</h3>
          <button type="button" class="bf-btn bf-btn-sm bf-btn-primary" data-action="go-ranker" data-cursor="pointer">View Doublet Redshift Ranker &rarr;</button>
        </div>
        <div class="bf-table-wrap">
          <table class="bf-table">
            <thead>
              <tr>
                <th>ID</th>
                <th>${formatMathHtml('$\\lambda_{\\rm obs}$ (Å)')}</th>
                <th>${formatMathHtml('Peak $S/N$')}</th>
                <th>${formatMathHtml('$W_{\\rm obs}$ (mÅ)')}</th>
                <th>${formatMathHtml('FWHM (km s$^{-1}$)')}</th>
                <th>${formatMathHtml('Filter $b$ (km s$^{-1}$)')}</th>
                <th>${formatMathHtml('$F_{\\min}$')}</th>
              </tr>
            </thead>
            <tbody>
              ${rows || '<tr><td colspan="7" style="text-align:center;color:var(--text-muted);">No features exceeded threshold.</td></tr>'}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  private buildRankerTabHtml(res: BlindFindResult): string {
    const systems = Array.isArray(res.systems) ? res.systems : [];
    const rows = systems
      .map((sys, idx) => {
        if (!sys || typeof sys !== 'object') return '';
        const confClass =
          sys.confidence === 'Confirmed'
            ? 'bf-conf-confirmed'
            : sys.confidence === 'High'
              ? 'bf-conf-high'
              : sys.confidence === 'Candidate'
                ? 'bf-conf-candidate'
                : 'bf-conf-tentative';
        const chk = Array.isArray(sys.doublet_checks) ? sys.doublet_checks[0] : undefined;
        const ewRatio = chk && typeof chk.ew_ratio === 'number' && Number.isFinite(chk.ew_ratio) ? chk.ew_ratio : null;
        const ratioPct = ewRatio !== null ? Math.max(8, Math.min(100, ((ewRatio - 0.8) / 1.7) * 100)) : 0;
        const ratioColor = chk?.ratio_consistent ? 'var(--emerald, #10b981)' : 'var(--gold, #d97706)';
        const selected = idx === this.selectedSystemIdx ? 'bf-row-selected' : '';
        const zText = safeFixed(sys.z_abs, 5);
        const zErrText =
          typeof sys.z_err === 'number' && Number.isFinite(sys.z_err)
            ? `${(sys.z_err * 1e5).toFixed(1)}e-5`
            : '--';
        const rankLabel = Number.isFinite(sys.rank) ? `#${sys.rank}` : `#${idx + 1}`;
        const matchCount = Number.isFinite(sys.matched_line_count) ? sys.matched_line_count : 0;
        const ionCount = Number.isFinite(sys.distinct_ion_count) ? sys.distinct_ion_count : 0;
        return `
          <tr class="${selected}" data-select-sys="${idx}" data-cursor="pointer">
            <td class="bf-mono">
              <button type="button" class="bf-row-select-btn" data-select-sys-btn="${idx}" aria-pressed="${idx === this.selectedSystemIdx}" aria-label="Select system ${rankLabel} at redshift ${zText}" data-cursor="pointer">${rankLabel}</button>
            </td>
            <td class="bf-mono"><strong>${zText}</strong> &plusmn; ${zErrText}</td>
            <td><span class="bf-conf-badge ${confClass}">${escapeHtml(typeof sys.confidence === 'string' ? sys.confidence : '')}</span></td>
            <td><strong>${escapeHtml(typeof sys.primary_doublet_label === 'string' ? sys.primary_doublet_label : '')}</strong></td>
            <td class="bf-mono">${matchCount} (${ionCount} ions)</td>
            <td class="bf-mono">${safeFixed(sys.rms_delta_v_kms, 1)} km/s</td>
            <td>
              ${
                chk
                  ? `<div class="bf-ratio-bar">
                      <span>${safeFixed(chk.ew_ratio, 2)}</span>
                      <span class="bf-ratio-track"><span class="bf-ratio-fill" style="width:${ratioPct.toFixed(0)}%;background:${ratioColor};"></span></span>
                      <span style="font-size:10px;color:var(--text-secondary);">${escapeHtml(typeof chk.regime_label === 'string' ? chk.regime_label : '')}</span>
                    </div>`
                  : '<span style="color:var(--text-muted);">N/A</span>'
              }
            </td>
            <td class="bf-mono">${safeFixed(sys.combined_significance, 1)}&sigma;</td>
            <td>
              <button type="button" class="bf-btn bf-btn-sm bf-btn-primary" data-deblend-sys="${idx}" data-cursor="pointer">Deblend &rarr;</button>
            </td>
          </tr>
        `;
      })
      .join('');

    const activeSys = systems[this.selectedSystemIdx] ?? systems[0] ?? null;
    const matchedLines = Array.isArray(activeSys?.matched_lines) ? activeSys.matched_lines : [];
    const matchedRows = matchedLines
      .map((ml) => {
        if (!ml || typeof ml !== 'object') return '';
        return `
          <tr>
            <td><strong>${escapeHtml(typeof ml.label === 'string' ? ml.label : '')}</strong></td>
            <td class="bf-mono">${safeFixed(ml.lambda_rest_a, 2)}</td>
            <td class="bf-mono">${safeFixed(ml.lambda_expected_a, 2)}</td>
            <td class="bf-mono">${safeFixed(ml.lambda_obs_a, 2)}</td>
            <td class="bf-mono">${typeof ml.delta_v_kms === 'number' && Number.isFinite(ml.delta_v_kms) && ml.delta_v_kms >= 0 ? '+' : ''}${safeFixed(ml.delta_v_kms, 1)}</td>
            <td class="bf-mono">${safeFixed(ml.ew_rest_ma, 1)} &plusmn; ${safeFixed(ml.ew_rest_err_ma, 1)}</td>
            <td class="bf-mono">${safeFixed(ml.significance_sigma, 1)}&sigma;</td>
          </tr>
        `;
      })
      .join('');

    return `
      <div class="bf-panel">
        <div class="bf-panel-head">
          <h3 class="bf-panel-title">Candidate Absorber Redshift Ranker (${systems.length} systems)</h3>
          <span class="bf-panel-note">${formatMathHtml('Canonical doublets: Mg II, C IV, Si IV, O VI, N V, Fe II & H I; valid 2:1 EW ratio $1.0 \\le W_b/W_r \\le 2.3$')}</span>
        </div>
        <div class="bf-table-wrap">
          <table class="bf-table">
            <thead>
              <tr>
                <th>Rank</th>
                <th>${formatMathHtml('$z_{\\rm abs}$')}</th>
                <th>Confidence</th>
                <th>Primary Doublet</th>
                <th>Matches</th>
                <th>${formatMathHtml('RMS $|\\Delta v|$')}</th>
                <th>${formatMathHtml('Doublet $W_b / W_r$ Check')}</th>
                <th>${formatMathHtml('Combined $S/N$')}</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              ${rows || '<tr><td colspan="9" style="text-align:center;color:var(--text-muted);">No doublet systems identified at current threshold.</td></tr>'}
            </tbody>
          </table>
        </div>
      </div>

      ${
        activeSys
          ? `
        <div class="bf-panel">
          <div class="bf-panel-head">
            <h3 class="bf-panel-title">${formatMathHtml(`Matched Multi-Ion Transitions at $z_{\\rm abs} = ${safeFixed(activeSys.z_abs, 5)}$`)}</h3>
            <span class="bf-panel-note">Score ${safeFixed(activeSys.score, 1)}. Click any ranked system above to inspect its lines</span>
          </div>
          <div class="bf-table-wrap">
            <table class="bf-table">
              <thead>
                <tr>
                  <th>Transition</th>
                  <th>${formatMathHtml('$\\lambda_0$ (Å)')}</th>
                  <th>${formatMathHtml('$\\lambda_{\\rm exp}$ (Å)')}</th>
                  <th>${formatMathHtml('$\\lambda_{\\rm obs}$ (Å)')}</th>
                  <th>${formatMathHtml('$\\Delta v$ (km s$^{-1}$)')}</th>
                  <th>${formatMathHtml('$W_r$ (mÅ)')}</th>
                  <th>${formatMathHtml('$S/N$')}</th>
                </tr>
              </thead>
              <tbody>${matchedRows}</tbody>
            </table>
          </div>
        </div>
      `
          : ''
      }
    `;
  }

  private isComponentSaturated(c: DeblendedComponent, deb: AutoDeblendResult): boolean {
    if (typeof c.is_saturated === 'boolean') return c.is_saturated;
    if (!Number.isFinite(c.log10_n_cm2) || !Number.isFinite(c.b_kms)) return false;
    const transitions = Array.isArray(deb.transitions) ? deb.transitions : [];
    if (c.log10_n_cm2 >= 19.0 || transitions.length === 0) return false;
    return transitions.every((tr) => {
      if (!tr || typeof tr !== 'object' || !Number.isFinite(tr.f_osc) || !Number.isFinite(tr.lambda_rest_a)) {
        return false;
      }
      const tau0 =
        (1.4975e-15 * 10 ** c.log10_n_cm2 * tr.f_osc * tr.lambda_rest_a) / Math.max(c.b_kms, 1e-3);
      return Number.isFinite(tau0) && tau0 >= 5.0;
    });
  }

  private formatComponentLogN(c: DeblendedComponent, deb: AutoDeblendResult): string {
    if (this.isComponentSaturated(c, deb)) {
      return `&gt; ${safeFixed(c.log10_n_cm2, 2)} <span style="font-size:10px;opacity:0.8;" data-tooltip="Saturated component — column density is a lower limit">(sat)</span>`;
    }
    return `${safeFixed(c.log10_n_cm2, 2)} &plusmn; ${safeFixed(c.log_n_err_dex, 2)}`;
  }

  private buildDeblendTabHtml(res: BlindFindResult, deb: AutoDeblendResult | null): string {
    const systems = Array.isArray(res.systems) ? res.systems : [];
    const activeSys = systems[this.selectedSystemIdx] ?? systems[0] ?? null;
    const doubletChecks =
      activeSys && Array.isArray(activeSys.doublet_checks) ? activeSys.doublet_checks : [];
    const doubletChips = doubletChecks
      .map((chk) => {
        if (!chk || typeof chk !== 'object') return '';
        const strongId = typeof chk.strong_line_id === 'string' ? chk.strong_line_id : '';
        const weakId = typeof chk.weak_line_id === 'string' ? chk.weak_line_id : '';
        const ids = `${strongId},${weakId}`;
        const isCur = Boolean(deb && deb.ion === chk.ion);
        return `<button type="button" class="bf-chip ${isCur ? 'active' : ''}" aria-pressed="${isCur}" data-deblend-pair="${escapeHtml(ids)}" data-cursor="pointer">${escapeHtml(typeof chk.doublet_name === 'string' ? chk.doublet_name : '')}</button>`;
      })
      .join('');

    if (!deb) {
      if (this.loading) {
        return `
          <div class="bf-panel">
            <h3 class="bf-panel-title">BIC Multi-Component Voigt Deblender</h3>
            ${renderSkeletonCardStack({
              label: 'Running BIC multi-component Voigt deblender',
              cards: [
                { titleWidth: 48, lineWidths: [86, 66] },
                { titleWidth: 40, lineWidths: [74, 58], compact: true },
              ],
            })}
          </div>
        `;
      }
      return `
        <div class="bf-panel">
          <h3 class="bf-panel-title">BIC Multi-Component Voigt Deblender</h3>
          <div class="bf-panel-note">Select a candidate absorber system in Tab 2 (Doublet Ranker) and click Deblend System.</div>
        </div>
      `;
    }

    const compRows =
      deb.optimal_n_comp === 0 || !Array.isArray(deb.components) || deb.components.length === 0
        ? `<tr><td colspan="6" style="text-align:center;color:var(--text-muted);">Null model selected by BIC (no statistically significant absorption component; BIC(0) = ${safeFixed(deb.bic_null ?? deb.bic, 1)}).</td></tr>`
        : deb.components
            .map((c) => {
              if (!c || typeof c !== 'object') return '';
              return `
          <tr>
            <td class="bf-mono">c${Number.isFinite(c.index) ? c.index : '?'}</td>
            <td class="bf-mono">${safeFixed(c.z_comp, 6)}</td>
            <td class="bf-mono">${typeof c.v_center_kms === 'number' && Number.isFinite(c.v_center_kms) && c.v_center_kms >= 0 ? '+' : ''}${safeFixed(c.v_center_kms, 1)} &plusmn; ${safeFixed(c.v_err_kms, 1)}</td>
            <td class="bf-mono">${this.formatComponentLogN(c, deb)}</td>
            <td class="bf-mono">${safeFixed(c.b_kms, 1)} &plusmn; ${safeFixed(c.b_err_kms, 1)}</td>
            <td class="bf-mono">${safeFixed(c.ew_rest_ma, 1)} &plusmn; ${safeFixed(c.ew_rest_err_ma, 1)}</td>
          </tr>
        `;
            })
            .join('');

    const debIonLabel = typeof deb.ion === 'string' ? deb.ion : '';
    return `
      <div class="bf-panel">
        <div class="bf-panel-head">
          <h3 class="bf-panel-title">${formatMathHtml(`Joint Voigt Fit (${debIonLabel} at $z = ${safeFixed(deb.redshift, 5)}$) & BIC Selection Curve`)}</h3>
          <div class="bf-chip-row">${doubletChips}</div>
        </div>
        <div class="bf-deblend-grid">
          <div class="bf-canvas-wrap" style="min-height:365px;">
            <canvas role="img" class="bf-canvas" style="min-height:365px;" data-canvas="voigt-fit" data-cursor="crosshair" aria-label="Blind Finder voigt fit plot"></canvas>
          </div>
          <div class="bf-canvas-wrap" style="min-height:365px;">
            <canvas role="img" class="bf-canvas" style="min-height:365px;" data-canvas="bic-curve" data-cursor="crosshair" aria-label="Blind Finder bic curve plot"></canvas>
          </div>
        </div>
      </div>

      <div class="bf-panel">
        <div class="bf-panel-head">
          <h3 class="bf-panel-title">${formatMathHtml(`BIC-Selected Voigt Components ($N_{\\rm comp} = ${Number.isFinite(deb.optimal_n_comp) ? deb.optimal_n_comp : '--'}$, $\\chi^2_\\nu = ${safeFixed(deb.chi2_red, 2)}$, $\\mathrm{BIC} = ${safeFixed(deb.bic, 1)}$)`)}</h3>
          <button type="button" class="bf-btn bf-btn-sm bf-btn-primary" data-action="go-export" data-cursor="pointer">Open Publication Line-List Export &rarr;</button>
        </div>
        <div class="bf-table-wrap">
          <table class="bf-table">
            <thead>
              <tr>
                <th>Comp</th>
                <th>${formatMathHtml('$z_k$')}</th>
                <th>${formatMathHtml('$v_k$ (km s$^{-1}$)')}</th>
                <th>${formatMathHtml('$\\log_{10} N_k$ (cm$^{-2}$)')}</th>
                <th>${formatMathHtml('$b_k$ (km s$^{-1}$)')}</th>
                <th>${formatMathHtml('$W_r$ (mÅ)')}</th>
              </tr>
            </thead>
            <tbody>${compRows}</tbody>
          </table>
        </div>
      </div>
    `;
  }

  private buildExportTabHtml(res: BlindFindResult, deb: AutoDeblendResult | null): string {
    const debComps = Array.isArray(deb?.components) ? deb.components : [];
    const debIon = typeof deb?.ion === 'string' ? deb.ion : '';
    const compRows = deb
      ? debComps
          .map((c) => {
            if (!c || typeof c !== 'object') return '';
            return `
              <tr>
                <td class="bf-mono">${safeFixed(c.z_comp, 5)}</td>
                <td>${escapeHtml(debIon)} (c${Number.isFinite(c.index) ? c.index : '?'})</td>
                <td class="bf-mono">${typeof c.v_center_kms === 'number' && Number.isFinite(c.v_center_kms) && c.v_center_kms >= 0 ? '+' : ''}${safeFixed(c.v_center_kms, 1)} &plusmn; ${safeFixed(c.v_err_kms, 1)}</td>
                <td class="bf-mono">${this.formatComponentLogN(c, deb)}</td>
                <td class="bf-mono">${safeFixed(c.b_kms, 1)} &plusmn; ${safeFixed(c.b_err_kms, 1)}</td>
                <td class="bf-mono">${safeFixed(c.ew_rest_ma, 1)} &plusmn; ${safeFixed(c.ew_rest_err_ma, 1)}</td>
                <td class="bf-mono">${safeFixed(deb.chi2_red, 2)}</td>
              </tr>
            `;
          })
          .join('')
      : '';

    const hasSat = deb ? debComps.some((c) => c && typeof c === 'object' && this.isComponentSaturated(c, deb)) : false;
    const debOptN = deb && Number.isFinite(deb.optimal_n_comp) ? deb.optimal_n_comp : null;
    const totalRow =
      deb && debOptN !== null && debOptN > 0
        ? `
        <tr style="font-weight:650;background:var(--bg-surface-2);">
          <td class="bf-mono">${safeFixed(deb.redshift, 5)}</td>
          <td>${escapeHtml(debIon)} Total (N=${debOptN})</td>
          <td class="bf-mono">--</td>
          <td class="bf-mono">${hasSat ? `&gt; ${safeFixed(deb.log10_n_total, 2)}` : `${safeFixed(deb.log10_n_total, 2)} &plusmn; ${safeFixed(deb.log10_n_total_err, 2)}`}</td>
          <td class="bf-mono">--</td>
          <td class="bf-mono">--</td>
          <td class="bf-mono">BIC ${safeFixed(deb.bic, 1)}</td>
        </tr>
      `
        : '';

    const previewHtml = this.exportBundle
      ? `<pre class="bf-code-box">${escapeHtml(
          this.exportPreviewMode === 'latex' ? this.exportBundle.latex : this.exportBundle.csv,
        )}</pre>`
      : `<div class="bf-code-box">${renderSkeletonLines({
          label: 'Generating publication line list',
          widths: [68, 92, 84, 62],
          includeTitle: true,
        })}</div>`;

    return `
      <div class="bf-panel">
        <div class="bf-panel-head">
          <h3 class="bf-panel-title">Publication Voigt Line List (${escapeHtml(res.object_name)})</h3>
          <div class="bf-chip-row">
            <button type="button" class="bf-btn bf-btn-sm" data-export-action="copy-csv" data-cursor="pointer">Copy CSV</button>
            <button type="button" class="bf-btn bf-btn-sm" data-export-action="dl-csv" data-cursor="pointer">${iconSvg('download', 12)} <span>CSV</span></button>
            <button type="button" class="bf-btn bf-btn-sm bf-btn-primary" data-export-action="copy-tex" data-cursor="pointer">Copy ApJ LaTeX</button>
            <button type="button" class="bf-btn bf-btn-sm bf-btn-primary" data-export-action="dl-tex" data-cursor="pointer">${iconSvg('download', 12)} <span>ApJ .tex</span></button>
          </div>
        </div>
        <div class="bf-table-wrap">
          <table class="bf-table">
            <thead>
              <tr>
                <th>${formatMathHtml('$z$')}</th>
                <th>Ion / Component</th>
                <th>${formatMathHtml('$v_k$ (km s$^{-1}$)')}</th>
                <th>${formatMathHtml('$\\log_{10} N_k$ (cm$^{-2}$)')}</th>
                <th>${formatMathHtml('$b_k$ (km s$^{-1}$)')}</th>
                <th>${formatMathHtml('$W_r$ (mÅ)')}</th>
                <th>${formatMathHtml('$\\chi^2_\\nu$ / BIC')}</th>
              </tr>
            </thead>
            <tbody>
              ${compRows || '<tr><td colspan="7" style="text-align:center;color:var(--text-muted);">Deblend a system to populate Voigt component parameters.</td></tr>'}
              ${totalRow}
            </tbody>
          </table>
        </div>
      </div>

      <div class="bf-panel">
        <div class="bf-panel-head">
          <h3 class="bf-panel-title">Manuscript Table &amp; CSV Preview</h3>
          <div class="bf-chip-row">
            <button type="button" class="bf-chip ${this.exportPreviewMode === 'latex' ? 'active' : ''}" aria-pressed="${this.exportPreviewMode === 'latex'}" data-preview-mode="latex" data-cursor="pointer">ApJ deluxetable*</button>
            <button type="button" class="bf-chip ${this.exportPreviewMode === 'csv' ? 'active' : ''}" aria-pressed="${this.exportPreviewMode === 'csv'}" data-preview-mode="csv" data-cursor="pointer">CSV Line List</button>
          </div>
        </div>
        ${previewHtml}
      </div>
    `;
  }

  private wireMainEvents(res: BlindFindResult): void {
    this.mainEl.querySelector('[data-action="go-ranker"]')?.addEventListener('click', () => {
      uisfx.play('select');
      this.setActiveTab('ranker');
    });
    this.mainEl.querySelector('[data-action="go-export"]')?.addEventListener('click', () => {
      uisfx.play('select');
      this.setActiveTab('export');
    });

    const systems = Array.isArray(res.systems) ? res.systems : [];
    this.mainEl.querySelectorAll<HTMLElement>('[data-select-sys]').forEach((row) => {
      row.addEventListener('click', (e) => {
        if ((e.target as HTMLElement).closest('[data-deblend-sys]')) return;
        const fromSelectBtn = Boolean((e.target as HTMLElement).closest('[data-select-sys-btn]'));
        const idx = Number(row.dataset.selectSys);
        if (
          Number.isInteger(idx) &&
          idx >= 0 &&
          idx < systems.length &&
          idx !== this.selectedSystemIdx
        ) {
          this.selectedSystemIdx = idx;
          uisfx.play('select');
          this.renderMain();
          if (fromSelectBtn) {
            this.mainEl
              .querySelector<HTMLButtonElement>(`[data-select-sys-btn="${idx}"]`)
              ?.focus({ preventScroll: true });
          }
        }
      });
    });

    this.mainEl.querySelectorAll<HTMLButtonElement>('[data-deblend-sys]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const idx = Number(btn.dataset.deblendSys);
        if (Number.isInteger(idx) && idx >= 0 && idx < systems.length) {
          uisfx.play('click');
          void this.deblendSystem(idx);
        }
      });
    });

    this.mainEl.querySelectorAll<HTMLButtonElement>('[data-deblend-pair]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const ids = (btn.dataset.deblendPair ?? '')
          .split(',')
          .map((id) => id.trim())
          .filter(Boolean);
        if (ids.length > 0) {
          uisfx.play('click');
          void this.deblendSystem(this.selectedSystemIdx, ids);
        }
      });
    });

    this.mainEl.querySelectorAll<HTMLButtonElement>('[data-preview-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.previewMode;
        if ((mode === 'latex' || mode === 'csv') && mode !== this.exportPreviewMode) {
          this.exportPreviewMode = mode;
          uisfx.play('select');
          this.renderMain();
        }
      });
    });

    this.mainEl.querySelectorAll<HTMLButtonElement>('[data-export-action]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const act = btn.dataset.exportAction;
        try {
          if (!this.exportBundle) {
            await (this.exportPromise ?? this.refreshExportBundle());
          }
          if (this.destroyed || !this.openState || this.result !== res) return;
          const b = this.exportBundle;
          if (!b) {
            this.options.onNotify?.('Export unavailable', 'Line list bundle could not be generated');
            return;
          }
          if ((act === 'copy-csv' || act === 'dl-csv') && !b.csv) {
            this.options.onNotify?.('Export unavailable', 'CSV line list is empty');
            return;
          }
          if ((act === 'copy-tex' || act === 'dl-tex') && !b.latex) {
            this.options.onNotify?.('Export unavailable', 'ApJ LaTeX table is empty');
            return;
          }
          uisfx.play('select');
          if (act === 'copy-csv') {
            await copyTextToClipboard(b.csv);
            if (this.destroyed || !this.openState) return;
            this.options.onNotify?.('Copied line-list CSV', res.object_name);
          } else if (act === 'dl-csv') {
            triggerDownload(b.csv, b.filename_csv, 'text/csv;charset=utf-8');
            this.options.onNotify?.('Downloaded CSV', b.filename_csv);
          } else if (act === 'copy-tex') {
            await copyTextToClipboard(b.latex);
            if (this.destroyed || !this.openState) return;
            this.options.onNotify?.('Copied ApJ deluxetable* LaTeX', res.object_name);
          } else if (act === 'dl-tex') {
            triggerDownload(b.latex, b.filename_tex, 'application/x-tex;charset=utf-8');
            this.options.onNotify?.('Downloaded ApJ LaTeX', b.filename_tex);
          }
        } catch (err) {
          if (this.destroyed) return;
          const msg = formatErrorMessage(err);
          this.setStatus(`<span style="color:var(--red,#ef4444);">Export error: ${escapeHtml(msg)}</span>`);
          this.options.onNotify?.('Export failed', msg);
        }
      });
    });
  }

  private drawContinuumAndSnrCanvas(res: BlindFindResult): void {
    const canvas = this.mainEl.querySelector<HTMLCanvasElement>('[data-canvas="continuum"]');
    if (!canvas) return;
    const setup = setupHiDpiCanvas(canvas, 820, 410, 300, 200);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const pal = getCanvasPalette();

    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, w, h);

    const wave = Array.isArray(res.wave_a) ? res.wave_a : [];
    const flux = Array.isArray(res.flux_raw) ? res.flux_raw : [];
    const cont = Array.isArray(res.continuum?.continuum) ? res.continuum.continuum : [];
    const cerr = Array.isArray(res.continuum?.continuum_err) ? res.continuum.continuum_err : [];
    const snr = Array.isArray(res.matched_filter?.snr_profile) ? res.matched_filter.snr_profile : [];
    const detections = Array.isArray(res.matched_filter?.detections) ? res.matched_filter.detections : [];
    const n = wave.length;
    if (n < 4) return;

    const padL = 56;
    const padR = 18;
    const padT = 24;
    const padB = 34;
    const gap = 22;
    const innerW = Math.max(120, w - padL - padR);
    const totalH = Math.max(160, h - padT - padB - gap);
    const topH = Math.round(totalH * 0.56);
    const botH = totalH - topH;
    const topY0 = padT;
    const botY0 = padT + topH + gap;

    const [wMin, wMax] = finiteRange(wave, 1200, 1300);
    const wSpan = Math.max(1e-6, wMax - wMin);
    const xOf = (lam: number) => padL + ((lam - wMin) / wSpan) * innerW;

    // Top panel flux bounds
    let fMin = 0;
    let fMax = 1.6;
    for (let i = 0; i < n; i++) {
      if (i < flux.length && Number.isFinite(flux[i])) {
        if (flux[i] < fMin) fMin = flux[i];
        if (flux[i] > fMax) fMax = flux[i];
      }
      if (i < cont.length && Number.isFinite(cont[i]) && cont[i] * 1.15 > fMax) fMax = cont[i] * 1.15;
    }
    fMin = Math.min(0, fMin * 1.05);
    fMax = Math.max(fMin + 0.5, fMax * 1.08);
    const yFlux = (f: number) => topY0 + topH - ((f - fMin) / (fMax - fMin)) * topH;

    // Bottom panel SNR bounds
    const safeThresh = Number.isFinite(this.sigmaThresh) ? this.sigmaThresh : 4.0;
    let snrMax = Math.max(safeThresh * 1.6, 8.0);
    for (let i = 0; i < snr.length; i++) {
      if (Number.isFinite(snr[i]) && snr[i] > snrMax) snrMax = snr[i];
    }
    snrMax *= 1.12;
    const snrMin = -2.5;
    const ySnr = (s: number) => botY0 + botH - ((s - snrMin) / (snrMax - snrMin)) * botH;

    // Backgrounds
    ctx.fillStyle = pal.plotBg;
    ctx.fillRect(padL, topY0, innerW, topH);
    ctx.fillRect(padL, botY0, innerW, botH);

    // Detection highlight bands across both panels
    ctx.fillStyle = pal.detectShade;
    for (const d of detections) {
      if (!d || !Number.isFinite(d.lambda_min_a) || !Number.isFinite(d.lambda_max_a)) continue;
      const x1 = xOf(d.lambda_min_a);
      const x2 = xOf(d.lambda_max_a);
      const bw = Math.max(3, x2 - x1);
      ctx.fillRect(x1, topY0, bw, topH);
      ctx.fillRect(x1, botY0, bw, botH);
    }

    // Grid lines
    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 1;
    const xTicks = 6;
    for (let t = 0; t <= xTicks; t++) {
      const x = padL + (t / xTicks) * innerW;
      ctx.beginPath();
      ctx.moveTo(x, topY0);
      ctx.lineTo(x, topY0 + topH);
      ctx.moveTo(x, botY0);
      ctx.lineTo(x, botY0 + botH);
      ctx.stroke();
    }
    for (let t = 0; t <= 3; t++) {
      const yt = topY0 + (t / 3) * topH;
      ctx.beginPath();
      ctx.moveTo(padL, yt);
      ctx.lineTo(padL + innerW, yt);
      ctx.stroke();
    }
    for (let t = 0; t <= 3; t++) {
      const yb = botY0 + (t / 3) * botH;
      ctx.beginPath();
      ctx.moveTo(padL, yb);
      ctx.lineTo(padL + innerW, yb);
      ctx.stroke();
    }

    // Downsample stride for crisp rendering on dense spectra while preserving absorption dips / SNR peaks
    const stride = Math.max(1, Math.floor(n / (innerW * 1.5)));

    // Raw flux trace
    ctx.strokeStyle = pal.flux;
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    let fluxStarted = false;
    for (let i = 0; i < n; i += stride) {
      let lo = Infinity;
      let loIdx = -1;
      const end = Math.min(n, flux.length, i + stride);
      for (let j = i; j < end; j++) {
        if (Number.isFinite(wave[j]) && Number.isFinite(flux[j]) && flux[j] < lo) {
          lo = flux[j];
          loIdx = j;
        }
      }
      if (loIdx < 0) continue;
      const x = xOf(wave[loIdx]);
      const y = yFlux(lo);
      if (!fluxStarted) {
        ctx.moveTo(x, y);
        fluxStarted = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    if (fluxStarted) ctx.stroke();

    // Continuum uncertainty band (+/- 3*err for visibility if tiny)
    const contStride = Math.max(1, Math.floor(n / 200));
    ctx.fillStyle = pal.contBand;
    ctx.beginPath();
    let bandCount = 0;
    for (let i = 0; i < n && i < cont.length; i += contStride) {
      if (!Number.isFinite(wave[i]) || !Number.isFinite(cont[i])) continue;
      const errVal = i < cerr.length && Number.isFinite(cerr[i]) ? Math.max(0, cerr[i]) : 0;
      const x = xOf(wave[i]);
      const y = yFlux(cont[i] + Math.max(errVal * 3, 0.02));
      if (bandCount === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
      bandCount++;
    }
    for (let i = Math.min(n, cont.length) - 1; i >= 0; i -= contStride) {
      if (!Number.isFinite(wave[i]) || !Number.isFinite(cont[i])) continue;
      const errVal = i < cerr.length && Number.isFinite(cerr[i]) ? Math.max(0, cerr[i]) : 0;
      const x = xOf(wave[i]);
      const y = yFlux(cont[i] - Math.max(errVal * 3, 0.02));
      ctx.lineTo(x, y);
    }
    if (bandCount > 1) {
      ctx.closePath();
      ctx.fill();
    }

    // Fitted Chebyshev continuum curve
    ctx.strokeStyle = pal.continuum;
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    let contStarted = false;
    for (let i = 0; i < n && i < cont.length; i += Math.max(1, Math.floor(n / 240))) {
      if (!Number.isFinite(wave[i]) || !Number.isFinite(cont[i])) continue;
      const x = xOf(wave[i]);
      const y = yFlux(cont[i]);
      if (!contStarted) {
        ctx.moveTo(x, y);
        contStarted = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    if (contStarted) ctx.stroke();

    // Matched-filter SNR curve (preserve local max per bin)
    ctx.strokeStyle = pal.snrLine;
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    let snrStarted = false;
    for (let i = 0; i < n; i += stride) {
      let hi = -Infinity;
      let hiIdx = -1;
      const end = Math.min(n, snr.length, i + stride);
      for (let j = i; j < end; j++) {
        if (Number.isFinite(wave[j]) && Number.isFinite(snr[j]) && snr[j] > hi) {
          hi = snr[j];
          hiIdx = j;
        }
      }
      if (hiIdx < 0) continue;
      const x = xOf(wave[hiIdx]);
      const y = ySnr(Math.max(snrMin, hi));
      if (!snrStarted) {
        ctx.moveTo(x, y);
        snrStarted = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    if (snrStarted) ctx.stroke();

    // Threshold line on bottom panel
    const yTh = ySnr(safeThresh);
    ctx.save();
    ctx.strokeStyle = pal.thresh;
    ctx.lineWidth = 1.4;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(padL, yTh);
    ctx.lineTo(padL + innerW, yTh);
    ctx.stroke();
    ctx.restore();

    ctx.fillStyle = pal.thresh;
    ctx.font = `600 10.5px ${UI_MONO}`;
    ctx.textAlign = 'right';
    ctx.fillText(`thresh = ${safeThresh.toFixed(1)}σ`, padL + innerW - 6, yTh - 5);

    // Annotate top matched lines from top system (or top detections)
    const systems = Array.isArray(res.systems) ? res.systems : [];
    const topSys = systems[this.selectedSystemIdx] ?? systems[0];
    ctx.font = `600 10px ${UI_SANS}`;
    ctx.textAlign = 'center';
    if (topSys && Array.isArray(topSys.matched_lines)) {
      let lastLabelX = -100;
      for (const ml of topSys.matched_lines) {
        if (!ml || !Number.isFinite(ml.lambda_obs_a)) continue;
        const x = xOf(ml.lambda_obs_a);
        ctx.strokeStyle = pal.emerald;
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(x, topY0);
        ctx.lineTo(x, topY0 + 14);
        ctx.stroke();
        if (x - lastLabelX > 52) {
          ctx.fillStyle = pal.emerald;
          ctx.fillText(typeof ml.ion === 'string' ? ml.ion : '', x, topY0 - 6);
          lastLabelX = x;
        }
      }
    }

    // Detection peak dots on SNR panel
    ctx.fillStyle = pal.gold;
    for (const d of detections) {
      if (!d || !Number.isFinite(d.lambda_obs_a) || !Number.isFinite(d.significance_sigma)) continue;
      const x = xOf(d.lambda_obs_a);
      const y = ySnr(Math.min(snrMax * 0.96, d.significance_sigma));
      ctx.beginPath();
      ctx.arc(x, y, 3.2, 0, Math.PI * 2);
      ctx.fill();
    }

    // Panel borders & axes
    ctx.strokeStyle = pal.axis;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, topY0, innerW, topH);
    ctx.strokeRect(padL, botY0, innerW, botH);

    // Tick labels
    ctx.fillStyle = pal.muted;
    ctx.font = `10.5px ${UI_MONO}`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let t = 0; t <= 3; t++) {
      const val = fMin + (1 - t / 3) * (fMax - fMin);
      ctx.fillText(val.toFixed(2), padL - 6, topY0 + (t / 3) * topH);
    }
    for (let t = 0; t <= 3; t++) {
      const val = snrMin + (1 - t / 3) * (snrMax - snrMin);
      ctx.fillText(val.toFixed(0), padL - 6, botY0 + (t / 3) * botH);
    }

    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let t = 0; t <= xTicks; t++) {
      const lam = wMin + (t / xTicks) * wSpan;
      ctx.fillText(`${lam.toFixed(0)}`, padL + (t / xTicks) * innerW, botY0 + botH + 6);
    }

    // Axis titles with publication math
    ctx.fillStyle = pal.text;
    ctx.textAlign = 'center';
    drawMathText(ctx, 'Observed Wavelength λ [Å]', padL + innerW / 2, h - 14, {
      size: 11.5,
      color: pal.text,
      align: 'center',
    });

    ctx.save();
    ctx.translate(14, topY0 + topH / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Flux F(λ)', 0, 0, { size: 11, color: pal.text, align: 'center' });
    ctx.restore();

    ctx.save();
    ctx.translate(14, botY0 + botH / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Matched S/N', 0, 0, { size: 11, color: pal.text, align: 'center' });
    ctx.restore();

    // Compact legend top-right of upper panel
    ctx.font = `600 10.5px ${UI_SANS}`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'top';
    ctx.fillStyle = pal.continuum;
    ctx.fillText('Continuum C(λ)', padL + innerW - 8, topY0 + 6);
    ctx.fillStyle = pal.flux;
    ctx.fillText('Raw Flux F(λ)', padL + innerW - 108, topY0 + 6);
  }

  private drawVoigtFitCanvas(deb: AutoDeblendResult): void {
    const canvas = this.mainEl.querySelector<HTMLCanvasElement>('[data-canvas="voigt-fit"]');
    if (!canvas) return;
    const setup = setupHiDpiCanvas(canvas, 540, 365, 300, 200);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const pal = getCanvasPalette();

    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, w, h);

    const trs = (Array.isArray(deb.transitions) ? deb.transitions : [])
      .filter((tr): tr is TransitionFitOutput => Boolean(tr && typeof tr === 'object'))
      .slice(0, 2);
    if (trs.length === 0) return;
    const components = Array.isArray(deb.components) ? deb.components : [];

    const padL = 52;
    const padR = 16;
    const padT = 22;
    const padB = 34;
    const resH = 54;
    const gap = 14;
    const innerW = Math.max(120, w - padL - padR);
    const fluxAvailH = Math.max(120, h - padT - padB - resH - gap * trs.length);
    const panelH = Math.floor(fluxAvailH / trs.length);

    const pVel = Array.isArray(trs[0].vel_kms) ? trs[0].vel_kms : [];
    const [vMin, vMax] = finiteRange(pVel, -250, 250);
    const vSpan = Math.max(1e-6, vMax - vMin);
    const xOf = (v: number) => padL + ((v - vMin) / vSpan) * innerW;

    trs.forEach((tr, ti) => {
      const vel = Array.isArray(tr.vel_kms) ? tr.vel_kms : [];
      const obs = Array.isArray(tr.flux_obs) ? tr.flux_obs : [];
      const model = Array.isArray(tr.model_flux) ? tr.model_flux : [];
      const compFluxes = Array.isArray(tr.component_fluxes) ? tr.component_fluxes : [];
      const y0 = padT + ti * (panelH + gap);
      const yOf = (f: number) => y0 + panelH - ((f - -0.08) / 1.28) * panelH;

      ctx.fillStyle = pal.plotBg;
      ctx.fillRect(padL, y0, innerW, panelH);

      // Grid & continuum line
      ctx.strokeStyle = pal.grid;
      ctx.lineWidth = 1;
      for (const fTick of [0, 0.5, 1.0]) {
        const y = yOf(fTick);
        ctx.beginPath();
        ctx.moveTo(padL, y);
        ctx.lineTo(padL + innerW, y);
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.moveTo(xOf(0), y0);
      ctx.lineTo(xOf(0), y0 + panelH);
      ctx.stroke();

      // Observed flux step curve
      ctx.strokeStyle = pal.flux;
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      let obsStarted = false;
      for (let i = 0; i < vel.length && i < obs.length; i++) {
        if (!Number.isFinite(vel[i]) || !Number.isFinite(obs[i])) {
          obsStarted = false;
          continue;
        }
        const x = xOf(vel[i]);
        const y = yOf(Math.max(-0.08, Math.min(1.2, obs[i])));
        if (!obsStarted) {
          ctx.moveTo(x, y);
          obsStarted = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();

      // Individual Voigt components (dashed colored lines)
      compFluxes.forEach((cFlux, ci) => {
        if (!Array.isArray(cFlux)) return;
        ctx.save();
        ctx.strokeStyle = pal.compColors[ci % pal.compColors.length];
        ctx.lineWidth = 1.4;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        let compStarted = false;
        for (let i = 0; i < vel.length && i < cFlux.length; i++) {
          if (!Number.isFinite(vel[i]) || !Number.isFinite(cFlux[i])) {
            compStarted = false;
            continue;
          }
          const x = xOf(vel[i]);
          const y = yOf(Math.max(-0.08, Math.min(1.2, cFlux[i])));
          if (!compStarted) {
            ctx.moveTo(x, y);
            compStarted = true;
          } else {
            ctx.lineTo(x, y);
          }
        }
        ctx.stroke();
        ctx.restore();
      });

      // Total Voigt model
      ctx.strokeStyle = pal.model;
      ctx.lineWidth = 2.1;
      ctx.beginPath();
      let modelStarted = false;
      for (let i = 0; i < vel.length && i < model.length; i++) {
        if (!Number.isFinite(vel[i]) || !Number.isFinite(model[i])) {
          modelStarted = false;
          continue;
        }
        const x = xOf(vel[i]);
        const y = yOf(Math.max(-0.08, Math.min(1.2, model[i])));
        if (!modelStarted) {
          ctx.moveTo(x, y);
          modelStarted = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();

      // Component centroid tick marks along top
      components.forEach((c, ci) => {
        if (!c || !Number.isFinite(c.v_center_kms)) return;
        const xc = xOf(c.v_center_kms);
        ctx.strokeStyle = pal.compColors[ci % pal.compColors.length];
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(xc, y0 + 2);
        ctx.lineTo(xc, y0 + 12);
        ctx.stroke();
      });

      // Transition badge
      ctx.fillStyle = pal.text;
      ctx.font = `600 11px ${UI_SANS}`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(typeof tr.label === 'string' ? tr.label : '', padL + 7, y0 + 5);

      // Border & y-ticks
      ctx.strokeStyle = pal.axis;
      ctx.lineWidth = 1;
      ctx.strokeRect(padL, y0, innerW, panelH);

      ctx.fillStyle = pal.muted;
      ctx.font = `10px ${UI_MONO}`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      for (const fTick of [0.0, 0.5, 1.0]) {
        ctx.fillText(fTick.toFixed(1), padL - 6, yOf(fTick));
      }
    });

    // Normalized residual strip for primary transition
    const resY0 = padT + trs.length * (panelH + gap);
    const yRes = (r: number) => resY0 + resH / 2 - (Math.max(-3.5, Math.min(3.5, r)) / 3.5) * (resH * 0.44);

    ctx.fillStyle = pal.plotBg;
    ctx.fillRect(padL, resY0, innerW, resH);

    // +/- 2 sigma dashed lines
    ctx.save();
    ctx.strokeStyle = pal.grid;
    ctx.setLineDash([3, 3]);
    for (const s of [-2, 0, 2]) {
      const ys = yRes(s);
      ctx.beginPath();
      ctx.moveTo(padL, ys);
      ctx.lineTo(padL + innerW, ys);
      ctx.stroke();
    }
    ctx.restore();

    const pTr = trs[0];
    const pRes = Array.isArray(pTr.residuals_sigma) ? pTr.residuals_sigma : [];
    ctx.strokeStyle = pal.residual;
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    let resStarted = false;
    for (let i = 0; i < pVel.length; i++) {
      const rv = pRes[i];
      if (!Number.isFinite(pVel[i]) || !Number.isFinite(rv)) {
        resStarted = false;
        continue;
      }
      const x = xOf(pVel[i]);
      const y = yRes(rv);
      if (!resStarted) {
        ctx.moveTo(x, y);
        resStarted = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    if (resStarted) ctx.stroke();

    ctx.strokeStyle = pal.axis;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, resY0, innerW, resH);

    ctx.fillStyle = pal.muted;
    ctx.font = `9.5px ${UI_MONO}`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText('+2σ', padL - 5, yRes(2));
    ctx.fillText('0', padL - 5, yRes(0));
    ctx.fillText('-2σ', padL - 5, yRes(-2));

    // X-axis velocity ticks
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.font = `10px ${UI_MONO}`;
    for (let t = 0; t <= 4; t++) {
      const v = vMin + (t / 4) * vSpan;
      ctx.fillText(`${v >= 0 ? '+' : ''}${v.toFixed(0)}`, padL + (t / 4) * innerW, resY0 + resH + 5);
    }

    drawMathText(ctx, 'Rest-Frame Velocity v [km s⁻¹]', padL + innerW / 2, h - 12, {
      size: 11,
      color: pal.text,
      align: 'center',
    });
  }

  private drawBicCurveCanvas(deb: AutoDeblendResult): void {
    const canvas = this.mainEl.querySelector<HTMLCanvasElement>('[data-canvas="bic-curve"]');
    if (!canvas) return;
    const setup = setupHiDpiCanvas(canvas, 320, 365, 300, 200);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const pal = getCanvasPalette();

    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, w, h);

    const pts = (Array.isArray(deb.bic_curve) ? deb.bic_curve : []).filter(
      (p) => Boolean(p) && typeof p === 'object' && Number.isFinite(p.n_comp) && Number.isFinite(p.bic),
    );
    if (pts.length === 0) return;

    const padL = 56;
    const padR = 18;
    const padT = 32;
    const padB = 42;
    const innerW = Math.max(100, w - padL - padR);
    const innerH = Math.max(120, h - padT - padB);

    ctx.fillStyle = pal.plotBg;
    ctx.fillRect(padL, padT, innerW, innerH);

    const kMax = pts.reduce((acc, p) => Math.max(acc, p.n_comp), 3);
    const [bMin, bMax] = finiteRange(
      pts.map((p) => p.bic),
      0,
      12,
    );
    const span = Math.max(12, bMax - bMin);
    const yLo = bMin - 0.14 * span;
    const yHi = bMax + 0.18 * span;

    const xOf = (k: number) => padL + ((k - 0.6) / Math.max(1, kMax - 0.2)) * innerW;
    const yOf = (b: number) => padT + innerH - ((b - yLo) / (yHi - yLo)) * innerH;

    // Grid
    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 1;
    for (let t = 0; t <= 4; t++) {
      const y = padT + (t / 4) * innerH;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + innerW, y);
      ctx.stroke();
    }
    for (let k = 1; k <= kMax; k++) {
      const x = xOf(k);
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + innerH);
      ctx.stroke();
    }

    // Connecting line
    ctx.strokeStyle = pal.blue;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    pts.forEach((p, idx) => {
      const x = xOf(p.n_comp);
      const y = yOf(p.bic);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Points & Delta BIC labels
    for (const p of pts) {
      const x = xOf(p.n_comp);
      const y = yOf(p.bic);
      if (p.selected) {
        ctx.fillStyle = pal.gold;
        ctx.beginPath();
        ctx.arc(x, y, 7.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = pal.text;
        ctx.lineWidth = 1.6;
        ctx.stroke();

        ctx.fillStyle = pal.gold;
        ctx.font = `700 10.5px ${UI_SANS}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.fillText(`Optimal N = ${p.n_comp}`, x, y - 11);
      } else {
        ctx.fillStyle = pal.blue;
        ctx.beginPath();
        ctx.arc(x, y, 4.8, 0, Math.PI * 2);
        ctx.fill();
      }

      if (typeof p.delta_bic === 'number' && Number.isFinite(p.delta_bic)) {
        const thresh = Number.isFinite(deb.delta_bic_threshold) ? deb.delta_bic_threshold : 6.0;
        ctx.fillStyle = p.delta_bic <= -thresh ? pal.emerald : pal.muted;
        ctx.font = `600 9.5px ${UI_MONO}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        const sign = p.delta_bic >= 0 ? '+' : '';
        ctx.fillText(`Δ${sign}${p.delta_bic.toFixed(1)}`, x, y + 10);
      }
    }

    // Border & axes
    ctx.strokeStyle = pal.axis;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, innerW, innerH);

    // Title
    drawMathText(ctx, 'BIC(k) = χ² + 3k ln(N_pix)', padL + innerW / 2, 16, {
      size: 11.5,
      color: pal.text,
      align: 'center',
    });

    // Ticks
    ctx.fillStyle = pal.muted;
    ctx.font = `10px ${UI_MONO}`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let t = 0; t <= 4; t++) {
      const val = yLo + (1 - t / 4) * (yHi - yLo);
      ctx.fillText(val.toFixed(0), padL - 6, padT + (t / 4) * innerH);
    }

    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let k = 1; k <= kMax; k++) {
      ctx.fillText(`${k}`, xOf(k), padT + innerH + 6);
    }

    drawMathText(ctx, 'Number of Voigt Components N_comp', padL + innerW / 2, h - 14, {
      size: 11,
      color: pal.text,
      align: 'center',
    });
  }

  destroy(): void {
    this.destroyed = true;
    this._unbindRovingTablists();
    this.listenerAbort.abort();
    this.close({ silent: true });
    this.cancelPendingWork();
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this._unsubStore?.();
    this._unsubStore = null;
    this.el.remove();
  }
}
