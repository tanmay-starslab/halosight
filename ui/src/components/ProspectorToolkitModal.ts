import '../styles/prospector-toolkit-modal.css';
import { triggerBlobDownload } from '../lib/exportUtils';
import { API_BASE } from '../api/client';
import { copyTextToClipboard } from '../lib/kinematics';
import { store } from '../state/store';
import { escapeHtml, formatSciUnicode } from '../utils/mathFormat';
import { safeFixed, safeSciThreshold } from '../utils/safeFormat';
import { uisfx } from '../utils/uisfx';
import { UI_SANS, UI_MONO } from '../utils/typography';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { consumeEscapeEvent } from '../lib/modalOverlayGuard';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { LabView } from './LabView';
import { renderSkeletonCardStack } from '../lib/skeletonMarkup';
import {
  TOOLKIT_UPLOAD_WITH_HDF5_ACCEPT,
  exportToolkitCsv,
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
import { setInlineParts } from '../lib/inlineParts';
import { openPopoutWindow } from '../lib/popoutWindow';
import { engineModeOf } from '../lib/engineProvenanceLine';
export type ProspectorSfhModel = 'continuity_leja19' | 'delayed_tau';
export type ProspectorPresetId =
  | 'star_forming_disk'
  | 'quiescent_elliptical'
  | 'dusty_agn_host'
  | 'jwst_highz_burst';
export type ProspectorTabId = 'sed' | 'sfh' | 'script' | 'lab';

interface ProspectorSedPoint {
  rest_wave_um: number;
  obs_wave_um: number;
  total_flux_ujy: number;
  stellar_flux_ujy: number;
  intrinsic_flux_ujy: number;
  nebular_flux_ujy: number;
  dust_ir_flux_ujy: number;
  agn_flux_ujy: number;
}

interface ProspectorPhotometryBand {
  filter_id: string;
  survey: string;
  band_name: string;
  lambda_eff_um: number;
  width_um: number;
  model_flux_ujy: number;
  model_ab_mag: number;
  obs_flux_ujy: number;
  obs_err_ujy: number;
  residual_sigma: number;
  is_observed?: boolean;
}

interface ProspectorSfhBin {
  lookback_start_gyr: number;
  lookback_end_gyr: number;
  lookback_mid_gyr: number;
  sfr_msun_yr: number;
  mass_formed_msun: number;
  mass_fraction: number;
}

interface ProspectorPosteriorParam {
  name: string;
  label: string;
  unit: string;
  best_fit: number;
  p16: number;
  p50: number;
  p84: number;
  sigma: number;
}

interface ProspectorDerivedProperties {
  redshift: number;
  age_universe_gyr: number;
  luminosity_distance_mpc: number;
  log_mass_msun: number;
  sfr_100myr_msun_yr: number;
  log_ssfr_yr_inv: number;
  mass_weighted_age_gyr: number;
  av_mag: number;
  l_bol_lsun: number;
  l_ir_lsun: number;
  l_agn_lsun: number;
  halpha_flux_cgs: number;
  oiii5007_flux_cgs: number;
  chi2: number;
  reduced_chi2: number;
  n_bands: number;
}

interface ProspectorRunConfig {
  preset?: string | null;
  redshift: number;
  log_mass: number;
  logzsol: number;
  sfh_model: ProspectorSfhModel;
  logsfr_ratios: [number, number, number, number];
  tage_gyr: number;
  tau_gyr: number;
  dust2: number;
  dust_index: number;
  dust1_fraction: number;
  fagn: number;
  agn_tau: number;
  add_neb_emission: boolean;
  gas_logu: number;
  gas_logz: number;
  mock_snr: number;
  seed: number;
}

interface ProspectorRunResponse {
  toolkit_id: string;
  engine_mode: string;
  sfh_model: ProspectorSfhModel;
  config: ProspectorRunConfig;
  derived: ProspectorDerivedProperties;
  sed: ProspectorSedPoint[];
  photometry: ProspectorPhotometryBand[];
  sfh_bins: ProspectorSfhBin[];
  posterior: ProspectorPosteriorParam[];
  run_prospector_py: string;
  bibtex: string;
}

interface ProspectorBridgeStatus {
  toolkit_id: string;
  native_engine: string;
  external_available: boolean;
  python_executable: string | null;
  prospect_version: string | null;
  fsps_available: boolean;
  dynesty_available: boolean;
  active_mode: string;
  install_hint: string;
}

export interface ProspectorToolkitModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
  onRunUpstream?: (handoff: {
    redshift: number;
    points: Array<{ label: string; wave_um: number; flux_ujy: number; err_ujy: number }>;
  }) => void;
}


export const PROSPECTOR_PRESETS: Record<
  ProspectorPresetId,
  Omit<ProspectorRunConfig, 'preset'> & { label: string }
> = {
  star_forming_disk: {
    label: 'Star-Forming Disk',
    redshift: 0.15,
    log_mass: 10.4,
    logzsol: -0.15,
    sfh_model: 'continuity_leja19',
    logsfr_ratios: [0.1, 0.05, -0.15, -0.25],
    tage_gyr: 5.0,
    tau_gyr: 1.8,
    dust2: 0.45,
    dust_index: -0.1,
    dust1_fraction: 1.0,
    fagn: 0.04,
    agn_tau: 20,
    add_neb_emission: true,
    gas_logu: -2.5,
    gas_logz: -0.15,
    mock_snr: 18.0,
    seed: 42,
  },
  quiescent_elliptical: {
    label: 'Quiescent Elliptical',
    redshift: 0.3,
    log_mass: 11.15,
    logzsol: 0.12,
    sfh_model: 'continuity_leja19',
    logsfr_ratios: [-1.1, -0.9, -0.7, -0.4],
    tage_gyr: 8.5,
    tau_gyr: 0.6,
    dust2: 0.08,
    dust_index: -0.25,
    dust1_fraction: 0.5,
    fagn: 0.0,
    agn_tau: 20,
    add_neb_emission: false,
    gas_logu: -3.2,
    gas_logz: 0.1,
    mock_snr: 20.0,
    seed: 101,
  },
  dusty_agn_host: {
    label: 'Dusty AGN Host',
    redshift: 0.8,
    log_mass: 10.85,
    logzsol: 0.05,
    sfh_model: 'continuity_leja19',
    logsfr_ratios: [0.25, 0.15, -0.1, -0.2],
    tage_gyr: 4.5,
    tau_gyr: 1.5,
    dust2: 1.35,
    dust_index: -0.2,
    dust1_fraction: 1.0,
    fagn: 0.35,
    agn_tau: 35,
    add_neb_emission: true,
    gas_logu: -2.0,
    gas_logz: 0.05,
    mock_snr: 16.0,
    seed: 202,
  },
  jwst_highz_burst: {
    label: 'JWST High-z Burst',
    redshift: 6.2,
    log_mass: 9.25,
    logzsol: -1.05,
    sfh_model: 'continuity_leja19',
    logsfr_ratios: [0.65, 0.35, 0.15, 0.05],
    tage_gyr: 0.45,
    tau_gyr: 0.25,
    dust2: 0.18,
    dust_index: -0.35,
    dust1_fraction: 1.0,
    fagn: 0.02,
    agn_tau: 15,
    add_neb_emission: true,
    gas_logu: -1.8,
    gas_logz: -0.95,
    mock_snr: 14.0,
    seed: 303,
  },
};

export function formatParamLabelHtml(name: string): string {
  switch (name) {
    case 'log_mass':
      return 'log<sub>10</sub>(M<sub>*</sub> / M<sub>&#9737;</sub>)';
    case 'logzsol':
      return 'log<sub>10</sub>(Z / Z<sub>&#9737;</sub>)';
    case 'dust2':
      return '&tau;<sub>V</sub> (dust2)';
    case 'dust_index':
      return '&delta; (dust index)';
    case 'fagn':
      return 'f<sub>AGN</sub>';
    default:
      return escapeHtml(name);
  }
}

export class ProspectorToolkitModal {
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
  private readonly opts: ProspectorToolkitModalOptions;
  private domInitialized = false;
  private openState = false;
  private popoutMode = false;
  private activeTab: ProspectorTabId = 'sed';
  private labView: LabView | null = null;
  private activePreset: ProspectorPresetId = 'star_forming_disk';
  private loading = false;
  private errorMsg: string | null = null;
  private result: ProspectorRunResponse | null = null;
  private bridgeStatus: ProspectorBridgeStatus | null = null;
  private bridgeProbed = false;
  private sedEnvReady = false;
  private activeEngineMode: EngineProvenanceMode = 'analytical_preview';
  private upstreamResult: UpstreamSedExecutionResult | null = null;
  private uploadedDataset: UploadedToolkitDataset | null = null;
  private uploadedPoints: SedPhotometryInputPoint[] | null = null;
  private installBusy = false;
  private unsubTheme: (() => void) | null = null;
  private runTimer: number | null = null;
  private runAbortController: AbortController | null = null;
  private runRequestGen = 0;
  private resizeObserver: ResizeObserver | null = null;

