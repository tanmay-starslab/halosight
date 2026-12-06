import { triggerBlobDownload } from '../lib/exportUtils';
import { API_BASE } from '../api/client';
import { store } from '../state/store';
import { escapeHtml } from '../utils/mathFormat';
import { UI_SANS, UI_MONO } from '../utils/typography';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { consumeEscapeEvent } from '../lib/modalOverlayGuard';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { setDetectedOnlyBadge } from '../lib/engineLabel';
import {
  augmentScriptWithUpload,
  createRealDataBridgeBar,
  resolveHonestEngineProvenance,
  type RealDataBridgeBarHandle,
  type ToolkitUploadInspectResult,
} from '../lib/toolkitRealDataBridge';
export type GizmoFirePresetId =
  | 'm12i_latte_mw'
  | 'm12f_bursty_z2'
  | 'm11q_dwarf_starburst'
  | 'm10q_isolated_dwarf'
  | 'm13a1_massive_group';

export type GizmoFireTabId = 'sfh' | 'cgm' | 'ks' | 'script';

export interface GizmoFireConfig {
  preset: GizmoFirePresetId;
  halo_id: string;
  log_mvir_msun: number;
  log_mstar_msun: number;
  redshift: number;
  gas_fraction: number;
  metallicity_zsun: number;
  burstiness_dex: number;
  sigma_gas_msun_pc2: number;
  feedback_boost: number;
  cr_feedback: boolean;
  sfh_window_gyr: number;
  n_sfh_bins: number;
  n_radial_bins: number;
  seed: number;
}

interface GizmoSfhPoint {
  lookback_gyr: number;
  sfr_10myr_msun_yr: number;
  sfr_100myr_msun_yr: number;
  burst_ratio: number;
  eta_m: number;
  eta_e: number;
  eta_z: number;
  mdot_out_msun_yr: number;
  edot_out_erg_s: number;
}

interface GizmoRadialProfilePoint {
  r_over_rvir: number;
  r_kpc: number;
  v_esc_kms: number;
  v_out_cool_kms: number;
  v_out_warm_kms: number;
  v_out_hot_kms: number;
  v_out_95_kms: number;
  f_cov_hi: number;
  f_cov_mgii: number;
  f_cov_civ: number;
  f_cov_ovi: number;
  mdot_shell_msun_yr: number;
}

interface GizmoKsPoint {
  sigma_gas_msun_pc2: number;
  sigma_sfr_fire_msun_yr_kpc2: number;
  sigma_sfr_ks98_msun_yr_kpc2: number;
  t_dep_gyr: number;
  t_ff_myr: number;
  eps_ff: number;
  f_h2: number;
}

interface GizmoFireSummary {
  r_vir_kpc: number;
  v_vir_kms: number;
  v_circ_kms: number;
  t_vir_k: number;
  mean_sfr_msun_yr: number;
  peak_sfr_msun_yr: number;
  burst_duty_cycle: number;
  measured_sigma_sfr_dex: number;
  stellar_mass_formed_msun: number;
  eta_m_025rvir: number;
  eta_e_025rvir: number;
  eta_z_025rvir: number;
  v_out_95_025rvir_kms: number;
  v_esc_025rvir_kms: number;
  f_cov_hi_05rvir: number;
  f_cov_ovi_05rvir: number;
  sigma_sfr_msun_yr_kpc2: number;
  t_dep_gyr: number;
  t_ff_myr: number;
  eps_ff: number;
  f_h2: number;
  feedback_regime: string;
}

interface GizmoFireRunResponse {
  toolkit_id: string;
  engine_mode: string;
  config: GizmoFireConfig;
  summary: GizmoFireSummary;
  sfh_timeline: GizmoSfhPoint[];
  radial_profile: GizmoRadialProfilePoint[];
  ks_track: GizmoKsPoint[];
  run_gizmo_analysis_py: string;
  run_fire_studio_py: string;
  bibtex: string;
}

interface GizmoFireBridgeStatus {
  toolkit_id: string;
  native_engine: string;
  native_available: boolean;
  python_available: boolean;
  python_version: string | null;
  gizmo_analysis_available: boolean;
  gizmo_analysis_version: string | null;
  fire_studio_available: boolean;
  fire_studio_version: string | null;
  h5py_available: boolean;
  external_bridge_ready: boolean;
  install_command: string;
}

export interface GizmoFireToolkitModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}

export interface GizmoFireOpenOptions {
  popout?: boolean;
  presetId?: string | null;
  preset?: string | null;
}


export const GIZMO_FIRE_PRESETS: Record<
  GizmoFirePresetId,
  Omit<GizmoFireConfig, 'preset'> & { label: string }
> = {
  m12i_latte_mw: {
    label: 'm12i Latte MW (z=0)',
    halo_id: 'm12i_res7100',
    log_mvir_msun: 12.06,
    log_mstar_msun: 10.8,
    redshift: 0.0,
    gas_fraction: 0.14,
    metallicity_zsun: 1.0,
    burstiness_dex: 0.22,
    sigma_gas_msun_pc2: 22.0,
    feedback_boost: 1.0,
    cr_feedback: false,
    sfh_window_gyr: 2.0,
    n_sfh_bins: 96,
    n_radial_bins: 28,
    seed: 42,
  },
  m12f_bursty_z2: {
    label: 'm12f High-z Bursty (z=2)',
    halo_id: 'm12f_res7100_z2',
    log_mvir_msun: 11.4,
    log_mstar_msun: 9.5,
    redshift: 2.0,
    gas_fraction: 0.48,
    metallicity_zsun: 0.35,
    burstiness_dex: 0.65,
    sigma_gas_msun_pc2: 180.0,
    feedback_boost: 1.0,
    cr_feedback: false,
    sfh_window_gyr: 2.0,
    n_sfh_bins: 96,
    n_radial_bins: 28,
    seed: 42,
  },
  m11q_dwarf_starburst: {
    label: 'm11q Bright Dwarf (z=0)',
    halo_id: 'm11q_res880',
    log_mvir_msun: 11.15,
    log_mstar_msun: 8.6,
    redshift: 0.0,
    gas_fraction: 0.55,
    metallicity_zsun: 0.18,
    burstiness_dex: 0.58,
    sigma_gas_msun_pc2: 14.0,
    feedback_boost: 1.0,
    cr_feedback: false,
    sfh_window_gyr: 2.0,
    n_sfh_bins: 96,
    n_radial_bins: 28,
    seed: 42,
  },
  m10q_isolated_dwarf: {
    label: 'm10q Isolated Dwarf (z=0)',
    halo_id: 'm10q_res250',
    log_mvir_msun: 9.9,
    log_mstar_msun: 6.4,
    redshift: 0.0,
    gas_fraction: 0.35,
    metallicity_zsun: 0.04,
    burstiness_dex: 0.85,
    sigma_gas_msun_pc2: 4.5,
    feedback_boost: 1.0,
    cr_feedback: false,
    sfh_window_gyr: 2.0,
    n_sfh_bins: 96,
    n_radial_bins: 28,
    seed: 42,
  },
  m13a1_massive_group: {
    label: 'm13A1 MassiveFIRE (z=0.5)',
    halo_id: 'm13A1_res33000',
    log_mvir_msun: 12.6,
    log_mstar_msun: 11.2,
    redshift: 0.5,
    gas_fraction: 0.07,
    metallicity_zsun: 1.4,
    burstiness_dex: 0.15,
    sigma_gas_msun_pc2: 35.0,
    feedback_boost: 1.0,
    cr_feedback: true,
    sfh_window_gyr: 2.0,
    n_sfh_bins: 96,
    n_radial_bins: 28,
    seed: 42,
  },
};

