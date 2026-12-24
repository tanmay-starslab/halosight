import { API_BASE } from '../api/client';
import { downloadTextFile } from '../lib/exportUtils';
import { copyTextToClipboard } from '../lib/kinematics';
import { workspaceRouter } from '../state/workspaceRouter';
import { observeElementResize, prepareHiDpiCanvas } from '../utils/canvasHiDpi';
import { escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { UI_SANS } from '../utils/typography';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { LabView } from './LabView';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
import {
  TOOLKIT_UPLOAD_ACCEPT,
  exportToolkitCsv,
  exportToolkitJson,
  formatEngineProvenance,
  parseUploadedToolkitFile,
  triggerToolkitEnvInstall,
  type EngineProvenanceMode,
  type UploadedToolkitDataset,
} from '../lib/toolkitRealTools';
import { engineModeOf } from '../lib/engineProvenanceLine';
export type HaloModelFamilyId = 'tinker10' | 'sheth_tormen';

export type HodSurveyPresetId =
  | 'sdss_mr21'
  | 'sdss_mr20'
  | 'boss_cmass'
  | 'desi_lrg'
  | 'desi_elg';

export interface HalotoolsRequestPayload {
  preset: HodSurveyPresetId | null;
  log_m_min: number;
  sigma_log_m: number;
  log_m0: number;
  log_m1: number;
  alpha: number;
  modulate_with_cen: boolean;
  redshift: number;
  pi_max_mpc_h: number;
  sat_conc_ratio: number;
  halo_model: HaloModelFamilyId;
  omega_m: number;
  omega_b: number;
  h: number;
  sigma_8: number;
  n_s: number;
}

export interface HodPresetMeta {
  id: HodSurveyPresetId;
  label: string;
  reference: string;
  redshift: number;
  log_m_min: number;
  sigma_log_m: number;
  log_m0: number;
  log_m1: number;
  alpha: number;
  pi_max_mpc_h: number;
}

export interface HodMassPoint {
  log_m_msun_h: number;
  n_cen: number;
  n_sat: number;
  n_tot: number;
  dndlnm: number;
  halo_bias: number;
  c200: number;
}

export interface PowerSpectrumPoint {
  k_h_mpc: number;
  p_lin: number;
  p_1h_cs: number;
  p_1h_ss: number;
  p_1h: number;
  p_2h: number;
  p_gg: number;
}

export interface ProjectedCorrPoint {
  rp_mpc_h: number;
  wp_1h: number;
  wp_2h: number;
  wp_tot: number;
  xi_tot: number;
}

export interface HalotoolsSummary {
  n_gal_h3_mpc3: number;
  n_cen_h3_mpc3: number;
  n_sat_h3_mpc3: number;
  f_sat: number;
  b_gal: number;
  mean_log_m_halo: number;
  growth_factor_d_z: number;
  r0_mpc_h: number;
  k_cross_h_mpc: number;
  uploaded_evaluated?: number;
  uploaded_chi2?: number | null;
}

export interface HalotoolsResultPayload {
  request: HalotoolsRequestPayload;
  presets: HodPresetMeta[];
  engine_used?: string;
  summary: HalotoolsSummary;
  hod_curve: HodMassPoint[];
  power_spectrum: PowerSpectrumPoint[];
  projected_corr: ProjectedCorrPoint[];
  uploaded_results?: Array<Record<string, unknown>>;
  run_halotools_py: string;
  bibtex: string;
}

export interface HalotoolsEngineStatus {
  native_engine: string;
  native_available: boolean;
  python_available: boolean;
  halotools_available: boolean;
  halotools_version: string | null;
  halomod_available: boolean;
  halomod_version: string | null;
  external_bridge_ready: boolean;
  env_group?: string | null;
  engine_mode?: string;
  install_command: string;
}

interface HalotoolsUpstreamResult {
  ok: boolean;
  engine_mode: EngineProvenanceMode;
  package?: string;
  version?: string;
  summary?: Partial<HalotoolsSummary> & Record<string, number | null | undefined>;
  hod_curve?: HodMassPoint[];
  power_spectrum?: PowerSpectrumPoint[];
  projected_corr?: ProjectedCorrPoint[];
  uploaded_results?: Array<Record<string, unknown>>;
  error?: string;
}

export interface HalotoolsToolkitModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
  onPopOut?: () => void;
}

type ActiveTab = 'charts' | 'script' | 'bibtex' | 'lab';

export const HOD_PRESETS: readonly HodPresetMeta[] = [
  {
    id: 'sdss_mr21',
    label: 'SDSS DR7 (M_r < -21.0)',
    reference: 'Zehavi et al. (2011), ApJ, 736, 59',
    redshift: 0.1,
    log_m_min: 12.78,
    sigma_log_m: 0.68,
    log_m0: 12.71,
    log_m1: 13.76,
    alpha: 1.15,
    pi_max_mpc_h: 60.0,
  },
  {
    id: 'sdss_mr20',
    label: 'SDSS DR7 (M_r < -20.0)',
    reference: 'Zehavi et al. (2011), ApJ, 736, 59',
    redshift: 0.05,
    log_m_min: 11.96,
    sigma_log_m: 0.38,
    log_m0: 12.01,
    log_m1: 13.28,
    alpha: 1.16,
    pi_max_mpc_h: 60.0,
  },
  {
    id: 'boss_cmass',
    label: 'BOSS DR12 CMASS',
    reference: 'Reid et al. (2014), MNRAS, 444, 476',
    redshift: 0.57,
    log_m_min: 13.09,
    sigma_log_m: 0.596,
    log_m0: 13.077,
    log_m1: 14.0,
    alpha: 1.013,
    pi_max_mpc_h: 80.0,
  },
  {
    id: 'desi_lrg',
    label: 'DESI Year-1 LRG',
    reference: 'Yuan et al. (2024), MNRAS, 530, 947',
    redshift: 0.7,
    log_m_min: 12.89,
    sigma_log_m: 0.27,
    log_m0: 12.8,
    log_m1: 14.08,
    alpha: 1.2,
    pi_max_mpc_h: 60.0,
  },
  {
    id: 'desi_elg',
    label: 'DESI Year-1 ELG',
    reference: 'Rocher et al. (2023), JCAP, 10, 016',
    redshift: 1.0,
    log_m_min: 11.65,
    sigma_log_m: 0.35,
    log_m0: 11.6,
    log_m1: 13.2,
    alpha: 0.85,
    pi_max_mpc_h: 40.0,
  },
] as const;

export function defaultHalotoolsRequest(presetId: HodSurveyPresetId = 'sdss_mr21'): HalotoolsRequestPayload {
  const p = HOD_PRESETS.find((item) => item.id === presetId) ?? HOD_PRESETS[0];
  return {
    preset: p.id,
    log_m_min: p.log_m_min,
    sigma_log_m: p.sigma_log_m,
    log_m0: p.log_m0,
    log_m1: p.log_m1,
    alpha: p.alpha,
    modulate_with_cen: true,
    redshift: p.redshift,
    pi_max_mpc_h: p.pi_max_mpc_h,
    sat_conc_ratio: 1.0,
    halo_model: 'tinker10',
    omega_m: 0.3111,
    omega_b: 0.0493,
    h: 0.6766,
    sigma_8: 0.8102,
    n_s: 0.9665,
  };
}

function fmtNum(val: number | null | undefined, digits = 2, fallback = '--'): string {
  return typeof val === 'number' && Number.isFinite(val) ? val.toFixed(digits) : fallback;
}

function fmtSci(val: number | null | undefined, digits = 2, fallback = '--'): string {
  return typeof val === 'number' && Number.isFinite(val) ? val.toExponential(digits) : fallback;
}