  private config: ProspectorRunConfig = {
    preset: 'star_forming_disk',
    redshift: 0.15,
    log_mass: 10.4,
    logzsol: -0.15,
    sfh_model: 'continuity_leja19',
    logsfr_ratios: [0.1, 0.05, -0.15, -0.25],
    tage_gyr: 5.0,
    tau_gyr: 1.8,
    dust2: 0.45,
    dust_index: -0.1,
    dust1_fraction: 1.0,
    fagn: 0.04,
    agn_tau: 20.0,
    add_neb_emission: true,
    gas_logu: -2.5,
    gas_logz: -0.15,
    mock_snr: 18.0,
    seed: 42,
  };

  private sedCanvas: HTMLCanvasElement | null = null;
  private sfhCanvas: HTMLCanvasElement | null = null;
  private kpiStripEl: HTMLElement | null = null;
  private posteriorTableEl: HTMLElement | null = null;
  private photometryTableEl: HTMLElement | null = null;
  private scriptPreEl: HTMLElement | null = null;
  private bibtexPreEl: HTMLElement | null = null;
  private statusEl: HTMLElement | null = null;
  private bridgeBadgeEl: HTMLElement | null = null;
  private hoverReadoutEl: HTMLElement | null = null;
  private bridgeAbortController: AbortController | null = null;
  private previouslyFocused: HTMLElement | null = null;
  private readonly handleKeyDown = (e: KeyboardEvent): void => {
    if (!e.defaultPrevented && this.openState && e.key === 'Escape' && !this.popoutMode) {
      consumeEscapeEvent(e);
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      this.close();
    }
  };

  constructor(opts: ProspectorToolkitModalOptions = {}) {
    this.opts = opts;
    this.el = document.createElement('div');
    this.el.className = 'modal-overlay prospector-modal-overlay';
    this.el.hidden = true;
    this.el.setAttribute('role', 'dialog');
    this.el.setAttribute('aria-modal', 'true');
    this.el.setAttribute('aria-hidden', 'true');
    this.el.setAttribute('aria-label', 'Prospector Dual-Engine SED');
    document.body.appendChild(this.el);
  }

  public isOpen(): boolean {
    return this.openState;
  }

  public open(options?: { popout?: boolean; preset?: string | null }): void {
    this.previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.popoutMode = Boolean(options?.popout);
    if (options?.preset && options.preset in PROSPECTOR_PRESETS) {
      this.applyPreset(options.preset as ProspectorPresetId, false);
    }
    this.ensureDom();
    this.el.hidden = false;
    (this.focusTrap ??= new ModalFocusTrap(this.el)).activate();
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    this.el.classList.toggle('toolkit-popout-overlay', this.popoutMode);
    this.openState = true;
    document.addEventListener('keydown', this.handleKeyDown);
    const dialog = this.el.querySelector<HTMLElement>('.prospector-modal-card, .modal-card') ?? this.el;
    if (!dialog.hasAttribute('tabindex')) dialog.setAttribute('tabindex', '-1');
    const firstFocusable = dialog.querySelector<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
    (firstFocusable ?? dialog).focus();
    uisfx.play('popover-open');
    if (!this.bridgeProbed) {
      void this.probeBridgeStatus();
    }
    void this.runModel();
    this._bindRovingTablists();
    if (this.activeTab === 'lab') {
      this.setTab('lab');
    }
  }

  private async probeBridgeStatus(): Promise<void> {
    this.bridgeAbortController?.abort();
    const controller = new AbortController();
    this.bridgeAbortController = controller;
    try {
      const [resp, sedPkg, envReady] = await Promise.all([
        fetch(`${API_BASE}/api/toolkits/prospector/bridge`, {
          signal: controller.signal,
        }),
        probeUpstreamSedPackage('prospect', { signal: controller.signal }),
        isManagedEnvReady('sed', { signal: controller.signal }),
      ]);
      if (controller.signal.aborted || !this.openState) return;
      if (resp.ok) {
        const status = (await resp.json()) as ProspectorBridgeStatus;
        if (controller.signal.aborted || !this.openState) return;
        this.bridgeStatus = status;
      }
      if (sedPkg?.installed && this.bridgeStatus) {
        this.bridgeStatus = {
          ...this.bridgeStatus,
          external_available: true,
          prospect_version: sedPkg.version ?? this.bridgeStatus.prospect_version,
        };
      }
      this.sedEnvReady = envReady || Boolean(sedPkg?.installed);
      this.bridgeProbed = true;
      this.updateBridgeBadge();
    } catch {
      // Non-fatal: keep default analytical preview badge
    } finally {
      if (this.bridgeAbortController === controller) {
        this.bridgeAbortController = null;
      }
    }
  }

  private currentProvenance() {
    const installed = Boolean(this.bridgeStatus?.external_available || this.sedEnvReady);
    return formatEngineProvenance({
      toolkitName: 'Prospector',
      packageLabel: 'prospector',
      envGroup: 'sed',
      activeMode: this.activeEngineMode,
      upstreamInstalled: installed,
      upstreamVersion: this.upstreamResult?.engine_version ?? this.bridgeStatus?.prospect_version ?? null,
    });
  }

  private updateBridgeBadge(): void {
    const prov = this.currentProvenance();
    if (this.bridgeBadgeEl) {
      this.bridgeBadgeEl.textContent = prov.badgeText;
      this.bridgeBadgeEl.dataset.tooltip = prov.isUpstream
        ? prov.tooltip
        : 'HaloSight Analytical Preview (not Prospector/FSPS). Install or run managed sed env for real upstream Prospector.';
    }
    const installBtn = this.el.querySelector<HTMLButtonElement>('.prospector-btn-install-env');
    if (installBtn) {
      installBtn.style.display = prov.installVisible ? 'inline-block' : 'none';
      installBtn.textContent = prov.installLabel;
      installBtn.disabled = this.installBusy;
    }
    const upstreamBtn = this.el.querySelector<HTMLButtonElement>('.prospector-btn-run-upstream');
    if (upstreamBtn) {
      upstreamBtn.style.display = prov.upstreamInstalled ? 'inline-block' : 'none';
    }
  }