export function resolveGizmoFirePresetId(raw: string | null | undefined): GizmoFirePresetId | null {
  if (!raw) return null;
  const key = raw.trim().toLowerCase();
  if (key in GIZMO_FIRE_PRESETS) return key as GizmoFirePresetId;
  if (key === 'm12i' || key === 'latte' || key === 'mw') return 'm12i_latte_mw';
  if (key === 'm12f' || key === 'bursty_z2' || key === 'highz') return 'm12f_bursty_z2';
  if (key === 'm11q' || key === 'dwarf') return 'm11q_dwarf_starburst';
  if (key === 'm10q' || key === 'ufd') return 'm10q_isolated_dwarf';
  if (key === 'm13a1' || key === 'massive_group' || key === 'group') return 'm13a1_massive_group';
  return null;
}

export function fmtFinite(val: number | null | undefined, digits = 2, fallback = 'N/A'): string {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return val.toFixed(digits);
}

const STYLE_ELEMENT_ID = 'gizmo-fire-toolkit-modal-styles';

function ensureStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ELEMENT_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ELEMENT_ID;
  style.textContent = `
.gizmo-fire-backdrop {
  position: fixed;
  inset: 0;
  z-index: var(--z-modal, 200);
  background: var(--modal-scrim, rgba(6, 10, 18, 0.78));
  backdrop-filter: blur(8px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
}
.gizmo-fire-backdrop.gizmo-fire-popout {
  padding: 0;
  background: var(--bg-canvas, #0b101b);
}
.gizmo-fire-dialog {
  width: min(1240px, 96vw);
  height: min(860px, 94vh);
  background: var(--bg-surface-solid, #0e1422);
  color: var(--text-primary, #e6edf7);
  border: 1px solid var(--border-strong, rgba(148, 163, 184, 0.24));
  border-radius: 14px;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  box-shadow: var(--shadow-modal, 0 24px 64px rgba(0, 0, 0, 0.55));
  font-family: ${UI_SANS};
}
.gizmo-fire-backdrop.gizmo-fire-popout .gizmo-fire-dialog {
  width: 100vw;
  height: var(--vh, 100vh);
  border-radius: 0;
  border: none;
}
.gizmo-fire-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 18px;
  background: var(--bg-chrome, #121a2b);
  border-bottom: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.18));
}
.gizmo-fire-title-group h2 {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  color: var(--text-primary, #f8fafc);
}
.gizmo-fire-subtitle {
  margin: 2px 0 0;
  font-size: 12px;
  color: var(--text-muted, #94a3b8);
}
.gizmo-fire-header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.gizmo-fire-btn {
  background: var(--bg-surface-2, #1b263d);
  color: var(--text-primary, #e2e8f0);
  border: 1px solid var(--border-strong, rgba(148, 163, 184, 0.28));
  border-radius: 8px;
  padding: 6px 11px;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}
.gizmo-fire-btn:hover { background: var(--bg-hover, #243352); }
.gizmo-fire-btn:focus-visible { outline: 2px solid #38bdf8; outline-offset: 2px; }
.gizmo-fire-btn-primary {
  background: #0369a1;
  border-color: #38bdf8;
  color: #ffffff;
}
.gizmo-fire-btn-primary:hover { background: #075985; }
.gizmo-fire-body {
  display: grid;
  grid-template-columns: 310px 1fr;
  flex: 1;
  min-height: 0;
}
.gizmo-fire-sidebar {
  padding: 14px;
  border-right: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.16));
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
  background: var(--bg-surface, #101726);
}
.gizmo-fire-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.gizmo-fire-field label {
  font-size: 12px;
  color: var(--text-secondary, #cbd5e1);
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.gizmo-fire-field select,
.gizmo-fire-field input[type="text"] {
  background: var(--bg-canvas, #0b111e);
  color: var(--text-primary, #f1f5f9);
  border: 1px solid var(--border-strong, rgba(148, 163, 184, 0.26));
  border-radius: 6px;
  padding: 6px 8px;
  font-size: 12px;
}
.gizmo-fire-field input[type="range"] {
  width: 100%;
  accent-color: #38bdf8;
}
.gizmo-fire-checkbox-row {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--text-secondary, #cbd5e1);
}
.gizmo-fire-main {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  padding: 14px 16px;
  gap: 12px;
  overflow-y: auto;
}
.gizmo-fire-kpi-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(135px, 1fr));
  gap: 8px;
}
.gizmo-fire-kpi {
  background: var(--bg-surface-2, #131c2e);
  border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.16));
  border-radius: 9px;
  padding: 9px 11px;
}
.gizmo-fire-kpi-label {
  font-size: 11px;
  color: var(--text-muted, #94a3b8);
  margin-bottom: 3px;
}
.gizmo-fire-kpi-val {
  font-size: 15px;
  font-weight: 600;
  color: var(--text-primary, #f8fafc);
  font-family: ${UI_MONO};
}
.gizmo-fire-tablist {
  display: flex;
  gap: 6px;
  border-bottom: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.18));
  padding-bottom: 8px;
}
.gizmo-fire-tab {
  background: transparent;
  color: var(--text-muted, #94a3b8);
  border: 1px solid transparent;
  border-radius: 7px;
  padding: 6px 12px;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}
.gizmo-fire-tab[aria-selected="true"] {
  background: var(--bg-surface-2, #1b2842);
  color: var(--text-primary, #f8fafc);
  border-color: rgba(56, 189, 248, 0.45);
}
.gizmo-fire-canvas-wrap {
  flex: 1;
  min-height: 360px;
  background: var(--canvas-bg, #090e18);
  border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.18));
  border-radius: 10px;
  position: relative;
  overflow: hidden;
}
.gizmo-fire-canvas-wrap canvas {
  width: 100%;
  height: 100%;
  display: block;
}
.gizmo-fire-script-pane {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.gizmo-fire-code-block {
  background: var(--canvas-bg, #090e18);
  border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
  border-radius: 8px;
  padding: 10px 12px;
  font-family: ${UI_MONO};
  font-size: 11.5px;
  color: var(--text-secondary, #cbd5e1);
  overflow: auto;
  max-height: 220px;
  white-space: pre;
  margin: 0;
}
.gizmo-fire-status-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11.5px;
  color: var(--text-muted, #94a3b8);
  padding: 8px 16px;
  border-top: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.16));
  background: var(--bg-chrome, #101726);
}
[data-theme='light'] .gizmo-fire-dialog {
  background: var(--bg-surface-solid, #fcfcf9);
  color: var(--text-primary, #111318);
  border-color: var(--border-strong, rgba(17, 19, 24, 0.18));
  box-shadow: var(--shadow-modal, 0 20px 56px rgba(17, 19, 24, 0.22));
}
[data-theme='light'] .gizmo-fire-header,
[data-theme='light'] .gizmo-fire-sidebar,
[data-theme='light'] .gizmo-fire-status-bar {
  background: var(--bg-chrome, #f5f5f0);
  border-color: var(--border-subtle, rgba(17, 19, 24, 0.12));
}
[data-theme='light'] .gizmo-fire-btn {
  background: #ffffff;
  color: #141821;
  border-color: rgba(17, 19, 24, 0.2);
}
[data-theme='light'] .gizmo-fire-btn:hover {
  background: rgba(17, 19, 24, 0.06);
}
[data-theme='light'] .gizmo-fire-btn-primary {
  background: #0369a1;
  border-color: #0369a1;
  color: #ffffff;
}
[data-theme='light'] .gizmo-fire-btn-primary:hover {
  background: #075985;
  border-color: #075985;
}
[data-theme='light'] .gizmo-fire-field select,
[data-theme='light'] .gizmo-fire-field input[type="text"] {
  background: #ffffff;
  color: #141821;
  border-color: rgba(17, 19, 24, 0.22);
}
[data-theme='light'] .gizmo-fire-kpi {
  background: #f3f3ee;
  border-color: rgba(17, 19, 24, 0.12);
}
[data-theme='light'] .gizmo-fire-tab[aria-selected="true"] {
  background: rgba(2, 132, 199, 0.12);
  color: #0c4a6e;
  border-color: rgba(2, 132, 199, 0.35);
}
[data-theme='light'] .gizmo-fire-canvas-wrap,
[data-theme='light'] .gizmo-fire-code-block {
  background: #f7f7f2;
  border-color: rgba(17, 19, 24, 0.14);
  color: #1e293b;
}
@media (max-width: 860px) {
  .gizmo-fire-body { grid-template-columns: 1fr; }
  .gizmo-fire-sidebar { max-height: 280px; border-right: none; border-bottom: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.16)); }
}
`;
  document.head.appendChild(style);
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

