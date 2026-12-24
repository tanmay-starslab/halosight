import { triggerBlobDownload } from '../lib/exportUtils';
import { API_BASE } from '../api/client';
import { copyTextToClipboard } from '../lib/kinematics';
import { getCosmologyPresetSpec, settingsStore, type CosmologyPreset } from '../state/settingsStore';
import { buildToolkitUrl } from '../state/workspaceRouter';
import { observeElementResize, prepareHiDpiCanvas } from '../utils/canvasHiDpi';
import { escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';
import { UI_SANS, UI_MONO } from '../utils/typography';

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
import { openPopoutWindow } from '../lib/popoutWindow';
import { engineModeOf } from '../lib/engineProvenanceLine';
export type ColossusMassDef = '200m' | '200c' | 'vir';
export type ColossusHmfModel = 'tinker08' | 'despali16';
export type ColossusConcModel = 'diemer19' | 'dutton14' | 'ishiyama21';
export type ColossusTabId = 'profiles' | 'power' | 'hmf' | 'concentration' | 'lab';

export interface ColossusToolkitParams {
  cosmology_name: string;
  omega_m: number;
  omega_b: number;
  h: number;
  sigma8: number;
  n_s: number;
  redshift: number;
  log10_halo_mass: number;
  gamma_accretion: number;
  mdef: ColossusMassDef;
  hmf_model: ColossusHmfModel;
  conc_model: ColossusConcModel;
  include_bao: boolean;
  grid_points: number;
}

interface ColossusPreset {
  id: string;
  name: string;
  regime: string;
  params: ColossusToolkitParams;
}

interface PowerSpectrumPoint {
  k_h_mpc: number;
  log10_k: number;
  pk_z: number;
  log10_pk_z: number;
  pk_no_wiggle_z: number;
  delta2_k: number;
}

interface HmfPoint {
  log10_mass: number;
  r_lagrangian_mpc_h: number;
  sigma_m: number;
  nu: number;
  dn_dlnm_tinker08: number;
  dn_dlnm_despali16: number;
  log10_dn_dlnm_primary: number;
  n_gt_m_primary: number;
}

interface ConcentrationPoint {
  log10_mass: number;
  nu: number;
  n_eff: number;
  c_diemer19: number;
  c_dutton14: number;
  c_ishiyama21: number;
}

interface ProfilePoint {
  r_over_r200m: number;
  r_kpc_h: number;
  rho_nfw: number;
  rho_einasto: number;
  rho_dk14: number;
  log10_rho_nfw: number;
  log10_rho_einasto: number;
  log10_rho_dk14: number;
  slope_nfw: number;
  slope_einasto: number;
  slope_dk14: number;
}

interface ColossusExternalBridgeStatus {
  native_engine: string;
  native_available: boolean;
  python_version: string | null;
  colossus_available: boolean;
  colossus_version: string | null;
  numpy_available: boolean;
  scipy_available: boolean;
  external_bridge_ready: boolean;
  engine_mode: string;
  env_group?: string | null;
  install_command: string;
}

interface ColossusUpstreamResult {
  ok: boolean;
  engine_mode: EngineProvenanceMode;
  package?: string;
  version?: string;
  summary?: Record<string, number>;
  power_spectrum?: PowerSpectrumPoint[];
  hmf_curve?: HmfPoint[];
  concentration_curve?: ConcentrationPoint[];
  profile_curve?: ProfilePoint[];
  uploaded_results?: Array<Record<string, number>>;
  error?: string;
}

interface ColossusToolkitResponse {
  cosmology_name: string;
  omega_m: number;
  omega_b: number;
  omega_lambda: number;
  h: number;
  sigma8: number;
  n_s: number;
  redshift: number;
  mdef: ColossusMassDef;
  hmf_model: ColossusHmfModel;
  conc_model: ColossusConcModel;
  log10_halo_mass: number;
  gamma_accretion: number;
  growth_factor_d: number;
  growth_rate_f: number;
  omega_m_z: number;
  delta_c_z: number;
  delta_vir_z: number;
  sigma_8_z: number;
  target_sigma_m: number;
  target_nu: number;
  target_c200c: number;
  target_c200m: number;
  target_r200c_kpc_h: number;
  target_r200m_kpc_h: number;
  target_rs_kpc_h: number;
  target_r_sp_kpc_h: number;
  r_sp_over_r200m: number;
  r_steep_over_r200m: number;
  min_dk14_slope: number;
  einasto_alpha: number;
  power_spectrum: PowerSpectrumPoint[];
  hmf_curve: HmfPoint[];
  concentration_curve: ConcentrationPoint[];
  profile_curve: ProfilePoint[];
  run_colossus_py: string;
  bibtex: string;
  presets: ColossusPreset[];
  elapsed_ms: number;
}

export const DEFAULT_COLOSSUS_PARAMS: ColossusToolkitParams = {
  cosmology_name: 'planck18',
  omega_m: 0.3153,
  omega_b: 0.0493,
  h: 0.6736,
  sigma8: 0.8111,
  n_s: 0.9649,
  redshift: 0.0,
  log10_halo_mass: 14.0,
  gamma_accretion: 2.0,
  mdef: '200m',
  hmf_model: 'tinker08',
  conc_model: 'diemer19',
  include_bao: true,
  grid_points: 72,
};

export const SLIDER_DEBOUNCE_MS = 150;

export const COLOSSUS_PRESET_MAP: Readonly<Record<string, ColossusToolkitParams>> = {
  planck18_cluster: { ...DEFAULT_COLOSSUS_PARAMS },
  mw_halo: {
    ...DEFAULT_COLOSSUS_PARAMS,
    cosmology_name: 'planck18',
    log10_halo_mass: 12.1,
    gamma_accretion: 1.2,
    redshift: 0.0,
  },
  high_z_cluster: {
    ...DEFAULT_COLOSSUS_PARAMS,
    cosmology_name: 'planck18',
    log10_halo_mass: 14.8,
    gamma_accretion: 3.2,
    redshift: 0.5,
  },
  wmap9_group: {
    ...DEFAULT_COLOSSUS_PARAMS,
    cosmology_name: 'wmap9',
    omega_m: 0.2865,
    omega_b: 0.04628,
    h: 0.6932,
    sigma8: 0.82,
    n_s: 0.9608,
    redshift: 0.2,
    log10_halo_mass: 13.3,
    gamma_accretion: 1.8,
  },
  bolshoi_highz: {
    ...DEFAULT_COLOSSUS_PARAMS,
    cosmology_name: 'bolshoi',
    omega_m: 0.27,
    omega_b: 0.0469,
    h: 0.7,
    sigma8: 0.82,
    n_s: 0.95,
    redshift: 2.0,
    log10_halo_mass: 13.5,
    gamma_accretion: 3.8,
  },
};

export function formatColossusNumber(value: number | null | undefined, digits = 2): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'N/A';
  return value < 0 ? `\u2212${Math.abs(value).toFixed(digits)}` : value.toFixed(digits);
}

export interface ColossusToolkitModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}

const STYLE_ID = 'colossus-toolkit-modal-styles';

function ensureStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
.colossus-tk-backdrop {
  position: fixed;
  inset: 0;
  z-index: var(--z-modal, 200);
  display: none;
  align-items: center;
  justify-content: center;
  background: var(--modal-scrim, rgba(6, 7, 10, 0.72));
  padding: 18px;
}
.colossus-tk-backdrop.open { display: flex; }
.colossus-tk-backdrop.popout {
  padding: 0;
  background: var(--bg-canvas, #090a0d);
}
.colossus-tk-card {
  width: min(1360px, 96vw);
  height: min(900px, 94vh);
  display: flex;
  flex-direction: column;
  background: var(--bg-surface-solid, #111216);
  color: var(--text-primary, #f4f5f7);
  border: 1px solid var(--border-strong, rgba(255, 255, 255, 0.18));
  border-radius: 14px;
  box-shadow: var(--shadow-modal, 0 28px 72px rgba(0, 0, 0, 0.8));
  overflow: hidden;
  font-family: var(--font-sans, ${UI_SANS});
}
.colossus-tk-backdrop.popout .colossus-tk-card {
  width: 100vw;
  height: var(--vh, 100vh);
  border-radius: 0;
  border: none;
}
.colossus-tk-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 16px;
  border-bottom: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.09));
  background: var(--bg-chrome, rgba(15, 16, 21, 0.96));
  flex-wrap: wrap;
}
.colossus-tk-header-left, .colossus-tk-header-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.colossus-tk-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary, #f4f5f7);
}
.colossus-tk-badge {
  font-family: var(--font-mono, ${UI_MONO});
  font-size: 11px;
  color: var(--accent-text, #f2cf80);
  background: var(--accent-soft, rgba(217, 164, 65, 0.14));
  border: 1px solid var(--accent-border, rgba(217, 164, 65, 0.42));
  padding: 2px 9px;
  border-radius: 999px;
}
.colossus-tk-btn, .colossus-tk-select, .colossus-tk-tab {
  min-height: 24px;
  min-width: 24px;
  font-family: var(--font-sans, ${UI_SANS});
  font-size: 12px;
  color: var(--text-primary, #f4f5f7);
  background: var(--bg-surface-2, rgba(28, 30, 38, 0.85));
  border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.16));
  border-radius: 7px;
  padding: 5px 10px;
  cursor: pointer;
}
.colossus-tk-btn:hover, .colossus-tk-tab:hover {
  border-color: var(--accent-border, rgba(217, 164, 65, 0.55));
}
.colossus-tk-tab[aria-selected="true"] {
  background: var(--accent-soft, rgba(217, 164, 65, 0.18));
  border-color: var(--accent-border, rgba(217, 164, 65, 0.65));
  color: var(--accent-text, #f2cf80);
  font-weight: 600;
}
.colossus-tk-btn:focus-visible,
.colossus-tk-select:focus-visible,
.colossus-tk-tab:focus-visible,
.colossus-tk-range:focus-visible {
  outline: 2px solid var(--accent-border, #e2b56b);
  outline-offset: 2px;
}
.colossus-tk-body {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 286px 1fr;
  overflow: hidden;
}
.colossus-tk-body.colossus-tk-body-lab { grid-template-columns: 1fr; }
.colossus-tk-body.colossus-tk-body-lab .colossus-tk-sidebar,
.colossus-tk-body.colossus-tk-body-lab .colossus-tk-kpis,
.colossus-tk-body.colossus-tk-body-lab .colossus-tk-export-grid,
.colossus-tk-body.colossus-tk-body-lab [data-slot="upstream-uploaded"] { display: none !important; }
@media (max-width: 920px) {
  .colossus-tk-body { grid-template-columns: 1fr; overflow-y: auto; }
}
.colossus-tk-sidebar {
  border-right: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.09));
  padding: 12px 14px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 9px;
  background: var(--bg-surface, rgba(14, 15, 20, 0.94));
}
.colossus-tk-section-title {
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: var(--text-muted, #9299a8);
  margin: 4px 0 0;
}
.colossus-tk-field { display: flex; flex-direction: column; gap: 3px; }
.colossus-tk-field-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  color: var(--text-secondary, #c0c6d2);
}
.colossus-tk-val {
  font-family: var(--font-mono, ${UI_MONO});
  font-size: 11.5px;
  color: var(--text-primary, #f4f5f7);
}
.colossus-tk-range { width: 100%; min-height: 24px; accent-color: var(--gold, #dca843); cursor: pointer; }
.colossus-tk-check {
  display: flex;
  align-items: center;
  min-height: 24px;
  gap: 7px;
  font-size: 12px;
  color: var(--text-secondary, #c0c6d2);
  cursor: pointer;
}
.colossus-tk-main {
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 14px;
  overflow-y: auto;
}
.colossus-tk-kpis {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 8px;
}
@media (max-width: 1100px) {
  .colossus-tk-kpis { grid-template-columns: repeat(3, minmax(0, 1fr)); }
}
.colossus-tk-kpi {
  padding: 7px 9px;
  border-radius: 8px;
  border: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.1));
  background: var(--bg-surface-2, rgba(26, 28, 36, 0.65));
}
.colossus-tk-kpi-label { font-size: 10.5px; color: var(--text-muted, #9299a8); }
.colossus-tk-kpi-value {
  font-family: var(--font-mono, ${UI_MONO});
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary, #f4f5f7);
  margin-top: 2px;
}
.colossus-tk-tablist {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.colossus-tk-plots {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
  min-height: 295px;
}
.colossus-tk-plots.single { grid-template-columns: 1fr; }
@media (max-width: 1000px) {
  .colossus-tk-plots { grid-template-columns: 1fr; }
}
.colossus-tk-plot-box {
  display: flex;
  flex-direction: column;
  border-radius: 10px;
  border: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.1));
  background: var(--bg-surface-2, rgba(26, 28, 36, 0.45));
  overflow: hidden;
}
.colossus-tk-plot-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 10px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary, #c0c6d2);
  border-bottom: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.08));
}
.colossus-tk-canvas { width: 100%; height: 270px; display: block; }
.colossus-tk-export-grid {
  display: grid;
  grid-template-columns: 1.3fr 1fr;
  gap: 10px;
}
@media (max-width: 1000px) {
  .colossus-tk-export-grid { grid-template-columns: 1fr; }
}
.colossus-tk-code-box {
  border-radius: 10px;
  border: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.1));
  background: var(--bg-surface-2, rgba(20, 22, 29, 0.72));
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.colossus-tk-pre {
  margin: 0;
  padding: 10px 12px;
  font-family: var(--font-mono, ${UI_MONO});
  font-size: 11px;
  line-height: 1.45;
  color: var(--text-secondary, #cdd3df);
  max-height: 185px;
  overflow: auto;
  white-space: pre;
}
[data-theme="light"] .colossus-tk-card {
  background: var(--bg-surface-solid, #ffffff);
  color: var(--text-primary, #111318);
  border-color: var(--border-strong, rgba(17, 19, 24, 0.18));
}
[data-theme="light"] .colossus-tk-kpi,
[data-theme="light"] .colossus-tk-plot-box,
[data-theme="light"] .colossus-tk-code-box {
  background: var(--bg-surface-2, #f4f4f0);
  border-color: var(--border-hairline, rgba(17, 19, 24, 0.12));
}
[data-theme="light"] .colossus-tk-pre {
  color: var(--text-primary, #1f2937);
}
@media (prefers-reduced-motion: reduce) {
  .colossus-tk-btn,
  .colossus-tk-select,
  .colossus-tk-tab,
  .colossus-tk-range {
    transition: none;
    animation: none;
  }
}
`;
  document.head.appendChild(style);
}

export class ColossusToolkitModal {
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
  private readonly opts: ColossusToolkitModalOptions;
  private backdrop: HTMLDivElement | null = null;
  private params: ColossusToolkitParams = { ...DEFAULT_COLOSSUS_PARAMS };
  private activeTab: ColossusTabId = 'profiles';
  private labView: LabView | null = null;
  private lastResult: ColossusToolkitResponse | null = null;
  private bridgeStatus: ColossusExternalBridgeStatus | null = null;
  private activeEngineMode: EngineProvenanceMode = 'analytical_preview';
  private upstreamResult: ColossusUpstreamResult | null = null;
  private uploadedDataset: UploadedToolkitDataset | null = null;
  private uploadedHdf5Summary: string | null = null;
  private installBusy = false;
  private abortCtrl: AbortController | null = null;
  private statusAbortCtrl: AbortController | null = null;
  private runDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingPresetId: string | null = null;
  private requestGen = 0;
  private isOpen = false;
  private popoutMode = false;
  private resizeObserver: ResizeObserver | null = null;
  private unsubSettings: (() => void) | null = null;

  constructor(opts: ColossusToolkitModalOptions = {}) {
    this.opts = opts;
    this.el = document.createElement('div');
    this.el.className = 'colossus-tk-backdrop';
    this.el.setAttribute('aria-hidden', 'true');
    this.applyCosmologyPreset(settingsStore.get().cosmologyPreset);
    this.unsubSettings = settingsStore.subscribe((settings, changed) => {
      if (changed.has('cosmologyPreset')) {
        this.applyCosmologyPreset(settings.cosmologyPreset);
        if (this.isOpen) {
          this.syncInputsFromParams();
          void this.runModel();
        }
      }
    });
  }

  private applyCosmologyPreset(preset: CosmologyPreset): void {
    const spec = getCosmologyPresetSpec(preset);
    this.params.cosmology_name = spec.id === 'tng' ? 'planck15' : spec.id;
    this.params.omega_m = spec.omegaM;
    this.params.omega_b = spec.omegaB;
    this.params.h = spec.h;
  }

  public open(opts?: { popout?: boolean; presetId?: string }): void {
    ensureStyles();
    if (!this.backdrop) {
      this.mount();
    }
    if (!this.backdrop) return;
    if (!this.resizeObserver) {
      this.resizeObserver = observeElementResize(
        this.backdrop.querySelector('.colossus-tk-main') ?? this.backdrop,
        () => {
          if (this.isOpen && this.lastResult) this.renderPlots();
        },
      );
    }

    this.popoutMode = Boolean(opts?.popout);
    this.backdrop.classList.toggle('popout', this.popoutMode);
    const popoutBtn = this.backdrop.querySelector<HTMLButtonElement>('[data-action="popout"]');
    if (popoutBtn) popoutBtn.style.display = this.popoutMode ? 'none' : '';
    this.backdrop.classList.add('open');
    this.backdrop.setAttribute('aria-hidden', 'false');
    (this.focusTrap ??= new ModalFocusTrap(this.el, {
      onEscape: () => {
        if (!this.popoutMode) this.close();
      },
    })).activate();
    this.isOpen = true;
    const dialog = this.backdrop.querySelector<HTMLElement>('.colossus-tk-card') ?? this.backdrop;
    if (!dialog.hasAttribute('tabindex')) dialog.setAttribute('tabindex', '-1');
    const firstFocusable = dialog.querySelector<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
    (firstFocusable ?? dialog).focus();
    uisfx.play('popover-open');

    if (opts?.presetId) {
      const applied = this.applyPresetById(opts.presetId);
      this.pendingPresetId = applied ? null : opts.presetId;
    } else {
      this.pendingPresetId = null;
    }

    void this.fetchBridgeStatus();
    void this.runModel();
    this._bindRovingTablists();
    if (this.activeTab === 'lab') {
      this.setActiveTab('lab');
    }
  }

  public isModalOpen(): boolean {
    return this.isOpen;
  }

  public close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    this.focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    this.disposeLabView();
    this.clearDebounceTimer();
    this.abortCtrl?.abort();
    this.abortCtrl = null;
    this.statusAbortCtrl?.abort();
    this.statusAbortCtrl = null;
    if (this.backdrop) {
      this.backdrop.classList.remove('open');
      this.backdrop.setAttribute('aria-hidden', 'true');
    }
    if (this.isOpen) {
      this.isOpen = false;
      if (!opts?.silent) uisfx.play('popover-close');
      this.opts.onClose?.();
    }
  }

  public destroy(): void {
    this._unbindRovingTablists();
    this.focusTrap?.destroy();
    this.disposeLabView();
    this.close();
    this.unsubSettings?.();
    this.unsubSettings = null;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.backdrop?.remove();
    this.backdrop = null;
  }

  private ensureLabViewMounted(): void {
    const host = this.backdrop?.querySelector<HTMLElement>('#colossus-panel-lab');
    if (!host) return;
    if (!this.labView) {
      this.labView = new LabView('colossus', {
        onNotify: this.opts.onNotify,
        onOpenBuiltin: () => this.setActiveTab('profiles'),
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

  private setActiveTab(tab: ColossusTabId): void {
    this.activeTab = tab;
    const tabs = Array.from(this.backdrop?.querySelectorAll<HTMLButtonElement>('[data-tab]') ?? []);
    syncRovingTablistState(tabs, (b) => b.dataset.tab === tab);
    const isLab = tab === 'lab';
    this.backdrop?.querySelector('.colossus-tk-body')?.classList.toggle('colossus-tk-body-lab', isLab);
    const badge = this.backdrop?.querySelector<HTMLElement>('[data-slot="engine"]');
    if (badge) badge.hidden = isLab;
    const plotsPanel = this.backdrop?.querySelector<HTMLElement>('#colossus-panel-plots');
    const labPanel = this.backdrop?.querySelector<HTMLElement>('#colossus-panel-lab');
    if (plotsPanel) {
      plotsPanel.hidden = isLab;
      if (!isLab) {
        plotsPanel.setAttribute('aria-labelledby', `colossus-tab-${tab}`);
      }
    }
    if (labPanel) labPanel.hidden = !isLab;
    if (isLab) {
      this.ensureLabViewMounted();
      return;
    }
    this.renderPlots();
  }

  private mount(): void {
    const backdrop = this.el;
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('aria-labelledby', 'colossus-tk-heading');

    backdrop.innerHTML = `
      <div class="colossus-tk-card">
        <header class="colossus-tk-header">
          <div class="colossus-tk-header-left">
            <span aria-hidden="true">${iconSvg('scatter', 14)}</span>
            <h2 class="colossus-tk-title" id="colossus-tk-heading">COLOSSUS Cosmology, Concentration &amp; Splashback</h2>
            <span class="colossus-tk-badge" data-slot="engine" role="status" aria-live="polite">Analytical Preview</span>
            <span class="colossus-tk-val" data-slot="run-status" role="status" aria-live="polite" style="display:none;color:#f87171;"></span>
            <button type="button" class="colossus-tk-btn" data-cursor="pointer" data-action="install-env" style="display:none;">Install Managed Env (cgm)</button>
            <button type="button" class="colossus-tk-btn" data-cursor="pointer" data-action="run-upstream" style="display:none;">Run Upstream</button>
          </div>
          <div class="colossus-tk-header-right">
            <label for="colossus-preset-select" class="sr-only">Preset</label>
            <select id="colossus-preset-select" class="colossus-tk-select" data-cursor="pointer" aria-label="Cosmology and halo preset" data-ctrl="preset">
              <option value="planck18_cluster">Planck18 Cluster (z=0)</option>
              <option value="mw_halo">Milky Way Halo (z=0)</option>
              <option value="high_z_cluster">Fast-Accreting Cluster (z=0.5)</option>
              <option value="wmap9_group">WMAP9 Galaxy Group (z=0.2)</option>
              <option value="bolshoi_highz">Bolshoi Protocluster (z=2.0)</option>
              <option value="custom" disabled hidden>Custom (Manual)</option>
            </select>
            <button type="button" class="colossus-tk-btn" data-cursor="pointer" data-action="export-py">Export Python</button>
            <button type="button" class="colossus-tk-btn" data-cursor="pointer" data-action="export-json">Export JSON</button>
            <button type="button" class="colossus-tk-btn" data-cursor="pointer" data-action="export-csv">Export CSV</button>
            <button type="button" class="colossus-tk-btn" data-cursor="pointer" data-action="copy-bib">Copy BibTeX</button>
            <button type="button" class="colossus-tk-btn" data-cursor="pointer" data-action="popout" aria-label="Pop out COLOSSUS">Pop Out</button>
            <button type="button" class="colossus-tk-btn" data-cursor="pointer" data-action="close" aria-label="Close COLOSSUS">Close</button>
          </div>
        </header>
        <div class="colossus-tk-body">
          <aside class="colossus-tk-sidebar" aria-label="Cosmology and halo parameters">
            <div class="colossus-tk-section-title">Flat LambdaCDM Cosmology</div>
            ${this.sliderField('omega_m', '\u03a9m', 0.08, 0.95, 0.0001, this.params.omega_m, 4)}
            ${this.sliderField('omega_b', '\u03a9b', 0.005, 0.25, 0.00001, this.params.omega_b, 5)}
            ${this.sliderField('h', 'h (H0 / 100)', 0.45, 0.95, 0.0001, this.params.h, 4)}
            ${this.sliderField('sigma8', '\u03c38', 0.40, 1.30, 0.0001, this.params.sigma8, 4)}
            ${this.sliderField('n_s', 'ns', 0.80, 1.15, 0.0001, this.params.n_s, 4)}
            <label class="colossus-tk-check" data-cursor="pointer" for="colossus-ctrl-bao">
              <input id="colossus-ctrl-bao" type="checkbox" data-cursor="pointer" data-ctrl="include_bao" ${this.params.include_bao ? 'checked' : ''} />
              Include Eisenstein &amp; Hu (1998) BAO wiggles
            </label>

            <div class="colossus-tk-section-title">Halo &amp; Splashback</div>
            ${this.sliderField('redshift', 'Redshift z', 0.0, 10.0, 0.05, this.params.redshift, 2)}
            ${this.sliderField('log10_halo_mass', 'log\u2081\u2080(M / h\u207b\u00b9 M\u2609)', 9.0, 15.8, 0.05, this.params.log10_halo_mass, 2)}
            ${this.sliderField('gamma_accretion', 'Accretion rate \u0393', 0.1, 6.0, 0.1, this.params.gamma_accretion, 2)}
            ${this.sliderField('grid_points', 'Grid points', 24, 160, 4, this.params.grid_points, 0)}

            <div class="colossus-tk-field">
              <label class="colossus-tk-field-row" for="colossus-ctrl-mdef">Mass definition</label>
              <select id="colossus-ctrl-mdef" class="colossus-tk-select" data-cursor="pointer" data-ctrl="mdef">
                <option value="200m">200m (mean matter)</option>
                <option value="200c">200c (critical)</option>
                <option value="vir">vir (Bryan &amp; Norman 1998)</option>
              </select>
            </div>
            <div class="colossus-tk-field">
              <label class="colossus-tk-field-row" for="colossus-ctrl-hmf">Halo Mass Function</label>
              <select id="colossus-ctrl-hmf" class="colossus-tk-select" data-cursor="pointer" data-ctrl="hmf_model">
                <option value="tinker08">Tinker et al. (2008)</option>
                <option value="despali16">Despali et al. (2016)</option>
              </select>
            </div>
            <div class="colossus-tk-field">
              <label class="colossus-tk-field-row" for="colossus-ctrl-conc">Concentration c(M, z)</label>
              <select id="colossus-ctrl-conc" class="colossus-tk-select" data-cursor="pointer" data-ctrl="conc_model">
                <option value="diemer19">Diemer &amp; Joyce (2019)</option>
                <option value="dutton14">Dutton &amp; Maccio (2014)</option>
                <option value="ishiyama21">Ishiyama et al. (2021)</option>
              </select>
            </div>

            <div class="colossus-tk-section-title">User Halo / Profile Data</div>
            <div class="colossus-tk-field">
              <input id="colossus-upload-input" type="file" accept="${TOOLKIT_UPLOAD_ACCEPT}" data-ctrl="upload-file" style="display:none;" />
              <div style="display:flex;gap:6px;">
                <button type="button" class="colossus-tk-btn" data-cursor="pointer" data-action="upload-file" style="flex:1;">Upload CSV / FITS / JSON</button>
                <button type="button" class="colossus-tk-btn" data-cursor="pointer" data-action="clear-upload" style="display:none;">Clear</button>
              </div>
              <div class="colossus-tk-val" data-slot="upload-status" style="font-size:11px;color:var(--text-muted, #9299a8);white-space:normal;">No user dataset loaded</div>
            </div>
          </aside>

          <main class="colossus-tk-main">
            <section class="colossus-tk-kpis" aria-label="Derived cosmological and halo metrics" data-slot="kpis"></section>

            <div class="colossus-tk-tablist" role="tablist" aria-label="COLOSSUS analysis views">
              <button type="button" role="tab" tabindex="0" class="colossus-tk-tab" data-cursor="pointer" id="colossus-tab-profiles" aria-controls="colossus-panel-plots" aria-selected="true" data-tab="profiles">Density Profiles &amp; Splashback</button>
              <button type="button" role="tab" tabindex="-1" class="colossus-tk-tab" data-cursor="pointer" id="colossus-tab-power" aria-controls="colossus-panel-plots" aria-selected="false" data-tab="power">Power Spectrum P(k) &amp; \u03c3(R)</button>
              <button type="button" role="tab" tabindex="-1" class="colossus-tk-tab" data-cursor="pointer" id="colossus-tab-hmf" aria-controls="colossus-panel-plots" aria-selected="false" data-tab="hmf">Halo Mass Function</button>
              <button type="button" role="tab" tabindex="-1" class="colossus-tk-tab" data-cursor="pointer" id="colossus-tab-concentration" aria-controls="colossus-panel-plots" aria-selected="false" data-tab="concentration">Concentration c(M, z)</button>
              <button type="button" role="tab" tabindex="-1" class="colossus-tk-tab" data-cursor="pointer" id="colossus-tab-lab" aria-controls="colossus-panel-lab" aria-selected="false" data-tab="lab" data-tooltip="Runs colossus itself on your halo catalog">Your data</button>
            </div>

            <section id="colossus-panel-lab" role="tabpanel" aria-labelledby="colossus-tab-lab" data-slot="lab-panel" hidden></section>

            <section id="colossus-panel-plots" role="tabpanel" aria-labelledby="colossus-tab-profiles" class="colossus-tk-plots" data-slot="plots">
              <div class="colossus-tk-plot-box">
                <div class="colossus-tk-plot-head" data-slot="plot-left-title">Halo Density Profiles (NFW, Einasto, DK14)</div>
                <canvas role="img" class="colossus-tk-canvas" data-cursor="crosshair" data-canvas="left" width="520" height="270" aria-label="Colossus left plot"></canvas>
              </div>
              <div class="colossus-tk-plot-box" data-slot="plot-right-box">
                <div class="colossus-tk-plot-head" data-slot="plot-right-title">Logarithmic Slope d ln \u03c1 / d ln r</div>
                <canvas role="img" class="colossus-tk-canvas" data-cursor="crosshair" data-canvas="right" width="520" height="270" aria-label="Colossus right plot"></canvas>
              </div>
            </section>

            <section class="colossus-tk-code-box" data-slot="upstream-uploaded" aria-label="Upstream COLOSSUS evaluation of uploaded catalog" style="display:none;"></section>

            <section class="colossus-tk-export-grid" aria-label="Reproducible script and citations">
              <div class="colossus-tk-code-box">
                <div class="colossus-tk-plot-head">
                  <span>run_colossus.py (Synced GUI Parameters)</span>
                  <button type="button" class="colossus-tk-btn" data-cursor="pointer" data-action="copy-py">Copy Script</button>
                </div>
                <pre class="colossus-tk-pre" data-slot="py-code"></pre>
              </div>
              <div class="colossus-tk-code-box">
                <div class="colossus-tk-plot-head">
                  <span>BibTeX Citations (Diemer 2018+)</span>
                  <button type="button" class="colossus-tk-btn" data-cursor="pointer" data-action="copy-bib-inline">Copy BibTeX</button>
                </div>
                <pre class="colossus-tk-pre" data-slot="bibtex"></pre>
              </div>
            </section>
          </main>
        </div>
      </div>
    `;

    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop && !this.popoutMode) this.close();
    });

    this.bindEvents(backdrop);
    document.body.appendChild(backdrop);
    this.backdrop = backdrop;
    this.renderColdSkeletons();
  }

  private sliderField(
    key: keyof ColossusToolkitParams,
    label: string,
    min: number,
    max: number,
    step: number,
    value: number,
    digits: number,
  ): string {
    const id = `colossus-ctrl-${key}`;
    return `
      <div class="colossus-tk-field">
        <div class="colossus-tk-field-row">
          <label for="${id}">${label}</label>
          <span class="colossus-tk-val" data-val="${key}">${formatColossusNumber(value, digits)}</span>
        </div>
        <input id="${id}" class="colossus-tk-range" data-cursor="pointer" type="range" min="${min}" max="${max}" step="${step}" value="${value}" data-ctrl="${key}" data-digits="${digits}" />
      </div>
    `;
  }

  private bindEvents(root: HTMLDivElement): void {
    const cosmoKeys = new Set<keyof ColossusToolkitParams>(['omega_m', 'omega_b', 'h', 'sigma8', 'n_s']);
    const markCustomCosmology = () => {
      this.params.cosmology_name = 'custom';
      const presetSel = root.querySelector<HTMLSelectElement>('[data-ctrl="preset"]');
      if (presetSel) presetSel.value = 'custom';
    };
    root.querySelectorAll<HTMLInputElement>('input[type="range"][data-ctrl]').forEach((input) => {
      const updateSliderParam = () => {
        const key = input.dataset.ctrl as keyof ColossusToolkitParams;
        const digits = Number(input.dataset.digits ?? '2');
        const val = Number(input.value);
        if (!Number.isFinite(val)) return false;
        (this.params as unknown as Record<string, unknown>)[key] = key === 'grid_points' ? Math.round(val) : val;
        if (cosmoKeys.has(key)) {
          markCustomCosmology();
        }
        const readout = root.querySelector<HTMLElement>(`[data-val="${key}"]`);
        if (readout) readout.textContent = formatColossusNumber(val, digits);
        return true;
      };
      input.addEventListener('input', () => {
        if (!updateSliderParam()) return;
        this.scheduleDebouncedRun();
      });
      input.addEventListener('change', () => {
        if (!updateSliderParam()) return;
        this.clearDebounceTimer();
        void this.runModel();
      });
    });

    const baoCheck = root.querySelector<HTMLInputElement>('[data-ctrl="include_bao"]');
    baoCheck?.addEventListener('change', () => {
      this.params.include_bao = baoCheck.checked;
      markCustomCosmology();
      void this.runModel();
    });

    const bindSelect = (ctrl: 'mdef' | 'hmf_model' | 'conc_model') => {
      const sel = root.querySelector<HTMLSelectElement>(`[data-ctrl="${ctrl}"]`);
      sel?.addEventListener('change', () => {
        (this.params as unknown as Record<string, string>)[ctrl] = sel.value;
        void this.runModel();
      });
    };
    bindSelect('mdef');
    bindSelect('hmf_model');
    bindSelect('conc_model');

    const presetSel = root.querySelector<HTMLSelectElement>('[data-ctrl="preset"]');
    presetSel?.addEventListener('change', () => {
      if (this.applyPresetById(presetSel.value)) {
        this.pendingPresetId = null;
        void this.runModel();
      }
    });

    root.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.tab as ColossusTabId;
        this.setActiveTab(tab);
      });
    });

    root.querySelector('[data-action="close"]')?.addEventListener('click', () => this.close());
    root.querySelector('[data-action="export-py"]')?.addEventListener('click', () => this.downloadPythonScript());
    root.querySelector('[data-action="export-json"]')?.addEventListener('click', () => this.downloadJsonExport());
    root.querySelector('[data-action="export-csv"]')?.addEventListener('click', () => this.downloadCsvExport());
    root.querySelector('[data-action="install-env"]')?.addEventListener('click', () => {
      void this.installManagedEnv();
    });
    root.querySelector('[data-action="run-upstream"]')?.addEventListener('click', () => {
      void this.runUpstreamModel();
    });
    const uploadInput = root.querySelector<HTMLInputElement>('[data-ctrl="upload-file"]');
    root.querySelector('[data-action="upload-file"]')?.addEventListener('click', () => {
      uploadInput?.click();
    });
    uploadInput?.addEventListener('change', () => {
      const file = uploadInput.files?.[0];
      if (file) void this.handleUploadedFile(file);
      uploadInput.value = '';
    });
    root.querySelector('[data-action="clear-upload"]')?.addEventListener('click', () => {
      this.uploadedDataset = null;
      this.uploadedHdf5Summary = null;
      this.syncUploadUi();
      if (this.lastResult) this.renderPlots();
    });
    root.querySelector('[data-action="copy-py"]')?.addEventListener('click', () => {
      if (this.lastResult?.run_colossus_py) {
        void copyTextToClipboard(this.lastResult.run_colossus_py).then((ok) => {
          this.opts.onNotify?.(
            ok ? 'Copied run_colossus.py' : 'Copy unavailable',
            ok ? 'Ready to execute with local colossus package' : 'Clipboard access denied',
          );
        });
      }
    });
    const copyBib = () => {
      if (this.lastResult?.bibtex) {
        void copyTextToClipboard(this.lastResult.bibtex).then((ok) => {
          this.opts.onNotify?.(
            ok ? 'Copied COLOSSUS BibTeX' : 'Copy unavailable',
            ok ? 'Diemer (2018) and model citations' : 'Clipboard access denied',
          );
        });
      }
    };
    root.querySelector('[data-action="copy-bib"]')?.addEventListener('click', copyBib);
    root.querySelector('[data-action="copy-bib-inline"]')?.addEventListener('click', copyBib);
    root.querySelector('[data-action="popout"]')?.addEventListener('click', () => this.openPopout());
  }

  private clearDebounceTimer(): void {
    if (this.runDebounceTimer !== null) {
      clearTimeout(this.runDebounceTimer);
      this.runDebounceTimer = null;
    }
  }

  private scheduleDebouncedRun(): void {
    this.clearDebounceTimer();
    this.runDebounceTimer = setTimeout(() => {
      this.runDebounceTimer = null;
      if (this.isOpen) {
        void this.runModel();
      }
    }, SLIDER_DEBOUNCE_MS);
  }

  private applyPresetById(presetId: string): boolean {
    const serverPreset = this.lastResult?.presets?.find((p) => p.id === presetId)?.params;
    const presetParams = serverPreset ?? COLOSSUS_PRESET_MAP[presetId];
    if (!presetParams) return false;
    this.params = { ...presetParams };
    this.syncInputsFromParams();
    const presetSel = this.backdrop?.querySelector<HTMLSelectElement>('[data-ctrl="preset"]');
    if (presetSel) presetSel.value = presetId;
    return true;
  }

  private syncInputsFromParams(): void {
    if (!this.backdrop) return;
    this.backdrop.querySelectorAll<HTMLInputElement>('input[type="range"][data-ctrl]').forEach((input) => {
      const key = input.dataset.ctrl as keyof ColossusToolkitParams;
      const digits = Number(input.dataset.digits ?? '2');
      const v = this.params[key];
      if (typeof v === 'number' && Number.isFinite(v)) {
        input.value = String(v);
        const readout = this.backdrop?.querySelector<HTMLElement>(`[data-val="${key}"]`);
        if (readout) readout.textContent = formatColossusNumber(v, digits);
      }
    });
    const baoCheck = this.backdrop.querySelector<HTMLInputElement>('[data-ctrl="include_bao"]');
    if (baoCheck) baoCheck.checked = this.params.include_bao;
    (['mdef', 'hmf_model', 'conc_model'] as const).forEach((k) => {
      const sel = this.backdrop?.querySelector<HTMLSelectElement>(`[data-ctrl="${k}"]`);
      if (sel) sel.value = String(this.params[k]);
    });
  }

  private openPopout(): void {
    const rawUrl = buildToolkitUrl('colossus', window.location.href);
    const url = new URL(rawUrl, window.location.href);
    url.searchParams.delete('workflow');
    url.searchParams.delete('step');
    url.searchParams.delete('lab');
    url.searchParams.set('popout', '1');
    const win = openPopoutWindow(url.toString());
    if (win) win.opener = null;
  }

  private downloadPythonScript(): void {
    if (!this.lastResult?.run_colossus_py) return;
    const blob = new Blob([this.lastResult.run_colossus_py], { type: 'text/x-python;charset=utf-8' });
    triggerBlobDownload(blob, 'run_colossus.py');
    this.opts.onNotify?.('Exported run_colossus.py', 'Synced with current cosmology and halo parameters');
  }

  private downloadJsonExport(): void {
    if (!this.lastResult) return;
    const prov = this.currentProvenance();
    exportToolkitJson(
      `colossus_${this.params.cosmology_name}_z${this.params.redshift.toFixed(2)}.json`,
      {
        toolkit: 'colossus',
        engine_mode: prov.mode,
        engine_label: prov.badgeText,
        env_group: this.bridgeStatus?.env_group ?? 'cgm',
        upstream_version: this.bridgeStatus?.colossus_version ?? null,
        uploaded_file: this.uploadedDataset?.filename ?? null,
        uploaded_rows: this.uploadedDataset?.rowCount ?? 0,
      },
      this.params,
      {
        analytical_preview: this.lastResult,
        upstream: this.upstreamResult,
      },
    );
    this.opts.onNotify?.('Exported COLOSSUS JSON', prov.badgeText);
  }

  private downloadCsvExport(): void {
    if (!this.lastResult) return;
    const r = this.lastResult;
    if (this.activeTab === 'power') {
      exportToolkitCsv(
        'colossus_power_spectrum.csv',
        ['k_h_mpc', 'log10_k', 'pk_z', 'pk_no_wiggle_z', 'delta2_k'],
        r.power_spectrum.map((p) => [p.k_h_mpc, p.log10_k, p.pk_z, p.pk_no_wiggle_z, p.delta2_k]),
      );
    } else if (this.activeTab === 'hmf') {
      exportToolkitCsv(
        'colossus_hmf.csv',
        ['log10_mass', 'sigma_m', 'nu', 'dn_dlnm_tinker08', 'dn_dlnm_despali16', 'n_gt_m_primary'],
        r.hmf_curve.map((p) => [
          p.log10_mass,
          p.sigma_m,
          p.nu,
          p.dn_dlnm_tinker08,
          p.dn_dlnm_despali16,
          p.n_gt_m_primary,
        ]),
      );
    } else if (this.activeTab === 'concentration') {
      exportToolkitCsv(
        'colossus_concentration.csv',
        ['log10_mass', 'nu', 'n_eff', 'c_diemer19', 'c_dutton14', 'c_ishiyama21'],
        r.concentration_curve.map((p) => [
          p.log10_mass,
          p.nu,
          p.n_eff,
          p.c_diemer19,
          p.c_dutton14,
          p.c_ishiyama21,
        ]),
      );
    } else {
      exportToolkitCsv(
        'colossus_profiles.csv',
        ['r_over_r200m', 'r_kpc_h', 'rho_nfw', 'rho_einasto', 'rho_dk14', 'slope_nfw', 'slope_einasto', 'slope_dk14'],
        r.profile_curve.map((p) => [
          p.r_over_r200m,
          p.r_kpc_h,
          p.rho_nfw,
          p.rho_einasto,
          p.rho_dk14,
          p.slope_nfw,
          p.slope_einasto,
          p.slope_dk14,
        ]),
      );
    }
    this.opts.onNotify?.('Exported COLOSSUS CSV', `Active tab: ${this.activeTab}`);
  }

  private async handleUploadedFile(file: File): Promise<void> {
    try {
      const lower = file.name.toLowerCase();
      if (lower.endsWith('.hdf5') || lower.endsWith('.h5')) {
        const buf = await file.arrayBuffer();
        const resp = await fetch(
          `${API_BASE}/api/toolkit-upload/inspect?toolkit=colossus&filename=${encodeURIComponent(file.name)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/octet-stream' },
            body: buf,
          },
        );
        if (!resp.ok) {
          let errText = `Upload failed (HTTP ${resp.status})`;
          try {
            const j = (await resp.json()) as { error?: string };
            if (j.error) errText = j.error;
          } catch {
            // keep HTTP status fallback
          }
          throw new Error(errText);
        }
        const inspected = (await resp.json()) as {
          summary: string;
          h5_datasets?: Array<{ path: string; shape: number[]; dtype: string }>;
        };
        const dsCount = inspected.h5_datasets?.length ?? 0;
        this.uploadedDataset = null;
        this.uploadedHdf5Summary = `${inspected.summary}${dsCount > 0 ? ` (${dsCount} datasets)` : ''}`;
        this.syncUploadUi();
        if (this.lastResult) this.renderPlots();
        this.opts.onNotify?.('Inspected HDF5 file', this.uploadedHdf5Summary);
        return;
      }

      const ds = await parseUploadedToolkitFile(file);
      this.uploadedDataset = ds;
      this.uploadedHdf5Summary = null;
      this.syncUploadUi();
      if (this.lastResult) this.renderPlots();
      this.opts.onNotify?.('Loaded user data', ds.summary);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const slot = this.backdrop?.querySelector<HTMLElement>('[data-slot="upload-status"]');
      if (slot) slot.textContent = `Upload error: ${msg}`;
      this.opts.onNotify?.('Upload failed', msg);
    }
  }

  private syncUploadUi(): void {
    const slot = this.backdrop?.querySelector<HTMLElement>('[data-slot="upload-status"]');
    const clearBtn = this.backdrop?.querySelector<HTMLButtonElement>('[data-action="clear-upload"]');
    const hasUpload = Boolean(this.uploadedDataset || this.uploadedHdf5Summary);
    if (slot) {
      slot.textContent = this.uploadedDataset
        ? this.uploadedDataset.summary
        : (this.uploadedHdf5Summary ?? 'No user dataset loaded');
    }
    if (clearBtn) {
      clearBtn.style.display = hasUpload ? 'inline-block' : 'none';
    }
  }

  private currentProvenance() {
    return formatEngineProvenance({
      toolkitName: 'COLOSSUS',
      packageLabel: 'colossus',
      envGroup: this.bridgeStatus?.env_group ?? 'cgm',
      activeMode: this.activeEngineMode,
      upstreamInstalled: Boolean(this.bridgeStatus?.colossus_available),
      upstreamVersion: this.bridgeStatus?.colossus_version ?? this.upstreamResult?.version ?? null,
    });
  }

  private async installManagedEnv(): Promise<void> {
    if (this.installBusy) return;
    this.installBusy = true;
    const btn = this.backdrop?.querySelector<HTMLButtonElement>('[data-action="install-env"]');
    const badge = this.backdrop?.querySelector<HTMLElement>('[data-slot="engine"]');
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
      this.opts.onNotify?.('Managed env installed', `colossus ready in '${envGroup}'`);
      await this.fetchBridgeStatus();
    } else {
      this.opts.onNotify?.('Install failed', res.error ?? 'Unknown error');
      this.renderBridgeBadge();
    }
  }

  private async runUpstreamModel(): Promise<void> {
    const badge = this.backdrop?.querySelector<HTMLElement>('[data-slot="engine"]');
    if (badge) badge.textContent = 'Running upstream colossus...';
    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/colossus/upstream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...this.params,
          uploaded_rows: this.uploadedDataset?.rows.slice(0, 250) ?? [],
        }),
      });
      const data = (await resp.json()) as ColossusUpstreamResult;
      if (resp.ok && data.ok && data.engine_mode === 'upstream') {
        this.upstreamResult = data;
        this.activeEngineMode = 'upstream';
        this.setRunStatus(null);
        if (this.lastResult) {
          const s = data.summary ?? {};
          const numOr = (k: string, cur: number) =>
            typeof s[k] === 'number' && Number.isFinite(s[k]) ? s[k] : cur;
          this.lastResult = {
            ...this.lastResult,
            growth_factor_d: numOr('growth_factor_d', this.lastResult.growth_factor_d),
            growth_rate_f: numOr('growth_rate_f', this.lastResult.growth_rate_f),
            target_nu: numOr('target_nu', this.lastResult.target_nu),
            target_c200c: numOr('target_c200c', numOr('concentration', this.lastResult.target_c200c)),
            target_c200m: numOr('target_c200m', this.lastResult.target_c200m),
            target_r200c_kpc_h: numOr('target_r200c_kpc_h', this.lastResult.target_r200c_kpc_h),
            target_r200m_kpc_h: numOr('target_r200m_kpc_h', this.lastResult.target_r200m_kpc_h),
            target_rs_kpc_h: numOr('target_rs_kpc_h', this.lastResult.target_rs_kpc_h),
            target_r_sp_kpc_h: numOr('target_r_sp_kpc_h', this.lastResult.target_r_sp_kpc_h),
            r_sp_over_r200m: numOr('r_sp_over_r200m', this.lastResult.r_sp_over_r200m),
            r_steep_over_r200m: numOr('r_steep_over_r200m', this.lastResult.r_steep_over_r200m),
            min_dk14_slope: numOr('min_dk14_slope', this.lastResult.min_dk14_slope),
            power_spectrum:
              Array.isArray(data.power_spectrum) && data.power_spectrum.length > 0
                ? data.power_spectrum
                : this.lastResult.power_spectrum,
            hmf_curve:
              Array.isArray(data.hmf_curve) && data.hmf_curve.length > 0
                ? data.hmf_curve
                : this.lastResult.hmf_curve,
            concentration_curve:
              Array.isArray(data.concentration_curve) && data.concentration_curve.length > 0
                ? data.concentration_curve
                : this.lastResult.concentration_curve,
            profile_curve:
              Array.isArray(data.profile_curve) && data.profile_curve.length > 0
                ? data.profile_curve
                : this.lastResult.profile_curve,
          };
          this.renderAll();
        }
        this.renderUpstreamUploadedTable();
        this.renderBridgeBadge();
        this.opts.onNotify?.(
          `Upstream colossus v${data.version ?? ''}`,
          `c=${formatColossusNumber(data.summary?.concentration, 2)}, R_sp/R_200m=${formatColossusNumber(data.summary?.r_sp_over_r200m, 3)} (${(data.summary as { rsp_definition?: string } | undefined)?.rsp_definition ?? 'sp-apr-mn'})`,
        );
      } else {
        this.activeEngineMode = 'analytical_preview';
        this.renderBridgeBadge();
        this.opts.onNotify?.('Upstream unavailable', data.error ?? 'Falling back to Analytical Preview');
      }
    } catch (err) {
      this.activeEngineMode = 'analytical_preview';
      this.renderBridgeBadge();
      this.opts.onNotify?.('Upstream error', err instanceof Error ? err.message : String(err));
    }
  }

  private async fetchBridgeStatus(): Promise<void> {
    this.statusAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.statusAbortCtrl = ctrl;
    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/colossus/status`, {
        signal: ctrl.signal,
      });
      if (!resp.ok || ctrl.signal.aborted || !this.isOpen) return;
      const status = (await resp.json()) as ColossusExternalBridgeStatus;
      if (ctrl.signal.aborted || !this.isOpen) return;
      this.bridgeStatus = status;
      this.renderBridgeBadge();
    } catch {
      // Keep native Rust badge if probe is unavailable or aborted
    } finally {
      if (this.statusAbortCtrl === ctrl) {
        this.statusAbortCtrl = null;
      }
    }
  }

  private renderBridgeBadge(): void {
    const el = this.backdrop?.querySelector<HTMLElement>('[data-slot="engine"]');
    const installBtn = this.backdrop?.querySelector<HTMLButtonElement>('[data-action="install-env"]');
    const upstreamBtn = this.backdrop?.querySelector<HTMLButtonElement>('[data-action="run-upstream"]');
    if (!el) return;
    const prov = this.currentProvenance();
    el.textContent = prov.badgeText;
    el.dataset.tooltip = prov.tooltip;
    if (installBtn) {
      installBtn.style.display = prov.installVisible ? 'inline-block' : 'none';
      installBtn.textContent = prov.installLabel;
    }
    if (upstreamBtn) {
      upstreamBtn.style.display = prov.upstreamInstalled ? 'inline-block' : 'none';
    }
  }

  private setRunStatus(errorMessage: string | null): void {
    const el = this.backdrop?.querySelector<HTMLElement>('[data-slot="run-status"]');
    if (!el) return;
    if (errorMessage) {
      el.textContent = errorMessage;
      el.style.display = 'inline-block';
    } else {
      el.textContent = '';
      el.style.display = 'none';
    }
  }

  private renderUpstreamUploadedTable(): void {
    const host = this.backdrop?.querySelector<HTMLElement>('[data-slot="upstream-uploaded"]');
    if (!host) return;
    const rows = this.upstreamResult?.uploaded_results ?? [];
    if (rows.length === 0) {
      host.innerHTML = '';
      host.style.display = 'none';
      return;
    }
    const bodyRows = rows
      .slice(0, 25)
      .map(
        (row) => `
          <tr>
            <td>${escapeHtml(formatColossusNumber(row.log10_mass, 2))}</td>
            <td>${escapeHtml(formatColossusNumber(row.z, 2))}</td>
            <td>${escapeHtml(formatColossusNumber(row.concentration, 3))}</td>
            <td>${escapeHtml(typeof row.dn_dlnm === 'number' && Number.isFinite(row.dn_dlnm) ? row.dn_dlnm.toExponential(2) : 'N/A')}</td>
            <td>${escapeHtml(formatColossusNumber(row.r_sp_over_r200m, 3))}</td>
          </tr>`,
      )
      .join('');
    host.innerHTML = `
      <div class="colossus-tk-plot-head">
        <span>Upstream COLOSSUS Uploaded Catalog Evaluation (${rows.length} rows)</span>
      </div>
      <div style="overflow:auto;max-height:160px;padding:6px 10px;">
        <table style="width:100%;border-collapse:collapse;font-family:var(--font-mono, ${UI_MONO});font-size:11px;">
          <thead>
            <tr style="text-align:left;color:var(--text-muted, #9299a8);border-bottom:1px solid var(--border-hairline, rgba(255,255,255,0.1));">
              <th>log10 M</th><th>z</th><th>c(M, z)</th><th>dn/dlnM</th><th>Rsp / R200m</th>
            </tr>
          </thead>
          <tbody>${bodyRows}</tbody>
        </table>
      </div>
    `;
    host.style.display = 'flex';
  }

  private renderColdSkeletons(): void {
    if (!this.backdrop) return;
    const kpiHost = this.backdrop.querySelector<HTMLElement>('[data-slot="kpis"]');
    if (kpiHost) {
      kpiHost.innerHTML = `<div style="grid-column: 1 / -1;">${renderSkeletonCardStack({
        label: 'Loading COLOSSUS cosmology and splashback KPIs',
        cards: [
          { titleWidth: 42, lineWidths: [80, 62], compact: true },
          { titleWidth: 36, lineWidths: [74, 58], compact: true },
        ],
      })}</div>`;
    }
    const pyEl = this.backdrop.querySelector<HTMLElement>('[data-slot="py-code"]');
    if (pyEl) {
      pyEl.innerHTML = renderSkeletonLines({
        label: 'Loading COLOSSUS Python script',
        widths: [58, 86, 74, 64],
        includeTitle: true,
        compact: true,
      });
    }
    const bibEl = this.backdrop.querySelector<HTMLElement>('[data-slot="bibtex"]');
    if (bibEl) {
      bibEl.innerHTML = renderSkeletonLines({
        label: 'Loading COLOSSUS BibTeX citations',
        widths: [52, 82, 68],
        includeTitle: true,
        compact: true,
      });
    }
  }

  private clearColdSkeletons(): void {
    if (!this.backdrop) return;
    const kpiHost = this.backdrop.querySelector<HTMLElement>('[data-slot="kpis"]');
    if (kpiHost) {
      const labels = [
        'Growth D(z) / f(z)',
        'Peak Height \u03bd(M, z)',
        'c200c / c200m',
        'R200m (h\u207b\u00b9 kpc)',
        'Splashback Rsp / R200m',
        'Steepest DK14 Slope',
      ];
      kpiHost.innerHTML = labels
        .map(
          (label) => `
            <div class="colossus-tk-kpi">
              <div class="colossus-tk-kpi-label">${escapeHtml(label)}</div>
              <div class="colossus-tk-kpi-value">&mdash;</div>
            </div>`,
        )
        .join('');
    }
    const pyEl = this.backdrop.querySelector<HTMLElement>('[data-slot="py-code"]');
    if (pyEl) pyEl.textContent = 'COLOSSUS Python script unavailable.';
    const bibEl = this.backdrop.querySelector<HTMLElement>('[data-slot="bibtex"]');
    if (bibEl) bibEl.textContent = 'COLOSSUS BibTeX citations unavailable.';
  }

  private async runModel(): Promise<void> {
    this.clearDebounceTimer();
    this.abortCtrl?.abort();
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;
    const gen = ++this.requestGen;

    if (!this.lastResult) {
      this.renderColdSkeletons();
    }

    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/colossus/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(this.params),
        signal: ctrl.signal,
      });
      if (!resp.ok) {
        if (gen !== this.requestGen) return;
        let msg = `Server returned HTTP ${resp.status}`;
        try {
          const errBody = (await resp.json()) as { error?: string };
          if (errBody.error) msg = errBody.error;
        } catch {
          // non-JSON body
        }
        this.setRunStatus(msg);
        if (!this.lastResult) {
          this.clearColdSkeletons();
        }
        this.opts.onNotify?.('COLOSSUS run failed', msg);
        return;
      }
      const data = (await resp.json()) as ColossusToolkitResponse;
      if (gen !== this.requestGen) return;
      this.setRunStatus(null);
      this.lastResult = data;
      this.upstreamResult = null;
      this.activeEngineMode = engineModeOf(data);
      this.renderBridgeBadge();
      this.renderUpstreamUploadedTable();
      if (this.pendingPresetId) {
        const pending = this.pendingPresetId;
        this.pendingPresetId = null;
        if (this.applyPresetById(pending)) {
          void this.runModel();
          return;
        }
      }
      this.renderAll();
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') return;
      if (gen !== this.requestGen) return;
      const msg = err instanceof Error ? err.message : String(err);
      this.setRunStatus(msg);
      if (!this.lastResult) {
        this.clearColdSkeletons();
      }
      this.opts.onNotify?.('COLOSSUS run failed', msg);
    }
  }

  private renderAll(): void {
    if (!this.backdrop || !this.lastResult) return;
    const r = this.lastResult;

    const kpiHost = this.backdrop.querySelector<HTMLElement>('[data-slot="kpis"]');
    if (kpiHost) {
      const cards: Array<[string, string]> = [
        ['Growth D(z) / f(z)', `${formatColossusNumber(r.growth_factor_d, 3)} / ${formatColossusNumber(r.growth_rate_f, 3)}`],
        ['Peak Height \u03bd(M, z)', formatColossusNumber(r.target_nu, 2)],
        ['c200c / c200m', `${formatColossusNumber(r.target_c200c, 2)} / ${formatColossusNumber(r.target_c200m, 2)}`],
        ['R200m (h\u207b\u00b9 kpc)', formatColossusNumber(r.target_r200m_kpc_h, 0)],
        ['Splashback Rsp / R200m', formatColossusNumber(r.r_sp_over_r200m, 3)],
        ['Steepest DK14 Slope', formatColossusNumber(r.min_dk14_slope, 2)],
      ];
      kpiHost.innerHTML = cards
        .map(
          ([label, val]) => `
            <div class="colossus-tk-kpi">
              <div class="colossus-tk-kpi-label">${escapeHtml(label)}</div>
              <div class="colossus-tk-kpi-value">${escapeHtml(val)}</div>
            </div>`,
        )
        .join('');
    }

    const pyEl = this.backdrop.querySelector<HTMLElement>('[data-slot="py-code"]');
    if (pyEl) pyEl.textContent = r.run_colossus_py;

    const bibEl = this.backdrop.querySelector<HTMLElement>('[data-slot="bibtex"]');
    if (bibEl) bibEl.textContent = r.bibtex;

    this.renderPlots();
  }

  private extractTabOverlay(
    xCandidates: readonly string[],
    yCandidates: readonly string[],
    xTransform: (colLower: string, v: number) => number,
    yTransform: (colLower: string, v: number) => number,
  ): { yCol: string; xs: number[]; ys: number[] } | null {
    if (!this.uploadedDataset) return null;
    const xCol = findMatchingColumn(this.uploadedDataset, xCandidates);
    const yCol = findMatchingColumn(this.uploadedDataset, yCandidates);
    if (!xCol || !yCol || xCol === yCol) return null;
    const xLow = xCol.trim().toLowerCase();
    const yLow = yCol.trim().toLowerCase();
    const xs: number[] = [];
    const ys: number[] = [];
    for (const row of this.uploadedDataset.rows) {
      const rx = row[xCol];
      const ry = row[yCol];
      if (typeof rx === 'number' && Number.isFinite(rx) && typeof ry === 'number' && Number.isFinite(ry)) {
        const tx = xTransform(xLow, rx);
        const ty = yTransform(yLow, ry);
        if (Number.isFinite(tx) && Number.isFinite(ty)) {
          xs.push(tx);
          ys.push(ty);
        }
      }
    }
    return xs.length > 0 ? { yCol, xs, ys } : null;
  }

  private renderPlots(): void {
    if (!this.backdrop || !this.lastResult || this.activeTab === 'lab') return;
    const r = this.lastResult;
    const plotsHost = this.backdrop.querySelector<HTMLElement>('[data-slot="plots"]');
    const rightBox = this.backdrop.querySelector<HTMLElement>('[data-slot="plot-right-box"]');
    const leftTitle = this.backdrop.querySelector<HTMLElement>('[data-slot="plot-left-title"]');
    const rightTitle = this.backdrop.querySelector<HTMLElement>('[data-slot="plot-right-title"]');
    const leftCanvas = this.backdrop.querySelector<HTMLCanvasElement>('canvas[data-canvas="left"]');
    const rightCanvas = this.backdrop.querySelector<HTMLCanvasElement>('canvas[data-canvas="right"]');
    if (!leftCanvas || !rightCanvas || !plotsHost || !rightBox || !leftTitle || !rightTitle) return;

    const single = this.activeTab === 'concentration';
    plotsHost.classList.toggle('single', single);
    rightBox.style.display = single ? 'none' : 'flex';

    const logIfLinear = (colLower: string, v: number) => {
      if (colLower.startsWith('log')) return v;
      return v > 0 ? Math.log10(v) : Number.NaN;
    };
    const logMassTransform = (colLower: string, v: number) => {
      if (colLower.startsWith('log')) return v;
      if (v > 30) return Math.log10(v);
      return v;
    };

    if (this.activeTab === 'profiles') {
      leftTitle.textContent = 'Halo Density Profiles (NFW, Einasto, DK14)';
      rightTitle.textContent = 'Logarithmic Slope d ln \u03c1 / d ln r (Splashback Caustic)';
      const xs = r.profile_curve.map((p) => Math.log10(Math.max(p.r_over_r200m, 1e-4)));
      const uploadedPairs = this.extractTabOverlay(
        ['log10_r_over_r200m', 'log10_r', 'log_r', 'r_over_r200m', 'r_kpc_h', 'r_kpc'],
        ['log10_rho', 'log10_rho_dk14', 'log10_rho_nfw', 'log_rho', 'rho_dk14', 'rho_nfw', 'rho'],
        (colLower, v) => {
          if (colLower.startsWith('log')) return v;
          if (colLower.startsWith('r_kpc')) {
            return v > 0 && r.target_r200m_kpc_h > 0 ? Math.log10(v / r.target_r200m_kpc_h) : Number.NaN;
          }
          return v > 0 ? Math.log10(v) : Number.NaN;
        },
        logIfLinear,
      );
      this.drawMultiLine(leftCanvas, {
        xLabel: 'log\u2081\u2080(r / R200m)',
        yLabel: 'log\u2081\u2080 \u03c1 [h\u00b2 M\u2609 kpc\u207b\u00b3]',
        series: [
          { label: 'DK14', color: '#f2b84b', xs, ys: r.profile_curve.map((p) => p.log10_rho_dk14) },
          { label: 'Einasto', color: '#58c4dd', xs, ys: r.profile_curve.map((p) => p.log10_rho_einasto) },
          { label: 'NFW', color: '#a78bfa', xs, ys: r.profile_curve.map((p) => p.log10_rho_nfw) },
          ...(uploadedPairs
            ? [{ label: `User (${uploadedPairs.yCol})`, color: '#34d399', xs: uploadedPairs.xs, ys: uploadedPairs.ys, scatter: true }]
            : []),
        ],
        vLines: [
          { x: 0, label: 'R200m', color: 'rgba(255,255,255,0.4)' },
          { x: Math.log10(Math.max(r.r_sp_over_r200m, 0.05)), label: 'Rsp', color: '#f87171' },
        ],
      });
      this.drawMultiLine(rightCanvas, {
        xLabel: 'log\u2081\u2080(r / R200m)',
        yLabel: 'd ln \u03c1 / d ln r',
        series: [
          { label: 'DK14', color: '#f2b84b', xs, ys: r.profile_curve.map((p) => p.slope_dk14) },
          { label: 'Einasto', color: '#58c4dd', xs, ys: r.profile_curve.map((p) => p.slope_einasto) },
          { label: 'NFW', color: '#a78bfa', xs, ys: r.profile_curve.map((p) => p.slope_nfw) },
        ],
        vLines: [
          { x: Math.log10(Math.max(r.r_sp_over_r200m, 0.05)), label: 'Rsp', color: '#f87171' },
        ],
      });
    } else if (this.activeTab === 'power') {
      leftTitle.textContent = 'Linear Matter Power Spectrum P(k, z)';
      rightTitle.textContent = 'RMS Variance \u03c3(M, z) & Peak Height \u03bd(M, z)';
      const ks = r.power_spectrum.map((p) => p.log10_k);
      const uploadedPk = this.extractTabOverlay(
        ['log10_k', 'log_k', 'k_h_mpc', 'k'],
        ['log10_pk', 'log10_pk_z', 'log_pk', 'pk_z', 'pk', 'p_k'],
        logIfLinear,
        logIfLinear,
      );
      this.drawMultiLine(leftCanvas, {
        xLabel: 'log\u2081\u2080(k / h Mpc\u207b\u00b9)',
        yLabel: 'log\u2081\u2080 P(k, z)',
        series: [
          { label: 'EH98 BAO', color: '#f2b84b', xs: ks, ys: r.power_spectrum.map((p) => p.log10_pk_z) },
          {
            label: 'No-Wiggle',
            color: '#58c4dd',
            xs: ks,
            ys: r.power_spectrum.map((p) => Math.log10(Math.max(p.pk_no_wiggle_z, 1e-30))),
          },
          ...(uploadedPk
            ? [{ label: `User (${uploadedPk.yCol})`, color: '#34d399', xs: uploadedPk.xs, ys: uploadedPk.ys, scatter: true }]
            : []),
        ],
      });
      const ms = r.hmf_curve.map((p) => p.log10_mass);
      this.drawMultiLine(rightCanvas, {
        xLabel: 'log\u2081\u2080(M / h\u207b\u00b9 M\u2609)',
        yLabel: '\u03c3(M, z) and \u03bd(M, z)',
        series: [
          { label: '\u03bd(M, z)', color: '#f2b84b', xs: ms, ys: r.hmf_curve.map((p) => p.nu) },
          { label: '\u03c3(M, z)', color: '#58c4dd', xs: ms, ys: r.hmf_curve.map((p) => p.sigma_m) },
        ],
        vLines: [{ x: r.log10_halo_mass, label: 'Target M', color: '#f87171' }],
      });
    } else if (this.activeTab === 'hmf') {
      leftTitle.textContent = 'Halo Mass Function dn / d ln M';
      rightTitle.textContent = 'Cumulative Halo Abundance n(>M)';
      const ms = r.hmf_curve.map((p) => p.log10_mass);
      const uploadedHmf = this.extractTabOverlay(
        ['log10_mass', 'log_m', 'logm', 'log10_m200m', 'log10_m200c', 'm_halo', 'mass'],
        ['log10_dn_dlnm', 'log_dn_dlnm', 'dn_dlnm', 'dndlnm'],
        logMassTransform,
        logIfLinear,
      );
      const uploadedCdf = this.extractTabOverlay(
        ['log10_mass', 'log_m', 'logm', 'log10_m200m', 'log10_m200c', 'm_halo', 'mass'],
        ['log10_n_gt_m', 'n_gt_m', 'n_gt_m_primary'],
        logMassTransform,
        logIfLinear,
      );
      this.drawMultiLine(leftCanvas, {
        xLabel: 'log\u2081\u2080(M / h\u207b\u00b9 M\u2609)',
        yLabel: 'log\u2081\u2080(dn/d ln M) [h\u00b3 Mpc\u207b\u00b3]',
        series: [
          {
            label: 'Tinker+08',
            color: '#f2b84b',
            xs: ms,
            ys: r.hmf_curve.map((p) => Math.log10(Math.max(p.dn_dlnm_tinker08, 1e-12))),
          },
          {
            label: 'Despali+16',
            color: '#58c4dd',
            xs: ms,
            ys: r.hmf_curve.map((p) => Math.log10(Math.max(p.dn_dlnm_despali16, 1e-12))),
          },
          ...(uploadedHmf
            ? [{ label: `User (${uploadedHmf.yCol})`, color: '#34d399', xs: uploadedHmf.xs, ys: uploadedHmf.ys, scatter: true }]
            : []),
        ],
        vLines: [{ x: r.log10_halo_mass, label: 'Target M', color: '#f87171' }],
      });
      this.drawMultiLine(rightCanvas, {
        xLabel: 'log\u2081\u2080(M / h\u207b\u00b9 M\u2609)',
        yLabel: 'log\u2081\u2080 n(>M) [h\u00b3 Mpc\u207b\u00b3]',
        series: [
          {
            label: 'n(>M)',
            color: '#a78bfa',
            xs: ms,
            ys: r.hmf_curve.map((p) => Math.log10(Math.max(p.n_gt_m_primary, 1e-12))),
          },
          ...(uploadedCdf
            ? [{ label: `User (${uploadedCdf.yCol})`, color: '#34d399', xs: uploadedCdf.xs, ys: uploadedCdf.ys, scatter: true }]
            : []),
        ],
        vLines: [{ x: r.log10_halo_mass, label: 'Target M', color: '#f87171' }],
      });
    } else {
      leftTitle.textContent = 'Concentration-Mass Relation c200c(M, z)';
      const ms = r.concentration_curve.map((p) => p.log10_mass);
      const uploadedConc = this.extractTabOverlay(
        ['log10_mass', 'log_m', 'logm', 'log10_m200m', 'log10_m200c', 'm_halo', 'mass'],
        ['c200c', 'c200m', 'concentration', 'c_diemer19', 'c_dutton14', 'c_ishiyama21'],
        logMassTransform,
        (_colLower, v) => v,
      );
      this.drawMultiLine(leftCanvas, {
        xLabel: 'log\u2081\u2080(M / h\u207b\u00b9 M\u2609)',
        yLabel: 'Concentration c200c',
        series: [
          { label: 'Diemer & Joyce 2019', color: '#f2b84b', xs: ms, ys: r.concentration_curve.map((p) => p.c_diemer19) },
          { label: 'Dutton & Maccio 2014', color: '#58c4dd', xs: ms, ys: r.concentration_curve.map((p) => p.c_dutton14) },
          { label: 'Ishiyama+21', color: '#a78bfa', xs: ms, ys: r.concentration_curve.map((p) => p.c_ishiyama21) },
          ...(uploadedConc
            ? [{ label: `User (${uploadedConc.yCol})`, color: '#34d399', xs: uploadedConc.xs, ys: uploadedConc.ys, scatter: true }]
            : []),
        ],
        vLines: [{ x: r.log10_halo_mass, label: 'Target M', color: '#f87171' }],
      });
    }
  }

  private drawMultiLine(
    canvas: HTMLCanvasElement,
    cfg: {
      xLabel: string;
      yLabel: string;
      series: Array<{ label: string; color: string; xs: number[]; ys: number[]; scatter?: boolean }>;
      vLines?: Array<{ x: number; label: string; color: string }>;
    },
  ): void {
    const setup = prepareHiDpiCanvas(canvas, { minSize: 16 });
    if (!setup) return;
    const { ctx, w, h } = setup;

    ctx.font = `10.5px ${UI_SANS}`;
    const measureTextWidth = (txt: string) =>
      typeof ctx.measureText === 'function' ? ctx.measureText(txt).width : txt.length * 6.5;

    const padLeft = 70;
    const padRight = 16;
    const pw = Math.max(40, w - padLeft - padRight);

    // Pre-wrap legend rows so they never overflow canvas width
    const legendPlacements: Array<{ label: string; color: string; x: number; y: number }> = [];
    let lx = padLeft + 6;
    let legendRow = 0;
    for (const s of cfg.series) {
      const itemW = 14 + measureTextWidth(s.label) + 14;
      if (lx > padLeft + 6 && lx + itemW > padLeft + pw) {
        lx = padLeft + 6;
        legendRow += 1;
      }
      legendPlacements.push({ label: s.label, color: s.color, x: lx, y: 12 + legendRow * 14 });
      lx += itemW;
    }

    const pad = { left: padLeft, right: padRight, top: 10 + (legendRow + 1) * 14, bottom: 36 };
    const ph = Math.max(40, h - pad.top - pad.bottom);

    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#0d0f14';
    ctx.fillRect(0, 0, w, h);

    let xMin = Infinity;
    let xMax = -Infinity;
    let yMin = Infinity;
    let yMax = -Infinity;
    for (const s of cfg.series) {
      for (let i = 0; i < s.xs.length; i++) {
        const x = s.xs[i];
        const y = s.ys[i];
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        if (x < xMin) xMin = x;
        if (x > xMax) xMax = x;
        if (y < yMin) yMin = y;
        if (y > yMax) yMax = y;
      }
    }
    if (!Number.isFinite(xMin) || !Number.isFinite(yMin)) return;
    if (xMax <= xMin) xMax = xMin + 1;
    if (yMax <= yMin) yMax = yMin + 1;
    const yPad = (yMax - yMin) * 0.08;
    yMin -= yPad;
    yMax += yPad;

    const mapX = (x: number) => pad.left + ((x - xMin) / (xMax - xMin)) * pw;
    const mapY = (y: number) => pad.top + ph - ((y - yMin) / (yMax - yMin)) * ph;

    // Grid
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const gx = pad.left + (pw * i) / 4;
      const gy = pad.top + (ph * i) / 4;
      ctx.beginPath();
      ctx.moveTo(gx, pad.top);
      ctx.lineTo(gx, pad.top + ph);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(pad.left, gy);
      ctx.lineTo(pad.left + pw, gy);
      ctx.stroke();
    }

    // Vertical markers (e.g., R200m, Rsp, Target M) with non-overlapping staggered label rows
    if (cfg.vLines) {
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.font = `10px ${UI_MONO}`;
      const placedBoxes: Array<{ x0: number; x1: number; row: number }> = [];
      for (const vl of cfg.vLines) {
        if (vl.x < xMin || vl.x > xMax) continue;
        const px = mapX(vl.x);
        ctx.strokeStyle = vl.color;
        ctx.beginPath();
        ctx.moveTo(px, pad.top);
        ctx.lineTo(px, pad.top + ph);
        ctx.stroke();
        const lw = Math.max(24, measureTextWidth(vl.label));
        const tx = Math.max(pad.left + 2, Math.min(px + 4, pad.left + pw - lw - 4));
        let row = 0;
        while (placedBoxes.some((b) => b.row === row && tx < b.x1 + 6 && tx + lw > b.x0 - 6)) {
          row += 1;
        }
        placedBoxes.push({ x0: tx, x1: tx + lw, row });
        ctx.fillStyle = vl.color;
        ctx.fillText(vl.label, tx, pad.top + 13 + row * 13);
      }
      ctx.restore();
    }

    // Curves and scatter overlays
    for (const s of cfg.series) {
      if (s.scatter) {
        ctx.fillStyle = s.color;
        for (let i = 0; i < s.xs.length; i++) {
          const x = s.xs[i];
          const y = s.ys[i];
          if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
          const px = mapX(x);
          const py = mapY(y);
          ctx.beginPath();
          ctx.arc(px, py, 3.5, 0, Math.PI * 2);
          ctx.fill();
        }
        continue;
      }
      ctx.strokeStyle = s.color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      let started = false;
      for (let i = 0; i < s.xs.length; i++) {
        const x = s.xs[i];
        const y = s.ys[i];
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        const px = mapX(x);
        const py = mapY(y);
        if (!started) {
          ctx.moveTo(px, py);
          started = true;
        } else {
          ctx.lineTo(px, py);
        }
      }
      ctx.stroke();
    }

    // Axes border
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
    ctx.lineWidth = 1;
    ctx.strokeRect(pad.left, pad.top, pw, ph);

    // Tick labels
    ctx.fillStyle = '#9ea6b5';
    ctx.font = `10px ${UI_MONO}`;
    for (let i = 0; i <= 4; i++) {
      const xv = xMin + ((xMax - xMin) * i) / 4;
      const yv = yMax - ((yMax - yMin) * i) / 4;
      ctx.textAlign = 'center';
      ctx.fillText(formatColossusNumber(xv, 1), pad.left + (pw * i) / 4, pad.top + ph + 14);
      ctx.textAlign = 'right';
      ctx.fillText(formatColossusNumber(yv, 1), pad.left - 6, pad.top + (ph * i) / 4 + 4);
    }
    ctx.textAlign = 'left';

    // Axis titles
    ctx.fillStyle = '#d3d8e2';
    ctx.font = `11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText(cfg.xLabel, pad.left + pw * 0.5, h - 6);
    ctx.textAlign = 'left';
    ctx.save();
    ctx.translate(13, pad.top + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.fillText(cfg.yLabel, 0, 0);
    ctx.restore();

    // Wrapped Legend
    ctx.font = `10.5px ${UI_SANS}`;
    for (const item of legendPlacements) {
      ctx.fillStyle = item.color;
      ctx.fillRect(item.x, item.y - 5, 10, 3);
      ctx.fillStyle = '#d3d8e2';
      ctx.fillText(item.label, item.x + 14, item.y);
    }
  }
}
