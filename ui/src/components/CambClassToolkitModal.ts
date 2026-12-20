import { triggerBlobDownload } from '../lib/exportUtils';
import { API_BASE } from '../api/client';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { observeElementResize, prepareHiDpiCanvas } from '../utils/canvasHiDpi';
import { escapeHtml } from '../utils/mathFormat';
import { safeExp, safeFixed } from '../utils/safeFormat';
import { iconSvg } from './IconSprite';
import { UI_SANS, UI_MONO } from '../utils/typography';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { LabView } from './LabView';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
import {
  TOOLKIT_UPLOAD_ACCEPT,
  exportToolkitCsv,
  exportToolkitJson,
  extractNumericTriplets,
  findMatchingColumn,
  formatEngineProvenance,
  parseUploadedToolkitFile,
  triggerToolkitEnvInstall,
  type EngineProvenanceMode,
  type UploadedToolkitDataset,
} from '../lib/toolkitRealTools';
import { openPopoutWindow } from '../lib/popoutWindow';
export type CambClassPresetId =
  | 'planck18_lcdm'
  | 'desi_dr1_w0wa'
  | 'massive_neutrinos_03ev'
  | 'hubble_tension_sh0es'
  | 'inflation_r003_bicep';

export type BoltzmannCodeTarget = 'camb' | 'class';
export type NonlinearModelId = 'linear' | 'halofit_takahashi' | 'hmcode2020';
type TabId = 'cmb' | 'pk' | 'derived' | 'export' | 'lab';
type CmbChannelId = 'tt' | 'te' | 'ee' | 'bb' | 'phiphi';

interface CmbSpectrumSample {
  ell: number;
  d_tt_uk2: number;
  d_te_uk2: number;
  d_ee_uk2: number;
  d_bb_uk2: number;
  d_bb_tensor_uk2: number;
  d_bb_lensing_uk2: number;
  d_phiphi_1e7: number;
}

interface MatterPkSample {
  k_h_mpc: number;
  k_mpc: number;
  p_lin_mpc3_h3: number;
  p_nl_mpc3_h3: number;
  p_massless_nu_mpc3_h3: number;
  nu_suppression_ratio: number;
  nl_boost_ratio: number;
}

interface CambClassDerivedParams {
  h: number;
  omega_b: number;
  omega_c: number;
  omega_nu: number;
  omega_m: number;
  omega_lambda: number;
  omega_r: number;
  f_nu: number;
  a_s: number;
  z_star: number;
  z_drag: number;
  r_s_star_mpc: number;
  r_d_mpc: number;
  theta_star_100: number;
  da_star_mpc: number;
  chi_star_mpc: number;
  z_eq: number;
  k_eq_mpc: number;
  k_fs_h_mpc: number;
  sigma_8_z0: number;
  sigma_8_z: number;
  s_8: number;
  growth_factor_z: number;
  growth_rate_f_z: number;
  age_gyr: number;
  h_z_kms_mpc: number;
  ell_peak1: number;
  d_tt_peak1_uk2: number;
  max_nu_suppression_pct: number;
}

interface CambClassUploadedEval {
  kind: 'cmb' | 'pk';
  channel: string;
  n_points: number;
  chi2: number;
  reduced_chi2: number;
  rms_frac_residual: number;
}

interface CambClassResponse {
  preset_id: string;
  preset_label: string;
  code_target: BoltzmannCodeTarget;
  nonlinear_model: NonlinearModelId;
  engine_mode?: EngineProvenanceMode;
  upstream_package?: string;
  upstream_version?: string;
  derived: CambClassDerivedParams;
  cmb: CmbSpectrumSample[];
  matter_pk: MatterPkSample[];
  run_camb_class_py: string;
  params_ini: string;
  bibtex: string;
  uploaded_evaluation?: CambClassUploadedEval | null;
}

interface CambClassEngineStatus {
  toolkit: string;
  native_engine: string;
  native_available: boolean;
  camb_available: boolean;
  camb_version: string | null;
  classy_available: boolean;
  classy_version: string | null;
  external_available: boolean;
  env_group?: string | null;
  mode: string;
  message: string;
}

interface CambClassUpstreamResult {
  ok: boolean;
  engine_mode: EngineProvenanceMode;
  package?: string;
  version?: string;
  code_target?: BoltzmannCodeTarget;
  nonlinear_model?: NonlinearModelId;
  summary?: Record<string, number | string | null>;
  derived?: Partial<CambClassDerivedParams>;
  cmb?: CmbSpectrumSample[];
  matter_pk?: MatterPkSample[];
  uploaded_evaluation?: CambClassUploadedEval | null;
  error?: string;
}

export interface CambClassToolkitModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}

export interface CambClassOpenOptions {
  presetId?: string | null;
  popout?: boolean;
}

export interface CambClassParams {
  preset: CambClassPresetId | null;
  codeTarget: BoltzmannCodeTarget;
  nonlinearModel: NonlinearModelId;
  h0: number;
  omegaBH2: number;
  omegaCH2: number;
  tauReio: number;
  ln10As: number;
  nS: number;
  sumMnuEv: number;
  nEff: number;
  w0: number;
  wa: number;
  rTensor: number;
  redshiftPk: number;
  lMax: number;
}

export const CAMB_CLASS_PRESETS: Record<CambClassPresetId, CambClassParams> = {
  planck18_lcdm: {
    preset: 'planck18_lcdm',
    codeTarget: 'camb',
    nonlinearModel: 'halofit_takahashi',
    h0: 67.36,
    omegaBH2: 0.02237,
    omegaCH2: 0.12,
    tauReio: 0.0544,
    ln10As: 3.044,
    nS: 0.9649,
    sumMnuEv: 0.06,
    nEff: 3.044,
    w0: -1.0,
    wa: 0.0,
    rTensor: 0.0,
    redshiftPk: 0.0,
    lMax: 2500,
  },
  desi_dr1_w0wa: {
    preset: 'desi_dr1_w0wa',
    codeTarget: 'class',
    nonlinearModel: 'hmcode2020',
    h0: 67.9,
    omegaBH2: 0.02242,
    omegaCH2: 0.1193,
    tauReio: 0.0544,
    ln10As: 3.044,
    nS: 0.9649,
    sumMnuEv: 0.06,
    nEff: 3.044,
    w0: -0.827,
    wa: -0.75,
    rTensor: 0.0,
    redshiftPk: 0.5,
    lMax: 2500,
  },
  massive_neutrinos_03ev: {
    preset: 'massive_neutrinos_03ev',
    codeTarget: 'camb',
    nonlinearModel: 'halofit_takahashi',
    h0: 66.2,
    omegaBH2: 0.02237,
    omegaCH2: 0.1175,
    tauReio: 0.0544,
    ln10As: 3.044,
    nS: 0.9649,
    sumMnuEv: 0.3,
    nEff: 3.044,
    w0: -1.0,
    wa: 0.0,
    rTensor: 0.0,
    redshiftPk: 0.0,
    lMax: 2500,
  },
  hubble_tension_sh0es: {
    preset: 'hubble_tension_sh0es',
    codeTarget: 'class',
    nonlinearModel: 'halofit_takahashi',
    h0: 73.04,
    omegaBH2: 0.0226,
    omegaCH2: 0.124,
    tauReio: 0.0544,
    ln10As: 3.044,
    nS: 0.974,
    sumMnuEv: 0.06,
    nEff: 3.36,
    w0: -1.0,
    wa: 0.0,
    rTensor: 0.0,
    redshiftPk: 0.0,
    lMax: 2500,
  },
  inflation_r003_bicep: {
    preset: 'inflation_r003_bicep',
    codeTarget: 'camb',
    nonlinearModel: 'halofit_takahashi',
    h0: 67.36,
    omegaBH2: 0.02237,
    omegaCH2: 0.12,
    tauReio: 0.0544,
    ln10As: 3.044,
    nS: 0.9649,
    sumMnuEv: 0.06,
    nEff: 3.044,
    w0: -1.0,
    wa: 0.0,
    rTensor: 0.03,
    redshiftPk: 0.0,
    lMax: 2500,
  },
};

const PRESET_ALIAS_MAP: Record<string, CambClassPresetId> = {
  planck18_lcdm: 'planck18_lcdm',
  planck18: 'planck18_lcdm',
  planck: 'planck18_lcdm',
  lcdm: 'planck18_lcdm',
  desi_dr1_w0wa: 'desi_dr1_w0wa',
  desi: 'desi_dr1_w0wa',
  w0wa: 'desi_dr1_w0wa',
  massive_neutrinos_03ev: 'massive_neutrinos_03ev',
  neutrinos: 'massive_neutrinos_03ev',
  mnu_03: 'massive_neutrinos_03ev',
  hubble_tension_sh0es: 'hubble_tension_sh0es',
  sh0es: 'hubble_tension_sh0es',
  inflation_r003_bicep: 'inflation_r003_bicep',
  inflation: 'inflation_r003_bicep',
  bicep: 'inflation_r003_bicep',
};

const STYLE_ID = 'camb-class-toolkit-modal-styles';

export { ensureStyles as ensureCambClassToolkitStyles };

function ensureStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
.camb-modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: var(--z-modal, 200);
  background: var(--modal-scrim, rgba(6, 10, 18, 0.72));
  backdrop-filter: blur(8px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
}
.camb-modal-backdrop.hidden { display: none; }
.camb-modal-backdrop.is-popout {
  padding: 0;
  background: var(--bg-canvas, #0d1320);
  backdrop-filter: none;
}
.camb-modal-backdrop.is-popout .camb-modal-panel {
  width: 100vw;
  height: calc(var(--vh, 1vh) * 100);
  max-height: calc(var(--vh, 1vh) * 100);
  border-radius: 0;
  border: none;
  box-shadow: none;
}
.camb-modal-panel {
  width: min(1160px, 96vw);
  max-height: 92vh;
  display: flex;
  flex-direction: column;
  background: var(--bg-panel, #0d1320);
  color: var(--text-primary, #e7edf7);
  border: 1px solid var(--border, rgba(148, 163, 184, 0.24));
  border-radius: 14px;
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.55);
  overflow: hidden;
}
.camb-modal-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 18px;
  border-bottom: 1px solid var(--border, rgba(148, 163, 184, 0.2));
}
.camb-modal-title-group { display: flex; flex-direction: column; gap: 3px; }
.camb-modal-title { margin: 0; font-size: 16px; font-weight: 650; letter-spacing: 0.01em; }
.camb-modal-sub { font-size: 12px; color: var(--text-secondary, #9aa8be); }
.camb-modal-actions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.camb-status-pill {
  font-size: 11px;
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid var(--border, rgba(148, 163, 184, 0.28));
  background: rgba(56, 189, 248, 0.1);
  color: var(--text-primary, #e7edf7);
  white-space: nowrap;
}
.camb-close-btn {
  background: transparent;
  color: var(--text-primary, #e7edf7);
  border: 1px solid var(--border, rgba(148, 163, 184, 0.28));
  border-radius: 8px;
  width: 32px;
  height: 32px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.camb-modal-body {
  display: grid;
  grid-template-columns: 310px minmax(0, 1fr);
  min-height: 540px;
  overflow: hidden;
}
.camb-modal-body.camb-body-lab {
  grid-template-columns: 1fr;
}
.camb-modal-body.camb-body-lab .camb-sidebar,
.camb-modal-body.camb-body-lab .camb-kpi-row {
  display: none;
}
@media (max-width: 900px) {
  .camb-modal-body { grid-template-columns: 1fr; overflow-y: auto; }
}
.camb-sidebar {
  padding: 14px 16px;
  border-right: 1px solid var(--border, rgba(148, 163, 184, 0.2));
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}
.camb-field { display: flex; flex-direction: column; gap: 4px; }
.camb-field-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 12px;
  color: var(--text-secondary, #9aa8be);
}
.camb-field-val { font-family: var(--font-mono); color: var(--text-primary, #e7edf7); font-size: 12px; }
.camb-select {
  width: 100%;
  min-height: 24px;
  min-width: 24px;
  padding: 6px 8px;
  border-radius: 6px;
  background: var(--bg-input, #131b2c);
  color: var(--text-primary, #e7edf7);
  border: 1px solid var(--border, rgba(148, 163, 184, 0.28));
  font-size: 12px;
}
.camb-range { width: 100%; min-height: 24px; accent-color: var(--accent, #38bdf8); cursor: pointer; }
.camb-main {
  display: flex;
  flex-direction: column;
  min-width: 0;
  overflow-y: auto;
  padding: 14px 18px;
  gap: 12px;
}
.camb-kpi-row {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
}
.camb-kpi-card {
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid var(--border, rgba(148, 163, 184, 0.2));
  background: rgba(255, 255, 255, 0.02);
}
.camb-kpi-label { font-size: 11px; color: var(--text-secondary, #9aa8be); }
.camb-kpi-value { font-size: 17px; font-weight: 650; margin-top: 2px; font-family: var(--font-mono); }
.camb-tabs {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  border-bottom: 1px solid var(--border, rgba(148, 163, 184, 0.2));
  padding-bottom: 8px;
}
.camb-tab-btn {
  min-height: 24px;
  min-width: 24px;
  padding: 6px 12px;
  border-radius: 8px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-secondary, #9aa8be);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.camb-tab-btn.active {
  background: rgba(56, 189, 248, 0.14);
  border-color: rgba(56, 189, 248, 0.45);
  color: var(--text-primary, #e7edf7);
}
.camb-channel-bar { display: flex; gap: 6px; flex-wrap: wrap; }
.camb-chip-btn {
  min-height: 24px;
  min-width: 24px;
  padding: 4px 10px;
  border-radius: 6px;
  border: 1px solid var(--border, rgba(148, 163, 184, 0.26));
  background: transparent;
  color: var(--text-secondary, #9aa8be);
  font-size: 11px;
  cursor: pointer;
}
.camb-chip-btn.active {
  background: rgba(56, 189, 248, 0.16);
  border-color: #38bdf8;
  color: var(--text-primary, #e7edf7);
}
.camb-canvas-wrap {
  position: relative;
  width: 100%;
  height: 360px;
  border-radius: 10px;
  border: 1px solid var(--border, rgba(148, 163, 184, 0.2));
  background: rgba(7, 11, 20, 0.65);
  overflow: hidden;
}
.camb-canvas { width: 100%; height: 100%; display: block; }
.camb-table-wrap {
  width: 100%;
  overflow-x: auto;
}
.camb-table { width: 100%; border-collapse: collapse; font-size: 12px; }
.camb-table th, .camb-table td {
  padding: 7px 10px;
  border-bottom: 1px solid var(--border, rgba(148, 163, 184, 0.16));
  text-align: left;
}
.camb-table td:last-child { font-family: var(--font-mono); }
.camb-export-toolbar { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.camb-code-pre {
  margin: 0;
  padding: 12px;
  border-radius: 8px;
  border: 1px solid var(--border, rgba(148, 163, 184, 0.2));
  background: rgba(5, 8, 15, 0.72);
  font-family: var(--font-mono);
  font-size: 11.5px;
  line-height: 1.45;
  max-height: 340px;
  max-width: 100%;
  overflow: auto;
  white-space: pre;
}
.camb-error {
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid rgba(248, 113, 113, 0.5);
  background: rgba(248, 113, 113, 0.12);
  color: #fecaca;
  font-size: 12px;
}
.camb-modal-panel :focus-visible {
  outline: 2px solid #38bdf8;
  outline-offset: 2px;
}
[data-theme='light'] .camb-canvas-wrap {
  background: var(--bg-canvas, #ebebe5);
  border-color: var(--border-hairline, rgba(17, 19, 24, 0.13));
}
[data-theme='light'] .camb-code-pre {
  background: var(--bg-canvas, #f3f3ef);
  color: var(--text-primary, #111318);
  border-color: var(--border-hairline, rgba(17, 19, 24, 0.13));
}
[data-theme='light'] .camb-kpi-card {
  background: var(--bg-surface-2, rgba(233, 233, 226, 0.94));
}
[data-theme='light'] .camb-tab-btn.active,
[data-theme='light'] .camb-chip-btn.active {
  background: rgba(15, 76, 129, 0.12);
  border-color: rgba(15, 76, 129, 0.45);
  color: #0f4c81;
}
[data-theme='light'] .camb-error {
  border-color: rgba(185, 28, 28, 0.35);
  background: rgba(220, 38, 38, 0.08);
  color: #991b1b;
}
[data-theme='light'] .camb-modal-panel :focus-visible {
  outline-color: var(--focus-ring);
}
@media (prefers-reduced-motion: reduce) {
  .camb-close-btn,
  .camb-tab-btn,
  .camb-chip-btn,
  .camb-select,
  .camb-range {
    transition: none;
    animation: none;
  }
}
`;
  document.head.appendChild(style);
}

export class CambClassToolkitModal {
  public readonly el: HTMLDivElement;
  private focusTrap: ModalFocusTrap | null = null;
  private readonly opts: CambClassToolkitModalOptions;
  private root: HTMLDivElement | null = null;
  private params: CambClassParams = { ...CAMB_CLASS_PRESETS.planck18_lcdm };
  private activeCmbChannel: CmbChannelId = 'tt';
  private activeExportKind: 'python' | 'ini' | 'bibtex' = 'python';
  private activeTab: TabId = 'cmb';
  private labView: LabView | null = null;
  private lastResponse: CambClassResponse | null = null;
  private engineStatus: CambClassEngineStatus | null = null;
  private activeEngineMode: EngineProvenanceMode = 'analytical_preview';
  private upstreamResult: CambClassUpstreamResult | null = null;
  private uploadedDataset: UploadedToolkitDataset | null = null;
  private installBusy = false;
  private isOpenState = false;
  private popoutMode = false;
  private runAbortController: AbortController | null = null;
  private statusAbortController: AbortController | null = null;
  private runRequestGen = 0;
  private statusRequestGen = 0;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private unbindTablist: (() => void) | null = null;
  private boundResize: (() => void) | null = null;
  private resizeObserver: ResizeObserver | null = null;

  constructor(opts: CambClassToolkitModalOptions = {}) {
    this.opts = opts;
    this.el = document.createElement('div');
    this.el.className = 'camb-modal-backdrop hidden';
    this.el.setAttribute('role', 'dialog');
    this.el.setAttribute('aria-modal', 'true');
    this.el.setAttribute('aria-hidden', 'true');
    this.el.setAttribute('aria-labelledby', 'camb-class-modal-title');
  }

  public isOpen(): boolean {
    return this.isOpenState;
  }

  public open(openOpts?: CambClassOpenOptions): void {
    ensureStyles();
    if (!this.root) {
      this.buildDom();
    }
    if (!this.root) return;
    if (!this.resizeObserver) {
      this.resizeObserver = observeElementResize(
        this.root.querySelector('.camb-modal-body') ?? this.root,
        () => {
          if (this.isOpenState && this.lastResponse && this.activeTab !== 'lab') {
            this.renderCmbCanvas();
            this.renderPkCanvas();
          }
        },
      );
    }

    const rawPreset = openOpts?.presetId?.trim().toLowerCase().replace(/-/g, '_');
    if (rawPreset && PRESET_ALIAS_MAP[rawPreset]) {
      const pid = PRESET_ALIAS_MAP[rawPreset];
      this.params = { ...CAMB_CLASS_PRESETS[pid] };
      this.syncControlsFromParams();
    }

    this.popoutMode = Boolean(openOpts?.popout);
    this.root.classList.toggle('is-popout', this.popoutMode);
    const popoutBtn = this.root.querySelector<HTMLButtonElement>('#camb-popout-btn');
    if (popoutBtn) {
      popoutBtn.style.display = this.popoutMode ? 'none' : 'inline-block';
    }

    this.root.classList.remove('hidden');
    this.root.setAttribute('aria-hidden', 'false');
    (this.focusTrap ??= new ModalFocusTrap(this.el, {
      onEscape: () => {
        if (!this.popoutMode) this.close();
      },
    })).activate();
    this.isOpenState = true;
    this.attachGlobalListeners();

    const initialFocus = this.root.querySelector<HTMLElement>('#camb-preset-select, .camb-close-btn');
    initialFocus?.focus();

    void this.fetchStatus();
    void this.runModel();
    if (this.activeTab === 'lab') {
      this.setActiveTab('lab');
    }
  }

  public close(opts?: { silent?: boolean }): void {
    this.focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    this.disposeLabView();
    if (!this.isOpenState) return;
    this.isOpenState = false;
    this.cancelPendingWork();
    this.detachGlobalListeners();
    if (this.root) {
      this.root.classList.add('hidden');
      this.root.setAttribute('aria-hidden', 'true');
    }
    this.opts.onClose?.();
  }

  public destroy(): void {
    this.focusTrap?.destroy();
    this.disposeLabView();
    this.cancelPendingWork();
    this.detachGlobalListeners();
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    if (this.unbindTablist) {
      this.unbindTablist();
      this.unbindTablist = null;
    }
    this.root?.remove();
    this.root = null;
    this.isOpenState = false;
  }

  private ensureLabViewMounted(): void {
    const host = this.root?.querySelector<HTMLElement>('#camb-pane-lab');
    if (!host) return;
    if (!this.labView) {
      this.labView = new LabView('camb-class', {
        onNotify: this.opts.onNotify,
        onOpenBuiltin: () => this.setActiveTab('cmb'),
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

  private cancelPendingWork(): void {
    this.runRequestGen += 1;
    this.statusRequestGen += 1;
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.runAbortController) {
      this.runAbortController.abort();
      this.runAbortController = null;
    }
    if (this.statusAbortController) {
      this.statusAbortController.abort();
      this.statusAbortController = null;
    }
  }

  private attachGlobalListeners(): void {
    if (!this.boundResize) {
      this.boundResize = () => {
        if (this.isOpenState && this.lastResponse && this.activeTab !== 'lab') {
          this.renderCmbCanvas();
          this.renderPkCanvas();
        }
      };
      window.addEventListener('resize', this.boundResize);
    }
  }

  private detachGlobalListeners(): void {
    if (this.boundResize) {
      window.removeEventListener('resize', this.boundResize);
      this.boundResize = null;
    }
  }

  private buildDom(): void {
    const backdrop = this.el;

    backdrop.innerHTML = `
      <div class="camb-modal-panel">
        <div class="camb-modal-header">
          <div class="camb-modal-title-group">
            <h2 id="camb-class-modal-title" class="camb-modal-title">CAMB / CLASS Boltzmann Cosmology</h2>
            <div class="camb-modal-sub">CMB TT/TE/EE/BB, lensing potential, and matter P(k, z) with massive neutrinos and w<sub>0</sub>&ndash;w<sub>a</sub> dark energy</div>
          </div>
          <div class="camb-modal-actions">
            <span id="camb-status-pill" class="camb-status-pill">Analytical Preview</span>
            <button type="button" id="camb-install-env-btn" class="camb-chip-btn" data-cursor="pointer" style="display:none;">Install Managed Env (dyn)</button>
            <button type="button" id="camb-run-upstream-btn" class="camb-chip-btn" data-cursor="pointer" style="display:none;">Run Upstream</button>
            <button type="button" id="camb-popout-btn" class="camb-chip-btn" data-cursor="pointer" aria-label="Open CAMB / CLASS Studio in pop-out window">Pop Out</button>
            <button type="button" class="camb-close-btn" data-cursor="pointer" aria-label="Close CAMB / CLASS">
              ${iconSvg('close', 16)}
            </button>
          </div>
        </div>
        <div class="camb-modal-body">
          <aside class="camb-sidebar" aria-label="Cosmological parameters">
            <div class="camb-field">
              <label class="camb-field-row" for="camb-preset-select"><span>Benchmark Preset</span></label>
              <select id="camb-preset-select" class="camb-select" data-cursor="pointer">
                <option value="planck18_lcdm">Planck 2018 LambdaCDM</option>
                <option value="desi_dr1_w0wa">DESI DR1 w0-wa Dark Energy</option>
                <option value="massive_neutrinos_03ev">Massive Neutrinos (0.30 eV)</option>
                <option value="hubble_tension_sh0es">High-H0 / N_eff (SH0ES)</option>
                <option value="inflation_r003_bicep">Inflationary B-Modes (r = 0.03)</option>
                <option value="custom">Custom Parameters</option>
              </select>
            </div>
            <div class="camb-field">
              <label class="camb-field-row" for="camb-engine-select"><span>Primary Export Engine</span></label>
              <select id="camb-engine-select" class="camb-select" data-cursor="pointer">
                <option value="camb">CAMB (Lewis+00)</option>
                <option value="class">CLASS (Blas+11)</option>
              </select>
            </div>
            <div class="camb-field">
              <label class="camb-field-row" for="camb-nl-select"><span>Nonlinear P(k) Model</span></label>
              <select id="camb-nl-select" class="camb-select" data-cursor="pointer">
                <option value="halofit_takahashi">Halofit (Takahashi+12)</option>
                <option value="hmcode2020">HMcode-2020 (Mead+21)</option>
                <option value="linear">Linear Theory Only</option>
              </select>
            </div>
            ${this.sliderMarkup('h0', 'H<sub>0</sub> (km s<sup>&minus;1</sup> Mpc<sup>&minus;1</sup>)', 55, 82, 0.02, this.params.h0)}
            ${this.sliderMarkup('omegaBH2', '&Omega;<sub>b</sub> h<sup>2</sup>', 0.018, 0.028, 0.00001, this.params.omegaBH2)}
            ${this.sliderMarkup('omegaCH2', '&Omega;<sub>c</sub> h<sup>2</sup>', 0.08, 0.16, 0.0001, this.params.omegaCH2)}
            ${this.sliderMarkup('tauReio', 'Optical Depth &tau;', 0.02, 0.12, 0.0002, this.params.tauReio)}
            ${this.sliderMarkup('ln10As', 'ln(10<sup>10</sup> A<sub>s</sub>)', 2.6, 3.5, 0.001, this.params.ln10As)}
            ${this.sliderMarkup('nS', 'Spectral Index n<sub>s</sub>', 0.88, 1.05, 0.0001, this.params.nS)}
            ${this.sliderMarkup('sumMnuEv', '&Sigma;m<sub>&nu;</sub> (eV)', 0.0, 0.6, 0.01, this.params.sumMnuEv)}
            ${this.sliderMarkup('nEff', 'N<sub>eff</sub>', 2.2, 4.2, 0.002, this.params.nEff)}
            ${this.sliderMarkup('w0', 'Dark Energy w<sub>0</sub>', -1.5, -0.5, 0.001, this.params.w0)}
            ${this.sliderMarkup('wa', 'Dark Energy w<sub>a</sub>', -1.5, 1.0, 0.01, this.params.wa)}
            ${this.sliderMarkup('rTensor', 'Tensor-to-Scalar r', 0.0, 0.1, 0.001, this.params.rTensor)}
            ${this.sliderMarkup('redshiftPk', 'P(k) Redshift z', 0.0, 3.0, 0.05, this.params.redshiftPk)}
            <div class="camb-field">
              <div class="camb-field-row"><span>User CMB / P(k) Data</span></div>
              <input id="camb-upload-input" type="file" accept="${TOOLKIT_UPLOAD_ACCEPT}" style="display:none;" />
              <div style="display:flex;gap:6px;">
                <button type="button" id="camb-upload-btn" class="camb-chip-btn" data-cursor="pointer" style="flex:1;">Upload CSV / FITS / JSON</button>
                <button type="button" id="camb-upload-clear" class="camb-chip-btn" data-cursor="pointer" style="display:none;">Clear</button>
              </div>
              <div id="camb-upload-status" class="camb-modal-sub">No user dataset loaded</div>
            </div>
          </aside>
          <section class="camb-main">
            <div id="camb-error-box" class="camb-error" style="display:none;" role="alert"></div>
            <div class="camb-kpi-row" aria-label="Derived cosmological parameters">
              <div class="camb-kpi-card">
                <div class="camb-kpi-label">Sound Horizon r<sub>d</sub></div>
                <div id="camb-kpi-rd" class="camb-kpi-value">--</div>
              </div>
              <div class="camb-kpi-card">
                <div class="camb-kpi-label">100 &theta;<sub>*</sub></div>
                <div id="camb-kpi-theta" class="camb-kpi-value">--</div>
              </div>
              <div class="camb-kpi-card">
                <div class="camb-kpi-label">&sigma;<sub>8</sub> (z = 0)</div>
                <div id="camb-kpi-sigma8" class="camb-kpi-value">--</div>
              </div>
              <div class="camb-kpi-card">
                <div class="camb-kpi-label">S<sub>8</sub></div>
                <div id="camb-kpi-s8" class="camb-kpi-value">--</div>
              </div>
            </div>

            <div id="camb-tablist" class="camb-tabs" role="tablist" aria-label="Cosmology analysis views">
              <button type="button" id="camb-tab-cmb" class="camb-tab-btn active" data-cursor="pointer" role="tab" aria-selected="true" aria-controls="camb-pane-cmb" tabindex="0" data-tab="cmb">CMB Spectra</button>
              <button type="button" id="camb-tab-pk" class="camb-tab-btn" data-cursor="pointer" role="tab" aria-selected="false" aria-controls="camb-pane-pk" tabindex="-1" data-tab="pk">Matter P(k, z)</button>
              <button type="button" id="camb-tab-derived" class="camb-tab-btn" data-cursor="pointer" role="tab" aria-selected="false" aria-controls="camb-pane-derived" tabindex="-1" data-tab="derived">Derived Parameters</button>
              <button type="button" id="camb-tab-export" class="camb-tab-btn" data-cursor="pointer" role="tab" aria-selected="false" aria-controls="camb-pane-export" tabindex="-1" data-tab="export">Export Scripts</button>
              <button type="button" id="camb-tab-lab" class="camb-tab-btn" data-cursor="pointer" role="tab" aria-selected="false" aria-controls="camb-pane-lab" tabindex="-1" data-tab="lab" data-tooltip="Runs CAMB or CLASS itself on your cosmology spectrum">Your data</button>
            </div>

            <div id="camb-pane-cmb" role="tabpanel" aria-labelledby="camb-tab-cmb">
              <div class="camb-channel-bar" style="margin-bottom:8px;">
                <button type="button" class="camb-chip-btn active" data-cursor="pointer" aria-pressed="true" data-cmb-ch="tt">TT</button>
                <button type="button" class="camb-chip-btn" data-cursor="pointer" aria-pressed="false" data-cmb-ch="te">TE</button>
                <button type="button" class="camb-chip-btn" data-cursor="pointer" aria-pressed="false" data-cmb-ch="ee">EE</button>
                <button type="button" class="camb-chip-btn" data-cursor="pointer" aria-pressed="false" data-cmb-ch="bb">BB (Tensor + Lensing)</button>
                <button type="button" class="camb-chip-btn" data-cursor="pointer" aria-pressed="false" data-cmb-ch="phiphi">Lensing &phi;&ndash;&phi;</button>
              </div>
              <div class="camb-canvas-wrap">
                <canvas role="img" id="camb-cmb-canvas" class="camb-canvas" data-cursor="crosshair" aria-label="Camb Class camb cmb plot"></canvas>
              </div>
            </div>

            <div id="camb-pane-pk" role="tabpanel" aria-labelledby="camb-tab-pk" style="display:none;">
              <div class="camb-canvas-wrap">
                <canvas role="img" id="camb-pk-canvas" class="camb-canvas" data-cursor="crosshair" aria-label="Camb Class camb pk plot"></canvas>
              </div>
            </div>

            <div id="camb-pane-derived" role="tabpanel" aria-labelledby="camb-tab-derived" style="display:none;">
              <div class="camb-table-wrap">
                <table class="camb-table">
                  <thead>
                    <tr><th>Observable</th><th>Symbol</th><th>Value</th></tr>
                  </thead>
                  <tbody id="camb-derived-tbody"></tbody>
                </table>
              </div>
            </div>

            <div id="camb-pane-export" role="tabpanel" aria-labelledby="camb-tab-export" style="display:none;">
              <div class="camb-export-toolbar" style="margin-bottom:8px;">
                <button type="button" class="camb-chip-btn active" data-cursor="pointer" aria-pressed="true" data-export-kind="python">run_camb_class.py</button>
                <button type="button" class="camb-chip-btn" data-cursor="pointer" aria-pressed="false" data-export-kind="ini">params.ini</button>
                <button type="button" class="camb-chip-btn" data-cursor="pointer" aria-pressed="false" data-export-kind="bibtex">BibTeX</button>
                <button type="button" id="camb-copy-btn" class="camb-chip-btn" data-cursor="pointer">Copy</button>
                <button type="button" id="camb-download-btn" class="camb-chip-btn" data-cursor="pointer">Download</button>
                <button type="button" id="camb-export-json-btn" class="camb-chip-btn" data-cursor="pointer">Export JSON</button>
                <button type="button" id="camb-export-csv-btn" class="camb-chip-btn" data-cursor="pointer">Export CSV</button>
              </div>
              <pre id="camb-export-pre" class="camb-code-pre"></pre>
            </div>

            <div id="camb-pane-lab" role="tabpanel" aria-labelledby="camb-tab-lab" style="display:none;"></div>
          </section>
        </div>
      </div>
    `;

    document.body.appendChild(backdrop);
    this.root = backdrop;
    this.renderColdSkeletons();
    this.bindEvents();
  }

  private sliderMarkup(
    key: string,
    labelHtml: string,
    min: number,
    max: number,
    step: number,
    val: number,
  ): string {
    return `
      <div class="camb-field">
        <label class="camb-field-row" for="camb-slider-${key}">
          <span>${labelHtml}</span>
          <span id="camb-val-${key}" class="camb-field-val">${safeFixed(val, 4)}</span>
        </label>
        <input id="camb-slider-${key}" class="camb-range" data-cursor="pointer" type="range" min="${min}" max="${max}" step="${step}" value="${val}" data-param="${key}" />
      </div>
    `;
  }

  private bindEvents(): void {
    if (!this.root) return;

    const closeBtn = this.root.querySelector<HTMLButtonElement>('.camb-close-btn');
    closeBtn?.addEventListener('click', () => {
      this.close();
    });

    this.root.addEventListener('click', (e) => {
      if (e.target === this.root && !this.popoutMode) {
        this.close();
      }
    });

    this.root.querySelector('#camb-popout-btn')?.addEventListener('click', () => {
      const url = new URL(window.location.href);
      url.searchParams.set('toolkit', 'camb-class');
      if (this.params.preset) url.searchParams.set('preset', this.params.preset);
      openPopoutWindow(url.toString());
    });

    const presetSel = this.root.querySelector<HTMLSelectElement>('#camb-preset-select');
    presetSel?.addEventListener('change', () => {
      const val = presetSel.value;
      if (val === 'custom') {
        this.params.preset = null;
      } else if (val in CAMB_CLASS_PRESETS) {
        this.params = { ...CAMB_CLASS_PRESETS[val as CambClassPresetId] };
        this.syncControlsFromParams();
      }
      this.upstreamResult = null;
      this.scheduleRun(20);
    });

    const engineSel = this.root.querySelector<HTMLSelectElement>('#camb-engine-select');
    engineSel?.addEventListener('change', () => {
      this.params.codeTarget = engineSel.value === 'class' ? 'class' : 'camb';
      this.upstreamResult = null;
      this.scheduleRun(20);
    });

    const nlSel = this.root.querySelector<HTMLSelectElement>('#camb-nl-select');
    nlSel?.addEventListener('change', () => {
      const v = nlSel.value;
      this.params.nonlinearModel =
        v === 'linear' || v === 'hmcode2020' ? v : 'halofit_takahashi';
      this.upstreamResult = null;
      this.scheduleRun(20);
    });

    const sliders = this.root.querySelectorAll<HTMLInputElement>('input[data-param]');
    sliders.forEach((slider) => {
      slider.addEventListener('input', () => {
        const key = slider.dataset.param as keyof CambClassParams;
        const parsed = Number.parseFloat(slider.value);
        if (!Number.isFinite(parsed)) return;
        (this.params as unknown as Record<string, unknown>)[key] = parsed;
        // Clear preset to null on manual parameter edit
        this.params.preset = null;
        this.upstreamResult = null;
        if (presetSel) presetSel.value = 'custom';
        const valEl = this.root?.querySelector<HTMLElement>(`#camb-val-${key}`);
        if (valEl) valEl.textContent = safeFixed(parsed, 4);
        this.scheduleRun(110);
      });
    });

    // WCAG 2.2 AA roving tablist with ArrowLeft / ArrowRight / Home / End
    const tablist = this.root.querySelector<HTMLElement>('#camb-tablist');
    if (tablist) {
      this.unbindTablist = bindRovingTablist(tablist, '.camb-tab-btn');
      const tabs = Array.from(tablist.querySelectorAll<HTMLButtonElement>('.camb-tab-btn'));
      tabs.forEach((btn) => {
        btn.addEventListener('click', () => {
          const tab = (btn.dataset.tab as TabId) ?? 'cmb';
          this.setActiveTab(tab);
        });
      });
    }

    // CMB channel chips
    const chBtns = this.root.querySelectorAll<HTMLButtonElement>('[data-cmb-ch]');
    chBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        this.activeCmbChannel = (btn.dataset.cmbCh as CmbChannelId) ?? 'tt';
        chBtns.forEach((b) => {
          const isActive = b === btn;
          b.classList.toggle('active', isActive);
          b.setAttribute('aria-pressed', isActive ? 'true' : 'false');
        });
        this.renderCmbCanvas();
        this.renderDerivedTable();
      });
    });

    // Export chips
    const expBtns = this.root.querySelectorAll<HTMLButtonElement>('[data-export-kind]');
    expBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        this.activeExportKind =
          (btn.dataset.exportKind as 'python' | 'ini' | 'bibtex') ?? 'python';
        expBtns.forEach((b) => {
          const isActive = b === btn;
          b.classList.toggle('active', isActive);
          b.setAttribute('aria-pressed', isActive ? 'true' : 'false');
        });
        this.renderExportPane();
      });
    });

    this.root.querySelector('#camb-copy-btn')?.addEventListener('click', () => {
      const content = this.currentExportText();
      if (!content) return;
      const filename = this.currentExportFilename();
      const write = navigator.clipboard?.writeText(content);
      if (write) {
        void write
          .then(() => {
            this.opts.onNotify?.('Copied to clipboard', filename);
          })
          .catch(() => {
            this.opts.onNotify?.('Clipboard permission denied', 'Copy manually from the export pane');
          });
      } else {
        this.opts.onNotify?.('Clipboard unavailable', 'Copy manually from the export pane');
      }
    });

    this.root.querySelector('#camb-download-btn')?.addEventListener('click', () => {
      const content = this.currentExportText();
      if (!content) return;
      const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
      triggerBlobDownload(blob, this.currentExportFilename());
      this.opts.onNotify?.('Downloaded export', this.currentExportFilename());
    });

    this.root.querySelector('#camb-export-json-btn')?.addEventListener('click', () => {
      this.exportJson();
    });

    this.root.querySelector('#camb-export-csv-btn')?.addEventListener('click', () => {
      this.exportCsv();
    });

    this.root.querySelector('#camb-install-env-btn')?.addEventListener('click', () => {
      void this.installManagedEnv();
    });

    this.root.querySelector('#camb-run-upstream-btn')?.addEventListener('click', () => {
      void this.runUpstreamModel();
    });

    const uploadInput = this.root.querySelector<HTMLInputElement>('#camb-upload-input');
    this.root.querySelector('#camb-upload-btn')?.addEventListener('click', () => {
      uploadInput?.click();
    });
    uploadInput?.addEventListener('change', () => {
      const file = uploadInput.files?.[0];
      if (file) void this.handleUploadedFile(file);
      uploadInput.value = '';
    });
    this.root.querySelector('#camb-upload-clear')?.addEventListener('click', () => {
      this.uploadedDataset = null;
      this.syncUploadUi();
      this.renderCmbCanvas();
      this.renderPkCanvas();
      this.renderDerivedTable();
    });

  }

  private syncControlsFromParams(): void {
    if (!this.root) return;
    const presetSel = this.root.querySelector<HTMLSelectElement>('#camb-preset-select');
    if (presetSel) presetSel.value = this.params.preset ?? 'custom';
    const engineSel = this.root.querySelector<HTMLSelectElement>('#camb-engine-select');
    if (engineSel) engineSel.value = this.params.codeTarget;
    const nlSel = this.root.querySelector<HTMLSelectElement>('#camb-nl-select');
    if (nlSel) nlSel.value = this.params.nonlinearModel;

    const sliderKeys: (keyof CambClassParams)[] = [
      'h0',
      'omegaBH2',
      'omegaCH2',
      'tauReio',
      'ln10As',
      'nS',
      'sumMnuEv',
      'nEff',
      'w0',
      'wa',
      'rTensor',
      'redshiftPk',
    ];
    for (const key of sliderKeys) {
      const val = Number(this.params[key]);
      const input = this.root.querySelector<HTMLInputElement>(`#camb-slider-${key}`);
      if (input) input.value = String(val);
      const valEl = this.root.querySelector<HTMLElement>(`#camb-val-${key}`);
      if (valEl) valEl.textContent = safeFixed(val, 4);
    }
  }

  private setActiveTab(tab: TabId): void {
    this.activeTab = tab;
    if (!this.root) return;
    const tabs = Array.from(this.root.querySelectorAll<HTMLButtonElement>('#camb-tablist .camb-tab-btn'));
    syncRovingTablistState(tabs, (t) => t.dataset.tab === tab);
    const isLab = tab === 'lab';
    this.root.querySelector('.camb-modal-body')?.classList.toggle('camb-body-lab', isLab);
    const pill = this.root.querySelector<HTMLElement>('#camb-status-pill');
    if (pill) pill.hidden = isLab;

    const panes: Record<TabId, string> = {
      cmb: '#camb-pane-cmb',
      pk: '#camb-pane-pk',
      derived: '#camb-pane-derived',
      export: '#camb-pane-export',
      lab: '#camb-pane-lab',
    };
    (Object.keys(panes) as TabId[]).forEach((k) => {
      const el = this.root?.querySelector<HTMLElement>(panes[k]);
      if (el) el.style.display = k === tab ? 'block' : 'none';
    });

    if (isLab) {
      this.ensureLabViewMounted();
      return;
    }
    if (tab === 'cmb') this.renderCmbCanvas();
    if (tab === 'pk') this.renderPkCanvas();
    if (tab === 'derived') this.renderDerivedTable();
    if (tab === 'export') this.renderExportPane();
  }

  private scheduleRun(delayMs: number): void {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.runModel();
    }, delayMs);
  }

  private async fetchStatus(): Promise<void> {
    if (this.statusAbortController) {
      this.statusAbortController.abort();
    }
    const ctrl = new AbortController();
    this.statusAbortController = ctrl;
    const gen = ++this.statusRequestGen;

    try {
      const res = await fetch(`${API_BASE}/api/toolkits/camb-class/status`, {
        signal: ctrl.signal,
      });
      if (!this.isOpenState || !res.ok || gen !== this.statusRequestGen) return;
      const data = (await res.json()) as CambClassEngineStatus;
      if (!this.isOpenState || gen !== this.statusRequestGen) return;
      this.engineStatus = data;
      this.renderStatusBadge();
    } catch {
      // Ignore abort or transient offline status
    }
  }

  private currentProvenance() {
    const st = this.engineStatus;
    const pkgLabel =
      st?.camb_available && st?.classy_available
        ? 'CAMB/CLASS'
        : st?.camb_available
          ? 'CAMB'
          : st?.classy_available
            ? 'CLASS'
            : 'camb/classy';
    const ver =
      this.upstreamResult?.version ??
      (this.params.codeTarget === 'class' ? st?.classy_version : st?.camb_version) ??
      st?.camb_version ??
      st?.classy_version ??
      null;
    return formatEngineProvenance({
      toolkitName: 'CAMB / CLASS',
      packageLabel: pkgLabel,
      envGroup: st?.env_group ?? 'dyn',
      activeMode: this.activeEngineMode,
      upstreamInstalled: Boolean(st?.external_available),
      upstreamVersion: ver,
    });
  }

  private renderStatusBadge(): void {
    const pill = this.root?.querySelector<HTMLElement>('#camb-status-pill');
    const installBtn = this.root?.querySelector<HTMLButtonElement>('#camb-install-env-btn');
    const upstreamBtn = this.root?.querySelector<HTMLButtonElement>('#camb-run-upstream-btn');
    const prov = this.currentProvenance();
    if (pill) {
      pill.textContent = prov.badgeText;
      pill.dataset.tooltip = prov.tooltip;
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
      this.showError(null);
      this.renderCmbCanvas();
      this.renderPkCanvas();
      this.renderDerivedTable();
      this.opts.onNotify?.('Loaded user data', ds.summary);
    } catch (err) {
      this.showError(`Upload failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private syncUploadUi(): void {
    const status = this.root?.querySelector<HTMLElement>('#camb-upload-status');
    const clr = this.root?.querySelector<HTMLButtonElement>('#camb-upload-clear');
    if (status) status.textContent = this.uploadedDataset ? this.uploadedDataset.summary : 'No user dataset loaded';
    if (clr) clr.style.display = this.uploadedDataset ? 'inline-block' : 'none';
  }

  private async installManagedEnv(): Promise<void> {
    if (this.installBusy) return;
    this.installBusy = true;
    const btn = this.root?.querySelector<HTMLButtonElement>('#camb-install-env-btn');
    const pill = this.root?.querySelector<HTMLElement>('#camb-status-pill');
    if (btn) btn.disabled = true;
    const envGroup = this.engineStatus?.env_group ?? 'dyn';
    const res = await triggerToolkitEnvInstall({
      envGroup,
      onProgress: (txt) => {
        if (pill) pill.textContent = `Installing ${envGroup}: ${txt.slice(0, 48)}`;
      },
    });
    this.installBusy = false;
    if (btn) btn.disabled = false;
    if (res.ok) {
      this.showError(null);
      await this.fetchStatus();
    } else {
      this.showError(`Managed env install failed: ${res.error ?? 'Unknown error'}`);
      this.renderStatusBadge();
    }
  }

  private applyUpstreamResultToView(data: CambClassUpstreamResult): void {
    const base = this.lastResponse;
    const summary = data.summary ?? {};
    const dIn = data.derived ?? {};
    const finiteOr = (cand: unknown, fallback: number): number =>
      typeof cand === 'number' && Number.isFinite(cand) ? cand : fallback;

    const baseDerived: CambClassDerivedParams = base?.derived ?? {
      h: this.params.h0 / 100,
      omega_b: this.params.omegaBH2 / (this.params.h0 / 100) ** 2,
      omega_c: this.params.omegaCH2 / (this.params.h0 / 100) ** 2,
      omega_nu: this.params.sumMnuEv / 93.14 / (this.params.h0 / 100) ** 2,
      omega_m:
        (this.params.omegaBH2 + this.params.omegaCH2 + this.params.sumMnuEv / 93.14) /
        (this.params.h0 / 100) ** 2,
      omega_lambda: 0.685,
      omega_r: 9.2e-5,
      f_nu: 0,
      a_s: Math.exp(this.params.ln10As) * 1e-10,
      z_star: 1089.9,
      z_drag: 1059.9,
      r_s_star_mpc: 144.4,
      r_d_mpc: 147.1,
      theta_star_100: 1.0411,
      da_star_mpc: 12.7,
      chi_star_mpc: 13880,
      z_eq: 3400,
      k_eq_mpc: 0.0103,
      k_fs_h_mpc: 0.01,
      sigma_8_z0: 0.811,
      sigma_8_z: 0.811,
      s_8: 0.832,
      growth_factor_z: 1.0,
      growth_rate_f_z: 0.53,
      age_gyr: 13.8,
      h_z_kms_mpc: this.params.h0,
      ell_peak1: 220,
      d_tt_peak1_uk2: 5750,
      max_nu_suppression_pct: 0,
    };

    const mergedDerived: CambClassDerivedParams = {
      ...baseDerived,
      h: finiteOr(dIn.h, baseDerived.h),
      omega_m: finiteOr(dIn.omega_m ?? summary.omega_m, baseDerived.omega_m),
      r_d_mpc: finiteOr(dIn.r_d_mpc ?? summary.r_d_mpc, baseDerived.r_d_mpc),
      theta_star_100: finiteOr(dIn.theta_star_100 ?? summary.theta_star_100, baseDerived.theta_star_100),
      sigma_8_z0: finiteOr(dIn.sigma_8_z0 ?? summary.sigma_8_z0, baseDerived.sigma_8_z0),
      s_8: finiteOr(dIn.s_8 ?? summary.s_8, baseDerived.s_8),
      age_gyr: finiteOr(dIn.age_gyr ?? summary.age_gyr, baseDerived.age_gyr),
      z_star: finiteOr(dIn.z_star, baseDerived.z_star),
      z_drag: finiteOr(dIn.z_drag, baseDerived.z_drag),
      da_star_mpc: finiteOr(dIn.da_star_mpc, baseDerived.da_star_mpc),
    };

    const nextCmb = Array.isArray(data.cmb) && data.cmb.length >= 2 ? data.cmb : (base?.cmb ?? []);
    const nextPk =
      Array.isArray(data.matter_pk) && data.matter_pk.length >= 2
        ? data.matter_pk
        : (base?.matter_pk ?? []);

    this.lastResponse = {
      preset_id: base?.preset_id ?? this.params.preset ?? 'custom',
      preset_label: base?.preset_label ?? (this.params.preset ?? 'Custom Parameters'),
      code_target: data.code_target ?? this.params.codeTarget,
      nonlinear_model: data.nonlinear_model ?? this.params.nonlinearModel,
      engine_mode: 'upstream',
      upstream_package: data.package,
      upstream_version: data.version,
      derived: mergedDerived,
      cmb: nextCmb,
      matter_pk: nextPk,
      run_camb_class_py: base?.run_camb_class_py ?? '',
      params_ini: base?.params_ini ?? '',
      bibtex: base?.bibtex ?? '',
      uploaded_evaluation: data.uploaded_evaluation ?? null,
    };

    this.updateKpis();
    this.renderCmbCanvas();
    this.renderPkCanvas();
    this.renderDerivedTable();
    this.renderExportPane();
  }

  private async runUpstreamModel(): Promise<void> {
    this.showError(null);
    const pill = this.root?.querySelector<HTMLElement>('#camb-status-pill');
    if (pill) pill.textContent = `Running upstream ${this.params.codeTarget.toUpperCase()}...`;
    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/camb-class/upstream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code_target: this.params.codeTarget,
          nonlinear_model: this.params.nonlinearModel,
          h0: this.params.h0,
          omega_b_h2: this.params.omegaBH2,
          omega_c_h2: this.params.omegaCH2,
          tau_reio: this.params.tauReio,
          ln10_10_as: this.params.ln10As,
          n_s: this.params.nS,
          sum_mnu_ev: this.params.sumMnuEv,
          n_eff: this.params.nEff,
          w0: this.params.w0,
          wa: this.params.wa,
          r_tensor: this.params.rTensor,
          redshift_pk: this.params.redshiftPk,
          l_max: this.params.lMax,
          num_k: 160,
          uploaded_rows: this.uploadedDataset?.rows.slice(0, 250) ?? [],
        }),
      });
      const data = (await resp.json()) as CambClassUpstreamResult;
      if (resp.ok && data.ok && data.engine_mode === 'upstream') {
        this.upstreamResult = data;
        this.activeEngineMode = 'upstream';
        this.renderStatusBadge();
        this.applyUpstreamResultToView(data);
        this.opts.onNotify?.(`Upstream ${data.package ?? this.params.codeTarget}`, `v${data.version ?? ''}`);
      } else {
        this.upstreamResult = null;
        this.activeEngineMode = 'analytical_preview';
        this.renderStatusBadge();
        this.showError(data.error ?? 'Upstream CAMB/CLASS unavailable; Analytical Preview active');
      }
    } catch (err) {
      this.upstreamResult = null;
      this.activeEngineMode = 'analytical_preview';
      this.renderStatusBadge();
      this.showError(err instanceof Error ? err.message : 'Upstream CAMB/CLASS request failed');
    }
  }

  private exportJson(): void {
    if (!this.lastResponse) return;
    const prov = this.currentProvenance();
    exportToolkitJson(
      `camb_class_${this.lastResponse.preset_id}.json`,
      {
        toolkit: 'camb-class',
        engine_mode: prov.mode,
        engine_label: prov.badgeText,
        env_group: this.engineStatus?.env_group ?? 'dyn',
        upstream_version:
          this.upstreamResult?.version ??
          this.engineStatus?.camb_version ??
          this.engineStatus?.classy_version ??
          null,
        uploaded_file: this.uploadedDataset?.filename ?? null,
        uploaded_rows: this.uploadedDataset?.rowCount ?? 0,
      },
      this.params,
      {
        analytical_preview: this.lastResponse,
        upstream: this.upstreamResult,
      },
    );
    this.opts.onNotify?.('Exported CAMB/CLASS JSON', prov.badgeText);
  }

  private exportCsv(): void {
    if (!this.lastResponse) return;
    exportToolkitCsv(
      `camb_class_${this.lastResponse.preset_id}_cmb.csv`,
      ['ell', 'd_tt_uk2', 'd_te_uk2', 'd_ee_uk2', 'd_bb_uk2', 'd_phiphi_1e7'],
      this.lastResponse.cmb.map((s) => [
        s.ell,
        s.d_tt_uk2,
        s.d_te_uk2,
        s.d_ee_uk2,
        s.d_bb_uk2,
        s.d_phiphi_1e7,
      ]),
    );
    this.opts.onNotify?.('Exported CAMB/CLASS CSV', `${this.lastResponse.cmb.length} multipoles`);
  }

  private restoreKpiCards(): void {
    const kpiRow = this.root?.querySelector<HTMLElement>('.camb-kpi-row');
    if (!kpiRow) return;
    kpiRow.innerHTML = `
      <div class="camb-kpi-card">
        <div class="camb-kpi-label">Sound Horizon r<sub>d</sub></div>
        <div id="camb-kpi-rd" class="camb-kpi-value">&mdash;</div>
      </div>
      <div class="camb-kpi-card">
        <div class="camb-kpi-label">100 &theta;<sub>*</sub></div>
        <div id="camb-kpi-theta" class="camb-kpi-value">&mdash;</div>
      </div>
      <div class="camb-kpi-card">
        <div class="camb-kpi-label">&sigma;<sub>8</sub> (z = 0)</div>
        <div id="camb-kpi-sigma8" class="camb-kpi-value">&mdash;</div>
      </div>
      <div class="camb-kpi-card">
        <div class="camb-kpi-label">S<sub>8</sub></div>
        <div id="camb-kpi-s8" class="camb-kpi-value">&mdash;</div>
      </div>
    `;
  }

  private renderColdSkeletons(): void {
    if (!this.root) return;
    const kpiRow = this.root.querySelector<HTMLElement>('.camb-kpi-row');
    if (kpiRow) {
      kpiRow.innerHTML = `<div style="grid-column: 1 / -1;">${renderSkeletonCardStack({
        label: 'Loading CAMB and CLASS cosmological KPIs',
        cards: [
          { titleWidth: 44, lineWidths: [78, 60], compact: true },
          { titleWidth: 38, lineWidths: [72, 56], compact: true },
        ],
      })}</div>`;
    }
    const tbody = this.root.querySelector<HTMLElement>('#camb-derived-tbody');
    if (tbody) {
      tbody.innerHTML = `<tr><td colspan="3">${renderSkeletonLines({
        label: 'Loading CAMB and CLASS derived cosmological parameters',
        widths: [64, 88, 74, 60],
        includeTitle: true,
        compact: true,
      })}</td></tr>`;
    }
    const pre = this.root.querySelector<HTMLElement>('#camb-export-pre');
    if (pre) {
      pre.innerHTML = renderSkeletonLines({
        label: 'Loading CAMB and CLASS export scripts',
        widths: [56, 84, 72, 62],
        includeTitle: true,
        compact: true,
      });
    }
  }

  private clearColdSkeletons(): void {
    if (!this.root) return;
    this.restoreKpiCards();
    const tbody = this.root.querySelector<HTMLElement>('#camb-derived-tbody');
    if (tbody) {
      tbody.innerHTML = '<tr><td colspan="3">CAMB / CLASS derived parameters unavailable.</td></tr>';
    }
    const pre = this.root.querySelector<HTMLElement>('#camb-export-pre');
    if (pre) {
      pre.textContent = 'CAMB / CLASS export script unavailable.';
    }
  }

  private async runModel(): Promise<void> {
    if (this.runAbortController) {
      this.runAbortController.abort();
    }
    const ctrl = new AbortController();
    this.runAbortController = ctrl;
    const gen = ++this.runRequestGen;

    if (!this.lastResponse) {
      this.renderColdSkeletons();
    }

    const payload = {
      preset: this.params.preset,
      code_target: this.params.codeTarget,
      nonlinear_model: this.params.nonlinearModel,
      h0: this.params.h0,
      omega_b_h2: this.params.omegaBH2,
      omega_c_h2: this.params.omegaCH2,
      tau_reio: this.params.tauReio,
      ln10_10_as: this.params.ln10As,
      n_s: this.params.nS,
      sum_mnu_ev: this.params.sumMnuEv,
      n_eff: this.params.nEff,
      w0: this.params.w0,
      wa: this.params.wa,
      r_tensor: this.params.rTensor,
      redshift_pk: this.params.redshiftPk,
      l_max: this.params.lMax,
      num_k: 160,
    };

    try {
      const res = await fetch(`${API_BASE}/api/toolkits/camb-class/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: ctrl.signal,
      });
      if (!this.isOpenState || gen !== this.runRequestGen) return;
      if (!res.ok) {
        const errObj = (await res.json().catch(() => ({}))) as { error?: string };
        if (!this.isOpenState || gen !== this.runRequestGen) return;
        this.showError(errObj.error ?? `Solver request failed (HTTP ${res.status})`);
        if (!this.lastResponse) {
          this.clearColdSkeletons();
        }
        return;
      }
      const data = (await res.json()) as CambClassResponse;
      if (!this.isOpenState || gen !== this.runRequestGen) return;
      this.lastResponse = data;
      if (data.engine_mode === 'upstream') {
        this.activeEngineMode = 'upstream';
        this.upstreamResult = {
          ok: true,
          engine_mode: 'upstream',
          package: data.upstream_package,
          version: data.upstream_version,
          derived: data.derived,
          cmb: data.cmb,
          matter_pk: data.matter_pk,
          uploaded_evaluation: data.uploaded_evaluation ?? null,
        };
      } else {
        this.activeEngineMode = 'analytical_preview';
        this.upstreamResult = null;
      }
      this.renderStatusBadge();
      this.showError(null);
      this.updateKpis();
      this.renderCmbCanvas();
      this.renderPkCanvas();
      this.renderDerivedTable();
      this.renderExportPane();
    } catch (err) {
      if ((err as { name?: string } | null)?.name === 'AbortError') return;
      if (!this.isOpenState || gen !== this.runRequestGen) return;
      this.showError('Unable to reach CAMB / CLASS Boltzmann API endpoint.');
      if (!this.lastResponse) {
        this.clearColdSkeletons();
      }
    }
  }

  private showError(message: string | null): void {
    const box = this.root?.querySelector<HTMLElement>('#camb-error-box');
    if (!box) return;
    if (!message) {
      box.style.display = 'none';
      box.textContent = '';
    } else {
      box.style.display = 'block';
      box.textContent = message;
    }
  }

  private updateKpis(): void {
    if (!this.root || !this.lastResponse) return;
    if (!this.root.querySelector('#camb-kpi-rd')) {
      this.restoreKpiCards();
    }
    const d = this.lastResponse.derived;
    const set = (id: string, text: string) => {
      const el = this.root?.querySelector<HTMLElement>(id);
      if (el) el.textContent = text;
    };
    set('#camb-kpi-rd', `${safeFixed(d.r_d_mpc, 2)} Mpc`);
    set('#camb-kpi-theta', safeFixed(d.theta_star_100, 4));
    set('#camb-kpi-sigma8', safeFixed(d.sigma_8_z0, 4));
    set('#camb-kpi-s8', safeFixed(d.s_8, 4));
  }

  private getCanvasPalette(): {
    text: string;
    title: string;
    grid: string;
    axis: string;
    primary: string;
    secondary: string;
    amber: string;
    dashedRef: string;
    upload: string;
  } {
    const isLight =
      typeof document !== 'undefined' &&
      (document.documentElement.getAttribute('data-theme') === 'light' ||
        document.body.getAttribute('data-theme') === 'light');
    if (isLight) {
      return {
        text: '#1e293b',
        title: '#0f172a',
        grid: 'rgba(15, 23, 42, 0.14)',
        axis: 'rgba(15, 23, 42, 0.55)',
        primary: '#0369a1',
        secondary: '#c2410c',
        amber: '#b45309',
        dashedRef: 'rgba(51, 65, 85, 0.72)',
        upload: '#be185d',
      };
    }
    return {
      text: '#cbd5e1',
      title: '#e2e8f0',
      grid: 'rgba(148, 163, 184, 0.16)',
      axis: 'rgba(148, 163, 184, 0.45)',
      primary: '#38bdf8',
      secondary: '#f97316',
      amber: '#f59e0b',
      dashedRef: 'rgba(148, 163, 184, 0.7)',
      upload: '#f472b6',
    };
  }

  private extractUploadedCmb(channel: CmbChannelId): { xs: number[]; ys: number[]; errs: number[] } | null {
    if (!this.uploadedDataset) return null;
    const xCol =
      this.uploadedDataset.columns.find((c) => c.trim().toLowerCase() === 'l') ??
      findMatchingColumn(this.uploadedDataset, ['ell', 'multipole']);
    if (!xCol) return null;
    const yCandidatesMap: Record<CmbChannelId, string[]> = {
      tt: ['d_tt_uk2', 'd_tt', 'tt', 'dl_tt', 'cl_tt', 'dl', 'd_ell', 'cl', 'power'],
      te: ['d_te_uk2', 'd_te', 'te', 'dl_te', 'cl_te'],
      ee: ['d_ee_uk2', 'd_ee', 'ee', 'dl_ee', 'cl_ee'],
      bb: ['d_bb_uk2', 'd_bb', 'bb', 'dl_bb', 'cl_bb'],
      phiphi: ['d_phiphi_1e7', 'd_phiphi', 'phiphi', 'pp', 'cl_pp'],
    };
    const yCol = findMatchingColumn(this.uploadedDataset, yCandidatesMap[channel]);
    if (!yCol || yCol === xCol) return null;
    const triplets = extractNumericTriplets(
      this.uploadedDataset,
      [xCol],
      [yCol],
      ['err', 'sigma', 'error', 'unc', 'd_err'],
    );
    if (!triplets) return null;
    const xs: number[] = [];
    const ys: number[] = [];
    const errs: number[] = [];
    for (let i = 0; i < triplets.xs.length; i++) {
      if (triplets.xs[i] >= 2) {
        xs.push(triplets.xs[i]);
        ys.push(triplets.ys[i]);
        errs.push(triplets.errs[i]);
      }
    }
    return xs.length > 0 ? { xs, ys, errs } : null;
  }

  private extractUploadedPk(): { xs: number[]; ys: number[]; errs: number[]; useLinear: boolean } | null {
    if (!this.uploadedDataset) return null;
    const xCol =
      this.uploadedDataset.columns.find((c) => c.trim().toLowerCase() === 'k') ??
      findMatchingColumn(this.uploadedDataset, ['k_h_mpc', 'k_mpc', 'wavenumber']);
    if (!xCol) return null;
    const yCol = findMatchingColumn(this.uploadedDataset, [
      'p_nl_mpc3_h3',
      'p_nl',
      'p_lin_mpc3_h3',
      'p_lin',
      'pk',
      'p_k',
      'power',
    ]);
    if (!yCol || yCol === xCol) return null;
    const triplets = extractNumericTriplets(
      this.uploadedDataset,
      [xCol],
      [yCol],
      ['err', 'sigma', 'error', 'unc', 'pk_err'],
    );
    if (!triplets) return null;
    const xs: number[] = [];
    const ys: number[] = [];
    const errs: number[] = [];
    for (let i = 0; i < triplets.xs.length; i++) {
      if (triplets.xs[i] > 0 && triplets.ys[i] > 0) {
        xs.push(triplets.xs[i]);
        ys.push(triplets.ys[i]);
        errs.push(triplets.errs[i]);
      }
    }
    return xs.length > 0 ? { xs, ys, errs, useLinear: yCol.toLowerCase().includes('lin') } : null;
  }

  private computeUploadedMetrics(): CambClassUploadedEval | null {
    if (this.lastResponse?.uploaded_evaluation) {
      return this.lastResponse.uploaded_evaluation;
    }
    if (!this.lastResponse || !this.uploadedDataset) return null;

    const cmbPts = this.extractUploadedCmb(this.activeCmbChannel);
    if (cmbPts && this.lastResponse.cmb.length >= 2) {
      const samples = this.lastResponse.cmb;
      const getVal = (s: CmbSpectrumSample): number => {
        switch (this.activeCmbChannel) {
          case 'tt':
            return s.d_tt_uk2;
          case 'te':
            return s.d_te_uk2;
          case 'ee':
            return s.d_ee_uk2;
          case 'bb':
            return s.d_bb_uk2;
          case 'phiphi':
            return s.d_phiphi_1e7;
        }
      };
      let chi2 = 0;
      let fracSqSum = 0;
      for (let i = 0; i < cmbPts.xs.length; i++) {
        const ell = cmbPts.xs[i];
        let pred = getVal(samples[samples.length - 1]);
        if (ell <= samples[0].ell) {
          pred = getVal(samples[0]);
        } else {
          for (let j = 1; j < samples.length; j++) {
            if (samples[j].ell >= ell) {
              const t = (ell - samples[j - 1].ell) / Math.max(1e-9, samples[j].ell - samples[j - 1].ell);
              pred = getVal(samples[j - 1]) + t * (getVal(samples[j]) - getVal(samples[j - 1]));
              break;
            }
          }
        }
        const resid = cmbPts.ys[i] - pred;
        chi2 += (resid / cmbPts.errs[i]) ** 2;
        fracSqSum += (resid / Math.max(1e-6, Math.abs(pred))) ** 2;
      }
      return {
        kind: 'cmb',
        channel: this.activeCmbChannel,
        n_points: cmbPts.xs.length,
        chi2,
        reduced_chi2: chi2 / Math.max(1, cmbPts.xs.length),
        rms_frac_residual: Math.sqrt(fracSqSum / Math.max(1, cmbPts.xs.length)),
      };
    }

    const pkPts = this.extractUploadedPk();
    if (pkPts && this.lastResponse.matter_pk.length >= 2) {
      const pts = this.lastResponse.matter_pk;
      let chi2 = 0;
      let fracSqSum = 0;
      for (let i = 0; i < pkPts.xs.length; i++) {
        const logK = Math.log10(pkPts.xs[i]);
        let pred = pkPts.useLinear ? pts[pts.length - 1].p_lin_mpc3_h3 : pts[pts.length - 1].p_nl_mpc3_h3;
        if (pkPts.xs[i] <= pts[0].k_h_mpc) {
          pred = pkPts.useLinear ? pts[0].p_lin_mpc3_h3 : pts[0].p_nl_mpc3_h3;
        } else {
          for (let j = 1; j < pts.length; j++) {
            if (pts[j].k_h_mpc >= pkPts.xs[i]) {
              const lk0 = Math.log10(pts[j - 1].k_h_mpc);
              const lk1 = Math.log10(pts[j].k_h_mpc);
              const lp0 = Math.log10(Math.max(1e-12, pkPts.useLinear ? pts[j - 1].p_lin_mpc3_h3 : pts[j - 1].p_nl_mpc3_h3));
              const lp1 = Math.log10(Math.max(1e-12, pkPts.useLinear ? pts[j].p_lin_mpc3_h3 : pts[j].p_nl_mpc3_h3));
              const t = (logK - lk0) / Math.max(1e-9, lk1 - lk0);
              pred = 10 ** (lp0 + t * (lp1 - lp0));
              break;
            }
          }
        }
        const resid = pkPts.ys[i] - pred;
        chi2 += (resid / pkPts.errs[i]) ** 2;
        fracSqSum += (resid / Math.max(1e-6, Math.abs(pred))) ** 2;
      }
      return {
        kind: 'pk',
        channel: pkPts.useLinear ? 'linear' : 'nonlinear',
        n_points: pkPts.xs.length,
        chi2,
        reduced_chi2: chi2 / Math.max(1, pkPts.xs.length),
        rms_frac_residual: Math.sqrt(fracSqSum / Math.max(1, pkPts.xs.length)),
      };
    }

    return null;
  }

  private renderCmbCanvas(): void {
    if (!this.root || !this.lastResponse) return;
    const canvas = this.root.querySelector<HTMLCanvasElement>('#camb-cmb-canvas');
    const setup = prepareHiDpiCanvas(canvas, {
      minSize: 16,
      minW: 320,
      minH: 240,
      fallbackW: 720,
      fallbackH: 360,
    });
    if (!setup) return;
    const { ctx, w: width, h: height } = setup;
    const palette = this.getCanvasPalette();

    ctx.clearRect(0, 0, width, height);
    const pad = { left: 76, right: 24, top: 28, bottom: 42 };
    const plotW = width - pad.left - pad.right;
    const plotH = height - pad.top - pad.bottom;

    const samples = this.lastResponse.cmb;
    if (samples.length < 2) return;

    const ch = this.activeCmbChannel;
    const getVal = (s: CmbSpectrumSample): number => {
      switch (ch) {
        case 'tt':
          return s.d_tt_uk2;
        case 'te':
          return s.d_te_uk2;
        case 'ee':
          return s.d_ee_uk2;
        case 'bb':
          return s.d_bb_uk2;
        case 'phiphi':
          return s.d_phiphi_1e7;
      }
    };

    const uploaded = this.extractUploadedCmb(ch);
    const useLogY = ch === 'bb' || ch === 'phiphi';
    const xMin = Math.log10(2);
    const xMax = Math.log10(Math.max(500, samples[samples.length - 1].ell));

    const vals = samples.map(getVal).filter((v) => Number.isFinite(v));
    if (uploaded) {
      for (const uv of uploaded.ys) {
        if (Number.isFinite(uv)) vals.push(uv);
      }
    }
    let yMin = useLogY ? -5 : Math.min(0, ...vals);
    let yMax = useLogY ? 1 : Math.max(1e-3, ...vals) * 1.12;
    if (ch === 'te') {
      const absMax = Math.max(10, ...vals.map((v) => Math.abs(v))) * 1.15;
      yMin = -absMax;
      yMax = absMax;
    } else if (useLogY) {
      const pos = vals.filter((v) => v > 1e-6);
      const minLog = pos.length ? Math.floor(Math.log10(Math.min(...pos))) : -5;
      const maxLog = pos.length ? Math.ceil(Math.log10(Math.max(...pos))) : 1;
      yMin = Math.max(-6, minLog);
      yMax = Math.max(yMin + 1, maxLog);
    }

    const toX = (ell: number) => pad.left + ((Math.log10(Math.max(2, ell)) - xMin) / (xMax - xMin)) * plotW;
    const toY = (v: number) => {
      const mapped = useLogY ? Math.log10(Math.max(1e-6, v)) : v;
      const clamped = Math.min(yMax, Math.max(yMin, mapped));
      return pad.top + plotH - ((clamped - yMin) / Math.max(1e-9, yMax - yMin)) * plotH;
    };

    // Grid and axes
    ctx.strokeStyle = palette.grid;
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const y = pad.top + (plotH * i) / 4;
      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(pad.left + plotW, y);
      ctx.stroke();
    }

    ctx.strokeStyle = palette.axis;
    ctx.beginPath();
    ctx.moveTo(pad.left, pad.top);
    ctx.lineTo(pad.left, pad.top + plotH);
    ctx.lineTo(pad.left + plotW, pad.top + plotH);
    ctx.stroke();

    // Primary curve
    ctx.strokeStyle = palette.primary;
    ctx.lineWidth = 2;
    ctx.beginPath();
    samples.forEach((s, i) => {
      const x = toX(s.ell);
      const y = toY(getVal(s));
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // For BB, overlay primordial tensor vs lensing components
    if (ch === 'bb') {
      ctx.strokeStyle = palette.amber;
      ctx.setLineDash([5, 4]);
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      samples.forEach((s, i) => {
        const x = toX(s.ell);
        const y = toY(s.d_bb_lensing_uk2);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Overlay uploaded user CMB data points with error bars
    if (uploaded) {
      ctx.strokeStyle = palette.upload;
      ctx.fillStyle = palette.upload;
      ctx.lineWidth = 1.4;
      for (let i = 0; i < uploaded.xs.length; i++) {
        const x = toX(uploaded.xs[i]);
        const y = toY(uploaded.ys[i]);
        const yHi = toY(uploaded.ys[i] + uploaded.errs[i]);
        const yLo = toY(uploaded.ys[i] - uploaded.errs[i]);
        ctx.beginPath();
        ctx.moveTo(x, yLo);
        ctx.lineTo(x, yHi);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(x, y, 3, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Labels (zero raw LaTeX)
    ctx.fillStyle = palette.text;
    ctx.font = `11px ${UI_MONO}`;
    ctx.textAlign = 'center';
    for (const tick of [2, 10, 50, 200, 500, 1000, 2500]) {
      if (tick > samples[samples.length - 1].ell) continue;
      const x = toX(tick);
      ctx.fillText(String(tick), x, pad.top + plotH + 16);
    }
    ctx.fillText('Multipole \u2113 (log scale)', pad.left + plotW / 2, height - 8);

    ctx.textAlign = 'right';
    for (let i = 0; i <= 4; i++) {
      const yVal = yMax - ((yMax - yMin) * i) / 4;
      const y = pad.top + (plotH * i) / 4 + 4;
      const lbl = useLogY ? `1e${safeFixed(yVal, 1)}` : safeFixed(yVal, yMax < 10 ? 2 : 0);
      ctx.fillText(lbl, pad.left - 8, y);
    }

    // Rotated Y-axis title
    ctx.save();
    ctx.translate(15, pad.top + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.fillStyle = palette.text;
    ctx.font = `11px ${UI_SANS}`;
    ctx.fillText(
      ch === 'phiphi' ? '10\u2077 [L(L+1)]\u00b2 C(L) / 2\u03c0' : 'D(\u2113) (\u03bcK\u00b2)',
      0,
      0,
    );
    ctx.restore();

    const titleMap: Record<CmbChannelId, string> = {
      tt: 'CMB Temperature Spectrum D(\u2113) TT (\u03bcK\u00b2)',
      te: 'CMB Cross-Spectrum D(\u2113) TE (\u03bcK\u00b2)',
      ee: 'CMB E-Mode Polarization D(\u2113) EE (\u03bcK\u00b2)',
      bb: 'CMB B-Mode Polarization D(\u2113) BB (\u03bcK\u00b2) - Total (blue) vs Lensing (amber)',
      phiphi: 'CMB Lensing Potential 10\u2077 [L(L+1)]\u00b2 C_L / 2\u03c0',
    };
    const uploadSuffix = uploaded ? `\u2003User data (${uploaded.xs.length} pts)` : '';
    ctx.textAlign = 'left';
    ctx.fillStyle = palette.title;
    ctx.font = `12px ${UI_SANS}`;
    ctx.fillText(titleMap[ch] + uploadSuffix, pad.left + 4, 18);
  }

  private renderPkCanvas(): void {
    if (!this.root || !this.lastResponse) return;
    const canvas = this.root.querySelector<HTMLCanvasElement>('#camb-pk-canvas');
    const setup = prepareHiDpiCanvas(canvas, {
      minSize: 16,
      minW: 320,
      minH: 240,
      fallbackW: 720,
      fallbackH: 360,
    });
    if (!setup) return;
    const { ctx, w: width, h: height } = setup;
    const palette = this.getCanvasPalette();

    ctx.clearRect(0, 0, width, height);
    const pad = { left: 76, right: 24, top: 28, bottom: 42 };
    const plotW = width - pad.left - pad.right;
    const plotH = height - pad.top - pad.bottom;

    const pts = this.lastResponse.matter_pk;
    if (pts.length < 2) return;

    const uploaded = this.extractUploadedPk();
    const xMin = -4;
    const xMax = 1;

    // Auto-scale log10(P(k)) Y-axis so high-z (e.g. z=3) P(k) < 0.1 never clips below X-axis
    const posP: number[] = [];
    for (const p of pts) {
      if (Number.isFinite(p.p_lin_mpc3_h3) && p.p_lin_mpc3_h3 > 0) posP.push(p.p_lin_mpc3_h3);
      if (Number.isFinite(p.p_nl_mpc3_h3) && p.p_nl_mpc3_h3 > 0) posP.push(p.p_nl_mpc3_h3);
      if (Number.isFinite(p.p_massless_nu_mpc3_h3) && p.p_massless_nu_mpc3_h3 > 0) {
        posP.push(p.p_massless_nu_mpc3_h3);
      }
    }
    if (uploaded) {
      for (const yv of uploaded.ys) {
        if (Number.isFinite(yv) && yv > 0) posP.push(yv);
      }
    }
    const rawMinLog = posP.length ? Math.floor(Math.log10(Math.min(...posP))) : -1;
    const rawMaxLog = posP.length ? Math.ceil(Math.log10(Math.max(...posP))) : 5;
    const yMin = Math.max(-4, Math.min(-1, rawMinLog));
    const yMax = Math.max(yMin + 2, Math.min(6, Math.max(4, rawMaxLog)));
    const ySpan = Math.max(1, yMax - yMin);
    const floorP = 10 ** yMin;

    const toX = (k: number) => pad.left + ((Math.log10(Math.max(1e-4, k)) - xMin) / (xMax - xMin)) * plotW;
    const toY = (p: number) => {
      const logP = Math.min(yMax, Math.max(yMin, Math.log10(Math.max(floorP, p))));
      return pad.top + plotH - ((logP - yMin) / ySpan) * plotH;
    };

    ctx.strokeStyle = palette.grid;
    ctx.lineWidth = 1;
    for (let exp = yMin; exp <= yMax; exp++) {
      const y = pad.top + plotH - ((exp - yMin) / ySpan) * plotH;
      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(pad.left + plotW, y);
      ctx.stroke();
    }

    ctx.strokeStyle = palette.axis;
    ctx.beginPath();
    ctx.moveTo(pad.left, pad.top);
    ctx.lineTo(pad.left, pad.top + plotH);
    ctx.lineTo(pad.left + plotW, pad.top + plotH);
    ctx.stroke();

    // Massless-neutrino linear reference (dashed slate)
    ctx.strokeStyle = palette.dashedRef;
    ctx.setLineDash([4, 4]);
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    pts.forEach((p, i) => {
      const x = toX(p.k_h_mpc);
      const y = toY(p.p_massless_nu_mpc3_h3);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.setLineDash([]);

    // Linear P(k, z)
    ctx.strokeStyle = palette.primary;
    ctx.lineWidth = 2;
    ctx.beginPath();
    pts.forEach((p, i) => {
      const x = toX(p.k_h_mpc);
      const y = toY(p.p_lin_mpc3_h3);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Nonlinear P(k, z)
    ctx.strokeStyle = palette.secondary;
    ctx.lineWidth = 2;
    ctx.beginPath();
    pts.forEach((p, i) => {
      const x = toX(p.k_h_mpc);
      const y = toY(p.p_nl_mpc3_h3);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Overlay uploaded user P(k) points with error bars
    if (uploaded) {
      ctx.strokeStyle = palette.upload;
      ctx.fillStyle = palette.upload;
      ctx.lineWidth = 1.4;
      for (let i = 0; i < uploaded.xs.length; i++) {
        const x = toX(uploaded.xs[i]);
        const y = toY(uploaded.ys[i]);
        const yHi = toY(uploaded.ys[i] + uploaded.errs[i]);
        const yLo = toY(Math.max(floorP, uploaded.ys[i] - uploaded.errs[i]));
        ctx.beginPath();
        ctx.moveTo(x, yLo);
        ctx.lineTo(x, yHi);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(x, y, 3, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.fillStyle = palette.text;
    ctx.font = `11px ${UI_MONO}`;
    ctx.textAlign = 'center';
    for (const exp of [-4, -3, -2, -1, 0, 1]) {
      const x = pad.left + ((exp - xMin) / (xMax - xMin)) * plotW;
      ctx.fillText(`1e${exp}`, x, pad.top + plotH + 16);
    }
    ctx.fillText('Wavenumber k (h Mpc\u207b\u00b9)', pad.left + plotW / 2, height - 8);

    ctx.textAlign = 'right';
    for (let exp = yMin; exp <= yMax; exp++) {
      const y = pad.top + plotH - ((exp - yMin) / ySpan) * plotH + 4;
      ctx.fillText(`1e${exp}`, pad.left - 8, y);
    }

    // Rotated Y-axis title
    ctx.save();
    ctx.translate(15, pad.top + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.fillStyle = palette.text;
    ctx.font = `11px ${UI_SANS}`;
    ctx.fillText('P(k) (h\u207b\u00b3 Mpc\u00b3)', 0, 0);
    ctx.restore();

    const uploadSuffix = uploaded ? `\u2003User data (${uploaded.xs.length} pts)` : '';
    ctx.textAlign = 'left';
    ctx.fillStyle = palette.title;
    ctx.font = `12px ${UI_SANS}`;
    const pkTitle =
      `Matter Power Spectrum P(k, z=${safeFixed(this.params.redshiftPk, 2)}) - Nonlinear (orange), Linear (blue), Massless \u03bd (dashed)` +
      uploadSuffix;
    ctx.fillText(pkTitle, pad.left + 4, 18);
  }

  private renderDerivedTable(): void {
    if (!this.root || !this.lastResponse) return;
    const tbody = this.root.querySelector<HTMLElement>('#camb-derived-tbody');
    if (!tbody) return;
    const d = this.lastResponse.derived;
    const rows: [string, string, string][] = [
      ['BAO Drag-Epoch Sound Horizon', 'r<sub>d</sub>', `${safeFixed(d.r_d_mpc, 3)} Mpc`],
      ['Recombination Sound Horizon', 'r<sub>s</sub>(z<sub>*</sub>)', `${safeFixed(d.r_s_star_mpc, 3)} Mpc`],
      ['Acoustic Angular Scale', '100 &theta;<sub>*</sub>', safeFixed(d.theta_star_100, 5)],
      ['Matter Fluctuation Amplitude (z=0)', '&sigma;<sub>8</sub>(0)', safeFixed(d.sigma_8_z0, 4)],
      ['Matter Fluctuation Amplitude (z)', '&sigma;<sub>8</sub>(z)', safeFixed(d.sigma_8_z, 4)],
      ['Structure Growth Parameter', 'S<sub>8</sub>', safeFixed(d.s_8, 4)],
      ['Total Matter Density', '&Omega;<sub>m</sub>', safeFixed(d.omega_m, 4)],
      ['Dark Energy Density', '&Omega;<sub>DE</sub>', safeFixed(d.omega_lambda, 4)],
      ['Neutrino Mass Fraction', 'f<sub>&nu;</sub>', safeFixed(d.f_nu, 5)],
      ['Max Neutrino P(k) Suppression', '&Delta;P / P', `-${safeFixed(d.max_nu_suppression_pct, 2)} %`],
      ['Matter-Radiation Equality', 'z<sub>eq</sub>', safeFixed(d.z_eq, 1)],
      ['Equality Wavenumber', 'k<sub>eq</sub>', `${safeFixed(d.k_eq_mpc, 5)} Mpc\u207b\u00b9`],
      ['Recombination Redshift', 'z<sub>*</sub>', safeFixed(d.z_star, 2)],
      ['Drag Epoch Redshift', 'z<sub>d</sub>', safeFixed(d.z_drag, 2)],
      ['Angular Diameter Distance to CMB', 'D<sub>A</sub>(z<sub>*</sub>)', `${safeFixed(d.da_star_mpc, 3)} Mpc`],
      ['Cosmic Age', 't<sub>0</sub>', `${safeFixed(d.age_gyr, 3)} Gyr`],
      ['Linear Growth Rate', 'f(z)', safeFixed(d.growth_rate_f_z, 4)],
      ['Primordial Scalar Amplitude', 'A<sub>s</sub>', safeExp(d.a_s, 4)],
      ['First Acoustic Peak Multipole', '\u2113<sub>peak1</sub>', String(d.ell_peak1)],
    ];
    const uploadMetrics = this.computeUploadedMetrics();
    if (uploadMetrics) {
      rows.push(
        [
          `Uploaded ${uploadMetrics.kind.toUpperCase()} Dataset (${uploadMetrics.channel.toUpperCase()})`,
          'N<sub>data</sub>',
          `${uploadMetrics.n_points} pts`,
        ],
        [
          'Uploaded Data Goodness of Fit',
          '&chi;<sup>2</sup> / N',
          `${safeFixed(uploadMetrics.chi2, 2)} (red. ${safeFixed(uploadMetrics.reduced_chi2, 3)})`,
        ],
        [
          'Uploaded Data RMS Fractional Residual',
          'RMS &Delta;/M',
          `${safeFixed(uploadMetrics.rms_frac_residual * 100, 2)} %`,
        ],
      );
    }
    tbody.innerHTML = rows
      .map(
        ([name, symHtml, val]) =>
          `<tr><td>${escapeHtml(name)}</td><td>${symHtml}</td><td>${escapeHtml(val)}</td></tr>`,
      )
      .join('');
  }

  private currentExportText(): string {
    if (!this.lastResponse) return '';
    if (this.activeExportKind === 'python') return this.lastResponse.run_camb_class_py;
    if (this.activeExportKind === 'ini') return this.lastResponse.params_ini;
    return this.lastResponse.bibtex;
  }

  private currentExportFilename(): string {
    if (this.activeExportKind === 'python') return 'run_camb_class.py';
    if (this.activeExportKind === 'ini') return 'params.ini';
    return 'camb_class_citations.bib';
  }

  private renderExportPane(): void {
    if (!this.lastResponse) return;
    const pre = this.root?.querySelector<HTMLElement>('#camb-export-pre');
    if (pre) {
      pre.textContent = this.currentExportText();
    }
  }
}
