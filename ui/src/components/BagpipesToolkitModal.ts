import '../styles/mock-sps-modal.css';
import { triggerBlobDownload } from '../lib/exportUtils';
import { API_BASE } from '../api/client';
import { store } from '../state/store';
import { uisfx } from '../utils/uisfx';
import { escapeHtml, formatMathHtml } from '../utils/mathFormat';
import { iconSvg } from './IconSprite';
import { UI_SANS } from '../utils/typography';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { consumeEscapeEvent } from '../lib/modalOverlayGuard';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { LabView } from './LabView';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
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
import { engineModeOf, markQuantities } from '../lib/engineProvenanceLine';
export type BagpipesTabId = 'joint' | 'sfh' | 'script' | 'lab';
export type BagpipesPresetId =
  | 'quiescent_z1'
  | 'star_forming_z2'
  | 'post_starburst_z07'
  | 'jwst_highz_z6';
export type BagpipesSfhKind = 'double_power_law' | 'delayed_tau';
export type BagpipesDustLaw = 'calzetti' | 'salim';

const PREVIEW_MODEL_TOOLTIP =
  'Built-in Rust preview model (analytic SSPs), not Bagpipes. Numbers are qualitative; run run_bagpipes.py with the mock data for a Bagpipes fit.';
const UNCONSTRAINED_TOOLTIP = 'Not constrained by the data: the interval is the prior or unresolved';

interface BagpipesSfhPoint {
  cosmic_time_gyr: number;
  lookback_time_gyr: number;
  sfr_msun_yr: number;
  cumulative_mass_fraction: number;
}

interface BagpipesSpectrumPoint {
  lambda_rest_a: number;
  lambda_obs_um: number;
  flux_model_ujy: number;
  flux_intrinsic_ujy: number;
  flux_obs_ujy: number;
  flux_err_ujy: number;
  nebular_flux_ujy: number;
}

interface BagpipesPhotometryPoint {
  band: string;
  filter_file: string;
  lambda_eff_um: number;
  bandwidth_um: number;
  flux_model_ujy: number;
  flux_obs_ujy: number;
  flux_err_ujy: number;
  ab_mag_model: number;
  ab_mag_obs: number;
  residual_sigma: number;
}

interface BagpipesPosteriorParam {
  name: string;
  label: string;
  unit: string;
  p16: number;
  p50: number;
  p84: number;
  prior_min: number;
  prior_max: number;
  /** False when the data move chi^2 by less than 1 across the prior range (row = prior). */
  constrained?: boolean;
}

interface BagpipesSummary {
  cosmic_age_gyr: number;
  luminosity_distance_mpc: number;
  log10_mstar_msun: number;
  log10_mass_formed_msun: number;
  return_fraction: number;
  mass_weighted_age_gyr: number;
  formation_redshift: number;
  sfr_100myr_msun_yr: number;
  log10_ssfr_yr: number;
  normalized_sfr: number;
  quenching_timescale_gyr: number;
  quenching_state: string;
  dn4000: number;
  hdelta_a_angstrom: number;
  ew_halpha_angstrom: number;
  ew_oiii_5007_angstrom: number;
  uv_beta_slope: number;
  chi2_spec: number;
  chi2_phot: number;
  chi2_reduced: number;
}

interface BagpipesRunResult {
  summary: BagpipesSummary;
  sfh: BagpipesSfhPoint[];
  spectrum: BagpipesSpectrumPoint[];
  photometry: BagpipesPhotometryPoint[];
  posterior: BagpipesPosteriorParam[];
  python_script: string;
  bibtex: string;
  request?: { preset_id: string };
  posterior_method?: string;
  clamped?: string[];
  mock_spectrum_txt?: string;
  mock_photometry_txt?: string;
}

interface BagpipesEngineStatus {
  active_engine: string;
  external_available: boolean;
  external_version: string | null;
  python_executable: string | null;
  note: string;
}

export interface BagpipesToolkitModalOptions {
  onClose?: () => void;
  onNotify?: (msg: string, sub?: string) => void;
  onRunUpstream?: (handoff: {
    redshift: number;
    points: Array<{ label: string; wave_um: number; flux_ujy: number; err_ujy: number }>;
  }) => void;
}

interface PresetDefaults {
  redshift: number;
  sfhKind: BagpipesSfhKind;
  log10MassFormed: number;
  metallicityZsun: number;
  tauGyr: number;
  alpha: number;
  beta: number;
  ageGyr: number;
  includeNebular: boolean;
  logU: number;
  dustLaw: BagpipesDustLaw;
  avMag: number;
  salimDelta: number;
  salimBump: number;
  dustEta: number;
  veldispKms: number;
  specSnr: number;
  photSnr: number;
}

export const BAGPIPES_PRESET_DEFAULTS: Record<BagpipesPresetId, PresetDefaults> = {
  quiescent_z1: {
    redshift: 1.15,
    sfhKind: 'double_power_law',
    log10MassFormed: 11.1,
    metallicityZsun: 1.15,
    tauGyr: 2.1,
    alpha: 18.0,
    beta: 6.0,
    ageGyr: 3.4,
    includeNebular: true,
    logU: -3.3,
    dustLaw: 'calzetti',
    avMag: 0.3,
    salimDelta: 0.0,
    salimBump: 0.0,
    dustEta: 2.0,
    veldispKms: 245,
    specSnr: 22,
    photSnr: 30,
  },
  star_forming_z2: {
    redshift: 2.1,
    sfhKind: 'double_power_law',
    log10MassFormed: 10.35,
    metallicityZsun: 0.45,
    tauGyr: 2.4,
    alpha: 1.5,
    beta: 3.0,
    ageGyr: 1.8,
    includeNebular: true,
    logU: -2.4,
    dustLaw: 'salim',
    avMag: 0.85,
    salimDelta: -0.15,
    salimBump: 1.2,
    dustEta: 2.0,
    veldispKms: 110,
    specSnr: 18,
    photSnr: 25,
  },
  post_starburst_z07: {
    redshift: 0.72,
    sfhKind: 'double_power_law',
    log10MassFormed: 10.85,
    metallicityZsun: 0.9,
    tauGyr: 6.2,
    alpha: 35.0,
    beta: 4.5,
    ageGyr: 2.1,
    includeNebular: true,
    logU: -3.2,
    dustLaw: 'calzetti',
    avMag: 0.35,
    salimDelta: 0.0,
    salimBump: 0.0,
    dustEta: 1.5,
    veldispKms: 195,
    specSnr: 24,
    photSnr: 30,
  },
  jwst_highz_z6: {
    redshift: 6.2,
    sfhKind: 'delayed_tau',
    log10MassFormed: 9.25,
    metallicityZsun: 0.12,
    tauGyr: 0.25,
    alpha: 2.0,
    beta: 5.0,
    ageGyr: 0.35,
    includeNebular: true,
    logU: -2.0,
    dustLaw: 'salim',
    avMag: 0.22,
    salimDelta: -0.25,
    salimBump: 0.4,
    dustEta: 1.5,
    veldispKms: 75,
    specSnr: 14,
    photSnr: 20,
  },
};

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

function fmtNum(v: number | undefined, digits = 2): string {
  return typeof v === 'number' && Number.isFinite(v) ? v.toFixed(digits) : '--';
}

export function formatBagpipesUnitHtml(unit: string): string {
  switch (unit) {
    case 'log10(M*/Msun)':
      return formatMathHtml('$\\log_{10}(M_* / M_\\odot)$');
    case 'Z_sun':
      return formatMathHtml('$Z / Z_\\odot$');
    case 'km/s':
      return formatMathHtml('$\\mathrm{km\\,s}^{-1}$');
    default:
      return escapeHtml(unit);
  }
}

export function formatBagpipesParamLabelHtml(name: string, fallback: string): string {
  switch (name) {
    case 'log10_mstar':
      return formatMathHtml('$\\log_{10}(M_* / M_\\odot)$');
    case 'mass_weighted_age':
      return formatMathHtml('Mass-Weighted Age $t_{\\mathrm{mw}}$');
    case 'metallicity':
      return formatMathHtml('Metallicity $Z / Z_\\odot$');
    case 'av_mag':
      return formatMathHtml('Dust $A_V$');
    case 'log_u':
      return formatMathHtml('Ionization $\\log_{10} U$');
    case 'veldisp':
      return formatMathHtml('Dispersion $\\sigma_v$');
    case 'quenching_timescale':
      return formatMathHtml('Quenching $\\Delta t_q$');
    default:
      return escapeHtml(fallback);
  }
}