  public close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    this.focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    this.disposeLabView();
    if (!this.openState) return;
    this.openState = false;
    this.el.hidden = true;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    document.removeEventListener('keydown', this.handleKeyDown);
    if (this.runTimer !== null) {
      window.clearTimeout(this.runTimer);
      this.runTimer = null;
    }
    this.runRequestGen += 1;
    this.runAbortController?.abort();
    this.runAbortController = null;
    this.bridgeAbortController?.abort();
    this.bridgeAbortController = null;
    this.loading = false;
    if (this.previouslyFocused && document.contains(this.previouslyFocused)) {
      this.previouslyFocused.focus();
    }
    this.previouslyFocused = null;
    uisfx.play('popover-close');
    this.opts.onClose?.();
  }

  public destroy(): void {
    this._unbindRovingTablists();
    this.focusTrap?.destroy();
    this.disposeLabView();
    this.close();
    document.removeEventListener('keydown', this.handleKeyDown);
    this.dispose();
  }

  private ensureLabViewMounted(): void {
    const host = this.el.querySelector<HTMLElement>('#prospector-panel-lab');
    if (!host) return;
    if (!this.labView) {
      this.labView = new LabView('prospector', {
        onNotify: this.opts.onNotify,
        onOpenBuiltin: () => this.setTab('sed'),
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

  private applyPreset(presetId: ProspectorPresetId, triggerRun = true): void {
    const p = PROSPECTOR_PRESETS[presetId];
    if (!p) return;
    this.activePreset = presetId;
    this.config = {
      preset: presetId,
      redshift: p.redshift,
      log_mass: p.log_mass,
      logzsol: p.logzsol,
      sfh_model: p.sfh_model,
      logsfr_ratios: [...p.logsfr_ratios] as [number, number, number, number],
      tage_gyr: p.tage_gyr,
      tau_gyr: p.tau_gyr,
      dust2: p.dust2,
      dust_index: p.dust_index,
      dust1_fraction: p.dust1_fraction,
      fagn: p.fagn,
      agn_tau: p.agn_tau,
      add_neb_emission: p.add_neb_emission,
      gas_logu: p.gas_logu,
      gas_logz: p.gas_logz,
      mock_snr: p.mock_snr,
      seed: p.seed,
    };
    this.syncControlsFromConfig();
    if (triggerRun) {
      void this.runModel();
    }
  }

  private scheduleRun(): void {
    if (this.runTimer !== null) {
      window.clearTimeout(this.runTimer);
    }
    this.runTimer = window.setTimeout(() => {
      this.runTimer = null;
      void this.runModel();
    }, 160);
  }

  private renderColdSkeletons(): void {
    if (this.kpiStripEl) {
      this.kpiStripEl.innerHTML = `<div style="grid-column:1 / -1">${renderSkeletonCardStack({
        label: 'Computing Prospector Bayesian SED diagnostics',
        cards: [{ titleWidth: 42, lineWidths: [74, 56], compact: true }],
      })}</div>`;
    }
    if (this.photometryTableEl) {
      this.photometryTableEl.innerHTML = renderSkeletonCardStack({
        label: 'Synthesizing Prospector broadband photometry table',
        cards: [
          { titleWidth: 46, lineWidths: [86, 72] },
          { titleWidth: 38, lineWidths: [80, 64], compact: true },
        ],
      });
    }
    if (this.posteriorTableEl) {
      this.posteriorTableEl.innerHTML = renderSkeletonCardStack({
        label: 'Computing Prospector Laplace posterior summary',
        cards: [
          { titleWidth: 44, lineWidths: [82, 68] },
          { titleWidth: 36, lineWidths: [76, 60], compact: true },
        ],
      });
    }
  }

  private clearColdSkeletonsOnError(): void {
    if (this.kpiStripEl) this.kpiStripEl.innerHTML = '';
    if (this.photometryTableEl) this.photometryTableEl.innerHTML = '';
    if (this.posteriorTableEl) this.posteriorTableEl.innerHTML = '';
  }

  private async runModel(): Promise<void> {
    this.runAbortController?.abort();
    const controller = new AbortController();
    this.runAbortController = controller;
    const reqGen = ++this.runRequestGen;

    this.loading = true;
    this.errorMsg = null;
    if (!this.result) {
      this.renderColdSkeletons();
    }
    this.updateStatus();

    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/prospector/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          preset: this.config.preset ?? this.activePreset,
          redshift: this.config.redshift,
          log_mass: this.config.log_mass,
          logzsol: this.config.logzsol,
          sfh_model: this.config.sfh_model,
          logsfr_ratios: this.config.logsfr_ratios,
          tage_gyr: this.config.tage_gyr,
          tau_gyr: this.config.tau_gyr,
          dust2: this.config.dust2,
          dust_index: this.config.dust_index,
          dust1_fraction: this.config.dust1_fraction,
          fagn: this.config.fagn,
          agn_tau: this.config.agn_tau,
          add_neb_emission: this.config.add_neb_emission,
          gas_logu: this.config.gas_logu,
          gas_logz: this.config.gas_logz,
          mock_snr: this.config.mock_snr,
          seed: this.config.seed,
        }),
      });
      if (reqGen !== this.runRequestGen || !this.openState) return;
      if (!resp.ok) {
        const text = await resp.text();
        if (reqGen !== this.runRequestGen || !this.openState) return;
        throw new Error(`HTTP ${resp.status}: ${text}`);
      }
      const data = (await resp.json()) as ProspectorRunResponse;
      if (reqGen !== this.runRequestGen || !this.openState) return;
      this.result = data;
      this.activeEngineMode = engineModeOf(data);
      this.updateBridgeBadge();
    } catch (err) {
      if (controller.signal.aborted || reqGen !== this.runRequestGen) return;
      this.errorMsg = err instanceof Error ? err.message : String(err);
      if (!this.result) {
        this.clearColdSkeletonsOnError();
      }
    } finally {
      if (reqGen === this.runRequestGen) {
        this.runAbortController = null;
        this.loading = false;
        this.updateStatus();
        this.renderOutputs();
      }
    }
  }

  private ensureDom(): void {
    if (this.domInitialized) return;
    this.domInitialized = true;
    const overlay = this.el;

    if (typeof document !== 'undefined' && typeof document.getElementById === 'function' && document.head && !document.getElementById('cgs-prospector-responsive-styles')) {
      const style = document.createElement('style');
      style.id = 'cgs-prospector-responsive-styles';
      style.textContent = `
        .prospector-layout.prospector-layout-lab { grid-template-columns: 1fr; }
        .prospector-layout.prospector-layout-lab .prospector-sidebar,
        .prospector-layout.prospector-layout-lab .prospector-kpi-strip { display: none; }
        @media (max-width: 1024px) {
          .prospector-layout { grid-template-columns: 1fr !important; overflow-y: auto; }
          .prospector-sidebar { max-height: 320px; border-right: none !important; border-bottom: 1px solid var(--border-hairline, rgba(148, 163, 184, 0.2)); }
          .prospector-kpi-strip { grid-template-columns: repeat(2, minmax(0, 1fr)) !important; }
        }
      `;
      document.head.appendChild(style);
    }
    overlay.innerHTML = `
      <div class="modal-card prospector-modal-card">
        <div class="modal-header prospector-modal-header">
          <div class="prospector-title-group">
            <h2 class="modal-title">Prospector SED</h2>
            <span class="prospector-subtitle prospector-bridge-badge">Analytical Preview</span>
          </div>
          <div class="prospector-header-actions">
            <button type="button" class="btn-secondary prospector-btn-install-env" data-cursor="pointer" style="display:none;" data-tooltip="Install managed Python uv environment 'sed' with Prospector and FSPS">Install Managed Env (sed)</button>
            <button type="button" class="btn-secondary prospector-btn-run-upstream" data-cursor="pointer" style="display:none;" data-tooltip="Execute real upstream Prospector Bayesian SED inference in the managed sed env">Run Upstream</button>
            ${this.opts.onRunUpstream ? '<button type="button" class="btn-secondary prospector-btn-sed-lab" data-cursor="pointer" data-tooltip="Hand off photometry and redshift to the Upstream SED Workbench">SED Lab</button>' : ''}
            <button type="button" class="btn-secondary prospector-btn-export-csv" data-cursor="pointer" data-tooltip="Download photometry &amp; residuals as CSV">Export CSV</button>
            <button type="button" class="btn-secondary prospector-btn-export-json" data-cursor="pointer" data-tooltip="Download full Prospector SED payload with provenance as JSON">Export JSON</button>
            <button type="button" class="btn-secondary prospector-btn-copy-py" data-cursor="pointer" data-tooltip="Copy canonical run_prospector.py">Copy run_prospector.py</button>
            <button type="button" class="btn-secondary prospector-btn-dl-py" data-cursor="pointer" data-tooltip="Download canonical run_prospector.py">Download .py</button>
            <button type="button" class="btn-secondary prospector-btn-popout" data-cursor="pointer" data-tooltip="Open in full-window tab">Pop Out</button>
            <button type="button" class="modal-close prospector-btn-close" data-cursor="pointer" aria-label="Close Prospector">&times;</button>
          </div>
        </div>

        <div class="prospector-layout">
          <aside class="prospector-sidebar" aria-label="Prospector Model Controls">
            <div class="prospector-control-group">
              <label class="prospector-label" for="prospector-preset">Galaxy Preset</label>
              <select id="prospector-preset" class="prospector-select" data-cursor="pointer">
                <option value="star_forming_disk">Star-Forming Disk</option>
                <option value="quiescent_elliptical">Quiescent Elliptical</option>
                <option value="dusty_agn_host">Dusty AGN Host</option>
                <option value="jwst_highz_burst">JWST High-z Burst</option>
              </select>
            </div>

            <div class="prospector-control-group">
              <label class="prospector-label" for="prospector-sfh">SFH Model</label>
              <select id="prospector-sfh" class="prospector-select" data-cursor="pointer">
                <option value="continuity_leja19">Continuity (Leja+19 5-bin)</option>
                <option value="delayed_tau">Parametric Delayed-&tau;</option>
              </select>
            </div>

            <div class="prospector-slider-grid">
              <label class="prospector-slider-row">
                <span class="prospector-slider-head"><span>Redshift z</span><output data-out="redshift">0.15</output></span>
                <input type="range" data-field="redshift" data-cursor="pointer" min="0.01" max="10.0" step="0.01" value="0.15" />
              </label>

              <label class="prospector-slider-row">
                <span class="prospector-slider-head"><span>log<sub>10</sub>(M<sub>*</sub> / M<sub>&#9737;</sub>)</span><output data-out="log_mass">10.40</output></span>
                <input type="range" data-field="log_mass" data-cursor="pointer" min="7.0" max="12.2" step="0.05" value="10.4" />
              </label>

              <label class="prospector-slider-row">
                <span class="prospector-slider-head"><span>log<sub>10</sub>(Z / Z<sub>&#9737;</sub>)</span><output data-out="logzsol">-0.15</output></span>
                <input type="range" data-field="logzsol" data-cursor="pointer" min="-1.8" max="0.25" step="0.05" value="-0.15" />
              </label>

              <label class="prospector-slider-row">
                <span class="prospector-slider-head"><span>Dust &tau;<sub>V</sub> (dust2)</span><output data-out="dust2">0.45</output></span>
                <input type="range" data-field="dust2" data-cursor="pointer" min="0.0" max="3.0" step="0.05" value="0.45" />
              </label>

              <label class="prospector-slider-row">
                <span class="prospector-slider-head"><span>KC13 Slope &delta;</span><output data-out="dust_index">-0.10</output></span>
                <input type="range" data-field="dust_index" data-cursor="pointer" min="-1.2" max="0.4" step="0.05" value="-0.1" />
              </label>

              <label class="prospector-slider-row">
                <span class="prospector-slider-head"><span>AGN Torus f<sub>AGN</sub></span><output data-out="fagn">0.04</output></span>
                <input type="range" data-field="fagn" data-cursor="pointer" min="0.0" max="1.0" step="0.02" value="0.04" />
              </label>

              <label class="prospector-slider-row">
                <span class="prospector-slider-head"><span>Torus &tau;<sub>AGN</sub></span><output data-out="agn_tau">20</output></span>
                <input type="range" data-field="agn_tau" data-cursor="pointer" min="5" max="120" step="5" value="20" />
              </label>

              <div class="prospector-delayed-only" hidden>
                <label class="prospector-slider-row">
                  <span class="prospector-slider-head"><span>Age t<sub>age</sub> (Gyr)</span><output data-out="tage_gyr">5.0</output></span>
                  <input type="range" data-field="tage_gyr" data-cursor="pointer" min="0.1" max="12.5" step="0.1" value="5.0" />
                </label>
                <label class="prospector-slider-row">
                  <span class="prospector-slider-head"><span>Timescale &tau; (Gyr)</span><output data-out="tau_gyr">1.8</output></span>
                  <input type="range" data-field="tau_gyr" data-cursor="pointer" min="0.1" max="10.0" step="0.1" value="1.8" />
                </label>
              </div>

              <label class="prospector-checkbox-row">
                <input type="checkbox" data-field="add_neb_emission" data-cursor="pointer" checked />
                <span>Nebular Emission Lines</span>
              </label>

              <label class="prospector-slider-row">
                <span class="prospector-slider-head"><span>Ionization log U</span><output data-out="gas_logu">-2.5</output></span>
                <input type="range" data-field="gas_logu" data-cursor="pointer" min="-4.0" max="-1.2" step="0.1" value="-2.5" />
              </label>
            </div>

            <div class="prospector-control-group" style="margin-top:8px;">
              <label class="prospector-label" for="prospector-upload-input">User Photometry / Spectrum</label>
              <input id="prospector-upload-input" type="file" accept="${TOOLKIT_UPLOAD_WITH_HDF5_ACCEPT}" class="prospector-upload-input" style="display:none;" aria-label="Upload user photometry or spectrum file" />
              <div style="display:flex;gap:6px;">
                <button type="button" class="btn-secondary prospector-btn-upload" data-cursor="pointer" style="flex:1;">Upload CSV / FITS / HDF5</button>
                <button type="button" class="btn-secondary prospector-btn-clear-upload" data-cursor="pointer" style="display:none;">Clear</button>
              </div>
              <div class="prospector-upload-status" style="font-size:11px;margin-top:4px;opacity:0.85;">No user dataset loaded</div>
            </div>

            <div class="prospector-status" aria-live="polite"></div>
          </aside>

          <section class="prospector-main">
            <div class="prospector-kpi-strip"></div>

            <div class="prospector-tabs" role="tablist" aria-label="Prospector Views">
              <button type="button" id="prospector-tab-sed" role="tab" tabindex="0" class="prospector-tab active" data-tab="sed" data-cursor="pointer" aria-controls="prospector-panel-sed" aria-selected="true">SED &amp; Residuals</button>
              <button type="button" id="prospector-tab-sfh" role="tab" tabindex="-1" class="prospector-tab" data-tab="sfh" data-cursor="pointer" aria-controls="prospector-panel-sfh" aria-selected="false">SFH &amp; Posterior</button>
              <button type="button" id="prospector-tab-script" role="tab" tabindex="-1" class="prospector-tab" data-tab="script" data-cursor="pointer" aria-controls="prospector-panel-script" aria-selected="false">run_prospector.py</button>
              <button type="button" id="prospector-tab-lab" role="tab" tabindex="-1" class="prospector-tab" data-tab="lab" data-cursor="pointer" aria-controls="prospector-panel-lab" aria-selected="false" data-tooltip="Runs Prospector itself on your photometry or 1D spectrum">Your data</button>
            </div>

            <div id="prospector-panel-sed" class="prospector-panel" data-panel="sed" role="tabpanel" aria-labelledby="prospector-tab-sed">
              <div class="prospector-canvas-wrap">
                <canvas role="img" class="prospector-sed-canvas" data-cursor="crosshair" aria-label="Prospector diagnostic plot"></canvas>
                <div class="prospector-hover-readout">Hover SED for wavelength and flux</div>
              </div>
              <div class="prospector-photometry-wrap"></div>
            </div>

            <div id="prospector-panel-sfh" class="prospector-panel" data-panel="sfh" role="tabpanel" aria-labelledby="prospector-tab-sfh" hidden>
              <div class="prospector-canvas-wrap prospector-sfh-wrap">
                <canvas role="img" class="prospector-sfh-canvas" data-cursor="crosshair" aria-label="Prospector diagnostic plot"></canvas>
              </div>
              <div class="prospector-posterior-wrap"></div>
            </div>

            <div id="prospector-panel-script" class="prospector-panel" data-panel="script" role="tabpanel" aria-labelledby="prospector-tab-script" hidden>
              <div class="prospector-script-toolbar">
                <span>Canonical Prospector + dynesty Script</span>
                <div class="prospector-script-btns">
                  <button type="button" class="btn-secondary prospector-btn-copy-bib" data-cursor="pointer">Copy BibTeX</button>
                  <button type="button" class="btn-secondary prospector-btn-copy-py-inline" data-cursor="pointer">Copy Script</button>
                  <button type="button" class="btn-secondary prospector-btn-dl-py-inline" data-cursor="pointer">Download .py</button>
                </div>
              </div>
              <pre class="prospector-code-block"><code class="prospector-script-code"></code></pre>
              <pre class="prospector-code-block prospector-bib-block"><code class="prospector-bibtex-code"></code></pre>
            </div>

            <div id="prospector-panel-lab" class="prospector-panel" data-panel="lab" role="tabpanel" aria-labelledby="prospector-tab-lab" hidden></div>
          </section>
        </div>
      </div>
    `;

    this.sedCanvas = overlay.querySelector<HTMLCanvasElement>('.prospector-sed-canvas');
    this.sfhCanvas = overlay.querySelector<HTMLCanvasElement>('.prospector-sfh-canvas');
    this.kpiStripEl = overlay.querySelector<HTMLElement>('.prospector-kpi-strip');
    this.posteriorTableEl = overlay.querySelector<HTMLElement>('.prospector-posterior-wrap');
    this.photometryTableEl = overlay.querySelector<HTMLElement>('.prospector-photometry-wrap');
    this.scriptPreEl = overlay.querySelector<HTMLElement>('.prospector-script-code');
    this.bibtexPreEl = overlay.querySelector<HTMLElement>('.prospector-bibtex-code');
    this.statusEl = overlay.querySelector<HTMLElement>('.prospector-status');
    this.bridgeBadgeEl = overlay.querySelector<HTMLElement>('.prospector-bridge-badge');
    this.hoverReadoutEl = overlay.querySelector<HTMLElement>('.prospector-hover-readout');
    this.updateBridgeBadge();

    overlay.addEventListener('click', (e) => {
      if (e.target === overlay && !this.popoutMode) {
        this.close();
      }
    });

    overlay.querySelector('.prospector-btn-close')?.addEventListener('click', () => this.close());
    overlay.querySelector('.prospector-btn-install-env')?.addEventListener('click', () => {
      void this.installManagedEnv();
    });
    overlay.querySelector('.prospector-btn-run-upstream')?.addEventListener('click', () => {
      void this.runUpstreamModel();
    });
    overlay.querySelector('.prospector-btn-sed-lab')?.addEventListener('click', () => {
      if (!this.opts.onRunUpstream) return;
      const pts = this.uploadedPoints ?? (this.result?.photometry ?? []).map((p) => ({
        label: p.band_name,
        wave_um: p.lambda_eff_um,
        flux_ujy: p.obs_flux_ujy,
        err_ujy: Math.max(p.obs_err_ujy, 1e-4),
      }));
      this.close();
      this.opts.onRunUpstream({ redshift: this.config.redshift, points: pts });
    });
    const uploadInput = overlay.querySelector<HTMLInputElement>('.prospector-upload-input');
    overlay.querySelector('.prospector-btn-upload')?.addEventListener('click', () => {
      if (!uploadInput) return;
      uploadInput.value = '';
      uploadInput.click();
    });
    uploadInput?.addEventListener('change', () => {
      const file = uploadInput.files?.[0];
      if (file) void this.handleFileUpload(file);
    });
    overlay.querySelector('.prospector-btn-clear-upload')?.addEventListener('click', () => {
      this.uploadedDataset = null;
      this.uploadedPoints = null;
      this.syncUploadUi();
      if (this.activeTab === 'sed') this.drawSedCanvas();
    });
    overlay.querySelector('.prospector-btn-export-csv')?.addEventListener('click', () => this.exportCsv());
    overlay.querySelector('.prospector-btn-export-json')?.addEventListener('click', () => this.exportJson());

    const activePyScript = (): string | null =>
      this.activeEngineMode === 'upstream' && this.upstreamResult?.reproducible_script
        ? this.upstreamResult.reproducible_script
        : (this.result?.run_prospector_py ?? null);

    const copyPy = (): void => {
      const pyText = activePyScript();
      if (!pyText) return;
      void copyTextToClipboard(pyText).then((ok) => {
        if (ok) {
          this.opts.onNotify?.('Copied run_prospector.py', 'Johnson et al. (2021)');
        } else {
          this.opts.onNotify?.('Copy unavailable', 'Clipboard access denied');
        }
      });
    };

    const downloadPy = (): void => {
      const pyText = activePyScript();
      if (!pyText) return;
      const blob = new Blob([pyText], { type: 'text/x-python' });
      triggerBlobDownload(blob, `run_prospector_z${this.config.redshift.toFixed(2)}.py`);
      this.opts.onNotify?.('Downloaded run_prospector.py');
    };

    const copyBib = (): void => {
      if (!this.result) return;
      void copyTextToClipboard(this.result.bibtex).then((ok) => {
        if (ok) {
          this.opts.onNotify?.('Copied BibTeX', 'Johnson2021ApJS..254...22J');
        } else {
          this.opts.onNotify?.('Copy unavailable', 'Clipboard access denied');
        }
      });
    };

    overlay.querySelector('.prospector-btn-copy-py')?.addEventListener('click', copyPy);
    overlay.querySelector('.prospector-btn-copy-py-inline')?.addEventListener('click', copyPy);
    overlay.querySelector('.prospector-btn-dl-py')?.addEventListener('click', downloadPy);
    overlay.querySelector('.prospector-btn-dl-py-inline')?.addEventListener('click', downloadPy);
    overlay.querySelector('.prospector-btn-copy-bib')?.addEventListener('click', copyBib);

    overlay.querySelector('.prospector-btn-popout')?.addEventListener('click', () => {
      const url = new URL(window.location.href);
      url.searchParams.set('toolkit', 'prospector');
      url.searchParams.set('preset', this.activePreset);
      openPopoutWindow(url.toString());
    });

    // Preset selector
    const presetSel = overlay.querySelector<HTMLSelectElement>('#prospector-preset');
    presetSel?.addEventListener('change', () => {
      this.applyPreset(presetSel.value as ProspectorPresetId, true);
    });

    // SFH selector
    const sfhSel = overlay.querySelector<HTMLSelectElement>('#prospector-sfh');
    sfhSel?.addEventListener('change', () => {
      this.config.sfh_model = sfhSel.value as ProspectorSfhModel;
      this.syncControlsFromConfig();
      this.scheduleRun();
    });

    // Sliders & checkbox
    overlay.querySelectorAll<HTMLInputElement>('input[data-field]').forEach((input) => {
      input.addEventListener('input', () => {
        const field = input.dataset.field as keyof ProspectorRunConfig;
        if (input.type === 'checkbox') {
          (this.config as unknown as Record<string, unknown>)[field] = input.checked;
        } else {
          const val = Number.parseFloat(input.value);
          (this.config as unknown as Record<string, unknown>)[field] = val;
          const out = overlay.querySelector<HTMLOutputElement>(`output[data-out="${field}"]`);
          if (out) {
            out.textContent = field === 'agn_tau' ? val.toFixed(0) : val.toFixed(2);
          }
        }
        this.scheduleRun();
      });
    });

    // Tabs
    overlay.querySelectorAll<HTMLButtonElement>('.prospector-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = (btn.dataset.tab ?? 'sed') as ProspectorTabId;
        this.setTab(tab);
      });
    });

    // Canvas hover readout
    this.sedCanvas?.addEventListener('mousemove', (ev) => this.handleSedHover(ev));
    this.sedCanvas?.addEventListener('mouseleave', () => {
      if (this.hoverReadoutEl) {
        this.hoverReadoutEl.textContent = 'Hover SED for wavelength and flux';
      }
    });

    this.unsubTheme = store.subscribe(() => {
      if (this.openState && this.result && this.activeTab !== 'lab') {
        this.drawSedCanvas();
        this.drawSfhCanvas();
      }
    });

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        if (this.openState && this.result && this.activeTab !== 'lab') {
          this.drawSedCanvas();
          this.drawSfhCanvas();
        }
      });
      const mainEl = overlay.querySelector('.prospector-main');
      if (mainEl) this.resizeObserver.observe(mainEl);
    }

    this.syncControlsFromConfig();
  }

  private setTab(tab: ProspectorTabId): void {
    this.activeTab = tab;
    const tabs = Array.from(this.el.querySelectorAll<HTMLButtonElement>('.prospector-tab'));
    tabs.forEach((btn) => btn.classList.toggle('active', btn.dataset.tab === tab));
    syncRovingTablistState(tabs, (btn) => btn.dataset.tab === tab);
    const isLab = tab === 'lab';
    this.el.querySelector('.prospector-layout')?.classList.toggle('prospector-layout-lab', isLab);
    if (this.bridgeBadgeEl) this.bridgeBadgeEl.hidden = isLab;
    this.el.querySelectorAll<HTMLElement>('.prospector-panel').forEach((panel) => {
      panel.hidden = panel.dataset.panel !== tab;
    });
    if (isLab) {
      this.ensureLabViewMounted();
      return;
    }
    if (this.result) {
      requestAnimationFrame(() => {
        if (tab === 'sed') this.drawSedCanvas();
        if (tab === 'sfh') this.drawSfhCanvas();
      });
    }
  }

  private syncControlsFromConfig(): void {
    if (!this.domInitialized) return;
    const presetSel = this.el.querySelector<HTMLSelectElement>('#prospector-preset');
    if (presetSel) presetSel.value = this.activePreset;
    const sfhSel = this.el.querySelector<HTMLSelectElement>('#prospector-sfh');
    if (sfhSel) sfhSel.value = this.config.sfh_model;
    const delayedWrap = this.el.querySelector<HTMLElement>('.prospector-delayed-only');
    if (delayedWrap) delayedWrap.hidden = this.config.sfh_model !== 'delayed_tau';

    this.el.querySelectorAll<HTMLInputElement>('input[data-field]').forEach((input) => {
      const field = input.dataset.field as keyof ProspectorRunConfig;
      const val = this.config[field];
      if (input.type === 'checkbox') {
        input.checked = Boolean(val);
      } else if (typeof val === 'number') {
        input.value = String(val);
        const out = this.el.querySelector<HTMLOutputElement>(`output[data-out="${field}"]`);
        if (out) {
          out.textContent = field === 'agn_tau' ? val.toFixed(0) : val.toFixed(2);
        }
      }
    });
  }

  private updateStatus(): void {
    if (!this.statusEl) return;
    if (this.loading) {
      this.statusEl.textContent = 'Running native FSPS forward model and Laplace estimator...';
    } else if (this.errorMsg) {
      this.statusEl.textContent = `Error: ${this.errorMsg}`;
    } else if (this.result) {
      this.statusEl.textContent = `Ready (${this.result.photometry.length} bands, z = ${safeFixed(this.result.derived?.redshift, 2)})`;
    }
  }

  private renderOutputs(): void {
    if (!this.result) return;
    const d = this.result.derived;

    if (this.kpiStripEl) {
      this.kpiStripEl.innerHTML = `
        <div class="prospector-kpi">
          <span class="prospector-kpi-label">log<sub>10</sub>(M<sub>*</sub> / M<sub>&#9737;</sub>)</span>
          <span class="prospector-kpi-value">${safeFixed(d?.log_mass_msun, 2)}</span>
        </div>
        <div class="prospector-kpi">
          <span class="prospector-kpi-label">SFR<sub>100</sub> (M<sub>&#9737;</sub> yr<sup>&minus;1</sup>)</span>
          <span class="prospector-kpi-value">${safeSciThreshold(d?.sfr_100myr_msun_yr, 0.01, 1, 2)}</span>
        </div>
        <div class="prospector-kpi">
          <span class="prospector-kpi-label">A<sub>V</sub> (mag)</span>
          <span class="prospector-kpi-value">${safeFixed(d?.av_mag, 2)}</span>
        </div>
        <div class="prospector-kpi">
          <span class="prospector-kpi-label">Mass-Weighted Age</span>
          <span class="prospector-kpi-value">${safeFixed(d?.mass_weighted_age_gyr, 2)} Gyr</span>
        </div>
        <div class="prospector-kpi">
          <span class="prospector-kpi-label">&chi;<sup>2</sup><sub>&nu;</sub></span>
          <span class="prospector-kpi-value">${safeFixed(d?.reduced_chi2, 2)}</span>
        </div>
      `;
    }

    if (this.posteriorTableEl) {
      const rows = this.result.posterior
        .map(
          (p) => `
          <tr>
            <td>${formatParamLabelHtml(p.name)}</td>
            <td class="num">${safeFixed(p.p50, 3)}</td>
            <td class="num">[${safeFixed(p.p16, 3)}, ${safeFixed(p.p84, 3)}]</td>
            <td class="num">&plusmn;${safeFixed(p.sigma, 3)}</td>
          </tr>
        `,
        )
        .join('');
      this.posteriorTableEl.innerHTML = `
        <table class="prospector-table">
          <thead>
            <tr>
              <th>Parameter</th>
              <th class="num">Median (p50)</th>
              <th class="num">68% CI [p16, p84]</th>
              <th class="num">Laplace 1&sigma;</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      `;
    }

    if (this.photometryTableEl) {
      const rows = this.result.photometry
        .map(
          (b) => `
          <tr>
            <td>${escapeHtml(b.survey)}</td>
            <td>${escapeHtml(b.band_name)}</td>
            <td class="num">${safeFixed(b.lambda_eff_um, 3)} &mu;m</td>
            <td class="num">${safeFixed(b.model_ab_mag, 2)}</td>
            <td class="num">${safeSciThreshold(b.model_flux_ujy, 0.1, 2, 2)}</td>
            <td class="num">${b.is_observed === false || !Number.isFinite(b.residual_sigma) ? '&mdash;' : `${b.residual_sigma >= 0 ? '+' : ''}${b.residual_sigma.toFixed(2)}&sigma;`}</td>
          </tr>
        `,
        )
        .join('');
      this.photometryTableEl.innerHTML = `
        <table class="prospector-table">
          <thead>
            <tr>
              <th>Survey</th>
              <th>Band</th>
              <th class="num">&lambda;<sub>eff</sub></th>
              <th class="num">AB mag</th>
              <th class="num">F<sub>&nu;</sub> (&mu;Jy)</th>
              <th class="num">Resid</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      `;
    }

    if (this.scriptPreEl) {
      this.scriptPreEl.textContent = this.result.run_prospector_py;
    }
    if (this.bibtexPreEl) {
      this.bibtexPreEl.textContent = this.result.bibtex;
    }

    requestAnimationFrame(() => {
      if (this.activeTab === 'sed') this.drawSedCanvas();
      if (this.activeTab === 'sfh') this.drawSfhCanvas();
    });
  }

  private getThemeColors() {
    const isLight = store.get().theme === 'light';
    return {
      isLight,
      bg: isLight ? '#f7f7f2' : '#0a0c10',
      grid: isLight ? 'rgba(17,19,24,0.10)' : 'rgba(255,255,255,0.08)',
      axis: isLight ? 'rgba(17,19,24,0.45)' : 'rgba(255,255,255,0.35)',
      text: isLight ? '#181a20' : '#eceef2',
      muted: isLight ? '#4b515e' : '#9aa1b0',
      total: isLight ? '#1d4ed8' : '#60a5fa',
      intrinsic: isLight ? '#64748b' : '#94a3b8',
      nebular: isLight ? '#059669' : '#34d399',
      dustIr: isLight ? '#b45309' : '#f59e0b',
      agn: isLight ? '#be123c' : '#fb7185',
      obs: isLight ? '#111318' : '#f8fafc',
      sfhFill: isLight ? 'rgba(29, 78, 216, 0.22)' : 'rgba(96, 165, 250, 0.24)',
    };
  }

  private handleSedHover(ev: MouseEvent): void {
    if (!this.sedCanvas || !this.result || !this.hoverReadoutEl) return;
    const rect = this.sedCanvas.getBoundingClientRect();
    const x = ev.clientX - rect.left;
    const padL = 62;
    const padR = 20;
    const plotW = Math.max(10, rect.width - padL - padR);
    const frac = Math.min(1, Math.max(0, (x - padL) / plotW));
    const logMin = Math.log10(0.12);
    const logMax = Math.log10(25.0);
    const waveUm = Math.pow(10, logMin + frac * (logMax - logMin));
    let best = this.result.sed[0];
    let bestDist = Infinity;
    for (const pt of this.result.sed) {
      const d = Math.abs(pt.obs_wave_um - waveUm);
      if (d < bestDist) {
        bestDist = d;
        best = pt;
      }
    }
    if (best) {
      setInlineParts(this.hoverReadoutEl, [
        `Obs ${best.obs_wave_um.toFixed(3)} \u03bcm`,
        `Rest ${best.rest_wave_um.toFixed(3)} \u03bcm`,
        `Total ${best.total_flux_ujy.toPrecision(3)} \u03bcJy`,
      ]);
    }
  }

  private drawSedCanvas(): void {
    const canvas = this.sedCanvas;
    const res = this.result;
    if (!canvas || !res || res.sed.length === 0) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = canvas.getBoundingClientRect();
    const width = Math.max(360, Math.floor(rect.width));
    const height = Math.max(310, Math.floor(rect.height || 330));
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const c = this.getThemeColors();
    ctx.fillStyle = c.bg;
    ctx.fillRect(0, 0, width, height);

    const padL = 62;
    const padR = 20;
    const padT = 26;
    const padB = 34;
    const gap = 16;
    const sedH = Math.floor((height - padT - padB - gap) * 0.72);
    const resTop = padT + sedH + gap;
    const resH = height - padB - resTop;
    const plotW = width - padL - padR;

    const logXMin = Math.log10(0.12);
    const logXMax = Math.log10(25.0);
    const xOf = (waveUm: number): number => {
      const lx = Math.log10(Math.max(0.05, waveUm));
      return padL + ((lx - logXMin) / (logXMax - logXMin)) * plotW;
    };

    // Determine Y range in log10(F_nu / uJy)
    let maxF = 1e-4;
    for (const pt of res.sed) {
      if (pt.obs_wave_um >= 0.12 && pt.obs_wave_um <= 25.0) {
        maxF = Math.max(maxF, pt.total_flux_ujy, pt.intrinsic_flux_ujy);
      }
    }
    const logYMax = Math.ceil(Math.log10(maxF * 2.2));
    const logYMin = logYMax - 4.5;
    const yOf = (fUjy: number): number => {
      const ly = Math.log10(Math.max(Math.pow(10, logYMin), fUjy));
      return padT + sedH - ((ly - logYMin) / (logYMax - logYMin)) * sedH;
    };

    // Gridlines (SED panel)
    ctx.strokeStyle = c.grid;
    ctx.lineWidth = 1;
    const xTicks = [0.2, 0.5, 1, 2, 5, 10, 20];
    ctx.font = `11px ${UI_MONO}`;
    ctx.fillStyle = c.muted;
    ctx.textAlign = 'center';
    for (const xt of xTicks) {
      const px = xOf(xt);
      ctx.beginPath();
      ctx.moveTo(px, padT);
      ctx.lineTo(px, padT + sedH);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(px, resTop);
      ctx.lineTo(px, resTop + resH);
      ctx.stroke();
      ctx.fillText(`${xt}`, px, height - 16);
    }

    const SUPERSCRIPT_DIGITS = [
      '\u2070',
      '\u00b9',
      '\u00b2',
      '\u00b3',
      '\u2074',
      '\u2075',
      '\u2076',
      '\u2077',
      '\u2078',
      '\u2079',
    ];
    const formatPow10Tick = (exp: number): string => {
      const sign = exp < 0 ? '\u207b' : '';
      const digits = String(Math.abs(exp))
        .split('')
        .map((ch) => SUPERSCRIPT_DIGITS[Number(ch)] ?? ch)
        .join('');
      return `10${sign}${digits}`;
    };

    ctx.textAlign = 'right';
    for (let ly = Math.ceil(logYMin); ly <= logYMax; ly += 1) {
      const py = yOf(Math.pow(10, ly));
      if (py < padT || py > padT + sedH) continue;
      ctx.beginPath();
      ctx.moveTo(padL, py);
      ctx.lineTo(padL + plotW, py);
      ctx.stroke();
      ctx.fillText(formatPow10Tick(ly), padL - 6, py + 4);
    }

    // Plot curves helper
    const drawCurve = (
      getter: (p: ProspectorSedPoint) => number,
      color: string,
      lw: number,
      dashed = false,
    ): void => {
      ctx.save();
      ctx.beginPath();
      ctx.rect(padL, padT, plotW, sedH);
      ctx.clip();
      ctx.strokeStyle = color;
      ctx.lineWidth = lw;
      if (dashed) ctx.setLineDash([4, 3]);
      ctx.beginPath();
      let started = false;
      for (const pt of res.sed) {
        if (pt.obs_wave_um < 0.10 || pt.obs_wave_um > 28.0) continue;
        const val = getter(pt);
        if (val <= 0) {
          started = false;
          continue;
        }
        const px = xOf(pt.obs_wave_um);
        const py = yOf(val);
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

    drawCurve((p) => p.intrinsic_flux_ujy, c.intrinsic, 1.2, true);
    drawCurve((p) => p.dust_ir_flux_ujy, c.dustIr, 1.3);
    drawCurve((p) => p.agn_flux_ujy, c.agn, 1.4);
    drawCurve((p) => p.nebular_flux_ujy, c.nebular, 1.1);
    drawCurve((p) => p.total_flux_ujy, c.total, 2.0);

    // Photometry points with error bars (only observed/unmasked bands)
    for (const band of res.photometry) {
      if (band.is_observed === false) continue;
      if (band.lambda_eff_um < 0.12 || band.lambda_eff_um > 25.0) continue;
      const px = xOf(band.lambda_eff_um);
      const py = yOf(band.obs_flux_ujy);
      const pyHi = yOf(band.obs_flux_ujy + band.obs_err_ujy);
      const pyLo = yOf(Math.max(1e-9, band.obs_flux_ujy - band.obs_err_ujy));
      ctx.strokeStyle = c.obs;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(px, Math.max(padT, pyHi));
      ctx.lineTo(px, Math.min(padT + sedH, pyLo));
      ctx.stroke();

      ctx.fillStyle = c.obs;
      ctx.beginPath();
      ctx.arc(px, Math.min(padT + sedH, Math.max(padT, py)), 3.2, 0, Math.PI * 2);
      ctx.fill();
    }

    if (this.upstreamResult?.engine_mode === 'upstream' && this.upstreamResult.sed_curve.length > 1) {
      ctx.strokeStyle = c.nebular;
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      let started = false;
      for (const sp of this.upstreamResult.sed_curve) {
        if (sp.wave_um < 0.12 || sp.wave_um > 25.0) continue;
        const px = xOf(sp.wave_um);
        const py = Math.min(padT + sedH, Math.max(padT, yOf(sp.model_ujy)));
        if (!started) {
          ctx.moveTo(px, py);
          started = true;
        } else {
          ctx.lineTo(px, py);
        }
      }
      ctx.stroke();
    }

    if (this.uploadedPoints && this.uploadedPoints.length > 0) {
      ctx.fillStyle = c.nebular;
      ctx.strokeStyle = c.nebular;
      ctx.lineWidth = 1.4;
      for (const up of this.uploadedPoints) {
        if (up.wave_um < 0.12 || up.wave_um > 25.0 || up.flux_ujy <= 0) continue;
        const px = xOf(up.wave_um);
        const py = Math.min(padT + sedH, Math.max(padT, yOf(up.flux_ujy)));
        const pyHi = Math.max(padT, yOf(up.flux_ujy + up.err_ujy));
        const pyLo = Math.min(padT + sedH, yOf(Math.max(1e-9, up.flux_ujy - up.err_ujy)));
        ctx.beginPath();
        ctx.moveTo(px, pyHi);
        ctx.lineTo(px, pyLo);
        ctx.stroke();
        ctx.beginPath();
        ctx.rect(px - 3, py - 3, 6, 6);
        ctx.fill();
      }
    }

    // Residuals panel
    const yResOf = (sig: number): number => {
      const clamped = Math.max(-4, Math.min(4, sig));
      return resTop + resH * 0.5 - (clamped / 4.0) * (resH * 0.44);
    };
    ctx.strokeStyle = c.axis;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padL, yResOf(0));
    ctx.lineTo(padL + plotW, yResOf(0));
    ctx.stroke();

    for (const band of res.photometry) {
      if (band.is_observed === false) continue;
      if (band.lambda_eff_um < 0.12 || band.lambda_eff_um > 25.0) continue;
      const px = xOf(band.lambda_eff_um);
      const py = yResOf(band.residual_sigma);
      ctx.fillStyle = Math.abs(band.residual_sigma) > 2.5 ? c.agn : c.total;
      ctx.beginPath();
      ctx.arc(px, py, 3.0, 0, Math.PI * 2);
      ctx.fill();
    }

    // Panel borders & labels
    ctx.strokeStyle = c.axis;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, plotW, sedH);
    ctx.strokeRect(padL, resTop, plotW, resH);

    ctx.fillStyle = c.text;
    ctx.font = `11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('Observed Wavelength (\u03bcm)', padL + plotW * 0.5, height - 3);

    ctx.save();
    ctx.translate(14, padT + sedH * 0.5);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText('F\u03bd (\u03bcJy)', 0, 0);
    ctx.restore();

    ctx.save();
    ctx.translate(14, resTop + resH * 0.5);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText('\u0394 / \u03c3', 0, 0);
    ctx.restore();

    // Compact legend top-right inside SED panel
    const legendItems: Array<[string, string]> = [
      ['Total SED', c.total],
      ['Intrinsic', c.intrinsic],
      ['Dust IR', c.dustIr],
      ['AGN Torus', c.agn],
      ['Nebular', c.nebular],
    ];
    let lx = padL + 8;
    const ly = padT - 9;
    ctx.font = `10.5px ${UI_SANS}`;
    ctx.textAlign = 'left';
    for (const [label, col] of legendItems) {
      ctx.fillStyle = col;
      ctx.fillRect(lx, ly - 7, 10, 3);
      ctx.fillStyle = c.text;
      ctx.fillText(label, lx + 14, ly - 2);
      lx += ctx.measureText(label).width + 26;
    }
  }

  private drawSfhCanvas(): void {
    const canvas = this.sfhCanvas;
    const res = this.result;
    if (!canvas || !res || res.sfh_bins.length === 0) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = canvas.getBoundingClientRect();
    const width = Math.max(360, Math.floor(rect.width));
    const height = Math.max(200, Math.floor(rect.height || 220));
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const c = this.getThemeColors();
    ctx.fillStyle = c.bg;
    ctx.fillRect(0, 0, width, height);

    const padL = 62;
    const padR = 20;
    const padT = 22;
    const padB = 34;
    const plotW = width - padL - padR;
    const plotH = height - padT - padB;

    const maxT = Math.max(0.2, res.sfh_bins[res.sfh_bins.length - 1].lookback_end_gyr);
    let maxSfr = 1e-3;
    for (const b of res.sfh_bins) {
      maxSfr = Math.max(maxSfr, b.sfr_msun_yr);
    }
    const yMax = maxSfr * 1.25;

    const xOf = (tGyr: number): number => padL + (tGyr / maxT) * plotW;
    const yOf = (sfr: number): number => padT + plotH - (sfr / yMax) * plotH;

    // Gridlines
    ctx.strokeStyle = c.grid;
    ctx.lineWidth = 1;
    ctx.font = `11px ${UI_MONO}`;
    ctx.fillStyle = c.muted;
    ctx.textAlign = 'right';
    for (let i = 0; i <= 4; i++) {
      const val = (yMax * i) / 4;
      const py = yOf(val);
      ctx.beginPath();
      ctx.moveTo(padL, py);
      ctx.lineTo(padL + plotW, py);
      ctx.stroke();
      ctx.fillText(val < 0.1 ? formatSciUnicode(val, 1) : val.toFixed(1), padL - 6, py + 4);
    }

    // Step SFH bars
    for (const bin of res.sfh_bins) {
      const x0 = xOf(bin.lookback_start_gyr);
      const x1 = xOf(bin.lookback_end_gyr);
      const y = yOf(bin.sfr_msun_yr);
      ctx.fillStyle = c.sfhFill;
      ctx.fillRect(x0, y, Math.max(1, x1 - x0), padT + plotH - y);
      ctx.strokeStyle = c.total;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x0, y);
      ctx.lineTo(x1, y);
      ctx.stroke();
    }

    ctx.strokeStyle = c.axis;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, plotW, plotH);

    ctx.fillStyle = c.text;
    ctx.font = `11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('Lookback Time (Gyr)', padL + plotW * 0.5, height - 6);

    ctx.save();
    ctx.translate(14, padT + plotH * 0.5);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText('SFR (M\u2609 yr\u207b\u00b9)', 0, 0);
    ctx.restore();
  }

  private syncUploadUi(): void {
    const st = this.el.querySelector<HTMLElement>('.prospector-upload-status');
    const clr = this.el.querySelector<HTMLButtonElement>('.prospector-btn-clear-upload');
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
      if (this.statusEl) this.statusEl.textContent = `Loaded ${ds.summary}`;
      this.opts.onNotify?.('Loaded user photometry', ds.summary);
      if (this.activeTab === 'sed') this.drawSedCanvas();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (this.statusEl) this.statusEl.textContent = `Upload failed: ${msg}`;
      this.opts.onNotify?.('Upload failed', msg);
    }
  }

  private async installManagedEnv(): Promise<void> {
    if (this.installBusy) return;
    this.installBusy = true;
    this.updateBridgeBadge();
    const res = await triggerToolkitEnvInstall({
      envGroup: 'sed',
      backendId: 'prospector',
      onProgress: (txt) => {
        if (this.statusEl) this.statusEl.textContent = `Installing sed env: ${txt.slice(0, 64)}`;
      },
    });
    this.installBusy = false;
    if (res.ok) {
      this.bridgeProbed = false;
      this.opts.onNotify?.('Managed env installed', 'Prospector ready in sed env');
      await this.probeBridgeStatus();
    } else {
      if (this.statusEl) this.statusEl.textContent = `Install failed: ${res.error ?? 'Unknown error'}`;
      this.updateBridgeBadge();
    }
  }

  private async runUpstreamModel(): Promise<void> {
    const pts =
      this.uploadedPoints ??
      (this.result?.photometry ?? [])
        .filter((p) => p.obs_flux_ujy > 0)
        .map((p) => ({
          label: p.band_name,
          wave_um: p.lambda_eff_um,
          flux_ujy: p.obs_flux_ujy,
          err_ujy: Math.max(p.obs_err_ujy, 1e-4),
        }));
    if (pts.length === 0) {
      if (this.statusEl) this.statusEl.textContent = 'Run preview or upload photometry before running upstream Prospector.';
      return;
    }
    if (this.statusEl) this.statusEl.textContent = 'Running real upstream Prospector in managed sed env...';
    const zLo = Math.max(0.01, Number((this.config.redshift - 0.5).toFixed(2)));
    const zHi = Number((this.config.redshift + 0.5).toFixed(2));
    const res = await runUpstreamSedEngine({
      engine: 'prospector',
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
      sfhModel: this.config.sfh_model === 'delayed_tau' ? 'delayed' : 'continuity_sfh',
      dustLaw: 'calzetti',
      seed: this.config.seed,
    });
    if (res.ok && res.engine_mode === 'upstream') {
      this.upstreamResult = res;
      this.activeEngineMode = 'upstream';
      this.updateBridgeBadge();
      if (res.reproducible_script && this.scriptPreEl) {
        this.scriptPreEl.textContent = res.reproducible_script;
      }
      const bf = res.best_fit;
      if (this.statusEl) {
        this.statusEl.textContent = `Upstream Prospector v${res.engine_version ?? ''} (${res.sampler_used}): z=${bf?.z.toFixed(3) ?? '--'}, chi2=${res.chi2.toFixed(2)}`;
      }
      if (this.activeTab === 'sed') this.drawSedCanvas();
      this.opts.onNotify?.(
        `Upstream Prospector v${res.engine_version ?? ''}`,
        `Reduced chi2 = ${res.reduced_chi2.toFixed(2)}`,
      );
    } else {
      this.activeEngineMode = 'analytical_preview';
      this.updateBridgeBadge();
      const msg = res.fallback_reason ?? res.error ?? 'Upstream Prospector unavailable; Analytical Preview active';
      if (this.statusEl) this.statusEl.textContent = msg;
      this.opts.onNotify?.('Analytical Preview active', msg);
    }
  }

  private exportJson(): void {
    if (!this.result) return;
    const prov = this.currentProvenance();
    exportToolkitJson(
      `prospector_${this.activePreset}_z${this.config.redshift.toFixed(2)}.json`,
      {
        toolkit: 'prospector',
        engine_mode: prov.mode,
        engine_label: prov.badgeText,
        env_group: 'sed',
        upstream_version: this.upstreamResult?.engine_version ?? this.bridgeStatus?.prospect_version ?? null,
        uploaded_file: this.uploadedDataset?.filename ?? null,
        uploaded_rows: this.uploadedDataset?.rowCount ?? 0,
      },
      this.config,
      {
        analytical_preview: this.result,
        upstream: this.upstreamResult,
      },
    );
    this.opts.onNotify?.('Exported Prospector JSON', prov.badgeText);
  }

  private exportCsv(): void {
    if (this.activeEngineMode === 'upstream' && this.upstreamResult?.obs_residuals?.length) {
      exportToolkitCsv(
        `prospector_${this.activePreset}_upstream_photometry.csv`,
        ['band', 'lambda_eff_um', 'flux_obs_ujy', 'flux_err_ujy', 'flux_model_ujy', 'residual_sigma', 'source'],
        this.upstreamResult.obs_residuals.map((p) => [
          p.label,
          p.wave_um,
          p.obs_ujy,
          p.err_ujy,
          p.model_ujy,
          p.residual_sigma,
          'upstream_prospector',
        ]),
      );
      this.opts.onNotify?.(
        'Exported Upstream Prospector CSV',
        `${this.upstreamResult.obs_residuals.length} bands`,
      );
      return;
    }
    if (!this.result) return;
    exportToolkitCsv(
      `prospector_${this.activePreset}_photometry.csv`,
      ['survey', 'band_name', 'lambda_eff_um', 'obs_flux_ujy', 'obs_err_ujy', 'model_flux_ujy', 'model_ab_mag', 'residual_sigma'],
      this.result.photometry.map((b) => [
        b.survey,
        b.band_name,
        b.lambda_eff_um,
        b.obs_flux_ujy,
        b.obs_err_ujy,
        b.model_flux_ujy,
        b.model_ab_mag,
        b.residual_sigma,
      ]),
    );
    this.opts.onNotify?.('Exported Prospector CSV', `${this.result.photometry.length} bands`);
  }

  public dispose(): void {
    this.disposeLabView();
    if (this.runTimer !== null) {
      window.clearTimeout(this.runTimer);
      this.runTimer = null;
    }
    this.runRequestGen += 1;
    this.runAbortController?.abort();
    this.runAbortController = null;
    this.unsubTheme?.();
    this.unsubTheme = null;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.el.remove();
  }
}
