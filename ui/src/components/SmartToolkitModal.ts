import { triggerBlobDownload } from '../lib/exportUtils';
import { API_BASE } from '../api/client';
import { observeElementResize, prepareHiDpiCanvas } from '../utils/canvasHiDpi';
import { escapeHtml } from '../utils/mathFormat';
import { UI_SANS } from '../utils/typography';
import { uisfx } from '../utils/uisfx';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { LabView } from './LabView';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
import {
  TOOLKIT_UPLOAD_ACCEPT,
  exportToolkitCsv,
  exportToolkitJson,
  findMatchingColumn,
  formatEngineProvenance,
  parseUploadedToolkitFile,
  triggerToolkitEnvInstall,
  type EngineProvenanceMode,
  type UploadedToolkitDataset,
} from '../lib/toolkitRealTools';
export interface SmartPhotometryInput {
  band: string;
  flux_ujy: number;
  err_ujy: number;
  wavelength_um?: number;
  instrument?: string;
}

export interface SmartModelParams {
  log10_m_star: number;
  log10_sfr: number;
  f_agn: number;
  tau_v: number;
  inclination_deg: number;
}

export interface SmartToolkitRequest {
  preset_id: string;
  redshift: number;
  initial_params: SmartModelParams;
  photometry: SmartPhotometryInput[];
  snr_synth: number;
  n_walkers: number;
  n_steps: number;
  burn_in_frac: number;
  seed: number;
}

export interface SmartPreset {
  id: string;
  name: string;
  summary: string;
  request: SmartToolkitRequest;
}

export interface SmartBridgeStatus {
  toolkit_id: string;
  native_available: boolean;
  native_engine: string;
  python_bridge_available: boolean;
  smart_installed: boolean;
  emcee_installed: boolean;
  astropy_installed: boolean;
  smart_version: string | null;
  install_command: string;
  probe_note: string;
}

export interface SmartSedPoint {
  wavelength_obs_um: number;
  wavelength_rest_um: number;
  total_ujy: number;
  starburst_ujy: number;
  agn_torus_ujy: number;
  cirrus_host_ujy: number;
}

export interface SmartPhotometryPoint {
  band: string;
  instrument: string;
  wavelength_um: number;
  obs_flux_ujy: number;
  obs_err_ujy: number;
  model_flux_ujy: number;
  starburst_flux_ujy: number;
  agn_flux_ujy: number;
  cirrus_flux_ujy: number;
  residual_sigma: number;
  synthetic: boolean;
}

export interface SmartParamPosterior {
  name: string;
  label: string;
  unit: string;
  best_fit: number;
  p16: number;
  p50: number;
  p84: number;
  mean: number;
  std: number;
  prior_min: number;
  prior_max: number;
  hist_centers: number[];
  hist_density: number[];
}

export interface SmartPosteriorSample {
  log10_m_star: number;
  log10_sfr: number;
  f_agn: number;
  tau_v: number;
  inclination_deg: number;
  log_prob: number;
}

export interface SmartFitDiagnostics {
  chi2: number;
  dof: number;
  reduced_chi2: number;
  aic: number;
  bic: number;
  acceptance_rate: number;
  n_walkers: number;
  n_steps: number;
  n_burn_in: number;
  n_posterior_draws: number;
  luminosity_distance_mpc: number;
  log10_l_ir_lsun: number;
  log10_l_agn_lsun: number;
  log10_l_sb_lsun: number;
  log10_ssfr_yr_inv: number;
  silicate_9p7_strength: number;
}

export interface SmartToolkitResult {
  toolkit_id: string;
  engine: string;
  preset_id: string;
  redshift: number;
  synthetic_photometry_used: boolean;
  best_fit: SmartModelParams;
  diagnostics: SmartFitDiagnostics;
  posteriors: SmartParamPosterior[];
  corner_samples: SmartPosteriorSample[];
  photometry: SmartPhotometryPoint[];
  sed_curve: SmartSedPoint[];
  presets: SmartPreset[];
  run_smart_py: string;
  bibtex: string;
}

export interface SmartToolkitModalCallbacks {
  onNotify?: (title: string, subtitle?: string) => void;
  onPopOut?: () => void;
}

export const SMART_PRESET_IDS = [
  'ceers_obscured_agn',
  'jwst_highz_starburst',
  'little_red_dot_z5',
  'local_ulirg_arp220',
  'z11_primordial_break',
] as const;

export function defaultSmartRequest(): SmartToolkitRequest {
  return {
    preset_id: 'ceers_obscured_agn',
    redshift: 2.4,
    initial_params: {
      log10_m_star: 10.65,
      log10_sfr: 2.05,
      f_agn: 0.42,
      tau_v: 5.2,
      inclination_deg: 72.0,
    },
    photometry: [],
    snr_synth: 14.0,
    n_walkers: 16,
    n_steps: 320,
    burn_in_frac: 0.35,
    seed: 240,
  };
}

export function fmtFinite(v: number, digits = 2): string {
  if (!Number.isFinite(v)) return '--';
  const s = Math.abs(v).toFixed(digits);
  return v < 0 ? `\u2212${s}` : s;
}

export function fmtSci(v: number, digits = 2): string {
  if (!Number.isFinite(v)) return '--';
  return v.toExponential(digits);
}

type SmartTab = 'sed' | 'corner' | 'tables' | 'export' | 'lab';

const PRESET_MAP: Record<string, { name: string; req: SmartToolkitRequest }> = {
  ceers_obscured_agn: {
    name: 'CEERS z=2.4 Obscured AGN + Starburst',
    req: defaultSmartRequest(),
  },
  jwst_highz_starburst: {
    name: 'REBELS z=6.8 Dusty Starburst',
    req: {
      preset_id: 'jwst_highz_starburst',
      redshift: 6.8,
      initial_params: { log10_m_star: 9.85, log10_sfr: 1.95, f_agn: 0.08, tau_v: 2.6, inclination_deg: 42.0 },
      photometry: [],
      snr_synth: 12.0,
      n_walkers: 16,
      n_steps: 320,
      burn_in_frac: 0.35,
      seed: 680,
    },
  },
  little_red_dot_z5: {
    name: 'JWST z=5.2 Little Red Dot AGN',
    req: {
      preset_id: 'little_red_dot_z5',
      redshift: 5.2,
      initial_params: { log10_m_star: 9.6, log10_sfr: 1.2, f_agn: 0.68, tau_v: 4.1, inclination_deg: 48.0 },
      photometry: [],
      snr_synth: 12.0,
      n_walkers: 16,
      n_steps: 320,
      burn_in_frac: 0.35,
      seed: 520,
    },
  },
  local_ulirg_arp220: {
    name: 'Arp 220 z=0.018 Local ULIRG',
    req: {
      preset_id: 'local_ulirg_arp220',
      redshift: 0.018,
      initial_params: { log10_m_star: 10.9, log10_sfr: 2.35, f_agn: 0.14, tau_v: 11.5, inclination_deg: 64.0 },
      photometry: [],
      snr_synth: 18.0,
      n_walkers: 16,
      n_steps: 320,
      burn_in_frac: 0.35,
      seed: 220,
    },
  },
  z11_primordial_break: {
    name: 'JADES z=11.4 Lyman-Break Galaxy',
    req: {
      preset_id: 'z11_primordial_break',
      redshift: 11.4,
      initial_params: { log10_m_star: 8.85, log10_sfr: 1.15, f_agn: 0.05, tau_v: 0.35, inclination_deg: 30.0 },
      photometry: [],
      snr_synth: 10.0,
      n_walkers: 16,
      n_steps: 320,
      burn_in_frac: 0.35,
      seed: 1140,
    },
  },
};

const PARAM_SHORT_LABELS = ['log\u2081\u2080 M*', 'log\u2081\u2080 SFR', 'f_AGN', '\u03C4_V', 'i (\u00B0)'];

const KNOWN_SMART_FILTERS = new Set([
  'HST_F435W', 'HST_F606W', 'HST_F814W', 'HST_F125W', 'HST_F160W',
  'F090W', 'F115W', 'F150W', 'F200W', 'F277W', 'F356W', 'F444W',
  'F560W', 'F770W', 'F1000W', 'F1280W', 'F1500W', 'F1800W', 'F2100W', 'F2550W',
  'ALMA_B7', 'ALMA_B6', 'ALMA_B4',
]);

function formatPow10Unicode(exp: number): string {
  const sup: Record<string, string> = {
    '-': '\u207B',
    '0': '\u2070',
    '1': '\u00B9',
    '2': '\u00B2',
    '3': '\u00B3',
    '4': '\u2074',
    '5': '\u2075',
    '6': '\u2076',
    '7': '\u2077',
    '8': '\u2078',
    '9': '\u2079',
  };
  const chars = String(exp)
    .split('')
    .map((c) => sup[c] ?? c)
    .join('');
  return `10${chars}`;
}

export class SmartToolkitModal {
  private _rovingTablistCleanups: Array<() => void> = [];
  private _bindRovingTablists(): void {
    this._unbindRovingTablists();
    const root = this.dialog ?? this.el;
    if (typeof root?.querySelectorAll !== 'function') return;
    this._rovingTablistCleanups = Array.from(
      root.querySelectorAll<HTMLElement>('[role="tablist"]'),
    ).map((tl) => bindRovingTablist(tl));
  }
  private _unbindRovingTablists(): void {
    if (Array.isArray(this._rovingTablistCleanups)) {
      for (const fn of this._rovingTablistCleanups) fn();
    }
    this._rovingTablistCleanups = [];
  }
  public readonly el: HTMLElement;
  private focusTrap: ModalFocusTrap | null = null;
  private readonly cb: SmartToolkitModalCallbacks;
  private overlay: HTMLDivElement | null = null;
  private dialog: HTMLDivElement | null = null;
  private previousFocus: HTMLElement | null = null;
  private isOpenState = false;
  private isPopout = false;
  private activeTab: SmartTab = 'sed';
  private labView: LabView | null = null;
  private req: SmartToolkitRequest = defaultSmartRequest();
  private result: SmartToolkitResult | null = null;
  private bridgeStatus: SmartBridgeStatus | null = null;
  private rtUpstreamAvailable = false;
  private rtUpstreamVersion: string | null = null;
  private activeEngineMode: EngineProvenanceMode = 'analytical_preview';
  private upstreamResult: Record<string, unknown> | null = null;
  private uploadedDataset: UploadedToolkitDataset | null = null;
  private uploadedPhotometry: SmartPhotometryInput[] = [];
  private installBusy = false;
  private isRunning = false;
  private errorMessage: string | null = null;
  private runAbort: AbortController | null = null;
  private statusAbort: AbortController | null = null;
  private runRequestGen = 0;
  private statusRequestGen = 0;
  private resizeObservers: ResizeObserver[] = [];