export class GizmoFireToolkitModal {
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
  private readonly opts: GizmoFireToolkitModalOptions;
  private overlay: HTMLDivElement | null = null;
  private isOpenFlag = false;
  private isPopout = false;
  private activeTab: GizmoFireTabId = 'sfh';
  private config: GizmoFireConfig;
  private result: GizmoFireRunResponse | null = null;
  private bridgeStatus: GizmoFireBridgeStatus | null = null;

  private runAbortController: AbortController | null = null;
  private statusAbortController: AbortController | null = null;
  private realBridge: RealDataBridgeBarHandle | null = null;
  private runRequestGen = 0;
  private debounceTimer: number | null = null;
  private resizeHandler: (() => void) | null = null;
  private keydownHandler: ((e: KeyboardEvent) => void) | null = null;
  private previousFocusEl: HTMLElement | null = null;

  constructor(opts: GizmoFireToolkitModalOptions = {}) {
    this.opts = opts;
    this.config = this.buildPresetConfig('m12i_latte_mw');
    this.el = typeof document !== 'undefined'
      ? document.createElement('div')
      : ({} as HTMLDivElement);
    if (typeof document !== 'undefined') {
      this.el.setAttribute('aria-hidden', 'true');
    }
  }

  private buildPresetConfig(preset: GizmoFirePresetId): GizmoFireConfig {
    const spec = GIZMO_FIRE_PRESETS[preset];
    return {
      preset,
      halo_id: spec.halo_id,
      log_mvir_msun: spec.log_mvir_msun,
      log_mstar_msun: spec.log_mstar_msun,
      redshift: spec.redshift,
      gas_fraction: spec.gas_fraction,
      metallicity_zsun: spec.metallicity_zsun,
      burstiness_dex: spec.burstiness_dex,
      sigma_gas_msun_pc2: spec.sigma_gas_msun_pc2,
      feedback_boost: spec.feedback_boost,
      cr_feedback: spec.cr_feedback,
      sfh_window_gyr: spec.sfh_window_gyr,
      n_sfh_bins: spec.n_sfh_bins,
      n_radial_bins: spec.n_radial_bins,
      seed: spec.seed,
    };
  }

  public isOpen(): boolean {
    return this.isOpenFlag;
  }

  public open(openOpts: GizmoFireOpenOptions = {}): void {
    ensureStyles();
    this.isPopout = Boolean(openOpts.popout);

    const activeEl =
      typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;
    if (
      !this.isOpenFlag &&
      activeEl &&
      typeof activeEl.focus === 'function' &&
      !this.overlay?.contains(activeEl)
    ) {
      this.previousFocusEl = activeEl;
    }

    const requestedPreset = resolveGizmoFirePresetId(openOpts.presetId ?? openOpts.preset);
    if (requestedPreset) {
      this.config = this.buildPresetConfig(requestedPreset);
    }

    if (!this.overlay) {
      this.mountDom();
    } else if (this.overlay) {
      this.overlay.classList.toggle('gizmo-fire-popout', this.isPopout);
      this.syncControlsFromConfig();
    }

    if (this.overlay) {
      this.overlay.style.display = 'flex';
    (this.focusTrap ??= new ModalFocusTrap(this.el)).activate({ focusFirst: false });
      this.overlay.setAttribute('aria-hidden', 'false');
    }
    this.isOpenFlag = true;
    this.focusInitialElement();

    void this.fetchBridgeStatus();
    void this.runModel();
      this._bindRovingTablists();
  }

