import { buildCsvContent, triggerBlobDownload } from '../lib/exportUtils';
import { consumeEscapeEvent } from '../lib/modalOverlayGuard';
import { API_BASE } from '../api/client';
import { workspaceRouter } from '../state/workspaceRouter';
import { observeElementResize, prepareHiDpiCanvas } from '../utils/canvasHiDpi';
import { drawMathText } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { UI_SANS } from '../utils/typography';
import { getToolkitGlassIcon } from '../icons/toolkitGlassIcons';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { renderSkeletonCardStack } from '../lib/skeletonMarkup';
import { LabView } from './LabView';
import {
  TOOLKIT_UPLOAD_ACCEPT,
  exportToolkitJson,
  formatEngineProvenance,
  parseUploadedToolkitFile,
  triggerToolkitEnvInstall,
  type EngineProvenanceMode,
  type UploadedToolkitDataset,
} from '../lib/toolkitRealTools';
import { engineModeOf } from '../lib/engineProvenanceLine';
export type PyigmCddfModel = 'prochaska2014' | 'inoue2014' | 'double_power_law';
export type PyigmGalaxyPopulation = 'star_forming' | 'quiescent' | 'all';

export interface PyigmToolkitRequest {
  preset_id: string;
  cddf_model: PyigmCddfModel;
  redshift: number;
  log_nhi_min: number;
  log_nhi_max: number;
  n_cddf_bins: number;
  gamma_z: number;
  dpl_log_n_star: number;
  dpl_beta_1: number;
  dpl_beta_2: number;
  z_min: number;
  z_max: number;
  n_z_bins: number;
  r_vir_kpc: number;
  log_mstar: number;
  log_nhi_threshold: number;
  galaxy_population: PyigmGalaxyPopulation;
  n_cgm_bins: number;
}

export interface PyigmCddfPoint {
  log_nhi: number;
  log_f_nx: number;
  log_f_nz: number;
  log_n_f_nx: number;
  regime: string;
}

export interface PyigmIncidenceZPoint {
  z: number;
  dx_dz: number;
  l_z_plls: number;
  l_z_lls: number;
  l_z_dla: number;
  l_x_lls: number;
  l_x_dla: number;
  omega_hi_1e3: number;
  lambda_mfp_w14_pmpc: number;
  lambda_mfp_cddf_pmpc: number;
}

export interface PyigmCgmCoveringPoint {
  r_over_rvir: number;
  r_kpc: number;
  covering_fraction: number;
  covering_fraction_err: number;
  log_nhi_median: number;
  log_nhi_p16: number;
  log_nhi_p84: number;
}

export interface PyigmSummary {
  redshift: number;
  dx_dz: number;
  l_z_plls: number;
  l_z_lls: number;
  l_z_dla: number;
  l_x_lls: number;
  l_x_dla: number;
  omega_hi_1e3: number;
  lambda_mfp_w14_pmpc: number;
  lambda_mfp_cddf_pmpc: number;
  cgm_fc_at_0p5_rvir: number;
  cgm_fc_at_1p0_rvir: number;
  cgm_r50_rvir: number;
  log_f_nx_at_lls: number;
  log_f_nx_at_dla: number;
}

export interface PyigmPresetInfo {
  id: string;
  name: string;
  description: string;
  cddf_model: PyigmCddfModel;
  redshift: number;
  r_vir_kpc: number;
  log_mstar: number;
  log_nhi_threshold: number;
  galaxy_population: PyigmGalaxyPopulation;
}

export interface PyigmBridgeStatus {
  toolkit_id: string;
  native_available: boolean;
  native_engine: string;
  python_bridge_available: boolean;
  pyigm_version: string | null;
  astropy_version: string | null;
  python_version: string | null;
  env_group?: string | null;
  engine_mode?: string;
  install_command: string;
  status_summary: string;
}

export interface PyigmUpstreamResult {
  ok: boolean;
  engine_mode: EngineProvenanceMode;
  package?: string;
  version?: string;
  cddf_model?: PyigmCddfModel;
  summary?: Partial<PyigmSummary> & Record<string, number | null | undefined>;
  cddf_curve?: PyigmCddfPoint[];
  cddf_sample?: Array<{ log_nhi: number; log_f_nx: number }>;
  incidence_curve?: PyigmIncidenceZPoint[];
  cgm_profile?: PyigmCgmCoveringPoint[];
  uploaded_results?: Array<Record<string, unknown>>;
  error?: string;
}

export interface PyigmToolkitResult {
  preset_id: string;
  cddf_model: PyigmCddfModel;
  engine_used: string;
  summary: PyigmSummary;
  cddf_curve: PyigmCddfPoint[];
  incidence_curve: PyigmIncidenceZPoint[];
  cgm_profile: PyigmCgmCoveringPoint[];
  presets: PyigmPresetInfo[];
  run_pyigm_py: string;
  bibtex: string;
}

export interface PyigmToolkitModalOptions {
  onPopOut?: () => void;
  onNotify?: (msg: string, sub?: string) => void;
}

type PyigmTab = 'cddf' | 'incidence' | 'cgm' | 'export' | 'lab';

export const PYIGM_PRESET_IDS: readonly string[] = [
  'cos_halos_z02',
  'kbss_z24',
  'inoue14_igm_z3',
  'worseck14_z45',
  'quiescent_dla_z1',
];

const PRESET_CONFIGS: Record<string, Partial<PyigmToolkitRequest>> = {
  cos_halos_z02: {
    preset_id: 'cos_halos_z02',
    cddf_model: 'prochaska2014',
    redshift: 0.2,
    r_vir_kpc: 250,
    log_mstar: 10.5,
    log_nhi_threshold: 14.0,
    galaxy_population: 'star_forming',
    gamma_z: 1.5,
  },
  kbss_z24: {
    preset_id: 'kbss_z24',
    cddf_model: 'prochaska2014',
    redshift: 2.4,
    r_vir_kpc: 160,
    log_mstar: 10.4,
    log_nhi_threshold: 14.5,
    galaxy_population: 'star_forming',
    gamma_z: 1.5,
  },
  inoue14_igm_z3: {
    preset_id: 'inoue14_igm_z3',
    cddf_model: 'inoue2014',
    redshift: 3.0,
    r_vir_kpc: 120,
    log_mstar: 10.2,
    log_nhi_threshold: 17.2,
    galaxy_population: 'all',
    gamma_z: 1.8,
  },
  worseck14_z45: {
    preset_id: 'worseck14_z45',
    cddf_model: 'inoue2014',
    redshift: 4.5,
    r_vir_kpc: 85,
    log_mstar: 10.0,
    log_nhi_threshold: 17.2,
    galaxy_population: 'all',
    gamma_z: 2.2,
  },
  quiescent_dla_z1: {
    preset_id: 'quiescent_dla_z1',
    cddf_model: 'double_power_law',
    redshift: 1.0,
    r_vir_kpc: 300,
    log_mstar: 11.1,
    log_nhi_threshold: 20.3,
    galaxy_population: 'quiescent',
    gamma_z: 1.2,
  },
};

export function defaultPyigmRequest(): PyigmToolkitRequest {
  return {
    preset_id: 'kbss_z24',
    cddf_model: 'prochaska2014',
    redshift: 2.4,
    log_nhi_min: 12.0,
    log_nhi_max: 22.0,
    n_cddf_bins: 80,
    gamma_z: 1.5,
    dpl_log_n_star: 20.5,
    dpl_beta_1: 1.25,
    dpl_beta_2: 2.65,
    z_min: 0.0,
    z_max: 5.5,
    n_z_bins: 56,
    r_vir_kpc: 160.0,
    log_mstar: 10.4,
    log_nhi_threshold: 14.5,
    galaxy_population: 'star_forming',
    n_cgm_bins: 40,
  };
}

export function fmtPyigmFinite(val: number, digits = 2): string {
  if (!Number.isFinite(val)) return '--';
  const absStr = Math.abs(val).toFixed(digits);
  return val < 0 ? `\u2212${absStr}` : absStr;
}

/**
 * Build an RFC-4180 compliant CSV export containing all CDDF, incidence/MFP, and CGM columns.
 */
export function buildPyigmCsv(
  res: PyigmToolkitResult,
  engineMode: string = res.engine_used,
): string {
  const headers = [
    'table',
    'engine_mode',
    'log_nhi',
    'log_f_nx',
    'log_f_nz',
    'log_n_f_nx',
    'regime',
    'z',
    'dx_dz',
    'l_z_plls',
    'l_z_lls',
    'l_z_dla',
    'l_x_lls',
    'l_x_dla',
    'omega_hi_1e3',
    'lambda_mfp_w14_pmpc',
    'lambda_mfp_cddf_pmpc',
    'r_over_rvir',
    'r_kpc',
    'covering_fraction',
    'covering_fraction_err',
    'log_nhi_median',
    'log_nhi_p16',
    'log_nhi_p84',
  ] as const;

  const rows: Array<Array<string | number>> = [];
  for (const p of res.cddf_curve) {
    rows.push([
      'cddf',
      engineMode,
      p.log_nhi.toFixed(4),
      p.log_f_nx.toFixed(5),
      p.log_f_nz.toFixed(5),
      p.log_n_f_nx.toFixed(5),
      p.regime,
      '', '', '', '', '', '', '', '', '', '',
      '', '', '', '', '', '', '',
    ]);
  }
  for (const p of res.incidence_curve) {
    rows.push([
      'incidence',
      engineMode,
      '', '', '', '', '',
      p.z.toFixed(4),
      p.dx_dz.toFixed(5),
      p.l_z_plls.toFixed(5),
      p.l_z_lls.toFixed(5),
      p.l_z_dla.toFixed(5),
      p.l_x_lls.toFixed(5),
      p.l_x_dla.toFixed(5),
      p.omega_hi_1e3.toFixed(5),
      p.lambda_mfp_w14_pmpc.toFixed(3),
      p.lambda_mfp_cddf_pmpc.toFixed(3),
      '', '', '', '', '', '', '',
    ]);
  }
  for (const p of res.cgm_profile) {
    rows.push([
      'cgm',
      engineMode,
      '', '', '', '', '',
      '', '', '', '', '', '', '', '', '', '',
      p.r_over_rvir.toFixed(4),
      p.r_kpc.toFixed(2),
      p.covering_fraction.toFixed(5),
      p.covering_fraction_err.toFixed(5),
      p.log_nhi_median.toFixed(4),
      p.log_nhi_p16.toFixed(4),
      p.log_nhi_p84.toFixed(4),
    ]);
  }
  return buildCsvContent(headers, rows);
}

/**
 * Compute log10 y-axis bounds for positive incidence / mean-free-path series
 * without clipping values below 1e-4 flat.
 */