  constructor(cb: SmartToolkitModalCallbacks = {}) {
    this.cb = cb;
    this.el = document.createElement('div');
  }

  public isOpen(): boolean {
    return this.isOpenState;
  }

  private syncTabState(): void {
    if (!this.dialog) return;
    const tabs = Array.from(this.dialog.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    syncRovingTablistState(tabs, (tab) => tab.dataset.tab === this.activeTab);
  }

  public open(opts?: { popout?: boolean; presetId?: string | null }): void {
    this.isPopout = Boolean(opts?.popout);
    if (!this.overlay) {
      this.ensureStyles();
      this.buildDom();
    }
    if (!this.overlay || !this.dialog) return;
    const requestedPreset = opts?.presetId?.trim();
    if (requestedPreset && PRESET_MAP[requestedPreset]) {
      this.req = structuredClone(PRESET_MAP[requestedPreset].req);
      this.uploadedDataset = null;
      this.uploadedPhotometry = [];
      this.activeEngineMode = 'analytical_preview';
      this.upstreamResult = null;
      this.result = null;
      this.syncReqToInputs();
      this.syncUploadUi();
      this.renderEngineBadge();
    }
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.previousFocus =
      active && active !== document.body && active !== document.documentElement && !this.dialog.contains(active)
        ? active
        : null;
    this.isOpenState = true;
    this.overlay.classList.toggle('sm-tk-popout', this.isPopout);
    this.overlay.classList.add('open');
    this.overlay.setAttribute('aria-hidden', 'false');
    (this.focusTrap ??= new ModalFocusTrap(this.dialog, {
      onEscape: () => {
        if (this.isOpenState && !this.isPopout) this.close();
      },
    })).activate();
    this._bindRovingTablists();
    this.syncTabState();
    uisfx.play('popover-open');
    this.attachResizeObservers();
    void this.fetchBridgeStatus();
    if (!this.result) {
      void this.runFit();
    }
    if (this.activeTab === 'lab') {
      this.renderActiveView();
      this.dialog.querySelector<HTMLButtonElement>('#sm-tk-tab-lab')?.focus();
    } else {
      if (this.result) {
        this.renderActiveView();
      }
      const closeBtn = this.dialog.querySelector<HTMLButtonElement>('[data-action="close"]');
      closeBtn?.focus();
    }
  }

  public close(opts?: { silent?: boolean }): void {
    this.disposeLabView();
    if (!this.isOpenState) return;
    this.isOpenState = false;
    this._unbindRovingTablists();
    this.abortPendingRequests();
    this.detachResizeObservers();
    if (this.overlay) {
      this.overlay.classList.remove('open');
      this.overlay.setAttribute('aria-hidden', 'true');
    }
    this.focusTrap?.deactivate({ restoreFocus: false });
    if (
      !opts?.silent &&
      this.previousFocus &&
      this.previousFocus !== document.body &&
      this.previousFocus !== document.documentElement &&
      document.contains(this.previousFocus)
    ) {
      this.previousFocus.focus();
    }
    this.previousFocus = null;
    if (!opts?.silent) uisfx.play('popover-close');
  }

  public destroy(): void {
    this._unbindRovingTablists();
    this.disposeLabView();
    this.focusTrap?.destroy();
    this.focusTrap = null;
    this.isOpenState = false;
    this.abortPendingRequests();
    this.detachResizeObservers();
    this.overlay?.remove();
    this.el.remove();
    this.overlay = null;
    this.dialog = null;
  }

  private abortPendingRequests(): void {
    this.runAbort?.abort();
    this.runAbort = null;
    this.statusAbort?.abort();
    this.statusAbort = null;
  }

  private ensureStyles(): void {
    if (document.getElementById('sm-tk-styles')) return;
    const style = document.createElement('style');
    style.id = 'sm-tk-styles';
    style.textContent = `
      .sm-tk-overlay {
        position: fixed; inset: 0; z-index: var(--z-modal);
        display: none; align-items: center; justify-content: center;
        background: rgba(6, 10, 20, 0.76);
        backdrop-filter: blur(8px);
        padding: 18px;
      }
      .sm-tk-overlay.open { display: flex; }
      .sm-tk-overlay.sm-tk-popout { padding: 0; background: #070d19; }
      .sm-tk-dialog {
        width: min(1320px, 96vw); height: min(860px, 92vh);
        display: flex; flex-direction: column; overflow: hidden;
        border-radius: 14px;
        background: #0b1324;
        border: 1px solid rgba(148, 163, 184, 0.24);
        color: #e2e8f0;
        box-shadow: 0 24px 64px rgba(0, 0, 0, 0.55);
        font-family: var(--font-sans);
      }
      .sm-tk-overlay.sm-tk-popout .sm-tk-dialog {
        width: 100vw; height: var(--vh, 100vh); border-radius: 0; border: none;
      }
      .sm-tk-header {
        display: flex; align-items: center; justify-content: space-between;
        gap: 12px; padding: 14px 18px;
        background: linear-gradient(90deg, rgba(245, 158, 11, 0.14), rgba(168, 85, 247, 0.12));
        border-bottom: 1px solid rgba(148, 163, 184, 0.2);
      }
      .sm-tk-title-wrap { display: flex; flex-direction: column; gap: 3px; }
      .sm-tk-title { margin: 0; font-size: 16px; font-weight: 700; color: #f8fafc; letter-spacing: 0.01em; }
      .sm-tk-subtitle { font-size: 12px; color: #94a3b8; }
      .sm-tk-header-actions { display: flex; align-items: center; gap: 8px; }
      .sm-tk-badge {
        display: inline-flex; align-items: center; gap: 6px;
        padding: 4px 10px; border-radius: 999px; font-size: 11px; font-weight: 600;
        background: rgba(16, 185, 129, 0.16); color: #6ee7b7;
        border: 1px solid rgba(16, 185, 129, 0.35);
      }
      .sm-tk-btn {
        cursor: pointer; min-height: 24px; min-width: 24px; border-radius: 8px; padding: 6px 12px;
        font-size: 12px; font-weight: 600;
        background: rgba(30, 41, 59, 0.85); color: #e2e8f0;
        border: 1px solid rgba(148, 163, 184, 0.28);
        transition: background 0.15s ease, border-color 0.15s ease;
      }
      .sm-tk-btn:hover { background: rgba(51, 65, 85, 0.95); border-color: rgba(245, 158, 11, 0.55); }
      .sm-tk-btn:focus-visible, .sm-tk-tab:focus-visible, .sm-tk-input:focus-visible, .sm-tk-select:focus-visible {
        outline: 2px solid #f59e0b; outline-offset: 2px;
      }
      .sm-tk-btn-primary {
        background: #0369a1;
        color: #ffffff; border-color: #0369a1;
      }
      .sm-tk-btn-primary:hover { background: #075985; border-color: #075985; }
      .sm-tk-body {
        flex: 1; min-height: 0; display: grid; grid-template-columns: 310px 1fr;
      }
      .sm-tk-body.sm-tk-body-lab {
        grid-template-columns: 1fr;
      }
      .sm-tk-body.sm-tk-body-lab .sm-tk-sidebar,
      .sm-tk-body.sm-tk-body-lab .sm-tk-kpis,
      .sm-tk-body.sm-tk-body-lab [data-slot="error-box"],
      .sm-tk-body.sm-tk-body-lab [data-slot="upstream-banner"] {
        display: none;
      }
      .sm-tk-dialog.sm-tk-mode-lab [data-slot="bridge-badge"],
      .sm-tk-dialog.sm-tk-mode-lab [data-action="install-env"],
      .sm-tk-dialog.sm-tk-mode-lab [data-action="run-upstream"] {
        display: none !important;
      }
      .sm-tk-lab-pane {
        flex: 1; min-height: 0; display: flex; flex-direction: column;
      }
      .sm-tk-lab-pane[hidden] {
        display: none;
      }
      .sm-tk-sidebar {
        padding: 14px; overflow-y: auto;
        border-right: 1px solid rgba(148, 163, 184, 0.18);
        background: rgba(15, 23, 42, 0.55);
        display: flex; flex-direction: column; gap: 12px;
      }
      .sm-tk-field { display: flex; flex-direction: column; gap: 5px; }
      .sm-tk-label {
        display: flex; justify-content: space-between; font-size: 11.5px; font-weight: 600; color: #cbd5e1;
      }
      .sm-tk-select, .sm-tk-input {
        width: 100%; box-sizing: border-box; min-height: 24px;
        padding: 7px 9px; border-radius: 7px; font-size: 12.5px;
        background: #0f172a; color: #f1f5f9;
        border: 1px solid rgba(148, 163, 184, 0.28);
      }
      .sm-tk-grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
      .sm-tk-main {
        display: flex; flex-direction: column; min-width: 0; min-height: 0; overflow: hidden;
      }
      .sm-tk-kpis {
        display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 8px;
        padding: 10px 14px; border-bottom: 1px solid rgba(148, 163, 184, 0.16);
      }
      .sm-tk-kpi {
        padding: 8px 10px; border-radius: 8px;
        background: rgba(15, 23, 42, 0.72);
        border: 1px solid rgba(148, 163, 184, 0.18);
      }
      .sm-tk-kpi-label { font-size: 10.5px; color: #94a3b8; text-transform: uppercase; letter-spacing: 0.04em; }
      .sm-tk-kpi-val { font-size: 14px; font-weight: 700; color: #f8fafc; margin-top: 2px; font-variant-numeric: tabular-nums; }
      .sm-tk-tabs {
        display: flex; gap: 6px; padding: 8px 14px;
        border-bottom: 1px solid rgba(148, 163, 184, 0.16);
      }
      .sm-tk-tab {
        cursor: pointer; min-height: 24px; min-width: 24px; padding: 6px 12px; border-radius: 7px; font-size: 12px; font-weight: 600;
        background: transparent; color: #94a3b8; border: 1px solid transparent;
      }
      .sm-tk-tab[aria-selected="true"] {
        background: rgba(245, 158, 11, 0.18); color: #fcd34d; border-color: rgba(245, 158, 11, 0.42);
      }
      .sm-tk-panel {
        flex: 1; min-height: 0; padding: 12px 14px; overflow-y: auto; display: flex; flex-direction: column;
      }
      .sm-tk-canvas-wrap {
        position: relative; flex: 1; min-height: 360px; width: 100%;
        border-radius: 10px; overflow: hidden;
        background: #070d19; border: 1px solid rgba(148, 163, 184, 0.18);
      }
      .sm-tk-canvas { width: 100%; height: 100%; display: block; }
      .sm-tk-skeleton-layer {
        position: absolute; inset: 0; z-index: 2; padding: 16px;
        display: flex; flex-direction: column; justify-content: center;
        background: #070d19;
      }
      .sm-tk-skeleton-layer[hidden] { display: none; }
      .sm-tk-table {
        width: 100%; border-collapse: collapse; font-size: 12px; margin-bottom: 14px;
        font-variant-numeric: tabular-nums;
      }
      .sm-tk-table th, .sm-tk-table td {
        text-align: left; padding: 6px 8px;
        border-bottom: 1px solid rgba(148, 163, 184, 0.15);
      }
      .sm-tk-table th { color: #cbd5e1; font-weight: 600; background: rgba(15, 23, 42, 0.65); }
      .sm-tk-code {
        margin: 0; padding: 12px; border-radius: 8px; overflow: auto; max-height: 300px;
        background: #070d19; color: #e2e8f0; border: 1px solid rgba(148, 163, 184, 0.2);
        font-family: var(--font-mono); font-size: 11.5px; line-height: 1.45;
      }
      .sm-tk-error {
        padding: 10px 12px; border-radius: 8px; font-size: 12px;
        background: rgba(239, 68, 68, 0.15); color: #fca5a5;
        border: 1px solid rgba(239, 68, 68, 0.4); margin-bottom: 10px;
      }
      .sm-tk-export-row { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }

      /* Light Theme WCAG 2.2 AA (>= 4.5:1 contrast) */
      [data-theme="light"] .sm-tk-dialog {
        background: #f8fafc; color: #0f172a; border-color: #cbd5e1;
      }
      [data-theme="light"] .sm-tk-header {
        background: linear-gradient(90deg, rgba(217, 119, 6, 0.12), rgba(126, 34, 206, 0.08));
        border-bottom-color: #cbd5e1;
      }
      [data-theme="light"] .sm-tk-title { color: #0f172a; }
      [data-theme="light"] .sm-tk-subtitle { color: #334155; }
      [data-theme="light"] .sm-tk-badge {
        background: #dcfce7; color: #14532d; border-color: #86efac;
      }
      [data-theme="light"] .sm-tk-btn {
        background: #ffffff; color: #0f172a; border-color: #94a3b8;
      }
      [data-theme="light"] .sm-tk-btn-primary {
        background: #0369a1; color: #ffffff; border-color: #0369a1;
      }
      [data-theme="light"] .sm-tk-btn-primary:hover {
        background: #075985; border-color: #075985;
      }
      [data-theme="light"] .sm-tk-sidebar {
        background: #f1f5f9; border-right-color: #cbd5e1;
      }
      [data-theme="light"] .sm-tk-label { color: #1e293b; }
      [data-theme="light"] .sm-tk-select, [data-theme="light"] .sm-tk-input {
        background: #ffffff; color: #0f172a; border-color: #94a3b8;
      }
      [data-theme="light"] .sm-tk-kpi {
        background: #ffffff; border-color: #cbd5e1;
      }
      [data-theme="light"] .sm-tk-kpi-label { color: #475569; }
      [data-theme="light"] .sm-tk-kpi-val { color: #0f172a; }
      [data-theme="light"] .sm-tk-tab { color: #334155; }
      [data-theme="light"] .sm-tk-tab[aria-selected="true"] {
        background: #fef3c7; color: #78350f; border-color: #d97706;
      }
      [data-theme="light"] .sm-tk-canvas-wrap {
        background: #ffffff; border-color: #cbd5e1;
      }
      [data-theme="light"] .sm-tk-skeleton-layer {
        background: #ffffff;
      }
      [data-theme="light"] .sm-tk-table th { background: #e2e8f0; color: #0f172a; }
      [data-theme="light"] .sm-tk-code { background: #f1f5f9; color: #0f172a; border-color: #cbd5e1; }
      [data-theme="light"] .sm-tk-error { background: #fee2e2; color: #991b1b; border-color: #f87171; }

      @media (max-width: 900px) {
        .sm-tk-body { grid-template-columns: 1fr; }
        .sm-tk-kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      }
      @media (prefers-reduced-motion: reduce) {
        .sm-tk-btn, .sm-tk-tab { transition: none; animation: none; }
      }
    `;
    document.head.appendChild(style);
  }

  private buildDom(): void {
    const overlay = document.createElement('div');
    overlay.className = 'sm-tk-overlay';
    overlay.setAttribute('aria-hidden', 'true');
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay && !this.isPopout) this.close();
    });

    const dialog = document.createElement('div');
    dialog.className = 'sm-tk-dialog';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-labelledby', 'sm-tk-heading');

    const presetOptions = SMART_PRESET_IDS.map(
      (id) => `<option value="${id}">${escapeHtml(PRESET_MAP[id].name)}</option>`,
    ).join('');

    dialog.innerHTML = `
      <div class="sm-tk-header">
        <div class="sm-tk-title-wrap">
          <h2 id="sm-tk-heading" class="sm-tk-title">SMART Radiative-Transfer Bayesian MCMC SED Fitter</h2>
          <div class="sm-tk-subtitle">JWST NIRCam / MIRI + HST / ALMA Starburst, AGN Torus, and Cirrus-Host Decomposition (z = 0 to 15)</div>
        </div>
        <div class="sm-tk-header-actions">
          <span class="sm-tk-badge" data-slot="bridge-badge" data-tooltip="Engine provenance status">Analytical Preview</span>
          <button type="button" class="sm-tk-btn" data-cursor="pointer" data-action="install-env" style="display:none;" data-tooltip="Install SMART backend package">Install smart</button>
          <button type="button" class="sm-tk-btn" data-cursor="pointer" data-action="run-upstream" style="display:none;" data-tooltip="Execute with real upstream SMART radiative-transfer code">Run Upstream</button>
          <button type="button" class="sm-tk-btn" data-cursor="pointer" data-action="popout" data-tooltip="Open SMART in a dedicated browser window">Pop Out</button>
          <button type="button" class="sm-tk-btn" data-cursor="pointer" data-action="close" data-tooltip="Close SMART toolkit modal">Close</button>
        </div>
      </div>
      <div class="sm-tk-body">
        <aside class="sm-tk-sidebar">
          <div class="sm-tk-field">
            <label class="sm-tk-label" for="sm-tk-preset">JWST-Era Galaxy Preset</label>
            <select id="sm-tk-preset" class="sm-tk-select" data-cursor="pointer" data-input="preset">${presetOptions}</select>
          </div>
          <div class="sm-tk-field">
            <label class="sm-tk-label" for="sm-tk-z"><span>Redshift z</span><span data-slot="z-val">${this.req.redshift.toFixed(2)}</span></label>
            <input id="sm-tk-z" class="sm-tk-input" type="range" data-cursor="pointer" min="0" max="15" step="0.05" value="${this.req.redshift}" data-input="redshift" />
          </div>
          <div class="sm-tk-grid2">
            <div class="sm-tk-field">
              <label class="sm-tk-label" for="sm-tk-mstar">log\u2081\u2080(M* / M\u2609)</label>
              <input id="sm-tk-mstar" class="sm-tk-input" type="number" min="7.0" max="12.5" step="0.05" value="${this.req.initial_params.log10_m_star}" data-input="log10_m_star" />
            </div>
            <div class="sm-tk-field">
              <label class="sm-tk-label" for="sm-tk-sfr">log\u2081\u2080(SFR)</label>
              <input id="sm-tk-sfr" class="sm-tk-input" type="number" min="-1.5" max="4.0" step="0.05" value="${this.req.initial_params.log10_sfr}" data-input="log10_sfr" />
            </div>
          </div>
          <div class="sm-tk-grid2">
            <div class="sm-tk-field">
              <label class="sm-tk-label" for="sm-tk-fagn">AGN Fraction f_AGN</label>
              <input id="sm-tk-fagn" class="sm-tk-input" type="number" min="0.0" max="0.98" step="0.02" value="${this.req.initial_params.f_agn}" data-input="f_agn" />
            </div>
            <div class="sm-tk-field">
              <label class="sm-tk-label" for="sm-tk-tauv">Dust Depth \u03C4_V</label>
              <input id="sm-tk-tauv" class="sm-tk-input" type="number" min="0.05" max="25.0" step="0.1" value="${this.req.initial_params.tau_v}" data-input="tau_v" />
            </div>
          </div>
          <div class="sm-tk-grid2">
            <div class="sm-tk-field">
              <label class="sm-tk-label" for="sm-tk-inc">Inclination i (\u00B0)</label>
              <input id="sm-tk-inc" class="sm-tk-input" type="number" min="0" max="90" step="1" value="${this.req.initial_params.inclination_deg}" data-input="inclination_deg" />
            </div>
            <div class="sm-tk-field">
              <label class="sm-tk-label" for="sm-tk-snr">Mock SNR / Band</label>
              <input id="sm-tk-snr" class="sm-tk-input" type="number" min="3" max="100" step="1" value="${this.req.snr_synth}" data-input="snr_synth" />
            </div>
          </div>
          <div class="sm-tk-grid2">
            <div class="sm-tk-field">
              <label class="sm-tk-label" for="sm-tk-walkers">MCMC Walkers</label>
              <input id="sm-tk-walkers" class="sm-tk-input" type="number" min="8" max="32" step="2" value="${this.req.n_walkers}" data-input="n_walkers" />
            </div>
            <div class="sm-tk-field">
              <label class="sm-tk-label" for="sm-tk-steps">MCMC Steps</label>
              <input id="sm-tk-steps" class="sm-tk-input" type="number" min="100" max="1200" step="20" value="${this.req.n_steps}" data-input="n_steps" />
            </div>
          </div>
          <div class="sm-tk-grid2">
            <div class="sm-tk-field">
              <label class="sm-tk-label" for="sm-tk-burnin">Burn-in Frac</label>
              <input id="sm-tk-burnin" class="sm-tk-input" type="number" min="0.1" max="0.6" step="0.05" value="${this.req.burn_in_frac}" data-input="burn_in_frac" />
            </div>
            <div class="sm-tk-field">
              <label class="sm-tk-label" for="sm-tk-seed">Deterministic Seed</label>
              <input id="sm-tk-seed" class="sm-tk-input" type="number" min="1" max="999999" step="1" value="${this.req.seed}" data-input="seed" />
            </div>
          </div>
          <button type="button" class="sm-tk-btn sm-tk-btn-primary" data-cursor="pointer" data-action="run" data-tooltip="Run seeded affine-invariant ensemble MCMC radiative-transfer SED fit">Run Bayesian MCMC Fit</button>
          <div class="sm-tk-field">
            <label class="sm-tk-label" for="sm-tk-upload-input">User Photometry (CSV / FITS / JSON / DAT)</label>
            <input id="sm-tk-upload-input" type="file" accept="${TOOLKIT_UPLOAD_ACCEPT}" data-input="upload-file" style="display:none;" />
            <div style="display:flex;gap:6px;">
              <button type="button" class="sm-tk-btn" data-cursor="pointer" data-action="upload-file" style="flex:1;" data-tooltip="Upload observed photometry table">Upload Data</button>
              <button type="button" class="sm-tk-btn" data-cursor="pointer" data-action="clear-upload" style="display:none;">Clear</button>
            </div>
            <div class="sm-tk-subtitle" data-slot="upload-status">No user photometry loaded</div>
          </div>
          <div class="sm-tk-export-row">
            <button type="button" class="sm-tk-btn" data-cursor="pointer" data-action="export-csv" data-tooltip="Download photometry and posterior credible intervals as CSV">Export CSV</button>
            <button type="button" class="sm-tk-btn" data-cursor="pointer" data-action="export-json" data-tooltip="Download full RT-SED and MCMC posterior payload as JSON">Export JSON</button>
            <button type="button" class="sm-tk-btn" data-cursor="pointer" data-action="export-py" data-tooltip="Download canonical ch-var/SMART Python script">Export Python</button>
          </div>
        </aside>
        <section class="sm-tk-main">
          <div class="sm-tk-kpis" data-slot="kpis">
            <div class="sm-tk-kpi"><div class="sm-tk-kpi-label">log\u2081\u2080(M* / M\u2609)</div><div class="sm-tk-kpi-val" data-kpi="mstar">--</div></div>
            <div class="sm-tk-kpi"><div class="sm-tk-kpi-label">log\u2081\u2080(SFR)</div><div class="sm-tk-kpi-val" data-kpi="sfr">--</div></div>
            <div class="sm-tk-kpi"><div class="sm-tk-kpi-label">f_AGN</div><div class="sm-tk-kpi-val" data-kpi="fagn">--</div></div>
            <div class="sm-tk-kpi"><div class="sm-tk-kpi-label">Reduced \u03C7\u00B2</div><div class="sm-tk-kpi-val" data-kpi="chi2">--</div></div>
            <div class="sm-tk-kpi"><div class="sm-tk-kpi-label">log\u2081\u2080(L_IR / L\u2609)</div><div class="sm-tk-kpi-val" data-kpi="lir">--</div></div>
          </div>
          <div class="sm-tk-tabs" role="tablist" aria-label="SMART Analysis Views">
            <button type="button" id="sm-tk-tab-sed" class="sm-tk-tab" data-cursor="pointer" role="tab" aria-selected="true" aria-controls="sm-tk-panel-sed" tabindex="0" data-tab="sed">RT-SED &amp; Components</button>
            <button type="button" id="sm-tk-tab-corner" class="sm-tk-tab" data-cursor="pointer" role="tab" aria-selected="false" aria-controls="sm-tk-panel-corner" tabindex="-1" data-tab="corner">Posterior Corner &amp; Marginals</button>
            <button type="button" id="sm-tk-tab-tables" class="sm-tk-tab" data-cursor="pointer" role="tab" aria-selected="false" aria-controls="sm-tk-panel-tables" tabindex="-1" data-tab="tables">Credible Intervals &amp; Bands</button>
            <button type="button" id="sm-tk-tab-export" class="sm-tk-tab" data-cursor="pointer" role="tab" aria-selected="false" aria-controls="sm-tk-panel-export" tabindex="-1" data-tab="export">Python Bridge &amp; BibTeX</button>
            <button type="button" id="sm-tk-tab-lab" class="sm-tk-tab" data-cursor="pointer" role="tab" aria-selected="false" aria-controls="sm-tk-panel-lab" tabindex="-1" data-tab="lab" data-tooltip="Runs SMART Bayesian SED fitter on your photometry table">Your data</button>
          </div>
          <div class="sm-tk-panel" data-slot="panel">
            <div data-slot="error-box"></div>
            <div data-slot="upstream-banner"></div>
            <div id="sm-tk-panel-sed" role="tabpanel" aria-labelledby="sm-tk-tab-sed" tabindex="0" class="sm-tk-canvas-wrap" data-view="sed"><div class="sm-tk-skeleton-layer" data-slot="sed-skeleton" hidden></div><canvas role="img" class="sm-tk-canvas" data-cursor="crosshair" data-canvas="sed" aria-label="Smart SED plot"></canvas></div>
            <div id="sm-tk-panel-corner" role="tabpanel" aria-labelledby="sm-tk-tab-corner" tabindex="0" class="sm-tk-canvas-wrap" data-view="corner" style="display:none"><div class="sm-tk-skeleton-layer" data-slot="corner-skeleton" hidden></div><canvas role="img" class="sm-tk-canvas" data-cursor="crosshair" data-canvas="corner" aria-label="Smart corner posterior plot"></canvas></div>
            <div id="sm-tk-panel-tables" role="tabpanel" aria-labelledby="sm-tk-tab-tables" tabindex="0" data-view="tables" style="display:none"></div>
            <div id="sm-tk-panel-export" role="tabpanel" aria-labelledby="sm-tk-tab-export" tabindex="0" data-view="export" style="display:none"></div>
            <div id="sm-tk-panel-lab" role="tabpanel" aria-labelledby="sm-tk-tab-lab" tabindex="0" class="sm-tk-lab-pane" data-view="lab" hidden style="display:none"></div>
          </div>
        </section>
      </div>
    `;

    overlay.appendChild(dialog);
    this.el.appendChild(overlay);
    document.body.appendChild(this.el);
    this.overlay = overlay;
    this.dialog = dialog;

    this.renderColdSkeletons();
    this.bindEvents();
  }

  private renderColdSkeletons(): void {
    if (!this.dialog) return;
    for (const key of ['mstar', 'sfr', 'fagn', 'chi2', 'lir']) {
      const el = this.dialog.querySelector<HTMLElement>(`[data-kpi="${key}"]`);
      if (el) {
        el.innerHTML = renderSkeletonLines({
          label: 'Loading SMART Bayesian MCMC posterior KPI',
          widths: [70],
          compact: true,
        });
      }
    }
    const sedSkel = this.dialog.querySelector<HTMLElement>('[data-slot="sed-skeleton"]');
    if (sedSkel) {
      sedSkel.innerHTML = renderSkeletonCardStack({
        label: 'Loading SMART radiative-transfer SED decomposition',
        cards: [
          { titleWidth: 44, lineWidths: [82, 66], compact: true },
          { titleWidth: 38, lineWidths: [74, 58], compact: true },
        ],
      });
      sedSkel.hidden = false;
    }
    const cornerSkel = this.dialog.querySelector<HTMLElement>('[data-slot="corner-skeleton"]');
    if (cornerSkel) {
      cornerSkel.innerHTML = renderSkeletonCardStack({
        label: 'Loading SMART MCMC posterior corner plot',
        cards: [
          { titleWidth: 42, lineWidths: [78, 60], compact: true },
          { titleWidth: 36, lineWidths: [70, 52], compact: true },
        ],
      });
      cornerSkel.hidden = false;
    }
    const tablesEl = this.dialog.querySelector<HTMLElement>('[data-view="tables"]');
    if (tablesEl) {
      tablesEl.innerHTML = renderSkeletonCardStack({
        label: 'Loading SMART posterior credible intervals and photometric bands',
        cards: [
          { titleWidth: 48, lineWidths: [86, 72], compact: true },
          { titleWidth: 40, lineWidths: [76, 62], compact: true },
        ],
      });
    }
    const exportEl = this.dialog.querySelector<HTMLElement>('[data-view="export"]');
    if (exportEl) {
      exportEl.innerHTML = renderSkeletonLines({
        label: 'Loading SMART Python bridge script and BibTeX',
        widths: [56, 84, 72, 64],
        includeTitle: true,
        compact: true,
      });
    }
  }

  private clearColdSkeletons(): void {
    if (!this.dialog) return;
    for (const slot of ['sed-skeleton', 'corner-skeleton']) {
      const el = this.dialog.querySelector<HTMLElement>(`[data-slot="${slot}"]`);
      if (el) {
        el.innerHTML = '';
        el.hidden = true;
      }
    }
    if (!this.result) {
      for (const key of ['mstar', 'sfr', 'fagn', 'chi2', 'lir']) {
        const el = this.dialog.querySelector<HTMLElement>(`[data-kpi="${key}"]`);
        if (el) el.textContent = '--';
      }
      const tablesEl = this.dialog.querySelector<HTMLElement>('[data-view="tables"]');
      if (tablesEl) tablesEl.textContent = 'SMART posterior tables unavailable.';
      const exportEl = this.dialog.querySelector<HTMLElement>('[data-view="export"]');
      if (exportEl) exportEl.textContent = 'SMART Python bridge export unavailable.';
    }
  }

  private bindEvents(): void {
    if (!this.dialog) return;
    const d = this.dialog;

    d.querySelector('[data-action="close"]')?.addEventListener('click', () => this.close());
    d.querySelector('[data-action="popout"]')?.addEventListener('click', () => {
      this.cb.onPopOut?.();
    });
    d.querySelector('[data-action="run"]')?.addEventListener('click', () => {
      this.activeEngineMode = 'analytical_preview';
      this.renderEngineBadge();
      this.readInputsIntoReq();
      void this.runFit();
    });
    d.querySelector('[data-action="install-env"]')?.addEventListener('click', () => {
      void this.installSmartBackend();
    });
    d.querySelector('[data-action="run-upstream"]')?.addEventListener('click', () => {
      this.readInputsIntoReq();
      void this.runUpstreamSmart();
    });
    d.querySelector('[data-action="upload-file"]')?.addEventListener('click', () => {
      const inp = d.querySelector<HTMLInputElement>('[data-input="upload-file"]');
      if (inp) {
        inp.value = '';
        inp.click();
      }
    });
    d.querySelector<HTMLInputElement>('[data-input="upload-file"]')?.addEventListener('change', (ev) => {
      const file = (ev.target as HTMLInputElement).files?.[0];
      if (file) void this.handleUploadedPhotometry(file);
    });
    d.querySelector('[data-action="clear-upload"]')?.addEventListener('click', () => {
      this.uploadedDataset = null;
      this.uploadedPhotometry = [];
      this.req.photometry = [];
      this.syncUploadUi();
      void this.runFit();
    });
    d.querySelector('[data-action="export-csv"]')?.addEventListener('click', () => this.exportCsv());
    d.querySelector('[data-action="export-json"]')?.addEventListener('click', () => this.exportJson());
    d.querySelector('[data-action="export-py"]')?.addEventListener('click', () => this.exportPython());

    const presetSel = d.querySelector<HTMLSelectElement>('[data-input="preset"]');
    presetSel?.addEventListener('change', () => {
      const entry = PRESET_MAP[presetSel.value];
      if (!entry) return;
      this.uploadedDataset = null;
      this.uploadedPhotometry = [];
      this.activeEngineMode = 'analytical_preview';
      this.upstreamResult = null;
      this.req = structuredClone(entry.req);
      this.syncReqToInputs();
      this.syncUploadUi();
      this.renderEngineBadge();
      this.renderUpstreamBanner();
      void this.runFit();
    });

    const zSlider = d.querySelector<HTMLInputElement>('[data-input="redshift"]');
    const zVal = d.querySelector<HTMLElement>('[data-slot="z-val"]');
    zSlider?.addEventListener('input', () => {
      if (zVal) zVal.textContent = Number(zSlider.value).toFixed(2);
    });

    d.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.tab as SmartTab;
        if (!tab) return;
        this.activeTab = tab;
        this.syncTabState();
        this.renderActiveView();
      });
    });
  }

  private syncReqToInputs(): void {
    if (!this.dialog) return;
    const setVal = (key: string, v: number | string) => {
      const el = this.dialog?.querySelector<HTMLInputElement | HTMLSelectElement>(`[data-input="${key}"]`);
      if (el) el.value = String(v);
    };
    setVal('preset', this.req.preset_id);
    setVal('redshift', this.req.redshift);
    const zVal = this.dialog.querySelector<HTMLElement>('[data-slot="z-val"]');
    if (zVal) zVal.textContent = this.req.redshift.toFixed(2);
    setVal('log10_m_star', this.req.initial_params.log10_m_star);
    setVal('log10_sfr', this.req.initial_params.log10_sfr);
    setVal('f_agn', this.req.initial_params.f_agn);
    setVal('tau_v', this.req.initial_params.tau_v);
    setVal('inclination_deg', this.req.initial_params.inclination_deg);
    setVal('snr_synth', this.req.snr_synth);
    setVal('n_walkers', this.req.n_walkers);
    setVal('n_steps', this.req.n_steps);
    setVal('burn_in_frac', this.req.burn_in_frac);
    setVal('seed', this.req.seed);
  }

  private readInputsIntoReq(): void {
    if (!this.dialog) return;
    const num = (key: string, fallback: number): number => {
      const el = this.dialog?.querySelector<HTMLInputElement>(`[data-input="${key}"]`);
      if (!el) return fallback;
      const raw = el.value.trim();
      if (raw === '') return fallback;
      const parsed = Number(raw);
      return Number.isFinite(parsed) ? parsed : fallback;
    };
    const presetEl = this.dialog.querySelector<HTMLSelectElement>('[data-input="preset"]');
    this.req = {
      preset_id: presetEl?.value || this.req.preset_id,
      redshift: Math.min(15, Math.max(0, num('redshift', this.req.redshift))),
      initial_params: {
        log10_m_star: num('log10_m_star', this.req.initial_params.log10_m_star),
        log10_sfr: num('log10_sfr', this.req.initial_params.log10_sfr),
        f_agn: num('f_agn', this.req.initial_params.f_agn),
        tau_v: num('tau_v', this.req.initial_params.tau_v),
        inclination_deg: num('inclination_deg', this.req.initial_params.inclination_deg),
      },
      photometry: this.uploadedPhotometry.length > 0 ? this.uploadedPhotometry : [],
      snr_synth: num('snr_synth', this.req.snr_synth),
      n_walkers: Math.max(8, Math.min(32, Math.round(num('n_walkers', this.req.n_walkers) / 2) * 2)),
      n_steps: Math.max(100, Math.min(1200, Math.round(num('n_steps', this.req.n_steps)))),
      burn_in_frac: Math.min(0.6, Math.max(0.1, num('burn_in_frac', this.req.burn_in_frac))),
      seed: Math.max(1, Math.round(num('seed', this.req.seed))),
    };
  }

  private currentProvenance() {
    const installed = Boolean(
      this.bridgeStatus?.smart_installed || this.bridgeStatus?.python_bridge_available || this.rtUpstreamAvailable,
    );
    return formatEngineProvenance({
      toolkitName: 'SMART',
      packageLabel: 'SMART',
      envGroup: null,
      activeMode: this.activeEngineMode,
      upstreamInstalled: installed,
      upstreamVersion: this.rtUpstreamVersion ?? this.bridgeStatus?.smart_version ?? null,
      upstreamPrefix: 'Real Upstream',
    });
  }

  private renderEngineBadge(): void {
    const prov = this.currentProvenance();
    const badge = this.dialog?.querySelector<HTMLElement>('[data-slot="bridge-badge"]');
    if (badge) {
      badge.textContent = prov.badgeText;
      badge.setAttribute('data-tooltip', prov.tooltip);
    }
    const installBtn = this.dialog?.querySelector<HTMLButtonElement>('[data-action="install-env"]');
    if (installBtn) {
      installBtn.style.display = prov.installVisible ? 'inline-block' : 'none';
      installBtn.textContent = prov.installLabel;
    }
    const runUpstreamBtn = this.dialog?.querySelector<HTMLButtonElement>('[data-action="run-upstream"]');
    if (runUpstreamBtn) {
      runUpstreamBtn.style.display = prov.upstreamInstalled ? 'inline-block' : 'none';
    }
  }

  private syncUploadUi(): void {
    const st = this.dialog?.querySelector<HTMLElement>('[data-slot="upload-status"]');
    const clr = this.dialog?.querySelector<HTMLButtonElement>('[data-action="clear-upload"]');
    if (st) st.textContent = this.uploadedDataset ? this.uploadedDataset.summary : 'No user photometry loaded';
    if (clr) clr.style.display = this.uploadedDataset ? 'inline-block' : 'none';
  }

  private async handleUploadedPhotometry(file: File): Promise<void> {
    this.errorMessage = null;
    this.renderErrorBox();
    try {
      const ds = await parseUploadedToolkitFile(file);
      if (ds.format === 'hdf5' || ds.rows.length === 0) {
        this.uploadedDataset = null;
        this.uploadedPhotometry = [];
        this.req.photometry = [];
        this.syncUploadUi();
        this.errorMessage =
          ds.format === 'hdf5'
            ? 'HDF5 photometry tables cannot be parsed directly in the browser; convert to CSV, FITS, or JSON with 6 to 32 bands.'
            : 'Uploaded file contains no tabular photometry rows (SMART requires 6 to 32 valid bands).';
        this.renderErrorBox();
        return;
      }
      const zMeta =
        typeof ds.metadata.redshift === 'number'
          ? ds.metadata.redshift
          : typeof ds.metadata.z === 'number'
            ? ds.metadata.z
            : null;
      if (zMeta !== null && Number.isFinite(zMeta) && zMeta >= 0 && zMeta <= 15) {
        this.req.redshift = zMeta;
      }
      const bandCol = findMatchingColumn(ds, ['band', 'filter', 'channel']);
      const instCol = findMatchingColumn(ds, ['instrument', 'tel', 'observatory']);
      const waveCol = findMatchingColumn(ds, ['wavelength_um', 'wave_um', 'wavelength', 'lambda_um', 'lambda']);
      const fluxCol = findMatchingColumn(ds, ['flux_ujy', 'flux', 'f_nu', 'fnu']) ?? ds.numericColumns[0] ?? null;
      const errCol = findMatchingColumn(ds, ['err_ujy', 'flux_err', 'err', 'error', 'sigma']);
      const parsedPhot: SmartPhotometryInput[] = [];
      if (fluxCol) {
        for (let i = 0; i < ds.rows.length; i += 1) {
          const row = ds.rows[i];
          const fVal = row[fluxCol];
          if (typeof fVal !== 'number' || !Number.isFinite(fVal) || fVal <= 0) continue;
          const eRaw = errCol ? row[errCol] : null;
          const errVal = typeof eRaw === 'number' && Number.isFinite(eRaw) && eRaw > 0 ? eRaw : Math.max(1e-4, fVal * 0.1);
          const wRaw = waveCol ? row[waveCol] : null;
          const waveUm = typeof wRaw === 'number' && Number.isFinite(wRaw) && wRaw > 0 ? wRaw : undefined;
          const bRaw = bandCol ? row[bandCol] : null;
          const band = typeof bRaw === 'string' && bRaw.trim() ? bRaw.trim() : `BAND_${i + 1}`;
          const instRaw = instCol ? row[instCol] : null;
          const instrument = typeof instRaw === 'string' && instRaw.trim() ? instRaw.trim() : undefined;
          parsedPhot.push({ band, flux_ujy: fVal, err_ujy: errVal, wavelength_um: waveUm, instrument });
        }
      }
      if (parsedPhot.length < 6) {
        this.uploadedDataset = null;
        this.uploadedPhotometry = [];
        this.req.photometry = [];
        this.syncUploadUi();
        this.errorMessage = `SMART requires at least 6 valid photometry bands for a 5-parameter MCMC fit (found ${parsedPhot.length}).`;
        this.renderErrorBox();
        return;
      }
      if (parsedPhot.length > 32) {
        this.uploadedDataset = null;
        this.uploadedPhotometry = [];
        this.req.photometry = [];
        this.syncUploadUi();
        this.errorMessage = `SMART supports at most 32 photometry bands per fit (found ${parsedPhot.length}).`;
        this.renderErrorBox();
        return;
      }
      const missingWave = parsedPhot.find(
        (pt) => pt.wavelength_um === undefined && !KNOWN_SMART_FILTERS.has(pt.band.toUpperCase()),
      );
      if (missingWave) {
        this.uploadedDataset = null;
        this.uploadedPhotometry = [];
        this.req.photometry = [];
        this.syncUploadUi();
        this.errorMessage = `Unknown filter "${missingWave.band}" requires an explicit wavelength_um column.`;
        this.renderErrorBox();
        return;
      }
      this.uploadedDataset = ds;
      this.uploadedPhotometry = parsedPhot;
      this.req.photometry = parsedPhot;
      this.syncReqToInputs();
      this.syncUploadUi();
      this.cb.onNotify?.('Loaded SMART photometry', ds.summary);
      await this.runFit();
    } catch (err) {
      this.uploadedDataset = null;
      this.uploadedPhotometry = [];
      this.req.photometry = [];
      this.syncUploadUi();
      this.errorMessage = `Upload failed: ${err instanceof Error ? err.message : String(err)}`;
      this.renderErrorBox();
    }
  }

  private async installSmartBackend(): Promise<void> {
    if (this.installBusy) return;
    this.installBusy = true;
    const btn = this.dialog?.querySelector<HTMLButtonElement>('[data-action="install-env"]');
    if (btn) btn.disabled = true;
    const st = this.dialog?.querySelector<HTMLElement>('[data-slot="upload-status"]');
    const res = await triggerToolkitEnvInstall({
      envGroup: null,
      backendId: 'smart',
      onProgress: (line) => {
        if (st) st.textContent = `Installing SMART: ${line.slice(0, 72)}`;
      },
    });
    this.installBusy = false;
    if (btn) btn.disabled = false;
    if (res.ok) {
      this.cb.onNotify?.('Installed SMART backend', 'Re-probing environment...');
      await this.fetchBridgeStatus();
      this.syncUploadUi();
    } else {
      this.errorMessage = `Install failed: ${res.error ?? 'Unknown error'}`;
      this.renderErrorBox();
      this.syncUploadUi();
    }
  }

  private async runUpstreamSmart(): Promise<void> {
    this.errorMessage = null;
    this.renderErrorBox();
    let fallbackReason = 'Upstream SMART returned Analytical Preview instead of real upstream execution.';
    try {
      const resp = await fetch(`${API_BASE}/api/upstream-rt/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          engine: 'smart',
          prefer_upstream: true,
          smart_params: this.req,
          params: {
            engine: 'smart',
            model_name: this.req.preset_id,
            redshift: this.req.redshift,
            inclination_deg: this.req.initial_params.inclination_deg,
            tau_dust: this.req.initial_params.tau_v,
          },
        }),
      });
      const out = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
      if (resp.ok && out.engine_mode === 'upstream') {
        this.upstreamResult = out;
        this.activeEngineMode = 'upstream';
        this.errorMessage = null;
        this.renderEngineBadge();
        this.renderUpstreamBanner();
        this.renderActiveView();
        this.cb.onNotify?.('Real Upstream SMART completed', String(out.provenance_note ?? 'Executed via upstream RT worker'));
        return;
      }
      if (typeof out.error === 'string' && out.error.trim()) {
        fallbackReason = out.error.trim();
      } else if (typeof out.provenance_note === 'string' && out.provenance_note.trim()) {
        fallbackReason = out.provenance_note.trim();
      } else if (!resp.ok) {
        fallbackReason = `Upstream SMART request failed (HTTP ${resp.status}).`;
      }
    } catch (err) {
      fallbackReason = err instanceof Error ? err.message : String(err);
    }
    this.upstreamResult = null;
    this.activeEngineMode = 'analytical_preview';
    this.errorMessage = `Upstream SMART fallback: ${fallbackReason}`;
    this.renderEngineBadge();
    this.renderUpstreamBanner();
    this.renderErrorBox();
    this.cb.onNotify?.('Upstream SMART unavailable', fallbackReason);
  }

  private renderUpstreamBanner(): void {
    const slot = this.dialog?.querySelector<HTMLElement>('[data-slot="upstream-banner"]');
    if (!slot) return;
    if (!this.upstreamResult || this.activeEngineMode !== 'upstream') {
      slot.innerHTML = '';
      return;
    }
    const label = String(this.upstreamResult.engine_label ?? 'SMART upstream');
    const note = String(this.upstreamResult.provenance_note ?? 'Executed upstream SMART');
    const elapsed = Number(this.upstreamResult.elapsed_ms ?? 0);
    const specArr = Array.isArray(this.upstreamResult.emergent_spectrum)
      ? this.upstreamResult.emergent_spectrum
      : [];
    const stdoutTail = typeof this.upstreamResult.stdout_tail === 'string' ? this.upstreamResult.stdout_tail : '';
    slot.innerHTML = `<div class="sm-tk-kpi" data-slot="upstream-result-card" style="margin-bottom:10px;border-color:rgba(16,185,129,0.45);">
      <div class="sm-tk-kpi-label">Real Upstream Result (${escapeHtml(label)})</div>
      <div style="font-size:12px;margin-top:4px;">${escapeHtml(note)}, ${specArr.length} SED points, ${fmtFinite(elapsed, 0)} ms</div>
      ${stdoutTail ? `<div class="sm-tk-subtitle" style="margin-top:4px;">${escapeHtml(stdoutTail)}</div>` : ''}
    </div>`;
  }

  private async fetchBridgeStatus(): Promise<void> {
    this.statusAbort?.abort();
    const ctrl = new AbortController();
    this.statusAbort = ctrl;
    const gen = ++this.statusRequestGen;
    try {
      const [resp, rtResp] = await Promise.all([
        fetch(`${API_BASE}/api/toolkits/smart/status`, { signal: ctrl.signal }),
        fetch(`${API_BASE}/api/upstream-rt/status`, { signal: ctrl.signal }).catch(() => null),
      ]);
      if (gen !== this.statusRequestGen) return;
      if (resp.ok) {
        this.bridgeStatus = (await resp.json()) as SmartBridgeStatus;
      }
      if (rtResp && rtResp.ok) {
        const rt = (await rtResp.json().catch(() => null)) as {
          engines?: Array<{ id: string; available: boolean; version?: string | null }>;
        } | null;
        const smartEng = rt?.engines?.find((e) => e.id === 'smart');
        if (smartEng) {
          this.rtUpstreamAvailable = smartEng.available;
          this.rtUpstreamVersion = smartEng.version ?? null;
        }
      }
      this.renderEngineBadge();
    } catch {
      // Ignore abort or offline status probe
      this.renderEngineBadge();
    }
  }

  private async runFit(): Promise<void> {
    this.runAbort?.abort();
    const ctrl = new AbortController();
    this.runAbort = ctrl;
    const gen = ++this.runRequestGen;
    this.isRunning = true;
    this.errorMessage = null;
    this.updateRunButtonState();
    this.renderErrorBox();
    if (!this.result) {
      this.renderColdSkeletons();
    }

    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/smart/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(this.req),
        signal: ctrl.signal,
      });
      if (gen !== this.runRequestGen) return;
      if (!resp.ok) {
        const errBody = await resp.json().catch(() => ({ error: `HTTP ${resp.status}` }));
        throw new Error(errBody.error || `SMART fit failed (HTTP ${resp.status})`);
      }
      const data = (await resp.json()) as SmartToolkitResult;
      if (gen !== this.runRequestGen) return;
      this.result = data;
      this.clearColdSkeletons();
      this.updateKpis();
      this.renderActiveView();
    } catch (err: unknown) {
      if ((err as { name?: string })?.name === 'AbortError') return;
      this.errorMessage = err instanceof Error ? err.message : 'SMART MCMC fit failed';
      this.clearColdSkeletons();
      this.renderErrorBox();
    } finally {
      if (gen === this.runRequestGen) {
        this.isRunning = false;
        this.updateRunButtonState();
      }
    }
  }

  private updateRunButtonState(): void {
    const btn = this.dialog?.querySelector<HTMLButtonElement>('[data-action="run"]');
    if (!btn) return;
    btn.disabled = this.isRunning;
    btn.textContent = this.isRunning ? 'Running Ensemble MCMC...' : 'Run Bayesian MCMC Fit';
  }

  private renderErrorBox(): void {
    const box = this.dialog?.querySelector<HTMLElement>('[data-slot="error-box"]');
    if (!box) return;
    box.innerHTML = this.errorMessage
      ? `<div class="sm-tk-error" role="alert">${escapeHtml(this.errorMessage)}</div>`
      : '';
  }

  private updateKpis(): void {
    if (!this.dialog || !this.result) return;
    const { posteriors, diagnostics } = this.result;
    const pM = posteriors[0];
    const pSfr = posteriors[1];
    const pAgn = posteriors[2];
    const setKpi = (key: string, text: string) => {
      const el = this.dialog?.querySelector<HTMLElement>(`[data-kpi="${key}"]`);
      if (el) el.textContent = text;
    };
    setKpi('mstar', pM ? `${fmtFinite(pM.p50, 2)} \u00B1 ${fmtFinite(pM.std, 2)}` : '--');
    setKpi('sfr', pSfr ? `${fmtFinite(pSfr.p50, 2)} \u00B1 ${fmtFinite(pSfr.std, 2)}` : '--');
    setKpi('fagn', pAgn ? `${fmtFinite(pAgn.p50 * 100, 1)}%` : '--');
    setKpi('chi2', `${fmtFinite(diagnostics.reduced_chi2, 2)} (dof ${diagnostics.dof})`);
    setKpi('lir', fmtFinite(diagnostics.log10_l_ir_lsun, 2));
  }

  private ensureLabViewMounted(): void {
    const host = this.dialog?.querySelector<HTMLElement>('#sm-tk-panel-lab');
    if (!host) return;
    if (!this.labView) {
      this.labView = new LabView('smart', {
        onNotify: this.cb.onNotify,
        onOpenBuiltin: () => {
          this.activeTab = 'sed';
          this.syncTabState();
          this.renderActiveView();
        },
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

  private renderActiveView(): void {
    if (!this.dialog) return;
    this.renderErrorBox();
    this.renderUpstreamBanner();
    const isLab = this.activeTab === 'lab';
    this.dialog.querySelector('.sm-tk-body')?.classList.toggle('sm-tk-body-lab', isLab);
    this.dialog.classList.toggle('sm-tk-mode-lab', isLab);
    (['sed', 'corner', 'tables', 'export', 'lab'] as const).forEach((v) => {
      const el = this.dialog?.querySelector<HTMLElement>(`[data-view="${v}"]`);
      if (el) {
        const active = this.activeTab === v;
        el.style.display = active ? '' : 'none';
        if (v === 'lab') el.hidden = !active;
      }
    });
    if (isLab) {
      this.ensureLabViewMounted();
      return;
    }
    if (!this.result) return;
    if (this.activeTab === 'sed') {
      this.drawSedCanvas();
    } else if (this.activeTab === 'corner') {
      this.drawCornerCanvas();
    } else if (this.activeTab === 'tables') {
      this.renderTablesView();
    } else if (this.activeTab === 'export') {
      this.renderExportView();
    }
  }

  private isLightTheme(): boolean {
    return document.documentElement.getAttribute('data-theme') === 'light';
  }

  private drawSedCanvas(): void {
    if (this.activeTab === 'lab') return;
    const canvas = this.dialog?.querySelector<HTMLCanvasElement>('[data-canvas="sed"]');
    if (!canvas || !this.result) return;
    const setup = prepareHiDpiCanvas(canvas, { fallbackW: 760, fallbackH: 440 });
    if (!setup) return;
    const { ctx, w, h } = setup;
    const light = this.isLightTheme();

    ctx.fillStyle = light ? '#ffffff' : '#070d19';
    ctx.fillRect(0, 0, w, h);

    const padL = 66;
    const padR = 24;
    const padT = 32;
    const splitY = Math.floor(h * 0.72);
    const residTop = splitY + 18;
    const padB = 42;
    const plotW = w - padL - padR;
    const plotH = splitY - padT;
    const residH = h - padB - residTop;

    const sed = this.result.sed_curve;
    const phot = this.result.photometry;

    const xMin = Math.log10(0.3);
    const xMax = Math.log10(3000.0);
    let yMin = 1e9;
    let yMax = -1e9;
    for (const pt of phot) {
      if (pt.obs_flux_ujy > 0) {
        yMin = Math.min(yMin, Math.log10(Math.max(pt.obs_flux_ujy, 1e-4)));
        yMax = Math.max(yMax, Math.log10(Math.max(pt.obs_flux_ujy, 1e-4)));
      }
    }
    for (const s of sed) {
      if (s.wavelength_obs_um >= 0.3 && s.wavelength_obs_um <= 3000) {
        const lt = Math.log10(Math.max(s.total_ujy, 1e-4));
        yMin = Math.min(yMin, lt);
        yMax = Math.max(yMax, lt);
      }
    }
    if (!Number.isFinite(yMin) || !Number.isFinite(yMax) || yMax <= yMin) {
      yMin = -2;
      yMax = 4;
    } else {
      yMin = Math.floor(yMin - 0.6);
      yMax = Math.ceil(yMax + 0.5);
    }

    const toX = (lam: number) => padL + ((Math.log10(Math.max(lam, 0.05)) - xMin) / (xMax - xMin)) * plotW;
    const toY = (flux: number) => {
      const lf = Math.log10(Math.max(flux, 1e-6));
      return padT + (1 - (lf - yMin) / (yMax - yMin)) * plotH;
    };

    // Grid & frame
    ctx.strokeStyle = light ? '#e2e8f0' : 'rgba(148, 163, 184, 0.16)';
    ctx.lineWidth = 1;
    for (const dec of [0, 1, 2, 3]) {
      const gx = padL + ((dec - xMin) / (xMax - xMin)) * plotW;
      if (gx >= padL && gx <= padL + plotW) {
        ctx.beginPath();
        ctx.moveTo(gx, padT);
        ctx.lineTo(gx, splitY);
        ctx.stroke();
      }
    }
    for (let yd = Math.ceil(yMin); yd <= Math.floor(yMax); yd += 1) {
      const gy = padT + (1 - (yd - yMin) / (yMax - yMin)) * plotH;
      ctx.beginPath();
      ctx.moveTo(padL, gy);
      ctx.lineTo(padL + plotW, gy);
      ctx.stroke();
      ctx.fillStyle = light ? '#334155' : '#94a3b8';
      ctx.font = `11px ${UI_SANS}`;
      ctx.textAlign = 'right';
      ctx.fillText(formatPow10Unicode(yd), padL - 8, gy + 4);
    }

    // Plot RT-SED curves
    const drawCurve = (getter: (p: SmartSedPoint) => number, color: string, width: number, dash: number[] = []) => {
      ctx.save();
      ctx.beginPath();
      ctx.rect(padL, padT, plotW, plotH);
      ctx.clip();
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.setLineDash(dash);
      ctx.beginPath();
      let started = false;
      for (const s of sed) {
        const v = getter(s);
        if (v <= 1e-6) continue;
        const px = toX(s.wavelength_obs_um);
        const py = toY(v);
        if (!started) {
          ctx.moveTo(px, py);
          started = true;
        } else {
          ctx.lineTo(px, py);
        }
      }
      ctx.stroke();
      ctx.restore();
    };

    drawCurve((s) => s.starburst_ujy, light ? '#0284c7' : '#38bdf8', 1.6, [5, 4]);
    drawCurve((s) => s.agn_torus_ujy, light ? '#c026d3' : '#e879f9', 1.6, [3, 3]);
    drawCurve((s) => s.cirrus_host_ujy, light ? '#059669' : '#34d399', 1.5, [8, 3]);
    drawCurve((s) => s.total_ujy, light ? '#b45309' : '#fbbf24', 2.4, []);

    // Plot observed photometry points with error bars
    for (const pt of phot) {
      const px = toX(pt.wavelength_um);
      if (px < padL || px > padL + plotW) continue;
      const py = toY(pt.obs_flux_ujy);
      const pyHi = toY(pt.obs_flux_ujy + pt.obs_err_ujy);
      const pyLo = toY(Math.max(pt.obs_flux_ujy - pt.obs_err_ujy, 1e-6));
      const color = pt.instrument.includes('MIRI')
        ? '#f97316'
        : pt.instrument.includes('NIRCam')
          ? '#38bdf8'
          : pt.instrument.includes('ALMA')
            ? '#a855f7'
            : '#22c55e';
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(px, Math.max(padT, pyHi));
      ctx.lineTo(px, Math.min(splitY, pyLo));
      ctx.stroke();
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(px, Math.min(splitY, Math.max(padT, py)), 4.2, 0, Math.PI * 2);
      ctx.fill();
    }

    // Residual panel
    ctx.strokeStyle = light ? '#94a3b8' : 'rgba(148, 163, 184, 0.35)';
    ctx.strokeRect(padL, padT, plotW, plotH);
    ctx.strokeRect(padL, residTop, plotW, residH);
    const zeroY = residTop + residH * 0.5;
    ctx.beginPath();
    ctx.moveTo(padL, zeroY);
    ctx.lineTo(padL + plotW, zeroY);
    ctx.stroke();

    // Residual Y-axis numeric ticks (+3, 0, -3 sigma)
    ctx.fillStyle = light ? '#334155' : '#94a3b8';
    ctx.font = `10px ${UI_SANS}`;
    ctx.textAlign = 'right';
    for (const rTick of [3, 0, -3]) {
      const ty = zeroY - (rTick / 3.8) * (residH * 0.45);
      if (rTick !== 0) {
        ctx.save();
        ctx.strokeStyle = light ? '#e2e8f0' : 'rgba(148, 163, 184, 0.16)';
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(padL, ty);
        ctx.lineTo(padL + plotW, ty);
        ctx.stroke();
        ctx.restore();
      }
      const tickLabel = rTick > 0 ? `+${rTick}` : rTick < 0 ? `\u2212${Math.abs(rTick)}` : '0';
      ctx.fillText(tickLabel, padL - 8, ty + 3.5);
    }

    for (const pt of phot) {
      const px = toX(pt.wavelength_um);
      if (px < padL || px > padL + plotW) continue;
      const rClamped = Math.max(-3.5, Math.min(3.5, pt.residual_sigma));
      const ry = zeroY - (rClamped / 3.8) * (residH * 0.45);
      ctx.fillStyle = Math.abs(pt.residual_sigma) > 2.5 ? '#ef4444' : light ? '#0f172a' : '#f8fafc';
      ctx.beginPath();
      ctx.arc(px, ry, 3.2, 0, Math.PI * 2);
      ctx.fill();
    }

    // Axis labels & legend
    ctx.fillStyle = light ? '#0f172a' : '#e2e8f0';
    ctx.font = `11.5px ${UI_SANS}`;
    ctx.textAlign = 'center';
    for (const lam of [1, 10, 100, 1000]) {
      const gx = toX(lam);
      ctx.fillText(`${lam} \u00B5m`, gx, h - 22);
    }
    ctx.fillText('Observed Wavelength (\u00B5m)', padL + plotW / 2, h - 6);

    ctx.save();
    ctx.translate(16, padT + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText('Flux Density F_\u03BD (\u00B5Jy)', 0, 0);
    ctx.restore();

    ctx.save();
    ctx.translate(16, residTop + residH / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.font = `10.5px ${UI_SANS}`;
    ctx.fillText('\u0394 / \u03C3', 0, 0);
    ctx.restore();

    // Legend bar (SED curves + photometry instrument markers)
    const legendItems: Array<[string, string, 'line' | 'dot']> = [
      ['Total RT-SED', light ? '#b45309' : '#fbbf24', 'line'],
      ['Starburst', light ? '#0284c7' : '#38bdf8', 'line'],
      ['AGN Torus', light ? '#c026d3' : '#e879f9', 'line'],
      ['Cirrus Host', light ? '#059669' : '#34d399', 'line'],
      ['NIRCam', '#38bdf8', 'dot'],
      ['MIRI', '#f97316', 'dot'],
      ['ALMA', '#a855f7', 'dot'],
      ['HST/Other', '#22c55e', 'dot'],
    ];
    let lx = padL + 4;
    ctx.textAlign = 'left';
    ctx.font = `10.5px ${UI_SANS}`;
    for (const [label, col, kind] of legendItems) {
      ctx.fillStyle = col;
      if (kind === 'line') {
        ctx.fillRect(lx, 11, 12, 3);
      } else {
        ctx.beginPath();
        ctx.arc(lx + 5, 12.5, 3.5, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = light ? '#0f172a' : '#e2e8f0';
      ctx.fillText(label, lx + 16, 16);
      lx += kind === 'line' ? 88 : 66;
    }
  }

  private drawCornerCanvas(): void {
    if (this.activeTab === 'lab') return;
    const canvas = this.dialog?.querySelector<HTMLCanvasElement>('[data-canvas="corner"]');
    if (!canvas || !this.result) return;
    const setup = prepareHiDpiCanvas(canvas, { fallbackW: 760, fallbackH: 460 });
    if (!setup) return;
    const { ctx, w, h } = setup;
    const light = this.isLightTheme();

    ctx.fillStyle = light ? '#ffffff' : '#070d19';
    ctx.fillRect(0, 0, w, h);

    const n = 5;
    const padL = 70;
    const padB = 46;
    const padT = 18;
    const padR = 16;
    const gap = 8;
    const cellW = (w - padL - padR - gap * (n - 1)) / n;
    const cellH = (h - padT - padB - gap * (n - 1)) / n;

    const samples = this.result.corner_samples;
    const posts = this.result.posteriors;
    const getters = [
      (s: SmartPosteriorSample) => s.log10_m_star,
      (s: SmartPosteriorSample) => s.log10_sfr,
      (s: SmartPosteriorSample) => s.f_agn,
      (s: SmartPosteriorSample) => s.tau_v,
      (s: SmartPosteriorSample) => s.inclination_deg,
    ];

    const ranges = posts.map((p) => {
      const lo = Math.min(p.p16 - 2.2 * p.std, p.best_fit - p.std);
      const hi = Math.max(p.p84 + 2.2 * p.std, p.best_fit + p.std);
      return [Math.max(p.prior_min, lo), Math.min(p.prior_max, hi)] as const;
    });

    for (let row = 0; row < n; row++) {
      for (let col = 0; col <= row; col++) {
        const x0 = padL + col * (cellW + gap);
        const y0 = padT + row * (cellH + gap);

        ctx.strokeStyle = light ? '#cbd5e1' : 'rgba(148, 163, 184, 0.25)';
        ctx.lineWidth = 1;
        ctx.strokeRect(x0, y0, cellW, cellH);

        const [xLo, xHi] = ranges[col];
        const xSpan = Math.max(xHi - xLo, 1e-4);

        if (row === col) {
          // 1D marginal histogram (clipped to cell, scaled by actual bin width)
          const p = posts[row];
          const bars = p.hist_centers.length;
          const binStep =
            bars >= 2 ? Math.abs(p.hist_centers[1] - p.hist_centers[0]) : xSpan / Math.max(bars, 1);
          const bw = Math.max(1.5, Math.min(cellW, (binStep / xSpan) * cellW));
          ctx.save();
          ctx.beginPath();
          ctx.rect(x0, y0, cellW, cellH);
          ctx.clip();
          ctx.fillStyle = light ? 'rgba(217, 119, 6, 0.35)' : 'rgba(251, 191, 36, 0.32)';
          ctx.strokeStyle = light ? '#b45309' : '#fbbf24';
          for (let b = 0; b < bars; b++) {
            const cx = p.hist_centers[b];
            const px = x0 + ((cx - xLo) / xSpan) * cellW;
            const bh = p.hist_density[b] * (cellH - 8);
            ctx.fillRect(px - bw / 2, y0 + cellH - bh, bw, bh);
          }
          // P16, P50, P84 vertical lines
          for (const [val, dash, color] of [
            [p.p16, [3, 2], light ? '#475569' : '#94a3b8'],
            [p.p50, [], light ? '#b45309' : '#fbbf24'],
            [p.p84, [3, 2], light ? '#475569' : '#94a3b8'],
          ] as Array<[number, number[], string]>) {
            const vx = x0 + ((val - xLo) / xSpan) * cellW;
            if (vx >= x0 && vx <= x0 + cellW) {
              ctx.save();
              ctx.strokeStyle = color;
              ctx.setLineDash(dash);
              ctx.beginPath();
              ctx.moveTo(vx, y0);
              ctx.lineTo(vx, y0 + cellH);
              ctx.stroke();
              ctx.restore();
            }
          }
          ctx.restore();
        } else {
          // 2D posterior scatter
          const [yLo, yHi] = ranges[row];
          const ySpan = Math.max(yHi - yLo, 1e-4);
          ctx.fillStyle = light ? 'rgba(2, 132, 199, 0.45)' : 'rgba(56, 189, 248, 0.48)';
          for (const s of samples) {
            const xv = getters[col](s);
            const yv = getters[row](s);
            const px = x0 + ((xv - xLo) / xSpan) * cellW;
            const py = y0 + (1 - (yv - yLo) / ySpan) * cellH;
            if (px >= x0 && px <= x0 + cellW && py >= y0 && py <= y0 + cellH) {
              ctx.fillRect(px - 1.2, py - 1.2, 2.4, 2.4);
            }
          }
          // Best-fit crosshair
          const bx = x0 + ((posts[col].best_fit - xLo) / xSpan) * cellW;
          const by = y0 + (1 - (posts[row].best_fit - yLo) / ySpan) * cellH;
          ctx.fillStyle = light ? '#b45309' : '#fbbf24';
          ctx.beginPath();
          ctx.arc(bx, by, 3.0, 0, Math.PI * 2);
          ctx.fill();
        }

        if (row === n - 1) {
          const digits = col === 4 ? 0 : col === 2 ? 2 : 1;
          ctx.fillStyle = light ? '#475569' : '#94a3b8';
          ctx.font = `9.5px ${UI_SANS}`;
          ctx.textAlign = 'left';
          ctx.fillText(fmtFinite(xLo, digits), x0 + 2, y0 + cellH + 12);
          ctx.textAlign = 'right';
          ctx.fillText(fmtFinite(xHi, digits), x0 + cellW - 2, y0 + cellH + 12);
          ctx.fillStyle = light ? '#0f172a' : '#cbd5e1';
          ctx.font = `10.5px ${UI_SANS}`;
          ctx.textAlign = 'center';
          ctx.fillText(PARAM_SHORT_LABELS[col], x0 + cellW / 2, h - 8);
        }
        if (col === 0 && row > 0) {
          const [yLo, yHi] = ranges[row];
          const digits = row === 4 ? 0 : row === 2 ? 2 : 1;
          ctx.fillStyle = light ? '#475569' : '#94a3b8';
          ctx.font = `9.5px ${UI_SANS}`;
          ctx.textAlign = 'right';
          ctx.fillText(fmtFinite(yHi, digits), padL - 6, y0 + 10);
          ctx.fillText(fmtFinite(yLo, digits), padL - 6, y0 + cellH - 2);
          ctx.fillStyle = light ? '#0f172a' : '#cbd5e1';
          ctx.font = `10.5px ${UI_SANS}`;
          ctx.fillText(PARAM_SHORT_LABELS[row], padL - 6, y0 + cellH / 2 + 4);
        }
      }
    }
  }

  private renderTablesView(): void {
    const el = this.dialog?.querySelector<HTMLElement>('[data-view="tables"]');
    if (!el || !this.result) return;

    const paramRows = this.result.posteriors
      .map(
        (p) => `<tr>
          <td>${escapeHtml(p.label)}</td>
          <td>${fmtFinite(p.best_fit, 3)}</td>
          <td>${fmtFinite(p.p16, 3)}</td>
          <td><strong>${fmtFinite(p.p50, 3)}</strong></td>
          <td>${fmtFinite(p.p84, 3)}</td>
          <td>${fmtFinite(p.std, 3)}</td>
        </tr>`,
      )
      .join('');

    const photRows = this.result.photometry
      .map(
        (b) => `<tr>
          <td>${escapeHtml(b.band)}</td>
          <td>${escapeHtml(b.instrument)}</td>
          <td>${fmtFinite(b.wavelength_um, 3)}</td>
          <td>${fmtSci(b.obs_flux_ujy, 2)} \u00B1 ${fmtSci(b.obs_err_ujy, 1)}</td>
          <td>${fmtSci(b.model_flux_ujy, 2)}</td>
          <td>${fmtFinite(b.residual_sigma, 2)}\u03C3</td>
        </tr>`,
      )
      .join('');

    const d = this.result.diagnostics;
    el.innerHTML = `
      <h3 style="margin:0 0 8px;font-size:13px;">Posterior Credible Intervals (16th / 50th / 84th Percentiles)</h3>
      <table class="sm-tk-table">
        <thead><tr><th>Parameter</th><th>MAP Best-Fit</th><th>P16</th><th>Median (P50)</th><th>P84</th><th>Std</th></tr></thead>
        <tbody>${paramRows}</tbody>
      </table>
      <div style="font-size:12px;margin-bottom:12px;">
        \u03C7\u00B2 = ${fmtFinite(d.chi2, 2)}, Reduced \u03C7\u00B2 = ${fmtFinite(d.reduced_chi2, 2)} (dof = ${d.dof}), AIC = ${fmtFinite(d.aic, 1)}, BIC = ${fmtFinite(d.bic, 1)}, Acceptance = ${fmtFinite(d.acceptance_rate * 100, 1)}%, d_L = ${fmtFinite(d.luminosity_distance_mpc, 1)} Mpc
      </div>
      <h3 style="margin:0 0 8px;font-size:13px;">JWST / HST / ALMA Broadband Photometry Fit</h3>
      <table class="sm-tk-table">
        <thead><tr><th>Band</th><th>Instrument</th><th>\u03BB (\u00B5m)</th><th>Observed (\u00B5Jy)</th><th>Model (\u00B5Jy)</th><th>Residual</th></tr></thead>
        <tbody>${photRows}</tbody>
      </table>
    `;
  }

  private renderExportView(): void {
    const el = this.dialog?.querySelector<HTMLElement>('[data-view="export"]');
    if (!el || !this.result) return;
    const note = this.bridgeStatus?.probe_note ?? 'Native Rust SMART RT-SED + Ensemble MCMC engine active.';
    const installCmd =
      this.bridgeStatus?.install_command ??
      'No pip package: install SMART from https://github.com/ch-var/SMART (not distributed on PyPI) with emcee and astropy';
    el.innerHTML = `
      <div style="font-size:12px;margin-bottom:10px;">
        <strong>Dual-Engine Bridge:</strong> ${escapeHtml(note)}<br/>
        <strong>Optional Local Python Install:</strong> <code>${escapeHtml(installCmd)}</code>
      </div>
      <h3 style="margin:0 0 6px;font-size:13px;">Canonical run_smart.py</h3>
      <pre class="sm-tk-code" tabindex="0">${escapeHtml(this.result.run_smart_py)}</pre>
      <h3 style="margin:12px 0 6px;font-size:13px;">BibTeX Citations</h3>
      <pre class="sm-tk-code" tabindex="0">${escapeHtml(this.result.bibtex)}</pre>
    `;
  }

  private exportCsv(): void {
    if (!this.result) return;
    exportToolkitCsv(
      `smart_${this.result.preset_id}.csv`,
      [
        'band',
        'instrument',
        'wavelength_um',
        'obs_flux_ujy',
        'obs_err_ujy',
        'model_flux_ujy',
        'starburst_flux_ujy',
        'agn_flux_ujy',
        'cirrus_flux_ujy',
        'residual_sigma',
      ],
      this.result.photometry.map((b) => [
        b.band,
        b.instrument,
        b.wavelength_um,
        b.obs_flux_ujy,
        b.obs_err_ujy,
        b.model_flux_ujy,
        b.starburst_flux_ujy,
        b.agn_flux_ujy,
        b.cirrus_flux_ujy,
        b.residual_sigma,
      ]),
    );
    this.cb.onNotify?.('Exported SMART CSV', `smart_${this.result.preset_id}.csv`);
  }

  private exportJson(): void {
    if (!this.result) return;
    const prov = this.currentProvenance();
    exportToolkitJson(
      `smart_${this.result.preset_id}.json`,
      {
        toolkit: 'smart',
        engine_mode: prov.mode,
        engine_label: prov.badgeText,
        env_group: null,
        upstream_version: this.rtUpstreamVersion ?? this.bridgeStatus?.smart_version ?? null,
        uploaded_file: this.uploadedDataset?.filename ?? null,
        uploaded_rows: this.uploadedDataset?.rowCount ?? 0,
      },
      this.req,
      {
        analytical_preview: this.result,
        upstream: this.upstreamResult,
      },
    );
    this.cb.onNotify?.('Exported SMART JSON', `smart_${this.result.preset_id}.json`);
  }

  private exportPython(): void {
    if (!this.result) return;
    triggerBlobDownload(
      new Blob([this.result.run_smart_py], { type: 'text/x-python;charset=utf-8' }),
      'run_smart.py',
    );
    this.cb.onNotify?.('Exported run_smart.py', 'Canonical ch-var/SMART reproduction script');
  }

  private attachResizeObservers(): void {
    this.detachResizeObservers();
    const sedWrap = this.dialog?.querySelector<HTMLElement>('[data-view="sed"]');
    const cornerWrap = this.dialog?.querySelector<HTMLElement>('[data-view="corner"]');
    if (sedWrap) {
      const ro = observeElementResize(sedWrap, () => {
        if (this.activeTab === 'sed') this.drawSedCanvas();
      });
      if (ro) this.resizeObservers.push(ro);
    }
    if (cornerWrap) {
      const ro = observeElementResize(cornerWrap, () => {
        if (this.activeTab === 'corner') this.drawCornerCanvas();
      });
      if (ro) this.resizeObservers.push(ro);
    }
  }

  private detachResizeObservers(): void {
    for (const ro of this.resizeObservers) ro.disconnect();
    this.resizeObservers = [];
  }
}
