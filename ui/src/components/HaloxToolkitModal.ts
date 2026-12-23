import { downloadTextFile } from '../lib/exportUtils';
import { API_BASE } from '../api/client';
import { observeElementResize, prepareHiDpiCanvas } from '../utils/canvasHiDpi';
import { formatSciUnicode } from '../utils/mathFormat';
import { UI_SANS } from '../utils/typography';
import { getToolkitGlassIcon } from '../icons/toolkitGlassIcons';
import {
  TOOLKIT_UPLOAD_ACCEPT,
  exportToolkitJson,
  exportToolkitScript,
  extractNumericPairs,
  formatEngineProvenance,
  parseUploadedToolkitFile,
  probeToolkitEnvReady,
  triggerToolkitEnvInstall,
  type EngineProvenanceMode,
  type UploadedToolkitDataset,
} from '../lib/toolkitRealTools';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { renderSkeletonCardStack } from '../lib/skeletonMarkup';
import { LabView } from './LabView';
import { engineModeOf } from '../lib/engineProvenanceLine';
export type HaloxMassDef = '200m' | '200c' | '500c' | 'vir';
export type HaloxHmfModel = 'tinker08' | 'tinker10';
export type HaloxConcModel = 'diemer19' | 'dutton14';

export interface HaloxToolkitRequest {
  preset_id: string;
  omega_m: number;
  omega_b: number;
  h: number;
  sigma8: number;
  n_s: number;
  redshift: number;
  log10_m_min: number;
  log10_m_max: number;
  mdef: HaloxMassDef;
  hmf_model: HaloxHmfModel;
  conc_model: HaloxConcModel;
  include_bao: boolean;
  n_mass_bins: number;
}

export interface HaloxPreset {
  id: string;
  name: string;
  regime: string;
  params: HaloxToolkitRequest;
}

export interface HaloxPowerSpectrumPoint {
  k_h_mpc: number;
  log10_k: number;
  pk_z: number;
  log10_pk_z: number;
  pk_no_wiggle_z: number;
  delta2_k: number;
}

export interface HaloxMassPoint {
  log10_mass: number;
  r_lagrangian_mpc_h: number;
  sigma_m: number;
  nu: number;
  dlnsigma_inv_dlnm: number;
  dn_dlnm_tinker08: number;
  dn_dlnm_tinker10: number;
  dn_dlnm_primary: number;
  log10_dn_dlnm_primary: number;
  n_gt_m_primary: number;
  bias_tinker10: number;
  c_diemer19: number;
  c_dutton14: number;
  c_primary: number;
  dln_hmf_dsigma8: number;
  dln_hmf_domega_m: number;
  dln_bias_dsigma8: number;
  dln_bias_domega_m: number;
}

export interface HaloxSummary {
  e_z: number;
  omega_m_z: number;
  growth_factor_d: number;
  growth_rate_f: number;
  rho_m0_h2_msun_mpc3: number;
  delta_m_effective: number;
  s8_parameter: number;
  m_star_log10: number;
  n_gt_1e14_h3_mpc3: number;
  bias_at_1e14: number;
  c_at_1e14: number;
  dln_hmf_dsigma8_at_1e14: number;
  dln_hmf_domega_m_at_1e14: number;
  sound_horizon_mpc_h: number;
}

export interface HaloxBridgeStatus {
  native_engine: string;
  native_available: boolean;
  python_available: boolean;
  python_version: string | null;
  jax_available: boolean;
  jax_version: string | null;
  halox_available: boolean;
  halox_version: string | null;
  recommended_mode: string;
  install_command: string;
  note: string;
}

export interface HaloxToolkitResult {
  engine: string;
  preset_id: string;
  request: HaloxToolkitRequest;
  summary: HaloxSummary;
  power_spectrum: HaloxPowerSpectrumPoint[];
  mass_points: HaloxMassPoint[];
  presets: HaloxPreset[];
  run_halox_py: string;
  bibtex: string;
}

export interface HaloxUpstreamHmfRow {
  log10_m_msun: number;
  log10_mass?: number;
  dn_dlog10m_mpc3: number;
  dn_dlnm_h3_mpc3?: number;
  sigma_m: number;
  nu?: number;
  c_200: number;
  bias: number;
  dln_hmf_dsigma8?: number;
  dln_hmf_domega_m?: number;
}

export interface HaloxToolkitModalOptions {
  onPopOut?: () => void;
  onNotify?: (msg: string, sub?: string) => void;
  presetId?: string;
}

export const HALOX_DEFAULT_REQUEST: HaloxToolkitRequest = {
  preset_id: 'planck18_z0',
  omega_m: 0.3153,
  omega_b: 0.0493,
  h: 0.6736,
  sigma8: 0.8111,
  n_s: 0.9649,
  redshift: 0.0,
  log10_m_min: 10.0,
  log10_m_max: 15.5,
  mdef: '200m',
  hmf_model: 'tinker08',
  conc_model: 'diemer19',
  include_bao: true,
  n_mass_bins: 64,
};

export const HALOX_PRESET_MAP: Readonly<Record<string, HaloxToolkitRequest>> = {
  planck18_z0: { ...HALOX_DEFAULT_REQUEST },
  cluster_survey_z05: {
    ...HALOX_DEFAULT_REQUEST,
    preset_id: 'cluster_survey_z05',
    redshift: 0.5,
    log10_m_min: 12.5,
    log10_m_max: 15.5,
    mdef: '500c',
    hmf_model: 'tinker10',
    conc_model: 'diemer19',
  },
  highz_jwst_z6: {
    ...HALOX_DEFAULT_REQUEST,
    preset_id: 'highz_jwst_z6',
    redshift: 6.0,
    log10_m_min: 8.5,
    log10_m_max: 13.0,
    mdef: '200c',
    hmf_model: 'tinker08',
    conc_model: 'dutton14',
  },
  des_y3_low_s8: {
    ...HALOX_DEFAULT_REQUEST,
    preset_id: 'des_y3_low_s8',
    omega_m: 0.339,
    omega_b: 0.0486,
    h: 0.681,
    sigma8: 0.733,
    n_s: 0.965,
    redshift: 0.3,
    log10_m_min: 11.0,
    log10_m_max: 15.5,
    mdef: '200m',
    hmf_model: 'tinker10',
    conc_model: 'diemer19',
  },
};

export function buildHaloxCsv(
  result: HaloxToolkitResult,
  upstreamRows?: readonly HaloxUpstreamHmfRow[] | null,
): string {
  if (upstreamRows && upstreamRows.length > 0) {
    const header = [
      'log10_M_hinv_Msun',
      'sigma_M',
      'nu',
      'dn_dlnM_upstream_halox',
      'dn_dlog10M_mpc3',
      'bias_tinker10',
      'c_200',
      'dln_hmf_dsigma8',
      'dln_hmf_domega_m',
    ].join(',');
    const rows = upstreamRows.map((pt) => {
      const logM = pt.log10_mass ?? pt.log10_m_msun;
      const dndlnm = pt.dn_dlnm_h3_mpc3 ?? pt.dn_dlog10m_mpc3 / Math.LN10;
      return [
        logM.toFixed(4),
        pt.sigma_m.toExponential(5),
        (pt.nu ?? 1.686 / Math.max(pt.sigma_m, 1e-12)).toFixed(5),
        dndlnm.toExponential(6),
        pt.dn_dlog10m_mpc3.toExponential(6),
        pt.bias.toFixed(5),
        pt.c_200.toFixed(4),
        typeof pt.dln_hmf_dsigma8 === 'number' ? pt.dln_hmf_dsigma8.toFixed(5) : '',
        typeof pt.dln_hmf_domega_m === 'number' ? pt.dln_hmf_domega_m.toFixed(5) : '',
      ].join(',');
    });
    return `${header}\n${rows.join('\n')}\n`;
  }
  const header = [
    'log10_M_hinv_Msun',
    'R_L_Mpc_hinv',
    'sigma_M',
    'nu',
    'dn_dlnM_tinker08',
    'dn_dlnM_tinker10',
    'dn_dlnM_primary',
    'n_gt_M',
    'bias_tinker10',
    'c_diemer19',
    'c_dutton14',
    'dln_hmf_dsigma8',
    'dln_hmf_domega_m',
    'dln_bias_dsigma8',
    'dln_bias_domega_m',
  ].join(',');
  const rows = result.mass_points.map((pt) =>
    [
      pt.log10_mass.toFixed(4),
      pt.r_lagrangian_mpc_h.toExponential(5),
      pt.sigma_m.toExponential(5),
      pt.nu.toFixed(5),
      pt.dn_dlnm_tinker08.toExponential(6),
      pt.dn_dlnm_tinker10.toExponential(6),
      pt.dn_dlnm_primary.toExponential(6),
      pt.n_gt_m_primary.toExponential(6),
      pt.bias_tinker10.toFixed(5),
      pt.c_diemer19.toFixed(4),
      pt.c_dutton14.toFixed(4),
      pt.dln_hmf_dsigma8.toFixed(5),
      pt.dln_hmf_domega_m.toFixed(5),
      pt.dln_bias_dsigma8.toFixed(5),
      pt.dln_bias_domega_m.toFixed(5),
    ].join(','),
  );
  return `${header}\n${rows.join('\n')}\n`;
}

const MODAL_STYLE_ID = 'halox-toolkit-modal-styles';

function ensureHaloxStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(MODAL_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = MODAL_STYLE_ID;
  style.textContent = `
    .halox-overlay {
      position: fixed;
      inset: 0;
      z-index: var(--z-modal);
      display: none;
      align-items: center;
      justify-content: center;
      padding: 16px;
      background: rgba(5, 9, 20, 0.76);
      backdrop-filter: blur(8px);
    }
    .halox-overlay.open { display: flex; }
    .halox-dialog {
      width: min(1240px, 96vw);
      max-height: 92vh;
      display: flex;
      flex-direction: column;
      border-radius: 14px;
      overflow: hidden;
      background: var(--bg-panel, #0d1324);
      color: var(--text-primary, #eef3ff);
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.24));
      box-shadow: 0 24px 64px rgba(0, 0, 0, 0.48);
    }
    [data-theme="light"] .halox-dialog {
      background: #f8fafc;
      color: #0f172a;
      border-color: rgba(15, 23, 42, 0.16);
      box-shadow: 0 24px 56px rgba(15, 23, 42, 0.18);
    }
    .halox-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 14px 18px;
      border-bottom: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
    }
    .halox-title-block h2 {
      margin: 0;
      font-size: 1.05rem;
      font-weight: 700;
      letter-spacing: 0.01em;
    }
    .halox-subtitle {
      margin: 2px 0 0;
      font-size: 0.78rem;
      color: var(--text-secondary, #9fb0cc);
    }
    [data-theme="light"] .halox-subtitle { color: #334155; }
    .halox-header-actions {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .halox-badge {
      font-size: 0.74rem;
      padding: 4px 10px;
      border-radius: 999px;
      border: 1px solid rgba(56, 189, 248, 0.45);
      background: rgba(14, 165, 233, 0.14);
      color: #bae6fd;
      font-weight: 600;
    }
    [data-theme="light"] .halox-badge {
      background: #e0f2fe;
      color: #075985;
      border-color: #0284c7;
    }
    .halox-btn {
      appearance: none;
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.3));
      background: rgba(30, 41, 59, 0.72);
      color: #f1f5f9;
      border-radius: 8px;
      padding: 6px 11px;
      min-height: 24px;
      min-width: 24px;
      font-size: 0.78rem;
      font-weight: 600;
      cursor: pointer;
    }
    .halox-btn:hover { background: rgba(51, 65, 85, 0.9); }
    .halox-btn-primary {
      background: #0369a1;
      border-color: #38bdf8;
      color: #ffffff;
    }
    .halox-btn-primary:hover { background: #075985; }
    [data-theme="light"] .halox-btn {
      background: #ffffff;
      color: #0f172a;
      border-color: #cbd5e1;
    }
    [data-theme="light"] .halox-btn:hover { background: #e2e8f0; }
    [data-theme="light"] .halox-btn-primary {
      background: #0369a1;
      border-color: #0369a1;
      color: #ffffff;
    }
    [data-theme="light"] .halox-btn-primary:hover { background: #075985; }
    .halox-body {
      display: grid;
      grid-template-columns: 310px 1fr;
      gap: 14px;
      padding: 14px 18px 18px;
      overflow-y: auto;
      min-height: 0;
    }
    .halox-body.halox-body-lab {
      grid-template-columns: 1fr;
    }
    .halox-body.halox-body-lab .halox-controls {
      display: none;
    }
    .halox-dialog.halox-mode-lab #halox-bridge-badge,
    .halox-dialog.halox-mode-lab #halox-install-env-btn,
    .halox-dialog.halox-mode-lab #halox-run-upstream-btn {
      display: none !important;
    }
    .halox-tabs {
      display: flex;
      gap: 6px;
      flex-wrap: wrap;
      border-bottom: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
      padding-bottom: 8px;
    }
    .halox-tab {
      appearance: none;
      min-width: 24px;
      min-height: 24px;
      padding: 5px 11px;
      border-radius: 7px;
      border: 1px solid rgba(148, 163, 184, 0.24);
      background: transparent;
      color: #cbd5e1;
      font-size: 0.78rem;
      font-weight: 600;
      cursor: pointer;
    }
    .halox-tab[aria-selected="true"] {
      background: rgba(14, 165, 233, 0.2);
      border-color: #38bdf8;
      color: #f8fafc;
    }
    .halox-tab:focus-visible {
      outline: 2px solid #38bdf8;
      outline-offset: 2px;
    }
    [data-theme="light"] .halox-tab {
      color: #334155;
      border-color: #cbd5e1;
    }
    [data-theme="light"] .halox-tab[aria-selected="true"] {
      background: #e0f2fe;
      border-color: #0284c7;
      color: #0c4a6e;
    }
    .halox-panel-wrap {
      display: flex;
      flex-direction: column;
      gap: 12px;
      min-width: 0;
    }
    .halox-panel-wrap[hidden] {
      display: none;
    }
    @media (max-width: 920px) {
      .halox-body { grid-template-columns: 1fr; }
    }
    .halox-controls {
      display: flex;
      flex-direction: column;
      gap: 10px;
      padding: 12px;
      border-radius: 10px;
      background: rgba(15, 23, 42, 0.55);
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
    }
    [data-theme="light"] .halox-controls {
      background: #ffffff;
      border-color: #cbd5e1;
    }
    .halox-grid-2 {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 8px;
    }
    .halox-field {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .halox-field label {
      font-size: 0.74rem;
      font-weight: 600;
      color: var(--text-secondary, #cbd5e1);
    }
    [data-theme="light"] .halox-field label { color: #334155; }
    .halox-field input, .halox-field select {
      width: 100%;
      box-sizing: border-box;
      border-radius: 7px;
      border: 1px solid rgba(148, 163, 184, 0.32);
      background: rgba(15, 23, 42, 0.85);
      color: #f8fafc;
      padding: 6px 8px;
      font-size: 0.8rem;
    }
    [data-theme="light"] .halox-field input,
    [data-theme="light"] .halox-field select {
      background: #f8fafc;
      color: #0f172a;
      border-color: #94a3b8;
    }
    .halox-check-row {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 0.78rem;
      font-weight: 600;
    }
    .halox-main {
      display: flex;
      flex-direction: column;
      gap: 12px;
      min-width: 0;
    }
    .halox-kpis {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(135px, 1fr));
      gap: 8px;
    }
    .halox-kpi {
      padding: 8px 10px;
      border-radius: 9px;
      background: rgba(15, 23, 42, 0.62);
      border: 1px solid rgba(148, 163, 184, 0.2);
    }
    [data-theme="light"] .halox-kpi {
      background: #ffffff;
      border-color: #cbd5e1;
    }
    .halox-kpi-label {
      font-size: 0.7rem;
      color: var(--text-secondary, #9fb0cc);
      margin-bottom: 2px;
    }
    [data-theme="light"] .halox-kpi-label { color: #475569; }
    .halox-kpi-val {
      font-size: 0.94rem;
      font-weight: 700;
      font-variant-numeric: tabular-nums;
    }
    .halox-plots {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 10px;
    }
    @media (max-width: 720px) {
      .halox-plots { grid-template-columns: 1fr; }
    }
    .halox-plot-card {
      display: flex;
      flex-direction: column;
      border-radius: 10px;
      padding: 10px;
      background: rgba(10, 16, 32, 0.75);
      border: 1px solid rgba(148, 163, 184, 0.2);
    }
    .halox-plot-card.wide { grid-column: 1 / -1; }
    [data-theme="light"] .halox-plot-card {
      background: #ffffff;
      border-color: #cbd5e1;
    }
    .halox-plot-title {
      font-size: 0.78rem;
      font-weight: 700;
      margin: 0 0 6px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .halox-canvas-wrap {
      width: 100%;
      height: 220px;
      position: relative;
    }
    .halox-canvas-wrap canvas {
      width: 100%;
      height: 100%;
      display: block;
    }
    .halox-status-bar {
      font-size: 0.76rem;
      color: var(--text-secondary, #cbd5e1);
      padding: 6px 10px;
      border-radius: 8px;
      background: rgba(15, 23, 42, 0.5);
      border: 1px solid rgba(148, 163, 184, 0.18);
    }
    [data-theme="light"] .halox-status-bar {
      background: #f1f5f9;
      color: #1e293b;
      border-color: #cbd5e1;
    }
    .halox-export-row {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
    }
    @media (prefers-reduced-motion: reduce) {
      .halox-overlay, .halox-btn, .halox-tab { transition: none !important; animation: none !important; }
    }
  `;
  document.head.appendChild(style);
}

export class HaloxToolkitModal {
  public readonly el: HTMLDivElement;
  private focusTrap: ModalFocusTrap | null = null;
  private readonly root: HTMLDivElement;
  private readonly onPopOut?: () => void;
  private readonly onNotify?: (msg: string, sub?: string) => void;
  private req: HaloxToolkitRequest = { ...HALOX_DEFAULT_REQUEST };
  private result: HaloxToolkitResult | null = null;
  private bridgeStatus: HaloxBridgeStatus | null = null;
  private activeEngineMode: EngineProvenanceMode = 'analytical_preview';
  private envReady = false;
  private upstreamVersion: string | null = null;
  private upstreamResult: Record<string, unknown> | null = null;
  private uploadedDataset: UploadedToolkitDataset | null = null;
  private installBusy = false;
  private viewMode: 'hmf' | 'pk' = 'hmf';
  private activeTab: 'charts' | 'lab' = 'charts';
  private labView: LabView | null = null;
  private rovingTablistCleanups: Array<() => void> = [];
  private isOpen = false;
  private resizeObservers: ResizeObserver[] = [];
  private activeRequestToken = 0;
  private solverError: string | null = null;

