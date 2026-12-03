import { API_BASE } from '../api/client';
import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { store } from '../state/store';
import type { CosmicObject, IonSpectrum } from '../types';
import { drawMathText, escapeHtml, formatMathHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';
import { UI_SANS, UI_MONO } from '../utils/typography';

import { bindRovingTablist } from '../lib/rovingTablist';
export type ObsCensorFlag = 'detection' | 'upper_limit' | 'lower_limit';
export type AbsorberModelKind = 'single_phase_pie' | 'two_phase_pie_cie' | 'pure_cie';
export type BayesianTabId = 'corner' | 'predictive' | 'evidence' | 'chains';

export interface IonConstraintRow {
  ion: string;
  log_n: number;
  sigma: number;
  flag: ObsCensorFlag;
}

export interface AbsorberPreset {
  id: string;
  name: string;
  short_label: string;
  category: string;
  description: string;
  literature_ref: string;
  redshift: number;
  cloudy_model: string;
  recommended_model: AbsorberModelKind;
  observations: IonConstraintRow[];
}

interface ParameterPosterior {
  key: string;
  label: string;
  latex_label: string;
  unit: string;
  is_derived: boolean;
  median: number;
  mean: number;
  std: number;
  p16: number;
  p84: number;
  p025: number;
  p975: number;
  map_value: number;
  r_hat: number;
  ess: number;
  tau_int: number;
  kde_x: number[];
  kde_y: number[];
  hist_edges: number[];
  hist_counts: number[];
}

interface CornerPair2D {
  row_idx: number;
  col_idx: number;
  x_key: string;
  y_key: string;
  nx: number;
  ny: number;
  x_min: number;
  x_max: number;
  y_min: number;
  y_max: number;
  density: number[];
  level_68: number;
  level_95: number;
  corr_r: number;
}

interface IonPredictiveCheck {
  ion: string;
  label: string;
  obs_log_n: number;
  obs_sigma: number;
  flag: ObsCensorFlag;
  pred_median: number;
  pred_p16: number;
  pred_p84: number;
  pred_p025: number;
  pred_p975: number;
  pred_map: number;
  residual_sigma: number;
  satisfied: boolean;
  phase1_median?: number | null;
  phase2_median?: number | null;
}

interface McmcDiagnostics {
  n_walkers: number;
  n_burn: number;
  n_steps: number;
  n_samples_total: number;
  acceptance_fraction: number;
  max_r_hat: number;
  min_ess: number;
  max_tau_int: number;
  converged: boolean;
  log_likelihood_map: number;
  chi2_detections_map: number;
  n_detections: number;
  n_upper_limits: number;
  n_lower_limits: number;
}

interface ParameterTrace {
  key: string;
  label: string;
  step_indices: number[];
  chains: number[][];
}

interface NestedEvidenceResult {
  model_id: string;
  model_label: string;
  cloudy_model: string;
  model_kind: AbsorberModelKind;
  n_params: number;
  n_live: number;
  n_iterations: number;
  ln_z: number;
  ln_z_err: number;
  information_h: number;
  log_l_max: number;
  delta_ln_z: number;
  posterior_prob: number;
  jeffreys_verdict: string;
}

interface ModelComparisonResult {
  system_name: string;
  redshift: number;
  reference_model_id: string;
  best_model_id: string;
  best_model_label: string;
  delta_ln_z_two_vs_one: number | null;
  delta_ln_z_two_vs_one_err: number | null;
  verdict_summary: string;
  models: NestedEvidenceResult[];
  elapsed_ms: number;
}

interface BayesianInferResult {
  system_name: string;
  redshift: number;
  cloudy_model: string;
  cloudy_model_label: string;
  cloudy_provenance: string;
  model_kind: AbsorberModelKind;
  model_label: string;
  fit_c_alpha: boolean;
  seed: number;
  parameters: ParameterPosterior[];
  extra_derived: ParameterPosterior[];
  corner_pairs: CornerPair2D[];
  scatter_samples: number[][];
  traces: ParameterTrace[];
  predictive_checks: IonPredictiveCheck[];
  diagnostics: McmcDiagnostics;
  evidence_summary?: ModelComparisonResult | null;
  apj_latex: string;
  csv: string;
  elapsed_ms: number;
}

export interface BayesianAbsorberModalOptions {
  getActiveSpectra?: () => IonSpectrum[];
  getActiveObject?: () => CosmicObject;
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}

const ALL_16_IONS = [
  'HI',
  'OI',
  'MgII',
  'FeII',
  'SiII',
  'CII',
  'SiIII',
  'CIII',
  'SiIV',
  'CIV',
  'NV',
  'OVI',
  'NeVIII',
  'OVII',
  'OVIII',
  'FeXVII',
] as const;

const STYLE_ID = 'cgs-bayesian-lab-styles';

const FALLBACK_PRESETS: AbsorberPreset[] = [
  {
    id: 'cos_halos_lls',
    name: 'COS-Halos Cool LLS (z = 0.22)',
    short_label: 'COS-Halos LLS',
    category: 'Low-z CGM',
    description:
      'Cool photoionized Lyman Limit System with saturated C III lower limit and upper limits on O I and O VI.',
    literature_ref: 'Prochaska et al. (2017), ApJ 837, 169',
    redshift: 0.22,
    cloudy_model: 'c23-fg20',
    recommended_model: 'single_phase_pie',
    observations: [
      { ion: 'HI', log_n: 17.35, sigma: 0.08, flag: 'detection' },
      { ion: 'OI', log_n: 13.4, sigma: 0.15, flag: 'upper_limit' },
      { ion: 'MgII', log_n: 13.45, sigma: 0.1, flag: 'detection' },
      { ion: 'SiII', log_n: 13.52, sigma: 0.1, flag: 'detection' },
      { ion: 'CII', log_n: 14.55, sigma: 0.1, flag: 'detection' },
      { ion: 'SiIII', log_n: 14.12, sigma: 0.1, flag: 'detection' },
      { ion: 'CIII', log_n: 14.4, sigma: 0.12, flag: 'lower_limit' },
      { ion: 'SiIV', log_n: 13.38, sigma: 0.1, flag: 'detection' },
      { ion: 'CIV', log_n: 13.85, sigma: 0.1, flag: 'detection' },
      { ion: 'OVI', log_n: 13.5, sigma: 0.15, flag: 'upper_limit' },
    ],
  },
];

function ensureBayesianStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    .ba-backdrop {
      z-index: var(--z-modal, 200);
    }
    .ba-card {
      width: min(97vw, 1380px);
      height: min(93vh, 870px);
      background: var(--bg-surface-solid);
      border: 1px solid var(--border-strong);
      border-radius: 14px;
      box-shadow: var(--shadow-modal);
      display: flex;
      flex-direction: column;
      overflow: hidden;
      color: var(--text-primary);
      transform: translateY(8px) scale(0.99);
      opacity: 0;
      transition: transform 0.2s var(--ease-flow), opacity 0.2s var(--ease-flow);
    }
    .modal-backdrop.open .ba-card {
      transform: translateY(0) scale(1);
      opacity: 1;
    }
    .ba-header {
      display: flex;
      flex-direction: column;
      gap: 7px;
      padding: 10px 14px;
      border-bottom: 1px solid var(--border-hairline);
      background: var(--bg-chrome);
      flex-shrink: 0;
    }
    .ba-header-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      min-height: 26px;
    }
    .ba-title-group {
      display: flex;
      align-items: center;
      gap: 9px;
      min-width: 0;
    }
    .ba-icon {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 25px;
      height: 25px;
      border-radius: 7px;
      background: var(--accent-soft);
      border: 1px solid var(--accent-border);
      color: var(--accent-text);
      flex-shrink: 0;
    }
    .ba-title {
      margin: 0;
      font-size: 14px;
      font-weight: 600;
      letter-spacing: -0.01em;
      white-space: nowrap;
    }
    .ba-status-pill {
      font-size: 11px;
      padding: 2px 9px;
      border-radius: 999px;
      background: var(--bg-surface-2);
      border: 1px solid var(--border-hairline);
      color: var(--text-secondary);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      max-width: 340px;
    }
    .ba-status-pill.is-ok {
      border-color: color-mix(in srgb, var(--emerald, #34d399) 48%, transparent);
      color: var(--emerald, #34d399);
    }
    .ba-status-pill.is-busy {
      border-color: var(--accent-border);
      color: var(--accent-text);
    }
    .ba-status-pill.is-err {
      border-color: rgba(248, 113, 113, 0.55);
      color: #f87171;
    }
    .ba-header-actions {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
    }
    .ba-header-sub {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
    }
    .ba-preset-bar {
      display: flex;
      align-items: center;
      gap: 5px;
      flex-wrap: wrap;
    }
    .ba-preset-label {
      font-size: 11px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--text-muted);
      margin-right: 3px;
    }
    .ba-chip {
      height: 24px;
      padding: 0 9px;
      border-radius: 6px;
      border: 1px solid var(--border-subtle);
      background: var(--bg-surface-2);
      color: var(--text-secondary);
      font-size: 11.5px;
      font-weight: 500;
      cursor: pointer;
      transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease;
    }
    .ba-chip:hover {
      background: var(--bg-hover);
      color: var(--text-primary);
    }
    .ba-chip.active {
      background: var(--accent-soft);
      border-color: var(--accent-border);
      color: var(--accent-text);
      font-weight: 600;
    }
    .ba-btn {
      height: 26px;
      padding: 0 10px;
      border-radius: 6px;
      border: 1px solid var(--border-subtle);
      background: var(--bg-surface-2);
      color: var(--text-primary);
      font-size: 11.5px;
      font-weight: 500;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 5px;
      transition: background 0.14s ease, border-color 0.14s ease;
    }
    .ba-btn:hover {
      background: var(--bg-hover);
      border-color: var(--border-strong);
    }
    .ba-btn:disabled {
      opacity: 0.55;
      cursor: not-allowed;
    }
    .ba-btn-primary {
      background: #0284c7;
      border-color: #38bdf8;
      color: #ffffff;
      font-weight: 600;
    }
    .ba-btn-primary:hover {
      background: #0369a1;
      border-color: #7dd3fc;
      color: #ffffff;
    }
    [data-theme='light'] .ba-btn-primary {
      background: #0369a1;
      border-color: #0369a1;
      color: #ffffff;
    }
    [data-theme='light'] .ba-btn-primary:hover {
      background: #075985;
      border-color: #075985;
    }
    .ba-close-btn {
      width: 26px;
      height: 26px;
      border-radius: 6px;
      border: 1px solid var(--border-hairline);
      background: transparent;
      color: var(--text-secondary);
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 15px;
    }
    .ba-close-btn:hover {
      background: var(--bg-hover);
      color: var(--text-primary);
    }
    .ba-body {
      flex: 1;
      min-height: 0;
      display: grid;
      grid-template-columns: 360px 1fr;
      overflow: hidden;
    }
    .ba-sidebar {
      border-right: 1px solid var(--border-hairline);
      background: var(--bg-surface);
      display: flex;
      flex-direction: column;
      min-height: 0;
      overflow-y: auto;
      padding: 11px 12px;
      gap: 11px;
    }
    .ba-section {
      display: flex;
      flex-direction: column;
      gap: 7px;
      padding: 9px 10px;
      border-radius: 9px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-surface-2);
    }
    .ba-section-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
    }
    .ba-section-title {
      font-size: 11px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--text-secondary);
    }
    .ba-obs-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 11.5px;
    }
    .ba-obs-table th {
      text-align: left;
      font-size: 10px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--text-muted);
      padding: 3px 3px 5px;
      border-bottom: 1px solid var(--border-hairline);
    }
    .ba-obs-table td {
      padding: 3px 2px;
      vertical-align: middle;
    }
    .ba-select,
    .ba-input {
      width: 100%;
      height: 24px;
      padding: 0 5px;
      border-radius: 5px;
      border: 1px solid var(--border-subtle);
      background: var(--bg-surface-solid);
      color: var(--text-primary);
      font-size: 11.5px;
      font-family: ${UI_MONO};
      box-sizing: border-box;
      -moz-appearance: textfield;
    }
    .ba-input::-webkit-outer-spin-button,
    .ba-input::-webkit-inner-spin-button {
      -webkit-appearance: none;
      margin: 0;
    }
    .ba-select {
      font-family: ${UI_SANS};
      font-weight: 500;
    }
    .ba-flag-btn {
      width: 100%;
      height: 24px;
      padding: 0 5px;
      border-radius: 5px;
      border: 1px solid var(--border-subtle);
      font-size: 10.5px;
      font-weight: 600;
      cursor: pointer;
      white-space: nowrap;
      text-align: center;
    }
    .ba-flag-btn.is-det {
      background: rgba(56, 189, 248, 0.14);
      border-color: rgba(56, 189, 248, 0.42);
      color: #38bdf8;
    }
    .ba-flag-btn.is-ul {
      background: rgba(245, 158, 11, 0.14);
      border-color: rgba(245, 158, 11, 0.44);
      color: #f59e0b;
    }
    .ba-flag-btn.is-ll {
      background: rgba(167, 139, 250, 0.16);
      border-color: rgba(167, 139, 250, 0.44);
      color: #a78bfa;
    }
    [data-theme='light'] .ba-flag-btn.is-det {
      background: rgba(3, 105, 161, 0.1);
      border-color: rgba(3, 105, 161, 0.35);
      color: #0369a1;
    }
    [data-theme='light'] .ba-flag-btn.is-ul {
      background: rgba(180, 83, 9, 0.1);
      border-color: rgba(180, 83, 9, 0.35);
      color: #b45309;
    }
    [data-theme='light'] .ba-flag-btn.is-ll {
      background: rgba(109, 40, 217, 0.1);
      border-color: rgba(109, 40, 217, 0.35);
      color: #6d28d9;
    }
    .ba-del-btn {
      width: 22px;
      height: 22px;
      border-radius: 5px;
      border: 1px solid transparent;
      background: transparent;
      color: var(--text-muted);
      cursor: pointer;
      font-size: 13px;
      line-height: 1;
    }
    .ba-del-btn:hover {
      background: rgba(248, 113, 113, 0.15);
      color: #f87171;
    }
    .ba-grid2 {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 7px;
    }
    .ba-grid3 {
      display: grid;
      grid-template-columns: 1fr 1fr 1fr;
      gap: 6px;
    }
    .ba-field {
      display: flex;
      flex-direction: column;
      gap: 3px;
    }
    .ba-field label {
      font-size: 10.5px;
      color: var(--text-secondary);
      font-weight: 500;
    }
    .ba-check-row {
      display: flex;
      align-items: center;
      gap: 7px;
      font-size: 11.5px;
      color: var(--text-secondary);
      cursor: pointer;
    }
    .ba-bf-card {
      padding: 9px 10px;
      border-radius: 9px;
      border: 1px solid var(--accent-border);
      background: color-mix(in srgb, var(--accent-soft) 55%, var(--bg-surface-2));
      display: flex;
      flex-direction: column;
      gap: 5px;
    }
    .ba-bf-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
    }
    .ba-bf-badge {
      font-family: ${UI_MONO};
      font-size: 11.5px;
      font-weight: 700;
      padding: 2px 7px;
      border-radius: 5px;
      background: var(--bg-surface-solid);
      border: 1px solid var(--accent-border);
      color: var(--accent-text);
    }
    .ba-bf-verdict {
      font-size: 11.5px;
      line-height: 1.38;
      color: var(--text-primary);
    }
    .ba-main {
      display: flex;
      flex-direction: column;
      min-width: 0;
      min-height: 0;
      overflow-y: auto;
      overscroll-behavior: contain;
      background: var(--bg-surface-solid);
    }
    .ba-tabs {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 7px 14px;
      border-bottom: 1px solid var(--border-hairline);
      background: var(--bg-chrome);
      flex-shrink: 0;
    }
    .ba-tab-group {
      display: flex;
      align-items: center;
      gap: 5px;
      flex-wrap: wrap;
    }
    .ba-tab-btn {
      height: 27px;
      padding: 0 11px;
      border-radius: 7px;
      border: 1px solid transparent;
      background: transparent;
      color: var(--text-secondary);
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
    }
    .ba-tab-btn:hover {
      background: var(--bg-hover);
      color: var(--text-primary);
    }
    .ba-tab-btn.active {
      background: var(--accent-soft);
      border-color: var(--accent-border);
      color: var(--accent-text);
      font-weight: 600;
    }
    .ba-hover-readout {
      font-family: ${UI_MONO};
      font-size: 11px;
      color: var(--text-secondary);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      max-width: 420px;
    }
    .ba-stage {
      flex: 1;
      min-height: 0;
      position: relative;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    .ba-tab-pane {
      flex: 1;
      min-height: 0;
      display: none;
      flex-direction: column;
      overflow: hidden;
    }
    .ba-tab-pane.active {
      display: flex;
    }
    .ba-canvas-wrap {
      flex: 1;
      min-height: 0;
      position: relative;
      overflow: hidden;
    }
    .ba-canvas {
      position: absolute;
      inset: 6px 10px 8px 10px;
      width: calc(100% - 20px);
      height: calc(100% - 14px);
      display: block;
      border-radius: 8px;
    }
    .ba-metrics-strip {
      display: grid;
      grid-template-columns: repeat(6, minmax(0, 1fr));
      gap: 7px;
      padding: 8px 12px;
      border-bottom: 1px solid var(--border-hairline);
      background: var(--bg-surface);
      flex-shrink: 0;
    }
    .ba-metric-card {
      padding: 6px 8px;
      border-radius: 7px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-surface-2);
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
    }
    .ba-metric-k {
      font-size: 10px;
      color: var(--text-muted);
      font-weight: 600;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .ba-metric-v {
      font-family: ${UI_MONO};
      font-size: 12px;
      font-weight: 600;
      color: var(--text-primary);
      white-space: nowrap;
    }
    .ba-metric-sub {
      font-size: 10px;
      color: var(--text-secondary);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .ba-subtable-wrap {
      max-height: 185px;
      overflow-y: auto;
      border-top: 1px solid var(--border-hairline);
      background: var(--bg-surface);
      padding: 6px 12px 10px;
      flex-shrink: 0;
    }
    .ba-data-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 11.5px;
    }
    .ba-data-table th {
      text-align: left;
      font-size: 10.5px;
      color: var(--text-muted);
      font-weight: 600;
      padding: 4px 6px;
      border-bottom: 1px solid var(--border-hairline);
    }
    .ba-data-table td {
      padding: 4px 6px;
      border-bottom: 1px solid color-mix(in srgb, var(--border-hairline) 55%, transparent);
      font-family: ${UI_MONO};
      font-size: 11px;
    }
    .ba-data-table td.is-text {
      font-family: ${UI_SANS};
      font-weight: 500;
    }
    .ba-latex-box {
      padding: 8px 12px;
      border-top: 1px solid var(--border-hairline);
      background: var(--bg-surface);
      display: flex;
      flex-direction: column;
      gap: 6px;
      max-height: 210px;
      flex-shrink: 0;
    }
    .ba-latex-pre {
      margin: 0;
      padding: 8px 10px;
      border-radius: 7px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-surface-solid);
      color: var(--text-primary);
      font-family: ${UI_MONO};
      font-size: 10.5px;
      line-height: 1.45;
      overflow: auto;
      white-space: pre;
      max-height: 150px;
    }
    .ba-prior-details summary {
      font-size: 11px;
      font-weight: 600;
      color: var(--text-secondary);
      cursor: pointer;
      user-select: none;
    }
    .ba-prior-grid {
      margin-top: 7px;
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 6px;
    }
    [data-theme='light'] .ba-card {
      background: #fdfdfb;
    }
    [data-theme='light'] .ba-section,
    [data-theme='light'] .ba-metric-card {
      background: #ffffff;
    }
    [data-theme='light'] .ba-select,
    [data-theme='light'] .ba-input,
    [data-theme='light'] .ba-latex-pre {
      background: #f8f8f4;
    }
    @media (max-width: 980px) {
      .ba-body {
        grid-template-columns: 1fr;
      }
      .ba-sidebar {
        max-height: 270px;
        border-right: 0;
        border-bottom: 1px solid var(--border-hairline);
      }
      .ba-metrics-strip {
        grid-template-columns: repeat(3, minmax(0, 1fr));
      }
    }
  
    @media (prefers-reduced-motion: reduce) {
      .ba-card,
      .ba-chip,
      .ba-btn {
        animation: none !important;
        transition: none !important;
      }
    }