export class BagpipesToolkitModal {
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
  private focusTrap: ModalFocusTrap | null = null;
  private openFlag = false;
  private activeTab: BagpipesTabId = 'joint';
  private labView: LabView | null = null;

  private preset: BagpipesPresetId = 'quiescent_z1';
  private params: PresetDefaults = { ...BAGPIPES_PRESET_DEFAULTS.quiescent_z1 };

  private data: BagpipesRunResult | null = null;
  private engineStatus: BagpipesEngineStatus | null = null;
  private sedEnvReady = false;
  private activeEngineMode: EngineProvenanceMode = 'analytical_preview';
  private upstreamResult: UpstreamSedExecutionResult | null = null;
  private uploadedDataset: UploadedToolkitDataset | null = null;
  private uploadedPoints: SedPhotometryInputPoint[] | null = null;
  private installBusy = false;
  private engineStatusLoaded = false;
  private fetchTimer: number | null = null;
  private reqSeq = 0;
  private statusSeq = 0;
  private runAbortController: AbortController | null = null;
  private statusAbortController: AbortController | null = null;

  private statusEl!: HTMLElement;
  private engineMetaEl!: HTMLElement;
  private engineBadgeEl: HTMLElement | null = null;
  private kpiStripEl!: HTMLElement;
  private posteriorTableBodyEl!: HTMLElement;
  private photTableBodyEl!: HTMLElement;
  private scriptCodeEl!: HTMLElement;

  private specCanvas!: HTMLCanvasElement;
  private photCanvas!: HTMLCanvasElement;
  private sfhCanvas!: HTMLCanvasElement;

  private resizeObserver: ResizeObserver | null = null;
  private unsubStore: (() => void) | null = null;
  private previouslyFocused: HTMLElement | null = null;
  private readonly handleKeyDown = (e: KeyboardEvent): void => {
    if (!e.defaultPrevented && this.openFlag && e.key === 'Escape') {
      consumeEscapeEvent(e);
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      this.close();
    }
  };

  constructor(private opts: BagpipesToolkitModalOptions = {}) {
    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop sps-backdrop';
    this.el.setAttribute('aria-hidden', 'true');
    this.renderShell();
    this.bindEvents();

    this.unsubStore = store.subscribe((_state, changed) => {
      if (this.openFlag && (changed.has('theme') || changed.has('colorblindSafe'))) {
        this.redrawActiveTab();
      }
    });
  }

  isOpen(): boolean {
    return this.openFlag;
  }

  open(tab?: BagpipesTabId): void {
    if (tab) this.activeTab = tab;
    this.previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.openFlag = true;
    this.el.classList.add('open');
    (this.focusTrap ??= new ModalFocusTrap(this.el)).activate();
    this.el.setAttribute('aria-hidden', 'false');
    document.addEventListener('keydown', this.handleKeyDown);
    this.resizeObserver?.observe(this.el);
    const dialog = this.el.querySelector<HTMLElement>('.sps-card') ?? this.el;
    const firstFocusable = dialog.querySelector<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
    (firstFocusable ?? dialog).focus();
    uisfx.play('popover-open');
    this.syncTabButtons();
    if (!this.engineStatusLoaded) {
      void this.loadEngineStatus();
    }
    if (!this.data) {
      void this.runModel();
    } else {
      requestAnimationFrame(() => this.redrawActiveTab());
    }
    this._bindRovingTablists();
    if (this.activeTab === 'lab') {
      this.ensureLabViewMounted();
    }
  }