  constructor(options: HaloxToolkitModalOptions = {}) {
    this.onPopOut = options.onPopOut;
    this.onNotify = options.onNotify;
    if (options.presetId && HALOX_PRESET_MAP[options.presetId]) {
      this.req = { ...HALOX_PRESET_MAP[options.presetId] };
    }
    ensureHaloxStyles();
    this.root = document.createElement('div');
    this.el = this.root;
    this.root.className = 'halox-overlay';
    this.root.setAttribute('role', 'dialog');
    this.root.setAttribute('aria-modal', 'true');
    this.root.setAttribute('aria-hidden', 'true');
    this.root.setAttribute('aria-label', 'halox Differentiable Halo Mass Function Toolkit');
    this.root.innerHTML = this.renderShell();
    document.body.appendChild(this.root);
    this.bindEvents();
  }

  private q<T extends HTMLElement>(selector: string): T | null {
    return this.root.querySelector<T>(selector);
  }

  private renderShell(): string {
    return `
      <div class="halox-dialog">
        <div class="halox-header">
          <div style="display:flex;align-items:center;gap:10px;min-width:0;"><span aria-hidden="true" style="flex-shrink:0;display:inline-flex;">${getToolkitGlassIcon('halox', 30)}</span><div class="halox-title-block">
            <h2>halox Differentiable Halo Mass Function &amp; Bias</h2>
            <p class="halox-subtitle">Tinker+08/10 HMF, linear bias b(M, z), Eisenstein-Hu P(k), Diemer-Joyce / Dutton-Maccio c(M, z), and analytic autodiff sensitivities</p>
          </div></div>
          <div class="halox-header-actions">
            <span class="halox-badge" id="halox-bridge-badge" data-tooltip="Analytical Preview active; probes managed jax env and halox package">Analytical Preview</span>
            <button type="button" class="halox-btn" id="halox-install-env-btn" data-cursor="pointer" style="display:none;" data-tooltip="Install managed jax environment with JAX and halox">Install Managed Env (jax)</button>
            <button type="button" class="halox-btn" id="halox-run-upstream-btn" data-cursor="pointer" style="display:none;" data-tooltip="Execute real upstream halox package in managed jax env">Run Upstream</button>
            <button type="button" class="halox-btn" id="halox-popout-btn" data-cursor="pointer" data-tooltip="Open halox in dedicated Studio workspace">Pop Out</button>
            <button type="button" class="halox-btn" id="halox-close-btn" data-cursor="pointer" data-tooltip="Close halox toolkit">Close</button>
          </div>
        </div>
        <div class="halox-body">
          <div class="halox-controls">
            <div class="halox-field">
              <label for="halox-preset">Cosmology Preset</label>
              <select id="halox-preset" data-cursor="pointer">
                <option value="planck18_z0">Planck 2018 (z = 0, Tinker+08)</option>
                <option value="cluster_survey_z05">SPT / eROSITA Clusters (z = 0.5, 500c)</option>
                <option value="highz_jwst_z6">High-z JWST Halos (z = 6.0, 200c)</option>
                <option value="des_y3_low_s8">DES Y3 Low-S8 (z = 0.3, Tinker+10)</option>
                <option value="custom" disabled hidden>Custom</option>
              </select>
            </div>
            <div class="halox-grid-2">
              <div class="halox-field">
                <label for="halox-omega-m">&Omega;<sub>m,0</sub></label>
                <input id="halox-omega-m" type="number" min="0.10" max="0.60" step="any" value="0.3153" />
              </div>
              <div class="halox-field">
                <label for="halox-omega-b">&Omega;<sub>b,0</sub></label>
                <input id="halox-omega-b" type="number" min="0.01" max="0.12" step="any" value="0.0493" />
              </div>
              <div class="halox-field">
                <label for="halox-h">Hubble h</label>
                <input id="halox-h" type="number" min="0.45" max="0.95" step="any" value="0.6736" />
              </div>
              <div class="halox-field">
                <label for="halox-sigma8">&sigma;<sub>8</sub></label>
                <input id="halox-sigma8" type="number" min="0.40" max="1.30" step="any" value="0.8111" />
              </div>
              <div class="halox-field">
                <label for="halox-ns">n<sub>s</sub></label>
                <input id="halox-ns" type="number" min="0.80" max="1.15" step="any" value="0.9649" />
              </div>
              <div class="halox-field">
                <label for="halox-z">Redshift z</label>
                <input id="halox-z" type="number" min="0.0" max="12.0" step="any" value="0.0" />
              </div>
            </div>
            <div class="halox-grid-2">
              <div class="halox-field">
                <label for="halox-mdef">Mass Definition</label>
                <select id="halox-mdef" data-cursor="pointer">
                  <option value="200m">200m (Mean)</option>
                  <option value="200c">200c (Critical)</option>
                  <option value="500c">500c (Cluster)</option>
                  <option value="vir">Virial (BN98)</option>
                </select>
              </div>
              <div class="halox-field">
                <label for="halox-hmf-model">HMF Formula</label>
                <select id="halox-hmf-model" data-cursor="pointer">
                  <option value="tinker08">Tinker+08</option>
                  <option value="tinker10">Tinker+10</option>
                </select>
              </div>
            </div>
            <div class="halox-field">
              <label for="halox-conc-model">Concentration c(M, z)</label>
              <select id="halox-conc-model" data-cursor="pointer">
                <option value="diemer19">Diemer &amp; Joyce (2019)</option>
                <option value="dutton14">Dutton &amp; Maccio (2014)</option>
              </select>
            </div>
            <div class="halox-grid-2">
              <div class="halox-field">
                <label for="halox-mmin">log<sub>10</sub> M<sub>min</sub></label>
                <input id="halox-mmin" type="number" min="8.0" max="15.0" step="any" value="10.0" />
              </div>
              <div class="halox-field">
                <label for="halox-mmax">log<sub>10</sub> M<sub>max</sub></label>
                <input id="halox-mmax" type="number" min="9.0" max="16.5" step="any" value="15.5" />
              </div>
            </div>
            <div class="halox-field">
              <label for="halox-nbins">Mass Bins (16 to 128)</label>
              <input id="halox-nbins" type="number" min="16" max="128" step="1" value="64" />
            </div>
            <label class="halox-check-row" data-cursor="pointer">
              <input id="halox-bao" type="checkbox" checked data-cursor="pointer" />
              Include Eisenstein-Hu BAO Wiggles
            </label>
            <div class="halox-field">
              <label for="halox-upload-input">User HMF / Power Spectrum Data</label>
              <input id="halox-upload-input" type="file" accept="${TOOLKIT_UPLOAD_ACCEPT}" style="display:none;" />
              <div style="display:flex;gap:6px;">
                <button type="button" class="halox-btn" id="halox-upload-btn" data-cursor="pointer" style="flex:1;" data-tooltip="Upload CSV, TSV, JSON, FITS, or HDF5 halo mass function or P(k) measurements">Upload CSV / FITS / JSON / HDF5</button>
                <button type="button" class="halox-btn" id="halox-upload-clear" data-cursor="pointer" style="display:none;" data-tooltip="Clear uploaded dataset">Clear</button>
              </div>
              <span id="halox-upload-status" style="font-size:0.72rem;color:var(--text-secondary, #cbd5e1);">No user dataset loaded</span>
            </div>
            <button type="button" class="halox-btn halox-btn-primary" id="halox-run-btn" data-cursor="pointer" data-tooltip="Compute HMF, bias, concentration, and autodiff sensitivities">Run</button>
            <div class="halox-export-row">
              <button type="button" class="halox-btn" id="halox-csv-btn" data-cursor="pointer" data-tooltip="Download mass table as CSV">CSV</button>
              <button type="button" class="halox-btn" id="halox-json-btn" data-cursor="pointer" data-tooltip="Download full JSON result">JSON</button>
              <button type="button" class="halox-btn" id="halox-py-btn" data-cursor="pointer" data-tooltip="Download reproducible JAX/halox Python script">Python</button>
              <button type="button" class="halox-btn" id="halox-bib-btn" data-cursor="pointer" data-tooltip="Download BibTeX citations">BibTeX</button>
            </div>
          </div>

          <div class="halox-main">
            <div class="halox-tabs" role="tablist" aria-label="halox views">
              <button type="button" id="halox-tab-charts" class="halox-tab" role="tab" tabindex="0" aria-selected="true" aria-controls="halox-panel-charts" data-halox-tab="charts" data-cursor="pointer">HMF &amp; Bias</button>
              <button type="button" id="halox-tab-lab" class="halox-tab" role="tab" tabindex="-1" aria-selected="false" aria-controls="halox-panel-lab" data-halox-tab="lab" data-cursor="pointer" data-tooltip="Runs halox on your halo catalog or cosmology parameters">Your data</button>
            </div>
            <div id="halox-panel-charts" class="halox-panel-wrap" role="tabpanel" aria-labelledby="halox-tab-charts">
            <div id="halox-kpis-skeleton" style="display:none;"></div>
            <div class="halox-kpis" id="halox-kpis">
              <div class="halox-kpi"><div class="halox-kpi-label">S<sub>8</sub> = &sigma;<sub>8</sub>(&Omega;<sub>m</sub>/0.3)<sup>1/2</sup></div><div class="halox-kpi-val" id="halox-kpi-s8">--</div></div>
              <div class="halox-kpi"><div class="halox-kpi-label">Growth D(z) / f(z)</div><div class="halox-kpi-val" id="halox-kpi-growth">--</div></div>
              <div class="halox-kpi"><div class="halox-kpi-label">log<sub>10</sub>(M<sub>*</sub> / h<sup>-1</sup>M<sub>&odot;</sub>)</div><div class="halox-kpi-val" id="halox-kpi-mstar">--</div></div>
              <div class="halox-kpi"><div class="halox-kpi-label">Bias b(10<sup>14</sup>)</div><div class="halox-kpi-val" id="halox-kpi-bias">--</div></div>
              <div class="halox-kpi"><div class="halox-kpi-label">&part;ln HMF / &part;&sigma;<sub>8</sub></div><div class="halox-kpi-val" id="halox-kpi-ds8">--</div></div>
              <div class="halox-kpi"><div class="halox-kpi-label">&part;ln HMF / &part;&Omega;<sub>m</sub></div><div class="halox-kpi-val" id="halox-kpi-dom">--</div></div>
            </div>

            <div class="halox-plots">
              <div class="halox-plot-card">
                <div class="halox-plot-title">
                  <span id="halox-left-title">Halo Mass Function dn/dlnM</span>
                  <button type="button" class="halox-btn" id="halox-toggle-pk-btn" data-cursor="pointer" aria-pressed="false" data-tooltip="Switch between Halo Mass Function and Linear Matter Power Spectrum P(k)">Show P(k)</button>
                </div>
                <div class="halox-canvas-wrap"><canvas role="img" id="halox-canvas-hmf" data-cursor="crosshair" aria-label="Halox halox diagnostic hmf plot"></canvas></div>
              </div>
              <div class="halox-plot-card">
                <div class="halox-plot-title"><span>Linear Halo Bias b(M, z) &amp; Concentration c(M, z)</span></div>
                <div class="halox-canvas-wrap"><canvas role="img" id="halox-canvas-bias" data-cursor="crosshair" aria-label="Halox halox diagnostic bias plot"></canvas></div>
              </div>
              <div class="halox-plot-card wide">
                <div class="halox-plot-title"><span>Analytic Autodiff Sensitivities: &part;ln(dn/dlnM) / &part;&sigma;<sub>8</sub> and &part;&Omega;<sub>m</sub></span></div>
                <div class="halox-canvas-wrap"><canvas role="img" id="halox-canvas-sens" data-cursor="crosshair" aria-label="Halox halox diagnostic sens plot"></canvas></div>
              </div>
            </div>

            <div class="halox-status-bar" id="halox-status" role="status" aria-live="polite">Ready. Native Rust forward-mode autodiff engine mirrors JAX halox sensitivities.</div>
            </div>
            <div id="halox-panel-lab" class="halox-panel-wrap" role="tabpanel" aria-labelledby="halox-tab-lab" hidden></div>
          </div>
        </div>
      </div>
    `;
  }