  public close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    this.focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    this.cancelPendingWork();
    if (this.overlay) {
      this.overlay.style.display = 'none';
      this.overlay.setAttribute('aria-hidden', 'true');
    }
    this.isOpenFlag = false;
    const restoreTarget = this.previousFocusEl;
    this.previousFocusEl = null;
    if (
      !opts?.silent &&
      restoreTarget &&
      restoreTarget.isConnected !== false &&
      typeof restoreTarget.focus === 'function'
    ) {
      restoreTarget.focus();
    }
    this.opts.onClose?.();
  }

  public destroy(): void {
    this._unbindRovingTablists();
    this.focusTrap?.destroy();
    this.realBridge?.destroy();
    this.realBridge = null;
    this.cancelPendingWork();
    if (this.resizeHandler) {
      window.removeEventListener('resize', this.resizeHandler);
      this.resizeHandler = null;
    }
    if (this.keydownHandler) {
      window.removeEventListener('keydown', this.keydownHandler);
      this.keydownHandler = null;
    }
    if (this.overlay) {
      this.overlay.remove();
      this.overlay = null;
    }
    this.previousFocusEl = null;
    this.isOpenFlag = false;
  }

  private isElementVisible(el: HTMLElement): boolean {
    let cur: HTMLElement | null = el;
    while (cur && cur !== this.overlay) {
      if (cur.hidden || cur.getAttribute('aria-hidden') === 'true') return false;
      if (cur.style && (cur.style.display === 'none' || cur.style.visibility === 'hidden')) {
        return false;
      }
      cur = cur.parentElement;
    }
    return true;
  }

  private getFocusableElements(): HTMLElement[] {
    if (!this.overlay) return [];
    const nodes = Array.from(this.overlay.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
    return nodes.filter((el) => this.isElementVisible(el));
  }

  private focusInitialElement(): void {
    if (!this.overlay) return;
    const focusables = this.getFocusableElements();
    if (focusables.length > 0) {
      focusables[0].focus();
      return;
    }
    const dialog = this.overlay.querySelector<HTMLElement>('.gizmo-fire-dialog');
    dialog?.focus();
  }

  private trapFocus(e: KeyboardEvent): void {
    if (!this.overlay) return;
    const focusables = this.getFocusableElements();
    if (focusables.length === 0) {
      e.preventDefault();
      const dialog = this.overlay.querySelector<HTMLElement>('.gizmo-fire-dialog');
      dialog?.focus();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active =
      typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;
    const inside = active !== null && this.overlay.contains(active);

    if (e.shiftKey) {
      if (!inside || active === first) {
        e.preventDefault();
        last.focus();
      }
    } else if (!inside || active === last) {
      e.preventDefault();
      first.focus();
    }
  }

  private cancelPendingWork(): void {
    if (this.debounceTimer !== null) {
      window.clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.runAbortController?.abort();
    this.runAbortController = null;
    this.statusAbortController?.abort();
    this.statusAbortController = null;
  }

  private scheduleDebouncedRun(): void {
    if (this.debounceTimer !== null) {
      window.clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = window.setTimeout(() => {
      this.debounceTimer = null;
      void this.runModel();
    }, 140);
  }

  private mountDom(): void {
    const overlay = this.el;
    overlay.className = `gizmo-fire-backdrop${this.isPopout ? ' gizmo-fire-popout' : ''}`;
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', 'gf-modal-title');

    const presetOptions = (Object.keys(GIZMO_FIRE_PRESETS) as GizmoFirePresetId[])
      .map(
        (id) =>
          `<option value="${id}"${id === this.config.preset ? ' selected' : ''}>${escapeHtml(
            GIZMO_FIRE_PRESETS[id].label,
          )}</option>`,
      )
      .join('');

    overlay.innerHTML = `
      <div class="gizmo-fire-dialog" tabindex="-1">
        <header class="gizmo-fire-header">
          <div class="gizmo-fire-title-group">
            <h2 id="gf-modal-title">GIZMO / FIRE-2 Feedback &amp; Outflow Analysis Studio</h2>
            <p class="gizmo-fire-subtitle">Hopkins (2015) and Wetzel et al. (2023) dual-engine bursty SFH, CGM outflow, and KS depletion studio</p>
          </div>
          <div class="gizmo-fire-header-actions">
            <button type="button" class="gizmo-fire-btn" data-action="popout" aria-label="Open GIZMO FIRE-2 studio in pop-out window">Pop Out</button>
            <button type="button" class="gizmo-fire-btn gizmo-fire-btn-primary" data-action="run" aria-label="Recompute GIZMO FIRE-2 model">Recompute</button>
            <button type="button" class="gizmo-fire-btn" data-action="close" aria-label="Close GIZMO FIRE-2 studio">Close</button>
          </div>
        </header>

        <div class="gizmo-fire-body">
          <aside class="gizmo-fire-sidebar" aria-label="Simulation parameters">
            <div class="gizmo-fire-field">
              <label for="gf-preset">FIRE-2 Halo Preset</label>
              <select id="gf-preset">${presetOptions}</select>
            </div>
            <div class="gizmo-fire-field">
              <label for="gf-halo-id">Halo Identifier</label>
              <input id="gf-halo-id" type="text" maxlength="64" value="${escapeHtml(this.config.halo_id)}" />
            </div>
            <div class="gizmo-fire-field">
              <label for="gf-mvir"><span>log<sub>10</sub>(M<sub>vir</sub> / M<sub>&odot;</sub>)</span><output id="gf-mvir-out">${this.config.log_mvir_msun.toFixed(2)}</output></label>
              <input id="gf-mvir" type="range" min="8.5" max="13.5" step="0.05" value="${this.config.log_mvir_msun}" />
            </div>
            <div class="gizmo-fire-field">
              <label for="gf-mstar"><span>log<sub>10</sub>(M<sub>*</sub> / M<sub>&odot;</sub>)</span><output id="gf-mstar-out">${this.config.log_mstar_msun.toFixed(2)}</output></label>
              <input id="gf-mstar" type="range" min="5.0" max="12.0" step="0.05" value="${this.config.log_mstar_msun}" />
            </div>
            <div class="gizmo-fire-field">
              <label for="gf-redshift"><span>Redshift z</span><output id="gf-redshift-out">${this.config.redshift.toFixed(2)}</output></label>
              <input id="gf-redshift" type="range" min="0.0" max="6.0" step="0.05" value="${this.config.redshift}" />
            </div>
            <div class="gizmo-fire-field">
              <label for="gf-fgas"><span>Gas Fraction f<sub>gas</sub></span><output id="gf-fgas-out">${this.config.gas_fraction.toFixed(2)}</output></label>
              <input id="gf-fgas" type="range" min="0.02" max="0.85" step="0.01" value="${this.config.gas_fraction}" />
            </div>
            <div class="gizmo-fire-field">
              <label for="gf-z"><span>Metallicity Z / Z<sub>&odot;</sub></span><output id="gf-z-out">${this.config.metallicity_zsun.toFixed(2)}</output></label>
              <input id="gf-z" type="range" min="0.02" max="2.5" step="0.02" value="${this.config.metallicity_zsun}" />
            </div>
            <div class="gizmo-fire-field">
              <label for="gf-burst"><span>SFH Burstiness &sigma;<sub>SFR</sub> (dex)</span><output id="gf-burst-out">${this.config.burstiness_dex.toFixed(2)}</output></label>
              <input id="gf-burst" type="range" min="0.05" max="1.20" step="0.02" value="${this.config.burstiness_dex}" />
            </div>
            <div class="gizmo-fire-field">
              <label for="gf-sgas"><span>&Sigma;<sub>gas</sub> (M<sub>&odot;</sub> pc<sup>&minus;2</sup>)</span><output id="gf-sgas-out">${this.config.sigma_gas_msun_pc2.toFixed(1)}</output></label>
              <input id="gf-sgas" type="range" min="1.0" max="1000.0" step="1.0" value="${this.config.sigma_gas_msun_pc2}" />
            </div>
            <div class="gizmo-fire-field">
              <label for="gf-fb"><span>Feedback Momentum Boost</span><output id="gf-fb-out">${this.config.feedback_boost.toFixed(2)}x</output></label>
              <input id="gf-fb" type="range" min="0.2" max="3.0" step="0.05" value="${this.config.feedback_boost}" />
            </div>
            <label class="gizmo-fire-checkbox-row" for="gf-cr">
              <input id="gf-cr" type="checkbox"${this.config.cr_feedback ? ' checked' : ''} />
              <span>Enable FIRE-2+CR Cosmic Ray Pressure Support</span>
            </label>
          </aside>

          <section class="gizmo-fire-main" aria-label="GIZMO FIRE-2 diagnostics">
            <div class="gizmo-fire-kpi-grid" id="gf-kpi-grid" aria-live="polite"></div>

            <div class="gizmo-fire-tablist" role="tablist" aria-label="Analysis views">
              <button type="button" class="gizmo-fire-tab" role="tab" tabindex="0" data-tab="sfh" aria-selected="true">Bursty SFH &amp; Loading</button>
              <button type="button" class="gizmo-fire-tab" role="tab" tabindex="-1" data-tab="cgm" aria-selected="false">Multiphase CGM Profiles</button>
              <button type="button" class="gizmo-fire-tab" role="tab" tabindex="-1" data-tab="ks" aria-selected="false">Kennicutt-Schmidt &amp; GMC</button>
              <button type="button" class="gizmo-fire-tab" role="tab" tabindex="-1" data-tab="script" aria-selected="false">Python &amp; BibTeX</button>
            </div>

            <div class="gizmo-fire-canvas-wrap" id="gf-canvas-wrap">
              <canvas role="img" id="gf-canvas" aria-label="GIZMO FIRE-2 scientific plot"></canvas>
            </div>

            <div class="gizmo-fire-script-pane" id="gf-script-pane" style="display:none;">
              <div style="display:flex;justify-content:space-between;align-items:center;">
                <strong>gizmo_analysis Python Script</strong>
                <div style="display:flex;gap:6px;">
                  <button type="button" class="gizmo-fire-btn" data-copy="gizmo">Copy Script</button>
                  <button type="button" class="gizmo-fire-btn" data-download="gizmo">Download .py</button>
                </div>
              </div>
              <pre class="gizmo-fire-code-block" id="gf-code-gizmo"></pre>

              <div style="display:flex;justify-content:space-between;align-items:center;">
                <strong>fire_studio Multiphase Rendering Script</strong>
                <div style="display:flex;gap:6px;">
                  <button type="button" class="gizmo-fire-btn" data-copy="studio">Copy Script</button>
                  <button type="button" class="gizmo-fire-btn" data-download="studio">Download .py</button>
                </div>
              </div>
              <pre class="gizmo-fire-code-block" id="gf-code-studio"></pre>

              <div style="display:flex;justify-content:space-between;align-items:center;">
                <strong>BibTeX Citations</strong>
                <button type="button" class="gizmo-fire-btn" data-copy="bibtex">Copy BibTeX</button>
              </div>
              <pre class="gizmo-fire-code-block" id="gf-code-bibtex"></pre>
            </div>
          </section>
        </div>

        <footer class="gizmo-fire-status-bar">
          <span id="gf-engine-status" aria-live="polite">Analytical Preview: GIZMO/FIRE-2 solver ready</span>
          <span id="gf-bridge-status">Probing local gizmo_analysis / fire_studio bridge</span>
        </footer>
      </div>
    `;

    document.body.appendChild(overlay);
    this.overlay = overlay;
    this.bindEvents();
  }

  private bindEvents(): void {
    const root = this.overlay;
    if (!root) return;

    root.addEventListener('click', (e) => {
      if (e.target === root && !this.isPopout) {
        this.close();
      }
    });

    root.querySelector('[data-action="close"]')?.addEventListener('click', () => this.close());
    root.querySelector('[data-action="run"]')?.addEventListener('click', () => {
      void this.runModel();
    });
    root.querySelector('[data-action="popout"]')?.addEventListener('click', () => {
      const url = new URL(window.location.href);
      url.searchParams.set('toolkit', 'gizmo-fire');
      url.searchParams.set('preset', this.config.preset);
      window.open(url.toString(), '_blank', 'noopener,noreferrer');
    });

    const presetEl = root.querySelector<HTMLSelectElement>('#gf-preset');
    presetEl?.addEventListener('change', () => {
      const next = resolveGizmoFirePresetId(presetEl.value);
      if (next) {
        this.config = this.buildPresetConfig(next);
        this.syncControlsFromConfig();
        void this.runModel();
      }
    });

    const haloIdEl = root.querySelector<HTMLInputElement>('#gf-halo-id');
    haloIdEl?.addEventListener('input', () => {
      this.config.halo_id = haloIdEl.value;
      this.scheduleDebouncedRun();
    });

    const bindRange = (
      id: string,
      outId: string,
      key: keyof GizmoFireConfig,
      digits: number,
      suffix = '',
    ) => {
      const input = root.querySelector<HTMLInputElement>(`#${id}`);
      const out = root.querySelector<HTMLElement>(`#${outId}`);
      input?.addEventListener('input', () => {
        const num = Number.parseFloat(input.value);
        if (Number.isFinite(num)) {
          (this.config as unknown as Record<string, unknown>)[key] = num;
          if (out) out.textContent = `${num.toFixed(digits)}${suffix}`;
          this.scheduleDebouncedRun();
        }
      });
    };

    bindRange('gf-mvir', 'gf-mvir-out', 'log_mvir_msun', 2);
    bindRange('gf-mstar', 'gf-mstar-out', 'log_mstar_msun', 2);
    bindRange('gf-redshift', 'gf-redshift-out', 'redshift', 2);
    bindRange('gf-fgas', 'gf-fgas-out', 'gas_fraction', 2);
    bindRange('gf-z', 'gf-z-out', 'metallicity_zsun', 2);
    bindRange('gf-burst', 'gf-burst-out', 'burstiness_dex', 2);
    bindRange('gf-sgas', 'gf-sgas-out', 'sigma_gas_msun_pc2', 1);
    bindRange('gf-fb', 'gf-fb-out', 'feedback_boost', 2, 'x');

    const crEl = root.querySelector<HTMLInputElement>('#gf-cr');
    crEl?.addEventListener('change', () => {
      this.config.cr_feedback = crEl.checked;
      void this.runModel();
    });

    root.querySelectorAll<HTMLButtonElement>('[role="tab"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.tab as GizmoFireTabId | undefined;
        if (!tab) return;
        this.activeTab = tab;
        syncRovingTablistState(Array.from(root.querySelectorAll<HTMLButtonElement>('[role="tab"]')), (b) => b === btn);
        const canvasWrap = root.querySelector<HTMLElement>('#gf-canvas-wrap');
        const scriptPane = root.querySelector<HTMLElement>('#gf-script-pane');
        if (canvasWrap && scriptPane) {
          const isScript = tab === 'script';
          canvasWrap.style.display = isScript ? 'none' : 'block';
          scriptPane.style.display = isScript ? 'flex' : 'none';
        }
        if (tab !== 'script') {
          this.renderCanvas();
        }
      });
    });

    root.querySelectorAll<HTMLButtonElement>('[data-copy]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!this.result) return;
        const kind = btn.dataset.copy;
        const text =
          kind === 'gizmo'
            ? this.result.run_gizmo_analysis_py
            : kind === 'studio'
              ? this.result.run_fire_studio_py
              : this.result.bibtex;
        const write = navigator.clipboard?.writeText(text);
        if (write) {
          void write
            .then(() => {
              this.opts.onNotify?.('Copied to clipboard', kind ?? 'export');
            })
            .catch(() => {
              this.opts.onNotify?.('Clipboard permission denied', 'Copy manually from the script pane');
            });
        } else {
          this.opts.onNotify?.('Clipboard unavailable', 'Copy manually from the script pane');
        }
      });
    });

    root.querySelectorAll<HTMLButtonElement>('[data-download]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!this.result) return;
        const kind = btn.dataset.download;
        const rawText =
          kind === 'gizmo' ? this.result.run_gizmo_analysis_py : this.result.run_fire_studio_py;
        const text = augmentScriptWithUpload(
          rawText,
          this.realBridge?.getUpload() ?? null,
          'python',
        );
        const filename =
          kind === 'gizmo' ? 'run_gizmo_analysis.py' : 'run_fire_studio.py';
        const blob = new Blob([text], { type: 'text/x-python;charset=utf-8' });
        triggerBlobDownload(blob, filename);
      });
    });

    const dialogEl = root.querySelector<HTMLElement>('.gizmo-fire-dialog');
    const bodyEl = root.querySelector<HTMLElement>('.gizmo-fire-body');
    if (dialogEl && bodyEl && typeof dialogEl.insertBefore === 'function') {
      this.realBridge?.destroy();
      this.realBridge = createRealDataBridgeBar({
        toolkit: 'gizmo-fire',
        toolkitName: 'GIZMO / FIRE-2 Feedback & Outflow Analysis Studio',
        upstreamLabel: 'gizmo_analysis / fire_studio',
        envGroup: null,
        externalInstallHint: 'External Python bridge: pip install gizmo-analysis fire-studio',
        onUploadInspected: (res: ToolkitUploadInspectResult) => {
          const dp = res.detected_params;
          if (typeof dp.redshift === 'number' && Number.isFinite(dp.redshift)) {
            this.config.redshift = Math.max(0, Math.min(6, dp.redshift));
            this.syncControlsFromConfig();
            void this.runModel();
          }
          if (this.result) this.renderScripts();
        },
        onUploadCleared: () => {
          if (this.result) this.renderScripts();
        },
        onEnvReady: () => {
          void this.fetchBridgeStatus();
        },
        onExportHandoff: () => {
          if (!this.result) return null;
          return {
            toolkit: 'gizmo-fire',
            toolkitName: 'GIZMO / FIRE-2 Feedback & Outflow Analysis Studio',
            provenance: this.realBridge!.getProvenance(),
            envGroup: null,
            params: { ...this.config },
            upload: this.realBridge!.getUpload(),
            scriptFilename: 'run_gizmo_analysis.py',
            scriptContent: augmentScriptWithUpload(
              this.result.run_gizmo_analysis_py,
              this.realBridge!.getUpload(),
              'python',
            ),
            bibtex: this.result.bibtex,
          };
        },
        onNotify: (title, subtitle) => this.opts.onNotify?.(title, subtitle),
      });
      dialogEl.insertBefore(this.realBridge.element, bodyEl);
    }

    this.resizeHandler = () => {
      if (this.isOpenFlag && this.activeTab !== 'script') {
        this.renderCanvas();
      }
    };
    window.addEventListener('resize', this.resizeHandler);

    this.keydownHandler = (e: KeyboardEvent) => {
      if (!this.isOpenFlag) return;
      if (!e.defaultPrevented && e.key === 'Escape' && !this.isPopout) {
        consumeEscapeEvent(e);
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        this.close();
        return;
      }
      if (e.key === 'Tab') {
        this.trapFocus(e);
      }
    };
    window.addEventListener('keydown', this.keydownHandler);
  }

  private syncControlsFromConfig(): void {
    const root = this.overlay;
    if (!root) return;
    const setVal = (id: string, val: string) => {
      const el = root.querySelector<HTMLInputElement | HTMLSelectElement>(`#${id}`);
      if (el) el.value = val;
    };
    const setOut = (id: string, val: string) => {
      const el = root.querySelector<HTMLElement>(`#${id}`);
      if (el) el.textContent = val;
    };
    setVal('gf-preset', this.config.preset);
    setVal('gf-halo-id', this.config.halo_id);
    setVal('gf-mvir', String(this.config.log_mvir_msun));
    setOut('gf-mvir-out', this.config.log_mvir_msun.toFixed(2));
    setVal('gf-mstar', String(this.config.log_mstar_msun));
    setOut('gf-mstar-out', this.config.log_mstar_msun.toFixed(2));
    setVal('gf-redshift', String(this.config.redshift));
    setOut('gf-redshift-out', this.config.redshift.toFixed(2));
    setVal('gf-fgas', String(this.config.gas_fraction));
    setOut('gf-fgas-out', this.config.gas_fraction.toFixed(2));
    setVal('gf-z', String(this.config.metallicity_zsun));
    setOut('gf-z-out', this.config.metallicity_zsun.toFixed(2));
    setVal('gf-burst', String(this.config.burstiness_dex));
    setOut('gf-burst-out', this.config.burstiness_dex.toFixed(2));
    setVal('gf-sgas', String(this.config.sigma_gas_msun_pc2));
    setOut('gf-sgas-out', this.config.sigma_gas_msun_pc2.toFixed(1));
    setVal('gf-fb', String(this.config.feedback_boost));
    setOut('gf-fb-out', `${this.config.feedback_boost.toFixed(2)}x`);
    const crEl = root.querySelector<HTMLInputElement>('#gf-cr');
    if (crEl) crEl.checked = this.config.cr_feedback;
  }

  private async fetchBridgeStatus(): Promise<void> {
    this.statusAbortController?.abort();
    const controller = new AbortController();
    this.statusAbortController = controller;
    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/gizmo-fire/status`, {
        signal: controller.signal,
      });
      if (!resp.ok) return;
      const status = (await resp.json()) as GizmoFireBridgeStatus;
      if (controller.signal.aborted) return;
      this.bridgeStatus = status;
      this.renderBridgeStatus();
    } catch {
      // Ignore abort or transient offline probe error
    }
  }

  private renderBridgeStatus(): void {
    const el = this.overlay?.querySelector<HTMLElement>('#gf-bridge-status');
    if (!el || !this.bridgeStatus) return;
    const s = this.bridgeStatus;
    const prov = resolveHonestEngineProvenance({
      upstreamLabel: 'gizmo_analysis / fire_studio',
      upstreamExecuted: false,
      upstreamDetected: s.external_bridge_ready,
      upstreamVersion: s.gizmo_analysis_version ?? s.fire_studio_version,
      envGroup: null,
    });
    if (s.external_bridge_ready) {
      setDetectedOnlyBadge(el, `gizmo_analysis ${s.gizmo_analysis_version ?? ''}, fire_studio ${s.fire_studio_version ?? ''}`);
      el.textContent = prov.badgeText;
    } else {
      el.textContent = `${prov.modeLabel} (install local bridge: ${s.install_command})`;
    }
    this.realBridge?.setProvenance({
      upstreamExecuted: false,
      upstreamDetected: s.external_bridge_ready,
      upstreamVersion: s.gizmo_analysis_version ?? s.fire_studio_version,
    });
    void this.realBridge?.refreshEnvStatus();
  }

  private async runModel(): Promise<void> {
    this.runAbortController?.abort();
    const controller = new AbortController();
    this.runAbortController = controller;
    const gen = ++this.runRequestGen;

    const statusEl = this.overlay?.querySelector<HTMLElement>('#gf-engine-status');
    if (statusEl) statusEl.textContent = 'Computing GIZMO / FIRE-2 feedback and outflow profiles...';

    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/gizmo-fire/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(this.config),
        signal: controller.signal,
      });
      if (!resp.ok) {
        const errPayload = (await resp.json().catch(() => ({}))) as { error?: string };
        throw new Error(errPayload.error ?? `HTTP ${resp.status}`);
      }
      const data = (await resp.json()) as GizmoFireRunResponse;
      if (gen !== this.runRequestGen || controller.signal.aborted) return;

      this.result = data;
      this.renderKpis();
      this.renderScripts();
      if (this.activeTab !== 'script') {
        this.renderCanvas();
      }
      if (statusEl) {
        statusEl.textContent = `Regime: ${data.summary.feedback_regime} | R_vir = ${fmtFinite(
          data.summary.r_vir_kpc,
          1,
        )} kpc`;
      }
    } catch (err) {
      if (controller.signal.aborted || gen !== this.runRequestGen) return;
      const msg = err instanceof Error ? err.message : 'Request failed';
      if (statusEl) statusEl.textContent = `Error: ${msg}`;
    }
  }

  private renderKpis(): void {
    const grid = this.overlay?.querySelector<HTMLElement>('#gf-kpi-grid');
    if (!grid || !this.result) return;
    const s = this.result.summary;
    const cards: Array<{ labelHtml: string; value: string }> = [
      { labelHtml: '&eta;<sub>M</sub> (0.25 R<sub>vir</sub>)', value: fmtFinite(s.eta_m_025rvir, 2) },
      { labelHtml: '&eta;<sub>E</sub> (0.25 R<sub>vir</sub>)', value: fmtFinite(s.eta_e_025rvir, 3) },
      { labelHtml: '&eta;<sub>Z</sub> (0.25 R<sub>vir</sub>)', value: fmtFinite(s.eta_z_025rvir, 3) },
      { labelHtml: 'v<sub>out,95</sub> (km s<sup>&minus;1</sup>)', value: fmtFinite(s.v_out_95_025rvir_kms, 0) },
      { labelHtml: 'f<sub>cov</sub>(H I, 0.5 R<sub>vir</sub>)', value: fmtFinite(s.f_cov_hi_05rvir, 2) },
      { labelHtml: 't<sub>dep</sub> (Gyr)', value: fmtFinite(s.t_dep_gyr, 2) },
      { labelHtml: '&epsilon;<sub>ff</sub>', value: fmtFinite(s.eps_ff, 3) },
    ];
    grid.innerHTML = cards
      .map(
        (c) =>
          `<div class="gizmo-fire-kpi"><div class="gizmo-fire-kpi-label">${c.labelHtml}</div><div class="gizmo-fire-kpi-val">${escapeHtml(
            c.value,
          )}</div></div>`,
      )
      .join('');
  }

  private renderScripts(): void {
    if (!this.overlay || !this.result) return;
    const g = this.overlay.querySelector<HTMLElement>('#gf-code-gizmo');
    const s = this.overlay.querySelector<HTMLElement>('#gf-code-studio');
    const b = this.overlay.querySelector<HTMLElement>('#gf-code-bibtex');
    if (g) {
      g.textContent = augmentScriptWithUpload(
        this.result.run_gizmo_analysis_py,
        this.realBridge?.getUpload() ?? null,
        'python',
      );
    }
    if (s) {
      s.textContent = augmentScriptWithUpload(
        this.result.run_fire_studio_py,
        this.realBridge?.getUpload() ?? null,
        'python',
      );
    }
    if (b) b.textContent = this.result.bibtex;
  }

  private getCanvasPalette(): {
    isLight: boolean;
    bg: string;
    axis: string;
    title: string;
    muted: string;
    ref: string;
    markerStroke: string;
  } {
    const isLight =
      store.get().theme === 'light' ||
      (typeof document !== 'undefined' &&
        document.documentElement.getAttribute('data-theme') === 'light');
    if (isLight) {
      return {
        isLight: true,
        bg: '#ffffff',
        axis: 'rgba(15, 23, 42, 0.34)',
        title: '#0f172a',
        muted: '#475569',
        ref: '#475569',
        markerStroke: '#0f172a',
      };
    }
    return {
      isLight: false,
      bg: '#090e18',
      axis: 'rgba(148, 163, 184, 0.25)',
      title: '#e2e8f0',
      muted: '#94a3b8',
      ref: '#cbd5e1',
      markerStroke: '#ffffff',
    };
  }

  private renderCanvas(): void {
    const canvas = this.overlay?.querySelector<HTMLCanvasElement>('#gf-canvas');
    const wrap = this.overlay?.querySelector<HTMLElement>('#gf-canvas-wrap');
    if (!canvas || !wrap || !this.result) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.max(320, wrap.clientWidth);
    const height = Math.max(340, wrap.clientHeight);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const pal = this.getCanvasPalette();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, width, height);

    if (this.activeTab === 'sfh') {
      this.drawSfhPanels(ctx, width, height);
    } else if (this.activeTab === 'cgm') {
      this.drawCgmPanels(ctx, width, height);
    } else if (this.activeTab === 'ks') {
      this.drawKsPanels(ctx, width, height);
    }
  }

  private drawPlotFrame(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    title: string,
    xLabel: string,
    yLabel: string,
  ): void {
    const pal = this.getCanvasPalette();
    ctx.strokeStyle = pal.axis;
    ctx.lineWidth = 1;
    ctx.strokeRect(x, y, w, h);

    ctx.fillStyle = pal.title;
    ctx.font = `600 12px ${UI_SANS}`;
    ctx.textAlign = 'left';
    ctx.fillText(title, x + 6, y - 8);

    ctx.fillStyle = pal.muted;
    ctx.font = `11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText(xLabel, x + w * 0.5, y + h + 26);

    ctx.save();
    ctx.translate(x - 36, y + h * 0.5);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText(yLabel, 0, 0);
    ctx.restore();
  }

  private drawPolyline(
    ctx: CanvasRenderingContext2D,
    pts: Array<[number, number]>,
    color: string,
    lineWidth = 2,
    dashed = false,
  ): void {
    if (pts.length < 2) return;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth;
    if (dashed) ctx.setLineDash([5, 4]);
    ctx.beginPath();
    pts.forEach(([px, py], i) => {
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();
    ctx.restore();
  }

  private drawSfhPanels(ctx: CanvasRenderingContext2D, w: number, h: number): void {
    const data = this.result?.sfh_timeline ?? [];
    if (data.length < 2) return;
    const padL = 58;
    const padR = 20;
    const padT = 28;
    const gap = 46;
    const panelH = Math.max(90, (h - padT - 40 - gap) * 0.5);
    const panelW = w - padL - padR;

    // Top panel: log10 SFR_10 and SFR_100
    const y1 = padT;
    this.drawPlotFrame(
      ctx,
      padL,
      y1,
      panelW,
      panelH,
      'Bursty Star Formation History (SFR10 vs SFR100)',
      'Lookback Time (Gyr)',
      'log\u2081\u2080 SFR',
    );
    const maxT = Math.max(...data.map((d) => d.lookback_gyr), 0.1);
    const logs = data.flatMap((d) => [
      Math.log10(Math.max(d.sfr_10myr_msun_yr, 1e-5)),
      Math.log10(Math.max(d.sfr_100myr_msun_yr, 1e-5)),
    ]);
    const minY = Math.min(...logs) - 0.2;
    const maxY = Math.max(...logs) + 0.2;

    const mapTop = (t: number, sfr: number): [number, number] => {
      const px = padL + (t / maxT) * panelW;
      const ly = Math.log10(Math.max(sfr, 1e-5));
      const py = y1 + panelH - ((ly - minY) / Math.max(maxY - minY, 0.2)) * panelH;
      return [px, py];
    };
    this.drawPolyline(
      ctx,
      data.map((d) => mapTop(d.lookback_gyr, d.sfr_10myr_msun_yr)),
      '#38bdf8',
      1.8,
    );
    this.drawPolyline(
      ctx,
      data.map((d) => mapTop(d.lookback_gyr, d.sfr_100myr_msun_yr)),
      '#f59e0b',
      2.2,
    );

    // Bottom panel: eta_M, eta_E, eta_Z (log scale)
    const y2 = y1 + panelH + gap;
    this.drawPlotFrame(
      ctx,
      padL,
      y2,
      panelW,
      panelH,
      'Feedback Loading Factors (\u03b7_M, \u03b7_E, \u03b7_Z)',
      'Lookback Time (Gyr)',
      'log\u2081\u2080 Loading',
    );
    const lVals = data.flatMap((d) => [
      Math.log10(Math.max(d.eta_m, 1e-3)),
      Math.log10(Math.max(d.eta_e, 1e-3)),
      Math.log10(Math.max(d.eta_z, 1e-3)),
    ]);
    const minL = Math.min(...lVals) - 0.15;
    const maxL = Math.max(...lVals) + 0.15;
    const mapBot = (t: number, val: number): [number, number] => {
      const px = padL + (t / maxT) * panelW;
      const ly = Math.log10(Math.max(val, 1e-3));
      const py = y2 + panelH - ((ly - minL) / Math.max(maxL - minL, 0.2)) * panelH;
      return [px, py];
    };
    this.drawPolyline(ctx, data.map((d) => mapBot(d.lookback_gyr, d.eta_m)), '#34d399', 2.0);
    this.drawPolyline(ctx, data.map((d) => mapBot(d.lookback_gyr, d.eta_e)), '#fb7185', 1.8);
    this.drawPolyline(ctx, data.map((d) => mapBot(d.lookback_gyr, d.eta_z)), '#a78bfa', 1.8);
  }

  private drawCgmPanels(ctx: CanvasRenderingContext2D, w: number, h: number): void {
    const prof = this.result?.radial_profile ?? [];
    if (prof.length < 2) return;
    const padL = 58;
    const padR = 20;
    const padT = 28;
    const gap = 46;
    const panelH = Math.max(90, (h - padT - 40 - gap) * 0.5);
    const panelW = w - padL - padR;

    const y1 = padT;
    this.drawPlotFrame(
      ctx,
      padL,
      y1,
      panelW,
      panelH,
      'Multiphase CGM Radial Outflow Velocity vs NFW Escape Velocity',
      'r / Rvir',
      'Velocity (km s\u207b\u00b9)',
    );
    const maxV = Math.max(
      ...prof.flatMap((p) => [p.v_out_hot_kms, p.v_esc_kms]),
      100,
    );
    const mapV = (r: number, v: number): [number, number] => [
      padL + ((r - 0.05) / 1.15) * panelW,
      y1 + panelH - (v / (maxV * 1.08)) * panelH,
    ];
    this.drawPolyline(ctx, prof.map((p) => mapV(p.r_over_rvir, p.v_out_hot_kms)), '#fb7185', 2.0);
    this.drawPolyline(ctx, prof.map((p) => mapV(p.r_over_rvir, p.v_out_warm_kms)), '#f59e0b', 2.0);
    this.drawPolyline(ctx, prof.map((p) => mapV(p.r_over_rvir, p.v_out_cool_kms)), '#38bdf8', 2.0);
    this.drawPolyline(ctx, prof.map((p) => mapV(p.r_over_rvir, p.v_esc_kms)), this.getCanvasPalette().ref, 1.6, true);

    const y2 = y1 + panelH + gap;
    this.drawPlotFrame(
      ctx,
      padL,
      y2,
      panelW,
      panelH,
      'CGM Ion Covering Fraction Profiles (H I, Mg II, C IV, O VI)',
      'r / Rvir',
      'Covering Fraction',
    );
    const mapF = (r: number, f: number): [number, number] => [
      padL + ((r - 0.05) / 1.15) * panelW,
      y2 + panelH - Math.max(0, Math.min(1, f)) * panelH,
    ];
    this.drawPolyline(ctx, prof.map((p) => mapF(p.r_over_rvir, p.f_cov_hi)), '#38bdf8', 2.0);
    this.drawPolyline(ctx, prof.map((p) => mapF(p.r_over_rvir, p.f_cov_mgii)), '#34d399', 1.8);
    this.drawPolyline(ctx, prof.map((p) => mapF(p.r_over_rvir, p.f_cov_civ)), '#f59e0b', 1.8);
    this.drawPolyline(ctx, prof.map((p) => mapF(p.r_over_rvir, p.f_cov_ovi)), '#c084fc', 2.0);
  }

  private drawKsPanels(ctx: CanvasRenderingContext2D, w: number, h: number): void {
    const track = this.result?.ks_track ?? [];
    if (track.length < 2) return;
    const padL = 62;
    const padR = 24;
    const padT = 30;
    const panelW = w - padL - padR;
    const panelH = h - padT - 48;

    this.drawPlotFrame(
      ctx,
      padL,
      padT,
      panelW,
      panelH,
      'Kennicutt-Schmidt Feedback Equilibrium (FIRE-2 vs KS98)',
      'log\u2081\u2080 \u03a3_gas',
      'log\u2081\u2080 \u03a3_SFR',
    );

    const minX = 0.0;
    const maxX = 3.35;
    const minY = -4.5;
    const maxY = 1.5;
    const mapPt = (sg: number, ssfr: number): [number, number] => {
      const lx = Math.log10(Math.max(sg, 0.5));
      const ly = Math.log10(Math.max(ssfr, 1e-6));
      return [
        padL + ((lx - minX) / (maxX - minX)) * panelW,
        padT + panelH - ((ly - minY) / (maxY - minY)) * panelH,
      ];
    };

    this.drawPolyline(
      ctx,
      track.map((p) => mapPt(p.sigma_gas_msun_pc2, p.sigma_sfr_fire_msun_yr_kpc2)),
      '#38bdf8',
      2.4,
    );
    this.drawPolyline(
      ctx,
      track.map((p) => mapPt(p.sigma_gas_msun_pc2, p.sigma_sfr_ks98_msun_yr_kpc2)),
      '#94a3b8',
      1.6,
      true,
    );

    if (this.result) {
      const [ox, oy] = mapPt(
        this.result.config.sigma_gas_msun_pc2,
        this.result.summary.sigma_sfr_msun_yr_kpc2,
      );
      ctx.fillStyle = '#f59e0b';
      ctx.beginPath();
      ctx.arc(ox, oy, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = this.getCanvasPalette().markerStroke;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
  }
}
