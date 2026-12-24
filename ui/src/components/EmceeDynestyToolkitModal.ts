import '../styles/emcee-dynesty-toolkit-modal.css';
import { triggerBlobDownload } from '../lib/exportUtils';
import { API_BASE } from '../api/client';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { LabView } from './LabView';
import { observeElementResize, prepareHiDpiCanvas } from '../utils/canvasHiDpi';
import { escapeHtml } from '../utils/mathFormat';
import { iconSvg } from './IconSprite';
import { UI_SANS, UI_MONO } from '../utils/typography';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { consumeEscapeEvent } from '../lib/modalOverlayGuard';
import { setDetectedOnlyBadge } from '../lib/engineLabel';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
import {
  McmcSimRealToolsBar,
  type EngineProvenanceMode,
  type UploadedDatasetInspection,
  type UpstreamRunResponse,
} from '../lib/mcmcSimRealTools';
export type EmceeDynestyPresetId =
  | 'exoplanet_rv'
  | 'galaxy_rotation'
  | 'schechter_lf'
  | 'powerlaw_sed';

export type EmceeDynestyTabId = 'corner' | 'fit' | 'diagnostics' | 'export' | 'lab';

const EMCEE_AXIS_LABEL_MAP: Record<string, string> = {
  'log10 Wavelength (um)': 'log\u2081\u2080 \u03bb (\u03bcm)',
  'log10 nu F_nu (arb)': 'log\u2081\u2080 \u03bdF_\u03bd (arb)',
  'Absolute Magnitude M_r (mag)': 'Absolute Magnitude M\u1d63 (mag)',
  'Radial Velocity (m/s)': 'Radial Velocity (m s\u207b\u00b9)',
  'Circular Velocity (km/s)': 'Circular Velocity (km s\u207b\u00b9)',
};

const EMCEE_SYMBOL_MAP: Record<string, string> = {
  phi0: '\u03c6\u2080',
  'log M200': 'log\u2081\u2080 M\u2082\u2080\u2080',
  c200: 'c\u2082\u2080\u2080',
  v_disk: 'v(disk)',
  'log phi*': 'log\u2081\u2080 \u03c6*',
  alpha: '\u03b1',
  alpha_PL: '\u03b1(PL)',
  T_dust: 'T(dust)',
  'log A_dust': 'log\u2081\u2080 A(dust)',
};

export function formatEmceeCanvasLabel(raw: string): string {
  const trimmed = String(raw ?? '').trim();
  if (EMCEE_AXIS_LABEL_MAP[trimmed]) return EMCEE_AXIS_LABEL_MAP[trimmed];
  return trimmed
    .replace(/\blog10\b/g, 'log\u2081\u2080')
    .replace(/\bMpc\^-3\b/g, 'Mpc\u207b\u00b3')
    .replace(/\bmag\^-1\b/g, 'mag\u207b\u00b9')
    .replace(/\(um\)/g, '(\u03bcm)')
    .replace(/\bPhi\b/g, '\u03a6')
    .replace(/\bnu F_nu\b/g, '\u03bdF_\u03bd');
}

export function formatEmceeSymbol(raw: string): string {
  const trimmed = String(raw ?? '').trim();
  if (EMCEE_SYMBOL_MAP[trimmed]) return EMCEE_SYMBOL_MAP[trimmed];
  return trimmed
    .replace(/\bphi0\b/g, '\u03c6\u2080')
    .replace(/\balpha\b/g, '\u03b1')
    .replace(/\bphi\b/g, '\u03c6');
}

interface DataPoint {
  x: number;
  y_obs: number;
  y_err: number;
  y_true: number;
}

interface PredictivePoint {
  x: number;
  y_median: number;
  y_lo68: number;
  y_hi68: number;
  y_lo95: number;
  y_hi95: number;
  y_null: number;
}

interface ParameterPosterior {
  name: string;
  symbol: string;
  unit: string;
  prior_min: number;
  prior_max: number;
  truth: number;
  mcmc_median: number;
  mcmc_err_minus: number;
  mcmc_err_plus: number;
  mcmc_map: number;
  nested_median: number;
  nested_err_minus: number;
  nested_err_plus: number;
  r_hat: number;
  tau_int: number;
  ess: number;
  hist_centers: number[];
  mcmc_density: number[];
  nested_density: number[];
}

interface CornerPair2D {
  param_x: number;
  param_y: number;
  x_centers: number[];
  y_centers: number[];
  density: number[];
  grid_size: number;
  level_68: number;
  level_95: number;
  correlation: number;
}

interface TraceSeries {
  steps: number[];
  walkers: number[][][];
  burn_in_step: number;
}

interface NestedTracePoint {
  neg_ln_x: number;
  log_l: number;
  log_z: number;
  weight: number;
}

interface InferenceSummary {
  mcmc_acceptance_fraction: number;
  mcmc_max_r_hat: number;
  mcmc_mean_tau_int: number;
  mcmc_min_ess: number;
  mcmc_total_samples: number;
  mcmc_converged: boolean;
  nested_log_z: number;
  nested_log_z_err: number;
  nested_information_h: number;
  nested_iterations: number;
  nested_ess: number;
  null_log_z: number;
  delta_log_z: number;
  bayes_factor_interpretation: string;
  reduced_chi2: number;
  bic_model: number;
  bic_null: number;
  delta_bic: number;
}

interface EmceeDynestyResponse {
  preset_id: EmceeDynestyPresetId;
  preset_label: string;
  model: EmceeDynestyPresetId;
  x_label: string;
  y_label: string;
  null_model_label: string;
  n_walkers: number;
  n_steps: number;
  n_live: number;
  dynamic_nested: boolean;
  summary: InferenceSummary;
  parameters: ParameterPosterior[];
  corner_pairs: CornerPair2D[];
  data: DataPoint[];
  predictive: PredictivePoint[];
  trace: TraceSeries;
  nested_trace: NestedTracePoint[];
  python_script: string;
  bibtex: string;
}

interface EmceeDynestyBridgeStatus {
  toolkit: string;
  native_engine: string;
  native_available: boolean;
  external_engine: string;
  emcee_available: boolean;
  dynesty_available: boolean;
  external_available: boolean;
  emcee_version: string | null;
  dynesty_version: string | null;
  export_format: string;
  mode: string;
  message: string;
}

export interface EmceeDynestyParams {
  preset: EmceeDynestyPresetId | null;
  model: EmceeDynestyPresetId;
  nWalkers: number;
  nSteps: number;
  burnInFrac: number;
  stretchA: number;
  nLive: number;
  dlogzTol: number;
  dynamicNested: boolean;
  noiseScale: number;
  nData: number;
  seed: number;
}

export interface EmceeDynestyToolkitModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}

export interface EmceeDynestyOpenOptions {
  presetId?: string | null;
  preset?: string | null;
  popout?: boolean;
}

export const PRESET_DEFAULTS: Record<EmceeDynestyPresetId, EmceeDynestyParams> = {
  exoplanet_rv: {
    preset: 'exoplanet_rv',
    model: 'exoplanet_rv',
    nWalkers: 24,
    nSteps: 1200, // the server's limit; 360 left no preset converged
    burnInFrac: 0.3,
    stretchA: 2.0,
    nLive: 60,
    dlogzTol: 0.1,
    dynamicNested: true,
    noiseScale: 1.0,
    nData: 24,
    seed: 42,
  },
  galaxy_rotation: {
    preset: 'galaxy_rotation',
    model: 'galaxy_rotation',
    nWalkers: 24,
    nSteps: 1200,
    burnInFrac: 0.3,
    stretchA: 2.0,
    nLive: 60,
    dlogzTol: 0.1,
    dynamicNested: true,
    noiseScale: 1.0,
    nData: 22,
    seed: 108,
  },
  schechter_lf: {
    preset: 'schechter_lf',
    model: 'schechter_lf',
    nWalkers: 24,
    nSteps: 1200,
    burnInFrac: 0.3,
    stretchA: 2.0,
    nLive: 60,
    dlogzTol: 0.1,
    dynamicNested: true,
    noiseScale: 1.0,
    nData: 20,
    seed: 256,
  },
  powerlaw_sed: {
    preset: 'powerlaw_sed',
    model: 'powerlaw_sed',
    nWalkers: 24,
    nSteps: 1200,
    burnInFrac: 0.3,
    stretchA: 2.0,
    nLive: 60,
    dlogzTol: 0.1,
    dynamicNested: true,
    noiseScale: 1.0,
    nData: 24,
    seed: 512,
  },
};

export function normalizePresetId(raw: string | null | undefined): EmceeDynestyPresetId | null {
  if (!raw) return null;
  const key = raw.trim().toLowerCase().replace(/-/g, '_');
  if (key === 'exoplanet_rv' || key === 'rv' || key === 'kepler') return 'exoplanet_rv';
  if (key === 'galaxy_rotation' || key === 'rotation_curve' || key === 'nfw_rotation') {
    return 'galaxy_rotation';
  }
  if (key === 'schechter_lf' || key === 'schechter') return 'schechter_lf';
  if (key === 'powerlaw_sed' || key === 'sed' || key === 'power_law_sed') return 'powerlaw_sed';
  return null;
}

export function fmtFinite(val: number, digits = 2, fallback = '--'): string {
  if (!Number.isFinite(val)) return fallback;
  return val.toFixed(digits);
}