  private bindEvents(): void {
    this.q('#halox-close-btn')?.addEventListener('click', () => this.close());
    this.root.addEventListener('click', (e) => {
      if (e.target === this.root) this.close();
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-halox-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.haloxTab as 'charts' | 'lab' | undefined;
        if (tab) this.switchTab(tab);
      });
    });

    this.q('#halox-popout-btn')?.addEventListener('click', () => {
      this.onPopOut?.();
      this.close();
    });

    this.q('#halox-preset')?.addEventListener('change', (e) => {
      const id = (e.target as HTMLSelectElement).value;
      const preset = HALOX_PRESET_MAP[id];
      if (preset) {
        this.req = { ...preset };
        this.syncInputsFromRequest();
        void this.runSolver();
      }
    });

    const inputIds = [
      '#halox-omega-m',
      '#halox-omega-b',
      '#halox-h',
      '#halox-sigma8',
      '#halox-ns',
      '#halox-z',
      '#halox-mdef',
      '#halox-hmf-model',
      '#halox-conc-model',
      '#halox-mmin',
      '#halox-mmax',
      '#halox-nbins',
      '#halox-bao',
    ];
    for (const sel of inputIds) {
      this.q(sel)?.addEventListener('change', () => {
        this.setCustomPreset();
        this.readInputsIntoRequest();
      });
    }

    this.q('#halox-run-btn')?.addEventListener('click', () => {
      const err = this.readInputsIntoRequest();
      if (err) {
        this.showValidationError(err);
        return;
      }
      void this.runSolver();
    });

    this.q('#halox-install-env-btn')?.addEventListener('click', () => {
      void this.installManagedEnv();
    });

    this.q('#halox-run-upstream-btn')?.addEventListener('click', () => {
      const err = this.readInputsIntoRequest();
      if (err) {
        this.showValidationError(err);
        return;
      }
      void this.runUpstreamSolver();
    });

    const uploadInput = this.q<HTMLInputElement>('#halox-upload-input');
    this.q('#halox-upload-btn')?.addEventListener('click', () => {
      uploadInput?.click();
    });
    uploadInput?.addEventListener('change', () => {
      const file = uploadInput.files?.[0];
      if (file) void this.handleUploadedFile(file);
      uploadInput.value = '';
    });
    this.q('#halox-upload-clear')?.addEventListener('click', () => {
      this.uploadedDataset = null;
      this.syncUploadUi();
      this.renderPlots();
    });

    this.q('#halox-toggle-pk-btn')?.addEventListener('click', () => {
      this.viewMode = this.viewMode === 'hmf' ? 'pk' : 'hmf';
      const btn = this.q<HTMLButtonElement>('#halox-toggle-pk-btn');
      const title = this.q<HTMLElement>('#halox-left-title');
      if (btn) {
        btn.textContent = this.viewMode === 'hmf' ? 'Show P(k)' : 'Show HMF';
        btn.setAttribute('aria-pressed', String(this.viewMode === 'pk'));
      }
      if (title) {
        title.textContent =
          this.viewMode === 'hmf'
            ? 'Halo Mass Function dn/dlnM'
            : 'Eisenstein-Hu Linear Power Spectrum P(k, z)';
      }
      this.renderPlots();
    });

    this.q('#halox-csv-btn')?.addEventListener('click', () => {
      const upRows = this.getActiveUpstreamHmfRows();
      if (!this.result && !upRows) return;
      const fallbackResult: HaloxToolkitResult = this.result ?? {
        engine: 'halox',
        preset_id: this.req.preset_id,
        request: this.req,
        summary: {
          e_z: 1,
          omega_m_z: this.req.omega_m,
          growth_factor_d: 1,
          growth_rate_f: 0.5,
          rho_m0_h2_msun_mpc3: 0,
          delta_m_effective: 200,
          s8_parameter: this.req.sigma8 * Math.sqrt(this.req.omega_m / 0.3),
          m_star_log10: 12.5,
          n_gt_1e14_h3_mpc3: 0,
          bias_at_1e14: 1,
          c_at_1e14: 4,
          dln_hmf_dsigma8_at_1e14: 0,
          dln_hmf_domega_m_at_1e14: 0,
          sound_horizon_mpc_h: 100,
        },
        power_spectrum: [],
        mass_points: [],
        presets: [],
        run_halox_py: '',
        bibtex: '',
      };
      downloadTextFile(
        buildHaloxCsv(fallbackResult, upRows),
        `halox_${fallbackResult.preset_id}.csv`,
        'text/csv;charset=utf-8',
      );
    });
    this.q('#halox-json-btn')?.addEventListener('click', () => {
      if (!this.result) return;
      const prov = this.currentProvenance();
      exportToolkitJson(
        `halox_${this.result.preset_id}.json`,
        {
          toolkit: 'halox',
          engine_mode: prov.mode,
          engine_label: prov.badgeText,
          env_group: 'jax',
          upstream_version: this.upstreamVersion ?? this.bridgeStatus?.halox_version ?? null,
          uploaded_file: this.uploadedDataset?.filename ?? null,
          uploaded_rows: this.uploadedDataset?.rowCount ?? 0,
        },
        this.req,
        {
          analytical_preview: this.result,
          upstream: this.upstreamResult,
        },
      );
    });
    this.q('#halox-py-btn')?.addEventListener('click', () => {
      if (!this.result) return;
      const note = this.uploadedDataset
        ? `# Uploaded user dataset: ${this.uploadedDataset.summary}\n`
        : '';
      exportToolkitScript('run_halox.py', `${note}${this.result.run_halox_py}`);
    });
    this.q('#halox-bib-btn')?.addEventListener('click', () => {
      if (!this.result) return;
      downloadTextFile(this.result.bibtex, 'halox_citations.bib', 'application/x-bibtex;charset=utf-8');
    });

    for (const canvasId of ['#halox-canvas-hmf', '#halox-canvas-bias', '#halox-canvas-sens']) {
      const canvas = this.q<HTMLCanvasElement>(canvasId);
      if (canvas?.parentElement) {
        const obs = observeElementResize(canvas.parentElement, () => {
          if (this.isOpen && this.result) this.renderPlots();
        });
        if (obs) this.resizeObservers.push(obs);
      }
    }
  }

  private setCustomPreset(): void {
    const select = this.q<HTMLSelectElement>('#halox-preset');
    if (select) select.value = 'custom';
    this.req.preset_id = 'custom';
  }

  private parseStrictNum(id: string, label: string): { ok: true; value: number } | { ok: false; error: string } {
    const raw = this.q<HTMLInputElement>(id)?.value.trim() ?? '';
    if (!raw) {
      return { ok: false, error: `${label} cannot be blank` };
    }
    const n = Number(raw);
    if (!Number.isFinite(n)) {
      return { ok: false, error: `${label} must be a finite number` };
    }
    return { ok: true, value: n };
  }

  private readInputsIntoRequest(): string | null {
    const fields: Array<[string, string, (val: number) => void]> = [
      ['#halox-omega-m', 'Omega_m,0', (v) => { this.req.omega_m = v; }],
      ['#halox-omega-b', 'Omega_b,0', (v) => { this.req.omega_b = v; }],
      ['#halox-h', 'Hubble h', (v) => { this.req.h = v; }],
      ['#halox-sigma8', 'sigma8', (v) => { this.req.sigma8 = v; }],
      ['#halox-ns', 'n_s', (v) => { this.req.n_s = v; }],
      ['#halox-z', 'Redshift z', (v) => { this.req.redshift = v; }],
      ['#halox-mmin', 'log10 M_min', (v) => { this.req.log10_m_min = v; }],
      ['#halox-mmax', 'log10 M_max', (v) => { this.req.log10_m_max = v; }],
      ['#halox-nbins', 'Mass Bins', (v) => { this.req.n_mass_bins = Math.round(v); }],
    ];
    let firstErr: string | null = null;
    for (const [sel, label, apply] of fields) {
      const parsed = this.parseStrictNum(sel, label);
      if (parsed.ok) {
        apply(parsed.value);
      } else if (!firstErr) {
        firstErr = parsed.error;
      }
    }
    this.req.preset_id = this.q<HTMLSelectElement>('#halox-preset')?.value || 'custom';
    this.req.mdef = (this.q<HTMLSelectElement>('#halox-mdef')?.value as HaloxMassDef) || '200m';
    this.req.hmf_model = (this.q<HTMLSelectElement>('#halox-hmf-model')?.value as HaloxHmfModel) || 'tinker08';
    this.req.conc_model = (this.q<HTMLSelectElement>('#halox-conc-model')?.value as HaloxConcModel) || 'diemer19';
    this.req.include_bao = this.q<HTMLInputElement>('#halox-bao')?.checked ?? true;
    return firstErr;
  }

  private showValidationError(message: string): void {
    const statusEl = this.q<HTMLElement>('#halox-status');
    if (statusEl) {
      statusEl.textContent = `Validation error: ${message}`;
    }
  }

  private clearPlotsAndKpis(): void {
    for (const id of [
      '#halox-kpi-s8',
      '#halox-kpi-growth',
      '#halox-kpi-mstar',
      '#halox-kpi-bias',
      '#halox-kpi-ds8',
      '#halox-kpi-dom',
    ]) {
      const el = this.q<HTMLElement>(id);
      if (el) el.textContent = '--';
    }
    for (const canvasId of ['#halox-canvas-hmf', '#halox-canvas-bias', '#halox-canvas-sens']) {
      const canvas = this.q<HTMLCanvasElement>(canvasId);
      if (!canvas) continue;
      const prep = prepareHiDpiCanvas(canvas);
      if (prep) {
        prep.ctx.fillStyle = this.getThemeColors().bg;
        prep.ctx.fillRect(0, 0, prep.w, prep.h);
      }
    }
  }

  private syncInputsFromRequest(): void {
    const setVal = (id: string, val: string) => {
      const el = this.q<HTMLInputElement | HTMLSelectElement>(id);
      if (el) el.value = val;
    };
    setVal('#halox-preset', this.req.preset_id);
    setVal('#halox-omega-m', String(this.req.omega_m));
    setVal('#halox-omega-b', String(this.req.omega_b));
    setVal('#halox-h', String(this.req.h));
    setVal('#halox-sigma8', String(this.req.sigma8));
    setVal('#halox-ns', String(this.req.n_s));
    setVal('#halox-z', String(this.req.redshift));
    setVal('#halox-mdef', this.req.mdef);
    setVal('#halox-hmf-model', this.req.hmf_model);
    setVal('#halox-conc-model', this.req.conc_model);
    setVal('#halox-mmin', String(this.req.log10_m_min));
    setVal('#halox-mmax', String(this.req.log10_m_max));
    setVal('#halox-nbins', String(this.req.n_mass_bins));
    const bao = this.q<HTMLInputElement>('#halox-bao');
    if (bao) bao.checked = this.req.include_bao;
  }

  public async open(opts?: { presetId?: string }): Promise<void> {
    if (opts?.presetId && HALOX_PRESET_MAP[opts.presetId]) {
      this.req = { ...HALOX_PRESET_MAP[opts.presetId] };
      this.upstreamResult = null;
      this.activeEngineMode = 'analytical_preview';
    }
    this.isOpen = true;
    this.root.classList.add('open');
    this.root.setAttribute('aria-hidden', 'false');
    this.syncInputsFromRequest();
    (this.focusTrap ??= new ModalFocusTrap(this.el, { onEscape: () => this.close() })).activate();
    this.bindRovingTablists();
    if (this.activeTab === 'lab') {
      this.switchTab('lab');
      this.q<HTMLButtonElement>('#halox-tab-lab')?.focus();
    } else {
      this.q<HTMLButtonElement>('#halox-close-btn')?.focus();
    }
    void this.fetchBridgeStatus();
    await this.runSolver();
  }

  private bindRovingTablists(): void {
    this.unbindRovingTablists();
    this.rovingTablistCleanups = Array.from(
      this.root.querySelectorAll<HTMLElement>('[role="tablist"]'),
    ).map((tl) => {
      const tabs = Array.from(tl.querySelectorAll<HTMLButtonElement>('[data-halox-tab]'));
      syncRovingTablistState(tabs, (b) => b.dataset.haloxTab === this.activeTab);
      return bindRovingTablist(tl);
    });
  }

  private unbindRovingTablists(): void {
    for (const fn of this.rovingTablistCleanups) fn();
    this.rovingTablistCleanups = [];
  }

  private ensureLabViewMounted(): void {
    const host = this.q<HTMLElement>('#halox-panel-lab');
    if (!host) return;
    if (!this.labView) {
      this.labView = new LabView('halox', {
        onNotify: this.onNotify,
        onOpenBuiltin: () => this.switchTab('charts'),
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

  private switchTab(tab: 'charts' | 'lab'): void {
    this.activeTab = tab;
    const tabs = Array.from(this.root.querySelectorAll<HTMLButtonElement>('[data-halox-tab]'));
    syncRovingTablistState(tabs, (b) => b.dataset.haloxTab === tab);
    const isLab = tab === 'lab';
    this.q('.halox-body')?.classList.toggle('halox-body-lab', isLab);
    this.q('.halox-dialog')?.classList.toggle('halox-mode-lab', isLab);
    const chartsPanel = this.q<HTMLElement>('#halox-panel-charts');
    const labPanel = this.q<HTMLElement>('#halox-panel-lab');
    if (chartsPanel) chartsPanel.hidden = isLab;
    if (labPanel) labPanel.hidden = !isLab;
    if (isLab) {
      this.ensureLabViewMounted();
      return;
    }
    this.renderPlots();
  }

  private destroyed = false;
  private statusAbortController: AbortController | null = null;
  private runAbortController: AbortController | null = null;

  private abortPendingRequests(): void {
    this.activeRequestToken += 1;
    this.statusAbortController?.abort();
    this.statusAbortController = null;
    this.runAbortController?.abort();
    this.runAbortController = null;
  }

  public close(opts?: { silent?: boolean }): void {
    this.unbindRovingTablists();
    this.disposeLabView();
    this.abortPendingRequests();
    this.isOpen = false;
    this.root.classList.remove('open');
    this.root.setAttribute('aria-hidden', 'true');
    this.focusTrap?.deactivate({ restoreFocus: !opts?.silent });
  }

  public isModalOpen(): boolean {
    return this.isOpen;
  }

  public destroy(): void {
    this.destroyed = true;
    this.unbindRovingTablists();
    this.disposeLabView();
    this.abortPendingRequests();
    this.focusTrap?.destroy();
    this.focusTrap = null;
    for (const obs of this.resizeObservers) obs.disconnect();
    this.resizeObservers = [];
    this.root.remove();
  }

  private currentProvenance() {
    const installed = Boolean(this.bridgeStatus?.halox_available || this.envReady);
    return formatEngineProvenance({
      toolkitName: 'halox',
      packageLabel: 'halox',
      envGroup: 'jax',
      activeMode: this.activeEngineMode,
      upstreamInstalled: installed,
      upstreamVersion: this.upstreamVersion ?? this.bridgeStatus?.halox_version ?? null,
      upstreamPrefix: 'Real Upstream',
    });
  }

  private renderBridgeBadge(): void {
    const prov = this.currentProvenance();
    const badge = this.q<HTMLElement>('#halox-bridge-badge');
    const installBtn = this.q<HTMLButtonElement>('#halox-install-env-btn');
    const upstreamBtn = this.q<HTMLButtonElement>('#halox-run-upstream-btn');
    if (badge) {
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
    const statusEl = this.q<HTMLElement>('#halox-upload-status');
    const barEl = this.q<HTMLElement>('#halox-status');
    try {
      const ds = await parseUploadedToolkitFile(file);
      this.uploadedDataset = ds;
      this.syncUploadUi();
      if (ds.format === 'hdf5' && ds.rows.length === 0) {
        const msg = `${ds.summary} (HDF5 metadata verified; client-side overlay requires CSV, TSV, JSON, or FITS table rows)`;
        if (barEl) barEl.textContent = msg;
      } else if (barEl) {
        barEl.textContent = `Loaded ${ds.summary}`;
      }
      this.renderPlots();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (statusEl) statusEl.textContent = `Upload error: ${msg}`;
    }
  }

  private syncUploadUi(): void {
    const st = this.q<HTMLElement>('#halox-upload-status');
    const clr = this.q<HTMLButtonElement>('#halox-upload-clear');
    if (st) {
      if (!this.uploadedDataset) {
        st.textContent = 'No user dataset loaded';
      } else if (this.uploadedDataset.format === 'hdf5' && this.uploadedDataset.rows.length === 0) {
        st.textContent = `${this.uploadedDataset.summary} (metadata only; upload CSV/JSON/FITS for curve overlay)`;
      } else {
        st.textContent = this.uploadedDataset.summary;
      }
    }
    if (clr) clr.style.display = this.uploadedDataset ? 'inline-block' : 'none';
  }

  private async installManagedEnv(): Promise<void> {
    if (this.installBusy) return;
    this.installBusy = true;
    const btn = this.q<HTMLButtonElement>('#halox-install-env-btn');
    const statusEl = this.q<HTMLElement>('#halox-status');
    if (btn) btn.disabled = true;
    const res = await triggerToolkitEnvInstall({
      envGroup: 'jax',
      onProgress: (txt) => {
        if (statusEl) statusEl.textContent = `Installing jax env: ${txt.slice(0, 80)}`;
      },
    });
    this.installBusy = false;
    if (btn) btn.disabled = false;
    if (res.ok) {
      if (statusEl) statusEl.textContent = 'Managed jax environment installed. Probing halox...';
      await this.fetchBridgeStatus(true);
    } else {
      if (statusEl) statusEl.textContent = `Managed env install failed: ${res.error ?? 'Unknown error'}`;
      this.renderBridgeBadge();
    }
  }

  private getActiveUpstreamHmfRows(): HaloxUpstreamHmfRow[] | null {
    if (this.activeEngineMode !== 'upstream' || !this.upstreamResult) return null;
    const raw = this.upstreamResult.hmf;
    if (!Array.isArray(raw) || raw.length === 0) return null;
    return raw as HaloxUpstreamHmfRow[];
  }

  private async runUpstreamSolver(): Promise<void> {
    const statusEl = this.q<HTMLElement>('#halox-status');
    if (statusEl) statusEl.textContent = 'Running real upstream halox HMF solver in managed jax env...';
    try {
      const resp = await fetch(`${API_BASE}/api/upstream-dynamics/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          engine: 'halox',
          workflow: 'hmf',
          cosmology: {
            z: this.req.redshift,
            log10_m_min: this.req.log10_m_min,
            log10_m_max: this.req.log10_m_max,
            n_mass_bins: this.req.n_mass_bins,
            hmf_model: this.req.hmf_model,
            mdef: this.req.mdef,
            omega_m: this.req.omega_m,
            omega_b: this.req.omega_b,
            h: this.req.h,
            sigma8: this.req.sigma8,
            n_s: this.req.n_s,
            conc_model: this.req.conc_model,
            include_bao: this.req.include_bao,
            mass_unit: 'msun_h',
          },
        }),
      });
      const data = (await resp.json()) as {
        engine_mode?: string;
        upstream_version?: string | null;
        package_versions?: Record<string, string | null>;
        fallback_reason?: string | null;
        hmf?: HaloxUpstreamHmfRow[];
        hmf_rows?: HaloxUpstreamHmfRow[];
        error?: string;
      };
      const rowsArr = Array.isArray(data.hmf)
        ? data.hmf
        : Array.isArray(data.hmf_rows)
          ? data.hmf_rows
          : [];
      if (resp.ok && data.engine_mode === 'upstream') {
        this.upstreamResult = data as Record<string, unknown>;
        this.activeEngineMode = 'upstream';
        this.upstreamVersion =
          data.upstream_version ?? data.package_versions?.halox ?? this.bridgeStatus?.halox_version ?? null;
        this.renderBridgeBadge();
        this.updateKpis();
        this.renderPlots();
        if (statusEl) {
          statusEl.textContent = `Upstream halox ${this.upstreamVersion ?? ''} executed (${rowsArr.length} HMF mass bins)`.replace(/\s+/g, ' ').trim();
        }
      } else {
        this.upstreamResult = null;
        this.activeEngineMode = 'analytical_preview';
        this.renderBridgeBadge();
        this.updateKpis();
        this.renderPlots();
        if (statusEl) {
          statusEl.textContent =
            data.fallback_reason ?? data.error ?? 'Upstream halox unavailable; Analytical Preview active';
        }
      }
    } catch (err) {
      this.upstreamResult = null;
      this.activeEngineMode = 'analytical_preview';
      this.renderBridgeBadge();
      this.updateKpis();
      this.renderPlots();
      if (statusEl) {
        statusEl.textContent = `Upstream halox error: ${err instanceof Error ? err.message : String(err)}`;
      }
    }
  }

  private async fetchBridgeStatus(refresh = false): Promise<void> {
    if (this.destroyed) return;
    this.statusAbortController?.abort();
    const controller = new AbortController();
    this.statusAbortController = controller;
    try {
      const statusUrl = refresh
        ? `${API_BASE}/api/toolkits/halox/status?refresh=1`
        : `${API_BASE}/api/toolkits/halox/status`;
      const [resp, envReady] = await Promise.all([
        fetch(statusUrl, { signal: controller.signal }),
        probeToolkitEnvReady('jax', { signal: controller.signal }),
      ]);
      if (this.destroyed || controller.signal.aborted) return;
      this.envReady = envReady;
      if (resp.ok) {
        this.bridgeStatus = (await resp.json()) as HaloxBridgeStatus;
      }
      this.renderBridgeBadge();
    } catch {
      this.renderBridgeBadge();
    } finally {
      if (this.statusAbortController === controller) {
        this.statusAbortController = null;
      }
    }
  }

  private renderColdSkeletons(): void {
    if (this.solverError) return;
    const skel = this.q<HTMLElement>('#halox-kpis-skeleton');
    const kpis = this.q<HTMLElement>('#halox-kpis');
    if (skel) {
      skel.innerHTML = renderSkeletonCardStack({
        label: 'Solving halox halo mass function and bias metrics',
        cards: [
          { titleWidth: 44, lineWidths: [78, 56], compact: true },
          { titleWidth: 38, lineWidths: [72, 52], compact: true },
        ],
      });
      skel.style.display = 'block';
    }
    if (kpis) kpis.style.display = 'none';
  }

  private clearColdSkeletons(): void {
    const skel = this.q<HTMLElement>('#halox-kpis-skeleton');
    const kpis = this.q<HTMLElement>('#halox-kpis');
    if (skel) {
      skel.innerHTML = '';
      skel.style.display = 'none';
    }
    if (kpis) kpis.style.display = '';
  }

  private clearColdSkeletonsOnError(): void {
    this.clearColdSkeletons();
  }

  private async runSolver(): Promise<void> {
    if (this.destroyed) return;
    this.runAbortController?.abort();
    const controller = new AbortController();
    this.runAbortController = controller;
    const token = ++this.activeRequestToken;
    this.solverError = null;
    if (!this.result && !this.getActiveUpstreamHmfRows()) {
      this.renderColdSkeletons();
    }
    const statusEl = this.q<HTMLElement>('#halox-status');
    if (statusEl) statusEl.textContent = 'Computing differentiable HMF, bias, concentration, and sensitivities...';

    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/halox/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(this.req),
        signal: controller.signal,
      });
      if (this.destroyed || controller.signal.aborted || token !== this.activeRequestToken) return;
      const data = await resp.json();
      if (this.destroyed || controller.signal.aborted || token !== this.activeRequestToken) return;
      if (!resp.ok) {
        this.result = null;
        this.upstreamResult = null;
        this.activeEngineMode = 'analytical_preview';
        this.solverError = String(data?.error ?? resp.statusText);
        this.clearColdSkeletonsOnError();
        this.renderBridgeBadge();
        this.clearPlotsAndKpis();
        if (statusEl) statusEl.textContent = `Validation error: ${this.solverError}`;
        return;
      }
      this.solverError = null;
      this.clearColdSkeletons();
      this.upstreamResult = null;
      this.result = data as HaloxToolkitResult;
      this.activeEngineMode = engineModeOf(data);
      this.renderBridgeBadge();
      this.updateKpis();
      this.renderPlots();
      if (statusEl) {
        const s = this.result.summary;
        statusEl.textContent = `Solved ${this.result.mass_points.length} mass bins (${this.result.request.hmf_model}, ${this.result.request.mdef}, z = ${this.result.request.redshift.toFixed(2)})\u2003r_s = ${s.sound_horizon_mpc_h.toFixed(1)} h\u207b\u00b9 Mpc\u2003n(>10\u00b9\u2074) = ${formatSciUnicode(s.n_gt_1e14_h3_mpc3)} h\u00b3 Mpc\u207b\u00b3`;
      }
    } catch (err) {
      if (this.destroyed || controller.signal.aborted || token !== this.activeRequestToken) return;
      this.solverError = err instanceof Error ? err.message : String(err);
      this.clearColdSkeletonsOnError();
      if (statusEl) statusEl.textContent = `Network error running halox solver: ${this.solverError}`;
    } finally {
      if (this.runAbortController === controller) {
        this.runAbortController = null;
      }
    }
  }

  private updateKpis(): void {
    const upRows = this.getActiveUpstreamHmfRows();
    if (!this.result && !upRows) return;
    const set = (id: string, text: string) => {
      const el = this.q<HTMLElement>(id);
      if (el) el.textContent = text;
    };
    if (upRows && upRows.length > 0) {
      const s8 = this.req.sigma8 * Math.sqrt(this.req.omega_m / 0.3);
      set('#halox-kpi-s8', s8.toFixed(4));
      if (this.result) {
        const s = this.result.summary;
        set('#halox-kpi-growth', `${s.growth_factor_d.toFixed(3)} / ${s.growth_rate_f.toFixed(3)}`);
      }
      let bestMstar = upRows[0].log10_mass ?? upRows[0].log10_m_msun;
      let bestNuErr = Infinity;
      let nearest14 = upRows[0];
      let best14Dist = Infinity;
      for (const r of upRows) {
        const lm = r.log10_mass ?? r.log10_m_msun;
        const nu = r.nu ?? 1.686 / Math.max(r.sigma_m, 1e-12);
        const nuErr = Math.abs(nu - 1.0);
        if (nuErr < bestNuErr) {
          bestNuErr = nuErr;
          bestMstar = lm;
        }
        const d14 = Math.abs(lm - 14.0);
        if (d14 < best14Dist) {
          best14Dist = d14;
          nearest14 = r;
        }
      }
      set('#halox-kpi-mstar', (this.result && bestNuErr > 0.15 ? this.result.summary.m_star_log10 : bestMstar).toFixed(2));
      set('#halox-kpi-bias', nearest14.bias.toFixed(2));
      const ds8 = nearest14.dln_hmf_dsigma8 ?? this.result?.summary.dln_hmf_dsigma8_at_1e14 ?? 0;
      const dom = nearest14.dln_hmf_domega_m ?? this.result?.summary.dln_hmf_domega_m_at_1e14 ?? 0;
      set('#halox-kpi-ds8', `${ds8 >= 0 ? '+' : ''}${ds8.toFixed(2)}`);
      set('#halox-kpi-dom', `${dom >= 0 ? '+' : ''}${dom.toFixed(2)}`);
      return;
    }
    if (!this.result) return;
    const s = this.result.summary;
    set('#halox-kpi-s8', s.s8_parameter.toFixed(4));
    set('#halox-kpi-growth', `${s.growth_factor_d.toFixed(3)} / ${s.growth_rate_f.toFixed(3)}`);
    set('#halox-kpi-mstar', s.m_star_log10.toFixed(2));
    set('#halox-kpi-bias', s.bias_at_1e14.toFixed(2));
    set('#halox-kpi-ds8', `${s.dln_hmf_dsigma8_at_1e14 >= 0 ? '+' : ''}${s.dln_hmf_dsigma8_at_1e14.toFixed(2)}`);
    set('#halox-kpi-dom', `${s.dln_hmf_domega_m_at_1e14 >= 0 ? '+' : ''}${s.dln_hmf_domega_m_at_1e14.toFixed(2)}`);
  }

  private getThemeColors() {
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    return {
      bg: isLight ? '#ffffff' : '#090f1f',
      grid: isLight ? 'rgba(15, 23, 42, 0.12)' : 'rgba(148, 163, 184, 0.16)',
      axis: isLight ? '#334155' : '#94a3b8',
      text: isLight ? '#0f172a' : '#e2e8f0',
      cPrimary: isLight ? '#0369a1' : '#38bdf8',
      cSecondary: isLight ? '#7c3aed' : '#a78bfa',
      cAccent: isLight ? '#047857' : '#34d399',
      cWarn: isLight ? '#b45309' : '#fbbf24',
    };
  }

  private renderPlots(): void {
    if (this.activeTab === 'lab') return;
    const upRows = this.getActiveUpstreamHmfRows();
    if (!this.result && !upRows) return;
    this.renderHmfOrPkPlot();
    this.renderBiasAndConcPlot();
    this.renderSensitivitiesPlot();
  }

  private drawSeries(
    ctx: CanvasRenderingContext2D,
    xs: number[],
    ys: number[],
    xMin: number,
    xMax: number,
    yMin: number,
    yMax: number,
    padL: number,
    padT: number,
    plotW: number,
    plotH: number,
    color: string,
    dashed = false,
  ): void {
    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, plotW, plotH);
    ctx.clip();
    ctx.strokeStyle = color;
    ctx.lineWidth = dashed ? 1.6 : 2.2;
    if (dashed) ctx.setLineDash([5, 4]);
    ctx.beginPath();
    let started = false;
    for (let i = 0; i < xs.length; i++) {
      const xv = xs[i];
      const yv = ys[i];
      if (!Number.isFinite(xv) || !Number.isFinite(yv)) continue;
      const px = padL + ((xv - xMin) / Math.max(1e-9, xMax - xMin)) * plotW;
      const py = padT + (1 - (yv - yMin) / Math.max(1e-9, yMax - yMin)) * plotH;
      if (!started) {
        ctx.moveTo(px, py);
        started = true;
      } else {
        ctx.lineTo(px, py);
      }
    }
    ctx.stroke();
    ctx.restore();
  }

  private renderFrame(
    canvas: HTMLCanvasElement,
    xMin: number,
    xMax: number,
    yMin: number,
    yMax: number,
    xLabel: string,
    yLabel: string,
  ): { ctx: CanvasRenderingContext2D; padL: number; padT: number; plotW: number; plotH: number } | null {
    const prep = prepareHiDpiCanvas(canvas);
    if (!prep) return null;
    const { ctx, w, h } = prep;
    const th = this.getThemeColors();
    const padL = 54;
    const padR = 16;
    const padT = 16;
    const padB = 34;
    const plotW = Math.max(40, w - padL - padR);
    const plotH = Math.max(40, h - padT - padB);

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    ctx.font = `11px ${UI_SANS}`;
    ctx.fillStyle = th.axis;

    for (let i = 0; i <= 4; i++) {
      const fx = i / 4;
      const px = padL + fx * plotW;
      ctx.beginPath();
      ctx.moveTo(px, padT);
      ctx.lineTo(px, padT + plotH);
      ctx.stroke();
      const xv = xMin + fx * (xMax - xMin);
      ctx.textAlign = 'center';
      ctx.fillText(xv.toFixed(1), px, padT + plotH + 14);

      const fy = i / 4;
      const py = padT + (1 - fy) * plotH;
      ctx.beginPath();
      ctx.moveTo(padL, py);
      ctx.lineTo(padL + plotW, py);
      ctx.stroke();
      const yv = yMin + fy * (yMax - yMin);
      ctx.textAlign = 'right';
      ctx.fillText(yv.toFixed(1), padL - 6, py + 4);
    }

    ctx.strokeStyle = th.axis;
    ctx.strokeRect(padL, padT, plotW, plotH);

    ctx.fillStyle = th.text;
    ctx.textAlign = 'center';
    ctx.fillText(xLabel, padL + plotW / 2, h - 5);

    ctx.save();
    ctx.translate(13, padT + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText(yLabel, 0, 0);
    ctx.restore();

    return { ctx, padL, padT, plotW, plotH };
  }

  private renderHmfOrPkPlot(): void {
    const canvas = this.q<HTMLCanvasElement>('#halox-canvas-hmf');
    if (!canvas || !this.result) return;
    const th = this.getThemeColors();

    if (this.viewMode === 'pk') {
      const pk = this.result.power_spectrum;
      const xs = pk.map((p) => p.log10_k);
      const yBao = pk.map((p) => p.log10_pk_z);
      const yNw = pk.map((p) => Math.log10(Math.max(p.pk_no_wiggle_z, 1e-30)));
      const xMin = xs[0] ?? -3;
      const xMax = xs[xs.length - 1] ?? 1;
      const yMin = Math.min(...yBao, ...yNw) - 0.3;
      const yMax = Math.max(...yBao, ...yNw) + 0.3;
      const f = this.renderFrame(
        canvas,
        xMin,
        xMax,
        yMin,
        yMax,
        'log\u2081\u2080(k / h Mpc\u207b\u00b9)',
        'log\u2081\u2080 P(k, z)',
      );
      if (!f) return;
      this.drawSeries(f.ctx, xs, yNw, xMin, xMax, yMin, yMax, f.padL, f.padT, f.plotW, f.plotH, th.cSecondary, true);
      this.drawSeries(f.ctx, xs, yBao, xMin, xMax, yMin, yMax, f.padL, f.padT, f.plotW, f.plotH, th.cPrimary, false);
      this.drawUploadedOverlay(f, ['log10_k', 'k_h_mpc', 'k'], ['log10_pk_z', 'log10_pk', 'pk_z', 'pk'], xMin, xMax, yMin, yMax, th.cWarn, true);
      f.ctx.fillStyle = th.text;
      f.ctx.textAlign = 'right';
      f.ctx.fillText('EH98 BAO (solid) / No-wiggle (dashed)', f.padL + f.plotW - 6, f.padT + 14);
      return;
    }

    const upRows = this.getActiveUpstreamHmfRows();
    if (!this.result && !upRows) return;
    const pts = this.result?.mass_points ?? [];
    const xs = pts.length ? pts.map((p) => p.log10_mass) : upRows!.map((r) => r.log10_mass ?? r.log10_m_msun);
    const y08 = pts.map((p) => Math.log10(Math.max(p.dn_dlnm_tinker08, 1e-18)));
    const y10 = pts.map((p) => Math.log10(Math.max(p.dn_dlnm_tinker10, 1e-18)));
    const xsUp = upRows ? upRows.map((r) => r.log10_mass ?? r.log10_m_msun) : [];
    const yUp = upRows
      ? upRows.map((r) => Math.log10(Math.max(r.dn_dlnm_h3_mpc3 ?? r.dn_dlog10m_mpc3 / Math.LN10, 1e-18)))
      : [];
    const xMin = xs[0] ?? xsUp[0] ?? 10;
    const xMax = xs[xs.length - 1] ?? xsUp[xsUp.length - 1] ?? 15.5;
    const finiteY = [...y08, ...y10, ...yUp].filter((v) => v > -17);
    const yMin = finiteY.length ? Math.max(-12, Math.min(...finiteY) - 0.5) : -12;
    const yMax = finiteY.length ? Math.max(...finiteY) + 0.5 : 1;
    const f = this.renderFrame(
      canvas,
      xMin,
      xMax,
      yMin,
      yMax,
      'log\u2081\u2080(M / h\u207b\u00b9 M\u2609)',
      'log\u2081\u2080(dn/dlnM)',
    );
    if (!f) return;
    if (upRows && yUp.length > 0) {
      if (y08.length > 0) {
        this.drawSeries(f.ctx, xs, y08, xMin, xMax, yMin, yMax, f.padL, f.padT, f.plotW, f.plotH, th.cSecondary, true);
      }
      this.drawSeries(f.ctx, xsUp, yUp, xMin, xMax, yMin, yMax, f.padL, f.padT, f.plotW, f.plotH, th.cPrimary, false);
    } else {
      this.drawSeries(f.ctx, xs, y08, xMin, xMax, yMin, yMax, f.padL, f.padT, f.plotW, f.plotH, th.cPrimary, false);
      this.drawSeries(f.ctx, xs, y10, xMin, xMax, yMin, yMax, f.padL, f.padT, f.plotW, f.plotH, th.cSecondary, true);
    }
    this.drawUploadedOverlay(f, ['log10_mass', 'log10_m', 'log_m', 'mass'], ['log10_dn_dlnm_primary', 'dn_dlnm', 'hmf', 'dn_dlog10m'], xMin, xMax, yMin, yMax, th.cWarn, true);
    f.ctx.fillStyle = th.text;
    f.ctx.textAlign = 'right';
    f.ctx.fillText(
      upRows ? 'Upstream halox (solid) / Preview (dashed)' : 'Tinker+08 (solid) / Tinker+10 (dashed)',
      f.padL + f.plotW - 6,
      f.padT + 14,
    );
  }

  private drawUploadedOverlay(
    f: { ctx: CanvasRenderingContext2D; padL: number; padT: number; plotW: number; plotH: number },
    xCandidates: readonly string[],
    yCandidates: readonly string[],
    xMin: number,
    xMax: number,
    yMin: number,
    yMax: number,
    color: string,
    takeLogIfPositive = false,
  ): void {
    if (!this.uploadedDataset || this.uploadedDataset.rows.length === 0) return;
    const pairs = extractNumericPairs(this.uploadedDataset, xCandidates, yCandidates);
    if (!pairs) return;
    f.ctx.save();
    f.ctx.beginPath();
    f.ctx.rect(f.padL, f.padT, f.plotW, f.plotH);
    f.ctx.clip();
    f.ctx.fillStyle = color;
    for (let i = 0; i < pairs.xs.length; i += 1) {
      let xv = pairs.xs[i];
      let yv = pairs.ys[i];
      if (takeLogIfPositive && !pairs.xCol.toLowerCase().includes('log') && xv > 0) {
        xv = Math.log10(xv);
      }
      if (takeLogIfPositive && !pairs.yCol.toLowerCase().includes('log') && yv > 0) {
        yv = Math.log10(yv);
      }
      if (xv < xMin || xv > xMax || yv < yMin || yv > yMax) continue;
      const px = f.padL + ((xv - xMin) / Math.max(1e-9, xMax - xMin)) * f.plotW;
      const py = f.padT + (1 - (yv - yMin) / Math.max(1e-9, yMax - yMin)) * f.plotH;
      f.ctx.beginPath();
      f.ctx.arc(px, py, 3.5, 0, Math.PI * 2);
      f.ctx.fill();
    }
    f.ctx.restore();
  }

  private renderBiasAndConcPlot(): void {
    const canvas = this.q<HTMLCanvasElement>('#halox-canvas-bias');
    const upRows = this.getActiveUpstreamHmfRows();
    if (!canvas || (!this.result && !upRows)) return;
    const th = this.getThemeColors();
    const xs = upRows
      ? upRows.map((r) => r.log10_mass ?? r.log10_m_msun)
      : this.result!.mass_points.map((p) => p.log10_mass);
    const yBias = upRows
      ? upRows.map((r) => r.bias)
      : this.result!.mass_points.map((p) => p.bias_tinker10);
    const yConc = upRows
      ? upRows.map((r) => r.c_200)
      : this.result!.mass_points.map((p) => p.c_primary);
    const xMin = xs[0] ?? 10;
    const xMax = xs[xs.length - 1] ?? 15.5;
    const yMin = 0;
    const yMax = Math.max(12, Math.max(...yBias, ...yConc) * 1.1);

    const f = this.renderFrame(
      canvas,
      xMin,
      xMax,
      yMin,
      yMax,
      'log\u2081\u2080(M / h\u207b\u00b9 M\u2609)',
      'b(M, z) and c(M, z)',
    );
    if (!f) return;
    this.drawSeries(f.ctx, xs, yBias, xMin, xMax, yMin, yMax, f.padL, f.padT, f.plotW, f.plotH, th.cAccent, false);
    this.drawSeries(f.ctx, xs, yConc, xMin, xMax, yMin, yMax, f.padL, f.padT, f.plotW, f.plotH, th.cWarn, true);
    f.ctx.fillStyle = th.text;
    f.ctx.textAlign = 'left';
    f.ctx.fillText(
      upRows ? 'Upstream halox b(M,z) / c_200 (dashed)' : 'Bias b(M,z) (solid) / Conc c(M,z) (dashed)',
      f.padL + 8,
      f.padT + 14,
    );
  }

  private renderSensitivitiesPlot(): void {
    const canvas = this.q<HTMLCanvasElement>('#halox-canvas-sens');
    const upRows = this.getActiveUpstreamHmfRows();
    const hasUpSens = Boolean(upRows && upRows.some((r) => typeof r.dln_hmf_dsigma8 === 'number'));
    if (!canvas || (!this.result && !hasUpSens)) return;
    const th = this.getThemeColors();
    const xs = hasUpSens
      ? upRows!.map((r) => r.log10_mass ?? r.log10_m_msun)
      : this.result!.mass_points.map((p) => p.log10_mass);
    const yS8 = hasUpSens
      ? upRows!.map((r) => r.dln_hmf_dsigma8 ?? NaN)
      : this.result!.mass_points.map((p) => p.dln_hmf_dsigma8);
    const yOm = hasUpSens
      ? upRows!.map((r) => r.dln_hmf_domega_m ?? NaN)
      : this.result!.mass_points.map((p) => p.dln_hmf_domega_m);
    const xMin = xs[0] ?? 10;
    const xMax = xs[xs.length - 1] ?? 15.5;
    const allY = [...yS8, ...yOm].filter((v) => Number.isFinite(v));
    const rawMin = allY.length ? Math.min(...allY, 0) : -5;
    const rawMax = allY.length ? Math.max(...allY, 5) : 15;
    const pad = Math.max(1, (rawMax - rawMin) * 0.1);
    const yMin = rawMin - pad;
    const yMax = rawMax + pad;

    const f = this.renderFrame(
      canvas,
      xMin,
      xMax,
      yMin,
      yMax,
      'log\u2081\u2080(M / h\u207b\u00b9 M\u2609)',
      '\u2202ln(dn/dlnM) / \u2202\u03b8',
    );
    if (!f) return;

    // Zero reference line
    if (yMin < 0 && yMax > 0) {
      const py0 = f.padT + (1 - (0 - yMin) / (yMax - yMin)) * f.plotH;
      f.ctx.save();
      f.ctx.strokeStyle = th.axis;
      f.ctx.setLineDash([3, 3]);
      f.ctx.beginPath();
      f.ctx.moveTo(f.padL, py0);
      f.ctx.lineTo(f.padL + f.plotW, py0);
      f.ctx.stroke();
      f.ctx.restore();
    }

    this.drawSeries(f.ctx, xs, yS8, xMin, xMax, yMin, yMax, f.padL, f.padT, f.plotW, f.plotH, th.cPrimary, false);
    this.drawSeries(f.ctx, xs, yOm, xMin, xMax, yMin, yMax, f.padL, f.padT, f.plotW, f.plotH, th.cSecondary, true);
    f.ctx.fillStyle = th.text;
    f.ctx.textAlign = 'left';
    f.ctx.fillText(
      '\u2202ln HMF / \u2202\u03c3\u2088 (solid) / \u2202ln HMF / \u2202\u03a9\u2098 (dashed)',
      f.padL + 8,
      f.padT + 14,
    );
  }
}