export function computePyigmLogYBounds(values: readonly number[]): {
  yMin: number;
  yMax: number;
  floorVal: number;
} {
  const positive = values.filter((v) => Number.isFinite(v) && v > 0);
  if (positive.length === 0) {
    return { yMin: -6.0, yMax: 1.0, floorVal: 1e-12 };
  }
  const logVals = positive.map((v) => Math.log10(Math.max(1e-12, v)));
  const maxLog = Math.max(...logVals);
  const rawMinLog = Math.min(...logVals);
  const minLog = Math.max(rawMinLog, maxLog - 8.0);
  const floorVal = Math.pow(10, minLog - 0.5);
  return {
    yMin: minLog - 0.2,
    yMax: maxLog + 0.25,
    floorVal: Math.max(1e-12, floorVal),
  };
}

let stylesInjected = false;

function ensureStyles(): void {
  if (stylesInjected || typeof document === 'undefined') return;
  stylesInjected = true;
  const style = document.createElement('style');
  style.id = 'pyigm-toolkit-styles';
  style.textContent = `
    .pyigm-tk-overlay {
      position: fixed;
      inset: 0;
      z-index: var(--z-modal, 1080);
      display: none;
      align-items: center;
      justify-content: center;
      padding: 18px;
      background: rgba(4, 9, 18, 0.72);
      backdrop-filter: blur(8px);
    }
    .pyigm-tk-overlay.open {
      display: flex;
    }
    .pyigm-tk-dialog {
      width: min(1240px, 96vw);
      max-height: 92vh;
      display: flex;
      flex-direction: column;
      border-radius: 16px;
      background: var(--bg-panel, #0d1526);
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.22));
      box-shadow: 0 28px 64px rgba(0, 0, 0, 0.56);
      color: var(--text-primary, #f1f5f9);
      overflow: hidden;
    }
    .pyigm-tk-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 14px 18px;
      border-bottom: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.18));
      flex-wrap: wrap;
    }
    .pyigm-tk-title-group {
      display: flex;
      flex-direction: column;
      gap: 3px;
    }
    .pyigm-tk-title {
      margin: 0;
      font-size: 16px;
      font-weight: 700;
      color: var(--text-primary, #f1f5f9);
    }
    .pyigm-tk-subtitle {
      font-size: 12px;
      color: var(--text-secondary, #94a3b8);
    }
    .pyigm-tk-actions {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .pyigm-tk-badge {
      padding: 4px 10px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 600;
      background: rgba(56, 189, 248, 0.16);
      color: #7dd3fc;
      border: 1px solid rgba(56, 189, 248, 0.35);
    }
    .pyigm-tk-badge.bridge-ready {
      background: rgba(52, 211, 153, 0.16);
      color: #6ee7b7;
      border-color: rgba(52, 211, 153, 0.38);
    }
    .pyigm-tk-btn {
      min-height: 28px;
      min-width: 24px;
      padding: 6px 12px;
      border-radius: 8px;
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.28));
      background: rgba(15, 23, 42, 0.55);
      color: var(--text-primary, #f1f5f9);
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }
    .pyigm-tk-btn:hover {
      border-color: rgba(56, 189, 248, 0.6);
    }
    .pyigm-tk-btn:focus-visible,
    .pyigm-tk-tab:focus-visible,
    .pyigm-tk-select:focus-visible,
    .pyigm-tk-range:focus-visible {
      outline: 2px solid #38bdf8;
      outline-offset: 2px;
    }
    .pyigm-tk-btn.primary {
      background: #0369a1;
      border-color: #0ea5e9;
      color: #ffffff;
    }
    .pyigm-tk-btn.primary:hover {
      background: #075985;
    }
    .pyigm-tk-body {
      display: grid;
      grid-template-columns: 310px 1fr;
      min-height: 0;
      flex: 1;
      overflow: hidden;
    }
    .pyigm-tk-body.pyigm-tk-body-lab {
      grid-template-columns: 1fr;
    }
    .pyigm-tk-body.pyigm-tk-body-lab .pyigm-tk-sidebar,
    .pyigm-tk-body.pyigm-tk-body-lab .pyigm-tk-kpis,
    .pyigm-tk-body.pyigm-tk-body-lab .pyigm-tk-error {
      display: none;
    }
    .pyigm-tk-dialog.pyigm-tk-mode-lab [data-slot="bridge-badge"],
    .pyigm-tk-dialog.pyigm-tk-mode-lab [data-action="install-env"],
    .pyigm-tk-dialog.pyigm-tk-mode-lab [data-action="run-upstream"],
    .pyigm-tk-dialog.pyigm-tk-mode-lab [data-action="export-csv"],
    .pyigm-tk-dialog.pyigm-tk-mode-lab [data-action="export-json"],
    .pyigm-tk-dialog.pyigm-tk-mode-lab [data-action="export-py"] {
      display: none !important;
    }
    .pyigm-tk-lab-panel {
      flex: 1;
      min-height: 0;
      overflow: auto;
    }
    .pyigm-tk-lab-panel[hidden] {
      display: none;
    }
    @media (max-width: 920px) {
      .pyigm-tk-body {
        grid-template-columns: 1fr;
        overflow-y: auto;
      }
    }
    .pyigm-tk-sidebar {
      padding: 14px 16px;
      border-right: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.18));
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .pyigm-tk-section-title {
      font-size: 11px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: var(--text-secondary, #94a3b8);
      margin: 4px 0 2px;
    }
    .pyigm-tk-field {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .pyigm-tk-label {
      display: flex;
      justify-content: space-between;
      font-size: 12px;
      color: var(--text-primary, #e2e8f0);
    }
    .pyigm-tk-val {
      font-family: var(--font-mono, monospace);
      color: var(--text-secondary, #94a3b8);
    }
    .pyigm-tk-select {
      padding: 6px 8px;
      border-radius: 8px;
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.28));
      background: var(--bg-input, #0b1220);
      color: var(--text-primary, #f1f5f9);
      font-size: 12px;
    }
    .pyigm-tk-range {
      width: 100%;
      accent-color: #38bdf8;
    }
    .pyigm-tk-main {
      display: flex;
      flex-direction: column;
      min-width: 0;
      min-height: 0;
      padding: 14px 16px;
      gap: 12px;
      overflow-y: auto;
    }
    .pyigm-tk-kpis {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(135px, 1fr));
      gap: 8px;
    }
    .pyigm-tk-kpi {
      padding: 8px 10px;
      border-radius: 10px;
      background: rgba(15, 23, 42, 0.55);
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.18));
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .pyigm-tk-kpi-label {
      font-size: 11px;
      color: var(--text-secondary, #94a3b8);
    }
    .pyigm-tk-kpi-val {
      font-size: 15px;
      font-weight: 700;
      font-family: var(--font-mono, monospace);
      color: var(--text-primary, #f1f5f9);
    }
    .pyigm-tk-tabs {
      display: flex;
      gap: 6px;
      flex-wrap: wrap;
      border-bottom: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.18));
      padding-bottom: 8px;
    }
    .pyigm-tk-tab {
      min-height: 28px;
      min-width: 24px;
      padding: 6px 12px;
      border-radius: 8px;
      border: 1px solid transparent;
      background: transparent;
      color: var(--text-secondary, #94a3b8);
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }
    .pyigm-tk-tab[aria-selected="true"] {
      background: rgba(56, 189, 248, 0.16);
      border-color: rgba(56, 189, 248, 0.45);
      color: #7dd3fc;
    }
    .pyigm-tk-canvas-card {
      flex: 1;
      min-height: 360px;
      border-radius: 12px;
      background: rgba(7, 13, 25, 0.72);
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.18));
      padding: 12px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .pyigm-tk-canvas-title {
      font-size: 12px;
      font-weight: 600;
      color: var(--text-secondary, #cbd5e1);
    }
    .pyigm-tk-canvas-wrap {
      position: relative;
      flex: 1;
      min-height: 320px;
    }
    .pyigm-tk-loading {
      position: absolute;
      inset: 0;
      z-index: 2;
      display: flex;
      flex-direction: column;
      justify-content: center;
      padding: 16px;
      border-radius: 8px;
      background: rgba(7, 13, 25, 0.9);
    }
    .pyigm-tk-loading[hidden] {
      display: none;
    }
    .pyigm-tk-canvas {
      width: 100%;
      height: 100%;
      display: block;
    }
    .pyigm-tk-code {
      width: 100%;
      min-height: 190px;
      max-height: 260px;
      overflow: auto;
      padding: 10px 12px;
      border-radius: 10px;
      background: #070d19;
      color: #e2e8f0;
      border: 1px solid rgba(148, 163, 184, 0.22);
      font-family: var(--font-mono, monospace);
      font-size: 11.5px;
      white-space: pre;
      margin: 0;
    }
    .pyigm-tk-error {
      display: none;
      padding: 8px 12px;
      border-radius: 8px;
      background: rgba(239, 68, 68, 0.14);
      border: 1px solid rgba(239, 68, 68, 0.45);
      color: #fca5a5;
      font-size: 12px;
    }
    .pyigm-tk-error.visible {
      display: block;
    }
    [data-theme="light"] .pyigm-tk-badge {
      background: #e0f2fe;
      color: #0369a1;
      border-color: #7dd3fc;
    }
    [data-theme="light"] .pyigm-tk-badge.bridge-ready {
      background: #d1fae5;
      color: #047857;
      border-color: #6ee7b7;
    }
    [data-theme="light"] .pyigm-tk-btn {
      background: #f8fafc;
      color: #0f172a;
      border-color: #cbd5e1;
    }
    [data-theme="light"] .pyigm-tk-btn.primary {
      background: #0369a1;
      border-color: #0369a1;
      color: #ffffff;
    }
    [data-theme="light"] .pyigm-tk-kpi {
      background: #f8fafc;
      border-color: #cbd5e1;
    }
    [data-theme="light"] .pyigm-tk-tab[aria-selected="true"] {
      background: #e0f2fe;
      border-color: #0284c7;
      color: #0369a1;
    }
    [data-theme="light"] .pyigm-tk-canvas-card {
      background: #ffffff;
      border-color: #cbd5e1;
    }
    [data-theme="light"] .pyigm-tk-loading {
      background: rgba(255, 255, 255, 0.94);
    }
    [data-theme="light"] .pyigm-tk-code {
      background: #f8fafc;
      color: #0f172a;
      border-color: #cbd5e1;
    }
    [data-theme="light"] .pyigm-tk-error {
      background: #fef2f2;
      color: #b91c1c;
      border-color: #fca5a5;
    }
    @media (prefers-reduced-motion: reduce) {
      .pyigm-tk-overlay,
      .pyigm-tk-btn,
      .pyigm-tk-tab {
        transition: none !important;
        animation: none !important;
      }
    }
  `;
  document.head.appendChild(style);
}