export function fmtSigned(val: number, digits = 2, fallback = '--'): string {
  if (!Number.isFinite(val)) return fallback;
  return `${val >= 0 ? '+' : ''}${val.toFixed(digits)}`;
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export class EmceeDynestyToolkitModal {
  public readonly el: HTMLDivElement;
  private focusTrap: ModalFocusTrap | null = null;
  private readonly opts: EmceeDynestyToolkitModalOptions;
  private dialog: HTMLDivElement | null = null;
  private previouslyFocused: HTMLElement | null = null;
  private isOpen = false;
  private activeTab: EmceeDynestyTabId = 'corner';
  private labView: LabView | null = null;
  private params: EmceeDynestyParams = { ...PRESET_DEFAULTS.exoplanet_rv };
  private lastResponse: EmceeDynestyResponse | null = null;
  private lastBridgeStatus: EmceeDynestyBridgeStatus | null = null;
  private uploadedDataset: UploadedDatasetInspection | null = null;
  private uploadedPoints: DataPoint[] = [];
  private lastUpstreamResult: UpstreamRunResponse | null = null;
  private runAbort: AbortController | null = null;
  private statusAbort: AbortController | null = null;
  private runGeneration = 0;
  private statusGeneration = 0;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private keydownHandler: ((e: KeyboardEvent) => void) | null = null;
  private resizeHandler: (() => void) | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private unbindTablist: (() => void) | null = null;
  private realToolsBar: McmcSimRealToolsBar | null = null;

  constructor(opts: EmceeDynestyToolkitModalOptions = {}) {
    this.opts = opts;
    this.el = document.createElement('div');
    this.el.className = 'modal-overlay emcee-dynesty-overlay';
    this.el.setAttribute('aria-hidden', 'true');
  }

  public open(openOpts?: EmceeDynestyOpenOptions): void {
    const requestedPreset = normalizePresetId(openOpts?.presetId ?? openOpts?.preset ?? null);
    if (requestedPreset) {
      this.params = { ...PRESET_DEFAULTS[requestedPreset] };
    }

    if (!this.dialog) {
      this.mount();
      this.resizeObserver?.disconnect();
      this.resizeObserver = observeElementResize(this.dialog, () => {
        if (this.isOpen && this.lastResponse && this.activeTab !== 'lab') this.renderActiveCanvas();
      });
    }
    if (!this.dialog) return;

    if (!this.isOpen) {
      this.previouslyFocused =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }
    this.isOpen = true;
    this.el.classList.add('open');
    (this.focusTrap ??= new ModalFocusTrap(this.el)).activate();
    this.el.setAttribute('aria-hidden', 'false');
    this.attachGlobalListeners();
    this.syncControlsFromParams();
    this.updateTabUi();

    const firstFocusable = this.dialog.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
    (firstFocusable ?? this.dialog).focus();

    void this.fetchStatus();
    void this.realToolsBar?.refreshEnvStatus();
    void this.runInference();
  }

  public close(opts?: { silent?: boolean }): void {
    this.disposeLabView();
    this.focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!this.isOpen) return;
    this.isOpen = false;
    this.cancelPendingWork();
    this.setColdLoading(false);
    this.detachGlobalListeners();
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    if (this.previouslyFocused && document.contains(this.previouslyFocused)) {
      this.previouslyFocused.focus();
    }
    this.previouslyFocused = null;
    this.opts.onClose?.();
  }

  public destroy(): void {
    this.disposeLabView();
    this.focusTrap?.destroy();
    this.cancelPendingWork();
    this.detachGlobalListeners();
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    if (this.unbindTablist) {
      this.unbindTablist();
      this.unbindTablist = null;
    }
    this.realToolsBar?.dispose();
    this.realToolsBar = null;
    this.el.remove();
    this.dialog = null;
    this.isOpen = false;
  }

  private cancelPendingWork(): void {
    this.runGeneration += 1;
    this.statusGeneration += 1;
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.runAbort?.abort();
    this.runAbort = null;
    this.statusAbort?.abort();
    this.statusAbort = null;
  }

  private attachGlobalListeners(): void {
    if (!this.keydownHandler) {
      this.keydownHandler = (e: KeyboardEvent) => {
        if (!this.isOpen || !this.dialog) return;
        if (!e.defaultPrevented && e.key === 'Escape') {
          consumeEscapeEvent(e);
          e.preventDefault();
          e.stopPropagation();
          e.stopImmediatePropagation();
          this.close();
          return;
        }
        if (e.key === 'Tab') {
          const focusables = Array.from(
            this.dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
          ).filter((el) => el.offsetParent !== null);
          if (focusables.length === 0) return;
          const first = focusables[0];
          const last = focusables[focusables.length - 1];
          const active = document.activeElement;
          const inside = active !== null && this.dialog.contains(active);
          if (e.shiftKey && (!inside || active === first)) {
            e.preventDefault();
            last.focus();
          } else if (!e.shiftKey && (!inside || active === last)) {
            e.preventDefault();
            first.focus();
          }
        }
      };
      document.addEventListener('keydown', this.keydownHandler);
    }

    if (!this.resizeHandler) {
      this.resizeHandler = () => {
        if (this.isOpen && this.lastResponse && this.activeTab !== 'lab') {
          this.renderActiveCanvas();
        }
      };
      window.addEventListener('resize', this.resizeHandler);
    }
  }

  private detachGlobalListeners(): void {
    if (this.keydownHandler) {
      document.removeEventListener('keydown', this.keydownHandler);
      this.keydownHandler = null;
    }
    if (this.resizeHandler) {
      window.removeEventListener('resize', this.resizeHandler);
      this.resizeHandler = null;
    }
  }

  private mount(): void {
    const dialog = document.createElement('div');
    dialog.className = 'modal-dialog emcee-dynesty-dialog';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-label', 'emcee / dynesty Bayesian MCMC and Nested Sampling');
    dialog.tabIndex = -1;

    if (typeof document !== 'undefined' && typeof document.getElementById === 'function' && document.head && !document.getElementById('cgs-emcee-dynesty-responsive-styles')) {
      const style = document.createElement('style');
      style.id = 'cgs-emcee-dynesty-responsive-styles';
      style.textContent = `
        .emcee-dynesty-dialog .btn-icon { min-width: 28px; min-height: 28px; }
        .emcee-dynesty-dialog .btn-primary,
        .emcee-dynesty-dialog .btn-secondary,
        .emcee-dynesty-main .tablist-bar button[role="tab"],
        .emcee-dynesty-sidebar .control-select,
        .emcee-dynesty-sidebar .checkbox-row { min-height: 28px; }
        .ed-canvas-stage { position: relative; }
        .ed-plot-skeleton {
          position: absolute;
          inset: 8px;
          z-index: 2;
          display: flex;
          align-items: center;
          padding: 12px;
          border-radius: 6px;
          background: var(--bg-canvas, #0d1117);
        }
        [data-theme='light'] .ed-plot-skeleton { background: #f7f7f2; }
        .ed-plot-skeleton[hidden],
        .ed-kpi-skeleton[hidden] { display: none; }
        @media (max-width: 900px) {
          .emcee-dynesty-body { grid-template-columns: 1fr !important; overflow-y: auto; }
          .emcee-dynesty-sidebar { max-height: 320px; border-right: none !important; border-bottom: 1px solid var(--border-hairline, rgba(148, 163, 184, 0.2)); }
          .emcee-dynesty-body .kpi-strip { grid-template-columns: repeat(2, minmax(0, 1fr)) !important; }
        }
      `;
      document.head.appendChild(style);
    }
    dialog.innerHTML = `
      <div class="modal-header emcee-dynesty-header">
        <div class="modal-title-group">
          <span class="modal-icon">${iconSvg('scatter', 18)}</span>
          <div>
            <h2>emcee / dynesty Bayesian Sampling</h2>
            <p class="modal-subtitle">Affine-invariant ensemble MCMC and dynamic nested sampling evidence</p>
          </div>
        </div>
        <div class="emcee-dynesty-header-actions">
          <span class="toolkit-status-pill" data-role="bridge-pill">Analytical Preview</span>
          <button type="button" class="btn-icon" data-action="close" data-cursor="pointer" aria-label="Close Bayesian">&times;</button>
        </div>
      </div>
      <div data-role="realtools-slot"></div>

      <div class="emcee-dynesty-body">
        <aside class="emcee-dynesty-sidebar" aria-label="Sampler and Model Controls">
          <div class="control-section">
            <label class="control-label" for="ed-preset-select">Astrophysics Model</label>
            <select id="ed-preset-select" class="control-select" data-control="preset" data-cursor="pointer">
              <option value="exoplanet_rv">Exoplanet Radial Velocity (Keplerian)</option>
              <option value="galaxy_rotation">Galaxy Rotation Curve (NFW + Disk)</option>
              <option value="schechter_lf">Schechter Luminosity Function</option>
              <option value="powerlaw_sed">Power-Law + Modified Blackbody SED</option>
            </select>
          </div>

          <div class="control-section">
            <div class="control-section-title">emcee Ensemble MCMC</div>
            <label class="slider-row">
              <span>Walkers <strong data-val="nWalkers">24</strong></span>
              <input type="range" min="12" max="48" step="2" value="24" data-param="nWalkers" data-cursor="pointer" />
            </label>
            <label class="slider-row">
              <span>Steps <strong data-val="nSteps">1200</strong></span>
              <input type="range" min="120" max="1200" step="40" value="1200" data-param="nSteps" data-cursor="pointer" />
            </label>
            <label class="slider-row">
              <span>Burn-in Fraction <strong data-val="burnInFrac">0.30</strong></span>
              <input type="range" min="0.10" max="0.55" step="0.05" value="0.30" data-param="burnInFrac" data-cursor="pointer" />
            </label>
            <label class="slider-row">
              <span>Stretch Scale a <strong data-val="stretchA">2.00</strong></span>
              <input type="range" min="1.30" max="3.50" step="0.10" value="2.00" data-param="stretchA" data-cursor="pointer" />
            </label>
          </div>

          <div class="control-section">
            <div class="control-section-title">dynesty Nested Sampling</div>
            <label class="slider-row">
              <span>Live Points <strong data-val="nLive">60</strong></span>
              <input type="range" min="24" max="140" step="4" value="60" data-param="nLive" data-cursor="pointer" />
            </label>
            <label class="slider-row">
              <span>dln(Z) Tolerance <strong data-val="dlogzTol">0.10</strong></span>
              <input type="range" min="0.02" max="0.50" step="0.02" value="0.10" data-param="dlogzTol" data-cursor="pointer" />
            </label>
            <label class="checkbox-row" data-cursor="pointer">
              <input type="checkbox" checked data-param="dynamicNested" data-cursor="pointer" />
              <span>Dynamic Nested Refinement</span>
            </label>
          </div>

          <div class="control-section">
            <div class="control-section-title">Mock Observations</div>
            <label class="slider-row">
              <span>Noise Scale <strong data-val="noiseScale">1.00</strong></span>
              <input type="range" min="0.40" max="2.20" step="0.10" value="1.00" data-param="noiseScale" data-cursor="pointer" />
            </label>
            <label class="slider-row">
              <span>Data Points <strong data-val="nData">24</strong></span>
              <input type="range" min="12" max="48" step="2" value="24" data-param="nData" data-cursor="pointer" />
            </label>
          </div>

          <div class="control-actions">
            <button type="button" class="btn-primary" data-action="run" data-cursor="pointer">Run</button>
            <button type="button" class="btn-secondary" data-action="reseed" data-cursor="pointer">New Seed</button>
          </div>
        </aside>

        <section class="emcee-dynesty-main">
          <div class="ed-kpi-skeleton" data-role="kpi-skeleton" hidden></div>
          <div class="kpi-strip" data-role="kpi-strip" aria-live="polite">
            <div class="kpi-card">
              <span class="kpi-label">Evidence ln(Z)</span>
              <strong class="kpi-value" data-kpi="logZ">--</strong>
            </div>
            <div class="kpi-card">
              <span class="kpi-label">Bayes Factor &Delta; ln(Z)</span>
              <strong class="kpi-value" data-kpi="deltaLogZ">--</strong>
            </div>
            <div class="kpi-card">
              <span class="kpi-label">Max R-hat</span>
              <strong class="kpi-value" data-kpi="rHat">--</strong>
            </div>
            <div class="kpi-card">
              <span class="kpi-label">Mean &tau;<sub>int</sub></span>
              <strong class="kpi-value" data-kpi="tauInt">--</strong>
            </div>
            <div class="kpi-card">
              <span class="kpi-label">Acceptance</span>
              <strong class="kpi-value" data-kpi="acceptance">--</strong>
            </div>
            <div class="kpi-card">
              <span class="kpi-label">Reduced &chi;<sup>2</sup></span>
              <strong class="kpi-value" data-kpi="chi2">--</strong>
            </div>
          </div>

          <div class="tablist-bar" role="tablist" aria-label="Bayesian Studio Views" data-role="tablist">
            <button type="button" role="tab" id="ed-tab-corner" aria-selected="true" aria-controls="ed-panel-corner" data-tab="corner" data-cursor="pointer" tabindex="0">Corner Posteriors</button>
            <button type="button" role="tab" id="ed-tab-fit" aria-selected="false" aria-controls="ed-panel-fit" data-tab="fit" data-cursor="pointer" tabindex="-1">Model Fit</button>
            <button type="button" role="tab" id="ed-tab-diagnostics" aria-selected="false" aria-controls="ed-panel-diagnostics" data-tab="diagnostics" data-cursor="pointer" tabindex="-1">Chains & Evidence</button>
            <button type="button" role="tab" id="ed-tab-export" aria-selected="false" aria-controls="ed-panel-export" data-tab="export" data-cursor="pointer" tabindex="-1">Python & BibTeX</button>
            <button type="button" role="tab" id="ed-tab-lab" aria-selected="false" aria-controls="ed-panel-lab" data-tab="lab" data-cursor="pointer" tabindex="-1" data-tooltip="Runs emcee or dynesty on your data table or parameters">Your data</button>
          </div>

          <div class="emcee-dynesty-panels">
            <div id="ed-panel-corner" role="tabpanel" aria-labelledby="ed-tab-corner" data-panel="corner">
              <div class="ed-canvas-stage">
                <div class="ed-plot-skeleton" data-role="corner-skeleton" hidden></div>
                <canvas role="img" class="studio-canvas" data-canvas="corner" data-cursor="crosshair" width="680" height="440" aria-label="Emcee Dynesty corner posterior plot"></canvas>
              </div>
              <div class="param-table-wrap" data-role="param-table"></div>
            </div>
            <div id="ed-panel-fit" role="tabpanel" aria-labelledby="ed-tab-fit" data-panel="fit" hidden>
              <div class="ed-canvas-stage">
                <div class="ed-plot-skeleton" data-role="fit-skeleton" hidden></div>
                <canvas role="img" class="studio-canvas" data-canvas="fit" data-cursor="crosshair" width="680" height="440" aria-label="Emcee Dynesty fit plot"></canvas>
              </div>
              <div class="evidence-banner" data-role="evidence-banner"></div>
            </div>
            <div id="ed-panel-diagnostics" role="tabpanel" aria-labelledby="ed-tab-diagnostics" data-panel="diagnostics" hidden>
              <div class="ed-canvas-stage">
                <div class="ed-plot-skeleton" data-role="diagnostics-skeleton" hidden></div>
                <canvas role="img" class="studio-canvas" data-canvas="diagnostics" data-cursor="crosshair" width="680" height="440" aria-label="Emcee Dynesty diagnostics plot"></canvas>
              </div>
            </div>
            <div id="ed-panel-export" role="tabpanel" aria-labelledby="ed-tab-export" data-panel="export" hidden>
              <div class="export-toolbar">
                <button type="button" class="btn-secondary" data-action="copy-script" data-cursor="pointer">Copy run_emcee_dynesty.py</button>
                <button type="button" class="btn-secondary" data-action="download-script" data-cursor="pointer">Download Script</button>
                <button type="button" class="btn-secondary" data-action="copy-bibtex" data-cursor="pointer">Copy BibTeX</button>
              </div>
              <pre class="code-preview" data-role="script-preview"></pre>
              <pre class="code-preview" data-role="bibtex-preview"></pre>
            </div>
            <div id="ed-panel-lab" role="tabpanel" aria-labelledby="ed-tab-lab" data-panel="lab" hidden></div>
          </div>
        </section>
      </div>
    `;

    this.el.appendChild(dialog);
    if (!this.el.isConnected) {
      document.body.appendChild(this.el);
    }
    this.dialog = dialog;
    const rtSlot = dialog.querySelector<HTMLElement>('[data-role="realtools-slot"]');
    if (rtSlot) {
      this.realToolsBar = new McmcSimRealToolsBar({
        toolkit: 'emcee-dynesty',
        envGroup: 'cgm',
        upstreamLabel: 'emcee + dynesty',
        acceptExtensions: ['.csv', '.tsv', '.txt', '.dat', '.ecsv', '.fits', '.fit', '.hdf5', '.h5'],
        uploadHint: 'CSV / FITS / HDF5',
        getParams: () => ({
          preset: this.params.preset,
          model: this.params.model,
          n_walkers: this.params.nWalkers,
          n_steps: this.params.nSteps,
          burn_in_frac: this.params.burnInFrac,
          stretch_a: this.params.stretchA,
          n_live: this.params.nLive,
          dlogz_tol: this.params.dlogzTol,
          dynamic_nested: this.params.dynamicNested,
          seed: this.params.seed,
        }),
        getScriptExport: (upload, upstreamResult) => {
          const activeUpstream = upstreamResult ?? this.lastUpstreamResult;
          if ((activeUpstream?.engine_mode === 'upstream' && activeUpstream.result) || upload) {
            return {
              filename: 'run_emcee_dynesty.py',
              content: this.buildUpstreamPythonScript(upload, activeUpstream),
            };
          }
          return this.lastResponse
            ? { filename: 'run_emcee_dynesty.py', content: this.lastResponse.python_script }
            : null;
        },
        getJsonExport: () =>
          this.lastResponse || this.lastUpstreamResult
            ? { filename: `emcee_dynesty_${this.params.model}.json`, data: this.lastResponse }
            : null,
        getCsvExport: (_upload, upstreamResult) => {
          const activeUpstream = upstreamResult ?? this.lastUpstreamResult;
          if (activeUpstream?.engine_mode === 'upstream' && activeUpstream.result) {
            const parsed = this.extractUpstreamRows(activeUpstream.result);
            if (parsed.length > 0) {
              const modelName =
                typeof activeUpstream.result.model === 'string'
                  ? activeUpstream.result.model
                  : this.params.model;
              return {
                filename: `emcee_dynesty_${modelName}_upstream_posteriors.csv`,
                headers: [
                  'parameter',
                  'symbol',
                  'unit',
                  'emcee_q16',
                  'emcee_median',
                  'emcee_q84',
                  'dynesty_q16',
                  'dynesty_median',
                  'dynesty_q84',
                ],
                rows: parsed.map((r) => [
                  r.name,
                  r.symbol,
                  r.unit,
                  r.emceeQ16,
                  r.emceeQ50,
                  r.emceeQ84,
                  r.dynestyQ16,
                  r.dynestyQ50,
                  r.dynestyQ84,
                ]),
              };
            }
          }
          if (!this.lastResponse) return null;
          return {
            filename: `emcee_dynesty_${this.params.model}_posteriors.csv`,
            headers: ['parameter', 'symbol', 'unit', 'truth', 'mcmc_median', 'mcmc_err_minus', 'mcmc_err_plus', 'nested_median', 'r_hat', 'ess'],
            rows: this.lastResponse.parameters.map((p) => [
              p.name,
              p.symbol,
              p.unit,
              p.truth,
              p.mcmc_median,
              p.mcmc_err_minus,
              p.mcmc_err_plus,
              p.nested_median,
              p.r_hat,
              p.ess,
            ]),
          };
        },
        onUploadChanged: (upload) => {
          this.uploadedDataset = upload;
          this.uploadedPoints = this.extractUploadPreviewPoints(upload);
          if (!upload) {
            this.lastUpstreamResult = null;
            this.applyBridgePill('analytical_preview');
            if (this.lastResponse) {
              this.renderResults(this.lastResponse);
            }
            return;
          }
          const scriptPreview = this.dialog?.querySelector<HTMLElement>('[data-role="script-preview"]');
          if (scriptPreview) {
            scriptPreview.textContent = this.buildUpstreamPythonScript(upload, this.lastUpstreamResult);
          }
          const banner = this.dialog?.querySelector<HTMLElement>('[data-role="evidence-banner"]');
          if (banner && !this.lastUpstreamResult) {
            banner.textContent = `Uploaded ${upload.filename} (${upload.row_count} rows); click Run Upstream to fit with emcee + dynesty.`;
          }
          this.renderActiveCanvas();
        },
        onUpstreamResult: (res) => {
          if (res.engine_mode === 'upstream' && res.result) {
            this.lastUpstreamResult = res;
            this.renderUpstreamResults(res);
          } else {
            this.lastUpstreamResult = null;
            this.applyBridgePill('analytical_preview');
            if (this.lastResponse) {
              this.renderResults(this.lastResponse);
            }
          }
        },
        onStatusChanged: (mode, label) => {
          this.applyBridgePill(mode, label);
        },
        onNotify: (msg, detail) => this.opts.onNotify?.(msg, detail),
      });
      rtSlot.appendChild(this.realToolsBar.el);
    }

    this.bindEvents();
  }

  private bindEvents(): void {
    if (!this.dialog) return;

    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) {
        this.close();
      }
    });

    this.dialog.querySelector('[data-action="close"]')?.addEventListener('click', () => {
      this.close();
    });

    this.dialog.querySelector('[data-action="run"]')?.addEventListener('click', () => {
      void this.runInference();
    });

    this.dialog.querySelector('[data-action="reseed"]')?.addEventListener('click', () => {
      this.params.preset = null;
      this.params.seed = (this.params.seed + 7919) % 100000;
      void this.runInference();
    });

    const presetSelect = this.dialog.querySelector<HTMLSelectElement>('[data-control="preset"]');
    presetSelect?.addEventListener('change', () => {
      const next = normalizePresetId(presetSelect.value) ?? 'exoplanet_rv';
      this.params = { ...PRESET_DEFAULTS[next] };
      this.syncControlsFromParams();
      void this.runInference();
    });

    const inputs = this.dialog.querySelectorAll<HTMLInputElement>('[data-param]');
    inputs.forEach((input) => {
      input.addEventListener('input', () => {
        const key = input.dataset.param as keyof EmceeDynestyParams | undefined;
        if (!key) return;
        // Manual edit clears preset to null so backend preserves explicit slider values
        this.params.preset = null;
        if (input.type === 'checkbox') {
          (this.params as unknown as Record<string, unknown>)[key] = input.checked;
        } else {
          const val = Number(input.value);
          if (Number.isFinite(val)) {
            (this.params as unknown as Record<string, unknown>)[key] = val;
          }
        }
        this.updateValueBadges();
        this.scheduleDebouncedRun();
      });
    });

    const tablist = this.dialog.querySelector<HTMLElement>('[data-role="tablist"]');
    const tabs = Array.from(this.dialog.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    if (tablist && tabs.length > 0) {
      this.unbindTablist = bindRovingTablist(tablist, '[role="tab"]');
      tabs.forEach((tab) => {
        tab.addEventListener('click', () => {
          const id = tab.dataset.tab as EmceeDynestyTabId | undefined;
          if (!id) return;
          this.activeTab = id;
          this.updateTabUi();
          this.renderActiveCanvas();
        });
      });
    }

    this.dialog.querySelector('[data-action="copy-script"]')?.addEventListener('click', () => {
      const scriptText = this.getActiveScriptText();
      if (!scriptText) return;
      const write = navigator.clipboard?.writeText(scriptText);
      if (write) {
        void write
          .then(() => {
            this.opts.onNotify?.('Copied run_emcee_dynesty.py', 'Ready for local Python emcee/dynesty');
          })
          .catch(() => {
            this.opts.onNotify?.('Clipboard permission denied', 'Copy manually from the script pane');
          });
      } else {
        this.opts.onNotify?.('Clipboard unavailable', 'Copy manually from the script pane');
      }
    });

    this.dialog.querySelector('[data-action="download-script"]')?.addEventListener('click', () => {
      const scriptText = this.getActiveScriptText();
      if (!scriptText) return;
      const blob = new Blob([scriptText], { type: 'text/x-python' });
      triggerBlobDownload(blob, 'run_emcee_dynesty.py');
    });

    this.dialog.querySelector('[data-action="copy-bibtex"]')?.addEventListener('click', () => {
      if (!this.lastResponse) return;
      const write = navigator.clipboard?.writeText(this.lastResponse.bibtex);
      if (write) {
        void write
          .then(() => {
            this.opts.onNotify?.('Copied BibTeX citations', 'Foreman-Mackey+13 & Speagle 2020');
          })
          .catch(() => {
            this.opts.onNotify?.('Clipboard permission denied', 'Copy manually from the BibTeX pane');
          });
      } else {
        this.opts.onNotify?.('Clipboard unavailable', 'Copy manually from the BibTeX pane');
      }
    });
  }

  private syncControlsFromParams(): void {
    if (!this.dialog) return;
    const presetSelect = this.dialog.querySelector<HTMLSelectElement>('[data-control="preset"]');
    if (presetSelect) {
      presetSelect.value = this.params.model;
    }
    const setInput = (key: string, val: number | boolean) => {
      const el = this.dialog?.querySelector<HTMLInputElement>(`[data-param="${key}"]`);
      if (!el) return;
      if (typeof val === 'boolean') {
        el.checked = val;
      } else {
        el.value = String(val);
      }
    };
    setInput('nWalkers', this.params.nWalkers);
    setInput('nSteps', this.params.nSteps);
    setInput('burnInFrac', this.params.burnInFrac);
    setInput('stretchA', this.params.stretchA);
    setInput('nLive', this.params.nLive);
    setInput('dlogzTol', this.params.dlogzTol);
    setInput('dynamicNested', this.params.dynamicNested);
    setInput('noiseScale', this.params.noiseScale);
    setInput('nData', this.params.nData);
    this.updateValueBadges();
  }

  private updateValueBadges(): void {
    if (!this.dialog) return;
    const setBadge = (key: string, text: string) => {
      const el = this.dialog?.querySelector<HTMLElement>(`[data-val="${key}"]`);
      if (el) el.textContent = text;
    };
    setBadge('nWalkers', String(this.params.nWalkers));
    setBadge('nSteps', String(this.params.nSteps));
    setBadge('burnInFrac', fmtFinite(this.params.burnInFrac, 2));
    setBadge('stretchA', fmtFinite(this.params.stretchA, 2));
    setBadge('nLive', String(this.params.nLive));
    setBadge('dlogzTol', fmtFinite(this.params.dlogzTol, 2));
    setBadge('noiseScale', fmtFinite(this.params.noiseScale, 2));
    setBadge('nData', String(this.params.nData));
  }

  private ensureLabViewMounted(): void {
    const host = this.dialog?.querySelector<HTMLElement>('#ed-panel-lab');
    if (!host) return;
    if (!this.labView) {
      this.labView = new LabView('emcee-dynesty', {
        onNotify: this.opts.onNotify,
        onOpenBuiltin: () => {
          this.activeTab = 'corner';
          this.updateTabUi();
          this.renderActiveCanvas();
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

  private updateTabUi(): void {
    if (!this.dialog) return;
    const tabs = Array.from(this.dialog.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    tabs.forEach((tab) => tab.classList.toggle('active', tab.dataset.tab === this.activeTab));
    syncRovingTablistState(tabs, (tab) => tab.dataset.tab === this.activeTab);
    const isLab = this.activeTab === 'lab';
    this.dialog.classList.toggle('emcee-dynesty-mode-lab', isLab);
    this.dialog.querySelector('.emcee-dynesty-body')?.classList.toggle('emcee-dynesty-body-lab', isLab);
    const pill = this.dialog.querySelector<HTMLElement>('[data-role="bridge-pill"]');
    if (pill) pill.hidden = isLab;

    const panels = this.dialog.querySelectorAll<HTMLElement>('[data-panel]');
    panels.forEach((panel) => {
      panel.hidden = panel.dataset.panel !== this.activeTab;
    });
    if (isLab) {
      this.ensureLabViewMounted();
    }
  }

  private scheduleDebouncedRun(): void {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.runInference();
    }, 180);
  }

  private async fetchStatus(): Promise<void> {
    this.statusAbort?.abort();
    const controller = new AbortController();
    this.statusAbort = controller;
    const statusGen = ++this.statusGeneration;
    try {
      const res = await fetch(`${API_BASE}/api/toolkits/emcee-dynesty/status`, {
        signal: controller.signal,
      });
      if (!this.isOpen || this.statusAbort !== controller || statusGen !== this.statusGeneration || !res.ok) return;
      const data = (await res.json()) as EmceeDynestyBridgeStatus;
      if (!this.isOpen || this.statusAbort !== controller || statusGen !== this.statusGeneration) return;
      this.lastBridgeStatus = data;
      this.syncBridgePill();
    } catch (err) {
      if ((err as { name?: string } | null)?.name === 'AbortError') return;
    }
  }

  /** The header says what the bar says: the engine of the result on screen. */
  private syncBridgePill(): void {
    this.applyBridgePill(this.realToolsBar?.getEngineMode() ?? 'analytical_preview', this.realToolsBar?.engineLabel());
  }

  private applyBridgePill(mode: EngineProvenanceMode, label?: string): void {
    const pill = this.dialog?.querySelector<HTMLElement>('[data-role="bridge-pill"]');
    if (!pill) return;
    if (mode === 'upstream') {
      pill.textContent = label ?? 'Upstream (emcee + dynesty)';
      pill.removeAttribute('data-engine-detected');
      pill.dataset.tooltip = 'Real upstream Python emcee/dynesty results active';
      return;
    }
    pill.textContent = 'Analytical Preview';
    pill.removeAttribute('data-engine-detected');
    const status = this.lastBridgeStatus;
    if (status) {
      pill.dataset.tooltip = status.message;
      const parts: string[] = [];
      if (status.emcee_available) parts.push(`emcee ${status.emcee_version ?? ''}`.trim());
      if (status.dynesty_available) parts.push(`dynesty ${status.dynesty_version ?? ''}`.trim());
      if (parts.length > 0) {
        setDetectedOnlyBadge(pill, parts.join(', '));
        pill.textContent = `Analytical Preview (${parts.join(', ')} detected)`;
      }
    }
  }

  private getActiveScriptText(): string | null {
    if (
      (this.lastUpstreamResult?.engine_mode === 'upstream' && this.lastUpstreamResult.result) ||
      this.uploadedDataset
    ) {
      return this.buildUpstreamPythonScript(this.uploadedDataset, this.lastUpstreamResult);
    }
    return this.lastResponse?.python_script ?? null;
  }

  private extractUploadPreviewPoints(upload: UploadedDatasetInspection | null): DataPoint[] {
    if (!upload || !Array.isArray(upload.preview_rows) || upload.preview_rows.length === 0) {
      return [];
    }
    const cols = upload.columns.length > 0 ? upload.columns : Object.keys(upload.preview_rows[0] ?? {});
    if (cols.length < 2) return [];
    const lower = cols.map((c) => c.toLowerCase().trim());
    const tokens = lower.map((c) => c.split(/[^a-z0-9]+/).filter(Boolean));
    const used = new Set<number>();

    const pick = (candidates: string[], fallbackIdx: number | null): string | null => {
      for (const cand of candidates) {
        const idx = lower.findIndex((n, i) => !used.has(i) && n === cand);
        if (idx >= 0) {
          used.add(idx);
          return cols[idx];
        }
      }
      for (const cand of candidates) {
        const idx = tokens.findIndex((toks, i) => !used.has(i) && toks.includes(cand));
        if (idx >= 0) {
          used.add(idx);
          return cols[idx];
        }
      }
      for (const cand of candidates) {
        if (cand.length < 3) continue;
        const idx = lower.findIndex((n, i) => !used.has(i) && n.includes(cand));
        if (idx >= 0) {
          used.add(idx);
          return cols[idx];
        }
      }
      if (fallbackIdx !== null && fallbackIdx < cols.length && !used.has(fallbackIdx)) {
        used.add(fallbackIdx);
        return cols[fallbackIdx];
      }
      return null;
    };

    const xCol = pick(['x', 'time', 't', 'phase', 'radius', 'r', 'kpc', 'wavelength', 'wave', 'mag', 'logm'], 0);
    const yCol = pick(['y', 'rv', 'v_circ', 'vcirc', 'vel', 'v', 'flux', 'phi', 'val'], 1);
    const eCol = pick(['yerr', 'y_err', 'err', 'sigma', 'unc', 'e_y'], cols.length >= 3 ? 2 : null);
    if (!xCol || !yCol) return [];

    const pts: DataPoint[] = [];
    for (const row of upload.preview_rows) {
      const x = Number(row[xCol]);
      const y = Number(row[yCol]);
      const eRaw = eCol ? Number(row[eCol]) : Number.NaN;
      if (Number.isFinite(x) && Number.isFinite(y)) {
        const yErr = Number.isFinite(eRaw) && Math.abs(eRaw) > 0 ? Math.abs(eRaw) : Math.max(0.05 * Math.abs(y), 1e-3);
        pts.push({ x, y_obs: y, y_err: yErr, y_true: y });
      }
    }
    return pts;
  }

  private extractUpstreamRows(result: Record<string, unknown>): Array<{
    name: string;
    symbol: string;
    unit: string;
    emceeQ16: number;
    emceeQ50: number;
    emceeQ84: number;
    dynestyQ16: number;
    dynestyQ50: number;
    dynestyQ84: number;
  }> {
    const names = Array.isArray(result.param_names) ? result.param_names.map(String) : [];
    const symbols = Array.isArray(result.param_symbols) ? result.param_symbols.map(String) : names;
    const units = Array.isArray(result.param_units) ? result.param_units.map(String) : names.map(() => '');
    const emceeObj = (result.emcee && typeof result.emcee === 'object' ? result.emcee : null) as
      | { quantiles?: Record<string, number[]> }
      | null;
    const dynestyObj = (result.dynesty && typeof result.dynesty === 'object' ? result.dynesty : null) as
      | { quantiles?: Record<string, number[]> }
      | null;

    return names.map((name, i) => {
      const eq = emceeObj?.quantiles?.[name];
      const dq = dynestyObj?.quantiles?.[name];
      return {
        name,
        symbol: symbols[i] ?? name,
        unit: units[i] ?? '',
        emceeQ16: Array.isArray(eq) ? Number(eq[0]) : Number.NaN,
        emceeQ50: Array.isArray(eq) ? Number(eq[1]) : Number.NaN,
        emceeQ84: Array.isArray(eq) ? Number(eq[2]) : Number.NaN,
        dynestyQ16: Array.isArray(dq) ? Number(dq[0]) : Number.NaN,
        dynestyQ50: Array.isArray(dq) ? Number(dq[1]) : Number.NaN,
        dynestyQ84: Array.isArray(dq) ? Number(dq[2]) : Number.NaN,
      };
    });
  }

  private buildUpstreamPythonScript(
    upload: UploadedDatasetInspection | null,
    upstream: UpstreamRunResponse | null,
  ): string {
    const res = upstream?.engine_mode === 'upstream' ? upstream.result : null;
    const modelName = typeof res?.model === 'string' ? res.model : this.params.model;
    const dataSource = upload?.filename ?? (typeof res?.data_source === 'string' ? res.data_source : `preset:${modelName}`);
    const ndim = Array.isArray(res?.param_names) && res.param_names.length > 0 ? res.param_names.length : 3;
    const samplerCall = this.params.dynamicNested
      ? [
          `dsampler = dynesty.DynamicNestedSampler(log_likelihood, prior_transform, ndim=${ndim})`,
          `dsampler.run_nested(nlive_init=${this.params.nLive}, dlogz_init=${this.params.dlogzTol}, print_progress=False)`,
        ]
      : [
          `dsampler = dynesty.NestedSampler(log_likelihood, prior_transform, ndim=${ndim}, nlive=${this.params.nLive})`,
          `dsampler.run_nested(dlogz=${this.params.dlogzTol}, print_progress=False)`,
        ];
    return [
      `# Reproducible Upstream emcee + dynesty script`,
      `# Data source: ${dataSource}`,
      `# Model: ${modelName}`,
      `import numpy as np`,
      `import emcee`,
      `import dynesty`,
      ``,
      `N_WALKERS = ${this.params.nWalkers}`,
      `N_STEPS = ${this.params.nSteps}`,
      `STRETCH_A = ${this.params.stretchA}`,
      `SEED = ${this.params.seed}`,
      upload ? `INPUT_FILE = ${JSON.stringify(upload.filename)}` : `PRESET_MODEL = ${JSON.stringify(modelName)}`,
      ``,
      `# Ensemble MCMC with Goodman-Weare stretch move`,
      `sampler = emcee.EnsembleSampler(N_WALKERS, ${ndim}, log_prob, moves=emcee.moves.StretchMove(a=STRETCH_A))`,
      `sampler.run_mcmc(p0, N_STEPS, progress=False)`,
      ``,
      `# Nested sampling with Gaussian log-normalization`,
      ...samplerCall,
    ].join('\n');
  }

  private setColdLoading(active: boolean): void {
    if (!this.dialog) return;
    const plotConfigs: ReadonlyArray<{ role: string; label: string }> = [
      { role: 'corner-skeleton', label: 'Running emcee MCMC and dynesty posterior sampling' },
      { role: 'fit-skeleton', label: 'Computing Bayesian predictive model fit' },
      { role: 'diagnostics-skeleton', label: 'Computing walker trace and nested evidence diagnostics' },
    ];
    for (const cfg of plotConfigs) {
      const slot = this.dialog.querySelector<HTMLElement>(`[data-role="${cfg.role}"]`);
      if (!slot) continue;
      if (active) {
        slot.hidden = false;
        slot.innerHTML = renderSkeletonCardStack({
          label: cfg.label,
          cards: [
            { titleWidth: 44, lineWidths: [90, 82, 74] },
            { titleWidth: 36, lineWidths: [70], compact: true },
          ],
        });
      } else {
        slot.hidden = true;
        slot.innerHTML = '';
      }
    }

    const kpiSkel = this.dialog.querySelector<HTMLElement>('[data-role="kpi-skeleton"]');
    const kpiStrip = this.dialog.querySelector<HTMLElement>('[data-role="kpi-strip"]');
    if (kpiSkel) {
      if (active) {
        kpiSkel.hidden = false;
        kpiSkel.innerHTML = renderSkeletonCardStack({
          label: 'Computing Bayesian evidence and convergence summary',
          cards: [{ titleWidth: 46, lineWidths: [84, 68], compact: true }],
        });
      } else {
        kpiSkel.hidden = true;
        kpiSkel.innerHTML = '';
      }
    }
    if (kpiStrip) {
      kpiStrip.hidden = active;
    }

    const tableWrap = this.dialog.querySelector<HTMLElement>('[data-role="param-table"]');
    if (tableWrap) {
      if (active) {
        tableWrap.innerHTML = renderSkeletonLines({
          label: 'Loading Bayesian parameter posterior table',
          widths: [88, 76, 68, 60],
          compact: true,
        });
      } else if (tableWrap.innerHTML.includes('cgs-skeleton-stack')) {
        tableWrap.innerHTML = '';
      }
    }

    const banner = this.dialog.querySelector<HTMLElement>('[data-role="evidence-banner"]');
    if (banner) {
      if (active) {
        banner.innerHTML = renderSkeletonLines({
          label: 'Computing Bayes factor model comparison',
          widths: [78, 56],
          compact: true,
        });
      } else if (banner.innerHTML.includes('cgs-skeleton-stack')) {
        banner.innerHTML = '';
      }
    }
  }

  private renderUpstreamResults(res: UpstreamRunResponse): void {
    if (!this.dialog || !res.result) return;
    this.setColdLoading(false);
    const r = res.result;
    const setKpi = (key: string, text: string) => {
      const el = this.dialog?.querySelector<HTMLElement>(`[data-kpi="${key}"]`);
      if (el) el.textContent = text;
    };

    const dynObj = (r.dynesty && typeof r.dynesty === 'object' ? r.dynesty : null) as
      | { logz?: number; logzerr?: number; n_iter?: number; dynamic_nested?: boolean }
      | null;
    const emceeObj = (r.emcee && typeof r.emcee === 'object' ? r.emcee : null) as
      | { mean_acceptance_fraction?: number; n_samples?: number }
      | null;

    if (dynObj && typeof dynObj.logz === 'number') {
      const errTxt = typeof dynObj.logzerr === 'number' ? ` \u00b1 ${fmtFinite(dynObj.logzerr, 2)}` : '';
      setKpi('logZ', `${fmtFinite(dynObj.logz, 2)}${errTxt}`);
    } else {
      setKpi('logZ', '--');
    }
    setKpi('deltaLogZ', '--');
    setKpi('rHat', '--');
    setKpi('tauInt', '--');
    if (emceeObj && typeof emceeObj.mean_acceptance_fraction === 'number') {
      setKpi('acceptance', `${fmtFinite(emceeObj.mean_acceptance_fraction * 100, 1)}%`);
    } else {
      setKpi('acceptance', '--');
    }
    setKpi('chi2', typeof r.reduced_chi2 === 'number' ? fmtFinite(r.reduced_chi2, 2) : '--');

    const rows = this.extractUpstreamRows(r);
    const tableWrap = this.dialog.querySelector<HTMLElement>('[data-role="param-table"]');
    if (tableWrap && rows.length > 0) {
      const trHtml = rows
        .map((p) => {
          const emErrPlus = Number.isFinite(p.emceeQ84) && Number.isFinite(p.emceeQ50) ? p.emceeQ84 - p.emceeQ50 : Number.NaN;
          const emErrMinus = Number.isFinite(p.emceeQ50) && Number.isFinite(p.emceeQ16) ? p.emceeQ50 - p.emceeQ16 : Number.NaN;
          const dyErrPlus = Number.isFinite(p.dynestyQ84) && Number.isFinite(p.dynestyQ50) ? p.dynestyQ84 - p.dynestyQ50 : Number.NaN;
          const dyErrMinus = Number.isFinite(p.dynestyQ50) && Number.isFinite(p.dynestyQ16) ? p.dynestyQ50 - p.dynestyQ16 : Number.NaN;
          return `
          <tr>
            <td>${escapeHtml(formatEmceeSymbol(p.symbol))}${p.unit ? ` (${escapeHtml(p.unit)})` : ''}</td>
            <td>--</td>
            <td>${fmtFinite(p.emceeQ50, 3)} (+${fmtFinite(emErrPlus, 3)} / -${fmtFinite(emErrMinus, 3)})</td>
            <td>${fmtFinite(p.dynestyQ50, 3)} (+${fmtFinite(dyErrPlus, 3)} / -${fmtFinite(dyErrMinus, 3)})</td>
            <td>--</td>
            <td>--</td>
            <td>${emceeObj?.n_samples ?? '--'}</td>
          </tr>`;
        })
        .join('');
      tableWrap.innerHTML = `
        <table class="data-table">
          <thead>
            <tr>
              <th>Parameter</th>
              <th>Truth</th>
              <th>emcee Median (Upstream)</th>
              <th>dynesty Median (Upstream)</th>
              <th>R-hat</th>
              <th>&tau;<sub>int</sub></th>
              <th>Samples</th>
            </tr>
          </thead>
          <tbody>${trHtml}</tbody>
        </table>
      `;
    }

    const banner = this.dialog.querySelector<HTMLElement>('[data-role="evidence-banner"]');
    if (banner) {
      const srcLabel = typeof r.data_source === 'string' ? r.data_source : 'upstream';
      const modelLabel = typeof r.model === 'string' ? r.model : this.params.model;
      banner.textContent = `Upstream emcee + dynesty (${modelLabel}) on ${srcLabel}\u2003n_points=${String(r.n_points ?? '--')}`;
    }

    const scriptPreview = this.dialog.querySelector<HTMLElement>('[data-role="script-preview"]');
    if (scriptPreview) {
      scriptPreview.textContent = this.buildUpstreamPythonScript(this.uploadedDataset, res);
    }

    this.applyBridgePill('upstream');
    this.renderActiveCanvas();
  }

  private async runInference(): Promise<void> {
    this.runAbort?.abort();
    const controller = new AbortController();
    this.runAbort = controller;
    const gen = ++this.runGeneration;
    if (!this.lastResponse && !this.lastUpstreamResult) {
      this.setColdLoading(true);
    }

    try {
      const payload = {
        preset: this.params.preset,
        model: this.params.model,
        n_walkers: this.params.nWalkers,
        n_steps: this.params.nSteps,
        burn_in_frac: this.params.burnInFrac,
        stretch_a: this.params.stretchA,
        n_live: this.params.nLive,
        dlogz_tol: this.params.dlogzTol,
        dynamic_nested: this.params.dynamicNested,
        noise_scale: this.params.noiseScale,
        n_data: this.params.nData,
        seed: this.params.seed,
      };
      const res = await fetch(`${API_BASE}/api/toolkits/emcee-dynesty/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (!this.isOpen || gen !== this.runGeneration) return;
      if (!res.ok) {
        const errObj = (await res.json().catch(() => ({}))) as { error?: string };
        if (!this.isOpen || gen !== this.runGeneration) return;
        this.setColdLoading(false);
        this.opts.onNotify?.(
          'Bayesian inference error',
          errObj.error ?? `emcee/dynesty request failed (HTTP ${res.status})`,
        );
        return;
      }
      const data = (await res.json()) as EmceeDynestyResponse;
      if (!this.isOpen || gen !== this.runGeneration) return;
      this.lastUpstreamResult = null;
      this.realToolsBar?.clearUpstreamResult();
      this.syncBridgePill();
      this.lastResponse = data;
      this.renderResults(data);
    } catch (err) {
      if ((err as { name?: string } | null)?.name === 'AbortError') return;
      if (!this.isOpen || gen !== this.runGeneration) return;
      this.setColdLoading(false);
      this.opts.onNotify?.('Bayesian inference error', 'Could not complete emcee/dynesty run');
    }
  }

  private renderResults(resp: EmceeDynestyResponse): void {
    if (!this.dialog) return;
    this.setColdLoading(false);
    const s = resp.summary;
    const setKpi = (key: string, text: string) => {
      const el = this.dialog?.querySelector<HTMLElement>(`[data-kpi="${key}"]`);
      if (el) el.textContent = text;
    };

    setKpi('logZ', `${fmtFinite(s.nested_log_z, 2)} \u00b1 ${fmtFinite(s.nested_log_z_err, 2)}`);
    setKpi('deltaLogZ', `${fmtSigned(s.delta_log_z, 2)}`);
    setKpi('rHat', `${fmtFinite(s.mcmc_max_r_hat, 3)}${s.mcmc_converged ? '' : ' not converged'}`);
    setKpi('tauInt', fmtFinite(s.mcmc_mean_tau_int, 1));
    setKpi('acceptance', `${fmtFinite(s.mcmc_acceptance_fraction * 100, 1)}%`);
    setKpi('chi2', fmtFinite(s.reduced_chi2, 2));

    const tableWrap = this.dialog.querySelector<HTMLElement>('[data-role="param-table"]');
    if (tableWrap) {
      const rows = resp.parameters
        .map(
          (p) => `
          <tr>
            <td>${escapeHtml(formatEmceeSymbol(p.symbol))}${p.unit ? ` (${escapeHtml(p.unit)})` : ''}</td>
            <td>${fmtFinite(p.truth, 3)}</td>
            <td>${fmtFinite(p.mcmc_median, 3)} (+${fmtFinite(p.mcmc_err_plus, 3)} / -${fmtFinite(p.mcmc_err_minus, 3)})</td>
            <td>${fmtFinite(p.nested_median, 3)} (+${fmtFinite(p.nested_err_plus, 3)} / -${fmtFinite(p.nested_err_minus, 3)})</td>
            <td>${fmtFinite(p.r_hat, 3)}</td>
            <td>${fmtFinite(p.tau_int, 1)}</td>
            <td>${fmtFinite(p.ess, 0)}</td>
          </tr>`,
        )
        .join('');
      const notConverged = s.mcmc_converged
        ? ''
        : `<p class="ed-not-converged" role="status">The emcee chains have not converged (R-hat ${fmtFinite(s.mcmc_max_r_hat, 2)}, it should be below 1.1). Do not use the emcee numbers. Use the dynesty ones, or try more steps.</p>`;
      tableWrap.innerHTML = `${notConverged}
        <table class="data-table">
          <thead>
            <tr>
              <th>Parameter</th>
              <th>Truth</th>
              <th>emcee Median</th>
              <th>dynesty Median</th>
              <th>R-hat</th>
              <th>&tau;<sub>int</sub></th>
              <th>ESS</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      `;
    }

    const banner = this.dialog.querySelector<HTMLElement>('[data-role="evidence-banner"]');
    if (banner) {
      banner.textContent = `Model comparison vs ${resp.null_model_label}: \u0394 ln(Z) = ${fmtSigned(s.delta_log_z, 2)} (${s.bayes_factor_interpretation}), \u0394 BIC = ${fmtSigned(s.delta_bic, 1)}, H = ${fmtFinite(s.nested_information_h, 2)} nats`;
    }

    const scriptPreview = this.dialog.querySelector<HTMLElement>('[data-role="script-preview"]');
    if (scriptPreview) {
      scriptPreview.textContent = resp.python_script;
    }
    const bibtexPreview = this.dialog.querySelector<HTMLElement>('[data-role="bibtex-preview"]');
    if (bibtexPreview) {
      bibtexPreview.textContent = resp.bibtex;
    }

    this.renderActiveCanvas();
  }

  private renderActiveCanvas(): void {
    if (!this.lastResponse || !this.dialog || this.activeTab === 'lab') return;
    if (this.activeTab === 'corner') {
      this.drawCornerPlot(this.lastResponse);
    } else if (this.activeTab === 'fit') {
      this.drawModelFit(this.lastResponse);
    } else if (this.activeTab === 'diagnostics') {
      this.drawDiagnostics(this.lastResponse);
    }
  }

  private drawCornerPlot(resp: EmceeDynestyResponse): void {
    const canvas = this.dialog?.querySelector<HTMLCanvasElement>('[data-canvas="corner"]');
    const setup = prepareHiDpiCanvas(canvas, { minSize: 16 });
    if (!setup) return;
    const { ctx, w, h } = setup;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#0d1117';
    ctx.fillRect(0, 0, w, h);

    const n = Math.min(3, resp.parameters.length);
    const padL = 56;
    const padB = 34;
    const padT = 20;
    const padR = 16;
    const gap = 10;
    const cellW = (w - padL - padR - gap * (n - 1)) / n;
    const cellH = (h - padT - padB - gap * (n - 1)) / n;

    for (let row = 0; row < n; row++) {
      for (let col = 0; col <= row; col++) {
        const x0 = padL + col * (cellW + gap);
        const y0 = padT + row * (cellH + gap);

        ctx.fillStyle = '#141b24';
        ctx.fillRect(x0, y0, cellW, cellH);
        ctx.strokeStyle = '#2d3748';
        ctx.lineWidth = 1;
        ctx.strokeRect(x0, y0, cellW, cellH);

        if (row === col) {
          const p = resp.parameters[row];
          const maxD = Math.max(
            1e-9,
            ...p.mcmc_density,
            ...p.nested_density,
          );
          const bins = p.hist_centers.length;
          const bw = cellW / Math.max(1, bins);

          // emcee 1D histogram bars
          ctx.fillStyle = 'rgba(56, 189, 248, 0.45)';
          for (let b = 0; b < bins; b++) {
            const bh = (p.mcmc_density[b] / maxD) * (cellH - 12);
            ctx.fillRect(x0 + b * bw, y0 + cellH - bh, Math.max(1, bw - 1), bh);
          }

          // dynesty 1D weighted density line
          ctx.strokeStyle = '#f59e0b';
          ctx.lineWidth = 1.8;
          ctx.beginPath();
          for (let b = 0; b < bins; b++) {
            const px = x0 + (b + 0.5) * bw;
            const py = y0 + cellH - (p.nested_density[b] / maxD) * (cellH - 12);
            if (b === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.stroke();

          // Truth vertical marker
          const lo = p.hist_centers[0] ?? p.prior_min;
          const hi = p.hist_centers[bins - 1] ?? p.prior_max;
          const tx = x0 + ((p.truth - lo) / Math.max(1e-9, hi - lo)) * cellW;
          if (tx >= x0 && tx <= x0 + cellW) {
            ctx.strokeStyle = '#34d399';
            ctx.setLineDash([3, 3]);
            ctx.beginPath();
            ctx.moveTo(tx, y0);
            ctx.lineTo(tx, y0 + cellH);
            ctx.stroke();
            ctx.setLineDash([]);
          }

          ctx.fillStyle = '#e2e8f0';
          ctx.font = `11px ${UI_MONO}`;
          ctx.fillText(`${formatEmceeSymbol(p.symbol)} = ${fmtFinite(p.mcmc_median, 2)}`, x0 + 6, y0 + 14);
        } else {
          const pair = resp.corner_pairs.find((c) => c.param_x === col && c.param_y === row);
          if (pair && pair.grid_size > 0) {
            const g = pair.grid_size;
            const maxV = Math.max(1e-9, ...pair.density);
            const cw = cellW / g;
            const ch = cellH / g;
            for (let iy = 0; iy < g; iy++) {
              for (let ix = 0; ix < g; ix++) {
                const v = pair.density[iy * g + ix];
                if (v <= 0) continue;
                const alpha = Math.min(0.9, (v / maxV) * 0.85);
                if (v >= pair.level_68) {
                  ctx.fillStyle = `rgba(56, 189, 248, ${alpha.toFixed(2)})`;
                } else if (v >= pair.level_95) {
                  ctx.fillStyle = `rgba(99, 102, 241, ${(alpha * 0.8).toFixed(2)})`;
                } else {
                  ctx.fillStyle = `rgba(71, 85, 105, ${(alpha * 0.45).toFixed(2)})`;
                }
                ctx.fillRect(x0 + ix * cw, y0 + cellH - (iy + 1) * ch, cw + 0.5, ch + 0.5);
              }
            }
            ctx.fillStyle = '#cbd5e1';
            ctx.font = `10px ${UI_MONO}`;
            ctx.fillText(`r = ${fmtSigned(pair.correlation, 2)}`, x0 + 6, y0 + 13);
          }
        }

        if (row === n - 1) {
          ctx.fillStyle = '#94a3b8';
          ctx.font = `11px ${UI_SANS}`;
          ctx.fillText(formatEmceeSymbol(resp.parameters[col].symbol), x0 + 4, h - 10);
        }
        if (col === 0 && row > 0) {
          ctx.fillStyle = '#94a3b8';
          ctx.font = `11px ${UI_SANS}`;
          ctx.fillText(formatEmceeSymbol(resp.parameters[row].symbol), 6, y0 + cellH * 0.5);
        }
      }
    }

    // Legend in upper-right empty space
    ctx.fillStyle = '#38bdf8';
    ctx.fillRect(w - 170, 26, 12, 8);
    ctx.fillStyle = '#e2e8f0';
    ctx.font = `11px ${UI_SANS}`;
    ctx.fillText('emcee MCMC', w - 152, 34);

    ctx.strokeStyle = '#f59e0b';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(w - 170, 48);
    ctx.lineTo(w - 158, 48);
    ctx.stroke();
    ctx.fillText('dynesty Nested', w - 152, 52);

    ctx.strokeStyle = '#34d399';
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(w - 170, 66);
    ctx.lineTo(w - 158, 66);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillText('Ground Truth', w - 152, 70);
  }

  private drawModelFit(resp: EmceeDynestyResponse): void {
    const canvas = this.dialog?.querySelector<HTMLCanvasElement>('[data-canvas="fit"]');
    const setup = prepareHiDpiCanvas(canvas, { minSize: 16 });
    if (!setup) return;
    const { ctx, w, h } = setup;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#0d1117';
    ctx.fillRect(0, 0, w, h);

    const padL = 62;
    const padR = 20;
    const padT = 24;
    const padB = 42;
    const pw = w - padL - padR;
    const ph = h - padT - padB;

    const upstreamRes = this.lastUpstreamResult?.engine_mode === 'upstream' ? this.lastUpstreamResult.result : null;
    const upstreamData =
      upstreamRes && Array.isArray(upstreamRes.data)
        ? (upstreamRes.data as Array<{ x: number; y_obs: number; y_err: number }>).map((d) => ({
            x: Number(d.x),
            y_obs: Number(d.y_obs),
            y_err: Number(d.y_err),
            y_true: Number(d.y_obs),
          }))
        : null;
    const upstreamPred =
      upstreamRes && Array.isArray(upstreamRes.predictive)
        ? (upstreamRes.predictive as Array<{ x: number; y_median: number }>).map((p) => ({
            x: Number(p.x),
            y_median: Number(p.y_median),
            y_lo68: Number(p.y_median),
            y_hi68: Number(p.y_median),
            y_lo95: Number(p.y_median),
            y_hi95: Number(p.y_median),
            y_null: Number(p.y_median),
          }))
        : null;

    const plotData =
      upstreamData && upstreamData.length > 0
        ? upstreamData
        : Array.isArray(this.uploadedPoints) && this.uploadedPoints.length >= 2
          ? this.uploadedPoints
          : resp.data;
    const plotPred = upstreamPred && upstreamPred.length > 0 ? upstreamPred : resp.predictive;

    const xs = [
      ...plotPred.map((p) => p.x),
      ...plotData.map((d) => d.x),
    ].filter(Number.isFinite);
    const ys = [
      ...plotPred.map((p) => p.y_lo95),
      ...plotPred.map((p) => p.y_hi95),
      ...plotPred.map((p) => p.y_null),
      ...plotData.map((d) => d.y_obs - d.y_err),
      ...plotData.map((d) => d.y_obs + d.y_err),
    ].filter(Number.isFinite);

    if (xs.length === 0 || ys.length === 0) {
      ctx.fillStyle = '#9ca3af';
      ctx.font = `12px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('No finite model-fit points available for this run', w / 2, h / 2);
      return;
    }

    const xMin = Math.min(...xs);
    const xMax = Math.max(...xs);
    const yMin = Math.min(...ys);
    const yMax = Math.max(...ys);
    const mapX = (x: number) => padL + ((x - xMin) / Math.max(1e-9, xMax - xMin)) * pw;
    const mapY = (y: number) => padT + ph - ((y - yMin) / Math.max(1e-9, yMax - yMin)) * ph;

    ctx.strokeStyle = '#2d3748';
    ctx.strokeRect(padL, padT, pw, ph);

    // 95% credible band
    ctx.fillStyle = 'rgba(56, 189, 248, 0.16)';
    ctx.beginPath();
    plotPred.forEach((p, idx) => {
      const px = mapX(p.x);
      const py = mapY(p.y_hi95);
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    for (let i = plotPred.length - 1; i >= 0; i--) {
      ctx.lineTo(mapX(plotPred[i].x), mapY(plotPred[i].y_lo95));
    }
    ctx.closePath();
    ctx.fill();

    // 68% credible band
    ctx.fillStyle = 'rgba(56, 189, 248, 0.30)';
    ctx.beginPath();
    plotPred.forEach((p, idx) => {
      const px = mapX(p.x);
      const py = mapY(p.y_hi68);
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    for (let i = plotPred.length - 1; i >= 0; i--) {
      ctx.lineTo(mapX(plotPred[i].x), mapY(plotPred[i].y_lo68));
    }
    ctx.closePath();
    ctx.fill();

    // Null baseline dashed curve
    ctx.strokeStyle = '#94a3b8';
    ctx.setLineDash([5, 4]);
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    plotPred.forEach((p, idx) => {
      const px = mapX(p.x);
      const py = mapY(p.y_null);
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();
    ctx.setLineDash([]);

    // Posterior median curve
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    plotPred.forEach((p, idx) => {
      const px = mapX(p.x);
      const py = mapY(p.y_median);
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();

    // Observations + error bars
    ctx.strokeStyle = '#f8fafc';
    ctx.fillStyle = '#f59e0b';
    ctx.lineWidth = 1.2;
    for (const d of plotData) {
      const px = mapX(d.x);
      const py = mapY(d.y_obs);
      ctx.beginPath();
      ctx.moveTo(px, mapY(d.y_obs - d.y_err));
      ctx.lineTo(px, mapY(d.y_obs + d.y_err));
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(px, py, 3.2, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.fillStyle = '#cbd5e1';
    ctx.font = `12px ${UI_SANS}`;
    ctx.fillText(formatEmceeCanvasLabel(resp.x_label), padL + pw * 0.42, h - 12);
    ctx.fillText(formatEmceeCanvasLabel(resp.y_label), padL + 8, padT + 14);
  }

  private drawDiagnostics(resp: EmceeDynestyResponse): void {
    const canvas = this.dialog?.querySelector<HTMLCanvasElement>('[data-canvas="diagnostics"]');
    const setup = prepareHiDpiCanvas(canvas, { minSize: 16 });
    if (!setup) return;
    const { ctx, w, h } = setup;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#0d1117';
    ctx.fillRect(0, 0, w, h);

    const padL = 56;
    const padR = 20;
    const topH = 185;
    const botY = 235;
    const botH = 170;
    const pw = w - padL - padR;

    // Top panel: emcee walker traces for parameter 0
    ctx.strokeStyle = '#2d3748';
    ctx.strokeRect(padL, 20, pw, topH);
    const steps = resp.trace.steps;
    const chains0 = resp.trace.walkers[0] ?? [];
    if (steps.length > 1 && chains0.length > 0) {
      const flat = chains0.flat();
      const yMin = Math.min(...flat);
      const yMax = Math.max(...flat);
      const sMax = Math.max(1, steps[steps.length - 1]);
      const colors = ['#38bdf8', '#818cf8', '#34d399', '#fbbf24', '#f472b6', '#a78bfa'];

      chains0.forEach((chain, ci) => {
        ctx.strokeStyle = colors[ci % colors.length];
        ctx.globalAlpha = 0.72;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        chain.forEach((v, si) => {
          const px = padL + (steps[si] / sMax) * pw;
          const py = 20 + topH - ((v - yMin) / Math.max(1e-9, yMax - yMin)) * topH;
          if (si === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        });
        ctx.stroke();
      });
      ctx.globalAlpha = 1.0;

      // Burn-in marker
      const bx = padL + (resp.trace.burn_in_step / sMax) * pw;
      ctx.strokeStyle = '#ef4444';
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(bx, 20);
      ctx.lineTo(bx, 20 + topH);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.fillStyle = '#e2e8f0';
    ctx.font = `11px ${UI_SANS}`;
    ctx.fillText(
      `emcee Walker Traces (${resp.parameters[0]?.symbol ?? 'param 0'}) \u2003 Red line: burn-in`,
      padL + 8,
      36,
    );

    // Bottom panel: dynesty cumulative log(Z) vs -ln(X)
    ctx.strokeStyle = '#2d3748';
    ctx.strokeRect(padL, botY, pw, botH);
    const nt = resp.nested_trace;
    if (nt.length > 1) {
      const xMax = Math.max(1e-6, ...nt.map((p) => p.neg_ln_x));
      const finiteLz = nt.map((p) => p.log_z).filter(Number.isFinite);
      const zMin = Math.min(...finiteLz);
      const zMax = Math.max(...finiteLz);

      ctx.strokeStyle = '#f59e0b';
      ctx.lineWidth = 2;
      ctx.beginPath();
      nt.forEach((pt, idx) => {
        if (!Number.isFinite(pt.log_z)) return;
        const px = padL + (pt.neg_ln_x / xMax) * pw;
        const py = botY + botH - ((pt.log_z - zMin) / Math.max(1e-9, zMax - zMin)) * (botH - 16) - 8;
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
    }
    ctx.fillStyle = '#e2e8f0';
    ctx.fillText(
      `dynesty Cumulative Evidence ln(Z) = ${fmtFinite(resp.summary.nested_log_z, 2)} vs -ln(X)`,
      padL + 8,
      botY + 16,
    );
  }
}
