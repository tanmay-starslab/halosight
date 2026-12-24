import { API_BASE } from '../api/client';
import { getToolkitGlassIcon } from '../icons/toolkitGlassIcons';
import { copyTextToClipboard, triggerBlobDownload } from '../lib/exportUtils';
import { workspaceRouter } from '../state/workspaceRouter';
import { observeElementResize, prepareHiDpiCanvas } from '../utils/canvasHiDpi';
import { drawMathText } from '../utils/mathFormat';
import { UI_MONO, UI_SANS } from '../utils/typography';
import { uisfx } from '../utils/uisfx';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { consumeEscapeEvent } from '../lib/modalOverlayGuard';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { LabView } from './LabView';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
import {
  TOOLKIT_UPLOAD_WITH_HDF5_ACCEPT,
  exportToolkitJson,
  formatEngineProvenance,
  parseUploadedToolkitFile,
  triggerToolkitEnvInstall,
  type EngineProvenanceMode,
  type UploadedToolkitDataset,
} from '../lib/toolkitRealTools';
import {
  extractPhotometryPointsFromDataset,
  isManagedEnvReady,
  probeUpstreamSedPackage,
  runUpstreamSedEngine,
  type SedPhotometryInputPoint,
  type UpstreamSedExecutionResult,
} from '../lib/sedSpectraRealTools';
import { engineModeOf } from '../lib/engineProvenanceLine';
export type DspsDustLawKind = 'calzetti' | 'charlot_fall';
export type DspsFilterSuiteKind = 'all' | 'jwst' | 'hst' | 'sdss' | 'lsst';
export type DspsTabId = 'sfh' | 'sed' | 'gradients' | 'lab';

export interface DspsToolkitRequest {
  preset_id: string;
  redshift: number;
  lgm_halo: number;
  lgm_crit: number;
  lg_eps_ms: number;
  t_quench_gyr: number;
  dt_quench_gyr: number;
  lg_q_drop: number;
  lg_z_solar: number;
  a_v: number;
  dust_law: DspsDustLawKind;
  filter_suite: DspsFilterSuiteKind;
  n_time: number;
  n_wave: number;
}

export interface DspsSfhPoint {
  t_gyr: number;
  lookback_gyr: number;
  lgm_halo: number;
  sfr_ms_msun_yr: number;
  quench_factor: number;
  sfr_msun_yr: number;
  lg_mstar_cum: number;
  lg_z_solar: number;
}

export interface DspsSedPoint {
  wave_rest_a: number;
  wave_obs_a: number;
  log10_lnu_intrinsic: number;
  log10_lnu_attenuated: number;
  fnu_obs_ujy: number;
  dust_atten_mag: number;
  dlog10_lnu_dlgm_crit: number;
  dlog10_lnu_dt_quench: number;
  dlog10_lnu_da_v: number;
}

export interface DspsPhotometryPoint {
  filter_id: string;
  survey: string;
  band_label: string;
  wave_eff_a: number;
  fwhm_a: number;
  rest_ab_mag: number;
  obs_ab_mag: number;
  obs_flux_ujy: number;
  obs_covered?: boolean;
  dm_obs_dlgm_crit: number;
  dm_obs_dt_quench: number;
  dm_obs_da_v: number;
}

export interface DspsSummary {
  t_obs_gyr: number;
  luminosity_distance_mpc: number;
  distance_modulus: number;
  log10_mstar_formed: number;
  log10_mstar_surviving: number;
  sfr_now_msun_yr: number;
  log10_ssfr_yr: number;
  mass_weighted_age_gyr: number;
  mass_weighted_lg_z_solar: number;
  is_quenched: boolean;
  quenched_fraction_now: number;
  u_minus_v_rest: number;
  v_minus_j_rest: number;
  dn4000: number;
  log10_lbol_lsun: number;
  f_dust_absorbed: number;
  peak_grad_lgm_crit: number;
  peak_grad_t_quench: number;
  peak_grad_a_v: number;
}

export interface DspsPreset {
  id: string;
  name: string;
  summary: string;
  request: DspsToolkitRequest;
}

export interface DspsBridgeStatus {
  native_engine: string;
  native_available: boolean;
  python_version: string | null;
  dsps_available: boolean;
  dsps_version: string | null;
  diffstar_available: boolean;
  diffstar_version: string | null;
  jax_available: boolean;
  jax_version: string | null;
  external_bridge_ready: boolean;
  install_command: string;
}

export interface DspsToolkitResult {
  engine_mode?: string;
  preset_id: string;
  redshift: number;
  lgm_halo: number;
  lgm_crit: number;
  lg_eps_ms: number;
  t_quench_gyr: number;
  dt_quench_gyr: number;
  lg_q_drop: number;
  lg_z_solar: number;
  a_v: number;
  dust_law: DspsDustLawKind;
  filter_suite: DspsFilterSuiteKind;
  summary: DspsSummary;
  sfh_profile: DspsSfhPoint[];
  sed_profile: DspsSedPoint[];
  photometry: DspsPhotometryPoint[];
  run_dsps_py: string;
  bibtex: string;
  presets: DspsPreset[];
  elapsed_ms: number;
}

export const DSPS_DEFAULT_REQUEST: DspsToolkitRequest = {
  preset_id: 'mw_starforming_z0',
  redshift: 0.05,
  lgm_halo: 12.0,
  lgm_crit: 11.8,
  lg_eps_ms: -0.60,
  t_quench_gyr: 15.0,
  dt_quench_gyr: 0.65,
  lg_q_drop: -2.0,
  lg_z_solar: 0.0,
  a_v: 0.55,
  dust_law: 'calzetti',
  filter_suite: 'all',
  n_time: 80,
  n_wave: 180,
};

export const DSPS_PRESET_MAP: Readonly<Record<string, DspsToolkitRequest>> = {
  mw_starforming_z0: { ...DSPS_DEFAULT_REQUEST },
  quenched_elliptical_z05: {
    preset_id: 'quenched_elliptical_z05',
    redshift: 0.50,
    lgm_halo: 13.0,
    lgm_crit: 11.9,
    lg_eps_ms: -0.52,
    t_quench_gyr: 4.2,
    dt_quench_gyr: 0.45,
    lg_q_drop: -2.4,
    lg_z_solar: 0.15,
    a_v: 0.15,
    dust_law: 'calzetti',
    filter_suite: 'all',
    n_time: 80,
    n_wave: 180,
  },
  dusty_starburst_z2: {
    preset_id: 'dusty_starburst_z2',
    redshift: 2.0,
    lgm_halo: 12.2,
    lgm_crit: 11.7,
    lg_eps_ms: -0.42,
    t_quench_gyr: 12.0,
    dt_quench_gyr: 0.60,
    lg_q_drop: -2.0,
    lg_z_solar: -0.25,
    a_v: 1.65,
    dust_law: 'charlot_fall',
    filter_suite: 'all',
    n_time: 80,
    n_wave: 180,
  },
  highz_jwst_z6: {
    preset_id: 'highz_jwst_z6',
    redshift: 6.0,
    lgm_halo: 11.2,
    lgm_crit: 11.4,
    lg_eps_ms: -0.55,
    t_quench_gyr: 10.0,
    dt_quench_gyr: 0.35,
    lg_q_drop: -2.0,
    lg_z_solar: -1.1,
    a_v: 0.25,
    dust_law: 'calzetti',
    filter_suite: 'all',
    n_time: 80,
    n_wave: 180,
  },
};

function fmtDspsFixed(v: number, digits: number): string {
  return Number.isFinite(v) ? v.toFixed(digits) : '';
}

function fmtDspsExp(v: number, digits: number): string {
  return Number.isFinite(v) ? v.toExponential(digits) : '';
}

export function buildDspsCsv(result: DspsToolkitResult): string {
  const header =
    'wave_rest_A,wave_obs_A,log10_Lnu_intrinsic,log10_Lnu_attenuated,fnu_obs_uJy,dust_atten_mag,dlog10Lnu_dlgm_crit,dlog10Lnu_dt_quench,dlog10Lnu_dAv';
  const rows = result.sed_profile.map((pt) =>
    [
      fmtDspsFixed(pt.wave_rest_a, 2),
      fmtDspsFixed(pt.wave_obs_a, 2),
      fmtDspsFixed(pt.log10_lnu_intrinsic, 5),
      fmtDspsFixed(pt.log10_lnu_attenuated, 5),
      fmtDspsExp(pt.fnu_obs_ujy, 4),
      fmtDspsFixed(pt.dust_atten_mag, 4),
      fmtDspsFixed(pt.dlog10_lnu_dlgm_crit, 5),
      fmtDspsFixed(pt.dlog10_lnu_dt_quench, 5),
      fmtDspsFixed(pt.dlog10_lnu_da_v, 5),
    ].join(','),
  );
  return [header, ...rows].join('\n');
}

const STYLE_ID = 'hs-dsps-toolkit-modal-styles';

function ensureStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    .dsps-overlay {
      position: fixed;
      inset: 0;
      z-index: var(--z-modal);
      display: none;
      align-items: center;
      justify-content: center;
      background: rgba(5, 8, 18, 0.72);
      backdrop-filter: blur(8px);
      font-family: var(--font-sans);
      color: var(--text-primary, #e2e8f0);
      padding: 16px;
    }
    .dsps-overlay.open {
      display: flex;
    }
    .dsps-dialog {
      width: min(1240px, 96vw);
      max-height: 92vh;
      display: flex;
      flex-direction: column;
      background: var(--bg-surface, #0f172a);
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.24));
      border-radius: 14px;
      overflow: hidden;
      box-shadow: 0 24px 64px rgba(0, 0, 0, 0.55);
    }
    .dsps-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 12px 18px;
      border-bottom: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.22));
      background: var(--bg-elevated, #111c33);
    }
    .dsps-title-wrap {
      display: flex;
      align-items: center;
      gap: 10px;
      min-width: 0;
    }
    .dsps-title {
      font-size: 15px;
      font-weight: 700;
      margin: 0;
      color: var(--text-primary, #f8fafc);
    }
    .dsps-subtitle {
      font-size: 11.5px;
      color: var(--text-secondary, #94a3b8);
      margin: 2px 0 0;
    }
    .dsps-header-actions {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-shrink: 0;
    }
    .dsps-badge {
      font-family: var(--font-mono);
      font-size: 11px;
      padding: 3px 8px;
      border-radius: 999px;
      border: 1px solid rgba(56, 189, 248, 0.4);
      background: rgba(14, 165, 233, 0.14);
      color: #7dd3fc;
    }
    .dsps-btn {
      font-family: var(--font-sans);
      font-size: 12px;
      font-weight: 600;
      padding: 6px 11px;
      border-radius: 7px;
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.28));
      background: var(--bg-elevated, #1e293b);
      color: var(--text-primary, #f1f5f9);
      cursor: pointer;
      transition: background 120ms ease, border-color 120ms ease;
    }
    .dsps-btn:hover {
      border-color: #38bdf8;
    }
    .dsps-btn-primary {
      background: #0369a1;
      border-color: #38bdf8;
      color: #ffffff;
    }
    .dsps-btn-primary:hover {
      background: #075985;
    }
    .dsps-body {
      display: grid;
      grid-template-columns: 310px minmax(0, 1fr);
      min-height: 0;
      flex: 1;
      overflow: hidden;
    }
    .dsps-body.dsps-body-lab {
      grid-template-columns: 1fr;
    }
    .dsps-body.dsps-body-lab .dsps-sidebar,
    .dsps-body.dsps-body-lab .dsps-kpi-grid,
    .dsps-body.dsps-body-lab .dsps-table-wrap,
    .dsps-body.dsps-body-lab .dsps-status-line {
      display: none;
    }
    .dsps-sidebar {
      padding: 14px;
      border-right: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 11px;
      background: var(--bg-panel, #0b1222);
    }
    .dsps-section-label {
      font-size: 10.5px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: var(--text-secondary, #94a3b8);
      margin-top: 2px;
    }
    .dsps-preset-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 6px;
    }
    .dsps-preset-btn {
      font-family: var(--font-sans);
      font-size: 11px;
      font-weight: 600;
      padding: 6px 7px;
      border-radius: 7px;
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.25));
      background: var(--bg-elevated, #152138);
      color: var(--text-primary, #e2e8f0);
      cursor: pointer;
      text-align: left;
    }
    .dsps-preset-btn.active {
      border-color: #38bdf8;
      background: rgba(14, 165, 233, 0.2);
    }
    .dsps-field {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .dsps-field-row {
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 11.5px;
      color: var(--text-primary, #e2e8f0);
    }
    .dsps-val {
      font-family: var(--font-mono);
      font-size: 11.5px;
      color: #7dd3fc;
    }
    .dsps-range {
      width: 100%;
      accent-color: #38bdf8;
    }
    .dsps-select {
      font-family: var(--font-sans);
      font-size: 12px;
      padding: 6px 8px;
      border-radius: 6px;
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.28));
      background: var(--bg-elevated, #152138);
      color: var(--text-primary, #f1f5f9);
    }
    .dsps-export-row {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 6px;
      margin-top: 4px;
    }
    .dsps-main {
      display: flex;
      flex-direction: column;
      min-width: 0;
      min-height: 0;
      overflow-y: auto;
      padding: 14px 16px;
      gap: 12px;
    }
    .dsps-kpi-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(128px, 1fr));
      gap: 8px;
    }
    .dsps-kpi {
      padding: 8px 10px;
      border-radius: 8px;
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
      background: var(--bg-elevated, #131f36);
    }
    .dsps-kpi-label {
      font-size: 10.5px;
      color: var(--text-secondary, #94a3b8);
    }
    .dsps-kpi-val {
      font-family: var(--font-mono);
      font-size: 14px;
      font-weight: 700;
      color: var(--text-primary, #f8fafc);
      margin-top: 2px;
    }
    .dsps-tabs {
      display: flex;
      gap: 6px;
      border-bottom: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
      padding-bottom: 8px;
    }
    .dsps-tab {
      font-family: var(--font-sans);
      font-size: 12px;
      font-weight: 600;
      min-height: 24px;
      min-width: 24px;
      padding: 6px 12px;
      border-radius: 7px;
      border: 1px solid transparent;
      background: transparent;
      color: var(--text-secondary, #94a3b8);
      cursor: pointer;
    }
    .dsps-tab.active {
      background: rgba(14, 165, 233, 0.16);
      border-color: rgba(56, 189, 248, 0.45);
      color: var(--text-primary, #f8fafc);
    }
    .dsps-canvas-wrap {
      position: relative;
      width: 100%;
      height: 310px;
      border-radius: 10px;
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.22));
      background: var(--bg-canvas, #090f1d);
      overflow: hidden;
    }
    .dsps-canvas {
      width: 100%;
      height: 100%;
      display: block;
    }
    .dsps-table-wrap {
      max-height: 210px;
      overflow: auto;
      border-radius: 8px;
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
    }
    .dsps-table {
      width: 100%;
      border-collapse: collapse;
      font-family: var(--font-mono);
      font-size: 11.5px;
    }
    .dsps-table th,
    .dsps-table td {
      padding: 6px 8px;
      text-align: right;
      border-bottom: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.14));
    }
    .dsps-table th:first-child,
    .dsps-table td:first-child,
    .dsps-table th:nth-child(2),
    .dsps-table td:nth-child(2) {
      text-align: left;
    }
    .dsps-table th {
      position: sticky;
      top: 0;
      background: var(--bg-elevated, #152138);
      color: var(--text-secondary, #cbd5e1);
      font-family: var(--font-sans);
      font-size: 11px;
      font-weight: 700;
    }
    .dsps-status-line {
      font-size: 11.5px;
      color: var(--text-secondary, #94a3b8);
      min-height: 16px;
    }
    .dsps-status-line.error {
      color: #f87171;
    }
    [data-theme="light"] .dsps-overlay {
      background: rgba(15, 23, 42, 0.45);
      color: #0f172a;
    }
    [data-theme="light"] .dsps-dialog {
      background: #ffffff;
      border-color: #cbd5e1;
      color: #0f172a;
    }
    [data-theme="light"] .dsps-header {
      background: #f8fafc;
      border-bottom-color: #cbd5e1;
    }
    [data-theme="light"] .dsps-title {
      color: #0f172a;
    }
    [data-theme="light"] .dsps-subtitle,
    [data-theme="light"] .dsps-section-label,
    [data-theme="light"] .dsps-kpi-label,
    [data-theme="light"] .dsps-status-line {
      color: #475569;
    }
    [data-theme="light"] .dsps-sidebar {
      background: #f8fafc;
      border-right-color: #cbd5e1;
    }
    [data-theme="light"] .dsps-badge {
      background: #e0f2fe;
      border-color: #0284c7;
      color: #0369a1;
    }
    [data-theme="light"] .dsps-btn,
    [data-theme="light"] .dsps-preset-btn,
    [data-theme="light"] .dsps-select {
      background: #ffffff;
      border-color: #cbd5e1;
      color: #0f172a;
    }
    [data-theme="light"] .dsps-btn-primary {
      background: #0369a1;
      border-color: #0369a1;
      color: #ffffff;
    }
    [data-theme="light"] .dsps-preset-btn.active,
    [data-theme="light"] .dsps-tab.active {
      background: #e0f2fe;
      border-color: #0284c7;
      color: #0c4a6e;
    }
    [data-theme="light"] .dsps-val {
      color: #0369a1;
    }
    [data-theme="light"] .dsps-kpi {
      background: #f8fafc;
      border-color: #cbd5e1;
    }
    [data-theme="light"] .dsps-kpi-val {
      color: #0f172a;
    }
    [data-theme="light"] .dsps-canvas-wrap {
      background: #f8fafc;
      border-color: #cbd5e1;
    }
    [data-theme="light"] .dsps-table th {
      background: #f1f5f9;
      color: #334155;
    }
    [data-theme="light"] .dsps-status-line.error {
      color: #b91c1c;
    }
    @media (max-width: 860px) {
      .dsps-body {
        grid-template-columns: 1fr;
      }
      .dsps-sidebar {
        border-right: none;
        border-bottom: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
        max-height: 40vh;
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .dsps-btn {
        transition: none;
      }
    }
  `;
  document.head.appendChild(style);
}

export interface DspsToolkitModalOptions {
  onNotify?: (msg: string, sub?: string) => void;
  onPopOut?: () => void;
  onRunUpstream?: (handoff: {
    redshift: number;
    points: Array<{ label: string; wave_um: number; flux_ujy: number; err_ujy: number }>;
  }) => void;
}

export class DspsToolkitModal {
  private _rovingTablistCleanups: Array<() => void> = [];
  private _bindRovingTablists(): void {
    this._unbindRovingTablists();
    if (typeof this.el?.querySelectorAll !== 'function') return;
    this._rovingTablistCleanups = Array.from(
      this.el.querySelectorAll<HTMLElement>('[role="tablist"]'),
    ).map((tl) => {
      const tabs = Array.from(tl.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
      syncRovingTablistState(tabs, (btn) => btn.dataset.dspsTab === this.activeTab);
      return bindRovingTablist(tl);
    });
  }
  private _unbindRovingTablists(): void {
    if (Array.isArray(this._rovingTablistCleanups)) {
      for (const fn of this._rovingTablistCleanups) fn();
    }
    this._rovingTablistCleanups = [];
  }
  public readonly el: HTMLElement;
  private focusTrap: ModalFocusTrap | null = null;
  private readonly options: DspsToolkitModalOptions;
  private overlay: HTMLDivElement | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private state: DspsToolkitRequest = { ...DSPS_DEFAULT_REQUEST };
  private activeTab: DspsTabId = 'sfh';
  private labView: LabView | null = null;
  private lastResult: DspsToolkitResult | null = null;
  private bridgeStatus: DspsBridgeStatus | null = null;
  private jaxEnvReady = false;
  private activeEngineMode: EngineProvenanceMode = 'analytical_preview';
  private upstreamResult: UpstreamSedExecutionResult | null = null;
  private uploadedDataset: UploadedToolkitDataset | null = null;
  private uploadedPoints: SedPhotometryInputPoint[] | null = null;
  private sspFile = '';
  private installBusy = false;
  private previouslyFocused: HTMLElement | null = null;
  private isOpen = false;
  private runSeq = 0;
  private readonly onKeyDown = (ev: KeyboardEvent): void => {
    if (this.isOpen && ev.key === 'Escape') {
      consumeEscapeEvent(ev);
      ev.preventDefault();
      this.close();
    }
  };

  constructor(options: DspsToolkitModalOptions = {}) {
    this.options = options;
    ensureStyles();
    this.el = document.createElement('div');
    this.mount();
    if (typeof window !== 'undefined') {
      window.addEventListener('keydown', this.onKeyDown);
    }
  }

  public open(opts?: { preset?: string }): void {
    ensureStyles();
    if (!this.overlay) {
      this.mount();
    }
    if (opts?.preset && Object.prototype.hasOwnProperty.call(DSPS_PRESET_MAP, opts.preset)) {
      this.state = { ...DSPS_PRESET_MAP[opts.preset] };
      this.syncControlsFromState();
    }
    this.previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.isOpen = true;
    this.overlay?.classList.add('open');
    (this.focusTrap ??= new ModalFocusTrap(this.el)).activate();
    this.overlay?.setAttribute('aria-hidden', 'false');
    this.overlay?.querySelector<HTMLButtonElement>('[data-dsps-close]')?.focus();
    uisfx.play('popover-open');
    void this.fetchBridgeStatus();
    void this.runModel();
      this._bindRovingTablists();
    if (this.activeTab === 'lab') {
      this.switchTab('lab');
    }
  }

  private destroyed = false;
  private statusAbortController: AbortController | null = null;
  private runAbortController: AbortController | null = null;

  private abortPendingRequests(): void {
    this.runSeq += 1;
    this.statusAbortController?.abort();
    this.statusAbortController = null;
    this.runAbortController?.abort();
    this.runAbortController = null;
  }

  public isModalOpen(): boolean {
    return this.isOpen;
  }

  public close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    this.disposeLabView();
    this.abortPendingRequests();
    this.focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!this.isOpen) return;
    this.isOpen = false;
    this.overlay?.classList.remove('open');
    this.overlay?.setAttribute('aria-hidden', 'true');
    if (!opts?.silent) {
      uisfx.play('popover-close');
      this.previouslyFocused?.focus();
    }
    this.previouslyFocused = null;
  }

  public destroy(): void {
    this.destroyed = true;
    this._unbindRovingTablists();
    this.disposeLabView();
    this.abortPendingRequests();
    this.focusTrap?.destroy();
    this.focusTrap = null;
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', this.onKeyDown);
    }
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.overlay?.remove();
    this.overlay = null;
  }

  private mount(): void {
    const overlay = this.el as HTMLDivElement;
    overlay.className = 'dsps-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-hidden', 'true');
    overlay.setAttribute('aria-label', 'DSPS Diffstar Differentiable SPS');

    const iconSvg = getToolkitGlassIcon('dsps', 30);
    overlay.innerHTML = `
      <div class="dsps-dialog">
        <div class="dsps-header">
          <div class="dsps-title-wrap">
            ${iconSvg}
            <div>
              <h2 class="dsps-title">DSPS / Diffstar Differentiable SPS</h2>
              <p class="dsps-subtitle">Native analytical preview: Diffstar SFH(t), two-blackbody SSP convolution, Calzetti / Charlot-Fall dust, AB photometry, and analytic gradients</p>
            </div>
          </div>
          <div class="dsps-header-actions">
            <span class="dsps-badge" data-dsps-bridge data-tooltip="HaloSight Analytical Preview solver; install or run managed jax env for real upstream dsps" role="status" aria-live="polite">Analytical Preview</span>
            <button type="button" class="dsps-btn" data-dsps-install-env data-cursor="pointer" style="display:none;" data-tooltip="Install managed Python uv environment 'jax' with DSPS, Diffstar, and JAX">Install Managed Env (jax)</button>
            <button type="button" class="dsps-btn" data-dsps-run-upstream data-cursor="pointer" style="display:none;" data-tooltip="Execute real upstream DSPS/JAX Python SED fitting in the managed jax env">Run Upstream</button>
            ${this.options.onRunUpstream ? '<button type="button" class="dsps-btn" data-dsps-sed-lab data-cursor="pointer" data-tooltip="Open photometry and redshift in Upstream SED Workbench">SED Lab</button>' : ''}
            <button type="button" class="dsps-btn" data-dsps-popout data-cursor="pointer" data-tooltip="Open DSPS Diffstar studio in a dedicated pop-out window">Pop Out</button>
            <button type="button" class="dsps-btn" data-dsps-close data-cursor="pointer" data-tooltip="Close DSPS Diffstar studio">Close</button>
          </div>
        </div>
        <div class="dsps-body">
          <aside class="dsps-sidebar">
            <div class="dsps-section-label">Astrophysical Presets</div>
            <div class="dsps-preset-grid">
              <button type="button" class="dsps-preset-btn active" data-dsps-preset="mw_starforming_z0" data-cursor="pointer" data-tooltip="Milky Way-like star-forming spiral at z = 0.05">MW Spiral z=0.05</button>
              <button type="button" class="dsps-preset-btn" data-dsps-preset="quenched_elliptical_z05" data-cursor="pointer" data-tooltip="Early-forming massive elliptical quenched at t = 4.2 Gyr">Quenched z=0.50</button>
              <button type="button" class="dsps-preset-btn" data-dsps-preset="dusty_starburst_z2" data-cursor="pointer" data-tooltip="Cosmic Noon dusty starburst with Charlot-Fall attenuation">Starburst z=2.0</button>
              <button type="button" class="dsps-preset-btn" data-dsps-preset="highz_jwst_z6" data-cursor="pointer" data-tooltip="Low-metallicity high-z JWST reionization galaxy">JWST High-z z=6.0</button>
            </div>

            <div class="dsps-section-label">Diffstar SFH(t) Parameters</div>
            <div class="dsps-field">
              <div class="dsps-field-row"><label for="dsps-redshift">Redshift z</label><span class="dsps-val" data-val="redshift">0.05</span></div>
              <input id="dsps-redshift" class="dsps-range" type="range" data-param="redshift" data-cursor="pointer" min="0" max="10" step="0.05" value="0.05" />
            </div>
            <div class="dsps-field">
              <div class="dsps-field-row"><label for="dsps-lgm-halo">Halo Mass log₁₀(M_halo / M☉)</label><span class="dsps-val" data-val="lgm_halo">12.00</span></div>
              <input id="dsps-lgm-halo" class="dsps-range" type="range" data-param="lgm_halo" data-cursor="pointer" min="9.5" max="14.5" step="0.05" value="12.0" />
            </div>
            <div class="dsps-field">
              <div class="dsps-field-row"><label for="dsps-lgm-crit">Critical Mass log₁₀(M_crit / M☉)</label><span class="dsps-val" data-val="lgm_crit">11.80</span></div>
              <input id="dsps-lgm-crit" class="dsps-range" type="range" data-param="lgm_crit" data-cursor="pointer" min="10.5" max="13.2" step="0.05" value="11.8" />
            </div>
            <div class="dsps-field">
              <div class="dsps-field-row"><label for="dsps-lg-eps-ms">Peak Efficiency log₁₀(ε_ms)</label><span class="dsps-val" data-val="lg_eps_ms">-0.60</span></div>
              <input id="dsps-lg-eps-ms" class="dsps-range" type="range" data-param="lg_eps_ms" data-cursor="pointer" min="-2.0" max="0.0" step="0.05" value="-0.60" />
            </div>
            <div class="dsps-field">
              <div class="dsps-field-row"><label for="dsps-t-quench">Quenching Time t_quench (Gyr)</label><span class="dsps-val" data-val="t_quench_gyr">15.00</span></div>
              <input id="dsps-t-quench" class="dsps-range" type="range" data-param="t_quench_gyr" data-cursor="pointer" min="0.5" max="16.0" step="0.1" value="15.0" />
            </div>
            <div class="dsps-field">
              <div class="dsps-field-row"><label for="dsps-dt-quench">Quench Width Δt_q (Gyr)</label><span class="dsps-val" data-val="dt_quench_gyr">0.65</span></div>
              <input id="dsps-dt-quench" class="dsps-range" type="range" data-param="dt_quench_gyr" data-cursor="pointer" min="0.1" max="3.0" step="0.05" value="0.65" />
            </div>
            <div class="dsps-field">
              <div class="dsps-field-row"><label for="dsps-lg-q-drop">Quench Floor log₁₀(q_drop)</label><span class="dsps-val" data-val="lg_q_drop">-2.00</span></div>
              <input id="dsps-lg-q-drop" class="dsps-range" type="range" data-param="lg_q_drop" data-cursor="pointer" min="-3.5" max="0.0" step="0.1" value="-2.0" />
            </div>

            <div class="dsps-section-label">Metallicity, Dust & Filters</div>
            <div class="dsps-field">
              <div class="dsps-field-row"><label for="dsps-lg-z-solar">Metallicity log₁₀(Z / Z☉)</label><span class="dsps-val" data-val="lg_z_solar">0.00</span></div>
              <input id="dsps-lg-z-solar" class="dsps-range" type="range" data-param="lg_z_solar" data-cursor="pointer" min="-2.0" max="0.35" step="0.05" value="0.0" />
            </div>
            <div class="dsps-field">
              <div class="dsps-field-row"><label for="dsps-a-v">Dust Attenuation A_V (mag)</label><span class="dsps-val" data-val="a_v">0.55</span></div>
              <input id="dsps-a-v" class="dsps-range" type="range" data-param="a_v" data-cursor="pointer" min="0.0" max="3.5" step="0.05" value="0.55" />
            </div>
            <div class="dsps-field">
              <div class="dsps-field-row"><label for="dsps-dust-law">Dust Attenuation Law</label></div>
              <select id="dsps-dust-law" class="dsps-select" data-select="dust_law" data-cursor="pointer">
                <option value="calzetti">Calzetti (2000) Uniform Screen</option>
                <option value="charlot_fall">Charlot-Fall (2000) Two-Component</option>
              </select>
            </div>
            <div class="dsps-field">
              <div class="dsps-field-row"><label for="dsps-filter-suite">Photometry Filter Suite</label></div>
              <select id="dsps-filter-suite" class="dsps-select" data-select="filter_suite" data-cursor="pointer">
                <option value="all">All (JWST + HST + SDSS + LSST)</option>
                <option value="jwst">JWST NIRCam</option>
                <option value="hst">HST ACS / WFC3</option>
                <option value="sdss">SDSS ugriz</option>
                <option value="lsst">LSST Rubin ugrizy</option>
              </select>
            </div>
            <div class="dsps-field">
              <div class="dsps-field-row"><label for="dsps-n-time">Time Grid Steps (n_time)</label><span class="dsps-val" data-val="n_time">80</span></div>
              <input id="dsps-n-time" class="dsps-range" type="range" data-param="n_time" data-cursor="pointer" min="32" max="160" step="8" value="80" />
            </div>
            <div class="dsps-field">
              <div class="dsps-field-row"><label for="dsps-n-wave">Wavelength Bins (n_wave)</label><span class="dsps-val" data-val="n_wave">180</span></div>
              <input id="dsps-n-wave" class="dsps-range" type="range" data-param="n_wave" data-cursor="pointer" min="96" max="320" step="16" value="180" />
            </div>

            <div class="dsps-section-label">User Data &amp; Upstream Options</div>
            <div class="dsps-field">
              <div class="dsps-field-row"><label for="dsps-upload-input">User SED / Photometry</label></div>
              <input id="dsps-upload-input" type="file" accept="${TOOLKIT_UPLOAD_WITH_HDF5_ACCEPT}" data-dsps-upload-input style="display:none;" aria-label="Upload user SED or photometry file" />
              <div style="display:flex;gap:6px;">
                <button type="button" class="dsps-btn" data-dsps-upload-btn data-cursor="pointer" style="flex:1;">Upload CSV / FITS / HDF5</button>
                <button type="button" class="dsps-btn" data-dsps-upload-clear data-cursor="pointer" style="display:none;">Clear</button>
              </div>
              <div class="dsps-val" data-dsps-upload-status style="margin-top:4px;font-size:11px;opacity:0.85;">No user dataset loaded</div>
            </div>
            <div class="dsps-field">
              <div class="dsps-field-row"><label for="dsps-ssp-file">Upstream SSP HDF5 (optional)</label></div>
              <input id="dsps-ssp-file" type="text" class="dsps-select" data-dsps-ssp-file placeholder="Confined ssp_data.h5 path (optional)" />
            </div>

            <button type="button" class="dsps-btn dsps-btn-primary" data-dsps-run data-cursor="pointer" data-tooltip="Evaluate Diffstar SFH, SSP SED, photometry, and analytic gradients">Run</button>
            <div class="dsps-export-row">
              <button type="button" class="dsps-btn" data-dsps-export="csv" data-cursor="pointer" data-tooltip="Download SED and analytic gradients as CSV">Export CSV</button>
              <button type="button" class="dsps-btn" data-dsps-export="json" data-cursor="pointer" data-tooltip="Download complete DSPS result payload as JSON">Export JSON</button>
              <button type="button" class="dsps-btn" data-dsps-export="python" data-cursor="pointer" data-tooltip="Download canonical Python JAX dsps and diffstar script">Export Python</button>
              <button type="button" class="dsps-btn" data-dsps-export="bibtex" data-cursor="pointer" data-tooltip="Copy Hearin+23 DSPS and Alarcon+23 Diffstar BibTeX citations">Copy BibTeX</button>
            </div>
          </aside>

          <section class="dsps-main">
            <div class="dsps-kpi-grid" data-dsps-kpis></div>
            <div class="dsps-tabs" role="tablist" aria-label="DSPS diagnostic views">
              <button type="button" id="dsps-tab-sfh" class="dsps-tab active" role="tab" aria-selected="true" aria-controls="dsps-tabpanel" tabindex="0" data-dsps-tab="sfh" data-cursor="pointer" data-tooltip="Diffstar main-sequence vs quenched star formation history and metallicity evolution">SFH(t) &amp; Z(t)</button>
              <button type="button" id="dsps-tab-sed" class="dsps-tab" role="tab" aria-selected="false" aria-controls="dsps-tabpanel" tabindex="-1" data-dsps-tab="sed" data-cursor="pointer" data-tooltip="Intrinsic vs dust-attenuated broadband SED with survey AB photometry markers">Broadband SED &amp; Photometry</button>
              <button type="button" id="dsps-tab-gradients" class="dsps-tab" role="tab" aria-selected="false" aria-controls="dsps-tabpanel" tabindex="-1" data-dsps-tab="gradients" data-cursor="pointer" data-tooltip="Analytic forward-mode gradients mirroring JAX autodiff">Gradient Sensitivities</button>
              <button type="button" id="dsps-tab-lab" class="dsps-tab" role="tab" aria-selected="false" aria-controls="dsps-panel-lab" tabindex="-1" data-dsps-tab="lab" data-cursor="pointer" data-tooltip="Runs dsps and JAX on your SFH table or parameters">Your data</button>
            </div>
            <div id="dsps-tabpanel" class="dsps-canvas-wrap" role="tabpanel" aria-labelledby="dsps-tab-sfh">
              <canvas role="img" class="dsps-canvas" data-dsps-canvas data-cursor="crosshair" aria-label="Dsps diagnostic plot"></canvas>
            </div>
            <div id="dsps-panel-lab" role="tabpanel" aria-labelledby="dsps-tab-lab" hidden></div>
            <div class="dsps-table-wrap">
              <table class="dsps-table" data-dsps-table>
                <thead>
                  <tr>
                    <th>Survey</th>
                    <th>Band</th>
                    <th>λ_eff (Å)</th>
                    <th>M_AB (Rest)</th>
                    <th>m_AB (Obs)</th>
                    <th>f_ν (μJy)</th>
                    <th>∂m/∂lgM_c</th>
                    <th>∂m/∂t_q</th>
                    <th>∂m/∂A_V</th>
                  </tr>
                </thead>
                <tbody data-dsps-tbody></tbody>
              </table>
            </div>
            <div class="dsps-status-line" data-dsps-status role="status" aria-live="polite"></div>
          </section>
        </div>
      </div>
    `;

    overlay.addEventListener('click', (ev) => {
      if (ev.target === overlay) this.close();
    });
    overlay.querySelector('[data-dsps-close]')?.addEventListener('click', () => this.close());
    overlay.querySelector('[data-dsps-install-env]')?.addEventListener('click', () => {
      void this.installManagedEnv();
    });
    overlay.querySelector('[data-dsps-run-upstream]')?.addEventListener('click', () => {
      void this.runUpstreamModel();
    });
    overlay.querySelector('[data-dsps-sed-lab]')?.addEventListener('click', () => {
      if (!this.options.onRunUpstream) return;
      const pts = this.uploadedPoints ?? (this.lastResult?.photometry ?? [])
        .filter((p) => p.obs_flux_ujy > 0)
        .map((p) => ({
          label: p.band_label,
          wave_um: p.wave_eff_a / 1e4,
          flux_ujy: p.obs_flux_ujy,
          err_ujy: Math.max(p.obs_flux_ujy * 0.08, 1e-4),
        }));
      this.close();
      this.options.onRunUpstream({ redshift: this.state.redshift, points: pts });
    });
    const uploadInput = overlay.querySelector<HTMLInputElement>('[data-dsps-upload-input]');
    overlay.querySelector('[data-dsps-upload-btn]')?.addEventListener('click', () => {
      if (!uploadInput) return;
      uploadInput.value = '';
      uploadInput.click();
    });
    uploadInput?.addEventListener('change', () => {
      const file = uploadInput.files?.[0];
      if (file) void this.handleFileUpload(file);
    });
    overlay.querySelector('[data-dsps-upload-clear]')?.addEventListener('click', () => {
      this.uploadedDataset = null;
      this.uploadedPoints = null;
      this.syncUploadUi();
      this.drawActiveChart();
    });
    overlay.querySelector<HTMLInputElement>('[data-dsps-ssp-file]')?.addEventListener('input', (ev) => {
      this.sspFile = (ev.target as HTMLInputElement).value.trim();
    });
    overlay.querySelector('[data-dsps-popout]')?.addEventListener('click', () => {
      if (this.options.onPopOut) {
        this.options.onPopOut();
      } else {
        workspaceRouter.popOutToolkit('dsps');
      }
    });
    overlay.querySelector('[data-dsps-run]')?.addEventListener('click', () => {
      void this.runModel();
    });

    overlay.querySelectorAll<HTMLButtonElement>('[data-dsps-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.dspsPreset ?? 'mw_starforming_z0';
        const preset = DSPS_PRESET_MAP[id];
        if (!preset) return;
        this.state = { ...preset };
        this.syncControlsFromState();
        void this.runModel();
      });
    });

    overlay.querySelectorAll<HTMLInputElement>('[data-param]').forEach((input) => {
      input.addEventListener('input', () => {
        const key = input.dataset.param as keyof DspsToolkitRequest;
        const val = Number(input.value);
        if (!Number.isFinite(val)) return;
        const isInt = key === 'n_time' || key === 'n_wave';
        const stored = isInt ? Math.round(val) : val;
        (this.state as unknown as Record<string, unknown>)[key] = stored;
        const label = overlay.querySelector(`[data-val="${key}"]`);
        if (label) label.textContent = isInt ? String(stored) : stored.toFixed(2);
      });
      input.addEventListener('change', () => {
        void this.runModel();
      });
    });

    overlay.querySelectorAll<HTMLSelectElement>('[data-select]').forEach((sel) => {
      sel.addEventListener('change', () => {
        const key = sel.dataset.select;
        if (key === 'dust_law') {
          this.state.dust_law = sel.value as DspsDustLawKind;
        } else if (key === 'filter_suite') {
          this.state.filter_suite = sel.value as DspsFilterSuiteKind;
        }
        void this.runModel();
      });
    });

    overlay.querySelectorAll<HTMLButtonElement>('[data-dsps-tab]').forEach((tab) => {
      tab.addEventListener('click', () => {
        const next = (tab.dataset.dspsTab as DspsTabId) || 'sfh';
        this.switchTab(next);
      });
    });

    overlay.querySelectorAll<HTMLButtonElement>('[data-dsps-export]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!this.lastResult) return;
        const mode = btn.dataset.dspsExport;
        if (mode === 'csv') {
          triggerBlobDownload(
            new Blob([buildDspsCsv(this.lastResult)], { type: 'text/csv;charset=utf-8' }),
            `dsps_${this.lastResult.preset_id}_sed_gradients.csv`,
          );
        } else if (mode === 'json') {
          const prov = this.currentProvenance();
          exportToolkitJson(
            `dsps_${this.lastResult.preset_id}.json`,
            {
              toolkit: 'dsps',
              engine_mode: prov.mode,
              engine_label: prov.badgeText,
              env_group: 'jax',
              upstream_version: this.upstreamResult?.engine_version ?? this.bridgeStatus?.dsps_version ?? null,
              uploaded_file: this.uploadedDataset?.filename ?? null,
              uploaded_rows: this.uploadedDataset?.rowCount ?? 0,
            },
            this.state,
            {
              analytical_preview: this.lastResult,
              upstream: this.upstreamResult,
            },
          );
        } else if (mode === 'python') {
          triggerBlobDownload(
            new Blob([this.lastResult.run_dsps_py], { type: 'text/x-python;charset=utf-8' }),
            `run_dsps_${this.lastResult.preset_id}.py`,
          );
        } else if (mode === 'bibtex') {
          const bibtex = this.lastResult.bibtex;
          void copyTextToClipboard(bibtex).then((ok) => {
            if (this.destroyed) return;
            if (ok) {
              this.setStatus('Copied DSPS (Hearin+23) and Diffstar (Alarcon+23) BibTeX to clipboard.');
            } else {
              this.setStatus('Clipboard unavailable: unable to copy DSPS/Diffstar BibTeX.', true);
            }
          });
        }
      });
    });

    document.body.appendChild(overlay);
    this.overlay = overlay;
    this.canvas = overlay.querySelector<HTMLCanvasElement>('[data-dsps-canvas]');
    const wrap = overlay.querySelector<HTMLElement>('.dsps-canvas-wrap');
    if (wrap) {
      this.resizeObserver = observeElementResize(wrap, () => {
        if (this.isOpen) this.drawActiveChart();
      });
    }
    this.syncControlsFromState();
    this.renderBridgeBadge();
  }

  private syncControlsFromState(): void {
    if (!this.overlay) return;
    this.overlay.querySelectorAll<HTMLButtonElement>('[data-dsps-preset]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.dspsPreset === this.state.preset_id);
    });
    const numericKeys: (keyof DspsToolkitRequest)[] = [
      'redshift',
      'lgm_halo',
      'lgm_crit',
      'lg_eps_ms',
      't_quench_gyr',
      'dt_quench_gyr',
      'lg_q_drop',
      'lg_z_solar',
      'a_v',
      'n_time',
      'n_wave',
    ];
    for (const key of numericKeys) {
      const val = Number(this.state[key]);
      const isInt = key === 'n_time' || key === 'n_wave';
      const input = this.overlay.querySelector<HTMLInputElement>(`[data-param="${key}"]`);
      if (input) input.value = String(isInt ? Math.round(val) : val);
      const label = this.overlay.querySelector(`[data-val="${key}"]`);
      if (label) label.textContent = isInt ? String(Math.round(val)) : val.toFixed(2);
    }
    const dustSel = this.overlay.querySelector<HTMLSelectElement>('[data-select="dust_law"]');
    if (dustSel) dustSel.value = this.state.dust_law;
    const filterSel = this.overlay.querySelector<HTMLSelectElement>('[data-select="filter_suite"]');
    if (filterSel) filterSel.value = this.state.filter_suite;
  }

  private setStatus(msg: string, isError = false): void {
    const el = this.overlay?.querySelector<HTMLElement>('[data-dsps-status]');
    if (!el) return;
    el.textContent = msg;
    el.classList.toggle('error', isError);
  }

  private currentProvenance() {
    const installed = Boolean(this.bridgeStatus?.external_bridge_ready || this.jaxEnvReady);
    return formatEngineProvenance({
      toolkitName: 'DSPS',
      packageLabel: 'dsps',
      envGroup: 'jax',
      activeMode: this.activeEngineMode,
      upstreamInstalled: installed,
      upstreamVersion: this.upstreamResult?.engine_version ?? this.bridgeStatus?.dsps_version ?? null,
    });
  }

  private renderBridgeBadge(): void {
    const prov = this.currentProvenance();
    const badge = this.overlay?.querySelector<HTMLElement>('[data-dsps-bridge]');
    if (badge) {
      badge.textContent = prov.badgeText;
      badge.dataset.tooltip = prov.tooltip;
    }
    const installBtn = this.overlay?.querySelector<HTMLButtonElement>('[data-dsps-install-env]');
    if (installBtn) {
      installBtn.style.display = prov.installVisible ? 'inline-block' : 'none';
      installBtn.textContent = prov.installLabel;
      installBtn.disabled = this.installBusy;
    }
    const upstreamBtn = this.overlay?.querySelector<HTMLButtonElement>('[data-dsps-run-upstream]');
    if (upstreamBtn) {
      upstreamBtn.style.display = prov.upstreamInstalled ? 'inline-block' : 'none';
    }
  }

  private syncUploadUi(): void {
    const st = this.overlay?.querySelector<HTMLElement>('[data-dsps-upload-status]');
    const clr = this.overlay?.querySelector<HTMLButtonElement>('[data-dsps-upload-clear]');
    if (st) {
      if (this.uploadedDataset) {
        const ptInfo = this.uploadedPoints ? ` (${this.uploadedPoints.length} SED pts mapped)` : '';
        st.textContent = `${this.uploadedDataset.summary}${ptInfo}`;
      } else {
        st.textContent = 'No user dataset loaded';
      }
    }
    if (clr) clr.style.display = this.uploadedDataset ? 'inline-block' : 'none';
  }

  private async handleFileUpload(file: File): Promise<void> {
    try {
      const ds = await parseUploadedToolkitFile(file);
      this.uploadedDataset = ds;
      this.uploadedPoints = extractPhotometryPointsFromDataset(ds);
      this.syncUploadUi();
      this.setStatus(`Loaded ${ds.summary}`);
      this.drawActiveChart();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.setStatus(`Upload failed: ${msg}`, true);
    }
  }

  private async installManagedEnv(): Promise<void> {
    if (this.installBusy) return;
    this.installBusy = true;
    this.renderBridgeBadge();
    const res = await triggerToolkitEnvInstall({
      envGroup: 'jax',
      backendId: 'dsps',
      onProgress: (txt) => {
        this.setStatus(`Installing jax env: ${txt.slice(0, 64)}`);
      },
    });
    this.installBusy = false;
    if (res.ok) {
      this.setStatus('Managed jax environment installed. Re-probing DSPS bridge...');
      await this.fetchBridgeStatus();
    } else {
      this.setStatus(`Install failed: ${res.error ?? 'Unknown error'}`, true);
      this.renderBridgeBadge();
    }
  }

  private async runUpstreamModel(): Promise<void> {
    const pts =
      this.uploadedPoints ??
      (this.lastResult?.photometry ?? [])
        .filter((p) => p.obs_flux_ujy > 0)
        .map((p) => ({
          label: p.band_label,
          wave_um: p.wave_eff_a / 1e4,
          flux_ujy: p.obs_flux_ujy,
          err_ujy: Math.max(p.obs_flux_ujy * 0.08, 1e-4),
        }));
    if (pts.length === 0) {
      this.setStatus('Run preview or upload photometry before running upstream DSPS.', true);
      return;
    }
    this.setStatus('Running real upstream DSPS/JAX in managed jax env...');
    const zLo = Math.max(0.01, Number((this.state.redshift - 0.5).toFixed(2)));
    const zHi = Number((this.state.redshift + 0.5).toFixed(2));
    const res = await runUpstreamSedEngine({
      engine: 'dsps',
      sampler: 'auto',
      dataKind: 'photometry',
      points: pts,
      priors: {
        z: [zLo, zHi],
        log_mstar: [7.0, 12.5],
        av_mag: [0.0, 4.0],
        log_age_gyr: [-1.5, 1.1],
        log_z_zsun: [-2.0, 0.4],
      },
      dustLaw: this.state.dust_law === 'charlot_fall' ? 'cf00' : 'calzetti',
      sspFile: this.sspFile || undefined,
    });
    if (res.ok && res.engine_mode === 'upstream') {
      this.upstreamResult = res;
      this.activeEngineMode = 'upstream';
      this.renderBridgeBadge();
      const bf = res.best_fit;
      this.setStatus(
        `Upstream DSPS v${res.engine_version ?? ''} (${res.sampler_used}): z=${bf?.z.toFixed(3) ?? '--'}, chi2=${res.chi2.toFixed(2)}`,
      );
      this.drawActiveChart();
    } else {
      this.activeEngineMode = 'analytical_preview';
      this.renderBridgeBadge();
      this.setStatus(
        res.fallback_reason ?? res.error ?? 'Upstream DSPS unavailable; Analytical Preview active',
        false,
      );
    }
  }

  private async fetchBridgeStatus(): Promise<void> {
    if (this.destroyed) return;
    this.statusAbortController?.abort();
    const controller = new AbortController();
    this.statusAbortController = controller;
    try {
      const [resp, sedPkg, envReady] = await Promise.all([
        fetch(`${API_BASE}/api/toolkits/dsps/status`, {
          signal: controller.signal,
        }),
        probeUpstreamSedPackage('dsps', { signal: controller.signal }),
        isManagedEnvReady('jax', { signal: controller.signal }),
      ]);
      if (this.destroyed || controller.signal.aborted) return;
      if (resp.ok) {
        const status = (await resp.json()) as DspsBridgeStatus;
        if (this.destroyed || controller.signal.aborted) return;
        this.bridgeStatus = status;
      }
      if (sedPkg?.installed && this.bridgeStatus) {
        this.bridgeStatus = {
          ...this.bridgeStatus,
          external_bridge_ready: true,
          dsps_version: sedPkg.version ?? this.bridgeStatus.dsps_version,
        };
      }
      this.jaxEnvReady = envReady || Boolean(sedPkg?.installed);
      this.renderBridgeBadge();
    } catch {
      // Non-fatal
    } finally {
      if (this.statusAbortController === controller) {
        this.statusAbortController = null;
      }
    }
  }

  private renderColdSkeletons(): void {
    const grid = this.overlay?.querySelector<HTMLElement>('[data-dsps-kpis]');
    if (grid) {
      grid.innerHTML = `<div style="grid-column:1 / -1">${renderSkeletonCardStack({
        label: 'Evaluating DSPS Diffstar SFH and SSP diagnostics',
        cards: [{ titleWidth: 42, lineWidths: [76, 58], compact: true }],
      })}</div>`;
    }
    const tbody = this.overlay?.querySelector<HTMLElement>('[data-dsps-tbody]');
    if (tbody) {
      tbody.innerHTML = `<tr><td colspan="9">${renderSkeletonLines({
        label: 'Synthesizing DSPS photometry and analytic gradients table',
        widths: [64, 88, 76, 82],
        includeTitle: true,
      })}</td></tr>`;
    }
  }

  private clearColdSkeletonsOnError(): void {
    const grid = this.overlay?.querySelector<HTMLElement>('[data-dsps-kpis]');
    if (grid) grid.innerHTML = '';
    const tbody = this.overlay?.querySelector<HTMLElement>('[data-dsps-tbody]');
    if (tbody) tbody.innerHTML = '';
  }

  private async runModel(): Promise<void> {
    if (this.destroyed) return;
    this.runAbortController?.abort();
    const controller = new AbortController();
    this.runAbortController = controller;
    const seq = ++this.runSeq;
    if (!this.lastResult) {
      this.renderColdSkeletons();
    }
    this.setStatus('Evaluating Diffstar SFH(t), SSP convolution, and analytic gradients...');
    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/dsps/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(this.state),
        signal: controller.signal,
      });
      if (this.destroyed || controller.signal.aborted || seq !== this.runSeq) return;
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({ error: resp.statusText }));
        if (this.destroyed || controller.signal.aborted || seq !== this.runSeq) return;
        if (!this.lastResult) {
          this.clearColdSkeletonsOnError();
        }
        this.setStatus(`DSPS solver error: ${err.error ?? resp.statusText}`, true);
        return;
      }
      const data = (await resp.json()) as DspsToolkitResult;
      if (this.destroyed || controller.signal.aborted || seq !== this.runSeq) return;
      this.lastResult = data;
      this.activeEngineMode = engineModeOf(data);
      this.renderBridgeBadge();
      this.renderKpis(data);
      this.renderPhotometryTable(data);
      this.drawActiveChart();
      this.setStatus(
        `Completed in ${data.elapsed_ms.toFixed(1)} ms\u2003t_obs = ${data.summary.t_obs_gyr.toFixed(2)} Gyr\u2003d_L = ${data.summary.luminosity_distance_mpc.toFixed(1)} Mpc\u2003${data.photometry.length} filters`,
      );
    } catch (e) {
      if (this.destroyed || controller.signal.aborted || seq !== this.runSeq) return;
      if (!this.lastResult) {
        this.clearColdSkeletonsOnError();
      }
      this.setStatus(`Network error running DSPS toolkit: ${String(e)}`, true);
    } finally {
      if (this.runAbortController === controller) {
        this.runAbortController = null;
      }
    }
  }

  private renderKpis(res: DspsToolkitResult): void {
    const grid = this.overlay?.querySelector<HTMLElement>('[data-dsps-kpis]');
    if (!grid) return;
    const s = res.summary;
    const items = [
      { label: 'log₁₀(M* / M☉)', value: s.log10_mstar_surviving.toFixed(2) },
      { label: 'SFR (M☉ yr⁻¹)', value: s.sfr_now_msun_yr < 0.01 ? s.sfr_now_msun_yr.toExponential(2) : s.sfr_now_msun_yr.toFixed(2) },
      { label: 'log₁₀(sSFR / yr⁻¹)', value: s.log10_ssfr_yr.toFixed(2) },
      { label: 'Mass-Wtd Age', value: `${s.mass_weighted_age_gyr.toFixed(2)} Gyr` },
      { label: 'Dn4000 Break', value: s.dn4000.toFixed(2) },
      { label: 'Rest U−V / V−J', value: `${s.u_minus_v_rest.toFixed(2)} / ${s.v_minus_j_rest.toFixed(2)}` },
      { label: 'Dust Absorbed', value: `${(s.f_dust_absorbed * 100).toFixed(1)}%` },
      { label: 'State', value: s.is_quenched ? 'Quenched' : 'Star-Forming' },
    ];
    grid.innerHTML = items
      .map(
        (it) =>
          `<div class="dsps-kpi"><div class="dsps-kpi-label">${it.label}</div><div class="dsps-kpi-val">${it.value}</div></div>`,
      )
      .join('');
  }

  private renderPhotometryTable(res: DspsToolkitResult): void {
    const tbody = this.overlay?.querySelector<HTMLElement>('[data-dsps-tbody]');
    if (!tbody) return;
    tbody.innerHTML = res.photometry
      .map(
        (ph) => `<tr>
          <td>${ph.survey}</td>
          <td>${ph.band_label}</td>
          <td>${Math.round(ph.wave_eff_a)}</td>
          <td>${ph.rest_ab_mag.toFixed(2)}</td>
          <td${ph.obs_covered === false ? ' data-tooltip="Outside redshifted SED coverage"' : ''}>${ph.obs_covered === false ? '—' : ph.obs_ab_mag.toFixed(2)}</td>
          <td>${ph.obs_covered === false ? '0.00' : (ph.obs_flux_ujy < 0.01 ? ph.obs_flux_ujy.toExponential(2) : ph.obs_flux_ujy.toFixed(2))}</td>
          <td>${ph.obs_covered === false ? '—' : ph.dm_obs_dlgm_crit.toFixed(3)}</td>
          <td>${ph.obs_covered === false ? '—' : ph.dm_obs_dt_quench.toFixed(3)}</td>
          <td>${ph.obs_covered === false ? '—' : ph.dm_obs_da_v.toFixed(3)}</td>
        </tr>`,
      )
      .join('');
  }

  private ensureLabViewMounted(): void {
    const host = this.overlay?.querySelector<HTMLElement>('#dsps-panel-lab');
    if (!host) return;
    if (!this.labView) {
      this.labView = new LabView('dsps', {
        onNotify: this.options.onNotify,
        onOpenBuiltin: () => this.switchTab('sfh'),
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

  private switchTab(next: DspsTabId): void {
    this.activeTab = next;
    const overlay = this.overlay;
    if (!overlay) return;
    const tabs = Array.from(overlay.querySelectorAll<HTMLButtonElement>('[data-dsps-tab]'));
    tabs.forEach((b) => b.classList.toggle('active', b.dataset.dspsTab === next));
    syncRovingTablistState(Array.from(overlay.querySelectorAll<HTMLButtonElement>('[data-dsps-tab]')), (b) => b.dataset.dspsTab === next);
    const isLab = next === 'lab';
    overlay.querySelector('.dsps-body')?.classList.toggle('dsps-body-lab', isLab);
    const badge = overlay.querySelector<HTMLElement>('[data-dsps-bridge]');
    if (badge) badge.hidden = isLab;
    const builtinPanel = overlay.querySelector<HTMLElement>('#dsps-tabpanel');
    const labPanel = overlay.querySelector<HTMLElement>('#dsps-panel-lab');
    if (builtinPanel) {
      builtinPanel.hidden = isLab;
      if (!isLab) builtinPanel.setAttribute('aria-labelledby', `dsps-tab-${next}`);
    }
    if (labPanel) labPanel.hidden = !isLab;
    if (isLab) {
      this.ensureLabViewMounted();
      return;
    }
    this.drawActiveChart();
  }

  private drawActiveChart(): void {
    if (this.activeTab === 'lab') return;
    if (!this.canvas || !this.lastResult) return;
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    const setup = prepareHiDpiCanvas(this.canvas, { minSize: 16 });
    if (!setup) return;
    const { ctx, w, h } = setup;
    ctx.clearRect(0, 0, w, h);

    const palette = isLight
      ? {
          bg: '#f8fafc',
          grid: '#cbd5e1',
          axis: '#334155',
          text: '#0f172a',
          muted: '#475569',
          c1: '#0369a1',
          c2: '#b45309',
          c3: '#047857',
          c4: '#7c3aed',
        }
      : {
          bg: '#090f1d',
          grid: 'rgba(148, 163, 184, 0.16)',
          axis: '#94a3b8',
          text: '#f1f5f9',
          muted: '#94a3b8',
          c1: '#38bdf8',
          c2: '#fbbf24',
          c3: '#34d399',
          c4: '#c084fc',
        };

    ctx.fillStyle = palette.bg;
    ctx.fillRect(0, 0, w, h);

    const pad = { left: 62, right: 24, top: 28, bottom: 40 };
    const pw = Math.max(40, w - pad.left - pad.right);
    const ph = Math.max(40, h - pad.top - pad.bottom);

    if (this.activeTab === 'sfh') {
      this.drawSfhPlot(ctx, this.lastResult, pad, pw, ph, palette);
    } else if (this.activeTab === 'sed') {
      this.drawSedPlot(ctx, this.lastResult, pad, pw, ph, palette);
    } else {
      this.drawGradientPlot(ctx, this.lastResult, pad, pw, ph, palette);
    }
  }

  private drawAxes(
    ctx: CanvasRenderingContext2D,
    pad: { left: number; right: number; top: number; bottom: number },
    pw: number,
    ph: number,
    xMin: number,
    xMax: number,
    yMin: number,
    yMax: number,
    xLabel: string,
    yLabel: string,
    palette: { grid: string; axis: string; text: string; muted: string },
  ): void {
    ctx.strokeStyle = palette.grid;
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const gx = pad.left + (i / 4) * pw;
      const gy = pad.top + (i / 4) * ph;
      ctx.beginPath();
      ctx.moveTo(gx, pad.top);
      ctx.lineTo(gx, pad.top + ph);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(pad.left, gy);
      ctx.lineTo(pad.left + pw, gy);
      ctx.stroke();

      const xv = xMin + (i / 4) * (xMax - xMin);
      const yv = yMax - (i / 4) * (yMax - yMin);
      ctx.fillStyle = palette.muted;
      ctx.font = `11px ${UI_MONO}`;
      ctx.textAlign = 'center';
      ctx.fillText(xv.toFixed(2), gx, pad.top + ph + 16);
      ctx.textAlign = 'right';
      ctx.fillText(yv.toFixed(2), pad.left - 8, gy + 4);
    }

    ctx.strokeStyle = palette.axis;
    ctx.strokeRect(pad.left, pad.top, pw, ph);

    ctx.fillStyle = palette.text;
    ctx.font = `600 11.5px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText(xLabel, pad.left + pw / 2, pad.top + ph + 33);

    ctx.save();
    ctx.translate(16, pad.top + ph / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText(yLabel, 0, 0);
    ctx.restore();
  }

  private drawSfhPlot(
    ctx: CanvasRenderingContext2D,
    res: DspsToolkitResult,
    pad: { left: number; right: number; top: number; bottom: number },
    pw: number,
    ph: number,
    palette: { grid: string; axis: string; text: string; muted: string; c1: string; c2: string; c3: string },
  ): void {
    const pts = res.sfh_profile;
    if (pts.length < 2) return;
    const xMin = 0;
    const xMax = Math.max(res.summary.t_obs_gyr, 0.5);
    const lgSfr = pts.map((p) => Math.log10(Math.max(p.sfr_msun_yr, 1e-4)));
    const lgMs = pts.map((p) => Math.log10(Math.max(p.sfr_ms_msun_yr, 1e-4)));
    const yMin = Math.min(-3.0, ...lgSfr, ...lgMs) - 0.2;
    const yMax = Math.max(0.5, ...lgSfr, ...lgMs) + 0.3;

    this.drawAxes(ctx, pad, pw, ph, xMin, xMax, yMin, yMax, 'Cosmic Time t (Gyr)', 'log₁₀(SFR / M☉ yr⁻¹)', palette);

    const sx = (x: number) => pad.left + ((x - xMin) / (xMax - xMin)) * pw;
    const sy = (y: number) => pad.top + ((yMax - y) / (yMax - yMin)) * ph;

    // Main-sequence SFR (dashed)
    ctx.save();
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = palette.c2;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    pts.forEach((p, idx) => {
      const px = sx(p.t_gyr);
      const py = sy(lgMs[idx]);
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();
    ctx.restore();

    // Quenched / Actual SFR (solid)
    ctx.strokeStyle = palette.c1;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    pts.forEach((p, idx) => {
      const px = sx(p.t_gyr);
      const py = sy(lgSfr[idx]);
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();

    // Quenching onset marker if within cosmic age
    if (res.t_quench_gyr <= xMax) {
      const qx = sx(res.t_quench_gyr);
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = palette.c3;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(qx, pad.top);
      ctx.lineTo(qx, pad.top + ph);
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = palette.c3;
      ctx.font = `600 11px ${UI_SANS}`;
      ctx.textAlign = 'left';
      drawMathText(ctx, `t_{quench} = ${res.t_quench_gyr.toFixed(1)} Gyr`, Math.min(qx + 5, pad.left + pw - 110), pad.top + 16);
    }

    // Legend
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.textAlign = 'left';
    ctx.fillStyle = palette.c1;
    ctx.fillText('Actual SFH(t)', pad.left + 10, pad.top + 15);
    ctx.fillStyle = palette.c2;
    ctx.fillText('Main-Sequence SFR(t)', pad.left + 105, pad.top + 15);
  }

  private drawSedPlot(
    ctx: CanvasRenderingContext2D,
    res: DspsToolkitResult,
    pad: { left: number; right: number; top: number; bottom: number },
    pw: number,
    ph: number,
    palette: { grid: string; axis: string; text: string; muted: string; c1: string; c2: string; c3: string; c4: string },
  ): void {
    const pts = res.sed_profile;
    if (pts.length < 2) return;
    const xVals = pts.map((p) => Math.log10(p.wave_rest_a));
    const xMin = xVals[0];
    const xMax = xVals[xVals.length - 1];
    const yAll = pts.flatMap((p) => [p.log10_lnu_intrinsic, p.log10_lnu_attenuated]);
    const yMax = Math.max(...yAll) + 0.3;
    const yMin = Math.max(yMax - 5.5, Math.min(...yAll) - 0.2);

    this.drawAxes(
      ctx,
      pad,
      pw,
      ph,
      xMin,
      xMax,
      yMin,
      yMax,
      'Rest-Frame log₁₀(λ / Å)',
      'log₁₀(L_ν / erg s⁻¹ Hz⁻¹)',
      palette,
    );

    const sx = (x: number) => pad.left + ((x - xMin) / (xMax - xMin)) * pw;
    const sy = (y: number) => pad.top + ((yMax - Math.max(yMin, y)) / (yMax - yMin)) * ph;

    // Intrinsic SED (dashed)
    ctx.save();
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = palette.c2;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    pts.forEach((p, idx) => {
      const px = sx(xVals[idx]);
      const py = sy(p.log10_lnu_intrinsic);
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();
    ctx.restore();

    // Dust-attenuated SED (solid)
    ctx.strokeStyle = palette.c1;
    ctx.lineWidth = 2.3;
    ctx.beginPath();
    pts.forEach((p, idx) => {
      const px = sx(xVals[idx]);
      const py = sy(p.log10_lnu_attenuated);
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();

    // Overlay broadband photometry rest-frame wavelengths
    const surveyColors: Record<string, string> = {
      JWST: palette.c4,
      HST: palette.c3,
      SDSS: palette.c2,
      LSST: palette.c1,
    };
    for (const phPt of res.photometry) {
      const lgW = Math.log10(phPt.wave_eff_a);
      if (lgW < xMin || lgW > xMax) continue;
      // Convert rest AB magnitude back to log10(L_nu) for plotting on the same axis
      const logLnu = -0.4 * (phPt.rest_ab_mag + 48.6) + Math.log10(4 * Math.PI) + 2 * Math.log10(3.08567758e19);
      const px = sx(lgW);
      const py = sy(logLnu);
      ctx.fillStyle = surveyColors[phPt.survey] ?? palette.c1;
      ctx.beginPath();
      ctx.arc(px, py, 3.6, 0, Math.PI * 2);
      ctx.fill();
    }

    if (this.uploadedPoints && this.uploadedPoints.length > 0) {
      const dlCm = Math.max(1.0, res.summary.luminosity_distance_mpc) * 3.08567758e24;
      const onePlusZ = 1 + Math.max(0, res.redshift);
      ctx.fillStyle = palette.c3;
      for (const up of this.uploadedPoints) {
        if (up.flux_ujy <= 0) continue;
        const restWaveA = (up.wave_um * 1e4) / onePlusZ;
        const lgW = Math.log10(Math.max(10, restWaveA));
        if (lgW < xMin || lgW > xMax) continue;
        const fnuCgs = up.flux_ujy * 1e-29;
        const lnu = (4 * Math.PI * dlCm * dlCm * fnuCgs) / onePlusZ;
        const logLnu = Math.log10(Math.max(1e10, lnu));
        const px = sx(lgW);
        const py = sy(logLnu);
        ctx.fillRect(px - 3, py - 3, 6, 6);
      }
    }

    ctx.font = `600 11px ${UI_SANS}`;
    ctx.textAlign = 'left';
    ctx.fillStyle = palette.c1;
    ctx.fillText('Attenuated SED', pad.left + 10, pad.top + 15);
    ctx.fillStyle = palette.c2;
    ctx.fillText('Intrinsic (Dust-Free)', pad.left + 112, pad.top + 15);
    ctx.fillStyle = palette.c4;
    ctx.fillText('Broadband AB Filters', pad.left + 245, pad.top + 15);
  }

  private drawGradientPlot(
    ctx: CanvasRenderingContext2D,
    res: DspsToolkitResult,
    pad: { left: number; right: number; top: number; bottom: number },
    pw: number,
    ph: number,
    palette: { grid: string; axis: string; text: string; muted: string; c1: string; c2: string; c3: string },
  ): void {
    const pts = res.sed_profile;
    if (pts.length < 2) return;
    const xVals = pts.map((p) => Math.log10(p.wave_rest_a));
    const xMin = xVals[0];
    const xMax = xVals[xVals.length - 1];
    const allG = pts.flatMap((p) => [
      p.dlog10_lnu_dlgm_crit,
      p.dlog10_lnu_dt_quench,
      p.dlog10_lnu_da_v,
    ]);
    const yMin = Math.min(-0.5, ...allG) - 0.15;
    const yMax = Math.max(0.5, ...allG) + 0.15;

    this.drawAxes(
      ctx,
      pad,
      pw,
      ph,
      xMin,
      xMax,
      yMin,
      yMax,
      'Rest-Frame log₁₀(λ / Å)',
      '∂log₁₀(L_ν) / ∂θ (Analytic Autodiff)',
      palette,
    );

    const sx = (x: number) => pad.left + ((x - xMin) / (xMax - xMin)) * pw;
    const sy = (y: number) => pad.top + ((yMax - y) / (yMax - yMin)) * ph;

    // Zero reference line
    if (yMin < 0 && yMax > 0) {
      const zy = sy(0);
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = palette.axis;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(pad.left, zy);
      ctx.lineTo(pad.left + pw, zy);
      ctx.stroke();
      ctx.restore();
    }

    const series: Array<{ color: string; label: string; fn: (p: DspsSedPoint) => number }> = [
      { color: palette.c1, label: '∂/∂lgM_crit', fn: (p) => p.dlog10_lnu_dlgm_crit },
      { color: palette.c2, label: '∂/∂t_quench (Gyr⁻¹)', fn: (p) => p.dlog10_lnu_dt_quench },
      { color: palette.c3, label: '∂/∂A_V (mag⁻¹)', fn: (p) => p.dlog10_lnu_da_v },
    ];

    series.forEach((s, sIdx) => {
      ctx.strokeStyle = s.color;
      ctx.lineWidth = 2.1;
      ctx.beginPath();
      pts.forEach((p, idx) => {
        const px = sx(xVals[idx]);
        const py = sy(s.fn(p));
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
      ctx.fillStyle = s.color;
      ctx.font = `600 11px ${UI_SANS}`;
      ctx.textAlign = 'left';
      ctx.fillText(s.label, pad.left + 10 + sIdx * 135, pad.top + 15);
    });
  }
}