export class PyigmToolkitModal {
  private _rovingTablistCleanups: Array<() => void> = [];
  private _bindRovingTablists(): void {
    this._unbindRovingTablists();
    if (typeof this.el?.querySelectorAll !== 'function') return;
    this._rovingTablistCleanups = Array.from(
      this.el.querySelectorAll<HTMLElement>('[role="tablist"]'),
    ).map((tl) => {
      const tabs = Array.from(tl.querySelectorAll<HTMLButtonElement>('[data-tab]'));
      syncRovingTablistState(tabs, (b) => b.dataset.tab === this.activeTab);
      return bindRovingTablist(tl);
    });
  }
  private _unbindRovingTablists(): void {
    if (Array.isArray(this._rovingTablistCleanups)) {
      for (const fn of this._rovingTablistCleanups) fn();
    }
    this._rovingTablistCleanups = [];
  }
  public readonly el: HTMLDivElement;
  private focusTrap: ModalFocusTrap | null = null;
  private readonly overlay: HTMLDivElement;
  private readonly opts: PyigmToolkitModalOptions;
  private req: PyigmToolkitRequest = defaultPyigmRequest();
  private result: PyigmToolkitResult | null = null;
  private bridgeStatus: PyigmBridgeStatus | null = null;
  private activeEngineMode: EngineProvenanceMode = 'analytical_preview';
  private upstreamResult: PyigmUpstreamResult | null = null;
  private uploadedDataset: UploadedToolkitDataset | null = null;
  private installBusy = false;
  private activeTab: PyigmTab = 'cddf';
  private labView: LabView | null = null;
  private isOpen = false;
  private statusAbort: AbortController | null = null;
  private runAbort: AbortController | null = null;
  private upstreamAbort: AbortController | null = null;
  private statusRequestGen = 0;
  private runRequestGen = 0;
  private upstreamRequestGen = 0;
  private resizeObserver: ResizeObserver | null = null;
  private previouslyFocused: HTMLElement | null = null;
  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (e.key === 'Escape' && !e.defaultPrevented && this.isOpen) {
      consumeEscapeEvent(e);
      this.close();
    }
  };

  constructor(opts: PyigmToolkitModalOptions = {}) {
    ensureStyles();
    this.opts = opts;
    this.overlay = document.createElement('div');
    this.el = this.overlay;
    this.overlay.className = 'pyigm-tk-overlay';
    this.overlay.setAttribute('aria-hidden', 'true');
    this.overlay.innerHTML = this.buildMarkup();
    document.body.appendChild(this.overlay);
    this.bindEvents();
  }

  private buildMarkup(): string {
    return `
      <div class="pyigm-tk-dialog" role="dialog" aria-modal="true" aria-label="pyigm IGM and CGM Statistics">
        <div class="pyigm-tk-header">
          <div style="display:flex;align-items:center;gap:10px;min-width:0;"><span aria-hidden="true" style="flex-shrink:0;display:inline-flex;">${getToolkitGlassIcon('pyigm', 30)}</span><div class="pyigm-tk-title-group">
            <h2 class="pyigm-tk-title">pyigm IGM &amp; CGM Absorber Statistics</h2>
            <div class="pyigm-tk-subtitle">H I CDDF f(N_HI, X), cosmic incidence l(z), Worseck+14 mean free path, and radial CGM covering fraction</div>
          </div></div>
          <div class="pyigm-tk-actions">
            <span class="pyigm-tk-badge" data-slot="bridge-badge">Analytical Preview</span>
            <button type="button" class="pyigm-tk-btn" data-action="install-env" data-cursor="pointer" style="display:none;">Install Managed Env (cgm)</button>
            <button type="button" class="pyigm-tk-btn" data-action="run-upstream" data-cursor="pointer" style="display:none;">Run Upstream</button>
            <button type="button" class="pyigm-tk-btn" data-action="export-csv" data-cursor="pointer" data-tooltip="Download CDDF, incidence, and CGM tables as CSV">CSV</button>
            <button type="button" class="pyigm-tk-btn" data-action="export-json" data-cursor="pointer" data-tooltip="Download full calculation payload as JSON">JSON</button>
            <button type="button" class="pyigm-tk-btn" data-action="export-py" data-cursor="pointer" data-tooltip="Download canonical runnable Python pyigm script">Python</button>
            <button type="button" class="pyigm-tk-btn" data-action="popout" data-cursor="pointer" data-tooltip="Open pyigm toolkit in a dedicated pop-out window">Pop Out</button>
            <button type="button" class="pyigm-tk-btn" data-action="close" data-cursor="pointer" aria-label="Close pyigm studio" data-tooltip="Close pyigm studio">Close</button>
          </div>
        </div>
        <div class="pyigm-tk-body">
          <aside class="pyigm-tk-sidebar">
            <div class="pyigm-tk-section-title">Survey Preset</div>
            <div class="pyigm-tk-field">
              <select class="pyigm-tk-select" data-input="preset_id" data-cursor="pointer" aria-label="Select pyigm survey preset">
                <option value="cos_halos_z02">COS-Halos L* CGM (z = 0.2)</option>
                <option value="kbss_z24" selected>KBSS High-z CGM &amp; LLS (z = 2.4)</option>
                <option value="inoue14_igm_z3">Inoue+14 IGM Opacity (z = 3.0)</option>
                <option value="worseck14_z45">Worseck+14 Mean Free Path (z = 4.5)</option>
                <option value="quiescent_dla_z1">Quiescent Halo &amp; DLA (z = 1.0)</option>
              </select>
            </div>

            <div class="pyigm-tk-section-title">H I CDDF f(N_HI, X) Model</div>
            <div class="pyigm-tk-field">
              <select class="pyigm-tk-select" data-input="cddf_model" data-cursor="pointer" aria-label="Select H I CDDF model">
                <option value="prochaska2014" selected>Prochaska+14 (Broken Power-Law)</option>
                <option value="inoue2014">Inoue+14 (LAF + DLA Analytic)</option>
                <option value="double_power_law">Double Power-Law (Custom)</option>
              </select>
            </div>
            <div class="pyigm-tk-field">
              <label class="pyigm-tk-label" for="pyigm-redshift">Redshift z <span class="pyigm-tk-val" data-val="redshift">2.40</span></label>
              <input id="pyigm-redshift" class="pyigm-tk-range" type="range" min="0.0" max="6.0" step="0.1" value="2.4" data-input="redshift" data-cursor="pointer" aria-label="Redshift z" />
            </div>
            <div class="pyigm-tk-field">
              <label class="pyigm-tk-label" for="pyigm-gamma-z">Evolution slope gamma_z <span class="pyigm-tk-val" data-val="gamma_z">1.50</span></label>
              <input id="pyigm-gamma-z" class="pyigm-tk-range" type="range" min="0.0" max="3.5" step="0.1" value="1.5" data-input="gamma_z" data-cursor="pointer" aria-label="Evolution slope gamma_z" />
            </div>
            <div class="pyigm-tk-field">
              <label class="pyigm-tk-label" for="pyigm-dpl-nstar">DPL pivot log N_* <span class="pyigm-tk-val" data-val="dpl_log_n_star">20.50</span></label>
              <input id="pyigm-dpl-nstar" class="pyigm-tk-range" type="range" min="17.5" max="21.8" step="0.1" value="20.5" data-input="dpl_log_n_star" data-cursor="pointer" aria-label="DPL pivot log N_star" />
            </div>
            <div class="pyigm-tk-field">
              <label class="pyigm-tk-label" for="pyigm-dpl-beta1">DPL slopes beta_1 / beta_2 <span class="pyigm-tk-val" data-val="dpl_betas">1.25 / 2.65</span></label>
              <input id="pyigm-dpl-beta1" class="pyigm-tk-range" type="range" min="1.0" max="2.1" step="0.05" value="1.25" data-input="dpl_beta_1" data-cursor="pointer" aria-label="DPL low-end slope beta_1" />
              <input id="pyigm-dpl-beta2" class="pyigm-tk-range" type="range" min="1.8" max="4.0" step="0.05" value="2.65" data-input="dpl_beta_2" data-cursor="pointer" aria-label="DPL high-end slope beta_2" />
            </div>

            <div class="pyigm-tk-section-title">Radial CGM Covering Profile</div>
            <div class="pyigm-tk-field">
              <select class="pyigm-tk-select" data-input="galaxy_population" data-cursor="pointer" aria-label="Select host galaxy population">
                <option value="star_forming" selected>Star-Forming Halos</option>
                <option value="quiescent">Quiescent Halos</option>
                <option value="all">Combined Sample</option>
              </select>
            </div>
            <div class="pyigm-tk-field">
              <label class="pyigm-tk-label" for="pyigm-log-nhi-thresh">log N_HI threshold <span class="pyigm-tk-val" data-val="log_nhi_threshold">14.50</span></label>
              <input id="pyigm-log-nhi-thresh" class="pyigm-tk-range" type="range" min="12.5" max="20.5" step="0.1" value="14.5" data-input="log_nhi_threshold" data-cursor="pointer" aria-label="log N_HI threshold" />
            </div>
            <div class="pyigm-tk-field">
              <label class="pyigm-tk-label" for="pyigm-rvir-kpc">Halo R_vir (kpc) <span class="pyigm-tk-val" data-val="r_vir_kpc">160</span></label>
              <input id="pyigm-rvir-kpc" class="pyigm-tk-range" type="range" min="50" max="450" step="10" value="160" data-input="r_vir_kpc" data-cursor="pointer" aria-label="Halo virial radius R_vir in kpc" />
            </div>
            <div class="pyigm-tk-field">
              <label class="pyigm-tk-label" for="pyigm-log-mstar">Host log(M<sub>*</sub>/M<sub>&#8857;</sub>) <span class="pyigm-tk-val" data-val="log_mstar">10.40</span></label>
              <input id="pyigm-log-mstar" class="pyigm-tk-range" type="range" min="9.0" max="11.6" step="0.1" value="10.4" data-input="log_mstar" data-cursor="pointer" aria-label="Host stellar mass log M_star" />
            </div>

            <button type="button" class="pyigm-tk-btn primary" data-action="run" data-cursor="pointer" data-tooltip="Recompute IGM/CGM statistics">Run</button>

            <div class="pyigm-tk-section-title">User Absorber / Sightline Data</div>
            <div class="pyigm-tk-field">
              <input id="pyigm-upload-input" type="file" accept="${TOOLKIT_UPLOAD_ACCEPT}" data-input="upload-file" style="display:none;" />
              <div style="display:flex;gap:6px;">
                <button type="button" class="pyigm-tk-btn" data-action="upload-file" data-cursor="pointer" style="flex:1;">Upload CSV / FITS / JSON</button>
                <button type="button" class="pyigm-tk-btn" data-action="clear-upload" data-cursor="pointer" style="display:none;">Clear</button>
              </div>
              <div class="pyigm-tk-val" data-slot="upload-status" style="font-size:11px;">No user dataset loaded</div>
            </div>
          </aside>

          <main class="pyigm-tk-main">
            <div class="pyigm-tk-error" data-slot="error" role="alert"></div>
            <div class="pyigm-tk-kpis" data-slot="kpis">
              <div class="pyigm-tk-kpi"><span class="pyigm-tk-kpi-label">&#8467;(z) LLS</span><span class="pyigm-tk-kpi-val" data-kpi="l_z_lls">--</span></div>
              <div class="pyigm-tk-kpi"><span class="pyigm-tk-kpi-label">&#8467;(z) DLA</span><span class="pyigm-tk-kpi-val" data-kpi="l_z_dla">--</span></div>
              <div class="pyigm-tk-kpi"><span class="pyigm-tk-kpi-label">&#955;<sub>mfp</sub> W14 (pMpc)</span><span class="pyigm-tk-kpi-val" data-kpi="lambda_w14">--</span></div>
              <div class="pyigm-tk-kpi"><span class="pyigm-tk-kpi-label">&#937;<sub>HI</sub> (10<sup>&minus;3</sup>)</span><span class="pyigm-tk-kpi-val" data-kpi="omega_hi">--</span></div>
              <div class="pyigm-tk-kpi"><span class="pyigm-tk-kpi-label">f<sub>c</sub> (0.5 R<sub>vir</sub>)</span><span class="pyigm-tk-kpi-val" data-kpi="fc_05">--</span></div>
              <div class="pyigm-tk-kpi"><span class="pyigm-tk-kpi-label">R<sub>50</sub> / R<sub>vir</sub></span><span class="pyigm-tk-kpi-val" data-kpi="r50">--</span></div>
            </div>

            <div class="pyigm-tk-tabs" role="tablist" aria-label="pyigm visualization views">
              <button type="button" id="pyigm-tab-cddf" class="pyigm-tk-tab active" role="tab" aria-selected="true" aria-controls="pyigm-panel-canvas" tabindex="0" data-tab="cddf" data-cursor="pointer">H I CDDF f(N, X)</button>
              <button type="button" id="pyigm-tab-incidence" class="pyigm-tk-tab" role="tab" aria-selected="false" aria-controls="pyigm-panel-canvas" tabindex="-1" data-tab="incidence" data-cursor="pointer">l(z) &amp; Mean Free Path</button>
              <button type="button" id="pyigm-tab-cgm" class="pyigm-tk-tab" role="tab" aria-selected="false" aria-controls="pyigm-panel-canvas" tabindex="-1" data-tab="cgm" data-cursor="pointer">CGM Covering Fraction</button>
              <button type="button" id="pyigm-tab-export" class="pyigm-tk-tab" role="tab" aria-selected="false" aria-controls="pyigm-panel-export" tabindex="-1" data-tab="export" data-cursor="pointer">Python &amp; BibTeX</button>
              <button type="button" id="pyigm-tab-lab" class="pyigm-tk-tab" role="tab" aria-selected="false" aria-controls="pyigm-panel-lab" tabindex="-1" data-tab="lab" data-cursor="pointer" data-tooltip="Runs pyigm on your absorber catalog or parameters">Your data</button>
            </div>

            <div id="pyigm-panel-canvas" class="pyigm-tk-canvas-card" role="tabpanel" aria-labelledby="pyigm-tab-cddf" data-panel="canvas">
              <div class="pyigm-tk-canvas-title" data-slot="canvas-title">H I Column Density Distribution Function f(N_HI, X)</div>
              <div class="pyigm-tk-canvas-wrap">
                <div class="pyigm-tk-loading" data-slot="loading" hidden></div>
                <canvas role="img" class="pyigm-tk-canvas" data-slot="canvas" data-cursor="crosshair" aria-label="Pyigm diagnostic plot"></canvas>
              </div>
            </div>

            <div id="pyigm-panel-export" class="pyigm-tk-canvas-card" role="tabpanel" aria-labelledby="pyigm-tab-export" data-panel="export" style="display:none">
              <div class="pyigm-tk-canvas-title">Canonical Python Script (run_pyigm.py)</div>
              <pre class="pyigm-tk-code" data-slot="py-code"></pre>
              <div class="pyigm-tk-canvas-title">BibTeX Citations</div>
              <pre class="pyigm-tk-code" data-slot="bibtex-code"></pre>
            </div>

            <div id="pyigm-panel-lab" class="pyigm-tk-lab-panel" role="tabpanel" aria-labelledby="pyigm-tab-lab" data-panel="lab" hidden></div>
          </main>
        </div>
      </div>
    `;
  }

  private bindEvents(): void {
    this.overlay.addEventListener('click', (e) => {
      if (e.target === this.overlay) {
        this.close();
        return;
      }
      const target = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-action],[data-tab]');
      if (!target) return;
      const action = target.dataset.action;
      const tab = target.dataset.tab as PyigmTab | undefined;
      if (tab) {
        this.switchTab(tab);
        return;
      }
      if (action === 'close') {
        this.close();
      } else if (action === 'run') {
        void this.runCalculation();
      } else if (action === 'popout') {
        if (this.opts.onPopOut) {
          this.opts.onPopOut();
        } else {
          workspaceRouter.popOutToolkit('pyigm');
        }
      } else if (action === 'export-csv') {
        this.exportCsv();
      } else if (action === 'export-json') {
        this.exportJson();
      } else if (action === 'export-py') {
        this.exportPython();
      } else if (action === 'install-env') {
        void this.installManagedEnv();
      } else if (action === 'run-upstream') {
        void this.runUpstreamModel();
      } else if (action === 'upload-file') {
        this.overlay.querySelector<HTMLInputElement>('[data-input="upload-file"]')?.click();
      } else if (action === 'clear-upload') {
        this.uploadedDataset = null;
        this.syncUploadUi();
        if (this.activeTab !== 'export' && this.activeTab !== 'lab') {
          this.renderCanvas();
        }
      }
    });

    this.overlay.addEventListener('change', (e) => {
      const el = e.target as HTMLInputElement | HTMLSelectElement | null;
      if (!el?.dataset.input) return;
      const key = el.dataset.input;
      if (key === 'upload-file' && el instanceof HTMLInputElement) {
        const file = el.files?.[0];
        if (file) void this.handleUploadedFile(file);
        el.value = '';
        return;
      }
      if (key === 'preset_id') {
        const preset = PRESET_CONFIGS[el.value];
        if (preset) {
          this.req = { ...defaultPyigmRequest(), ...preset };
          this.syncControlsFromRequest();
        }
      } else if (key === 'cddf_model') {
        this.req.cddf_model = el.value as PyigmCddfModel;
        this.syncControlsFromRequest();
      } else if (key === 'galaxy_population') {
        this.req.galaxy_population = el.value as PyigmGalaxyPopulation;
      } else {
        this.updateNumericInput(key, Number(el.value));
      }
      void this.runCalculation();
    });

    this.overlay.addEventListener('input', (e) => {
      const el = e.target as HTMLInputElement | null;
      if (!el?.dataset.input || el.type !== 'range') return;
      this.updateNumericInput(el.dataset.input, Number(el.value));
    });

    const wrap = this.overlay.querySelector<HTMLElement>('.pyigm-tk-canvas-wrap');
    if (wrap) {
      this.resizeObserver = observeElementResize(wrap, () => {
        if (this.isOpen && this.activeTab !== 'export' && this.activeTab !== 'lab') {
          this.renderCanvas();
        }
      });
    }
  }

  private updateNumericInput(key: string, val: number): void {
    if (!Number.isFinite(val)) return;
    if (key === 'redshift') this.req.redshift = val;
    else if (key === 'gamma_z') this.req.gamma_z = val;
    else if (key === 'dpl_log_n_star') this.req.dpl_log_n_star = val;
    else if (key === 'dpl_beta_1') {
      this.req.dpl_beta_1 = val;
      if (this.req.dpl_beta_2 <= val + 0.1) {
        this.req.dpl_beta_2 = Math.min(4.0, val + 0.2);
        const b2 = this.overlay.querySelector<HTMLInputElement>('[data-input="dpl_beta_2"]');
        if (b2) b2.value = String(this.req.dpl_beta_2);
      }
    } else if (key === 'dpl_beta_2') {
      this.req.dpl_beta_2 = Math.max(val, this.req.dpl_beta_1 + 0.1);
      if (this.req.dpl_beta_2 !== val) {
        const b2 = this.overlay.querySelector<HTMLInputElement>('[data-input="dpl_beta_2"]');
        if (b2) b2.value = String(this.req.dpl_beta_2);
      }
    } else if (key === 'log_nhi_threshold') this.req.log_nhi_threshold = val;
    else if (key === 'r_vir_kpc') this.req.r_vir_kpc = val;
    else if (key === 'log_mstar') this.req.log_mstar = val;
    this.syncValueLabels();
  }

  private syncControlsFromRequest(): void {
    const setVal = (key: string, v: string | number) => {
      const el = this.overlay.querySelector<HTMLInputElement | HTMLSelectElement>(`[data-input="${key}"]`);
      if (el) el.value = String(v);
    };
    setVal('preset_id', this.req.preset_id);
    setVal('cddf_model', this.req.cddf_model);
    setVal('redshift', this.req.redshift);
    setVal('gamma_z', this.req.gamma_z);
    setVal('dpl_log_n_star', this.req.dpl_log_n_star);
    setVal('dpl_beta_1', this.req.dpl_beta_1);
    setVal('dpl_beta_2', this.req.dpl_beta_2);
    setVal('galaxy_population', this.req.galaxy_population);
    setVal('log_nhi_threshold', this.req.log_nhi_threshold);
    setVal('r_vir_kpc', this.req.r_vir_kpc);
    setVal('log_mstar', this.req.log_mstar);
    const gammaInput = this.overlay.querySelector<HTMLInputElement>('[data-input="gamma_z"]');
    if (gammaInput) {
      gammaInput.disabled = this.req.cddf_model === 'inoue2014';
      gammaInput.dataset.tooltip =
        this.req.cddf_model === 'inoue2014'
          ? 'Inoue+14 uses fixed literature redshift-evolution laws (Inoue et al. 2014 Table 1)'
          : '';
    }
    this.syncValueLabels();
  }

  private syncValueLabels(): void {
    const setText = (slot: string, text: string) => {
      const el = this.overlay.querySelector<HTMLElement>(`[data-val="${slot}"]`);
      if (el) el.textContent = text;
    };
    setText('redshift', this.req.redshift.toFixed(2));
    setText(
      'gamma_z',
      this.req.cddf_model === 'inoue2014' ? 'fixed (Inoue+14)' : this.req.gamma_z.toFixed(2),
    );
    setText('dpl_log_n_star', this.req.dpl_log_n_star.toFixed(2));
    setText('dpl_betas', `${this.req.dpl_beta_1.toFixed(2)} / ${this.req.dpl_beta_2.toFixed(2)}`);
    setText('log_nhi_threshold', this.req.log_nhi_threshold.toFixed(2));
    setText('r_vir_kpc', this.req.r_vir_kpc.toFixed(0));
    setText('log_mstar', this.req.log_mstar.toFixed(2));
  }

  private syncTablistState(): void {
    const tabs = Array.from(this.overlay.querySelectorAll<HTMLButtonElement>('[data-tab]'));
    syncRovingTablistState(tabs, (btn) => btn.dataset.tab === this.activeTab);
    const canvasPanel = this.overlay.querySelector<HTMLElement>('[data-panel="canvas"]');
    if (canvasPanel && this.activeTab !== 'export' && this.activeTab !== 'lab') {
      canvasPanel.setAttribute('aria-labelledby', `pyigm-tab-${this.activeTab}`);
    }
  }

  private ensureLabViewMounted(): void {
    const host = this.overlay.querySelector<HTMLElement>('#pyigm-panel-lab');
    if (!host) return;
    if (!this.labView) {
      this.labView = new LabView('pyigm', {
        onNotify: this.opts.onNotify,
        onOpenBuiltin: () => this.switchTab('cddf'),
      });
      void this.labView.load();
    }
    if (this.labView.el.parentElement !== host) {
      host.replaceChildren(this.labView.el);
    }
  }

  private disposeLabView(): void {
    this.labView?.destroy();
    this.labView = null;
  }

  private switchTab(tab: PyigmTab): void {
    this.activeTab = tab;
    this.syncTablistState();
    const isLab = tab === 'lab';
    this.overlay.querySelector('.pyigm-tk-body')?.classList.toggle('pyigm-tk-body-lab', isLab);
    this.overlay.querySelector('.pyigm-tk-dialog')?.classList.toggle('pyigm-tk-mode-lab', isLab);
    const canvasPanel = this.overlay.querySelector<HTMLElement>('[data-panel="canvas"]');
    const exportPanel = this.overlay.querySelector<HTMLElement>('[data-panel="export"]');
    const labPanel = this.overlay.querySelector<HTMLElement>('[data-panel="lab"]');
    if (canvasPanel && exportPanel) {
      canvasPanel.style.display = tab === 'export' || isLab ? 'none' : 'flex';
      exportPanel.style.display = tab === 'export' ? 'flex' : 'none';
    }
    if (labPanel) {
      labPanel.hidden = !isLab;
    }
    if (isLab) {
      this.ensureLabViewMounted();
      return;
    }
    if (tab !== 'export') {
      this.renderCanvas();
    }
  }

  private abortPendingRequests(): void {
    this.setColdLoadingVisible(false);
    this.statusAbort?.abort();
    this.statusAbort = null;
    this.runAbort?.abort();
    this.runAbort = null;
    this.upstreamAbort?.abort();
    this.upstreamAbort = null;
  }

  private setColdLoadingVisible(visible: boolean): void {
    const el = this.overlay?.querySelector<HTMLElement>('[data-slot="loading"]');
    if (!el) return;
    if (visible) {
      el.innerHTML = renderSkeletonCardStack({
        label: 'Computing pyigm H I CDDF, cosmic incidence, and CGM profiles',
        cards: [
          { titleWidth: 48, lineWidths: [92, 84, 72] },
          { titleWidth: 36, lineWidths: [78, 62], compact: true },
        ],
      });
      el.hidden = false;
    } else {
      el.hidden = true;
      el.innerHTML = '';
    }
  }

  public open(): void {
    this.previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.isOpen = true;
    this.overlay.classList.add('open');
    (this.focusTrap ??= new ModalFocusTrap(this.el)).activate();
    this.overlay.setAttribute('aria-hidden', 'false');
    document.addEventListener('keydown', this.onKeyDown);
    uisfx.play('popover-open');
    this.syncControlsFromRequest();
    void this.fetchBridgeStatus();
    void this.runCalculation();
    const closeBtn = this.overlay.querySelector<HTMLElement>('[data-action="close"]');
    closeBtn?.focus();
    this.syncTablistState();
    this._bindRovingTablists();
    if (this.activeTab === 'lab') {
      this.switchTab('lab');
      this.overlay.querySelector<HTMLButtonElement>('#pyigm-tab-lab')?.focus();
    }
  }

  public close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    this.disposeLabView();
    this.focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!this.isOpen) return;
    this.isOpen = false;
    this.overlay.classList.remove('open');
    this.overlay.setAttribute('aria-hidden', 'true');
    document.removeEventListener('keydown', this.onKeyDown);
    this.abortPendingRequests();
    uisfx.play('popover-close');
    if (this.previouslyFocused && document.contains(this.previouslyFocused)) {
      this.previouslyFocused.focus();
    }
    this.previouslyFocused = null;
  }

  public destroy(): void {
    this._unbindRovingTablists();
    this.disposeLabView();
    this.focusTrap?.destroy();
    this.close({ silent: true });
    document.removeEventListener('keydown', this.onKeyDown);
    this.resizeObserver?.disconnect();
    this.overlay.remove();
  }

  private async fetchBridgeStatus(): Promise<void> {
    this.statusAbort?.abort();
    const ctrl = new AbortController();
    this.statusAbort = ctrl;
    const gen = ++this.statusRequestGen;

    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/pyigm/status`, {
        signal: ctrl.signal,
      });
      if (!resp.ok || gen !== this.statusRequestGen) return;
      const st = (await resp.json()) as PyigmBridgeStatus;
      this.bridgeStatus = st;
      this.renderBridgeBadge();
    } catch {
      // Aborted or offline
    }
  }

  private currentProvenance() {
    return formatEngineProvenance({
      toolkitName: 'pyigm',
      packageLabel: 'pyigm',
      envGroup: this.bridgeStatus?.env_group ?? 'cgm',
      activeMode: this.activeEngineMode,
      upstreamInstalled: Boolean(this.bridgeStatus?.python_bridge_available),
      upstreamVersion: this.upstreamResult?.version ?? this.bridgeStatus?.pyigm_version ?? null,
    });
  }

  private renderBridgeBadge(): void {
    const badge = this.overlay.querySelector<HTMLElement>('[data-slot="bridge-badge"]');
    const installBtn = this.overlay.querySelector<HTMLButtonElement>('[data-action="install-env"]');
    const upstreamBtn = this.overlay.querySelector<HTMLButtonElement>('[data-action="run-upstream"]');
    const prov = this.currentProvenance();
    if (badge) {
      badge.classList.toggle('bridge-ready', prov.isUpstream || prov.upstreamInstalled);
      badge.textContent = prov.badgeText;
      badge.dataset.tooltip = prov.tooltip;
    }
    if (installBtn) {
      installBtn.style.display = prov.installVisible ? 'inline-block' : 'none';
      installBtn.textContent = prov.installLabel;
    }
    if (upstreamBtn) {
      upstreamBtn.style.display = prov.upstreamInstalled ? 'inline-block' : 'none';
    }
  }

  private async handleUploadedFile(file: File): Promise<void> {
    try {
      const ds = await parseUploadedToolkitFile(file);
      this.uploadedDataset = ds;
      this.syncUploadUi();
      this.setError('');
      if (this.activeTab !== 'export') {
        this.renderCanvas();
      }
    } catch (err) {
      this.setError(`Upload failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private syncUploadUi(): void {
    const slot = this.overlay.querySelector<HTMLElement>('[data-slot="upload-status"]');
    const clr = this.overlay.querySelector<HTMLButtonElement>('[data-action="clear-upload"]');
    if (slot) slot.textContent = this.uploadedDataset ? this.uploadedDataset.summary : 'No user dataset loaded';
    if (clr) clr.style.display = this.uploadedDataset ? 'inline-block' : 'none';
  }

  private async installManagedEnv(): Promise<void> {
    if (this.installBusy) return;
    this.installBusy = true;
    const btn = this.overlay.querySelector<HTMLButtonElement>('[data-action="install-env"]');
    const badge = this.overlay.querySelector<HTMLElement>('[data-slot="bridge-badge"]');
    if (btn) btn.disabled = true;
    const envGroup = this.bridgeStatus?.env_group ?? 'cgm';
    const res = await triggerToolkitEnvInstall({
      envGroup,
      onProgress: (txt) => {
        if (badge) badge.textContent = `Installing ${envGroup}: ${txt.slice(0, 48)}`;
      },
    });
    this.installBusy = false;
    if (btn) btn.disabled = false;
    if (res.ok) {
      this.setError('');
      await this.fetchBridgeStatus();
    } else {
      this.setError(`Managed env install failed: ${res.error ?? 'Unknown error'}`);
      this.renderBridgeBadge();
    }
  }

  /**
   * Return the active result payload to display and export: when upstream pyigm
   * has succeeded for the current parameters, merge upstream summary and curves
   * so KPIs, canvas plots, and CSV exports honestly match the Upstream badge.
   */
  private activeResult(): PyigmToolkitResult | null {
    if (this.activeEngineMode === 'upstream' && this.upstreamResult?.ok) {
      const up = this.upstreamResult;
      const base = this.result;
      const baseSummary: PyigmSummary = base?.summary ?? {
        redshift: this.req.redshift,
        dx_dz: Number.NaN,
        l_z_plls: Number.NaN,
        l_z_lls: Number.NaN,
        l_z_dla: Number.NaN,
        l_x_lls: Number.NaN,
        l_x_dla: Number.NaN,
        omega_hi_1e3: Number.NaN,
        lambda_mfp_w14_pmpc: Number.NaN,
        lambda_mfp_cddf_pmpc: Number.NaN,
        cgm_fc_at_0p5_rvir: Number.NaN,
        cgm_fc_at_1p0_rvir: Number.NaN,
        cgm_r50_rvir: Number.NaN,
        log_f_nx_at_lls: Number.NaN,
        log_f_nx_at_dla: Number.NaN,
      };
      const us = up.summary ?? {};
      const pick = (key: keyof PyigmSummary, fallback: number): number => {
        const v = us[key];
        return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
      };
      const dxDz = pick('dx_dz', baseSummary.dx_dz);
      const summary: PyigmSummary = {
        redshift: pick('redshift', baseSummary.redshift),
        dx_dz: dxDz,
        l_z_plls: pick('l_z_plls', baseSummary.l_z_plls),
        l_z_lls: pick('l_z_lls', baseSummary.l_z_lls),
        l_z_dla: pick('l_z_dla', baseSummary.l_z_dla),
        l_x_lls: pick('l_x_lls', baseSummary.l_x_lls),
        l_x_dla: pick('l_x_dla', baseSummary.l_x_dla),
        omega_hi_1e3: pick('omega_hi_1e3', baseSummary.omega_hi_1e3),
        lambda_mfp_w14_pmpc: pick('lambda_mfp_w14_pmpc', baseSummary.lambda_mfp_w14_pmpc),
        lambda_mfp_cddf_pmpc: pick('lambda_mfp_cddf_pmpc', baseSummary.lambda_mfp_cddf_pmpc),
        cgm_fc_at_0p5_rvir: pick('cgm_fc_at_0p5_rvir', baseSummary.cgm_fc_at_0p5_rvir),
        cgm_fc_at_1p0_rvir: pick('cgm_fc_at_1p0_rvir', baseSummary.cgm_fc_at_1p0_rvir),
        cgm_r50_rvir: pick('cgm_r50_rvir', baseSummary.cgm_r50_rvir),
        log_f_nx_at_lls: pick(
          'log_f_nx_at_lls',
          typeof us.log_f_nx_at_17p2 === 'number' ? us.log_f_nx_at_17p2 : baseSummary.log_f_nx_at_lls,
        ),
        log_f_nx_at_dla: pick(
          'log_f_nx_at_dla',
          typeof us.log_f_nx_at_20p3 === 'number' ? us.log_f_nx_at_20p3 : baseSummary.log_f_nx_at_dla,
        ),
      };
      const cddf_curve: PyigmCddfPoint[] =
        Array.isArray(up.cddf_curve) && up.cddf_curve.length >= 2
          ? up.cddf_curve
          : Array.isArray(up.cddf_sample) && up.cddf_sample.length >= 2
            ? up.cddf_sample.map((pt) => ({
                log_nhi: pt.log_nhi,
                log_f_nx: pt.log_f_nx,
                log_f_nz: Number.isFinite(dxDz) && dxDz > 0 ? pt.log_f_nx + Math.log10(dxDz) : pt.log_f_nx,
                log_n_f_nx: pt.log_nhi + pt.log_f_nx,
                regime:
                  pt.log_nhi < 16.2
                    ? 'ly_alpha_forest'
                    : pt.log_nhi < 17.2
                      ? 'plls'
                      : pt.log_nhi < 20.3
                        ? 'lls'
                        : 'dla',
              }))
            : (base?.cddf_curve ?? []);
      return {
        preset_id: base?.preset_id ?? this.req.preset_id,
        cddf_model: up.cddf_model ?? base?.cddf_model ?? this.req.cddf_model,
        engine_used: `upstream_pyigm (${up.version ?? 'installed'})`,
        summary,
        cddf_curve,
        incidence_curve:
          Array.isArray(up.incidence_curve) && up.incidence_curve.length >= 2
            ? up.incidence_curve
            : (base?.incidence_curve ?? []),
        cgm_profile:
          Array.isArray(up.cgm_profile) && up.cgm_profile.length >= 2
            ? up.cgm_profile
            : (base?.cgm_profile ?? []),
        presets: base?.presets ?? [],
        run_pyigm_py: base?.run_pyigm_py ?? '',
        bibtex: base?.bibtex ?? '',
      };
    }
    return this.result;
  }

  private async runUpstreamModel(): Promise<void> {
    this.upstreamAbort?.abort();
    const ctrl = new AbortController();
    this.upstreamAbort = ctrl;
    const gen = ++this.upstreamRequestGen;
    this.setError('');
    const badge = this.overlay.querySelector<HTMLElement>('[data-slot="bridge-badge"]');
    if (badge) badge.textContent = 'Running upstream pyigm...';
    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/pyigm/upstream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...this.req,
          uploaded_rows: this.uploadedDataset?.rows.slice(0, 250) ?? [],
        }),
        signal: ctrl.signal,
      });
      if (gen !== this.upstreamRequestGen) return;
      const data = (await resp.json()) as PyigmUpstreamResult;
      if (gen !== this.upstreamRequestGen) return;
      if (resp.ok && data.ok && data.engine_mode === 'upstream') {
        this.upstreamResult = data;
        this.activeEngineMode = 'upstream';
        this.renderBridgeBadge();
        this.renderSummary();
        if (this.activeTab !== 'export') {
          this.renderCanvas();
        }
      } else {
        this.upstreamResult = null;
        this.activeEngineMode = 'analytical_preview';
        this.renderBridgeBadge();
        this.renderSummary();
        this.setError(data.error ?? 'Upstream pyigm is not installed; Analytical Preview active');
      }
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError' || gen !== this.upstreamRequestGen) {
        return;
      }
      this.upstreamResult = null;
      this.activeEngineMode = 'analytical_preview';
      this.renderBridgeBadge();
      this.renderSummary();
      this.setError(err instanceof Error ? err.message : 'Upstream pyigm request failed');
    }
  }

  private async runCalculation(): Promise<void> {
    this.runAbort?.abort();
    this.upstreamAbort?.abort();
    this.upstreamAbort = null;
    this.upstreamRequestGen++;
    const ctrl = new AbortController();
    this.runAbort = ctrl;
    const gen = ++this.runRequestGen;
    this.setError('');
    if (!this.result) {
      this.setColdLoadingVisible(true);
    }

    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/pyigm/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(this.req),
        signal: ctrl.signal,
      });
      if (gen !== this.runRequestGen) return;
      if (!resp.ok) {
        this.setColdLoadingVisible(false);
        const err = (await resp.json().catch(() => ({ error: `HTTP ${resp.status}` }))) as {
          error?: string;
        };
        this.setError(err.error ?? `Request failed with HTTP ${resp.status}`);
        return;
      }
      this.result = (await resp.json()) as PyigmToolkitResult;
      if (gen !== this.runRequestGen) return;
      this.setColdLoadingVisible(false);
      this.upstreamResult = null;
      this.activeEngineMode = engineModeOf(this.result);
      this.renderBridgeBadge();
      this.renderSummary();
      this.renderExportPanels();
      if (this.activeTab !== 'export' && this.activeTab !== 'lab') {
        this.renderCanvas();
      }
    } catch (err) {
      if (gen !== this.runRequestGen) return;
      this.setColdLoadingVisible(false);
      if ((err as { name?: string })?.name === 'AbortError') return;
      this.setError(err instanceof Error ? err.message : 'Failed to run pyigm model');
    }
  }

  private setError(msg: string): void {
    const el = this.overlay.querySelector<HTMLElement>('[data-slot="error"]');
    if (!el) return;
    el.textContent = msg;
    el.classList.toggle('visible', msg.length > 0);
  }

  private renderSummary(): void {
    const active = this.activeResult();
    if (!active) return;
    const s = active.summary;
    const setKpi = (key: string, text: string) => {
      const el = this.overlay.querySelector<HTMLElement>(`[data-kpi="${key}"]`);
      if (el) el.textContent = text;
    };
    setKpi('l_z_lls', fmtPyigmFinite(s.l_z_lls, 3));
    setKpi('l_z_dla', fmtPyigmFinite(s.l_z_dla, 4));
    setKpi('lambda_w14', fmtPyigmFinite(s.lambda_mfp_w14_pmpc, 1));
    setKpi('omega_hi', fmtPyigmFinite(s.omega_hi_1e3, 3));
    setKpi('fc_05', fmtPyigmFinite(s.cgm_fc_at_0p5_rvir, 2));
    setKpi('r50', fmtPyigmFinite(s.cgm_r50_rvir, 2));
  }

  private renderExportPanels(): void {
    if (!this.result) return;
    const pyEl = this.overlay.querySelector<HTMLElement>('[data-slot="py-code"]');
    const bibEl = this.overlay.querySelector<HTMLElement>('[data-slot="bibtex-code"]');
    if (pyEl) pyEl.textContent = this.result.run_pyigm_py;
    if (bibEl) bibEl.textContent = this.result.bibtex;
  }

  private isLightTheme(): boolean {
    return document.documentElement.getAttribute('data-theme') === 'light';
  }

  private extractUploadedNumeric(
    row: Record<string, unknown>,
    keys: readonly string[],
  ): number | null {
    for (const k of keys) {
      const raw = row[k];
      if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
      if (typeof raw === 'string' && raw.trim().length > 0) {
        const parsed = Number(raw);
        if (Number.isFinite(parsed)) return parsed;
      }
    }
    return null;
  }

  private drawUserMarker(
    ctx: CanvasRenderingContext2D,
    px: number,
    py: number,
    light: boolean,
  ): void {
    ctx.save();
    ctx.fillStyle = light ? '#e11d48' : '#fb7185';
    ctx.strokeStyle = light ? '#ffffff' : '#0f172a';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(px, py, 3.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  private renderCanvas(): void {
    if (this.activeTab === 'lab' || this.activeTab === 'export') return;
    const canvas = this.overlay.querySelector<HTMLCanvasElement>('[data-slot="canvas"]');
    const titleEl = this.overlay.querySelector<HTMLElement>('[data-slot="canvas-title"]');
    if (!canvas || !this.activeResult()) return;
    const setup = prepareHiDpiCanvas(canvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    if (w < 40 || h < 40) return;

    const light = this.isLightTheme();
    const bg = light ? '#ffffff' : '#070d19';
    const grid = light ? 'rgba(15, 23, 42, 0.10)' : 'rgba(148, 163, 184, 0.14)';
    const axis = light ? '#334155' : '#94a3b8';
    const text = light ? '#0f172a' : '#e2e8f0';

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    if (this.activeTab === 'cddf') {
      if (titleEl) {
        titleEl.textContent = `H I Column Density Distribution Function f(N_HI, X) at z = ${this.req.redshift.toFixed(2)}`;
      }
      this.drawCddfPlot(ctx, w, h, light, grid, axis, text);
    } else if (this.activeTab === 'incidence') {
      if (titleEl) {
        titleEl.textContent = 'Cosmic Incidence l(z) = dN/dz (pLLS, LLS, DLA) and Mean Free Path lambda_mfp(z)';
      }
      this.drawIncidenceAndMfpPlot(ctx, w, h, light, grid, axis, text);
    } else if (this.activeTab === 'cgm') {
      if (titleEl) {
        titleEl.textContent = `Radial CGM H I Covering Fraction f_c(R/R_vir) and Median log N_HI (R_vir = ${this.req.r_vir_kpc.toFixed(0)} kpc)`;
      }
      this.drawCgmProfilePlot(ctx, w, h, light, grid, axis, text);
    }
  }

  private drawCddfPlot(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    light: boolean,
    grid: string,
    axis: string,
    text: string,
  ): void {
    const pts = this.activeResult()?.cddf_curve ?? [];
    if (pts.length < 2) return;
    const pad = { l: 64, r: 24, t: 24, b: 48 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    const xMin = pts[0].log_nhi;
    const xMax = pts[pts.length - 1].log_nhi;
    const yMin = Math.min(...pts.map((p) => p.log_f_nx)) - 0.8;
    const yMax = Math.max(...pts.map((p) => p.log_f_nx)) + 0.8;
    const sx = (x: number) => pad.l + ((x - xMin) / Math.max(1e-6, xMax - xMin)) * pw;
    const sy = (y: number) => pad.t + (1 - (y - yMin) / Math.max(1e-6, yMax - yMin)) * ph;

    // Shaded physical H I regimes
    const bands: Array<[number, number, string, string]> = [
      [16.2, 17.2, light ? 'rgba(245, 158, 11, 0.12)' : 'rgba(251, 191, 36, 0.10)', 'pLLS'],
      [17.2, 20.3, light ? 'rgba(14, 165, 233, 0.12)' : 'rgba(56, 189, 248, 0.10)', 'LLS'],
      [20.3, 22.0, light ? 'rgba(168, 85, 247, 0.12)' : 'rgba(192, 132, 252, 0.11)', 'DLA'],
    ];
    ctx.font = `11px ${UI_SANS}`;
    for (const [lo, hi, fill, label] of bands) {
      const bx0 = Math.max(pad.l, sx(lo));
      const bx1 = Math.min(w - pad.r, sx(hi));
      if (bx1 > bx0) {
        ctx.fillStyle = fill;
        ctx.fillRect(bx0, pad.t, bx1 - bx0, ph);
        ctx.fillStyle = axis;
        ctx.textAlign = 'center';
        ctx.fillText(label, 0.5 * (bx0 + bx1), pad.t + 14);
      }
    }

    // Grid and axes
    ctx.strokeStyle = grid;
    ctx.lineWidth = 1;
    for (let x = Math.ceil(xMin); x <= Math.floor(xMax); x += 1) {
      const px = sx(x);
      ctx.beginPath();
      ctx.moveTo(px, pad.t);
      ctx.lineTo(px, h - pad.b);
      ctx.stroke();
      ctx.fillStyle = axis;
      ctx.textAlign = 'center';
      ctx.fillText(String(x), px, h - pad.b + 16);
    }
    const yStep = Math.max(2, Math.round((yMax - yMin) / 6));
    for (let y = Math.ceil(yMin / yStep) * yStep; y <= yMax; y += yStep) {
      const py = sy(y);
      ctx.beginPath();
      ctx.moveTo(pad.l, py);
      ctx.lineTo(w - pad.r, py);
      ctx.stroke();
      ctx.fillStyle = axis;
      ctx.textAlign = 'right';
      ctx.fillText(y.toFixed(0), pad.l - 8, py + 4);
    }

    // f(N_HI, X) curve
    ctx.strokeStyle = light ? '#0284c7' : '#38bdf8';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    pts.forEach((p, idx) => {
      const px = sx(p.log_nhi);
      const py = sy(p.log_f_nx);
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();

    // Threshold marker
    if (this.req.log_nhi_threshold >= xMin && this.req.log_nhi_threshold <= xMax) {
      const tx = sx(this.req.log_nhi_threshold);
      ctx.save();
      ctx.setLineDash([5, 4]);
      ctx.strokeStyle = light ? '#b45309' : '#fbbf24';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(tx, pad.t);
      ctx.lineTo(tx, h - pad.b);
      ctx.stroke();
      ctx.restore();
    }

    // Overlay uploaded user CDDF / absorber observations if loaded
    const uploadedRows = this.uploadedDataset?.rows ?? [];
    if (uploadedRows.length > 0) {
      let plotted = 0;
      for (const row of uploadedRows.slice(0, 250)) {
        let logNhi = this.extractUploadedNumeric(row, ['log_nhi', 'logN', 'log_N', 'log_N_HI', 'NHI', 'nhi']);
        if (logNhi === null) continue;
        if (logNhi > 30) logNhi = Math.log10(logNhi);
        const logF = this.extractUploadedNumeric(row, ['log_f_nx', 'log_f', 'log_fN']);
        if (logNhi < xMin || logNhi > xMax) continue;
        const px = sx(logNhi);
        if (logF !== null && logF >= yMin && logF <= yMax) {
          this.drawUserMarker(ctx, px, sy(logF), light);
          plotted++;
        } else {
          // Absorber-only catalog row (no f(N)): mark along top margin as vertical tick
          ctx.save();
          ctx.strokeStyle = light ? '#e11d48' : '#fb7185';
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.moveTo(px, pad.t + 18);
          ctx.lineTo(px, pad.t + 28);
          ctx.stroke();
          ctx.restore();
          plotted++;
        }
      }
      if (plotted > 0) {
        ctx.fillStyle = light ? '#e11d48' : '#fb7185';
        ctx.textAlign = 'right';
        ctx.font = `11px ${UI_SANS}`;
        ctx.fillText(`User data (N=${plotted})`, w - pad.r - 6, pad.t + 14);
      }
    }

    ctx.fillStyle = text;
    ctx.textAlign = 'center';
    ctx.font = `12px ${UI_SANS}`;
    drawMathText(ctx, 'log_{10}(N_{HI} / cm^{-2})', pad.l + pw / 2, h - 10, { color: text, align: 'center' });
    ctx.save();
    ctx.translate(16, pad.t + ph / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'log_{10} f(N_{HI}, X) [cm^{2}]', 0, 0, { color: text, align: 'center' });
    ctx.restore();
  }

  private drawIncidenceAndMfpPlot(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    light: boolean,
    grid: string,
    axis: string,
    text: string,
  ): void {
    const pts = this.activeResult()?.incidence_curve ?? [];
    if (pts.length < 2) return;
    const gap = 22;
    const panelW = (w - gap) / 2;
    const uploadedRows = this.uploadedDataset?.rows ?? [];
    const drawSub = (
      xOff: number,
      title: string,
      yLabel: string,
      series: Array<{ label: string; color: string; vals: number[] }>,
      logY: boolean,
      overlayKeys: readonly string[],
    ) => {
      const pad = { l: 56, r: 16, t: 28, b: 44 };
      const pw = panelW - pad.l - pad.r;
      const ph = h - pad.t - pad.b;
      const zMin = pts[0].z;
      const zMax = pts[pts.length - 1].z;
      const rawVals = series.flatMap((s) => s.vals);
      let yMin: number;
      let yMax: number;
      let floorVal = 1e-12;
      if (logY) {
        const bounds = computePyigmLogYBounds(rawVals);
        yMin = bounds.yMin;
        yMax = bounds.yMax;
        floorVal = bounds.floorVal;
      } else {
        const finite = rawVals.filter((v) => Number.isFinite(v));
        yMin = (finite.length ? Math.min(...finite) : 0) - 0.15;
        yMax = (finite.length ? Math.max(...finite) : 1) + 0.2;
      }
      const sx = (z: number) => xOff + pad.l + ((z - zMin) / Math.max(1e-6, zMax - zMin)) * pw;
      const sy = (v: number) => {
        const vv = logY ? Math.log10(Math.max(floorVal, v)) : v;
        return pad.t + (1 - (vv - yMin) / Math.max(1e-6, yMax - yMin)) * ph;
      };

      ctx.strokeStyle = grid;
      ctx.lineWidth = 1;
      for (let i = 0; i <= 5; i++) {
        const zt = zMin + (i / 5) * (zMax - zMin);
        const px = sx(zt);
        ctx.beginPath();
        ctx.moveTo(px, pad.t);
        ctx.lineTo(px, h - pad.b);
        ctx.stroke();
        ctx.fillStyle = axis;
        ctx.font = `11px ${UI_SANS}`;
        ctx.textAlign = 'center';
        ctx.fillText(zt.toFixed(1), px, h - pad.b + 15);
      }
      for (let i = 0; i <= 4; i++) {
        const yt = yMin + (i / 4) * (yMax - yMin);
        const py = pad.t + (1 - i / 4) * ph;
        ctx.beginPath();
        ctx.moveTo(xOff + pad.l, py);
        ctx.lineTo(xOff + panelW - pad.r, py);
        ctx.stroke();
        ctx.fillStyle = axis;
        ctx.textAlign = 'right';
        ctx.fillText(yt.toFixed(1), xOff + pad.l - 6, py + 4);
      }

      series.forEach((s, sIdx) => {
        ctx.strokeStyle = s.color;
        ctx.lineWidth = 2.1;
        ctx.beginPath();
        pts.forEach((p, idx) => {
          const px = sx(p.z);
          const py = sy(s.vals[idx]);
          if (idx === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        });
        ctx.stroke();

        ctx.fillStyle = s.color;
        ctx.textAlign = 'left';
        ctx.font = `11px ${UI_SANS}`;
        ctx.fillText(s.label, xOff + pad.l + 8, pad.t + 16 + sIdx * 15);
      });

      // Target redshift vertical marker
      if (this.req.redshift >= zMin && this.req.redshift <= zMax) {
        const zx = sx(this.req.redshift);
        ctx.save();
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = light ? '#b45309' : '#fbbf24';
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.moveTo(zx, pad.t);
        ctx.lineTo(zx, h - pad.b);
        ctx.stroke();
        ctx.restore();
      }

      // Overlay uploaded user redshift-evolution points if present
      if (uploadedRows.length > 0) {
        let plotted = 0;
        for (const row of uploadedRows.slice(0, 250)) {
          const rz = this.extractUploadedNumeric(row, ['z', 'redshift', 'z_abs']);
          const rv = this.extractUploadedNumeric(row, overlayKeys);
          if (rz === null || rv === null || rz < zMin || rz > zMax) continue;
          if (logY && rv <= 0) continue;
          this.drawUserMarker(ctx, sx(rz), sy(rv), light);
          plotted++;
        }
        if (plotted > 0) {
          ctx.fillStyle = light ? '#e11d48' : '#fb7185';
          ctx.textAlign = 'right';
          ctx.font = `11px ${UI_SANS}`;
          ctx.fillText(`User (N=${plotted})`, xOff + panelW - pad.r - 4, pad.t + 16);
        }
      }

      ctx.fillStyle = text;
      ctx.textAlign = 'center';
      ctx.font = `12px ${UI_SANS}`;
      ctx.fillText(title, xOff + pad.l + pw / 2, 16);
      ctx.fillText('Redshift z', xOff + pad.l + pw / 2, h - 8);
      ctx.save();
      ctx.translate(xOff + 14, pad.t + ph / 2);
      ctx.rotate(-Math.PI / 2);
      ctx.fillText(yLabel, 0, 0);
      ctx.restore();
    };

    drawSub(
      0,
      'Cosmic Incidence l(z) = dN/dz',
      'log10 l(z)',
      [
        { label: 'pLLS (16.2-17.2)', color: light ? '#d97706' : '#fbbf24', vals: pts.map((p) => p.l_z_plls) },
        { label: 'LLS (17.2-20.3)', color: light ? '#0284c7' : '#38bdf8', vals: pts.map((p) => p.l_z_lls) },
        { label: 'DLA (>= 20.3)', color: light ? '#7c3aed' : '#c084fc', vals: pts.map((p) => p.l_z_dla) },
      ],
      true,
      ['l_z', 'l_z_lls', 'l_z_dla', 'l_z_plls'],
    );

    drawSub(
      panelW + gap,
      'Ionizing Mean Free Path lambda_mfp(z)',
      'log10(lambda_mfp / pMpc)',
      [
        { label: 'Worseck+14 fit', color: light ? '#059669' : '#34d399', vals: pts.map((p) => p.lambda_mfp_w14_pmpc) },
        { label: 'CDDF-integrated', color: light ? '#0284c7' : '#38bdf8', vals: pts.map((p) => p.lambda_mfp_cddf_pmpc) },
      ],
      true,
      ['lambda_mfp', 'lambda_mfp_pmpc', 'lambda_mfp_w14_pmpc', 'lambda_mfp_cddf_pmpc'],
    );
  }

  private drawCgmProfilePlot(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    light: boolean,
    grid: string,
    axis: string,
    text: string,
  ): void {
    const pts = this.activeResult()?.cgm_profile ?? [];
    if (pts.length < 2) return;
    const gap = 22;
    const panelW = (w - gap) / 2;
    const uploadedRows = this.uploadedDataset?.rows ?? [];

    // Left: covering fraction f_c(R/R_vir)
    {
      const pad = { l: 54, r: 16, t: 28, b: 44 };
      const pw = panelW - pad.l - pad.r;
      const ph = h - pad.t - pad.b;
      const sx = (x: number) => pad.l + (x / 2.0) * pw;
      const sy = (y: number) => pad.t + (1 - y) * ph;

      ctx.strokeStyle = grid;
      ctx.lineWidth = 1;
      for (const xt of [0, 0.5, 1.0, 1.5, 2.0]) {
        const px = sx(xt);
        ctx.beginPath();
        ctx.moveTo(px, pad.t);
        ctx.lineTo(px, h - pad.b);
        ctx.stroke();
        ctx.fillStyle = axis;
        ctx.font = `11px ${UI_SANS}`;
        ctx.textAlign = 'center';
        ctx.fillText(xt.toFixed(1), px, h - pad.b + 15);
      }
      for (const yt of [0, 0.25, 0.5, 0.75, 1.0]) {
        const py = sy(yt);
        ctx.beginPath();
        ctx.moveTo(pad.l, py);
        ctx.lineTo(panelW - pad.r, py);
        ctx.stroke();
        ctx.fillStyle = axis;
        ctx.textAlign = 'right';
        ctx.fillText(yt.toFixed(2), pad.l - 6, py + 4);
      }

      // Uncertainty band
      ctx.fillStyle = light ? 'rgba(2, 132, 199, 0.16)' : 'rgba(56, 189, 248, 0.18)';
      ctx.beginPath();
      pts.forEach((p, i) => {
        const px = sx(p.r_over_rvir);
        const py = sy(Math.min(1, p.covering_fraction + p.covering_fraction_err));
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      for (let i = pts.length - 1; i >= 0; i--) {
        const p = pts[i];
        ctx.lineTo(sx(p.r_over_rvir), sy(Math.max(0, p.covering_fraction - p.covering_fraction_err)));
      }
      ctx.closePath();
      ctx.fill();

      // Main curve
      ctx.strokeStyle = light ? '#0284c7' : '#38bdf8';
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      pts.forEach((p, i) => {
        const px = sx(p.r_over_rvir);
        const py = sy(p.covering_fraction);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();

      // Overlay uploaded covering fraction points if present
      if (uploadedRows.length > 0) {
        let plotted = 0;
        for (const row of uploadedRows.slice(0, 250)) {
          let rOver = this.extractUploadedNumeric(row, ['r_over_rvir', 'rho_over_rvir', 'impact_rvir']);
          if (rOver === null) {
            const rkpc = this.extractUploadedNumeric(row, ['r_kpc', 'rho_kpc', 'impact_kpc']);
            if (rkpc !== null && this.req.r_vir_kpc > 0) rOver = rkpc / this.req.r_vir_kpc;
          }
          const fc = this.extractUploadedNumeric(row, ['covering_fraction', 'f_c', 'fc']);
          if (rOver === null || fc === null || rOver < 0 || rOver > 2.0 || fc < 0 || fc > 1.0) continue;
          this.drawUserMarker(ctx, sx(rOver), sy(fc), light);
          plotted++;
        }
        if (plotted > 0) {
          ctx.fillStyle = light ? '#e11d48' : '#fb7185';
          ctx.textAlign = 'right';
          ctx.font = `11px ${UI_SANS}`;
          ctx.fillText(`User (N=${plotted})`, panelW - pad.r - 4, pad.t + 14);
        }
      }

      ctx.fillStyle = text;
      ctx.textAlign = 'center';
      ctx.font = `12px ${UI_SANS}`;
      drawMathText(ctx, 'Covering Fraction f_{c}(R / R_{vir})', pad.l + pw / 2, 16, { color: text, align: 'center' });
      drawMathText(ctx, 'Impact Parameter R / R_{vir}', pad.l + pw / 2, h - 8, { color: text, align: 'center' });
      ctx.save();
      ctx.translate(14, pad.t + ph / 2);
      ctx.rotate(-Math.PI / 2);
      drawMathText(ctx, 'Covering Fraction f_{c}', 0, 0, { color: text, align: 'center' });
      ctx.restore();
    }

    // Right: median log10 N_HI vs R/R_vir
    {
      const xOff = panelW + gap;
      const pad = { l: 54, r: 16, t: 28, b: 44 };
      const pw = panelW - pad.l - pad.r;
      const ph = h - pad.t - pad.b;
      const yMin = 12.0;
      const yMax = 21.5;
      const sx = (x: number) => xOff + pad.l + (x / 2.0) * pw;
      const sy = (y: number) => pad.t + (1 - (y - yMin) / (yMax - yMin)) * ph;

      ctx.strokeStyle = grid;
      ctx.lineWidth = 1;
      for (const xt of [0, 0.5, 1.0, 1.5, 2.0]) {
        const px = sx(xt);
        ctx.beginPath();
        ctx.moveTo(px, pad.t);
        ctx.lineTo(px, h - pad.b);
        ctx.stroke();
        ctx.fillStyle = axis;
        ctx.font = `11px ${UI_SANS}`;
        ctx.textAlign = 'center';
        ctx.fillText(xt.toFixed(1), px, h - pad.b + 15);
      }
      for (const yt of [12, 14, 16, 18, 20]) {
        const py = sy(yt);
        ctx.beginPath();
        ctx.moveTo(xOff + pad.l, py);
        ctx.lineTo(xOff + panelW - pad.r, py);
        ctx.stroke();
        ctx.fillStyle = axis;
        ctx.textAlign = 'right';
        ctx.fillText(String(yt), xOff + pad.l - 6, py + 4);
      }

      // 16th-84th scatter band
      ctx.fillStyle = light ? 'rgba(5, 150, 105, 0.16)' : 'rgba(52, 211, 153, 0.18)';
      ctx.beginPath();
      pts.forEach((p, i) => {
        const px = sx(p.r_over_rvir);
        const py = sy(p.log_nhi_p84);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      for (let i = pts.length - 1; i >= 0; i--) {
        const p = pts[i];
        ctx.lineTo(sx(p.r_over_rvir), sy(p.log_nhi_p16));
      }
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = light ? '#059669' : '#34d399';
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      pts.forEach((p, i) => {
        const px = sx(p.r_over_rvir);
        const py = sy(p.log_nhi_median);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();

      // Threshold horizontal line
      const ty = sy(this.req.log_nhi_threshold);
      ctx.save();
      ctx.setLineDash([5, 4]);
      ctx.strokeStyle = light ? '#b45309' : '#fbbf24';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(xOff + pad.l, ty);
      ctx.lineTo(xOff + panelW - pad.r, ty);
      ctx.stroke();
      ctx.restore();

      // Overlay uploaded radial log N_HI measurements if present
      if (uploadedRows.length > 0) {
        let plotted = 0;
        for (const row of uploadedRows.slice(0, 250)) {
          let rOver = this.extractUploadedNumeric(row, ['r_over_rvir', 'rho_over_rvir', 'impact_rvir']);
          if (rOver === null) {
            const rkpc = this.extractUploadedNumeric(row, ['r_kpc', 'rho_kpc', 'impact_kpc']);
            if (rkpc !== null && this.req.r_vir_kpc > 0) rOver = rkpc / this.req.r_vir_kpc;
          }
          let logNhi = this.extractUploadedNumeric(row, ['log_nhi', 'logN', 'log_N', 'log_N_HI', 'NHI', 'nhi']);
          if (logNhi !== null && logNhi > 30) logNhi = Math.log10(logNhi);
          if (rOver === null || logNhi === null || rOver < 0 || rOver > 2.0) continue;
          if (logNhi < yMin || logNhi > yMax) continue;
          this.drawUserMarker(ctx, sx(rOver), sy(logNhi), light);
          plotted++;
        }
        if (plotted > 0) {
          ctx.fillStyle = light ? '#e11d48' : '#fb7185';
          ctx.textAlign = 'right';
          ctx.font = `11px ${UI_SANS}`;
          ctx.fillText(`User (N=${plotted})`, xOff + panelW - pad.r - 4, pad.t + 14);
        }
      }

      ctx.fillStyle = text;
      ctx.textAlign = 'center';
      ctx.font = `12px ${UI_SANS}`;
      ctx.fillText('Radial H I Column Density Profile', xOff + pad.l + pw / 2, 16);
      drawMathText(ctx, 'Impact Parameter R / R_{vir}', xOff + pad.l + pw / 2, h - 8, { color: text, align: 'center' });
      ctx.save();
      ctx.translate(xOff + 14, pad.t + ph / 2);
      ctx.rotate(-Math.PI / 2);
      drawMathText(ctx, 'log_{10}(N_{HI} / cm^{-2})', 0, 0, { color: text, align: 'center' });
      ctx.restore();
    }
  }

  private exportCsv(): void {
    const active = this.activeResult();
    if (!active) return;
    const csv = buildPyigmCsv(active, this.currentProvenance().mode);
    triggerBlobDownload(
      new Blob([csv], { type: 'text/csv;charset=utf-8' }),
      `halosight_pyigm_${this.req.preset_id}.csv`,
    );
  }

  private exportJson(): void {
    if (!this.result) return;
    const prov = this.currentProvenance();
    exportToolkitJson(
      `halosight_pyigm_${this.req.preset_id}.json`,
      {
        toolkit: 'pyigm',
        engine_mode: prov.mode,
        engine_label: prov.badgeText,
        env_group: this.bridgeStatus?.env_group ?? 'cgm',
        upstream_version: this.upstreamResult?.version ?? this.bridgeStatus?.pyigm_version ?? null,
        uploaded_file: this.uploadedDataset?.filename ?? null,
        uploaded_rows: this.uploadedDataset?.rowCount ?? 0,
      },
      this.req,
      {
        analytical_preview: this.result,
        upstream: this.upstreamResult,
      },
    );
  }

  private exportPython(): void {
    if (!this.result) return;
    triggerBlobDownload(
      new Blob([this.result.run_pyigm_py], { type: 'text/x-python;charset=utf-8' }),
      `run_pyigm_${this.req.preset_id}.py`,
    );
  }
}