  close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    this.focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    this.disposeLabView();
    if (!this.openFlag) return;
    this.openFlag = false;
    this.reqSeq++;
    this.statusSeq++;
    this.runAbortController?.abort();
    this.runAbortController = null;
    this.statusAbortController?.abort();
    this.statusAbortController = null;
    document.removeEventListener('keydown', this.handleKeyDown);
    this.resizeObserver?.disconnect();
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    if (this.fetchTimer !== null) {
      window.clearTimeout(this.fetchTimer);
      this.fetchTimer = null;
    }
    if (this.previouslyFocused && document.contains(this.previouslyFocused)) {
      this.previouslyFocused.focus();
    }
    this.previouslyFocused = null;
    if (!opts?.silent) uisfx.play('popover-close');
    this.opts.onClose?.();
  }

  destroy(): void {
    this._unbindRovingTablists();
    this.focusTrap?.destroy();
    this.disposeLabView();
    this.close({ silent: true });
    document.removeEventListener('keydown', this.handleKeyDown);
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.unsubStore?.();
    this.unsubStore = null;
    this.runAbortController?.abort();
    this.runAbortController = null;
    this.statusAbortController?.abort();
    this.statusAbortController = null;
    if (this.fetchTimer !== null) {
      window.clearTimeout(this.fetchTimer);
      this.fetchTimer = null;
    }
    this.el.remove();
  }

  private renderShell(): void {
    if (typeof document !== 'undefined' && typeof document.getElementById === 'function' && document.head && !document.getElementById('cgs-bagpipes-responsive-styles')) {
      const style = document.createElement('style');
      style.id = 'cgs-bagpipes-responsive-styles';
      style.textContent = `
        .sps-body.sps-body-lab { grid-template-columns: 1fr; }
        .sps-body.sps-body-lab .sps-sidebar,
        .sps-body.sps-body-lab .sps-kpi-strip { display: none; }
        @media (max-width: 1024px) {
          .sps-dual-grid { grid-template-columns: 1fr !important; }
        }
        @media (max-width: 900px) {
          .sps-body { grid-template-columns: 1fr !important; overflow-y: auto; }
          .sps-sidebar { max-height: 320px; border-right: none !important; border-bottom: 1px solid var(--border-hairline, rgba(148, 163, 184, 0.2)); }
          .sps-kpi-strip { grid-template-columns: repeat(2, minmax(0, 1fr)) !important; }
        }
      `;
      document.head.appendChild(style);
    }
    this.el.innerHTML = `
      <div class="sps-card" role="dialog" aria-modal="true" aria-label="Bagpipes Spectro-Photometric Galaxy" tabindex="-1">
        <header class="sps-header">
          <div class="sps-header-left">
            <span class="sps-header-icon" aria-hidden="true">${iconSvg('jwst-prism', 14)}</span>
            <h2 class="sps-title">${formatMathHtml('Bagpipes Spectro-Photometric Galaxy')}</h2>
            <span class="sps-status mono" data-slot="status" aria-live="polite">Ready</span>
            <span class="sps-card-meta mono" data-slot="engine-badge" data-tooltip="${PREVIEW_MODEL_TOOLTIP}">Analytical Preview</span>
          </div>
          <div class="sps-header-controls">
            <label class="sps-select-wrap">
              <span class="sps-ctrl-label">Preset</span>
              <select class="sps-select" data-slot="preset-select" data-cursor="pointer" aria-label="Galaxy Preset">
                <option value="quiescent_z1">Quiescent VANDELS (z = 1.15)</option>
                <option value="star_forming_z2">Cosmic Noon SFG (z = 2.10)</option>
                <option value="post_starburst_z07">Post-Starburst E+A (z = 0.72)</option>
                <option value="jwst_highz_z6">JWST High-z LBG (z = 6.20)</option>
              </select>
            </label>
            <button type="button" class="sps-btn" data-action="install-env" data-cursor="pointer" style="display:none;" data-tooltip="Install managed Python uv environment 'sed' with Bagpipes and FSPS">Install Managed Env (sed)</button>
            <button type="button" class="sps-btn" data-action="run-upstream" data-cursor="pointer" style="display:none;" data-tooltip="Execute real upstream BAGPIPES Python fitting in the managed sed env">Run Upstream</button>
            ${this.opts.onRunUpstream ? '<button type="button" class="sps-btn" data-action="handoff-workbench" data-cursor="pointer" data-tooltip="Open photometry and redshift in Upstream SED Workbench">SED Lab</button>' : ''}
            <button type="button" class="sps-btn" data-action="export-python" data-cursor="pointer">run_bagpipes.py</button>
            <button type="button" class="sps-btn" data-action="export-csv" data-cursor="pointer">CSV</button>
            <button type="button" class="sps-btn" data-action="export-json" data-cursor="pointer">JSON</button>
            <button type="button" class="sps-btn" data-action="export-bibtex" data-cursor="pointer">BibTeX</button>
            <button type="button" class="sps-close-btn" data-action="close" data-cursor="pointer" aria-label="Close Bagpipes">
              ${iconSvg('close', 14)}
            </button>
          </div>
        </header>

        <nav class="sps-tabs" role="tablist" aria-label="Bagpipes Studio Views">
          <button type="button" id="bagpipes-tab-joint" class="sps-tab-btn active" role="tab" tabindex="0" aria-selected="true" aria-controls="bagpipes-panel-joint" data-tab="joint" data-cursor="pointer">
            ${formatMathHtml('1. Joint Spectrum & Photometry')}
          </button>
          <button type="button" id="bagpipes-tab-sfh" class="sps-tab-btn" role="tab" tabindex="-1" aria-selected="false" aria-controls="bagpipes-panel-sfh" data-tab="sfh" data-cursor="pointer">
            ${formatMathHtml('2. SFH & Posterior')}
          </button>
          <button type="button" id="bagpipes-tab-script" class="sps-tab-btn" role="tab" tabindex="-1" aria-selected="false" aria-controls="bagpipes-panel-script" data-tab="script" data-cursor="pointer">
            ${formatMathHtml('3. Canonical run_bagpipes.py')}
          </button>
          <button type="button" id="bagpipes-tab-lab" class="sps-tab-btn" role="tab" tabindex="-1" aria-selected="false" aria-controls="bagpipes-panel-lab" data-tab="lab" data-cursor="pointer" data-tooltip="Runs bagpipes itself on your photometry or 1D spectrum">
            Your data
          </button>
        </nav>

        <div class="sps-body">
          <aside class="sps-sidebar" aria-label="Bagpipes Model Parameters">
            <div class="sps-section-head">SFH &amp; Stellar Population</div>

            <label class="sps-select-wrap" style="margin-bottom:6px;display:flex;justify-content:space-between;align-items:center;">
              <span class="sps-ctrl-label">SFH Law</span>
              <select class="sps-select" data-slot="sfh-select" data-cursor="pointer" aria-label="Star Formation History Law">
                <option value="double_power_law">Double Power-Law</option>
                <option value="delayed_tau">Delayed-τ</option>
              </select>
            </label>

            <div class="sps-slider-row">
              <div class="sps-slider-head">
                <span>${formatMathHtml('Redshift $z$')}</span>
                <span class="mono" data-val="redshift">1.15</span>
              </div>
              <input type="range" data-slider="redshift" data-cursor="pointer" min="0.05" max="9.0" step="0.05" value="1.15" aria-label="Redshift" />
            </div>

            <div class="sps-slider-row">
              <div class="sps-slider-head">
                <span>${formatMathHtml('$\\log_{10}(M_{\\mathrm{formed}} / M_\\odot)$')}</span>
                <span class="mono" data-val="log10MassFormed">11.10</span>
              </div>
              <input type="range" data-slider="log10MassFormed" data-cursor="pointer" min="8.0" max="12.0" step="0.05" value="11.10" aria-label="Log formed stellar mass" />
            </div>

            <div class="sps-slider-row">
              <div class="sps-slider-head">
                <span>${formatMathHtml('Metallicity $Z / Z_\\odot$')}</span>
                <span class="mono" data-val="metallicityZsun">1.15</span>
              </div>
              <input type="range" data-slider="metallicityZsun" data-cursor="pointer" min="0.05" max="2.5" step="0.05" value="1.15" aria-label="Metallicity" />
            </div>

            <div class="sps-slider-row">
              <div class="sps-slider-head">
                <span>${formatMathHtml('Timescale $\\tau$ (Gyr)')}</span>
                <span class="mono" data-val="tauGyr">2.10</span>
              </div>
              <input type="range" data-slider="tauGyr" data-cursor="pointer" min="0.1" max="8.0" step="0.05" value="2.10" aria-label="SFH timescale tau" />
            </div>

            <div class="sps-slider-row" data-sfh-group="double_power_law">
              <div class="sps-slider-head">
                <span>${formatMathHtml('Falling Slope $\\alpha$')}</span>
                <span class="mono" data-val="alpha">18.0</span>
              </div>
              <input type="range" data-slider="alpha" data-cursor="pointer" min="0.5" max="60.0" step="0.5" value="18.0" aria-label="Falling slope alpha" />
            </div>

            <div class="sps-slider-row" data-sfh-group="double_power_law">
              <div class="sps-slider-head">
                <span>${formatMathHtml('Rising Slope $\\beta$')}</span>
                <span class="mono" data-val="beta">6.0</span>
              </div>
              <input type="range" data-slider="beta" data-cursor="pointer" min="0.5" max="30.0" step="0.5" value="6.0" aria-label="Rising slope beta" />
            </div>

            <div class="sps-slider-row" data-sfh-group="delayed_tau" style="display:none;">
              <div class="sps-slider-head">
                <span>${formatMathHtml('Age $t_{\\mathrm{age}}$ (Gyr)')}</span>
                <span class="mono" data-val="ageGyr">3.40</span>
              </div>
              <input type="range" data-slider="ageGyr" data-cursor="pointer" min="0.1" max="10.0" step="0.05" value="3.40" aria-label="SFH age" />
            </div>

            <div class="sps-section-head">Dust, Nebular &amp; Kinematics</div>

            <label class="sps-select-wrap" style="margin-bottom:6px;display:flex;justify-content:space-between;align-items:center;">
              <span class="sps-ctrl-label">Dust Law</span>
              <select class="sps-select" data-slot="dust-select" data-cursor="pointer" aria-label="Dust Attenuation Law">
                <option value="calzetti">Calzetti (2000)</option>
                <option value="salim">Salim et al. (2018)</option>
              </select>
            </label>

            <div class="sps-slider-row">
              <div class="sps-slider-head">
                <span>${formatMathHtml('Attenuation $A_V$ (mag)')}</span>
                <span class="mono" data-val="avMag">0.30</span>
              </div>
              <input type="range" data-slider="avMag" data-cursor="pointer" min="0.0" max="3.0" step="0.05" value="0.30" aria-label="Dust attenuation Av" />
            </div>

            <div class="sps-slider-row" data-dust-group="salim" style="display:none;">
              <div class="sps-slider-head">
                <span>${formatMathHtml('Salim Slope $\\delta$')}</span>
                <span class="mono" data-val="salimDelta">0.00</span>
              </div>
              <input type="range" data-slider="salimDelta" data-cursor="pointer" min="-0.6" max="0.4" step="0.05" value="0.00" aria-label="Salim slope delta" />
            </div>

            <div class="sps-slider-row" data-dust-group="salim" style="display:none;">
              <div class="sps-slider-head">
                <span>${formatMathHtml('UV Bump $B$')}</span>
                <span class="mono" data-val="salimBump">0.00</span>
              </div>
              <input type="range" data-slider="salimBump" data-cursor="pointer" min="0.0" max="4.0" step="0.1" value="0.0" aria-label="Salim 2175 A bump" />
            </div>

            <div class="sps-slider-row">
              <div class="sps-slider-head">
                <span>${formatMathHtml('Ionization $\\log_{10} U$')}</span>
                <span class="mono" data-val="logU">-3.30</span>
              </div>
              <input type="range" data-slider="logU" data-cursor="pointer" min="-4.0" max="-1.0" step="0.1" value="-3.3" aria-label="Nebular ionization parameter" />
            </div>

            <div class="sps-slider-row">
              <div class="sps-slider-head">
                <span>${formatMathHtml('Dispersion $\\sigma_v$ (km s$^{-1}$)')}</span>
                <span class="mono" data-val="veldispKms">245</span>
              </div>
              <input type="range" data-slider="veldispKms" data-cursor="pointer" min="30" max="450" step="5" value="245" aria-label="Velocity dispersion" />
            </div>

            <div class="sps-toggles">
              <label class="sps-check">
                <input type="checkbox" data-check="includeNebular" data-cursor="pointer" checked />
                <span>Nebular Emission</span>
              </label>
            </div>

            <div class="sps-slider-row" style="margin-top:8px;">
              <div class="sps-slider-head">
                <span>User Photometry / SED Data</span>
              </div>
              <input id="bagpipes-upload-input" type="file" accept="${TOOLKIT_UPLOAD_WITH_HDF5_ACCEPT}" data-input="upload-file" style="display:none;" aria-label="Upload user photometry or spectrum file" />
              <div style="display:flex;gap:6px;margin-top:4px;">
                <button type="button" class="sps-btn" data-action="upload-file" data-cursor="pointer" style="flex:1;">Upload CSV / FITS / HDF5</button>
                <button type="button" class="sps-btn" data-action="clear-upload" data-cursor="pointer" style="display:none;">Clear</button>
              </div>
              <div class="sps-card-meta mono" data-role="upload-status" style="margin-top:4px;white-space:normal;">No user dataset loaded</div>
            </div>
          </aside>

          <main class="sps-main">
            <section class="sps-kpi-strip" data-slot="kpi-strip" aria-label="Physical Diagnostics"></section>

            <section id="bagpipes-panel-joint" class="sps-panel active" data-panel="joint" role="tabpanel" aria-labelledby="bagpipes-tab-joint">
              <div class="sps-dual-grid">
                <div class="sps-canvas-card">
                  <div class="sps-card-head">
                    <span class="sps-card-title">${formatMathHtml('Rest-Frame Optical Spectrum ($\\sigma_v$ Broadened)')}</span>
                    <span class="sps-card-meta mono" data-slot="spec-meta">3400 to 7200 Å</span>
                  </div>
                  <div class="sps-canvas-wrap">
                    <canvas role="img" data-canvas="spectrum" data-cursor="crosshair" aria-label="Bagpipes spectrum plot"></canvas>
                  </div>
                </div>
                <div class="sps-canvas-card">
                  <div class="sps-card-head">
                    <span class="sps-card-title">${formatMathHtml('Observed-Frame Broadband Photometry ($F_\\nu$)')}</span>
                    <span class="sps-card-meta mono" data-slot="phot-meta">12 Bands (u to F444W)</span>
                  </div>
                  <div class="sps-canvas-wrap">
                    <canvas role="img" data-canvas="photometry" data-cursor="crosshair" aria-label="Bagpipes photometry plot"></canvas>
                  </div>
                </div>
              </div>

              <div class="sps-table-card">
                <div class="sps-card-head">
                  <span class="sps-card-title">Broadband Photometry</span>
                  <span class="sps-card-meta mono" data-slot="chi2-meta">--</span>
                </div>
                <div class="sps-table-scroll">
                  <table class="sps-table">
                    <thead>
                      <tr>
                        <th>Band</th>
                        <th>${formatMathHtml('$\\lambda_{\\mathrm{eff}}$ ($\\mu$m)')}</th>
                        <th>${formatMathHtml('$F_{\\nu,\\mathrm{mod}}$ ($\\mu$Jy)')}</th>
                        <th>${formatMathHtml('$F_{\\nu,\\mathrm{obs}}$ ($\\mu$Jy)')}</th>
                        <th>AB Mag</th>
                        <th>${formatMathHtml('Residual ($\\sigma$)')}</th>
                      </tr>
                    </thead>
                    <tbody data-slot="phot-tbody"></tbody>
                  </table>
                </div>
              </div>
            </section>

            <section id="bagpipes-panel-sfh" class="sps-panel" data-panel="sfh" role="tabpanel" aria-labelledby="bagpipes-tab-sfh">
              <div class="sps-canvas-card">
                <div class="sps-card-head">
                  <span class="sps-card-title">Star Formation History &amp; Cumulative Mass</span>
                  <span class="sps-card-meta mono" data-slot="sfh-meta">--</span>
                </div>
                <div class="sps-canvas-wrap">
                  <canvas role="img" data-canvas="sfh" data-cursor="crosshair" aria-label="Bagpipes star formation history plot"></canvas>
                </div>
              </div>

              <div class="sps-table-card">
                <div class="sps-card-head">
                  <span class="sps-card-title" data-quantity="posterior">Posterior (Laplace, 16th / 50th / 84th)</span>
                  <span class="sps-card-meta" data-slot="posterior-meta" data-tooltip="Fisher-matrix approximation on the preview model, fit to the mock spectrum and photometry">Fisher matrix on mock data</span>
                </div>
                <div class="sps-table-scroll">
                  <table class="sps-table">
                    <thead>
                      <tr>
                        <th>Parameter</th>
                        <th>16th</th>
                        <th>Median (50th)</th>
                        <th>84th</th>
                        <th>Unit</th>
                      </tr>
                    </thead>
                    <tbody data-slot="posterior-tbody"></tbody>
                  </table>
                </div>
              </div>
            </section>

            <section id="bagpipes-panel-script" class="sps-panel" data-panel="script" role="tabpanel" aria-labelledby="bagpipes-tab-script">
              <div class="sps-table-card" style="flex:1 1 auto;">
                <div class="sps-card-head">
                  <span class="sps-card-title">Canonical run_bagpipes.py</span>
                  <span class="sps-card-meta mono" data-slot="engine-meta" data-tooltip="${PREVIEW_MODEL_TOOLTIP}">Preview model</span>
                  <div style="display:flex;gap:6px;">
                    <button type="button" class="sps-btn" data-action="copy-python" data-cursor="pointer">Copy Script</button>
                    <button type="button" class="sps-btn" data-action="export-python" data-cursor="pointer">Download .py</button>
                    <button type="button" class="sps-btn" data-action="export-mock-spectrum" data-cursor="pointer" data-tooltip="Mock spectrum read by load_data (observed A, f_lambda, error)">Spectrum .txt</button>
                    <button type="button" class="sps-btn" data-action="export-mock-photometry" data-cursor="pointer" data-tooltip="Mock photometry read by load_data (uJy, error)">Photometry .txt</button>
                  </div>
                </div>
                <pre class="mono" data-slot="script-code" style="margin:0;padding:12px;overflow:auto;font-size:11.5px;line-height:1.45;color:var(--text-primary);max-height:460px;"></pre>
              </div>
            </section>

            <section id="bagpipes-panel-lab" class="sps-panel" data-panel="lab" role="tabpanel" aria-labelledby="bagpipes-tab-lab"></section>
          </main>
        </div>
      </div>
    `;

    this.statusEl = this.el.querySelector('[data-slot="status"]')!;
    this.engineMetaEl = this.el.querySelector('[data-slot="engine-meta"]')!;
    this.engineBadgeEl = this.el.querySelector('[data-slot="engine-badge"]');
    this.renderEngineBadge();
    this.kpiStripEl = this.el.querySelector('[data-slot="kpi-strip"]')!;
    this.posteriorTableBodyEl = this.el.querySelector('[data-slot="posterior-tbody"]')!;
    this.photTableBodyEl = this.el.querySelector('[data-slot="phot-tbody"]')!;
    this.scriptCodeEl = this.el.querySelector('[data-slot="script-code"]')!;
    this.specCanvas = this.el.querySelector('[data-canvas="spectrum"]')!;
    this.photCanvas = this.el.querySelector('[data-canvas="photometry"]')!;
    this.sfhCanvas = this.el.querySelector('[data-canvas="sfh"]')!;
  }

  private bindEvents(): void {
    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) {
        this.close();
        return;
      }
      const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-action], [data-tab]');
      if (!btn) return;
      const tab = btn.dataset.tab as BagpipesTabId | undefined;
      if (tab) {
        this.activeTab = tab;
        this.syncTabButtons();
        requestAnimationFrame(() => this.redrawActiveTab());
        return;
      }
      switch (btn.dataset.action) {
        case 'close':
          this.close();
          break;
        case 'install-env':
          void this.installManagedEnv();
          break;
        case 'run-upstream':
          void this.runUpstreamModel();
          break;
        case 'handoff-workbench':
          if (this.opts.onRunUpstream) {
            const pts = this.uploadedPoints ?? (this.data?.photometry ?? []).map((p) => ({
              label: p.band,
              wave_um: p.lambda_eff_um,
              flux_ujy: p.flux_obs_ujy,
              err_ujy: Math.max(p.flux_err_ujy, 1e-4),
            }));
            this.close({ silent: true });
            this.opts.onRunUpstream({ redshift: this.params.redshift, points: pts });
          }
          break;
        case 'upload-file':
          this.el.querySelector<HTMLInputElement>('[data-input="upload-file"]')?.click();
          break;
        case 'clear-upload':
          this.uploadedDataset = null;
          this.uploadedPoints = null;
          this.syncUploadUi();
          this.redrawActiveTab();
          break;
        case 'export-python': {
          const scriptText =
            this.activeEngineMode === 'upstream' && this.upstreamResult?.reproducible_script
              ? this.upstreamResult.reproducible_script
              : (this.data?.python_script ?? '');
          this.downloadTextFile('run_bagpipes.py', scriptText, 'text/x-python');
          break;
        }
        case 'export-csv':
          this.exportCsv();
          break;
        case 'export-json':
          this.exportJson();
          break;
        case 'copy-python':
          void this.copyScript();
          break;
        case 'export-bibtex':
          this.downloadTextFile('bagpipes_refs.bib', this.data?.bibtex ?? '', 'application/x-bibtex');
          break;
        case 'export-mock-spectrum':
          // File names match load_data(galaxy_id) in run_bagpipes.py.
          this.downloadTextFile(`${this.data?.request?.preset_id ?? 'custom'}_spectrum.txt`, this.data?.mock_spectrum_txt ?? '', 'text/plain');
          break;
        case 'export-mock-photometry':
          this.downloadTextFile(`${this.data?.request?.preset_id ?? 'custom'}_photometry.txt`, this.data?.mock_photometry_txt ?? '', 'text/plain');
          break;
      }
    });

    const presetSel = this.el.querySelector<HTMLSelectElement>('[data-slot="preset-select"]')!;
    presetSel.addEventListener('change', () => {
      const id = presetSel.value as BagpipesPresetId;
      this.preset = id;
      this.params = { ...BAGPIPES_PRESET_DEFAULTS[id] };
      this.syncControlsFromParams();
      this.scheduleRun();
    });

    const sfhSel = this.el.querySelector<HTMLSelectElement>('[data-slot="sfh-select"]')!;
    sfhSel.addEventListener('change', () => {
      this.params.sfhKind = sfhSel.value as BagpipesSfhKind;
      this.syncConditionalGroups();
      this.scheduleRun();
    });

    const dustSel = this.el.querySelector<HTMLSelectElement>('[data-slot="dust-select"]')!;
    dustSel.addEventListener('change', () => {
      this.params.dustLaw = dustSel.value as BagpipesDustLaw;
      this.syncConditionalGroups();
      this.scheduleRun();
    });

    const nebCheck = this.el.querySelector<HTMLInputElement>('[data-check="includeNebular"]')!;
    nebCheck.addEventListener('change', () => {
      this.params.includeNebular = nebCheck.checked;
      this.scheduleRun();
    });

    const uploadInput = this.el.querySelector<HTMLInputElement>('[data-input="upload-file"]');
    uploadInput?.addEventListener('change', () => {
      const file = uploadInput.files?.[0];
      uploadInput.value = '';
      if (file) void this.handleFileUpload(file);
    });

    this.el.querySelectorAll<HTMLInputElement>('input[data-slider]').forEach((input) => {
      input.addEventListener('input', () => {
        const key = input.dataset.slider as keyof PresetDefaults;
        const val = parseFloat(input.value);
        if (!Number.isFinite(val)) return;
        (this.params as unknown as Record<string, number>)[key] = val;
        this.updateSliderDisplay(key, val);
        this.scheduleRun();
      });
    });

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        if (this.openFlag) this.redrawActiveTab();
      });
    }

    this.syncControlsFromParams();
  }

  private syncControlsFromParams(): void {
    const sfhSel = this.el.querySelector<HTMLSelectElement>('[data-slot="sfh-select"]');
    if (sfhSel) sfhSel.value = this.params.sfhKind;
    const dustSel = this.el.querySelector<HTMLSelectElement>('[data-slot="dust-select"]');
    if (dustSel) dustSel.value = this.params.dustLaw;
    const nebCheck = this.el.querySelector<HTMLInputElement>('[data-check="includeNebular"]');
    if (nebCheck) nebCheck.checked = this.params.includeNebular;

    const numericKeys: (keyof PresetDefaults)[] = [
      'redshift',
      'log10MassFormed',
      'metallicityZsun',
      'tauGyr',
      'alpha',
      'beta',
      'ageGyr',
      'avMag',
      'salimDelta',
      'salimBump',
      'logU',
      'veldispKms',
    ];
    for (const key of numericKeys) {
      const val = this.params[key] as number;
      const slider = this.el.querySelector<HTMLInputElement>(`input[data-slider="${key}"]`);
      if (slider) slider.value = String(val);
      this.updateSliderDisplay(key, val);
    }
    this.syncConditionalGroups();
  }

  private syncConditionalGroups(): void {
    this.el.querySelectorAll<HTMLElement>('[data-sfh-group]').forEach((el) => {
      el.style.display = el.dataset.sfhGroup === this.params.sfhKind ? '' : 'none';
    });
    this.el.querySelectorAll<HTMLElement>('[data-dust-group]').forEach((el) => {
      el.style.display = el.dataset.dustGroup === this.params.dustLaw ? '' : 'none';
    });
  }

  private updateSliderDisplay(key: string, val: number): void {
    const span = this.el.querySelector<HTMLElement>(`[data-val="${key}"]`);
    if (!span) return;
    if (key === 'veldispKms') {
      span.textContent = String(Math.round(val));
    } else if (key === 'alpha' || key === 'beta') {
      span.textContent = val.toFixed(1);
    } else {
      span.textContent = val.toFixed(2);
    }
  }

  private syncTabButtons(): void {
    syncRovingTablistState(Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-tab]')), (btn) => btn.dataset.tab === this.activeTab);
    const isLab = this.activeTab === 'lab';
    this.el.querySelector('.sps-body')?.classList.toggle('sps-body-lab', isLab);
    if (this.engineBadgeEl) this.engineBadgeEl.hidden = isLab;
    this.el.querySelectorAll<HTMLElement>('[data-panel]').forEach((panel) => {
      panel.classList.toggle('active', panel.dataset.panel === this.activeTab);
    });
    if (isLab) {
      this.ensureLabViewMounted();
    }
  }

  private ensureLabViewMounted(): void {
    const host = this.el.querySelector<HTMLElement>('#bagpipes-panel-lab');
    if (!host) return;
    if (!this.labView) {
      this.labView = new LabView('bagpipes', {
        onNotify: this.opts.onNotify,
        onOpenBuiltin: () => {
          this.activeTab = 'joint';
          this.syncTabButtons();
          requestAnimationFrame(() => this.redrawActiveTab());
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

  private scheduleRun(): void {
    if (this.fetchTimer !== null) window.clearTimeout(this.fetchTimer);
    this.fetchTimer = window.setTimeout(() => {
      this.fetchTimer = null;
      void this.runModel();
    }, 90);
  }

  private currentProvenance() {
    const installed = Boolean(this.engineStatus?.external_available || this.sedEnvReady);
    return formatEngineProvenance({
      toolkitName: 'Bagpipes',
      packageLabel: 'bagpipes',
      envGroup: 'sed',
      activeMode: this.activeEngineMode,
      upstreamInstalled: installed,
      upstreamVersion: this.upstreamResult?.engine_version ?? this.engineStatus?.external_version ?? null,
    });
  }

  private renderEngineBadge(): void {
    const prov = this.currentProvenance();
    const tooltip = prov.isUpstream
      ? prov.tooltip
      : `${PREVIEW_MODEL_TOOLTIP} ${this.engineStatus?.note ?? ''}`.trim();
    if (this.engineBadgeEl) {
      this.engineBadgeEl.textContent = prov.badgeText;
      this.engineBadgeEl.dataset.tooltip = tooltip;
    }
    if (this.engineMetaEl) {
      this.engineMetaEl.textContent = prov.badgeText;
      this.engineMetaEl.dataset.tooltip = tooltip;
    }
    const installBtn = this.el.querySelector<HTMLButtonElement>('[data-action="install-env"]');
    if (installBtn) {
      installBtn.style.display = prov.installVisible ? 'inline-block' : 'none';
      installBtn.textContent = prov.installLabel;
      installBtn.disabled = this.installBusy;
    }
    const upstreamBtn = this.el.querySelector<HTMLButtonElement>('[data-action="run-upstream"]');
    if (upstreamBtn) {
      upstreamBtn.style.display = prov.upstreamInstalled ? 'inline-block' : 'none';
    }
  }

  private async handleFileUpload(file: File): Promise<void> {
    try {
      const ds = await parseUploadedToolkitFile(file);
      this.uploadedDataset = ds;
      this.uploadedPoints = extractPhotometryPointsFromDataset(ds);
      this.syncUploadUi();
      this.statusEl.textContent = `Loaded ${ds.summary}`;
      this.opts.onNotify?.('Loaded user photometry', ds.summary);
      this.redrawActiveTab();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.statusEl.textContent = `Upload failed: ${msg}`;
      this.opts.onNotify?.('Upload failed', msg);
    }
  }

  private syncUploadUi(): void {
    const st = this.el.querySelector<HTMLElement>('[data-role="upload-status"]');
    const clr = this.el.querySelector<HTMLButtonElement>('[data-action="clear-upload"]');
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

  private async installManagedEnv(): Promise<void> {
    if (this.installBusy) return;
    this.installBusy = true;
    this.renderEngineBadge();
    const res = await triggerToolkitEnvInstall({
      envGroup: 'sed',
      backendId: 'bagpipes',
      onProgress: (txt) => {
        this.statusEl.textContent = `Installing sed env: ${txt.slice(0, 64)}`;
      },
    });
    this.installBusy = false;
    if (res.ok) {
      this.engineStatusLoaded = false;
      this.opts.onNotify?.('Managed env installed', 'bagpipes ready in sed env');
      await this.loadEngineStatus();
    } else {
      this.statusEl.textContent = `Install failed: ${res.error ?? 'Unknown error'}`;
      this.renderEngineBadge();
    }
  }

  private async runUpstreamModel(): Promise<void> {
    const pts =
      this.uploadedPoints ??
      (this.data?.photometry ?? [])
        .filter((p) => p.flux_obs_ujy > 0)
        .map((p) => ({
          label: p.band,
          wave_um: p.lambda_eff_um,
          flux_ujy: p.flux_obs_ujy,
          err_ujy: Math.max(p.flux_err_ujy, 1e-4),
        }));
    if (pts.length === 0) {
      this.statusEl.textContent = 'Run preview or upload photometry before executing upstream Bagpipes.';
      return;
    }
    this.statusEl.textContent = 'Running real upstream Bagpipes in managed sed env...';
    const zLo = Math.max(0.01, Number((this.params.redshift - 0.5).toFixed(2)));
    const zHi = Number((this.params.redshift + 0.5).toFixed(2));
    const res = await runUpstreamSedEngine({
      engine: 'bagpipes',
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
      sfhModel: this.params.sfhKind === 'delayed_tau' ? 'delayed' : 'exponential',
      dustLaw: this.params.dustLaw === 'salim' ? 'Salim' : 'Calzetti',
    });
    if (res.ok && res.engine_mode === 'upstream') {
      this.upstreamResult = res;
      this.activeEngineMode = 'upstream';
      this.renderEngineBadge();
      if (res.reproducible_script) {
        this.scriptCodeEl.textContent = res.reproducible_script;
      }
      const bf = res.best_fit;
      this.statusEl.textContent = `Upstream Bagpipes v${res.engine_version ?? ''} (${res.sampler_used}): z=${bf?.z.toFixed(3) ?? '--'}, chi2=${res.chi2.toFixed(2)}`;
      this.redrawActiveTab();
      this.opts.onNotify?.(
        `Upstream Bagpipes v${res.engine_version ?? ''}`,
        `Reduced chi2 = ${res.reduced_chi2.toFixed(2)}`,
      );
    } else {
      this.activeEngineMode = engineModeOf(this.data);
      this.renderEngineBadge();
      this.statusEl.textContent = res.fallback_reason ?? res.error ?? 'Upstream Bagpipes fit unavailable';
      this.opts.onNotify?.('Bagpipes fit unavailable', this.statusEl.textContent);
    }
  }

  private exportJson(): void {
    if (!this.data) return;
    const prov = this.currentProvenance();
    exportToolkitJson(
      `bagpipes_${this.preset}_z${this.params.redshift.toFixed(2)}.json`,
      {
        toolkit: 'bagpipes',
        engine_mode: prov.mode,
        engine_label: prov.badgeText,
        env_group: 'sed',
        upstream_version: this.upstreamResult?.engine_version ?? this.engineStatus?.external_version ?? null,
        uploaded_file: this.uploadedDataset?.filename ?? null,
        uploaded_rows: this.uploadedDataset?.rowCount ?? 0,
      },
      this.params,
      this.upstreamResult ? { result: this.data, fit: this.upstreamResult } : this.data,
    );
    this.opts.onNotify?.('Exported Bagpipes JSON', prov.badgeText);
  }

  private exportCsv(): void {
    if (this.activeEngineMode === 'upstream' && this.upstreamResult?.obs_residuals?.length) {
      exportToolkitCsv(
        `bagpipes_${this.preset}_upstream_photometry.csv`,
        ['band', 'lambda_eff_um', 'flux_obs_ujy', 'flux_err_ujy', 'flux_model_ujy', 'residual_sigma', 'source'],
        this.upstreamResult.obs_residuals.map((p) => [
          p.label,
          p.wave_um,
          p.obs_ujy,
          p.err_ujy,
          p.model_ujy,
          p.residual_sigma,
          'upstream_bagpipes',
        ]),
      );
      this.opts.onNotify?.(
        'Exported Upstream Bagpipes CSV',
        `${this.upstreamResult.obs_residuals.length} bands`,
      );
      return;
    }
    if (!this.data) return;
    exportToolkitCsv(
      `bagpipes_${this.preset}_photometry.csv`,
      ['band', 'lambda_eff_um', 'flux_obs_ujy', 'flux_err_ujy', 'flux_model_ujy', 'residual_sigma'],
      this.data.photometry.map((p) => [
        p.band,
        p.lambda_eff_um,
        p.flux_obs_ujy,
        p.flux_err_ujy,
        p.flux_model_ujy,
        p.residual_sigma,
      ]),
    );
    this.opts.onNotify?.('Exported Bagpipes CSV', `${this.data.photometry.length} bands`);
  }

  private async loadEngineStatus(): Promise<void> {
    const seq = ++this.statusSeq;
    this.statusAbortController?.abort();
    const controller = new AbortController();
    this.statusAbortController = controller;
    try {
      const [resp, sedPkg, envReady] = await Promise.all([
        fetch(`${API_BASE}/api/toolkits/bagpipes/status`, {
          signal: controller.signal,
        }),
        probeUpstreamSedPackage('bagpipes', { signal: controller.signal }),
        isManagedEnvReady('sed', { signal: controller.signal }),
      ]);
      if (seq !== this.statusSeq || !this.openFlag || controller.signal.aborted) return;
      if (resp.ok) {
        const status = (await resp.json()) as BagpipesEngineStatus;
        if (seq !== this.statusSeq || !this.openFlag || controller.signal.aborted) return;
        this.engineStatus = status;
      }
      if (sedPkg?.installed && this.engineStatus) {
        this.engineStatus = {
          ...this.engineStatus,
          external_available: true,
          external_version: sedPkg.version ?? this.engineStatus.external_version,
        };
      }
      this.sedEnvReady = envReady || Boolean(sedPkg?.installed);
      this.engineStatusLoaded = true;
      this.renderEngineBadge();
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted || seq !== this.statusSeq || !this.openFlag) {
        return;
      }
      this.renderEngineBadge();
    } finally {
      if (this.statusAbortController === controller) {
        this.statusAbortController = null;
      }
    }
  }

  private renderColdSkeletons(): void {
    this.kpiStripEl.innerHTML = `<div style="grid-column:1 / -1">${renderSkeletonCardStack({
      label: 'Computing Bagpipes spectro-photometric diagnostics',
      cards: [{ titleWidth: 42, lineWidths: [74, 56], compact: true }],
    })}</div>`;
    this.photTableBodyEl.innerHTML = `<tr><td colspan="6">${renderSkeletonLines({
      label: 'Synthesizing Bagpipes broadband photometry table',
      widths: [64, 88, 76, 82],
      includeTitle: true,
    })}</td></tr>`;
    this.posteriorTableBodyEl.innerHTML = `<tr><td colspan="5">${renderSkeletonLines({
      label: 'Computing Bagpipes Laplace posterior summary',
      widths: [56, 84, 70, 78],
      includeTitle: true,
    })}</td></tr>`;
  }

  private clearColdSkeletonsOnError(): void {
    this.kpiStripEl.innerHTML = '';
    this.photTableBodyEl.innerHTML = '';
    this.posteriorTableBodyEl.innerHTML = '';
  }

  private async runModel(): Promise<void> {
    const seq = ++this.reqSeq;
    this.runAbortController?.abort();
    const controller = new AbortController();
    this.runAbortController = controller;
    if (!this.data) {
      this.renderColdSkeletons();
    }
    this.statusEl.textContent = 'Running...';
    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/bagpipes/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          preset_id: this.preset,
          redshift: this.params.redshift,
          sfh_kind: this.params.sfhKind,
          log10_mass_formed: this.params.log10MassFormed,
          metallicity_zsun: this.params.metallicityZsun,
          tau_gyr: this.params.tauGyr,
          alpha: this.params.alpha,
          beta: this.params.beta,
          age_gyr: this.params.ageGyr,
          include_nebular: this.params.includeNebular,
          log_u: this.params.logU,
          dust_law: this.params.dustLaw,
          av_mag: this.params.avMag,
          salim_delta: this.params.salimDelta,
          salim_bump: this.params.salimBump,
          dust_eta: this.params.dustEta,
          velocity_dispersion_kms: this.params.veldispKms,
          spec_snr: this.params.specSnr,
          phot_snr: this.params.photSnr,
        }),
      });
      if (!resp.ok) {
        const body = (await resp.json().catch(() => null)) as { error?: string } | null;
        throw new Error(body?.error ?? `HTTP ${resp.status}`);
      }
      const res = (await resp.json()) as BagpipesRunResult;
      if (seq !== this.reqSeq || !this.openFlag || controller.signal.aborted) return;
      this.data = res;
      this.upstreamResult = null; // a fit to the previous model's mock data
      this.activeEngineMode = engineModeOf(res);
      markQuantities(this.el, res);
      this.renderEngineBadge();
      const clamped = res.clamped ?? [];
      this.statusEl.textContent = clamped.length ? `${res.summary.quenching_state}, inputs clamped` : res.summary.quenching_state;
      if (clamped.length) this.statusEl.dataset.tooltip = `Clamped to the model range: ${clamped.join(', ')}`;
      else delete this.statusEl.dataset.tooltip;
      this.renderKpis(res.summary);
      this.renderTables(res);
      this.scriptCodeEl.textContent = res.python_script;
      this.redrawActiveTab();
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted || seq !== this.reqSeq || !this.openFlag) {
        return;
      }
      if (!this.data) {
        this.clearColdSkeletonsOnError();
      }
      this.statusEl.textContent = 'Error';
      this.opts.onNotify?.('Bagpipes model error', String(err));
    } finally {
      if (this.runAbortController === controller) {
        this.runAbortController = null;
      }
    }
  }

  private renderKpis(s: BagpipesSummary): void {
    this.kpiStripEl.innerHTML = `
      <div class="sps-kpi">
        <div class="sps-kpi-label">${formatMathHtml('$\\log_{10}(M_* / M_\\odot)$')}</div>
        <div class="sps-kpi-val mono">${fmtNum(s.log10_mstar_msun, 2)}</div>
        <div class="sps-kpi-sub">${formatMathHtml(`$R = ${fmtNum(s.return_fraction * 100, 0)}\\%$`)}</div>
      </div>
      <div class="sps-kpi">
        <div class="sps-kpi-label">${formatMathHtml('Age $t_{\\mathrm{mw}}$')}</div>
        <div class="sps-kpi-val mono">${fmtNum(s.mass_weighted_age_gyr, 2)} Gyr</div>
        <div class="sps-kpi-sub">${formatMathHtml(`$z_{\\mathrm{form}} = ${fmtNum(s.formation_redshift, 2)}$`)}</div>
      </div>
      <div class="sps-kpi">
        <div class="sps-kpi-label">${formatMathHtml('Quenching $\\Delta t_q$')}</div>
        <div class="sps-kpi-val mono">${fmtNum(s.quenching_timescale_gyr, 2)} Gyr</div>
        <div class="sps-kpi-sub">${escapeHtml(s.quenching_state)}</div>
      </div>
      <div class="sps-kpi">
        <div class="sps-kpi-label">${formatMathHtml('$\\mathrm{SFR}_{100}$')}</div>
        <div class="sps-kpi-val mono">${fmtNum(s.sfr_100myr_msun_yr, 1)}</div>
        <div class="sps-kpi-sub">${formatMathHtml('$M_\\odot\\,\\mathrm{yr}^{-1}$')}</div>
      </div>
      <div class="sps-kpi">
        <div class="sps-kpi-label">${formatMathHtml('$D_n(4000)$')}</div>
        <div class="sps-kpi-val mono">${fmtNum(s.dn4000, 2)}</div>
        <div class="sps-kpi-sub">${formatMathHtml(`$\\mathrm{H}\\delta_A = ${fmtNum(s.hdelta_a_angstrom, 1)}$ Å`)}</div>
      </div>
      <div class="sps-kpi">
        <div class="sps-kpi-label">${formatMathHtml('Reduced $\\chi^2_\\nu$')}</div>
        <div class="sps-kpi-val mono">${fmtNum(s.chi2_reduced, 2)}</div>
        <div class="sps-kpi-sub">${formatMathHtml(`$\\mathrm{EW}(\\mathrm{H}\\alpha) = ${fmtNum(s.ew_halpha_angstrom, 0)}$ Å`)}</div>
      </div>
    `;
  }

  private renderTables(res: BagpipesRunResult): void {
    const chiMeta = this.el.querySelector<HTMLElement>('[data-slot="chi2-meta"]');
    if (chiMeta) {
      chiMeta.innerHTML = formatMathHtml(
        `$\\chi^2_{\\mathrm{spec}} = ${fmtNum(res.summary.chi2_spec, 1)}$, $\\chi^2_{\\mathrm{phot}} = ${fmtNum(res.summary.chi2_phot, 1)}$`,
      );
    }
    const sfhMeta = this.el.querySelector<HTMLElement>('[data-slot="sfh-meta"]');
    if (sfhMeta) {
      sfhMeta.textContent = `Cosmic Age ${fmtNum(res.summary.cosmic_age_gyr, 2)} Gyr`;
    }

    this.photTableBodyEl.innerHTML = res.photometry
      .map(
        (p) => `
        <tr>
          <td><strong>${escapeHtml(p.band)}</strong></td>
          <td class="mono">${fmtNum(p.lambda_eff_um, 3)}</td>
          <td class="mono">${fmtNum(p.flux_model_ujy, 2)}</td>
          <td class="mono">${fmtNum(p.flux_obs_ujy, 2)}</td>
          <td class="mono">${fmtNum(p.ab_mag_model, 2)}</td>
          <td class="mono">${p.residual_sigma >= 0 ? '+' : ''}${fmtNum(p.residual_sigma, 2)}</td>
        </tr>`,
      )
      .join('');

    this.posteriorTableBodyEl.innerHTML = res.posterior
      .map(
        (p) => `
        <tr${p.constrained === false ? ` class="sps-row-prior" data-tooltip="${UNCONSTRAINED_TOOLTIP}"` : ''}>
          <td><strong>${formatBagpipesParamLabelHtml(p.name, p.label)}</strong></td>
          <td class="mono">${fmtNum(p.p16, 2)}</td>
          <td class="mono"><strong>${fmtNum(p.p50, 2)}</strong></td>
          <td class="mono">${fmtNum(p.p84, 2)}</td>
          <td>${formatBagpipesUnitHtml(p.unit)}</td>
        </tr>`,
      )
      .join('');
  }

  private getCanvasPalette() {
    const isLight = document.documentElement.dataset.theme === 'light';
    return {
      bg: isLight ? '#ffffff' : '#121620',
      grid: isLight ? 'rgba(15, 23, 42, 0.10)' : 'rgba(148, 163, 184, 0.14)',
      axis: isLight ? '#334155' : '#94a3b8',
      text: isLight ? '#0f172a' : '#e2e8f0',
      model: isLight ? '#0284c7' : '#38bdf8',
      obs: isLight ? '#475569' : '#cbd5e1',
      nebular: isLight ? '#d97706' : '#fbbf24',
      cum: isLight ? '#059669' : '#34d399',
      fill: isLight ? 'rgba(2, 132, 199, 0.14)' : 'rgba(56, 189, 248, 0.16)',
    };
  }

  private prepareCanvas(canvas: HTMLCanvasElement): { ctx: CanvasRenderingContext2D; w: number; h: number } | null {
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return null;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w: rect.width, h: rect.height };
  }

  private redrawActiveTab(): void {
    if (!this.data || this.activeTab === 'lab') return;
    if (this.activeTab === 'joint') {
      this.drawSpectrumPlot(this.data.spectrum);
      this.drawPhotometryPlot(this.data.photometry);
    } else if (this.activeTab === 'sfh') {
      this.drawSfhPlot(this.data.sfh, this.data.summary.cosmic_age_gyr);
    }
  }

  private drawSpectrumPlot(spec: BagpipesSpectrumPoint[]): void {
    const prep = this.prepareCanvas(this.specCanvas);
    if (!prep || spec.length < 2) return;
    const { ctx, w, h } = prep;
    const pal = this.getCanvasPalette();

    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 54, r: 16, t: 18, b: 36 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    const xMin = spec[0].lambda_rest_a;
    const xMax = spec[spec.length - 1].lambda_rest_a;
    let yMax = 0;
    for (const p of spec) {
      yMax = Math.max(yMax, p.flux_model_ujy, p.flux_obs_ujy);
    }
    yMax = Math.max(yMax * 1.12, 1e-3);

    const sx = (x: number) => pad.l + ((x - xMin) / (xMax - xMin)) * pw;
    const sy = (y: number) => pad.t + ph - (y / yMax) * ph;

    // Grid
    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const y = pad.t + (ph * i) / 4;
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(w - pad.r, y);
      ctx.stroke();
    }

    // Observed noisy spectrum
    ctx.strokeStyle = pal.obs;
    ctx.globalAlpha = 0.55;
    ctx.lineWidth = 1;
    ctx.beginPath();
    spec.forEach((p, idx) => {
      const x = sx(p.lambda_rest_a);
      const y = sy(p.flux_obs_ujy);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.globalAlpha = 1;

    // Nebular component
    ctx.strokeStyle = pal.nebular;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    spec.forEach((p, idx) => {
      const x = sx(p.lambda_rest_a);
      const y = sy(p.nebular_flux_ujy);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Model spectrum
    ctx.strokeStyle = pal.model;
    ctx.lineWidth = 2;
    ctx.beginPath();
    spec.forEach((p, idx) => {
      const x = sx(p.lambda_rest_a);
      const y = sy(p.flux_model_ujy);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Axes & labels
    ctx.strokeStyle = pal.axis;
    ctx.lineWidth = 1;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    ctx.fillStyle = pal.text;
    ctx.font = `11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    for (const tick of [3727, 4861, 5007, 6563]) {
      const tx = sx(tick);
      ctx.fillText(`${tick}`, tx, h - 18);
    }
    ctx.fillText('Rest Wavelength λ (Å)', pad.l + pw / 2, h - 5);

    ctx.save();
    ctx.translate(14, pad.t + ph / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText('Fν (μJy)', 0, 0);
    ctx.restore();
  }

  private drawPhotometryPlot(phot: BagpipesPhotometryPoint[]): void {
    const prep = this.prepareCanvas(this.photCanvas);
    if (!prep || phot.length < 2) return;
    const { ctx, w, h } = prep;
    const pal = this.getCanvasPalette();

    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 54, r: 16, t: 18, b: 36 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    const logXMin = Math.log10(0.3);
    const logXMax = Math.log10(5.2);
    let yMax = 0;
    for (const p of phot) {
      yMax = Math.max(yMax, p.flux_model_ujy, p.flux_obs_ujy + p.flux_err_ujy);
    }
    if (this.uploadedPoints) {
      for (const up of this.uploadedPoints) {
        yMax = Math.max(yMax, up.flux_ujy + up.err_ujy);
      }
    }
    if (this.upstreamResult?.engine_mode === 'upstream') {
      for (const sp of this.upstreamResult.sed_curve) {
        if (sp.wave_um >= 0.25 && sp.wave_um <= 5.5) {
          yMax = Math.max(yMax, sp.model_ujy);
        }
      }
    }
    yMax = Math.max(yMax * 1.15, 1e-3);

    const sx = (um: number) => pad.l + ((Math.log10(Math.max(um, 0.2)) - logXMin) / (logXMax - logXMin)) * pw;
    const sy = (y: number) => pad.t + ph - (y / yMax) * ph;

    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const y = pad.t + (ph * i) / 4;
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(w - pad.r, y);
      ctx.stroke();
    }

    // Model SED curve connecting broadband points
    ctx.strokeStyle = pal.model;
    ctx.lineWidth = 2;
    ctx.beginPath();
    phot.forEach((p, idx) => {
      const x = sx(p.lambda_eff_um);
      const y = sy(p.flux_model_ujy);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Observed photometry points with error bars
    for (const p of phot) {
      const x = sx(p.lambda_eff_um);
      const yObs = sy(p.flux_obs_ujy);
      const yHi = sy(p.flux_obs_ujy + p.flux_err_ujy);
      const yLo = sy(Math.max(0, p.flux_obs_ujy - p.flux_err_ujy));

      ctx.strokeStyle = pal.obs;
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.moveTo(x, yHi);
      ctx.lineTo(x, yLo);
      ctx.stroke();

      ctx.fillStyle = pal.nebular;
      ctx.beginPath();
      ctx.arc(x, yObs, 3.8, 0, Math.PI * 2);
      ctx.fill();
    }

    // Upstream Bagpipes SED curve overlay when executed
    if (this.upstreamResult?.engine_mode === 'upstream' && this.upstreamResult.sed_curve.length > 1) {
      ctx.strokeStyle = '#34d399';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      let started = false;
      for (const sp of this.upstreamResult.sed_curve) {
        if (sp.wave_um < 0.25 || sp.wave_um > 5.5) continue;
        const x = sx(sp.wave_um);
        const y = sy(sp.model_ujy);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
    }

    // Uploaded user photometry overlay
    if (this.uploadedPoints && this.uploadedPoints.length > 0) {
      ctx.fillStyle = '#34d399';
      ctx.strokeStyle = '#10b981';
      ctx.lineWidth = 1.4;
      for (const up of this.uploadedPoints) {
        if (up.wave_um < 0.2 || up.wave_um > 6.0) continue;
        const x = sx(up.wave_um);
        const y = sy(up.flux_ujy);
        ctx.beginPath();
        ctx.moveTo(x, sy(up.flux_ujy + up.err_ujy));
        ctx.lineTo(x, sy(Math.max(0, up.flux_ujy - up.err_ujy)));
        ctx.stroke();
        ctx.beginPath();
        ctx.rect(x - 3, y - 3, 6, 6);
        ctx.fill();
      }
    }

    ctx.strokeStyle = pal.axis;
    ctx.lineWidth = 1;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    ctx.fillStyle = pal.text;
    ctx.font = `11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    for (const tick of [0.4, 1.0, 2.0, 4.4]) {
      ctx.fillText(`${tick}`, sx(tick), h - 18);
    }
    ctx.fillText('Observed Wavelength λ (μm)', pad.l + pw / 2, h - 5);

    ctx.save();
    ctx.translate(14, pad.t + ph / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText('Fν (μJy)', 0, 0);
    ctx.restore();
  }

  private drawSfhPlot(sfh: BagpipesSfhPoint[], cosmicAgeGyr: number): void {
    const prep = this.prepareCanvas(this.sfhCanvas);
    if (!prep || sfh.length < 2) return;
    const { ctx, w, h } = prep;
    const pal = this.getCanvasPalette();

    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 56, r: 44, t: 18, b: 36 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    const xMax = Math.max(cosmicAgeGyr, 0.2);
    const yMax = Math.max(...sfh.map((p) => p.sfr_msun_yr), 1.0) * 1.12;

    const sx = (t: number) => pad.l + (t / xMax) * pw;
    const sy = (sfr: number) => pad.t + ph - (sfr / yMax) * ph;
    const syCum = (f: number) => pad.t + ph - f * ph;

    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const y = pad.t + (ph * i) / 4;
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(w - pad.r, y);
      ctx.stroke();
    }

    // Filled SFR curve
    ctx.fillStyle = pal.fill;
    ctx.beginPath();
    ctx.moveTo(sx(sfh[0].cosmic_time_gyr), pad.t + ph);
    for (const p of sfh) {
      ctx.lineTo(sx(p.cosmic_time_gyr), sy(p.sfr_msun_yr));
    }
    ctx.lineTo(sx(sfh[sfh.length - 1].cosmic_time_gyr), pad.t + ph);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = pal.model;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    sfh.forEach((p, idx) => {
      const x = sx(p.cosmic_time_gyr);
      const y = sy(p.sfr_msun_yr);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Cumulative mass fraction (dashed)
    ctx.strokeStyle = pal.cum;
    ctx.setLineDash([5, 4]);
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    sfh.forEach((p, idx) => {
      const x = sx(p.cosmic_time_gyr);
      const y = syCum(p.cumulative_mass_fraction);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.strokeStyle = pal.axis;
    ctx.lineWidth = 1;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    ctx.fillStyle = pal.text;
    ctx.font = `11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    for (let i = 0; i <= 4; i++) {
      const tv = (xMax * i) / 4;
      ctx.fillText(tv.toFixed(1), sx(tv), h - 18);
    }
    ctx.fillText('Cosmic Time t (Gyr)', pad.l + pw / 2, h - 5);

    ctx.save();
    ctx.translate(14, pad.t + ph / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText('SFR (M☉ yr⁻¹)', 0, 0);
    ctx.restore();
  }

  private async copyScript(): Promise<void> {
    const text =
      this.activeEngineMode === 'upstream' && this.upstreamResult?.reproducible_script
        ? this.upstreamResult.reproducible_script
        : (this.data?.python_script ?? '');
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      this.opts.onNotify?.('Copied run_bagpipes.py', 'Ready to run with Bagpipes');
    } catch {
      this.downloadTextFile('run_bagpipes.py', text, 'text/x-python');
    }
  }

  private downloadTextFile(filename: string, content: string, mime: string): void {
    if (!content) return;
    const blob = new Blob([content], { type: mime });
    triggerBlobDownload(blob, filename);
    this.opts.onNotify?.(`Exported ${filename}`);
  }
}