`;
  document.head.appendChild(style);
}

/** Marching-squares vector contour segment extractor for a 2D grid. */
function drawSmoothContour(
  ctx: CanvasRenderingContext2D,
  grid: number[],
  nx: number,
  ny: number,
  level: number,
  x0: number,
  y0: number,
  w: number,
  h: number,
  strokeStyle: string,
  lineWidth: number,
  dashed: boolean,
): void {
  if (nx < 2 || ny < 2 || !Number.isFinite(level)) return;
  const dx = w / (nx - 1);
  const dy = h / (ny - 1);
  const interp = (a: number, b: number): number => {
    const denom = b - a;
    if (Math.abs(denom) < 1e-12) return 0.5;
    return Math.max(0, Math.min(1, (level - a) / denom));
  };

  ctx.save();
  ctx.strokeStyle = strokeStyle;
  ctx.lineWidth = lineWidth;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.setLineDash(dashed ? [4, 3] : []);
  ctx.beginPath();

  for (let iy = 0; iy < ny - 1; iy++) {
    for (let ix = 0; ix < nx - 1; ix++) {
      // Grid row iy corresponds to y_min -> y_max (bottom -> top on canvas)
      const v00 = grid[iy * nx + ix];
      const v10 = grid[iy * nx + (ix + 1)];
      const v11 = grid[(iy + 1) * nx + (ix + 1)];
      const v01 = grid[(iy + 1) * nx + ix];

      let mask = 0;
      if (v00 >= level) mask |= 1;
      if (v10 >= level) mask |= 2;
      if (v11 >= level) mask |= 4;
      if (v01 >= level) mask |= 8;
      if (mask === 0 || mask === 15) continue;

      const px = (gx: number) => x0 + gx * dx;
      const py = (gy: number) => y0 + h - gy * dy;

      const pts: Array<[number, number]> = [];
      // bottom edge (00-10)
      if ((mask & 1) !== ((mask >> 1) & 1)) {
        pts.push([px(ix + interp(v00, v10)), py(iy)]);
      }
      // right edge (10-11)
      if (((mask >> 1) & 1) !== ((mask >> 2) & 1)) {
        pts.push([px(ix + 1), py(iy + interp(v10, v11))]);
      }
      // top edge (01-11)
      if (((mask >> 3) & 1) !== ((mask >> 2) & 1)) {
        pts.push([px(ix + interp(v01, v11)), py(iy + 1)]);
      }
      // left edge (00-01)
      if ((mask & 1) !== ((mask >> 3) & 1)) {
        pts.push([px(ix), py(iy + interp(v00, v01))]);
      }

      if (pts.length === 2) {
        ctx.moveTo(pts[0][0], pts[0][1]);
        ctx.lineTo(pts[1][0], pts[1][1]);
      } else if (pts.length === 4) {
        ctx.moveTo(pts[0][0], pts[0][1]);
        ctx.lineTo(pts[1][0], pts[1][1]);
        ctx.moveTo(pts[2][0], pts[2][1]);
        ctx.lineTo(pts[3][0], pts[3][1]);
      }
    }
  }
  ctx.stroke();
  ctx.restore();
}

function kdeHeatColor(t: number, isLight: boolean, cvd: boolean): [number, number, number, number] {
  const c = Math.max(0, Math.min(1, t));
  if (c < 0.025) return [0, 0, 0, 0];
  if (cvd) {
    // Cividis-like blue -> gold
    const r = Math.round(isLight ? 240 - c * 195 : 14 + c * 226);
    const g = Math.round(isLight ? 243 - c * 150 : 35 + c * 170);
    const b = Math.round(isLight ? 250 - c * 85 : 95 + c * 70 * (1 - c));
    return [r, g, b, Math.round(Math.min(0.88, c * 0.92) * 255)];
  }
  if (isLight) {
    // Crisp Alabaster publication navy/cerulean density
    const r = Math.round(236 - c * 206);
    const g = Math.round(244 - c * 170);
    const b = Math.round(255 - c * 92);
    return [r, g, b, Math.round(Math.min(0.9, 0.14 + c * 0.78) * 255)];
  }
  // Dark Obsidian luminous cyan -> sapphire -> amber peak
  if (c < 0.65) {
    const u = c / 0.65;
    const r = Math.round(14 + u * 42);
    const g = Math.round(32 + u * 155);
    const b = Math.round(68 + u * 180);
    return [r, g, b, Math.round((0.16 + u * 0.68) * 255)];
  }
  const u = (c - 0.65) / 0.35;
  const r = Math.round(56 + u * 194);
  const g = Math.round(187 + u * 12);
  const b = Math.round(248 - u * 155);
  return [r, g, b, Math.round((0.84 + u * 0.12) * 255)];
}

export class BayesianAbsorberModal {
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
  readonly el: HTMLElement;
  private opts: BayesianAbsorberModalOptions;
  private openState = false;
  private activeTab: BayesianTabId = 'corner';
  private presets: AbsorberPreset[] = [...FALLBACK_PRESETS];
  private activePresetId = 'cos_halos_lls';
  private systemName = 'COS-Halos Cool LLS (z = 0.22)';
  private observations: IonConstraintRow[] = FALLBACK_PRESETS[0].observations.map((o) => ({ ...o }));
  private redshift = 0.22;
  private cloudyModel = 'c23-fg20';
  private modelKind: AbsorberModelKind = 'single_phase_pie';
  private fitCAlpha = false;
  private nWalkers = 40;
  private nSteps = 320;
  private seed = 42043;
  private priorNh: [number, number] = [-5.5, 0.0];
  private priorZ: [number, number] = [-3.0, 0.8];
  private priorT: [number, number] = [3.6, 5.2];
  private priorNhi: [number, number] = [13.0, 20.5];

  private running = false;
  private comparing = false;
  private result: BayesianInferResult | null = null;
  private comparison: ModelComparisonResult | null = null;
  private hoverCell: { row: number; col: number; xVal: number; yVal: number; info: string } | null =
    null;

  // DOM refs
  private statusPillEl!: HTMLElement;
  private presetBarEl!: HTMLElement;
  private obsTbodyEl!: HTMLTableSectionElement;
  private redshiftInput!: HTMLInputElement;
  private cloudySelect!: HTMLSelectElement;
  private modelSelect!: HTMLSelectElement;
  private cAlphaCheck!: HTMLInputElement;
  private walkersInput!: HTMLInputElement;
  private stepsInput!: HTMLInputElement;
  private seedInput!: HTMLInputElement;
  private runBtn!: HTMLButtonElement;
  private compareBtn!: HTMLButtonElement;
  private bfBadgeEl!: HTMLElement;
  private bfVerdictEl!: HTMLElement;
  private metricsStripEl!: HTMLElement;
  private hoverReadoutEl!: HTMLElement;
  private cornerCanvas!: HTMLCanvasElement;
  private predCanvas!: HTMLCanvasElement;
  private predTableBodyEl!: HTMLTableSectionElement;
  private evCanvas!: HTMLCanvasElement;
  private evTableBodyEl!: HTMLTableSectionElement;
  private chainsCanvas!: HTMLCanvasElement;
  private latexPreEl!: HTMLPreElement;
  private resizeObserver: ResizeObserver | null = null;
  private resizeStageEl: HTMLElement | null = null;
  private unsubStore: (() => void) | null = null;
  private focusTrap: ModalFocusTrap;
  private cornerCellRects: Array<{
    row: number;
    col: number;
    x: number;
    y: number;
    w: number;
    h: number;
    xMin: number;
    xMax: number;
    yMin: number;
    yMax: number;
    corrR?: number;
  }> = [];

  constructor(opts: BayesianAbsorberModalOptions = {}) {
    ensureBayesianStyles();
    this.opts = opts;
    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop ba-backdrop';
    this.el.setAttribute('role', 'dialog');
    this.el.setAttribute('aria-modal', 'true');
    this.el.setAttribute('aria-hidden', 'true');
    this.el.setAttribute('aria-label', 'Bayesian Photoionization and MCMC Absorber Inference Lab');
    this.renderShell();
    this.focusTrap = new ModalFocusTrap(this.el);
    this.bindEvents();

    this.unsubStore = store.subscribe((_st, changed) => {
      if (this.openState && (changed.has('theme') || changed.has('colorblindSafe'))) {
        this.redrawActiveCanvas();
      }
    });
  }

  isOpen(): boolean {
    return this.openState;
  }

  async open(presetId?: string): Promise<void> {
    this.openState = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    if (this.resizeObserver && this.resizeStageEl) {
      this.resizeObserver.observe(this.resizeStageEl);
    }
    this.focusTrap.activate();
    uisfx.play('popover-open');

    if (this.presets.length <= 1) {
      await this.fetchPresets();
    }
    if (presetId === 'active_sightline') {
      this.importFromActiveSightline();
    } else if (presetId) {
      this.applyPreset(presetId);
    } else if (!this.result) {
      this.applyPreset(this.activePresetId);
    }

    this.renderObsRows();
    this.syncControls();

    if (!this.result && !this.running) {
      void this.runInference();
    } else {
      requestAnimationFrame(() => this.redrawActiveCanvas());
    }
      this._bindRovingTablists();
  }

  close(options?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    if (!this.openState) return;
    this.openState = false;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    this.resizeObserver?.disconnect();
    this.focusTrap.deactivate({ restoreFocus: !options?.silent });
    if (!options?.silent) {
      uisfx.play('popover-close');
    }
    this.opts.onClose?.();
  }

  private renderShell(): void {
    this.el.innerHTML = `
      <div class="ba-card">
        <header class="ba-header">
          <div class="ba-header-top">
            <div class="ba-title-group">
              <span class="ba-icon">${iconSvg('scatter', 14)}</span>
              <h2 class="ba-title">Bayesian Photoionization &amp; MCMC Absorber Lab</h2>
              <span class="ba-status-pill" role="status" aria-live="polite" data-slot="status-pill">Ready (FG20 approx.)</span>
            </div>
            <div class="ba-header-actions">
              <button type="button" class="ba-btn" data-action="export-latex" title="Copy ApJ LaTeX deluxetable">ApJ LaTeX</button>
              <button type="button" class="ba-btn" data-action="export-csv" title="Download MCMC posterior CSV">CSV</button>
              <button type="button" class="ba-btn" data-action="export-png" title="Save active publication canvas PNG">PNG</button>
              <button type="button" class="ba-btn ba-btn-primary" data-action="run-mcmc">Run MCMC Inference</button>
              <button type="button" class="ba-close-btn" data-action="close" aria-label="Close Bayesian Lab">&times;</button>
            </div>
          </div>
          <div class="ba-header-sub">
            <div class="ba-preset-bar" data-slot="preset-bar"></div>
          </div>
        </header>

        <div class="ba-body">
          <aside class="ba-sidebar">
            <section class="ba-section">
              <div class="ba-section-head">
                <span class="ba-section-title">Multi-Ion Constraints (Censored)</span>
                <div style="display:flex;gap:5px;">
                  <button type="button" class="ba-btn" style="height:22px;padding:0 7px;font-size:10.5px;" data-action="import-sightline">Active Sightline</button>
                  <button type="button" class="ba-btn" style="height:22px;padding:0 7px;font-size:10.5px;" data-action="add-ion">+ Ion</button>
                </div>
              </div>
              <table class="ba-obs-table">
                <thead>
                  <tr>
                    <th style="width:22%;">Ion</th>
                    <th style="width:22%;">${formatMathHtml('log N')}</th>
                    <th style="width:20%;">${formatMathHtml('σ')}</th>
                    <th style="width:29%;">Flag</th>
                    <th style="width:7%;"></th>
                  </tr>
                </thead>
                <tbody data-slot="obs-tbody"></tbody>
              </table>
            </section>

            <section class="ba-section">
              <div class="ba-section-head">
                <span class="ba-section-title">CLOUDY Grid &amp; Sampler</span>
              </div>
              <div class="ba-grid2">
                <div class="ba-field">
                  <label for="ba-cloudy-model">CLOUDY UVB Grid</label>
                  <select id="ba-cloudy-model" class="ba-select" data-input="cloudy-model">
                    <option value="c23-fg20">FG20 approx. (c17.03 + offsets)</option>
                    <option value="c17-fg11">c17.03 / FG11</option>
                  </select>
                </div>
                <div class="ba-field">
                  <label for="ba-model-kind">Ionization Model</label>
                  <select id="ba-model-kind" class="ba-select" data-input="model-kind">
                    <option value="single_phase_pie">Single-Phase PIE</option>
                    <option value="two_phase_pie_cie">Two-Phase PIE+CIE</option>
                    <option value="pure_cie">Pure CIE</option>
                  </select>
                </div>
              </div>
              <div class="ba-grid3">
                <div class="ba-field">
                  <label for="ba-redshift">${formatMathHtml('Redshift z')}</label>
                  <input id="ba-redshift" type="number" step="0.05" min="0" max="3" class="ba-input" data-input="redshift" />
                </div>
                <div class="ba-field">
                  <label for="ba-walkers">Walkers</label>
                  <input id="ba-walkers" type="number" step="4" min="16" max="128" class="ba-input" data-input="walkers" />
                </div>
                <div class="ba-field">
                  <label for="ba-steps">Steps</label>
                  <input id="ba-steps" type="number" step="40" min="80" max="2000" class="ba-input" data-input="steps" />
                </div>
              </div>
              <div class="ba-grid2" style="align-items:center;">
                <label class="ba-check-row">
                  <input type="checkbox" data-input="fit-c-alpha" />
                  <span>Free ${formatMathHtml('[C/α]')} abundance</span>
                </label>
                <div class="ba-field">
                  <label for="ba-seed">PRNG Seed</label>
                  <input id="ba-seed" type="number" step="1" min="1" class="ba-input" data-input="seed" />
                </div>
              </div>
              <details class="ba-prior-details">
                <summary>Uniform Prior Bounds (${formatMathHtml('$\\log n_{\\rm H},\\,[Z/\\mathrm{H}],\\,\\log T,\\,\\log N_{\\rm HI}$')})</summary>
                <div class="ba-prior-grid">
                  <div class="ba-field">
                    <label for="ba-prior-nh-lo">${formatMathHtml('log n_H')} min / max</label>
                    <div style="display:flex;gap:4px;">
                      <input id="ba-prior-nh-lo" type="number" step="0.2" class="ba-input" data-prior="nh-lo" value="-5.5" aria-label="log n_H prior minimum" />
                      <input id="ba-prior-nh-hi" type="number" step="0.2" class="ba-input" data-prior="nh-hi" value="0.0" aria-label="log n_H prior maximum" />
                    </div>
                  </div>
                  <div class="ba-field">
                    <label for="ba-prior-z-lo">${formatMathHtml('[Z/H]')} min / max</label>
                    <div style="display:flex;gap:4px;">
                      <input id="ba-prior-z-lo" type="number" step="0.2" class="ba-input" data-prior="z-lo" value="-3.0" aria-label="Metallicity [Z/H] prior minimum" />
                      <input id="ba-prior-z-hi" type="number" step="0.2" class="ba-input" data-prior="z-hi" value="0.8" aria-label="Metallicity [Z/H] prior maximum" />
                    </div>
                  </div>
                  <div class="ba-field">
                    <label for="ba-prior-t-lo">${formatMathHtml('log T')} min / max</label>
                    <div style="display:flex;gap:4px;">
                      <input id="ba-prior-t-lo" type="number" step="0.1" class="ba-input" data-prior="t-lo" value="3.6" aria-label="log T prior minimum" />
                      <input id="ba-prior-t-hi" type="number" step="0.1" class="ba-input" data-prior="t-hi" value="5.2" aria-label="log T prior maximum" />
                    </div>
                  </div>
                  <div class="ba-field">
                    <label for="ba-prior-nhi-lo">${formatMathHtml('log N_HI')} min / max</label>
                    <div style="display:flex;gap:4px;">
                      <input id="ba-prior-nhi-lo" type="number" step="0.5" class="ba-input" data-prior="nhi-lo" value="13.0" aria-label="log N_HI prior minimum" />
                      <input id="ba-prior-nhi-hi" type="number" step="0.5" class="ba-input" data-prior="nhi-hi" value="20.5" aria-label="log N_HI prior maximum" />
                    </div>
                  </div>
                </div>
              </details>
            </section>

            <section class="ba-bf-card">
              <div class="ba-bf-head">
                <span class="ba-section-title">Bayes Factor (2-Phase vs 1-Phase)</span>
                <span class="ba-bf-badge" data-slot="bf-badge">${formatMathHtml('Δln Z = --')}</span>
              </div>
              <div class="ba-bf-verdict" data-slot="bf-verdict">Run inference to compute Skilling (2004) nested-sampling evidence.</div>
              <button type="button" class="ba-btn" style="width:100%;justify-content:center;" data-action="compare-models">
                Compare All 4 Models (Skilling Nested Sampling)
              </button>
            </section>
          </aside>

          <main class="ba-main">
            <div class="ba-metrics-strip" data-slot="metrics-strip"></div>

            <div class="ba-tabs">
              <div class="ba-tab-group" role="tablist">
                <button type="button" class="ba-tab-btn active" role="tab" data-tab="corner">Corner Plot</button>
                <button type="button" class="ba-tab-btn" role="tab" data-tab="predictive">Posterior Predictive</button>
                <button type="button" class="ba-tab-btn" role="tab" data-tab="evidence">Model Evidence (${formatMathHtml('ln Z')})</button>
                <button type="button" class="ba-tab-btn" role="tab" data-tab="chains">Chains &amp; Diagnostics</button>
              </div>
              <div class="ba-hover-readout" data-slot="hover-readout">Hover corner plot to inspect joint posterior density</div>
            </div>

            <div class="ba-stage">
              <div class="ba-tab-pane active" data-pane="corner">
                <div class="ba-canvas-wrap">
                  <canvas class="ba-canvas" data-canvas="corner"></canvas>
                </div>
              </div>

              <div class="ba-tab-pane" data-pane="predictive">
                <div class="ba-canvas-wrap">
                  <canvas class="ba-canvas" data-canvas="predictive"></canvas>
                </div>
                <div class="ba-subtable-wrap">
                  <table class="ba-data-table">
                    <thead>
                      <tr>
                        <th>Ion</th>
                        <th>Observed ${formatMathHtml('log N')}</th>
                        <th>Flag</th>
                        <th>Predicted Median (68% CI)</th>
                        <th>Residual (${formatMathHtml('σ')})</th>
                        <th>Status</th>
                      </tr>
                    </thead>
                    <tbody data-slot="pred-tbody"></tbody>
                  </table>
                </div>
              </div>

              <div class="ba-tab-pane" data-pane="evidence">
                <div class="ba-canvas-wrap">
                  <canvas class="ba-canvas" data-canvas="evidence"></canvas>
                </div>
                <div class="ba-subtable-wrap">
                  <table class="ba-data-table">
                    <thead>
                      <tr>
                        <th>Model</th>
                        <th>Params</th>
                        <th>${formatMathHtml('ln Z ± σ')}</th>
                        <th>${formatMathHtml('Δln Z')}</th>
                        <th>Posterior Prob</th>
                        <th>Jeffreys Scale</th>
                      </tr>
                    </thead>
                    <tbody data-slot="ev-tbody"></tbody>
                  </table>
                </div>
              </div>

              <div class="ba-tab-pane" data-pane="chains">
                <div class="ba-canvas-wrap">
                  <canvas class="ba-canvas" data-canvas="chains"></canvas>
                </div>
                <div class="ba-latex-box">
                  <div class="ba-section-head">
                    <span class="ba-section-title">ApJ LaTeX Posterior Table</span>
                    <button type="button" class="ba-btn" style="height:22px;padding:0 8px;font-size:10.5px;" data-action="copy-latex">Copy LaTeX</button>
                  </div>
                  <pre class="ba-latex-pre" data-slot="latex-pre">% Run MCMC inference to populate ApJ deluxetable*</pre>
                </div>
              </div>
            </div>
          </main>
        </div>
      </div>
    `;

    this.statusPillEl = this.el.querySelector('[data-slot="status-pill"]')!;
    this.presetBarEl = this.el.querySelector('[data-slot="preset-bar"]')!;
    this.obsTbodyEl = this.el.querySelector('[data-slot="obs-tbody"]')!;
    this.redshiftInput = this.el.querySelector('[data-input="redshift"]')!;
    this.cloudySelect = this.el.querySelector('[data-input="cloudy-model"]')!;
    this.modelSelect = this.el.querySelector('[data-input="model-kind"]')!;
    this.cAlphaCheck = this.el.querySelector('[data-input="fit-c-alpha"]')!;
    this.walkersInput = this.el.querySelector('[data-input="walkers"]')!;
    this.stepsInput = this.el.querySelector('[data-input="steps"]')!;
    this.seedInput = this.el.querySelector('[data-input="seed"]')!;
    this.runBtn = this.el.querySelector('[data-action="run-mcmc"]')!;
    this.compareBtn = this.el.querySelector('[data-action="compare-models"]')!;
    this.bfBadgeEl = this.el.querySelector('[data-slot="bf-badge"]')!;
    this.bfVerdictEl = this.el.querySelector('[data-slot="bf-verdict"]')!;
    this.metricsStripEl = this.el.querySelector('[data-slot="metrics-strip"]')!;
    this.hoverReadoutEl = this.el.querySelector('[data-slot="hover-readout"]')!;
    this.cornerCanvas = this.el.querySelector('[data-canvas="corner"]')!;
    this.predCanvas = this.el.querySelector('[data-canvas="predictive"]')!;
    this.predTableBodyEl = this.el.querySelector('[data-slot="pred-tbody"]')!;
    this.evCanvas = this.el.querySelector('[data-canvas="evidence"]')!;
    this.evTableBodyEl = this.el.querySelector('[data-slot="ev-tbody"]')!;
    this.chainsCanvas = this.el.querySelector('[data-canvas="chains"]')!;
    this.latexPreEl = this.el.querySelector('[data-slot="latex-pre"]')!;

    this.renderPresetBar();
    this.renderMetricsStrip();
  }

  private bindEvents(): void {
    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) {
        this.close();
      }
    });

    this.el.querySelector('[data-action="close"]')?.addEventListener('click', () => this.close());
    this.runBtn.addEventListener('click', () => void this.runInference());
    this.compareBtn.addEventListener('click', () => void this.runModelComparison(true));

    this.el.querySelector('[data-action="add-ion"]')?.addEventListener('click', () => {
      uisfx.play('click');
      const used = new Set(this.observations.map((o) => o.ion));
      const nextIon = ALL_16_IONS.find((ion) => !used.has(ion)) ?? 'CIV';
      this.observations.push({ ion: nextIon, log_n: 13.5, sigma: 0.12, flag: 'detection' });
      this.renderObsRows();
    });

    this.el.querySelector('[data-action="import-sightline"]')?.addEventListener('click', () => {
      uisfx.play('select');
      this.importFromActiveSightline();
      void this.runInference();
    });

    this.el.querySelector('[data-action="export-latex"]')?.addEventListener('click', () => {
      void this.copyLatex();
    });
    this.el.querySelector('[data-action="copy-latex"]')?.addEventListener('click', () => {
      void this.copyLatex();
    });
    this.el.querySelector('[data-action="export-csv"]')?.addEventListener('click', () => {
      this.downloadCsv();
    });
    this.el.querySelector('[data-action="export-png"]')?.addEventListener('click', () => {
      this.downloadPng();
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.tab as BayesianTabId;
        this.switchTab(tab);
      });
    });

    this.cloudySelect.addEventListener('change', () => {
      this.cloudyModel = this.cloudySelect.value;
    });
    this.modelSelect.addEventListener('change', () => {
      this.modelKind = this.modelSelect.value as AbsorberModelKind;
    });
    this.cAlphaCheck.addEventListener('change', () => {
      this.fitCAlpha = this.cAlphaCheck.checked;
    });
    this.redshiftInput.addEventListener('change', () => {
      const v = Number(this.redshiftInput.value);
      if (Number.isFinite(v)) this.redshift = Math.max(0, Math.min(3, v));
    });
    this.walkersInput.addEventListener('change', () => {
      const v = Number(this.walkersInput.value);
      if (Number.isFinite(v)) this.nWalkers = Math.max(16, Math.min(128, Math.round(v / 2) * 2));
    });
    this.stepsInput.addEventListener('change', () => {
      const v = Number(this.stepsInput.value);
      if (Number.isFinite(v)) this.nSteps = Math.max(80, Math.min(2000, Math.round(v)));
    });
    this.seedInput.addEventListener('change', () => {
      const v = Number(this.seedInput.value);
      if (Number.isFinite(v)) this.seed = Math.max(1, Math.round(v));
    });

    // Prior inputs
    const bindPrior = (attr: string, setter: (v: number) => void) => {
      const inp = this.el.querySelector<HTMLInputElement>(`[data-prior="${attr}"]`);
      inp?.addEventListener('change', () => {
        const v = Number(inp.value);
        if (Number.isFinite(v)) setter(v);
      });
    };
    bindPrior('nh-lo', (v) => (this.priorNh[0] = v));
    bindPrior('nh-hi', (v) => (this.priorNh[1] = v));
    bindPrior('z-lo', (v) => (this.priorZ[0] = v));
    bindPrior('z-hi', (v) => (this.priorZ[1] = v));
    bindPrior('t-lo', (v) => (this.priorT[0] = v));
    bindPrior('t-hi', (v) => (this.priorT[1] = v));
    bindPrior('nhi-lo', (v) => (this.priorNhi[0] = v));
    bindPrior('nhi-hi', (v) => (this.priorNhi[1] = v));

    // Corner canvas hover crosshair
    this.cornerCanvas.addEventListener('mousemove', (ev) => this.handleCornerHover(ev));
    this.cornerCanvas.addEventListener('mouseleave', () => {
      if (this.hoverCell) {
        this.hoverCell = null;
        this.hoverReadoutEl.textContent = 'Hover corner plot to inspect joint posterior density';
        this.drawCornerPlot();
      }
    });

    const stage = this.el.querySelector<HTMLElement>('.ba-stage');
    this.resizeStageEl = stage;
    if (stage && typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        if (this.openState) {
          this.redrawActiveCanvas();
        }
      });
    }
  }

  private switchTab(tab: BayesianTabId): void {
    if (this.activeTab === tab) return;
    uisfx.play('select');
    this.activeTab = tab;
    this.el.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((b) => {
      b.classList.toggle('active', b.dataset.tab === tab);
    });
    this.el.querySelectorAll<HTMLElement>('[data-pane]').forEach((p) => {
      p.classList.toggle('active', p.dataset.pane === tab);
    });
    if (tab === 'evidence' && !this.comparison && !this.comparing) {
      void this.runModelComparison(false);
    }
    requestAnimationFrame(() => this.redrawActiveCanvas());
  }

  private async fetchPresets(): Promise<void> {
    try {
      const resp = await fetch(`${API_BASE}/api/bayes/presets`);
      if (!resp.ok) return;
      const data = (await resp.json()) as { presets?: AbsorberPreset[] };
      if (Array.isArray(data.presets) && data.presets.length > 0) {
        this.presets = data.presets;
        this.renderPresetBar();
      }
    } catch {
      // Keep fallback presets
    }
  }

  private renderPresetBar(): void {
    const chips = this.presets
      .map(
        (p) =>
          `<button type="button" class="ba-chip ${p.id === this.activePresetId ? 'active' : ''}" data-preset="${escapeHtml(p.id)}" title="${escapeHtml(p.description)}">${escapeHtml(p.short_label)}</button>`,
      )
      .join('');
    this.presetBarEl.innerHTML = `
      <span class="ba-preset-label">Presets</span>
      ${chips}
      <button type="button" class="ba-chip ${this.activePresetId === 'active_sightline' ? 'active' : ''}" data-preset="active_sightline" title="Import multi-ion column densities directly from the active 3D sightline">Active Sightline</button>
    `;
    this.presetBarEl.querySelectorAll<HTMLButtonElement>('[data-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pid = btn.dataset.preset!;
        uisfx.play('select');
        if (pid === 'active_sightline') {
          this.importFromActiveSightline();
        } else {
          this.applyPreset(pid);
        }
        this.renderPresetBar();
        this.renderObsRows();
        this.syncControls();
        void this.runInference();
      });
    });
  }

  private applyPreset(id: string): void {
    const found = this.presets.find((p) => p.id === id) ?? this.presets[0];
    if (!found) return;
    this.activePresetId = found.id;
    this.systemName = found.name;
    this.redshift = found.redshift;
    this.cloudyModel = found.cloudy_model || 'c23-fg20';
    this.modelKind = found.recommended_model || 'single_phase_pie';
    this.observations = found.observations.map((o) => ({ ...o }));
    this.comparison = null;
    this.renderPresetBar();
  }

  private importFromActiveSightline(): void {
    const specs = this.opts.getActiveSpectra?.() ?? [];
    const obj = this.opts.getActiveObject?.() ?? store.get().activeObject;
    this.activePresetId = 'active_sightline';
    this.systemName = `${obj.name} Active Sightline`;
    this.redshift = Number.isFinite(obj.redshift) ? Math.max(0, Math.min(3, obj.redshift)) : 0.2;
    this.modelKind = 'single_phase_pie';
    this.comparison = null;

    const imported: IonConstraintRow[] = [];
    for (const s of specs) {
      const ionName = s.ionId.replace(/\s+.*/, '');
      if (!ALL_16_IONS.includes(ionName as (typeof ALL_16_IONS)[number])) continue;
      if (!Number.isFinite(s.logNTotal) || s.logNTotal <= 0) continue;
      const logN = Number(s.logNTotal.toFixed(2));
      // Classify very weak ions as upper limits and heavily optically thick transitions as lower limits
      let flag: ObsCensorFlag = 'detection';
      let sigma = 0.1;
      if (ionName !== 'HI' && logN < 12.6) {
        flag = 'upper_limit';
        sigma = 0.15;
      } else if (ionName !== 'HI' && logN > 15.2 && s.ewMilliA > 450) {
        flag = 'lower_limit';
        sigma = 0.12;
      }
      imported.push({
        ion: ionName,
        log_n: flag === 'upper_limit' ? Number(Math.max(12.6, logN + 0.3).toFixed(2)) : logN,
        sigma,
        flag,
      });
    }

    if (imported.length >= 3) {
      this.observations = imported.slice(0, 10);
      this.opts.onNotify?.(
        'Imported Active Sightline',
        `${this.observations.length} ion constraints from ${obj.name}`,
      );
    } else {
      this.opts.onNotify?.(
        'Sightline has < 3 active ions',
        'Retained current constraints (cast a CGM sightline to import)',
      );
    }
    this.renderPresetBar();
    this.renderObsRows();
    this.syncControls();
  }

  private syncControls(): void {
    this.redshiftInput.value = this.redshift.toFixed(2);
    this.cloudySelect.value = this.cloudyModel;
    this.modelSelect.value = this.modelKind;
    this.cAlphaCheck.checked = this.fitCAlpha;
    this.walkersInput.value = String(this.nWalkers);
    this.stepsInput.value = String(this.nSteps);
    this.seedInput.value = String(this.seed);
  }

  private renderObsRows(): void {
    const flagText = (f: ObsCensorFlag) =>
      f === 'detection' ? 'Det' : f === 'upper_limit' ? '< Upper' : '> Lower';
    const flagClass = (f: ObsCensorFlag) =>
      f === 'detection' ? 'is-det' : f === 'upper_limit' ? 'is-ul' : 'is-ll';

    this.obsTbodyEl.innerHTML = this.observations
      .map((row, idx) => {
        const ionOpts = ALL_16_IONS.map(
          (ion) => `<option value="${ion}" ${ion === row.ion ? 'selected' : ''}>${ion}</option>`,
        ).join('');
        return `
          <tr data-row="${idx}">
            <td>
              <select class="ba-select" data-col="ion" aria-label="Ion species for constraint row ${idx + 1}">${ionOpts}</select>
            </td>
            <td>
              <input type="number" step="0.05" min="8" max="23" class="ba-input" data-col="log_n" aria-label="Log10 column density for ${row.ion} row ${idx + 1}" value="${row.log_n.toFixed(2)}" />
            </td>
            <td>
              <input type="number" step="0.02" min="0.02" max="1.0" class="ba-input" data-col="sigma" aria-label="Column density uncertainty sigma for ${row.ion} row ${idx + 1}" value="${row.sigma.toFixed(2)}" />
            </td>
            <td>
              <button type="button" class="ba-flag-btn ${flagClass(row.flag)}" data-col="flag" title="Click to toggle Detection / Upper Limit (<) / Lower Limit (> sat)">${flagText(row.flag)}</button>
            </td>
            <td>
              <button type="button" class="ba-del-btn" data-col="del" aria-label="Remove ion constraint" title="Remove ion constraint">&times;</button>
            </td>
          </tr>
        `;
      })
      .join('');

    this.obsTbodyEl.querySelectorAll<HTMLTableRowElement>('tr').forEach((tr) => {
      const idx = Number(tr.dataset.row);
      tr.querySelector<HTMLSelectElement>('[data-col="ion"]')?.addEventListener('change', (e) => {
        const nextIon = (e.target as HTMLSelectElement).value;
        this.observations[idx].ion = nextIon;
        tr.querySelector<HTMLInputElement>('[data-col="log_n"]')?.setAttribute(
          'aria-label',
          `Log10 column density for ${nextIon} row ${idx + 1}`,
        );
        tr.querySelector<HTMLInputElement>('[data-col="sigma"]')?.setAttribute(
          'aria-label',
          `Column density uncertainty sigma for ${nextIon} row ${idx + 1}`,
        );
      });
      tr.querySelector<HTMLInputElement>('[data-col="log_n"]')?.addEventListener('change', (e) => {
        const v = Number((e.target as HTMLInputElement).value);
        if (Number.isFinite(v)) this.observations[idx].log_n = v;
      });
      tr.querySelector<HTMLInputElement>('[data-col="sigma"]')?.addEventListener('change', (e) => {
        const v = Number((e.target as HTMLInputElement).value);
        if (Number.isFinite(v) && v > 0) this.observations[idx].sigma = v;
      });
      tr.querySelector<HTMLButtonElement>('[data-col="flag"]')?.addEventListener('click', () => {
        uisfx.play('click');
        const cur = this.observations[idx].flag;
        this.observations[idx].flag =
          cur === 'detection'
            ? 'upper_limit'
            : cur === 'upper_limit'
              ? 'lower_limit'
              : 'detection';
        this.renderObsRows();
      });
      tr.querySelector<HTMLButtonElement>('[data-col="del"]')?.addEventListener('click', () => {
        if (this.observations.length <= 1) return;
        uisfx.play('click');
        this.observations.splice(idx, 1);
        this.renderObsRows();
      });
    });
  }

  private setStatus(text: string, kind: 'idle' | 'busy' | 'ok' | 'err'): void {
    this.statusPillEl.textContent = text;
    this.statusPillEl.className = `ba-status-pill ${kind === 'ok' ? 'is-ok' : kind === 'busy' ? 'is-busy' : kind === 'err' ? 'is-err' : ''}`;
  }

  private buildPriorPayload() {
    return {
      log_nh: this.priorNh,
      log_z: this.priorZ,
      log_t: this.priorT,
      log_n_hi: this.priorNhi,
    };
  }

  async runInference(): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.runBtn.disabled = true;
    this.setStatus('Sampling CLOUDY posterior (Goodman-Weare MCMC)...', 'busy');

    try {
      const payload = {
        observations: this.observations,
        redshift: this.redshift,
        cloudy_model: this.cloudyModel,
        model_kind: this.modelKind,
        fit_c_alpha: this.fitCAlpha,
        priors: this.buildPriorPayload(),
        n_walkers: this.nWalkers,
        n_burn: Math.round(this.nSteps * 0.65),
        n_steps: this.nSteps,
        seed: this.seed,
        compute_evidence: true,
        n_live: 100,
        system_name: this.systemName,
      };
      const resp = await fetch(`${API_BASE}/api/bayesian/infer`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({ error: resp.statusText }));
        throw new Error(err.error || `HTTP ${resp.status}`);
      }
      const data = (await resp.json()) as BayesianInferResult;
      this.result = data;
      if (data.evidence_summary && !this.comparison) {
        this.updateBayesFactorCard(data.evidence_summary);
      }
      this.renderMetricsStrip();
      this.renderPredictiveTable();
      this.latexPreEl.textContent = data.apj_latex;
      this.setStatus(
        `${data.model_label} | R̂max ${data.diagnostics.max_r_hat.toFixed(3)} | ${data.elapsed_ms.toFixed(0)} ms`,
        'ok',
      );
      requestAnimationFrame(() => this.redrawActiveCanvas());
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.setStatus(`Error: ${msg}`, 'err');
      this.opts.onNotify?.('Bayesian inference failed', msg);
    } finally {
      this.running = false;
      this.runBtn.disabled = false;
    }
  }

  async runModelComparison(switchToTab: boolean): Promise<void> {
    if (this.comparing) return;
    this.comparing = true;
    this.compareBtn.disabled = true;
    if (switchToTab) {
      this.switchTab('evidence');
    }
    this.setStatus('Running 4-model Skilling Nested Sampling (ln Z)...', 'busy');
    try {
      const resp = await fetch(`${API_BASE}/api/bayes/model-compare`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          observations: this.observations,
          redshift: this.redshift,
          priors: this.buildPriorPayload(),
          fit_c_alpha: this.fitCAlpha,
          n_live: 120,
          seed: this.seed,
          system_name: this.systemName,
        }),
      });
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({ error: resp.statusText }));
        throw new Error(err.error || `HTTP ${resp.status}`);
      }
      const cmp = (await resp.json()) as ModelComparisonResult;
      this.comparison = cmp;
      this.updateBayesFactorCard(cmp);
      this.renderEvidenceTable();
      this.setStatus(`Nested Sampling complete (${cmp.elapsed_ms.toFixed(0)} ms)`, 'ok');
      requestAnimationFrame(() => this.redrawActiveCanvas());
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.setStatus(`Comparison error: ${msg}`, 'err');
    } finally {
      this.comparing = false;
      this.compareBtn.disabled = false;
    }
  }

  private updateBayesFactorCard(ev: ModelComparisonResult): void {
    const dz = ev.delta_ln_z_two_vs_one;
    const err = ev.delta_ln_z_two_vs_one_err;
    if (dz !== null && Number.isFinite(dz)) {
      const sign = dz >= 0 ? '+' : '';
      this.bfBadgeEl.innerHTML = formatMathHtml(
        `Δln Z = ${sign}${dz.toFixed(2)} ± ${(err ?? 0).toFixed(2)}`,
      );
    } else {
      this.bfBadgeEl.innerHTML = formatMathHtml('Δln Z = --');
    }
    this.bfVerdictEl.innerHTML = formatMathHtml(ev.verdict_summary);
  }

  private renderMetricsStrip(): void {
    const r = this.result;
    if (!r) {
      this.metricsStripEl.innerHTML = `
        <div class="ba-metric-card"><div class="ba-metric-k">${formatMathHtml('log n_H')}</div><div class="ba-metric-v">--</div><div class="ba-metric-sub">Hydrogen density</div></div>
        <div class="ba-metric-card"><div class="ba-metric-k">${formatMathHtml('[Z/H]')}</div><div class="ba-metric-v">--</div><div class="ba-metric-sub">Gas metallicity</div></div>
        <div class="ba-metric-card"><div class="ba-metric-k">${formatMathHtml('log T')}</div><div class="ba-metric-v">--</div><div class="ba-metric-sub">Temperature [K]</div></div>
        <div class="ba-metric-card"><div class="ba-metric-k">${formatMathHtml('log U')}</div><div class="ba-metric-v">--</div><div class="ba-metric-sub">Ionization param</div></div>
        <div class="ba-metric-card"><div class="ba-metric-k">${formatMathHtml('log L_cloud')}</div><div class="ba-metric-v">--</div><div class="ba-metric-sub">Cloud size [kpc]</div></div>
        <div class="ba-metric-card"><div class="ba-metric-k">${formatMathHtml('R̂ / Acc')}</div><div class="ba-metric-v">--</div><div class="ba-metric-sub">Convergence</div></div>
      `;
      return;
    }

    const allParams = [...r.parameters, ...r.extra_derived];
    const find = (k: string) => allParams.find((p) => p.key === k);
    const fmtMed = (p?: ParameterPosterior) => {
      if (!p) return '--';
      const hi = (p.p84 - p.median).toFixed(2);
      const lo = (p.median - p.p16).toFixed(2);
      return `${p.median.toFixed(2)} (+${hi}/-${lo})`;
    };

    const pNh = find('log_nh') ?? find('log_nh_col');
    const pZ = find('log_z');
    const pT = find('log_t');
    const pU = find('log_u');
    const pL = find('log_l_kpc');
    const pP = find('log_p_kb');

    const fmtHtmlParam = (lbl: string) => {
      switch (lbl) {
        case 'log n_H':
          return formatMathHtml('$\\log n_{\\rm H}$');
        case '[Z/H]':
          return formatMathHtml('$[Z/\\mathrm{H}]$');
        case 'log T':
          return formatMathHtml('$\\log T$');
        case 'log T_1':
          return formatMathHtml('$\\log T_1$');
        case 'log T_2':
          return formatMathHtml('$\\log T_2$');
        case 'log U':
          return formatMathHtml('$\\log U$');
        case 'log U_1':
          return formatMathHtml('$\\log U_1$');
        case 'log L_cloud':
          return formatMathHtml('$\\log L_{\\rm cloud}$');
        case 'log L_1':
          return formatMathHtml('$\\log L_1$');
        case 'log L_nom':
          return formatMathHtml('$\\log L_{\\rm nom}$');
        case 'log N_H':
          return formatMathHtml('$\\log N_{\\rm H}$');
        default:
          return formatMathHtml(lbl);
      }
    };

    this.metricsStripEl.innerHTML = `
      <div class="ba-metric-card">
        <div class="ba-metric-k">${fmtHtmlParam(pNh?.label ?? 'log n_H')}</div>
        <div class="ba-metric-v">${fmtMed(pNh)}</div>
        <div class="ba-metric-sub">${formatMathHtml(pNh?.unit ? `[${pNh.unit}]` : 'Density')}</div>
      </div>
      <div class="ba-metric-card">
        <div class="ba-metric-k">${fmtHtmlParam('[Z/H]')}</div>
        <div class="ba-metric-v">${fmtMed(pZ)}</div>
        <div class="ba-metric-sub">Solar-relative dex</div>
      </div>
      <div class="ba-metric-card">
        <div class="ba-metric-k">${fmtHtmlParam(pT?.label ?? 'log T')}</div>
        <div class="ba-metric-v">${fmtMed(pT)}</div>
        <div class="ba-metric-sub">${pP ? formatMathHtml(`$\\log(P/k_{\\rm B}) = ${pP.median.toFixed(2)}$`) : 'Temperature [K]'}</div>
      </div>
      <div class="ba-metric-card">
        <div class="ba-metric-k">${fmtHtmlParam(pU?.label ?? 'log U')}</div>
        <div class="ba-metric-v">${fmtMed(pU)}</div>
        <div class="ba-metric-sub">${r.cloudy_model_label}</div>
      </div>
      <div class="ba-metric-card">
        <div class="ba-metric-k">${fmtHtmlParam(pL?.label ?? 'log L_cloud')}</div>
        <div class="ba-metric-v">${fmtMed(pL)}</div>
        <div class="ba-metric-sub">Path length [kpc]</div>
      </div>
      <div class="ba-metric-card">
        <div class="ba-metric-k">${formatMathHtml('$\\hat{R}_{\\rm max}$ / Acc / ESS')}</div>
        <div class="ba-metric-v">${r.diagnostics.max_r_hat.toFixed(3)} / ${(r.diagnostics.acceptance_fraction * 100).toFixed(0)}%</div>
        <div class="ba-metric-sub">ESS ${Math.round(r.diagnostics.min_ess)} (${r.diagnostics.converged ? 'Converged' : 'Check steps'})</div>
      </div>
    `;
  }

  private renderPredictiveTable(): void {
    const r = this.result;
    if (!r) {
      this.predTableBodyEl.innerHTML = '';
      return;
    }
    this.predTableBodyEl.innerHTML = r.predictive_checks
      .map((c) => {
        const flagSym =
          c.flag === 'detection'
            ? `${c.obs_log_n.toFixed(2)} ± ${c.obs_sigma.toFixed(2)}`
            : c.flag === 'upper_limit'
              ? `< ${c.obs_log_n.toFixed(2)}`
              : `> ${c.obs_log_n.toFixed(2)}`;
        const flagLbl =
          c.flag === 'detection'
            ? 'Detected'
            : c.flag === 'upper_limit'
              ? 'Upper Limit'
              : 'Lower Limit';
        const statusColor = c.satisfied ? 'var(--emerald, #34d399)' : '#f59e0b';
        return `
          <tr>
            <td class="is-text">${escapeHtml(c.label)}</td>
            <td>${flagSym}</td>
            <td class="is-text">${flagLbl}</td>
            <td>${c.pred_median.toFixed(2)} [${c.pred_p16.toFixed(2)}, ${c.pred_p84.toFixed(2)}]</td>
            <td>${c.residual_sigma >= 0 ? '+' : ''}${c.residual_sigma.toFixed(2)}</td>
            <td class="is-text" style="color:${statusColor};font-weight:600;">${c.satisfied ? 'Consistent' : 'Tension'}</td>
          </tr>
        `;
      })
      .join('');
  }

  private renderEvidenceTable(): void {
    const ev = this.comparison ?? this.result?.evidence_summary;
    if (!ev) {
      this.evTableBodyEl.innerHTML = '';
      return;
    }
    this.evTableBodyEl.innerHTML = ev.models
      .map((m) => {
        const isBest = m.model_id === ev.best_model_id;
        return `
          <tr style="${isBest ? 'font-weight:600;' : ''}">
            <td class="is-text">${escapeHtml(m.model_label)}${isBest ? ' (Best)' : ''}</td>
            <td>${m.n_params}</td>
            <td>${m.ln_z.toFixed(2)} ± ${m.ln_z_err.toFixed(2)}</td>
            <td>${m.delta_ln_z >= 0 ? '+' : ''}${m.delta_ln_z.toFixed(2)}</td>
            <td>${(m.posterior_prob * 100).toFixed(1)}%</td>
            <td class="is-text">${escapeHtml(m.jeffreys_verdict)}</td>
          </tr>
        `;
      })
      .join('');
  }

  private setupHiDpiCanvas(canvas: HTMLCanvasElement): {
    ctx: CanvasRenderingContext2D;
    w: number;
    h: number;
  } | null {
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(300, Math.floor(rect.width));
    const h = Math.max(240, Math.floor(rect.height));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w, h };
  }

  private getThemeColors() {
    const st = store.get();
    const isLight = st.theme === 'light';
    const cvd = Boolean(st.colorblindSafe);
    return {
      isLight,
      cvd,
      bg: isLight ? '#ffffff' : '#090d16',
      panelBg: isLight ? '#fafaf7' : '#0e1422',
      grid: isLight ? 'rgba(15, 23, 42, 0.08)' : 'rgba(148, 163, 184, 0.12)',
      border: isLight ? 'rgba(15, 23, 42, 0.28)' : 'rgba(148, 163, 184, 0.32)',
      text: isLight ? '#0f172a' : '#f1f5f9',
      textMuted: isLight ? '#475569' : '#94a3b8',
      accent: cvd ? (isLight ? '#0072b2' : '#56b4e9') : isLight ? '#0369a1' : '#38bdf8',
      accentFill: cvd
        ? isLight
          ? 'rgba(0, 114, 178, 0.16)'
          : 'rgba(86, 180, 233, 0.22)'
        : isLight
          ? 'rgba(3, 105, 161, 0.16)'
          : 'rgba(56, 189, 248, 0.22)',
      contour68: isLight ? '#0f172a' : '#f8fafc',
      contour95: isLight ? '#475569' : 'rgba(203, 213, 225, 0.78)',
      mapColor: cvd ? '#d55e00' : isLight ? '#b45309' : '#fbbf24',
      phase2Color: cvd ? '#cc79a7' : isLight ? '#9333ea' : '#c084fc',
      okColor: cvd ? '#009e73' : isLight ? '#047857' : '#34d399',
      warnColor: cvd ? '#e69f00' : isLight ? '#b45309' : '#f59e0b',
    };
  }

  private redrawActiveCanvas(): void {
    if (this.activeTab === 'corner') {
      this.drawCornerPlot();
    } else if (this.activeTab === 'predictive') {
      this.drawPredictivePlot();
    } else if (this.activeTab === 'evidence') {
      this.renderEvidenceTable();
      this.drawEvidencePlot();
    } else if (this.activeTab === 'chains') {
      this.drawChainsPlot();
    }
  }

  private drawCornerPlot(): void {
    const setup = this.setupHiDpiCanvas(this.cornerCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const C = this.getThemeColors();
    ctx.fillStyle = C.bg;
    ctx.fillRect(0, 0, w, h);

    const res = this.result;
    if (!res || res.parameters.length === 0) {
      ctx.fillStyle = C.textMuted;
      ctx.font = `500 13px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.fillText('Run MCMC Inference to generate CLOUDY Posterior Corner Plot', w * 0.5, h * 0.5);
      return;
    }

    const params = res.parameters;
    const n = params.length;
    const padL = 62;
    const padB = 46;
    const padT = 30;
    const padR = 22;
    const gap = 11;

    const availW = w - padL - padR - gap * (n - 1);
    const availH = h - padT - padB - gap * (n - 1);
    const cellW = Math.max(46, availW / n);
    const cellH = Math.max(40, availH / n);

    const pairMap = new Map<string, CornerPair2D>();
    for (const pair of res.corner_pairs) {
      pairMap.set(`${pair.row_idx}_${pair.col_idx}`, pair);
    }

    this.cornerCellRects = [];

    // Offscreen canvas for smooth bilinear KDE heatmap upscaling
    const heatCanvas = document.createElement('canvas');

    for (let row = 0; row < n; row++) {
      for (let col = 0; col <= row; col++) {
        const cx = padL + col * (cellW + gap);
        const cy = padT + row * (cellH + gap);
        const xp = params[col];
        const yp = params[row];
        const xMin = xp.hist_edges[0] ?? xp.p025;
        const xMax = xp.hist_edges[xp.hist_edges.length - 1] ?? xp.p975;
        const yMin = yp.hist_edges[0] ?? yp.p025;
        const yMax = yp.hist_edges[yp.hist_edges.length - 1] ?? yp.p975;

        const pair = row > col ? pairMap.get(`${row}_${col}`) : undefined;
        this.cornerCellRects.push({
          row,
          col,
          x: cx,
          y: cy,
          w: cellW,
          h: cellH,
          xMin,
          xMax,
          yMin,
          yMax,
          corrR: pair?.corr_r,
        });

        ctx.save();
        ctx.fillStyle = C.panelBg;
        ctx.fillRect(cx, cy, cellW, cellH);

        if (row === col) {
          // 1D Marginalized Histogram + Smooth KDE
          const nBins = xp.hist_counts.length;
          if (nBins > 0) {
            ctx.fillStyle = C.accentFill;
            for (let b = 0; b < nBins; b++) {
              const bx0 = cx + (b / nBins) * cellW;
              const bw = cellW / nBins;
              const bh = xp.hist_counts[b] * (cellH * 0.84);
              ctx.fillRect(bx0, cy + cellH - bh, Math.max(1, bw - 0.5), bh);
            }
          }
          // Smooth KDE line
          if (xp.kde_x.length > 1) {
            ctx.beginPath();
            for (let i = 0; i < xp.kde_x.length; i++) {
              const tx = (xp.kde_x[i] - xMin) / Math.max(1e-9, xMax - xMin);
              const px = cx + tx * cellW;
              const py = cy + cellH - xp.kde_y[i] * (cellH * 0.88);
              if (i === 0) ctx.moveTo(px, py);
              else ctx.lineTo(px, py);
            }
            ctx.strokeStyle = C.accent;
            ctx.lineWidth = 1.65;
            ctx.stroke();
          }

          // Vertical dashed 16th, 50th, 84th credible lines
          const drawVLine = (val: number, color: string, dashed: boolean, lw: number) => {
            const tx = (val - xMin) / Math.max(1e-9, xMax - xMin);
            if (tx < 0 || tx > 1) return;
            const px = cx + tx * cellW;
            ctx.save();
            ctx.strokeStyle = color;
            ctx.lineWidth = lw;
            ctx.setLineDash(dashed ? [3, 2.5] : []);
            ctx.beginPath();
            ctx.moveTo(px, cy + 2);
            ctx.lineTo(px, cy + cellH);
            ctx.stroke();
            ctx.restore();
          };
          drawVLine(xp.p16, C.textMuted, true, 1.0);
          drawVLine(xp.p84, C.textMuted, true, 1.0);
          drawVLine(xp.median, C.contour68, false, 1.35);

          // Title above diagonal cell: param = median +hi/-lo
          const hi = (xp.p84 - xp.median).toFixed(2);
          const lo = (xp.median - xp.p16).toFixed(2);
          const fmtLbl = xp.label
            .replace(/L_cloud/g, 'L_{cloud}')
            .replace(/N_HI/g, 'N_{HI}');
          const titleStr = `${fmtLbl} = ${xp.median.toFixed(2)} +${hi}/-${lo}`;
          const titleAlign = col === n - 1 ? 'right' : 'center';
          const titleX = col === n - 1 ? cx + cellW : cx + cellW * 0.5;
          drawMathText(ctx, titleStr, titleX, cy - 4, {
            align: titleAlign,
            baseline: 'bottom',
            size: Math.min(10, Math.max(8.5, cellW * 0.082)),
            weight: 600,
            color: C.text,
            maxWidth: cellW + 10,
          });
        } else if (pair) {
          // 2D KDE Heatmap + 68% / 95% HPD Contours
          heatCanvas.width = pair.nx;
          heatCanvas.height = pair.ny;
          const hctx = heatCanvas.getContext('2d');
          if (hctx) {
            const img = hctx.createImageData(pair.nx, pair.ny);
            for (let iy = 0; iy < pair.ny; iy++) {
              // Flip Y so row 0 (y_min) sits at bottom of cell
              const srcRow = pair.ny - 1 - iy;
              for (let ix = 0; ix < pair.nx; ix++) {
                const dVal = pair.density[srcRow * pair.nx + ix];
                const [rr, gg, bb, aa] = kdeHeatColor(dVal, C.isLight, C.cvd);
                const o = (iy * pair.nx + ix) * 4;
                img.data[o] = rr;
                img.data[o + 1] = gg;
                img.data[o + 2] = bb;
                img.data[o + 3] = aa;
              }
            }
            hctx.putImageData(img, 0, 0);
            ctx.save();
            ctx.imageSmoothingEnabled = true;
            ctx.drawImage(heatCanvas, cx, cy, cellW, cellH);
            ctx.restore();
          }

          // Subtle scatter dots outside 95% contour for authentic corner.py texture
          ctx.fillStyle = C.isLight ? 'rgba(15,23,42,0.16)' : 'rgba(226,232,240,0.18)';
          for (let s = 0; s < res.scatter_samples.length; s += 2) {
            const sx = res.scatter_samples[s][col];
            const sy = res.scatter_samples[s][row];
            const tx = (sx - xMin) / Math.max(1e-9, xMax - xMin);
            const ty = (sy - yMin) / Math.max(1e-9, yMax - yMin);
            if (tx >= 0 && tx <= 1 && ty >= 0 && ty <= 1) {
              ctx.fillRect(cx + tx * cellW - 0.7, cy + (1 - ty) * cellH - 0.7, 1.4, 1.4);
            }
          }

          // 95% dashed contour & 68% solid contour via Marching Squares
          drawSmoothContour(
            ctx,
            pair.density,
            pair.nx,
            pair.ny,
            pair.level_95,
            cx,
            cy,
            cellW,
            cellH,
            C.contour95,
            1.1,
            true,
          );
          drawSmoothContour(
            ctx,
            pair.density,
            pair.nx,
            pair.ny,
            pair.level_68,
            cx,
            cy,
            cellW,
            cellH,
            C.contour68,
            1.55,
            false,
          );

          // MAP marker cross
          const mx = (xp.map_value - xMin) / Math.max(1e-9, xMax - xMin);
          const my = (yp.map_value - yMin) / Math.max(1e-9, yMax - yMin);
          if (mx >= 0 && mx <= 1 && my >= 0 && my <= 1) {
            const px = cx + mx * cellW;
            const py = cy + (1 - my) * cellH;
            ctx.strokeStyle = C.mapColor;
            ctx.lineWidth = 1.4;
            ctx.beginPath();
            ctx.moveTo(px - 4, py);
            ctx.lineTo(px + 4, py);
            ctx.moveTo(px, py - 4);
            ctx.lineTo(px, py + 4);
            ctx.stroke();
          }
        }

        // Hover crosshair inside cell
        if (this.hoverCell && this.hoverCell.row === row && this.hoverCell.col === col) {
          const hx =
            cx +
            ((this.hoverCell.xVal - xMin) / Math.max(1e-9, xMax - xMin)) * cellW;
          const hy =
            cy +
            (1 - (this.hoverCell.yVal - yMin) / Math.max(1e-9, yMax - yMin)) * cellH;
          ctx.strokeStyle = C.mapColor;
          ctx.lineWidth = 1;
          ctx.setLineDash([2, 2]);
          ctx.beginPath();
          ctx.moveTo(hx, cy);
          ctx.lineTo(hx, cy + cellH);
          if (row > col) {
            ctx.moveTo(cx, hy);
            ctx.lineTo(cx + cellW, hy);
          }
          ctx.stroke();
          ctx.setLineDash([]);
        }

        // Cell frame border
        ctx.strokeStyle = C.border;
        ctx.lineWidth = 1;
        ctx.strokeRect(cx + 0.5, cy + 0.5, cellW - 1, cellH - 1);

        // X ticks & label on bottom row
        if (row === n - 1) {
          ctx.fillStyle = C.textMuted;
          ctx.font = `500 9.5px ${UI_MONO}`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'top';
          const ticks = [xMin + 0.2 * (xMax - xMin), xMin + 0.8 * (xMax - xMin)];
          for (const tv of ticks) {
            const tx = cx + ((tv - xMin) / Math.max(1e-9, xMax - xMin)) * cellW;
            ctx.beginPath();
            ctx.moveTo(tx, cy + cellH);
            ctx.lineTo(tx, cy + cellH + 3.5);
            ctx.strokeStyle = C.border;
            ctx.stroke();
            ctx.fillText(tv.toFixed(1), tx, cy + cellH + 5);
          }
          const fmtAxis = (s: string) =>
            s.replace(/L_cloud/g, 'L_{cloud}').replace(/N_HI/g, 'N_{HI}');
          drawMathText(ctx, fmtAxis(xp.label), cx + cellW * 0.5, cy + cellH + 22, {
            align: 'center',
            baseline: 'top',
            size: 11,
            weight: 600,
            color: C.text,
            maxWidth: cellW,
          });
        }

        // Y ticks & label on leftmost column (for 2D panels)
        if (col === 0 && row > 0) {
          ctx.fillStyle = C.textMuted;
          ctx.font = `500 9.5px ${UI_MONO}`;
          ctx.textAlign = 'right';
          ctx.textBaseline = 'middle';
          const ticks = [yMin + 0.2 * (yMax - yMin), yMin + 0.8 * (yMax - yMin)];
          for (const tv of ticks) {
            const ty = cy + (1 - (tv - yMin) / Math.max(1e-9, yMax - yMin)) * cellH;
            ctx.beginPath();
            ctx.moveTo(cx - 3.5, ty);
            ctx.lineTo(cx, ty);
            ctx.strokeStyle = C.border;
            ctx.stroke();
            ctx.fillText(tv.toFixed(1), cx - 5, ty);
          }
          ctx.save();
          ctx.translate(15, cy + cellH * 0.5);
          ctx.rotate(-Math.PI / 2);
          const yAxisLbl = yp.label.replace(/L_cloud/g, 'L_{cloud}').replace(/N_HI/g, 'N_{HI}');
          drawMathText(ctx, yAxisLbl, 0, 0, {
            align: 'center',
            baseline: 'middle',
            size: 11,
            weight: 600,
            color: C.text,
            maxWidth: cellH + 8,
          });
          ctx.restore();
        }

        ctx.restore();
      }
    }

    // Upper-right empty triangle: Publication Legend & Physical Posterior Scorecard
    if (n >= 4) {
      const boxW = Math.min(310, Math.max(210, cellW * 2.15));
      const boxH = Math.min(205, Math.max(150, cellH * 2.05));
      const bx = w - padR - boxW - 4;
      const by = padT + 4;

      ctx.save();
      ctx.fillStyle = C.panelBg;
      ctx.strokeStyle = C.border;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(bx, by, boxW, boxH, 8);
      ctx.fill();
      ctx.stroke();

      let ty = by + 17;
      ctx.fillStyle = C.text;
      ctx.font = `600 11.5px ${UI_SANS}`;
      ctx.textAlign = 'left';
      ctx.fillText(res.system_name, bx + 12, ty, boxW - 24);
      ty += 16;

      drawMathText(
        ctx,
        `z = ${res.redshift.toFixed(2)}   |   ${res.cloudy_model_label}`,
        bx + 12,
        ty,
        { size: 10.5, color: C.textMuted, maxWidth: boxW - 24 },
      );
      ty += 15;

      // Legend row for 68% / 95% / MAP
      ctx.strokeStyle = C.contour68;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(bx + 12, ty - 3);
      ctx.lineTo(bx + 28, ty - 3);
      ctx.stroke();
      ctx.fillStyle = C.textMuted;
      ctx.font = `500 10px ${UI_SANS}`;
      ctx.fillText('68% HPD', bx + 32, ty);

      ctx.strokeStyle = C.contour95;
      ctx.lineWidth = 1.2;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(bx + 92, ty - 3);
      ctx.lineTo(bx + 108, ty - 3);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillText('95% HPD', bx + 112, ty);

      ctx.strokeStyle = C.mapColor;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(bx + 172, ty - 3);
      ctx.lineTo(bx + 180, ty - 3);
      ctx.moveTo(bx + 176, ty - 7);
      ctx.lineTo(bx + 176, ty + 1);
      ctx.stroke();
      ctx.fillText('MAP', bx + 185, ty);
      ty += 17;

      // Divider
      ctx.strokeStyle = C.grid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(bx + 10, ty - 7);
      ctx.lineTo(bx + boxW - 10, ty - 7);
      ctx.stroke();

      const diagLines: string[] = [
        `MCMC: ${res.diagnostics.n_walkers} walkers, ${res.diagnostics.n_steps} steps`,
        `Acc = ${(res.diagnostics.acceptance_fraction * 100).toFixed(1)}%   R̂_{max} = ${res.diagnostics.max_r_hat.toFixed(3)}   ESS = ${Math.round(res.diagnostics.min_ess)}`,
        `Constraints: ${res.diagnostics.n_detections} det, ${res.diagnostics.n_upper_limits} <UL, ${res.diagnostics.n_lower_limits} >LL`,
      ];
      for (const line of diagLines) {
        drawMathText(ctx, line, bx + 12, ty, {
          size: 10,
          color: C.textMuted,
          maxWidth: boxW - 24,
        });
        ty += 15;
      }

      // Bayes factor highlight pill inside box
      const ev = this.comparison ?? res.evidence_summary;
      if (ev && ev.delta_ln_z_two_vs_one !== null) {
        const dz = ev.delta_ln_z_two_vs_one;
        const err = ev.delta_ln_z_two_vs_one_err ?? 0;
        const pillY = by + boxH - 36;
        ctx.fillStyle = C.accentFill;
        ctx.strokeStyle = C.accent;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(bx + 10, pillY, boxW - 20, 26, 6);
        ctx.fill();
        ctx.stroke();
        drawMathText(
          ctx,
          `Δln Z (2ph vs 1ph) = ${dz >= 0 ? '+' : ''}${dz.toFixed(2)} ± ${err.toFixed(2)}`,
          bx + 18,
          pillY + 16,
          { size: 10.5, weight: 600, color: C.accent, maxWidth: boxW - 36 },
        );
      }

      ctx.restore();
    }
  }

  private handleCornerHover(ev: MouseEvent): void {
    if (!this.result || this.cornerCellRects.length === 0) return;
    const rect = this.cornerCanvas.getBoundingClientRect();
    const mx = ev.clientX - rect.left;
    const my = ev.clientY - rect.top;

    for (const c of this.cornerCellRects) {
      if (mx >= c.x && mx <= c.x + c.w && my >= c.y && my <= c.y + c.h) {
        const tx = (mx - c.x) / c.w;
        const ty = 1 - (my - c.y) / c.h;
        const xVal = c.xMin + tx * (c.xMax - c.xMin);
        const yVal = c.yMin + ty * (c.yMax - c.yMin);
        const xp = this.result.parameters[c.col];
        const yp = this.result.parameters[c.row];
        const info =
          c.row === c.col
            ? `${xp.label} = ${xVal.toFixed(2)} (median ${xp.median.toFixed(2)})`
            : `${xp.label} = ${xVal.toFixed(2)}   |   ${yp.label} = ${yVal.toFixed(2)}   |   r = ${(c.corrR ?? 0).toFixed(2)}`;
        this.hoverCell = { row: c.row, col: c.col, xVal, yVal, info };
        this.hoverReadoutEl.textContent = info;
        this.drawCornerPlot();
        return;
      }
    }
    if (this.hoverCell) {
      this.hoverCell = null;
      this.hoverReadoutEl.textContent = 'Hover corner plot to inspect joint posterior density';
      this.drawCornerPlot();
    }
  }

  private drawPredictivePlot(): void {
    const setup = this.setupHiDpiCanvas(this.predCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const C = this.getThemeColors();
    ctx.fillStyle = C.bg;
    ctx.fillRect(0, 0, w, h);

    const res = this.result;
    if (!res || res.predictive_checks.length === 0) return;

    const checks = res.predictive_checks;
    const n = checks.length;
    const padL = 62;
    const padR = 24;
    const padT = 32;
    const padB = 42;
    const gapY = 14;
    const plotW = w - padL - padR;
    const topH = Math.max(120, (h - padT - padB - gapY) * 0.68);
    const botY = padT + topH + gapY;
    const botH = Math.max(55, h - botY - padB);

    // Y range for column densities
    let yMin = 11.5;
    let yMax = 18.5;
    for (const c of checks) {
      yMin = Math.min(yMin, c.obs_log_n - 0.8, c.pred_p025 - 0.5);
      yMax = Math.max(yMax, c.obs_log_n + 0.8, c.pred_p975 + 0.5);
    }
    yMin = Math.max(9.0, Math.floor(yMin * 2) / 2);
    yMax = Math.min(22.0, Math.ceil(yMax * 2) / 2);

    const xOf = (i: number) => padL + ((i + 0.5) / n) * plotW;
    const yOf = (val: number) => padT + (1 - (val - yMin) / Math.max(1e-6, yMax - yMin)) * topH;

    // Top panel frame & grid
    ctx.fillStyle = C.panelBg;
    ctx.fillRect(padL, padT, plotW, topH);
    ctx.strokeStyle = C.grid;
    ctx.lineWidth = 1;
    const yStep = yMax - yMin > 6 ? 2 : 1;
    for (let yv = Math.ceil(yMin); yv <= Math.floor(yMax); yv += yStep) {
      const py = yOf(yv);
      ctx.beginPath();
      ctx.moveTo(padL, py);
      ctx.lineTo(padL + plotW, py);
      ctx.stroke();
      ctx.fillStyle = C.textMuted;
      ctx.font = `500 10px ${UI_MONO}`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(yv.toFixed(0), padL - 7, py);
    }
    ctx.strokeStyle = C.border;
    ctx.strokeRect(padL, padT, plotW, topH);

    // Top panel Y label
    ctx.save();
    ctx.translate(18, padT + topH * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'log N_ion [cm^-2]', 0, 0, {
      align: 'center',
      baseline: 'middle',
      size: 11.5,
      weight: 600,
      color: C.text,
    });
    ctx.restore();

    // Legend header
    drawMathText(
      ctx,
      'Posterior Predictive Check: Observed (circles / limit arrows) vs CLOUDY Posterior (68% & 95% CI)',
      padL,
      padT - 12,
      { size: 11.5, weight: 600, color: C.text, maxWidth: plotW },
    );

    // Draw predicted intervals + observed markers
    const barW = Math.min(22, (plotW / n) * 0.34);
    for (let i = 0; i < n; i++) {
      const c = checks[i];
      const cx = xOf(i);

      // 95% posterior predictive band
      const y95Top = yOf(Math.min(yMax, c.pred_p975));
      const y95Bot = yOf(Math.max(yMin, c.pred_p025));
      ctx.fillStyle = C.accentFill;
      ctx.fillRect(cx - barW * 0.5, y95Top, barW, Math.max(2, y95Bot - y95Top));

      // 68% posterior predictive inner box
      const y68Top = yOf(Math.min(yMax, c.pred_p84));
      const y68Bot = yOf(Math.max(yMin, c.pred_p16));
      ctx.fillStyle = C.accent;
      ctx.globalAlpha = 0.42;
      ctx.fillRect(cx - barW * 0.35, y68Top, barW * 0.7, Math.max(2, y68Bot - y68Top));
      ctx.globalAlpha = 1.0;

      // Median bar
      const yMed = yOf(Math.max(yMin, Math.min(yMax, c.pred_median)));
      ctx.strokeStyle = C.accent;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(cx - barW * 0.5, yMed);
      ctx.lineTo(cx + barW * 0.5, yMed);
      ctx.stroke();

      // Phase 2 warm marker if two-phase
      if (typeof c.phase2_median === 'number' && c.phase2_median > yMin) {
        const yP2 = yOf(Math.min(yMax, c.phase2_median));
        ctx.fillStyle = C.phase2Color;
        ctx.beginPath();
        ctx.arc(cx + barW * 0.55, yP2, 3, 0, Math.PI * 2);
        ctx.fill();
      }

      // Observed point or censored arrow
      const yObs = yOf(Math.max(yMin, Math.min(yMax, c.obs_log_n)));
      if (c.flag === 'detection') {
        const yHi = yOf(Math.min(yMax, c.obs_log_n + c.obs_sigma));
        const yLo = yOf(Math.max(yMin, c.obs_log_n - c.obs_sigma));
        ctx.strokeStyle = C.text;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(cx, yHi);
        ctx.lineTo(cx, yLo);
        ctx.stroke();
        ctx.fillStyle = C.mapColor;
        ctx.beginPath();
        ctx.arc(cx, yObs, 4.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = C.text;
        ctx.lineWidth = 1.1;
        ctx.stroke();
      } else if (c.flag === 'upper_limit') {
        // Horizontal cap + downward arrow
        ctx.strokeStyle = C.warnColor;
        ctx.fillStyle = C.warnColor;
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(cx - 7, yObs);
        ctx.lineTo(cx + 7, yObs);
        ctx.moveTo(cx, yObs);
        ctx.lineTo(cx, yObs + 16);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(cx, yObs + 20);
        ctx.lineTo(cx - 4.5, yObs + 12);
        ctx.lineTo(cx + 4.5, yObs + 12);
        ctx.closePath();
        ctx.fill();
      } else {
        // Lower limit (saturated): cap + upward arrow
        ctx.strokeStyle = C.phase2Color;
        ctx.fillStyle = C.phase2Color;
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(cx - 7, yObs);
        ctx.lineTo(cx + 7, yObs);
        ctx.moveTo(cx, yObs);
        ctx.lineTo(cx, yObs - 16);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(cx, yObs - 20);
        ctx.lineTo(cx - 4.5, yObs - 12);
        ctx.lineTo(cx + 4.5, yObs - 12);
        ctx.closePath();
        ctx.fill();
      }
    }

    // Bottom panel: Normalized Residuals (sigma)
    ctx.fillStyle = C.panelBg;
    ctx.fillRect(padL, botY, plotW, botH);
    const resLim = 3.5;
    const yrOf = (rVal: number) =>
      botY + (1 - (Math.max(-resLim, Math.min(resLim, rVal)) + resLim) / (2 * resLim)) * botH;

    // +-1 sigma shaded band
    ctx.fillStyle = C.accentFill;
    ctx.fillRect(padL, yrOf(1), plotW, yrOf(-1) - yrOf(1));

    ctx.strokeStyle = C.border;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(padL, yrOf(0));
    ctx.lineTo(padL + plotW, yrOf(0));
    ctx.stroke();
    ctx.setLineDash([]);

    for (const rv of [-2, 0, 2]) {
      const py = yrOf(rv);
      ctx.fillStyle = C.textMuted;
      ctx.font = `500 9.5px ${UI_MONO}`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${rv > 0 ? '+' : ''}${rv}`, padL - 7, py);
    }

    for (let i = 0; i < n; i++) {
      const c = checks[i];
      const cx = xOf(i);
      const ry = yrOf(c.residual_sigma);
      ctx.fillStyle = c.satisfied ? C.okColor : C.warnColor;
      ctx.beginPath();
      ctx.arc(cx, ry, 4, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = C.text;
      ctx.font = `600 10.5px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(c.ion, cx, botY + botH + 7);
    }

    ctx.strokeStyle = C.border;
    ctx.strokeRect(padL, botY, plotW, botH);

    ctx.save();
    ctx.translate(18, botY + botH * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Δ / σ', 0, 0, {
      align: 'center',
      baseline: 'middle',
      size: 10.5,
      weight: 600,
      color: C.text,
    });
    ctx.restore();
  }

  private drawEvidencePlot(): void {
    const setup = this.setupHiDpiCanvas(this.evCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const C = this.getThemeColors();
    ctx.fillStyle = C.bg;
    ctx.fillRect(0, 0, w, h);

    const ev = this.comparison ?? this.result?.evidence_summary;
    if (!ev || ev.models.length === 0) {
      ctx.fillStyle = C.textMuted;
      ctx.font = `500 13px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.fillText('Click "Compare All 4 Models" to run Skilling (2004) Nested Sampling', w * 0.5, h * 0.5);
      return;
    }

    const models = ev.models;
    const padL = 235;
    const padR = 64;
    const padT = 56;
    const padB = 50;
    const plotW = Math.max(180, w - padL - padR);
    const plotH = Math.max(120, h - padT - padB);

    // Header verdict banner
    drawMathText(ctx, `Skilling (2004) Nested Sampling Model Selection  |  ${ev.verdict_summary}`, 16, 26, {
      size: 12.5,
      weight: 600,
      color: C.text,
      maxWidth: w - 32,
    });

    let minDz = -6;
    let maxDz = 6;
    for (const m of models) {
      minDz = Math.min(minDz, m.delta_ln_z - m.ln_z_err - 1.5);
      maxDz = Math.max(maxDz, m.delta_ln_z + m.ln_z_err + 1.5);
    }
    const span = Math.max(4, maxDz - minDz);
    const xOf = (val: number) => padL + ((val - minDz) / span) * plotW;

    ctx.fillStyle = C.panelBg;
    ctx.fillRect(padL, padT, plotW, plotH);

    // Jeffreys reference lines at 0, +5, -5
    for (const ref of [-5, 0, 5]) {
      if (ref < minDz || ref > maxDz) continue;
      const rx = xOf(ref);
      ctx.strokeStyle = ref === 0 ? C.border : C.grid;
      ctx.lineWidth = ref === 0 ? 1.5 : 1;
      ctx.setLineDash(ref === 0 ? [] : [4, 3]);
      ctx.beginPath();
      ctx.moveTo(rx, padT);
      ctx.lineTo(rx, padT + plotH);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = C.textMuted;
      ctx.font = `500 10px ${UI_MONO}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(`${ref > 0 ? '+' : ''}${ref}`, rx, padT + plotH + 6);
    }

    const rowH = plotH / models.length;
    const xZero = xOf(0);
    for (let i = 0; i < models.length; i++) {
      const m = models[i];
      const cy = padT + (i + 0.5) * rowH;
      const bh = Math.min(28, rowH * 0.54);
      const xEnd = xOf(m.delta_ln_z);
      const isBest = m.model_id === ev.best_model_id;

      ctx.fillStyle = isBest ? C.okColor : C.accent;
      ctx.globalAlpha = isBest ? 0.85 : 0.6;
      const bx = Math.min(xZero, xEnd);
      const bw = Math.max(3, Math.abs(xEnd - xZero));
      ctx.beginPath();
      ctx.roundRect(bx, cy - bh * 0.5, bw, bh, 4);
      ctx.fill();
      ctx.globalAlpha = 1.0;

      // Error bar
      const xLo = xOf(m.delta_ln_z - m.ln_z_err);
      const xHi = xOf(m.delta_ln_z + m.ln_z_err);
      ctx.strokeStyle = C.text;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(xLo, cy);
      ctx.lineTo(xHi, cy);
      ctx.moveTo(xLo, cy - 5);
      ctx.lineTo(xLo, cy + 5);
      ctx.moveTo(xHi, cy - 5);
      ctx.lineTo(xHi, cy + 5);
      ctx.stroke();

      // Label left
      ctx.fillStyle = C.text;
      ctx.font = `${isBest ? 600 : 500} 11.5px ${UI_SANS}`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(m.model_label, padL - 12, cy, padL - 22);

      // Value right
      ctx.fillStyle = isBest ? C.okColor : C.textMuted;
      ctx.font = `600 10.5px ${UI_MONO}`;
      ctx.textAlign = 'left';
      ctx.fillText(
        `${m.delta_ln_z >= 0 ? '+' : ''}${m.delta_ln_z.toFixed(1)} (${(m.posterior_prob * 100).toFixed(0)}%)`,
        Math.min(padL + plotW - 4, xHi + 6),
        cy,
      );
    }

    ctx.strokeStyle = C.border;
    ctx.strokeRect(padL, padT, plotW, plotH);

    drawMathText(ctx, 'Δln Z relative to Single-Phase PIE Reference', padL + plotW * 0.5, padT + plotH + 26, {
      align: 'center',
      baseline: 'top',
      size: 11.5,
      weight: 600,
      color: C.text,
    });
  }

  private drawChainsPlot(): void {
    const setup = this.setupHiDpiCanvas(this.chainsCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const C = this.getThemeColors();
    ctx.fillStyle = C.bg;
    ctx.fillRect(0, 0, w, h);

    const res = this.result;
    if (!res || res.traces.length === 0) return;

    const traces = res.traces;
    const n = traces.length;
    const padL = 78;
    const padR = 110;
    const padT = 28;
    const padB = 34;
    const gap = 8;
    const plotW = Math.max(180, w - padL - padR);
    const panelH = Math.max(34, (h - padT - padB - gap * (n - 1)) / n);

    drawMathText(
      ctx,
      `Goodman-Weare Walker Trace Diagnostics (Acc = ${(res.diagnostics.acceptance_fraction * 100).toFixed(1)}%, R̂_max = ${res.diagnostics.max_r_hat.toFixed(3)}, ESS_min = ${Math.round(res.diagnostics.min_ess)})`,
      padL,
      15,
      { size: 11.5, weight: 600, color: C.text, maxWidth: w - padL - 16 },
    );

    const palette = C.cvd
      ? ['#0072b2', '#d55e00', '#009e73', '#cc79a7', '#e69f00', '#56b4e9']
      : C.isLight
        ? ['#0369a1', '#6d28d9', '#047857', '#b45309', '#be123c', '#0f766e']
        : ['#38bdf8', '#a78bfa', '#34d399', '#fbbf24', '#fb7185', '#2dd4bf'];

    for (let i = 0; i < n; i++) {
      const tr = traces[i];
      const py0 = padT + i * (panelH + gap);
      const param = res.parameters.find((p) => p.key === tr.key);

      let yMin = Infinity;
      let yMax = -Infinity;
      for (const ch of tr.chains) {
        for (const v of ch) {
          if (v < yMin) yMin = v;
          if (v > yMax) yMax = v;
        }
      }
      if (!Number.isFinite(yMin) || yMax <= yMin) {
        yMin = 0;
        yMax = 1;
      }
      const pad = (yMax - yMin) * 0.08;
      yMin -= pad;
      yMax += pad;

      ctx.fillStyle = C.panelBg;
      ctx.fillRect(padL, py0, plotW, panelH);

      const nPts = tr.step_indices.length;
      for (let wi = 0; wi < tr.chains.length; wi++) {
        const ch = tr.chains[wi];
        ctx.strokeStyle = palette[wi % palette.length];
        ctx.globalAlpha = 0.48;
        ctx.lineWidth = 1.0;
        ctx.beginPath();
        for (let k = 0; k < ch.length; k++) {
          const x = padL + (k / Math.max(1, nPts - 1)) * plotW;
          const y = py0 + (1 - (ch[k] - yMin) / Math.max(1e-9, yMax - yMin)) * panelH;
          if (k === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
      ctx.globalAlpha = 1.0;

      ctx.strokeStyle = C.border;
      ctx.lineWidth = 1;
      ctx.strokeRect(padL, py0, plotW, panelH);

      // Left parameter label
      drawMathText(ctx, tr.label, padL - 10, py0 + panelH * 0.5, {
        align: 'right',
        baseline: 'middle',
        size: 11,
        weight: 600,
        color: C.text,
        maxWidth: padL - 14,
      });

      // Right R-hat & ESS readout
      if (param) {
        const okR = param.r_hat < 1.1;
        ctx.fillStyle = okR ? C.okColor : C.warnColor;
        ctx.font = `600 10px ${UI_MONO}`;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(`R̂=${param.r_hat.toFixed(3)}`, padL + plotW + 8, py0 + panelH * 0.35);
        ctx.fillStyle = C.textMuted;
        ctx.fillText(`ESS=${Math.round(param.ess)}`, padL + plotW + 8, py0 + panelH * 0.72);
      }
    }

    ctx.fillStyle = C.textMuted;
    ctx.font = `500 10.5px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText(`Production Step (Post Burn-in: ${res.diagnostics.n_steps} steps)`, padL + plotW * 0.5, h - 12);
  }

  private async copyLatex(): Promise<void> {
    if (!this.result?.apj_latex) return;
    try {
      await navigator.clipboard.writeText(this.result.apj_latex);
      uisfx.play('select');
      this.opts.onNotify?.('Copied ApJ LaTeX table', `${this.result.system_name}`);
    } catch {
      this.downloadText(this.result.apj_latex, 'halosight_bayesian_posterior.tex', 'text/plain');
    }
  }

  private downloadCsv(): void {
    if (!this.result?.csv) return;
    uisfx.play('select');
    this.downloadText(this.result.csv, 'halosight_bayesian_posterior.csv', 'text/csv');
    this.opts.onNotify?.('Exported MCMC Posterior CSV', `${this.result.scatter_samples.length} thinned draws`);
  }

  private downloadPng(): void {
    if (!this.result) {
      this.opts.onNotify?.('No posterior result to export', 'Run inference before exporting PNG');
      return;
    }
    const canvas =
      this.activeTab === 'corner'
        ? this.cornerCanvas
        : this.activeTab === 'predictive'
          ? this.predCanvas
          : this.activeTab === 'evidence'
            ? this.evCanvas
            : this.chainsCanvas;
    const scale = 2;
    const baseW = Math.max(720, canvas.clientWidth || Math.round(canvas.width) || 720);
    const baseH = Math.max(480, canvas.clientHeight || Math.round(canvas.height) || 480);
    const off = document.createElement('canvas');
    off.width = Math.round(baseW * scale);
    off.height = Math.round(baseH * scale);
    const octx = off.getContext('2d');
    if (octx && canvas.width > 0 && canvas.height > 0) {
      octx.setTransform(scale, 0, 0, scale, 0, 0);
      const isLight = store.get().theme === 'light';
      octx.fillStyle = isLight ? '#ffffff' : '#090b10';
      octx.fillRect(0, 0, baseW, baseH);
      const ratio = Math.min(baseW / canvas.width, baseH / canvas.height);
      const dw = canvas.width * ratio;
      const dh = canvas.height * ratio;
      octx.imageSmoothingEnabled = true;
      octx.drawImage(canvas, (baseW - dw) * 0.5, (baseH - dh) * 0.5, dw, dh);
    }
    const url = off.toDataURL('image/png');
    const a = document.createElement('a');
    a.href = url;
    a.download = `halosight_bayesian_${this.activeTab}_2x.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    uisfx.play('select');
    this.opts.onNotify?.('Saved publication PNG', a.download);
  }

  private downloadText(content: string, filename: string, mime: string): void {
    const blob = new Blob([content], { type: `${mime};charset=utf-8` });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  destroy(): void {
    this._unbindRovingTablists();
    this.close({ silent: true });
    this.focusTrap.destroy();
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.unsubStore?.();
    this.unsubStore = null;
    this.el.remove();
  }
}