function injectStyles(): void {
  if (typeof document === 'undefined' || document.getElementById('halotools-toolkit-styles')) return;
  const style = document.createElement('style');
  style.id = 'halotools-toolkit-styles';
  style.textContent = `
.ht-backdrop {
  position: fixed;
  inset: 0;
  z-index: var(--z-modal, 200);
  display: none;
  align-items: center;
  justify-content: center;
  background: var(--modal-scrim);
  backdrop-filter: blur(8px);
  padding: 20px;
}
.ht-backdrop.open {
  display: flex;
}
.ht-backdrop.ht-popout {
  padding: 0;
  background: var(--bg-canvas);
}
.ht-dialog {
  width: min(1320px, 96vw);
  height: min(860px, 92vh);
  display: flex;
  flex-direction: column;
  background: var(--bg-surface-solid);
  border: 1px solid var(--border-strong);
  border-radius: 12px;
  box-shadow: var(--shadow-modal);
  color: var(--text-primary);
  overflow: hidden;
  font-family: var(--font-sans);
}
.ht-backdrop.ht-popout .ht-dialog {
  width: 100vw;
  height: var(--vh, 100vh);
  border-radius: 0;
  border: none;
}
.ht-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 18px;
  border-bottom: 1px solid var(--border-hairline);
  background: var(--bg-surface);
  flex-wrap: wrap;
}
.ht-title-group {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.ht-title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--text-primary);
}
.ht-subtitle {
  font-size: 12px;
  color: var(--text-secondary);
}
.ht-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 9px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  border: 1px solid var(--border-hairline);
  background: var(--bg-canvas);
  color: var(--text-secondary);
}
.ht-badge.ready {
  border-color: rgba(16, 185, 129, 0.45);
  color: #10b981;
}
[data-theme="light"] .ht-badge.ready {
  border-color: rgba(4, 120, 87, 0.45);
  color: #047857;
}
.ht-header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.ht-btn {
  min-height: 24px;
  min-width: 24px;
  padding: 6px 12px;
  font-size: 12px;
  font-weight: 500;
  border-radius: 6px;
  border: 1px solid var(--border-strong);
  background: var(--bg-surface-2, var(--bg-hover));
  color: var(--text-primary);
  cursor: pointer;
}
.ht-btn:hover {
  border-color: var(--accent-primary-text, #38bdf8);
}
.ht-btn.primary {
  background: var(--accent-primary, #0ea5e9);
  border-color: transparent;
  color: #ffffff;
}
.ht-btn:focus-visible,
.ht-input:focus-visible,
.ht-select:focus-visible,
.ht-tab:focus-visible {
  outline: 2px solid var(--accent-primary-text, #38bdf8);
  outline-offset: 2px;
}
.ht-body {
  flex: 1;
  display: grid;
  grid-template-columns: 310px 1fr;
  min-height: 0;
  overflow: hidden;
}
.ht-body.ht-body-lab {
  grid-template-columns: 1fr;
}
.ht-body.ht-body-lab .ht-sidebar,
.ht-body.ht-body-lab .ht-kpi-bar,
.ht-body.ht-body-lab .ht-status-line {
  display: none;
}
@media (max-width: 900px) {
  .ht-body {
    grid-template-columns: 1fr;
    overflow-y: auto;
  }
}
.ht-sidebar {
  border-right: 1px solid var(--border-hairline);
  padding: 14px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
  background: var(--bg-surface);
}
.ht-section-title {
  margin: 0 0 6px;
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--text-secondary);
}
.ht-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-bottom: 8px;
}
.ht-field-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.ht-label {
  font-size: 12px;
  color: var(--text-secondary);
}
.ht-val {
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: var(--text-primary);
  font-weight: 600;
}
.ht-input,
.ht-select {
  width: 100%;
  min-height: 24px;
  min-width: 24px;
  padding: 6px 8px;
  border-radius: 6px;
  border: 1px solid var(--border-strong);
  background: var(--bg-canvas);
  color: var(--text-primary);
  font-size: 12px;
}
.ht-range {
  width: 100%;
  min-height: 24px;
  accent-color: var(--accent-primary, #0ea5e9);
  cursor: pointer;
}
.ht-main {
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
  background: var(--bg-canvas);
}
.ht-kpi-bar {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 8px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border-hairline);
  background: var(--bg-surface);
}
@media (max-width: 1080px) {
  .ht-kpi-bar {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}
.ht-kpi {
  padding: 6px 8px;
  border-radius: 6px;
  border: 1px solid var(--border-hairline);
  background: var(--bg-canvas);
}
.ht-kpi-label {
  font-size: 10.5px;
  color: var(--text-secondary);
}
.ht-kpi-value {
  font-size: 13.5px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--text-primary);
  margin-top: 2px;
}
.ht-tabs {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 14px;
  border-bottom: 1px solid var(--border-hairline);
  background: var(--bg-surface);
}
.ht-tab {
  min-height: 24px;
  min-width: 24px;
  padding: 6px 12px;
  font-size: 12px;
  font-weight: 500;
  border-radius: 6px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
}
.ht-tab[aria-selected="true"] {
  background: var(--bg-canvas);
  border-color: var(--border-strong);
  color: var(--text-primary);
  font-weight: 600;
}
.ht-tabpanel {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 14px;
}
.ht-charts-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}
.ht-chart-card {
  border: 1px solid var(--border-hairline);
  border-radius: 8px;
  background: var(--bg-surface);
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.ht-chart-card.wide {
  grid-column: span 2;
}
@media (max-width: 960px) {
  .ht-charts-grid {
    grid-template-columns: 1fr;
  }
  .ht-chart-card.wide {
    grid-column: span 1;
  }
}
.ht-chart-title {
  margin: 0;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
}
.ht-canvas {
  width: 100%;
  height: 245px;
  display: block;
  border-radius: 6px;
  background: #0b1020;
}
.ht-code-wrap {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.ht-code-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.ht-pre {
  margin: 0;
  padding: 14px;
  border-radius: 8px;
  border: 1px solid var(--border-hairline);
  background: #0b1020;
  color: #e2e8f0;
  font-family: var(--font-mono, monospace);
  font-size: 12px;
  line-height: 1.5;
  overflow-x: auto;
  white-space: pre;
}
.ht-status-line {
  font-size: 12px;
  color: var(--text-secondary);
  margin-left: auto;
}
.ht-error {
  display: none;
  margin: 10px 14px 0;
  padding: 8px 12px;
  border-radius: 6px;
  border: 1px solid rgba(239, 68, 68, 0.45);
  background: rgba(239, 68, 68, 0.14);
  color: #fca5a5;
  font-size: 12px;
}
[data-theme="light"] .ht-error {
  color: #b91c1c;
  background: rgba(239, 68, 68, 0.08);
}
[data-theme="light"] .ht-pre {
  background: var(--bg-surface-2, #f4f4f0);
  color: var(--text-primary, #111318);
}
[data-theme="light"] .ht-canvas {
  background: var(--bg-canvas, #f8fafc);
}
.ht-error.visible {
  display: block;
}
@media (prefers-reduced-motion: reduce) {
  .ht-btn,
  .ht-tab,
  .ht-select,
  .ht-range {
    transition: none;
    animation: none;
  }
}
`;
  document.head.appendChild(style);
}

export class HalotoolsToolkitModal {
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
  public readonly el: HTMLDivElement;
  private focusTrap: ModalFocusTrap | null = null;
  private readonly opts: HalotoolsToolkitModalOptions;
  private domMounted = false;
  private isOpenFlag = false;
  private isPopoutMode = false;
  private activeTab: ActiveTab = 'charts';
  private labView: LabView | null = null;
  private req: HalotoolsRequestPayload = defaultHalotoolsRequest('sdss_mr21');
  private result: HalotoolsResultPayload | null = null;
  private engineStatus: HalotoolsEngineStatus | null = null;
  private activeEngineMode: EngineProvenanceMode = 'analytical_preview';
  private upstreamResult: HalotoolsUpstreamResult | null = null;
  private uploadedDataset: UploadedToolkitDataset | null = null;
  private installBusy = false;
  private errorMessage: string | null = null;

  private runAbort: AbortController | null = null;
  private statusAbort: AbortController | null = null;
  private upstreamAbort: AbortController | null = null;
  private runRequestGen = 0;
  private statusRequestGen = 0;
  private upstreamRequestGen = 0;
  private resizeObserver: ResizeObserver | null = null;

  constructor(opts: HalotoolsToolkitModalOptions = {}) {
    this.opts = opts;
    this.el = typeof document !== 'undefined' ? document.createElement('div') : (null as unknown as HTMLDivElement);
    if (this.el) {
      this.el.className = 'ht-backdrop';
      this.el.setAttribute('aria-hidden', 'true');
    }
  }

  public isOpen(): boolean {
    return this.isOpenFlag;
  }

  public open(options?: { popout?: boolean; presetId?: HodSurveyPresetId }): void {
    injectStyles();
    this.isPopoutMode = Boolean(options?.popout);
    if (options?.presetId) {
      this.req = defaultHalotoolsRequest(options.presetId);
    }
    this.ensureDom();
    if (!this.el) return;
    if (!this.resizeObserver) {
      this.resizeObserver = observeElementResize(
        this.el.querySelector('.ht-main') ?? this.el,
        () => {
          if (this.isOpenFlag && this.activeTab !== 'lab') this.renderCharts();
        },
      );
    }
    this.isOpenFlag = true;
    this.el.classList.add('open');
    this.el.classList.toggle('ht-popout', this.isPopoutMode);
    this.el.setAttribute('aria-hidden', 'false');
    (this.focusTrap ??= new ModalFocusTrap(this.el, {
      // Dismiss modal on Escape in capture phase when not popped out
      onEscape: () => {
        if (!this.isPopoutMode) this.close();
      },
    })).activate();
    this.syncControlsToState();
    this.syncTablistState();
    this._bindRovingTablists();
    void this.fetchEngineStatus();
    void this.runModel();
    if (this.activeTab === 'lab') {
      this.switchTab('lab');
    }
  }

  public close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    this.disposeLabView();
    this.focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    this.abortPendingRequests();
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.isOpenFlag = false;
    if (this.el) {
      this.el.classList.remove('open');
      this.el.setAttribute('aria-hidden', 'true');
    }
    this.opts.onClose?.();
  }

  public destroy(): void {
    this._unbindRovingTablists();
    this.disposeLabView();
    this.focusTrap?.destroy();
    this.abortPendingRequests();
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.isOpenFlag = false;
    if (this.el) {
      this.el.remove();
      this.domMounted = false;
    }
  }

  private abortPendingRequests(): void {
    this.runRequestGen += 1;
    this.statusRequestGen += 1;
    this.upstreamRequestGen += 1;
    if (this.runAbort) {
      this.runAbort.abort();
      this.runAbort = null;
    }
    if (this.statusAbort) {
      this.statusAbort.abort();
      this.statusAbort = null;
    }
    if (this.upstreamAbort) {
      this.upstreamAbort.abort();
      this.upstreamAbort = null;
    }
  }

  private ensureDom(): void {
    if (this.domMounted || typeof document === 'undefined' || !this.el) return;
    this.domMounted = true;
    const backdrop = this.el;
    backdrop.innerHTML = `
      <div class="ht-dialog" role="dialog" aria-modal="true" aria-labelledby="ht-modal-title">
        <div class="ht-header">
          <div class="ht-title-group">
            <h2 class="ht-title" id="ht-modal-title">halotools / halomod HOD</h2>
            <span class="ht-subtitle">Zheng+07 5-Parameter HOD, 1h+2h P<sub>gg</sub>(k), and w<sub>p</sub>(r<sub>p</sub>)</span>
            <span class="ht-badge" id="ht-engine-badge" aria-live="polite">Analytical Preview</span>
            <button type="button" class="ht-btn" data-cursor="pointer" id="ht-install-env-btn" style="display:none;">Install Managed Env (dyn)</button>
            <button type="button" class="ht-btn" data-cursor="pointer" id="ht-run-upstream-btn" style="display:none;">Run Upstream</button>
          </div>
          <div class="ht-header-actions">
            <button type="button" class="ht-btn" data-cursor="pointer" id="ht-export-csv-btn">Export CSV</button>
            <button type="button" class="ht-btn" data-cursor="pointer" id="ht-export-json-btn">Export JSON</button>
            <button type="button" class="ht-btn" data-cursor="pointer" id="ht-popout-btn" aria-label="Pop out halotools studio in new window">Pop Out</button>
            <button type="button" class="ht-btn primary" data-cursor="pointer" id="ht-run-btn">Run</button>
            <button type="button" class="ht-btn" data-cursor="pointer" id="ht-close-btn" aria-label="Close halotools studio">Close</button>
          </div>
        </div>
        <div class="ht-body">
          <aside class="ht-sidebar" aria-label="HOD and Cosmology Parameters">
            <div>
              <h3 class="ht-section-title">Survey Preset</h3>
              <div class="ht-field">
                <label class="ht-label" for="ht-preset-select">Literature HOD Fit</label>
                <select class="ht-select" data-cursor="pointer" id="ht-preset-select">
                  ${HOD_PRESETS.map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.label)}</option>`).join('')}
                </select>
              </div>
              <div class="ht-field">
                <label class="ht-label" for="ht-hmf-select">Halo Mass Function &amp; Bias</label>
                <select class="ht-select" data-cursor="pointer" id="ht-hmf-select">
                  <option value="tinker10">Tinker et al. (2008 / 2010)</option>
                  <option value="sheth_tormen">Sheth &amp; Tormen (1999 / 2001)</option>
                </select>
              </div>
            </div>

            <div>
              <h3 class="ht-section-title">Zheng+07 5-Parameter HOD</h3>
              <div class="ht-field">
                <div class="ht-field-row">
                  <label class="ht-label" for="ht-log-m-min">log<sub>10</sub>(M<sub>min</sub> / h<sup>-1</sup> M<sub>&#9737;</sub>)</label>
                  <span class="ht-val" id="ht-log-m-min-val">12.78</span>
                </div>
                <input class="ht-range" data-cursor="pointer" id="ht-log-m-min" type="range" min="10.5" max="14.5" step="0.02" value="12.78" />
              </div>

              <div class="ht-field">
                <div class="ht-field-row">
                  <label class="ht-label" for="ht-sigma-log-m">&sigma;<sub>log M</sub></label>
                  <span class="ht-val" id="ht-sigma-log-m-val">0.68</span>
                </div>
                <input class="ht-range" data-cursor="pointer" id="ht-sigma-log-m" type="range" min="0.05" max="1.50" step="0.01" value="0.68" />
              </div>

              <div class="ht-field">
                <div class="ht-field-row">
                  <label class="ht-label" for="ht-log-m0">log<sub>10</sub>(M<sub>0</sub> / h<sup>-1</sup> M<sub>&#9737;</sub>)</label>
                  <span class="ht-val" id="ht-log-m0-val">12.71</span>
                </div>
                <input class="ht-range" data-cursor="pointer" id="ht-log-m0" type="range" min="10.0" max="14.8" step="0.02" value="12.71" />
              </div>

              <div class="ht-field">
                <div class="ht-field-row">
                  <label class="ht-label" for="ht-log-m1">log<sub>10</sub>(M<sub>1</sub> / h<sup>-1</sup> M<sub>&#9737;</sub>)</label>
                  <span class="ht-val" id="ht-log-m1-val">13.76</span>
                </div>
                <input class="ht-range" data-cursor="pointer" id="ht-log-m1" type="range" min="11.5" max="15.5" step="0.02" value="13.76" />
              </div>

              <div class="ht-field">
                <div class="ht-field-row">
                  <label class="ht-label" for="ht-alpha">Satellite Slope &alpha;</label>
                  <span class="ht-val" id="ht-alpha-val">1.15</span>
                </div>
                <input class="ht-range" data-cursor="pointer" id="ht-alpha" type="range" min="0.40" max="1.80" step="0.01" value="1.15" />
              </div>

              <div class="ht-field">
                <label class="ht-label" data-cursor="pointer" for="ht-modulate-cen">
                  <input type="checkbox" data-cursor="pointer" id="ht-modulate-cen" checked />
                  Modulate &lt;N<sub>sat</sub>&gt; by &lt;N<sub>cen</sub>&gt;
                </label>
              </div>
            </div>

            <div>
              <h3 class="ht-section-title">Redshift &amp; Projection</h3>
              <div class="ht-field">
                <div class="ht-field-row">
                  <label class="ht-label" for="ht-redshift">Redshift z</label>
                  <span class="ht-val" id="ht-redshift-val">0.10</span>
                </div>
                <input class="ht-range" data-cursor="pointer" id="ht-redshift" type="range" min="0.00" max="3.00" step="0.05" value="0.10" />
              </div>

              <div class="ht-field">
                <div class="ht-field-row">
                  <label class="ht-label" for="ht-pi-max">&pi;<sub>max</sub> (h<sup>-1</sup> Mpc)</label>
                  <span class="ht-val" id="ht-pi-max-val">60</span>
                </div>
                <input class="ht-range" data-cursor="pointer" id="ht-pi-max" type="range" min="10" max="150" step="5" value="60" />
              </div>

              <div class="ht-field">
                <div class="ht-field-row">
                  <label class="ht-label" for="ht-sat-conc">c<sub>sat</sub> / c<sub>DM</sub></label>
                  <span class="ht-val" id="ht-sat-conc-val">1.00</span>
                </div>
                <input class="ht-range" data-cursor="pointer" id="ht-sat-conc" type="range" min="0.30" max="2.50" step="0.05" value="1.00" />
              </div>
            </div>

            <div>
              <h3 class="ht-section-title">Cosmology (Flat &Lambda;CDM)</h3>
              <div class="ht-field">
                <div class="ht-field-row">
                  <label class="ht-label" for="ht-omega-m">&Omega;<sub>m</sub></label>
                  <span class="ht-val" id="ht-omega-m-val">0.3111</span>
                </div>
                <input class="ht-range" data-cursor="pointer" id="ht-omega-m" type="range" min="0.15" max="0.50" step="0.005" value="0.3111" />
              </div>

              <div class="ht-field">
                <div class="ht-field-row">
                  <label class="ht-label" for="ht-omega-b">&Omega;<sub>b</sub></label>
                  <span class="ht-val" id="ht-omega-b-val">0.0493</span>
                </div>
                <input class="ht-range" data-cursor="pointer" id="ht-omega-b" type="range" min="0.020" max="0.090" step="0.001" value="0.0493" />
              </div>

              <div class="ht-field">
                <div class="ht-field-row">
                  <label class="ht-label" for="ht-h">h = H<sub>0</sub> / 100</label>
                  <span class="ht-val" id="ht-h-val">0.6766</span>
                </div>
                <input class="ht-range" data-cursor="pointer" id="ht-h" type="range" min="0.55" max="0.85" step="0.005" value="0.6766" />
              </div>

              <div class="ht-field">
                <div class="ht-field-row">
                  <label class="ht-label" for="ht-sigma-8">&sigma;<sub>8</sub></label>
                  <span class="ht-val" id="ht-sigma-8-val">0.8102</span>
                </div>
                <input class="ht-range" data-cursor="pointer" id="ht-sigma-8" type="range" min="0.60" max="1.05" step="0.005" value="0.8102" />
              </div>

              <div class="ht-field">
                <div class="ht-field-row">
                  <label class="ht-label" for="ht-n-s">n<sub>s</sub></label>
                  <span class="ht-val" id="ht-n-s-val">0.9665</span>
                </div>
                <input class="ht-range" data-cursor="pointer" id="ht-n-s" type="range" min="0.85" max="1.05" step="0.005" value="0.9665" />
              </div>
            </div>

            <div>
              <h3 class="ht-section-title">User Halo / Clustering Data</h3>
              <div class="ht-field">
                <input id="ht-upload-input" type="file" accept="${TOOLKIT_UPLOAD_ACCEPT}" style="display:none;" />
                <div style="display:flex;gap:6px;">
                  <button type="button" class="ht-btn" data-cursor="pointer" id="ht-upload-btn" style="flex:1;">Upload CSV / FITS / JSON</button>
                  <button type="button" class="ht-btn" data-cursor="pointer" id="ht-upload-clear" style="display:none;">Clear</button>
                </div>
                <span class="ht-label" id="ht-upload-status">No user dataset loaded</span>
              </div>
            </div>
          </aside>

          <section class="ht-main">
            <div class="ht-error" id="ht-error-banner" role="alert"></div>
            <div class="ht-kpi-bar" aria-label="Derived Clustering Observables">
              <div class="ht-kpi">
                <div class="ht-kpi-label">n<sub>g</sub> (h<sup>3</sup> Mpc<sup>-3</sup>)</div>
                <div class="ht-kpi-value" id="ht-kpi-ng">--</div>
              </div>
              <div class="ht-kpi">
                <div class="ht-kpi-label">Galaxy Bias b<sub>g</sub>(z)</div>
                <div class="ht-kpi-value" id="ht-kpi-bg">--</div>
              </div>
              <div class="ht-kpi">
                <div class="ht-kpi-label">Satellite Fraction f<sub>sat</sub></div>
                <div class="ht-kpi-value" id="ht-kpi-fsat">--</div>
              </div>
              <div class="ht-kpi">
                <div class="ht-kpi-label">Mean log<sub>10</sub>(M<sub>h</sub>)</div>
                <div class="ht-kpi-value" id="ht-kpi-mh">--</div>
              </div>
              <div class="ht-kpi">
                <div class="ht-kpi-label">r<sub>0</sub> (h<sup>-1</sup> Mpc)</div>
                <div class="ht-kpi-value" id="ht-kpi-r0">--</div>
              </div>
              <div class="ht-kpi">
                <div class="ht-kpi-label">k<sub>1h/2h</sub> (h Mpc<sup>-1</sup>)</div>
                <div class="ht-kpi-value" id="ht-kpi-kcross">--</div>
              </div>
            </div>

            <div class="ht-tabs" role="tablist" aria-label="halotools studio views">
              <button type="button" class="ht-tab" data-cursor="pointer" role="tab" id="ht-tab-charts" aria-selected="true" aria-controls="ht-panel-charts" tabindex="0">HOD &amp; Clustering</button>
              <button type="button" class="ht-tab" data-cursor="pointer" role="tab" id="ht-tab-script" aria-selected="false" aria-controls="ht-panel-script" tabindex="-1">run_halotools.py</button>
              <button type="button" class="ht-tab" data-cursor="pointer" role="tab" id="ht-tab-bibtex" aria-selected="false" aria-controls="ht-panel-bibtex" tabindex="-1">BibTeX</button>
              <button type="button" class="ht-tab" data-cursor="pointer" role="tab" id="ht-tab-lab" aria-selected="false" aria-controls="ht-panel-lab" tabindex="-1" data-tooltip="Runs halotools and halomod on your clustering table or parameters">Your data</button>
              <span class="ht-status-line" id="ht-status-line" aria-live="polite">Ready</span>
            </div>

            <div class="ht-tabpanel" id="ht-panel-charts" role="tabpanel" aria-labelledby="ht-tab-charts">
              <div class="ht-charts-grid">
                <div class="ht-chart-card">
                  <h4 class="ht-chart-title">Zheng+07 Halo Occupation &lt;N(M)&gt;</h4>
                  <canvas role="img" class="ht-canvas" data-cursor="crosshair" id="ht-canvas-hod" width="520" height="245" aria-label="Halotools ht diagnostic hod plot"></canvas>
                </div>
                <div class="ht-chart-card">
                  <h4 class="ht-chart-title">Projected Correlation w<sub>p</sub>(r<sub>p</sub>)</h4>
                  <canvas role="img" class="ht-canvas" data-cursor="crosshair" id="ht-canvas-wp" width="520" height="245" aria-label="Halotools ht diagnostic wp plot"></canvas>
                </div>
                <div class="ht-chart-card wide">
                  <h4 class="ht-chart-title">1-Halo + 2-Halo Galaxy Power Spectrum P<sub>gg</sub>(k)</h4>
                  <canvas role="img" class="ht-canvas" data-cursor="crosshair" id="ht-canvas-pk" width="1060" height="245" aria-label="Halotools ht diagnostic pk plot"></canvas>
                </div>
              </div>
            </div>

            <div class="ht-tabpanel" id="ht-panel-script" role="tabpanel" aria-labelledby="ht-tab-script" hidden>
              <div class="ht-code-wrap">
                <div class="ht-code-actions">
                  <button type="button" class="ht-btn" data-cursor="pointer" id="ht-copy-script">Copy Python Script</button>
                  <button type="button" class="ht-btn primary" data-cursor="pointer" id="ht-download-script">Download run_halotools.py</button>
                </div>
                <pre class="ht-pre" id="ht-script-pre"></pre>
              </div>
            </div>

            <div class="ht-tabpanel" id="ht-panel-bibtex" role="tabpanel" aria-labelledby="ht-tab-bibtex" hidden>
              <div class="ht-code-wrap">
                <div class="ht-code-actions">
                  <button type="button" class="ht-btn" data-cursor="pointer" id="ht-copy-bibtex">Copy BibTeX</button>
                  <button type="button" class="ht-btn primary" data-cursor="pointer" id="ht-download-bibtex">Download halotools_halomod.bib</button>
                </div>
                <pre class="ht-pre" id="ht-bibtex-pre"></pre>
              </div>
            </div>
            <div class="ht-tabpanel" id="ht-panel-lab" role="tabpanel" aria-labelledby="ht-tab-lab" hidden></div>
          </section>
        </div>
      </div>
    `;

    backdrop.addEventListener('click', (ev) => {
      if (ev.target === backdrop && !this.isPopoutMode) {
        this.close();
      }
    });

    document.body.appendChild(backdrop);
    this.renderColdSkeletons();
    this.bindEvents();
  }

  private bindEvents(): void {
    if (!this.el) return;
    const q = <T extends HTMLElement>(sel: string) => this.el.querySelector<T>(sel);

    q('#ht-close-btn')?.addEventListener('click', () => {
      uisfx.play('click');
      this.close();
    });

    q('#ht-popout-btn')?.addEventListener('click', () => {
      uisfx.play('click');
      if (this.opts.onPopOut) {
        this.opts.onPopOut();
      } else {
        workspaceRouter.popOutToolkit('halotools');
      }
    });

    q('#ht-run-btn')?.addEventListener('click', () => {
      uisfx.play('click');
      void this.runModel();
    });

    q('#ht-install-env-btn')?.addEventListener('click', () => {
      void this.installManagedEnv();
    });

    q('#ht-run-upstream-btn')?.addEventListener('click', () => {
      void this.runUpstreamModel();
    });

    q('#ht-export-csv-btn')?.addEventListener('click', () => {
      this.exportCsv();
    });

    q('#ht-export-json-btn')?.addEventListener('click', () => {
      this.exportJson();
    });

    const uploadInput = q<HTMLInputElement>('#ht-upload-input');
    q('#ht-upload-btn')?.addEventListener('click', () => {
      uploadInput?.click();
    });
    uploadInput?.addEventListener('change', () => {
      const file = uploadInput.files?.[0];
      if (file) void this.handleUploadedFile(file);
      uploadInput.value = '';
    });
    q('#ht-upload-clear')?.addEventListener('click', () => {
      this.uploadedDataset = null;
      this.syncUploadUi();
      if (this.activeEngineMode === 'upstream') {
        void this.runUpstreamModel();
      } else {
        void this.runModel();
      }
    });

    q<HTMLSelectElement>('#ht-preset-select')?.addEventListener('change', (ev) => {
      const id = (ev.target as HTMLSelectElement).value as HodSurveyPresetId;
      this.req = defaultHalotoolsRequest(id);
      this.syncControlsToState();
      void this.runModel();
    });

    q<HTMLSelectElement>('#ht-hmf-select')?.addEventListener('change', (ev) => {
      this.req.halo_model = (ev.target as HTMLSelectElement).value as HaloModelFamilyId;
      void this.runModel();
    });

    const bindRange = (
      id: string,
      valId: string,
      digits: number,
      assign: (v: number) => void,
    ) => {
      const input = q<HTMLInputElement>(id);
      const valEl = q<HTMLElement>(valId);
      if (!input) return;
      input.addEventListener('input', () => {
        const v = Number(input.value);
        if (Number.isFinite(v)) {
          assign(v);
          if (valEl) valEl.textContent = v.toFixed(digits);
        }
      });
      input.addEventListener('change', () => {
        const v = Number(input.value);
        if (Number.isFinite(v)) {
          assign(v);
          if (valEl) valEl.textContent = v.toFixed(digits);
        }
        void this.runModel();
      });
    };

    bindRange('#ht-log-m-min', '#ht-log-m-min-val', 2, (v) => {
      this.req.log_m_min = v;
    });
    bindRange('#ht-sigma-log-m', '#ht-sigma-log-m-val', 2, (v) => {
      this.req.sigma_log_m = v;
    });
    bindRange('#ht-log-m0', '#ht-log-m0-val', 2, (v) => {
      this.req.log_m0 = v;
    });
    bindRange('#ht-log-m1', '#ht-log-m1-val', 2, (v) => {
      this.req.log_m1 = v;
    });
    bindRange('#ht-alpha', '#ht-alpha-val', 2, (v) => {
      this.req.alpha = v;
    });
    bindRange('#ht-redshift', '#ht-redshift-val', 2, (v) => {
      this.req.redshift = v;
    });
    bindRange('#ht-pi-max', '#ht-pi-max-val', 0, (v) => {
      this.req.pi_max_mpc_h = v;
    });
    bindRange('#ht-sat-conc', '#ht-sat-conc-val', 2, (v) => {
      this.req.sat_conc_ratio = v;
    });
    bindRange('#ht-omega-m', '#ht-omega-m-val', 4, (v) => {
      this.req.omega_m = v;
      const maxOb = Number((0.49 * v).toFixed(4));
      if (this.req.omega_b > maxOb) {
        this.req.omega_b = maxOb;
        const obInp = q<HTMLInputElement>('#ht-omega-b');
        const obVal = q<HTMLElement>('#ht-omega-b-val');
        if (obInp) obInp.value = String(maxOb);
        if (obVal) obVal.textContent = maxOb.toFixed(4);
      }
    });
    bindRange('#ht-omega-b', '#ht-omega-b-val', 4, (v) => {
      const maxOb = Number((0.49 * this.req.omega_m).toFixed(4));
      this.req.omega_b = Math.min(v, maxOb);
      if (this.req.omega_b !== v) {
        const obInp = q<HTMLInputElement>('#ht-omega-b');
        const obVal = q<HTMLElement>('#ht-omega-b-val');
        if (obInp) obInp.value = String(this.req.omega_b);
        if (obVal) obVal.textContent = this.req.omega_b.toFixed(4);
      }
    });
    bindRange('#ht-h', '#ht-h-val', 4, (v) => {
      this.req.h = v;
    });
    bindRange('#ht-sigma-8', '#ht-sigma-8-val', 4, (v) => {
      this.req.sigma_8 = v;
    });
    bindRange('#ht-n-s', '#ht-n-s-val', 4, (v) => {
      this.req.n_s = v;
    });

    q<HTMLInputElement>('#ht-modulate-cen')?.addEventListener('change', (ev) => {
      this.req.modulate_with_cen = (ev.target as HTMLInputElement).checked;
      void this.runModel();
    });

    const tabButtons: Array<[ActiveTab, string]> = [
      ['charts', '#ht-tab-charts'],
      ['script', '#ht-tab-script'],
      ['bibtex', '#ht-tab-bibtex'],
      ['lab', '#ht-tab-lab'],
    ];

    for (const [tabId, btnSel] of tabButtons) {
      q(btnSel)?.addEventListener('click', () => {
        this.switchTab(tabId);
      });
    }

    q('#ht-copy-script')?.addEventListener('click', () => {
      if (this.result?.run_halotools_py) {
        this.copyText(this.result.run_halotools_py, 'run_halotools.py');
      }
    });

    q('#ht-download-script')?.addEventListener('click', () => {
      if (this.result?.run_halotools_py) {
        this.downloadText(this.result.run_halotools_py, 'run_halotools.py', 'text/x-python');
      }
    });

    q('#ht-copy-bibtex')?.addEventListener('click', () => {
      if (this.result?.bibtex) {
        this.copyText(this.result.bibtex, 'BibTeX citations');
      }
    });

    q('#ht-download-bibtex')?.addEventListener('click', () => {
      if (this.result?.bibtex) {
        this.downloadText(this.result.bibtex, 'halotools_halomod.bib', 'application/x-bibtex');
      }
    });
  }

  private syncControlsToState(): void {
    if (!this.el) return;
    const setRange = (sel: string, valSel: string, val: number, digits: number) => {
      const inp = this.el?.querySelector<HTMLInputElement>(sel);
      const lbl = this.el?.querySelector<HTMLElement>(valSel);
      if (inp) inp.value = String(val);
      if (lbl) lbl.textContent = val.toFixed(digits);
    };
    const presetSel = this.el.querySelector<HTMLSelectElement>('#ht-preset-select');
    if (presetSel && this.req.preset) presetSel.value = this.req.preset;
    const hmfSel = this.el.querySelector<HTMLSelectElement>('#ht-hmf-select');
    if (hmfSel) hmfSel.value = this.req.halo_model;

    setRange('#ht-log-m-min', '#ht-log-m-min-val', this.req.log_m_min, 2);
    setRange('#ht-sigma-log-m', '#ht-sigma-log-m-val', this.req.sigma_log_m, 2);
    setRange('#ht-log-m0', '#ht-log-m0-val', this.req.log_m0, 2);
    setRange('#ht-log-m1', '#ht-log-m1-val', this.req.log_m1, 2);
    setRange('#ht-alpha', '#ht-alpha-val', this.req.alpha, 2);
    setRange('#ht-redshift', '#ht-redshift-val', this.req.redshift, 2);
    setRange('#ht-pi-max', '#ht-pi-max-val', this.req.pi_max_mpc_h, 0);
    setRange('#ht-sat-conc', '#ht-sat-conc-val', this.req.sat_conc_ratio, 2);
    setRange('#ht-omega-m', '#ht-omega-m-val', this.req.omega_m, 4);
    setRange('#ht-omega-b', '#ht-omega-b-val', this.req.omega_b, 4);
    setRange('#ht-h', '#ht-h-val', this.req.h, 4);
    setRange('#ht-sigma-8', '#ht-sigma-8-val', this.req.sigma_8, 4);
    setRange('#ht-n-s', '#ht-n-s-val', this.req.n_s, 4);

    const modChk = this.el.querySelector<HTMLInputElement>('#ht-modulate-cen');
    if (modChk) modChk.checked = this.req.modulate_with_cen;
  }

  private ensureLabViewMounted(): void {
    const host = this.el?.querySelector<HTMLElement>('#ht-panel-lab');
    if (!host) return;
    if (!this.labView) {
      this.labView = new LabView('halotools', {
        onNotify: this.opts.onNotify,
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

  private switchTab(tabId: ActiveTab): void {
    this.activeTab = tabId;
    this.syncTablistState();
    const isLab = tabId === 'lab';
    this.el?.querySelector('.ht-body')?.classList.toggle('ht-body-lab', isLab);
    const badge = this.el?.querySelector<HTMLElement>('#ht-engine-badge');
    if (badge) badge.hidden = isLab;
    const panelMap: Array<[ActiveTab, string]> = [
      ['charts', '#ht-panel-charts'],
      ['script', '#ht-panel-script'],
      ['bibtex', '#ht-panel-bibtex'],
      ['lab', '#ht-panel-lab'],
    ];
    for (const [tid, pSel] of panelMap) {
      const panel = this.el?.querySelector<HTMLElement>(pSel);
      if (panel) panel.hidden = tid !== this.activeTab;
    }
    if (isLab) {
      this.ensureLabViewMounted();
      return;
    }
    if (this.activeTab === 'charts') {
      this.renderCharts();
    }
  }

  private syncTablistState(): void {
    if (!this.el) return;
    const tabs = Array.from(this.el.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    const activeId =
      this.activeTab === 'charts'
        ? 'ht-tab-charts'
        : this.activeTab === 'script'
          ? 'ht-tab-script'
          : this.activeTab === 'bibtex'
            ? 'ht-tab-bibtex'
            : 'ht-tab-lab';
    syncRovingTablistState(tabs, (btn) => btn.id === activeId);
  }

  private async fetchEngineStatus(): Promise<void> {
    if (this.statusAbort) this.statusAbort.abort();
    const controller = new AbortController();
    this.statusAbort = controller;
    const gen = ++this.statusRequestGen;

    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/halotools/status`, {
        signal: controller.signal,
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = (await resp.json()) as HalotoolsEngineStatus;
      if (gen !== this.statusRequestGen || !this.isOpenFlag) return;
      this.engineStatus = data;
      this.renderEngineBadge();
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return;
      if (gen !== this.statusRequestGen || !this.isOpenFlag) return;
      this.renderEngineBadge();
    }
  }

  private currentProvenance() {
    const pkgLabel = this.engineStatus?.halomod_available
      ? 'halomod'
      : this.engineStatus?.halotools_available
        ? 'halotools'
        : 'halotools/halomod';
    const ver =
      this.upstreamResult?.version ??
      this.engineStatus?.halomod_version ??
      this.engineStatus?.halotools_version ??
      null;
    return formatEngineProvenance({
      toolkitName: 'halotools',
      packageLabel: pkgLabel,
      envGroup: this.engineStatus?.env_group ?? 'dyn',
      activeMode: this.activeEngineMode,
      upstreamInstalled: Boolean(this.engineStatus?.external_bridge_ready),
      upstreamVersion: ver,
    });
  }

  private renderEngineBadge(): void {
    const badge = this.el?.querySelector<HTMLElement>('#ht-engine-badge');
    const installBtn = this.el?.querySelector<HTMLButtonElement>('#ht-install-env-btn');
    const upstreamBtn = this.el?.querySelector<HTMLButtonElement>('#ht-run-upstream-btn');
    if (!badge) return;
    const prov = this.currentProvenance();
    badge.textContent = prov.badgeText;
    badge.dataset.tooltip = prov.tooltip;
    badge.classList.toggle('ready', prov.isUpstream || prov.upstreamInstalled);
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
      this.errorMessage = null;
      this.renderError();
      this.updateStatusLine(`Loaded ${ds.summary}`);
      this.opts.onNotify?.('Loaded user data', ds.summary);
      if (this.activeEngineMode === 'upstream') {
        void this.runUpstreamModel();
      } else {
        void this.runModel();
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const st = this.el?.querySelector<HTMLElement>('#ht-upload-status');
      if (st) st.textContent = `Upload error: ${msg}`;
      this.opts.onNotify?.('Upload failed', msg);
    }
  }

  private syncUploadUi(): void {
    const st = this.el?.querySelector<HTMLElement>('#ht-upload-status');
    const clr = this.el?.querySelector<HTMLButtonElement>('#ht-upload-clear');
    if (st) st.textContent = this.uploadedDataset ? this.uploadedDataset.summary : 'No user dataset loaded';
    if (clr) clr.style.display = this.uploadedDataset ? 'inline-block' : 'none';
  }

  private async installManagedEnv(): Promise<void> {
    if (this.installBusy) return;
    this.installBusy = true;
    const btn = this.el?.querySelector<HTMLButtonElement>('#ht-install-env-btn');
    if (btn) btn.disabled = true;
    const envGroup = this.engineStatus?.env_group ?? 'dyn';
    const res = await triggerToolkitEnvInstall({
      envGroup,
      onProgress: (txt) => this.updateStatusLine(`Installing ${envGroup}: ${txt}`),
    });
    this.installBusy = false;
    if (btn) btn.disabled = false;
    if (res.ok) {
      this.opts.onNotify?.('Managed env installed', `halotools/halomod ready in '${envGroup}'`);
      await this.fetchEngineStatus();
    } else {
      this.updateStatusLine(`Install failed: ${res.error ?? 'Unknown error'}`);
      this.renderEngineBadge();
    }
  }

  private activeResult(): HalotoolsResultPayload | null {
    if (this.activeEngineMode === 'upstream' && this.upstreamResult?.ok) {
      const up = this.upstreamResult;
      const base = this.result;
      const baseSummary: HalotoolsSummary = base?.summary ?? {
        n_gal_h3_mpc3: Number.NaN,
        n_cen_h3_mpc3: Number.NaN,
        n_sat_h3_mpc3: Number.NaN,
        f_sat: Number.NaN,
        b_gal: Number.NaN,
        mean_log_m_halo: Number.NaN,
        growth_factor_d_z: Number.NaN,
        r0_mpc_h: Number.NaN,
        k_cross_h_mpc: Number.NaN,
      };
      const us = up.summary ?? {};
      const pick = (key: keyof HalotoolsSummary, fallback: number): number => {
        const v = us[key];
        return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
      };
      const nGal = pick('n_gal_h3_mpc3', baseSummary.n_gal_h3_mpc3);
      const fSat = pick('f_sat', baseSummary.f_sat);
      const summary: HalotoolsSummary = {
        n_gal_h3_mpc3: nGal,
        n_cen_h3_mpc3: pick(
          'n_cen_h3_mpc3',
          Number.isFinite(nGal) && Number.isFinite(fSat) ? nGal * (1 - fSat) : baseSummary.n_cen_h3_mpc3,
        ),
        n_sat_h3_mpc3: pick(
          'n_sat_h3_mpc3',
          Number.isFinite(nGal) && Number.isFinite(fSat) ? nGal * fSat : baseSummary.n_sat_h3_mpc3,
        ),
        f_sat: fSat,
        b_gal: pick('b_gal', baseSummary.b_gal),
        mean_log_m_halo: pick('mean_log_m_halo', baseSummary.mean_log_m_halo),
        growth_factor_d_z: pick('growth_factor_d_z', baseSummary.growth_factor_d_z),
        r0_mpc_h: pick('r0_mpc_h', baseSummary.r0_mpc_h),
        k_cross_h_mpc: pick('k_cross_h_mpc', baseSummary.k_cross_h_mpc),
        uploaded_evaluated:
          typeof us.uploaded_evaluated === 'number'
            ? us.uploaded_evaluated
            : baseSummary.uploaded_evaluated,
        uploaded_chi2:
          typeof us.uploaded_chi2 === 'number' || us.uploaded_chi2 === null
            ? us.uploaded_chi2
            : baseSummary.uploaded_chi2,
      };
      return {
        request: base?.request ?? this.req,
        presets: base?.presets ?? [...HOD_PRESETS],
        engine_used: `upstream_${up.package ?? 'halomod'} (${up.version ?? 'installed'})`,
        summary,
        hod_curve:
          Array.isArray(up.hod_curve) && up.hod_curve.length >= 2
            ? up.hod_curve
            : (base?.hod_curve ?? []),
        power_spectrum:
          Array.isArray(up.power_spectrum) && up.power_spectrum.length >= 2
            ? up.power_spectrum
            : (base?.power_spectrum ?? []),
        projected_corr:
          Array.isArray(up.projected_corr) && up.projected_corr.length >= 2
            ? up.projected_corr
            : (base?.projected_corr ?? []),
        uploaded_results: up.uploaded_results ?? base?.uploaded_results,
        run_halotools_py: base?.run_halotools_py ?? '',
        bibtex: base?.bibtex ?? '',
      };
    }
    return this.result;
  }

  private async runUpstreamModel(): Promise<void> {
    this.upstreamAbort?.abort();
    const controller = new AbortController();
    this.upstreamAbort = controller;
    const gen = ++this.upstreamRequestGen;
    this.errorMessage = null;
    this.renderError();
    this.updateStatusLine('Running upstream halotools/halomod...');
    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/halotools/upstream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...this.req,
          uploaded_rows: this.uploadedDataset?.rows.slice(0, 250) ?? [],
        }),
        signal: controller.signal,
      });
      if (gen !== this.upstreamRequestGen || !this.isOpenFlag) return;
      const data = (await resp.json()) as HalotoolsUpstreamResult;
      if (gen !== this.upstreamRequestGen || !this.isOpenFlag) return;
      if (resp.ok && data.ok && data.engine_mode === 'upstream') {
        this.upstreamResult = data;
        this.activeEngineMode = 'upstream';
        this.errorMessage = null;
        this.renderError();
        this.renderEngineBadge();
        this.renderResults();
        this.updateStatusLine(`Upstream ${data.package ?? 'halotools'} v${data.version ?? ''} completed`);
      } else {
        this.upstreamResult = null;
        this.activeEngineMode = 'analytical_preview';
        this.errorMessage = data.error ?? 'Upstream halotools/halomod unavailable; Analytical Preview active';
        this.renderError();
        this.renderEngineBadge();
        this.renderResults();
        this.updateStatusLine(`Upstream unavailable: ${this.errorMessage}`);
      }
    } catch (err) {
      if ((err as Error)?.name === 'AbortError' || gen !== this.upstreamRequestGen || !this.isOpenFlag) return;
      this.upstreamResult = null;
      this.activeEngineMode = 'analytical_preview';
      this.errorMessage = err instanceof Error ? err.message : String(err);
      this.renderError();
      this.renderEngineBadge();
      this.renderResults();
      this.updateStatusLine(`Upstream error: ${this.errorMessage}`);
    }
  }

  private exportCsv(): void {
    const active = this.activeResult();
    if (!active) return;
    exportToolkitCsv(
      'halotools_clustering.csv',
      ['rp_mpc_h', 'wp_1h', 'wp_2h', 'wp_tot', 'xi_tot'],
      active.projected_corr.map((p) => [p.rp_mpc_h, p.wp_1h, p.wp_2h, p.wp_tot, p.xi_tot]),
    );
    this.opts.onNotify?.('Exported halotools CSV', `${active.projected_corr.length} r_p bins`);
  }

  private exportJson(): void {
    const active = this.activeResult();
    if (!active) return;
    const prov = this.currentProvenance();
    const isUpstream = this.activeEngineMode === 'upstream' && this.upstreamResult?.ok;
    exportToolkitJson(
      `halotools_${this.req.preset ?? 'custom'}.json`,
      {
        toolkit: 'halotools',
        engine_mode: prov.mode,
        engine_label: prov.badgeText,
        env_group: this.engineStatus?.env_group ?? 'dyn',
        upstream_version: isUpstream
          ? (this.upstreamResult?.version ?? null)
          : (this.engineStatus?.halomod_version ?? this.engineStatus?.halotools_version ?? null),
        uploaded_file: this.uploadedDataset?.filename ?? null,
        uploaded_rows: this.uploadedDataset?.rowCount ?? 0,
      },
      this.req,
      {
        active_result: active,
        analytical_preview: this.result,
        upstream: isUpstream ? this.upstreamResult : null,
      },
    );
    this.opts.onNotify?.('Exported halotools JSON', prov.badgeText);
  }

  private restoreKpiBar(): void {
    const kpiBar = this.el?.querySelector<HTMLElement>('.ht-kpi-bar');
    if (!kpiBar) return;
    kpiBar.innerHTML = `
      <div class="ht-kpi">
        <div class="ht-kpi-label">n<sub>g</sub> (h<sup>3</sup> Mpc<sup>-3</sup>)</div>
        <div class="ht-kpi-value" id="ht-kpi-ng">--</div>
      </div>
      <div class="ht-kpi">
        <div class="ht-kpi-label">Galaxy Bias b<sub>g</sub>(z)</div>
        <div class="ht-kpi-value" id="ht-kpi-bg">--</div>
      </div>
      <div class="ht-kpi">
        <div class="ht-kpi-label">Satellite Fraction f<sub>sat</sub></div>
        <div class="ht-kpi-value" id="ht-kpi-fsat">--</div>
      </div>
      <div class="ht-kpi">
        <div class="ht-kpi-label">Mean log<sub>10</sub>(M<sub>h</sub>)</div>
        <div class="ht-kpi-value" id="ht-kpi-mh">--</div>
      </div>
      <div class="ht-kpi">
        <div class="ht-kpi-label">r<sub>0</sub> (h<sup>-1</sup> Mpc)</div>
        <div class="ht-kpi-value" id="ht-kpi-r0">--</div>
      </div>
      <div class="ht-kpi">
        <div class="ht-kpi-label">k<sub>1h/2h</sub> (h Mpc<sup>-1</sup>)</div>
        <div class="ht-kpi-value" id="ht-kpi-kcross">--</div>
      </div>
    `;
  }

  private renderColdSkeletons(): void {
    if (!this.el) return;
    const kpiBar = this.el.querySelector<HTMLElement>('.ht-kpi-bar');
    if (kpiBar) {
      kpiBar.innerHTML = `<div style="grid-column: 1 / -1;">${renderSkeletonCardStack({
        label: 'Loading halotools HOD and clustering KPIs',
        cards: [
          { titleWidth: 42, lineWidths: [78, 60], compact: true },
          { titleWidth: 38, lineWidths: [72, 56], compact: true },
        ],
      })}</div>`;
    }
    const scriptPre = this.el.querySelector<HTMLElement>('#ht-script-pre');
    if (scriptPre) {
      scriptPre.innerHTML = renderSkeletonLines({
        label: 'Loading halotools Python script',
        widths: [58, 86, 74, 62],
        includeTitle: true,
        compact: true,
      });
    }
    const bibPre = this.el.querySelector<HTMLElement>('#ht-bibtex-pre');
    if (bibPre) {
      bibPre.innerHTML = renderSkeletonLines({
        label: 'Loading halotools BibTeX citations',
        widths: [52, 80, 68],
        includeTitle: true,
        compact: true,
      });
    }
  }

  private clearColdSkeletons(): void {
    if (!this.el) return;
    this.restoreKpiBar();
    const scriptPre = this.el.querySelector<HTMLElement>('#ht-script-pre');
    if (scriptPre) scriptPre.textContent = 'halotools Python script unavailable.';
    const bibPre = this.el.querySelector<HTMLElement>('#ht-bibtex-pre');
    if (bibPre) bibPre.textContent = 'halotools BibTeX citations unavailable.';
  }

  private async runModel(): Promise<void> {
    if (this.runAbort) this.runAbort.abort();
    this.upstreamAbort?.abort();
    this.upstreamAbort = null;
    this.upstreamRequestGen += 1;
    const controller = new AbortController();
    this.runAbort = controller;
    const gen = ++this.runRequestGen;

    this.errorMessage = null;
    this.renderError();
    this.upstreamResult = null;
    this.activeEngineMode = 'analytical_preview';
    this.renderEngineBadge();
    this.updateStatusLine('Evaluating halo model...');
    if (!this.result) {
      this.renderColdSkeletons();
    }

    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/halotools/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...this.req,
          uploaded_rows: this.uploadedDataset?.rows.slice(0, 250) ?? [],
        }),
        signal: controller.signal,
      });
      const payload = (await resp.json()) as HalotoolsResultPayload & { error?: string };
      if (!resp.ok) {
        throw new Error(payload.error || `HTTP ${resp.status}`);
      }
      if (gen !== this.runRequestGen || !this.isOpenFlag) return;

      this.result = payload;
      this.upstreamResult = null;
      this.activeEngineMode = engineModeOf(payload);
      this.errorMessage = null;
      this.renderError();
      this.renderEngineBadge();
      this.renderResults();
      this.updateStatusLine(
        `Evaluated z=${fmtNum(this.req.redshift, 2)} (${payload.power_spectrum.length} k-bins, ${payload.projected_corr.length} r_p-bins)`,
      );
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return;
      if (gen !== this.runRequestGen || !this.isOpenFlag) return;
      this.result = null;
      this.upstreamResult = null;
      this.activeEngineMode = 'analytical_preview';
      this.errorMessage = err instanceof Error ? err.message : 'Model evaluation failed';
      this.renderError();
      this.renderEngineBadge();
      this.clearResultsUi();
      this.updateStatusLine(`Error: ${this.errorMessage}`);
    }
  }

  private renderError(): void {
    const banner = this.el?.querySelector<HTMLElement>('#ht-error-banner');
    if (!banner) return;
    const msg = this.errorMessage?.trim() ?? '';
    banner.textContent = msg;
    banner.classList.toggle('visible', msg.length > 0);
  }

  private clearResultsUi(): void {
    if (!this.el) return;
    this.clearColdSkeletons();
    for (const canvasSel of ['#ht-canvas-hod', '#ht-canvas-wp', '#ht-canvas-pk']) {
      const canvas = this.el.querySelector<HTMLCanvasElement>(canvasSel);
      const setup = prepareHiDpiCanvas(canvas, { minSize: 16 });
      if (setup) {
        setup.ctx.clearRect(0, 0, setup.w, setup.h);
        setup.ctx.fillStyle = '#0b1020';
        setup.ctx.fillRect(0, 0, setup.w, setup.h);
      }
    }
  }

  private updateStatusLine(text: string): void {
    const el = this.el?.querySelector<HTMLElement>('#ht-status-line');
    if (el) el.textContent = text;
  }

  private renderResults(): void {
    const active = this.activeResult();
    if (!this.el || !active) return;
    if (!this.el.querySelector('#ht-kpi-ng')) {
      this.restoreKpiBar();
    }
    const s = active.summary;
    const setKpi = (sel: string, text: string) => {
      const el = this.el?.querySelector<HTMLElement>(sel);
      if (el) el.textContent = text;
    };
    setKpi('#ht-kpi-ng', fmtSci(s.n_gal_h3_mpc3, 2));
    setKpi('#ht-kpi-bg', fmtNum(s.b_gal, 2));
    setKpi('#ht-kpi-fsat', Number.isFinite(s.f_sat) ? `${(s.f_sat * 100).toFixed(1)}%` : '--');
    setKpi('#ht-kpi-mh', fmtNum(s.mean_log_m_halo, 2));
    setKpi('#ht-kpi-r0', fmtNum(s.r0_mpc_h, 2));
    setKpi('#ht-kpi-kcross', fmtNum(s.k_cross_h_mpc, 2));

    const scriptPre = this.el.querySelector<HTMLElement>('#ht-script-pre');
    if (scriptPre) {
      scriptPre.textContent = active.run_halotools_py || 'halotools Python script unavailable.';
    }

    const bibPre = this.el.querySelector<HTMLElement>('#ht-bibtex-pre');
    if (bibPre) {
      bibPre.textContent = active.bibtex || 'halotools BibTeX citations unavailable.';
    }

    if (this.activeTab === 'charts') {
      this.renderCharts();
    }
  }

  private renderCharts(): void {
    if (this.activeTab === 'lab' || !this.el || !this.activeResult()) return;
    this.drawHodChart();
    this.drawWpChart();
    this.drawPkChart();
  }

  private extractUploadedNumeric(row: Record<string, unknown>, keys: readonly string[]): number | null {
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

  private drawLogPlot(
    canvasSel: string,
    xLabel: string,
    yLabel: string,
    xRange: [number, number],
    yRange: [number, number],
    series: Array<{ label: string; color: string; dashed?: boolean; pts: Array<[number, number]> }>,
    overlayPts: Array<[number, number]> = [],
  ): void {
    const canvas = this.el?.querySelector<HTMLCanvasElement>(canvasSel);
    const setup = prepareHiDpiCanvas(canvas, { minSize: 16 });
    if (!setup) return;
    const { ctx, w, h } = setup;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#0b1020';
    ctx.fillRect(0, 0, w, h);

    const padL = 56;
    const padR = 18;
    const padT = 18;
    const padB = 36;
    const plotW = Math.max(w - padL - padR, 20);
    const plotH = Math.max(h - padT - padB, 20);

    const [lxMin, lxMax] = xRange;
    const [lyMin, lyMax] = yRange;
    const toX = (lx: number) => padL + ((lx - lxMin) / Math.max(lxMax - lxMin, 1e-6)) * plotW;
    const toY = (ly: number) => padT + (1 - (ly - lyMin) / Math.max(lyMax - lyMin, 1e-6)) * plotH;

    // Grid lines
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.16)';
    ctx.lineWidth = 1;
    for (let lx = Math.ceil(lxMin); lx <= Math.floor(lxMax); lx += 1) {
      const px = toX(lx);
      ctx.beginPath();
      ctx.moveTo(px, padT);
      ctx.lineTo(px, padT + plotH);
      ctx.stroke();
    }
    for (let ly = Math.ceil(lyMin); ly <= Math.floor(lyMax); ly += 1) {
      const py = toY(ly);
      ctx.beginPath();
      ctx.moveTo(padL, py);
      ctx.lineTo(padL + plotW, py);
      ctx.stroke();
    }

    // Axes frame
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.45)';
    ctx.strokeRect(padL, padT, plotW, plotH);

    // Tick labels
    ctx.fillStyle = '#94a3b8';
    ctx.font = `11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    for (let lx = Math.ceil(lxMin); lx <= Math.floor(lxMax); lx += 1) {
      ctx.fillText(String(lx), toX(lx), padT + plotH + 14);
    }
    ctx.textAlign = 'right';
    for (let ly = Math.ceil(lyMin); ly <= Math.floor(lyMax); ly += 1) {
      ctx.fillText(String(ly), padL - 6, toY(ly) + 4);
    }

    // Axis titles
    ctx.fillStyle = '#cbd5e1';
    ctx.textAlign = 'center';
    ctx.fillText(xLabel, padL + plotW / 2, h - 6);
    ctx.save();
    ctx.translate(14, padT + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText(yLabel, 0, 0);
    ctx.restore();

    // Curves and legend (clipped to plot box)
    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, plotW, plotH);
    ctx.clip();

    for (const s of series) {
      ctx.strokeStyle = s.color;
      ctx.lineWidth = s.dashed ? 1.6 : 2.2;
      ctx.setLineDash(s.dashed ? [5, 4] : []);
      ctx.beginPath();
      let started = false;
      for (const [lx, ly] of s.pts) {
        if (!Number.isFinite(lx) || !Number.isFinite(ly)) continue;
        const px = toX(lx);
        const py = toY(ly);
        if (!started) {
          ctx.moveTo(px, py);
          started = true;
        } else {
          ctx.lineTo(px, py);
        }
      }
      ctx.stroke();
    }
    ctx.setLineDash([]);

    if (overlayPts.length > 0) {
      ctx.fillStyle = '#fb7185';
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 1.2;
      for (const [lx, ly] of overlayPts) {
        if (!Number.isFinite(lx) || !Number.isFinite(ly)) continue;
        ctx.beginPath();
        ctx.arc(toX(lx), toY(ly), 3.4, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }

    // Legend (top-left inside plot, wrapping cleanly to fit narrow widths)
    const legStartX = padL + 10;
    const legMaxX = padL + plotW - 6;
    let legX = legStartX;
    let legY = padT + 14;
    ctx.font = `11px ${UI_SANS}`;
    ctx.textAlign = 'left';
    for (const s of series) {
      const labelW = ctx.measureText(s.label).width;
      const itemW = 16 + labelW + 14;
      if (legX > legStartX && legX + itemW > legMaxX) {
        legX = legStartX;
        legY += 16;
      }
      if (legY > padT + plotH - 6) break;
      ctx.fillStyle = s.color;
      ctx.fillRect(legX, legY - 4, 12, 3);
      ctx.fillStyle = '#e2e8f0';
      ctx.fillText(s.label, legX + 16, legY);
      legX += itemW;
    }
    ctx.restore();
  }

  private drawHodChart(): void {
    const active = this.activeResult();
    if (!active) return;
    const curve = active.hod_curve;
    const toPts = (fn: (pt: HodMassPoint) => number): Array<[number, number]> =>
      curve
        .map((pt) => [pt.log_m_msun_h, Math.log10(Math.max(fn(pt), 1e-4))] as [number, number])
        .filter(([, ly]) => ly > -3.5);

    const overlay: Array<[number, number]> = [];
    for (const row of this.uploadedDataset?.rows.slice(0, 250) ?? []) {
      let lm = this.extractUploadedNumeric(row, ['log_m_msun_h', 'log10_mass', 'log_m', 'logM', 'M_halo', 'mass']);
      const nt = this.extractUploadedNumeric(row, ['n_tot', 'N_tot', 'n_gal']);
      if (lm !== null && nt !== null && nt > 0) {
        if (lm > 30) lm = Math.log10(lm);
        overlay.push([lm, Math.log10(Math.max(nt, 1e-4))]);
      }
    }

    this.drawLogPlot(
      '#ht-canvas-hod',
      'log\u2081\u2080(M / h\u207b\u00b9 M\u2609)',
      'log\u2081\u2080 <N(M)>',
      [10.5, 15.5],
      [-2.5, 2.5],
      [
        { label: 'Total', color: '#38bdf8', pts: toPts((p) => p.n_tot) },
        { label: 'Central', color: '#10b981', dashed: true, pts: toPts((p) => p.n_cen) },
        { label: 'Satellite', color: '#f59e0b', dashed: true, pts: toPts((p) => p.n_sat) },
      ],
      overlay,
    );
  }

  private drawWpChart(): void {
    const active = this.activeResult();
    if (!active) return;
    const corr = active.projected_corr;
    const toPts = (fn: (pt: ProjectedCorrPoint) => number): Array<[number, number]> =>
      corr
        .map((pt) => [Math.log10(pt.rp_mpc_h), Math.log10(Math.max(fn(pt), 1e-3))] as [number, number])
        .filter(([, ly]) => ly > -2.5);

    const overlay: Array<[number, number]> = [];
    for (const row of this.uploadedDataset?.rows.slice(0, 250) ?? []) {
      const rp = this.extractUploadedNumeric(row, ['rp_mpc_h', 'rp', 'r_p', 'rp_h_mpc']);
      const wp = this.extractUploadedNumeric(row, ['wp_tot', 'wp', 'w_p', 'wp_obs']);
      if (rp !== null && rp > 0 && wp !== null && wp > 0) {
        overlay.push([Math.log10(rp), Math.log10(Math.max(wp, 1e-3))]);
      }
    }

    this.drawLogPlot(
      '#ht-canvas-wp',
      'log\u2081\u2080(r\u209a / h\u207b\u00b9 Mpc)',
      'log\u2081\u2080(w\u209a / h\u207b\u00b9 Mpc)',
      [-1.0, 1.65],
      [-0.5, 3.5],
      [
        { label: 'Total w\u209a', color: '#38bdf8', pts: toPts((p) => p.wp_tot) },
        { label: '1-Halo', color: '#f59e0b', dashed: true, pts: toPts((p) => p.wp_1h) },
        { label: '2-Halo', color: '#a78bfa', dashed: true, pts: toPts((p) => p.wp_2h) },
      ],
      overlay,
    );
  }

  private drawPkChart(): void {
    const active = this.activeResult();
    if (!active) return;
    const pk = active.power_spectrum;
    const toPts = (fn: (pt: PowerSpectrumPoint) => number): Array<[number, number]> =>
      pk
        .map((pt) => [Math.log10(pt.k_h_mpc), Math.log10(Math.max(fn(pt), 1e-4))] as [number, number])
        .filter(([, ly]) => ly > -3.5);

    const overlay: Array<[number, number]> = [];
    for (const row of this.uploadedDataset?.rows.slice(0, 250) ?? []) {
      const k = this.extractUploadedNumeric(row, ['k_h_mpc', 'k', 'k_mpc_h']);
      const pgg = this.extractUploadedNumeric(row, ['p_gg', 'pk', 'P_gg', 'P_k']);
      if (k !== null && k > 0 && pgg !== null && pgg > 0) {
        overlay.push([Math.log10(k), Math.log10(Math.max(pgg, 1e-4))]);
      }
    }

    this.drawLogPlot(
      '#ht-canvas-pk',
      'log\u2081\u2080(k / h Mpc\u207b\u00b9)',
      'log\u2081\u2080(P(k) / h\u207b\u00b3 Mpc\u00b3)',
      [-3.0, 1.5],
      [0.0, 5.5],
      [
        { label: 'Total P_gg', color: '#38bdf8', pts: toPts((p) => p.p_gg) },
        { label: '1-Halo', color: '#f59e0b', dashed: true, pts: toPts((p) => p.p_1h) },
        { label: '2-Halo', color: '#a78bfa', dashed: true, pts: toPts((p) => p.p_2h) },
        { label: 'Linear Matter', color: '#64748b', dashed: true, pts: toPts((p) => p.p_lin) },
      ],
      overlay,
    );
  }

  private copyText(text: string, label: string): void {
    void copyTextToClipboard(text).then((ok) => {
      if (ok) {
        this.opts.onNotify?.(`Copied ${label}`);
      } else {
        this.opts.onNotify?.(`Clipboard unavailable — unable to copy ${label}`);
      }
    });
  }

  private downloadText(content: string, filename: string, mime: string): void {
    downloadTextFile(content, filename, mime);
    this.opts.onNotify?.(`Downloaded ${filename}`);
  }
}
