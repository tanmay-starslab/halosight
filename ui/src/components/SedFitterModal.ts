import { API_BASE } from '../api/client';
import { store } from '../state/store';
import { uisfx } from '../utils/uisfx';
import { escapeHtml } from '../utils/mathFormat';
import { safeFixed, safePrecision } from '../utils/safeFormat';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { bindBackdropClickGuard } from '../lib/modalOverlayGuard';
import { setupHiDpiCanvas } from '../utils/canvasHiDpi';
import { downloadTextFile } from '../lib/exportUtils';
import { UI_SANS } from '../utils/typography';
import { getPlotTheme } from '../utils/plotTheme';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
export type SedFitterTabId = 'sed' | 'posteriors' | 'photometry';
export type SedDustLawId = 'calzetti2000' | 'smc' | 'charlot_fall2000';

export interface SedPhotometryBand {
  band: string;
  flux_ujy: number;
  flux_err_ujy: number;
  lambda_eff_um?: number;
  width_um?: number;
}

interface SedPresetSpec {
  id: string;
  name: string;
  redshift: number;
  dust_law: SedDustLawId;
  include_agn: boolean;
  snr: number;
  photometry: SedPhotometryBand[];
}

interface SedPosteriorSummary {
  name: string;
  label: string;
  unit: string;
  p16: number;
  p50: number;
  p84: number;
  mean: number;
  std: number;
  map_value: number;
  r_hat: number;
}

interface SedBandResidual {
  band: string;
  survey: string;
  lambda_eff_um: number;
  width_um: number;
  flux_obs_ujy: number;
  flux_err_ujy: number;
  flux_model_ujy: number;
  ab_mag_obs: number;
  ab_mag_model: number;
  residual_sigma: number;
}

interface SedCurvePoint {
  lambda_obs_um: number;
  lambda_rest_um: number;
  flux_total_ujy: number;
  flux_stellar_ujy: number;
  flux_dust_ujy: number;
  flux_agn_ujy: number;
  flux_p16_ujy: number;
  flux_p84_ujy: number;
  igm_transmission: number;
}

interface SedPosteriorSample {
  log_mstar: number;
  log_sfr: number;
  a_v: number;
  age_gyr: number;
  log_z_zsun: number;
  tau_gyr: number;
  f_agn: number;
}

interface SedFitterResult {
  redshift: number;
  cosmic_age_gyr: number;
  luminosity_distance_mpc: number;
  dust_law: SedDustLawId;
  include_agn: boolean;
  apply_igm: boolean;
  n_walkers: number;
  n_steps: number;
  burn_steps: number;
  n_posterior_draws: number;
  acceptance_fraction: number;
  chi2_best: number;
  dof: number;
  reduced_chi2: number;
  log_likelihood_best: number;
  best_fit_log_sfr: number;
  best_fit_mass_weighted_age_gyr: number;
  posteriors: SedPosteriorSummary[];
  band_residuals: SedBandResidual[];
  sed_curve: SedCurvePoint[];
  samples: SedPosteriorSample[];
  csv_export: string;
  latex_export: string;
}

export interface SedFitterModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}

const SUPERSCRIPT_MAP: Record<string, string> = {
  '-': '⁻',
  '0': '⁰',
  '1': '¹',
  '2': '²',
  '3': '³',
  '4': '⁴',
  '5': '⁵',
  '6': '⁶',
  '7': '⁷',
  '8': '⁸',
  '9': '⁹',
};

function formatPowerOfTen(exp: number): string {
  const sup = String(exp)
    .split('')
    .map((ch) => SUPERSCRIPT_MAP[ch] ?? ch)
    .join('');
  return `10${sup}`;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v));
}

function formatRedshiftInput(z: number): string {
  const clamped = Number.isFinite(z) ? Math.max(0.001, Math.min(18, z)) : 0.25;
  return clamped < 0.01 ? clamped.toFixed(3) : clamped.toFixed(2);
}

function formatParamHtml(name: string): string {
  switch (name) {
    case 'log_mstar':
      return 'log<sub>10</sub>(<i>M</i><sub>&#9733;</sub> / <i>M</i><sub>&#8857;</sub>)';
    case 'log_sfr':
      return 'log<sub>10</sub>(SFR / <i>M</i><sub>&#8857;</sub> yr<sup>&#8722;1</sup>)';
    case 'a_v':
      return '<i>A</i><sub>V</sub> (mag)';
    case 'age_gyr':
      return '<i>t</i><sub>age</sub> (Gyr)';
    case 'log_z_zsun':
      return 'log<sub>10</sub>(<i>Z</i> / <i>Z</i><sub>&#8857;</sub>)';
    case 'tau_gyr':
      return '<i>&#964;</i> (Gyr)';
    case 'f_agn':
      return '<i>f</i><sub>AGN</sub>';
    default:
      return escapeHtml(name);
  }
}

function injectStylesOnce(): void {
  if (typeof document === 'undefined' || !document.head) return;
  if (document.getElementById('sed-fitter-modal-styles')) return;
  const style = document.createElement('style');
  style.id = 'sed-fitter-modal-styles';
  style.textContent = `
    .sed-backdrop {
      position: fixed;
      inset: 0;
      z-index: var(--z-modal, 200);
      display: none;
      align-items: center;
      justify-content: center;
      background: var(--modal-scrim, rgba(6, 7, 10, 0.68));
      backdrop-filter: blur(10px);
      padding: 18px;
    }
    .sed-backdrop.open {
      display: flex;
    }
    .sed-card {
      width: min(1160px, 96vw);
      max-height: 92vh;
      display: flex;
      flex-direction: column;
      background: var(--bg-surface-solid, #111216);
      color: var(--text-primary, #f4f5f7);
      border: 1px solid var(--border-strong, rgba(255,255,255,0.18));
      border-radius: 14px;
      box-shadow: var(--shadow-modal);
      overflow: hidden;
      font-family: var(--font-sans);
    }
    .sed-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 14px 18px;
      border-bottom: 1px solid var(--border-hairline);
      background: var(--bg-chrome);
    }
    .sed-title-group {
      display: flex;
      align-items: center;
      gap: 10px;
    }
    .sed-title {
      margin: 0;
      font-size: 15px;
      font-weight: 600;
      letter-spacing: -0.01em;
    }
    .sed-header-actions {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .sed-btn {
      appearance: none;
      border: 1px solid var(--border-strong);
      background: var(--bg-surface-2);
      color: var(--text-primary);
      border-radius: 8px;
      padding: 6px 11px;
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
    }
    .sed-btn:hover {
      background: var(--bg-hover);
    }
    .sed-btn-primary {
      background: var(--accent-soft);
      border-color: var(--accent-border);
      color: var(--accent-text, var(--text-primary));
      font-weight: 600;
    }
    .sed-controls {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-end;
      gap: 10px 14px;
      padding: 12px 18px;
      border-bottom: 1px solid var(--border-hairline);
      background: var(--bg-surface);
    }
    .sed-field {
      display: flex;
      flex-direction: column;
      gap: 4px;
      font-size: 11.5px;
      color: var(--text-secondary);
    }
    .sed-field select,
    .sed-field input[type="number"] {
      background: var(--bg-surface-2);
      color: var(--text-primary);
      border: 1px solid var(--border-strong);
      border-radius: 7px;
      padding: 5px 8px;
      font-size: 12px;
      min-width: 96px;
    }
    .sed-check {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 12px;
      color: var(--text-primary);
      padding-bottom: 5px;
      cursor: pointer;
    }
    .sed-tabs {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 0 18px;
      border-bottom: 1px solid var(--border-hairline);
      background: var(--bg-chrome);
    }
    .sed-tab-list {
      display: flex;
      gap: 4px;
    }
    .sed-tab-btn {
      appearance: none;
      background: transparent;
      border: none;
      border-bottom: 2px solid transparent;
      color: var(--text-secondary);
      padding: 10px 14px;
      font-size: 12.5px;
      font-weight: 500;
      cursor: pointer;
    }
    .sed-tab-btn.active {
      color: var(--text-primary);
      border-bottom-color: var(--gold, #dca843);
      font-weight: 600;
    }
    .sed-status {
      font-size: 12px;
      color: var(--text-secondary);
      font-family: var(--font-mono);
    }
    .sed-body {
      flex: 1;
      overflow: auto;
      padding: 14px 18px 18px;
      display: flex;
      flex-direction: column;
      gap: 14px;
    }
    .sed-kpis {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(145px, 1fr));
      gap: 10px;
    }
    .sed-kpi {
      background: var(--bg-surface-2);
      border: 1px solid var(--border-hairline);
      border-radius: 10px;
      padding: 10px 12px;
    }
    .sed-kpi-label {
      font-size: 11px;
      color: var(--text-secondary);
      margin-bottom: 4px;
    }
    .sed-kpi-val {
      font-size: 14.5px;
      font-weight: 600;
      font-family: var(--font-mono);
      color: var(--text-primary);
    }
    .sed-kpi-sub {
      font-size: 11px;
      color: var(--text-muted);
      font-family: var(--font-mono);
      margin-top: 2px;
    }
    .sed-panel {
      display: none;
      flex-direction: column;
      gap: 12px;
    }
    .sed-panel.active {
      display: flex;
    }
    .sed-canvas-wrap {
      width: 100%;
      border: 1px solid var(--border-hairline);
      border-radius: 10px;
      overflow: hidden;
      background: var(--canvas-bg);
    }
    .sed-canvas {
      display: block;
      width: 100%;
      height: 390px;
    }
    .sed-corner-canvas {
      display: block;
      width: 100%;
      height: 410px;
    }
    .sed-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 12px;
      font-family: var(--font-mono);
    }
    .sed-table th,
    .sed-table td {
      text-align: left;
      padding: 7px 10px;
      border-bottom: 1px solid var(--border-hairline);
    }
    .sed-table th {
      font-family: var(--font-sans);
      font-size: 11.5px;
      color: var(--text-secondary);
      font-weight: 600;
    }
    .sed-table input[type="number"] {
      width: 86px;
      background: var(--bg-surface-2);
      color: var(--text-primary);
      border: 1px solid var(--border-strong);
      border-radius: 6px;
      padding: 3px 6px;
      font-size: 12px;
      font-family: var(--font-mono);
    }
  `;
  document.head.appendChild(style);
}

const VALID_SED_TABS: ReadonlySet<string> = new Set(['sed', 'posteriors', 'photometry']);
const VALID_DUST_LAWS: ReadonlySet<string> = new Set(['calzetti2000', 'smc', 'charlot_fall2000']);

function sanitizeErrorMessage(raw: string): string {
  const cleaned = raw.replace(/[\r\n\t]+/g, ' ').trim();
  if (!cleaned) return 'Unknown error';
  return cleaned.length > 240 ? `${cleaned.slice(0, 237)}...` : cleaned;
}

export class SedFitterModal {
  private static isAbortError(err: unknown): boolean {
    return (
      (err instanceof DOMException && err.name === 'AbortError') ||
      (err instanceof Error && err.name === 'AbortError') ||
      (typeof err === 'object' && err !== null && (err as { name?: string }).name === 'AbortError')
    );
  }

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
  private _focusTrap: ModalFocusTrap | null = null;
  private _unsubStore: (() => void) | null = null;
  private _listenerAbort = new AbortController();
  private _unbindBackdropClick: (() => void) | null = null;
  private _redrawRafId: number | null = null;
  private _presetsAbortController: AbortController | null = null;
  private destroyed = false;
  readonly el: HTMLElement;
  private openFlag = false;
  private activeTab: SedFitterTabId = 'sed';

  private presets: SedPresetSpec[] = [];
  private selectedPresetId = 'star_forming_spiral';
  private redshift = 0.25;
  private dustLaw: SedDustLawId = 'calzetti2000';
  private includeAgn = false;
  private applyIgm = true;
  private nWalkers = 32;
  private nSteps = 420;
  private photometry: SedPhotometryBand[] = [];
  private result: SedFitterResult | null = null;
  private runGeneration = 0;
  private activeAbortController: AbortController | null = null;

  private presetSelect: HTMLSelectElement | null = null;
  private redshiftInput: HTMLInputElement | null = null;
  private dustSelect: HTMLSelectElement | null = null;
  private walkersInput: HTMLInputElement | null = null;
  private stepsInput: HTMLInputElement | null = null;
  private agnCheckbox: HTMLInputElement | null = null;
  private igmCheckbox: HTMLInputElement | null = null;
  private statusEl: HTMLElement | null = null;
  private kpiStripEl: HTMLElement | null = null;
  private sedCanvas: HTMLCanvasElement | null = null;
  private cornerCanvas: HTMLCanvasElement | null = null;
  private postTableBody: HTMLElement | null = null;
  private photTableBody: HTMLElement | null = null;

  constructor(private opts: SedFitterModalOptions = {}) {
    injectStylesOnce();
    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop sed-backdrop';
    this.el.setAttribute('aria-hidden', 'true');
    this.renderShell();
    this.bindEvents();

    this._unsubStore = store.subscribe((_state, changed) => {
      if (
        !this.destroyed &&
        this.openFlag &&
        (changed.has('theme') || changed.has('colorblindSafe'))
      ) {
        this.redrawCanvases();
      }
    });
  }

  private cancelScheduledRedraw(): void {
    if (this._redrawRafId !== null) {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this._redrawRafId);
      }
      this._redrawRafId = null;
    }
  }

  private scheduleRedraw(expectedGen?: number): void {
    this.cancelScheduledRedraw();
    if (this.destroyed || !this.openFlag) return;
    if (typeof requestAnimationFrame !== 'function') {
      if (expectedGen === undefined || expectedGen === this.runGeneration) {
        this.redrawCanvases();
      }
      return;
    }
    this._redrawRafId = requestAnimationFrame(() => {
      this._redrawRafId = null;
      if (this.destroyed || !this.openFlag) return;
      if (expectedGen !== undefined && expectedGen !== this.runGeneration) return;
      this.redrawCanvases();
    });
  }

  private abortInFlight(): void {
    this.runGeneration += 1;
    this._presetsAbortController?.abort();
    this._presetsAbortController = null;
    this.activeAbortController?.abort();
    this.activeAbortController = null;
  }

  isOpen(): boolean {
    return this.openFlag;
  }

  open(tab?: SedFitterTabId): void {
    if (this.destroyed) return;
    if (tab && VALID_SED_TABS.has(tab)) {
      this.activeTab = tab;
    }
    if (this.openFlag) {
      this.syncTabs();
      if (this.result) {
        this.scheduleRedraw();
      }
      return;
    }
    this.openFlag = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    (this._focusTrap ??= new ModalFocusTrap(this.el, {
      onEscape: () => this.close(),
    })).activate();
    this._unbindBackdropClick?.();
    this._unbindBackdropClick = bindBackdropClickGuard(this.el, () => this.close());
    this._bindRovingTablists();
    uisfx.play('popover-open');
    this.syncTabs();
    if (this.presets.length === 0) {
      void this.loadPresetsAndRun();
    } else if (!this.result) {
      void this.runFit();
    } else {
      this.scheduleRedraw();
    }
  }

  close(opts?: { silent?: boolean }): void {
    this.cancelScheduledRedraw();
    this._unbindRovingTablists();
    this._unbindBackdropClick?.();
    this._unbindBackdropClick = null;
    this.abortInFlight();
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!this.openFlag) return;
    this.openFlag = false;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    if (!opts?.silent) uisfx.play('popover-close');
    this.opts.onClose?.();
  }

  private renderShell(): void {
    this.el.innerHTML = `
      <div class="sed-card" role="dialog" aria-modal="true" aria-label="Broadband SED Bayesian MCMC Fitter" tabindex="-1">
        <header class="sed-header">
          <div class="sed-title-group">
            ${iconSvg('jwst-prism', 16)}
            <h2 class="sed-title">Broadband SED Bayesian MCMC Fitter</h2>
          </div>
          <div class="sed-header-actions">
            <button type="button" class="sed-btn" data-action="export-csv">CSV</button>
            <button type="button" class="sed-btn" data-action="export-latex">ApJ LaTeX</button>
            <button type="button" class="sed-btn" data-action="close" aria-label="Close">Close</button>
          </div>
        </header>

        <section class="sed-controls">
          <label class="sed-field">
            <span>Preset</span>
            <select data-el="preset">
              <option value="star_forming_spiral">Star-Forming Spiral (z = 0.25)</option>
              <option value="quiescent_elliptical">Quiescent Elliptical (z = 0.60)</option>
              <option value="dusty_agn_starburst">Dusty AGN Host (z = 1.50)</option>
              <option value="jwst_highz_lbg">JWST High-z LBG (z = 5.50)</option>
            </select>
          </label>
          <label class="sed-field">
            <span>Redshift <i>z</i></span>
            <input type="number" data-el="redshift" min="0.001" max="18" step="0.05" value="0.25" />
          </label>
          <label class="sed-field">
            <span>Dust Law</span>
            <select data-el="dust">
              <option value="calzetti2000">Calzetti (2000)</option>
              <option value="smc">SMC (Gordon+03)</option>
              <option value="charlot_fall2000">Charlot &amp; Fall (2000)</option>
            </select>
          </label>
          <label class="sed-field">
            <span>Walkers</span>
            <input type="number" data-el="walkers" min="16" max="64" step="2" value="32" />
          </label>
          <label class="sed-field">
            <span>Steps</span>
            <input type="number" data-el="steps" min="120" max="1500" step="30" value="420" />
          </label>
          <label class="sed-check">
            <input type="checkbox" data-el="agn" />
            <span>Torus AGN (<i>f</i><sub>AGN</sub>)</span>
          </label>
          <label class="sed-check">
            <input type="checkbox" data-el="igm" checked />
            <span>Madau IGM</span>
          </label>
          <button type="button" class="sed-btn sed-btn-primary" data-action="run">Run MCMC</button>
        </section>

        <div class="sed-tabs">
          <div class="sed-tab-list" role="tablist" aria-label="SED fitter sections">
            <button type="button" class="sed-tab-btn active" role="tab" id="sed-tab-sed" aria-controls="sed-panel-sed" tabindex="0" aria-selected="true" data-tab="sed">SED &amp; Residuals</button>
            <button type="button" class="sed-tab-btn" role="tab" id="sed-tab-posteriors" aria-controls="sed-panel-posteriors" tabindex="-1" aria-selected="false" data-tab="posteriors">Posteriors</button>
            <button type="button" class="sed-tab-btn" role="tab" id="sed-tab-photometry" aria-controls="sed-panel-photometry" tabindex="-1" aria-selected="false" data-tab="photometry">Photometry</button>
          </div>
          <div class="sed-status" data-el="status" role="status" aria-live="polite">Ready</div>
        </div>

        <div class="sed-body">
          <div class="sed-kpis" data-el="kpis"></div>

          <div class="sed-panel active" id="sed-panel-sed" role="tabpanel" aria-labelledby="sed-tab-sed" aria-hidden="false" data-panel="sed">
            <div class="sed-canvas-wrap">
              <canvas role="img" class="sed-canvas" data-el="sed-canvas" aria-label="Broadband SED model fit and residuals plot"></canvas>
            </div>
          </div>

          <div class="sed-panel" id="sed-panel-posteriors" role="tabpanel" aria-labelledby="sed-tab-posteriors" aria-hidden="true" data-panel="posteriors">
            <div class="sed-canvas-wrap">
              <canvas role="img" class="sed-corner-canvas" data-el="corner-canvas" aria-label="Posterior corner plot of stellar population parameters"></canvas>
            </div>
            <table class="sed-table">
              <thead>
                <tr>
                  <th scope="col">Parameter</th>
                  <th scope="col">Median (16th&#8211;84th)</th>
                  <th scope="col">MAP</th>
                  <th scope="col">Std</th>
                  <th scope="col">R̂</th>
                </tr>
              </thead>
              <tbody data-el="post-tbody"></tbody>
            </table>
          </div>

          <div class="sed-panel" id="sed-panel-photometry" role="tabpanel" aria-labelledby="sed-tab-photometry" aria-hidden="true" data-panel="photometry">
            <table class="sed-table">
              <thead>
                <tr>
                  <th scope="col">Band</th>
                  <th scope="col">Survey</th>
                  <th scope="col">&#955;<sub>eff</sub> (&#956;m)</th>
                  <th scope="col"><i>f</i><sub>obs</sub> (&#956;Jy)</th>
                  <th scope="col">&#963;<sub>obs</sub> (&#956;Jy)</th>
                  <th scope="col"><i>f</i><sub>model</sub> (&#956;Jy)</th>
                  <th scope="col">Residual (&#963;)</th>
                </tr>
              </thead>
              <tbody data-el="phot-tbody"></tbody>
            </table>
          </div>
        </div>
      </div>
    `;

    this.presetSelect = this.el.querySelector<HTMLSelectElement>('[data-el="preset"]');
    this.redshiftInput = this.el.querySelector<HTMLInputElement>('[data-el="redshift"]');
    this.dustSelect = this.el.querySelector<HTMLSelectElement>('[data-el="dust"]');
    this.walkersInput = this.el.querySelector<HTMLInputElement>('[data-el="walkers"]');
    this.stepsInput = this.el.querySelector<HTMLInputElement>('[data-el="steps"]');
    this.agnCheckbox = this.el.querySelector<HTMLInputElement>('[data-el="agn"]');
    this.igmCheckbox = this.el.querySelector<HTMLInputElement>('[data-el="igm"]');
    this.statusEl = this.el.querySelector<HTMLElement>('[data-el="status"]');
    this.kpiStripEl = this.el.querySelector<HTMLElement>('[data-el="kpis"]');
    this.sedCanvas = this.el.querySelector<HTMLCanvasElement>('[data-el="sed-canvas"]');
    this.cornerCanvas = this.el.querySelector<HTMLCanvasElement>('[data-el="corner-canvas"]');
    this.postTableBody = this.el.querySelector<HTMLElement>('[data-el="post-tbody"]');
    this.photTableBody = this.el.querySelector<HTMLElement>('[data-el="phot-tbody"]');
  }

  private bindEvents(): void {
    const signal = this._listenerAbort.signal;

    this.el.addEventListener(
      'click',
      (e) => {
        if (this.destroyed) return;
        const target = e.target;
        if (!(target instanceof Element)) return;
        const btn = target.closest<HTMLElement>('[data-action],[data-tab]');
        if (!btn) return;
        const action = btn.dataset.action;
        if (action === 'close') {
          this.close();
        } else if (action === 'run') {
          void this.runFit();
        } else if (action === 'export-csv') {
          if (
            this.result &&
            typeof this.result.csv_export === 'string' &&
            this.result.csv_export.length > 0
          ) {
            const zLabel = Number.isFinite(this.result.redshift)
              ? this.result.redshift.toFixed(2)
              : 'unknown';
            downloadTextFile(
              this.result.csv_export,
              `sed_mcmc_z${zLabel}.csv`,
              'text/csv;charset=utf-8',
            );
            this.opts.onNotify?.('Exported SED posterior CSV');
          }
        } else if (action === 'export-latex') {
          if (
            this.result &&
            typeof this.result.latex_export === 'string' &&
            this.result.latex_export.length > 0
          ) {
            const zLabel = Number.isFinite(this.result.redshift)
              ? this.result.redshift.toFixed(2)
              : 'unknown';
            downloadTextFile(this.result.latex_export, `sed_mcmc_z${zLabel}.tex`);
            this.opts.onNotify?.('Exported ApJ LaTeX table');
          }
        } else if (btn.dataset.tab && VALID_SED_TABS.has(btn.dataset.tab)) {
          this.activeTab = btn.dataset.tab as SedFitterTabId;
          this.syncTabs();
          this.scheduleRedraw();
        }
      },
      { signal },
    );

    this.presetSelect?.addEventListener(
      'change',
      () => {
        if (this.destroyed || !this.presetSelect) return;
        this.selectedPresetId = this.presetSelect.value;
        const spec = this.presets.find((p) => p.id === this.selectedPresetId);
        if (spec) {
          this.applyPresetSpec(spec);
        } else {
          this.photometry = [];
        }
        void this.runFit();
      },
      { signal },
    );

    this.redshiftInput?.addEventListener(
      'change',
      () => {
        if (this.destroyed || !this.redshiftInput) return;
        const raw = this.redshiftInput.value.trim();
        const val = raw === '' ? Number.NaN : Number(raw);
        if (!Number.isFinite(val)) {
          this.redshiftInput.value = formatRedshiftInput(this.redshift);
          return;
        }
        this.redshift = Math.max(0.001, Math.min(18, val));
        this.redshiftInput.value = formatRedshiftInput(this.redshift);
      },
      { signal },
    );
    this.dustSelect?.addEventListener(
      'change',
      () => {
        if (this.destroyed || !this.dustSelect) return;
        const val = this.dustSelect.value;
        if (VALID_DUST_LAWS.has(val)) {
          this.dustLaw = val as SedDustLawId;
        } else {
          this.dustSelect.value = this.dustLaw;
        }
      },
      { signal },
    );
    this.walkersInput?.addEventListener(
      'change',
      () => {
        if (this.destroyed || !this.walkersInput) return;
        const raw = this.walkersInput.value.trim();
        const val = raw === '' ? Number.NaN : Number(raw);
        if (!Number.isFinite(val)) {
          this.walkersInput.value = String(this.nWalkers);
          return;
        }
        this.nWalkers = Math.max(16, Math.min(64, Math.round(val / 2) * 2));
        this.walkersInput.value = String(this.nWalkers);
      },
      { signal },
    );
    this.stepsInput?.addEventListener(
      'change',
      () => {
        if (this.destroyed || !this.stepsInput) return;
        const raw = this.stepsInput.value.trim();
        const val = raw === '' ? Number.NaN : Number(raw);
        if (!Number.isFinite(val)) {
          this.stepsInput.value = String(this.nSteps);
          return;
        }
        this.nSteps = Math.max(120, Math.min(1500, Math.round(val)));
        this.stepsInput.value = String(this.nSteps);
      },
      { signal },
    );
    this.agnCheckbox?.addEventListener(
      'change',
      () => {
        if (this.destroyed || !this.agnCheckbox) return;
        this.includeAgn = this.agnCheckbox.checked;
      },
      { signal },
    );
    this.igmCheckbox?.addEventListener(
      'change',
      () => {
        if (this.destroyed || !this.igmCheckbox) return;
        this.applyIgm = this.igmCheckbox.checked;
      },
      { signal },
    );

    this.photTableBody?.addEventListener(
      'change',
      (e) => {
        if (this.destroyed) return;
        const target = e.target;
        if (!(target instanceof HTMLInputElement) || target.dataset.photIdx === undefined) return;
        const idx = Number(target.dataset.photIdx);
        const field = target.dataset.photField;
        if (!Number.isInteger(idx) || idx < 0 || idx >= this.photometry.length) return;
        if (field !== 'flux' && field !== 'err') return;
        const band = this.photometry[idx];
        const raw = target.value.trim();
        const val = raw === '' ? Number.NaN : Number(raw);
        if (!Number.isFinite(val) || val <= 0) {
          const prev = field === 'flux' ? band.flux_ujy : band.flux_err_ujy;
          target.value = safePrecision(prev, field === 'flux' ? 4 : 3, '');
          return;
        }
        if (field === 'flux') band.flux_ujy = val;
        if (field === 'err') band.flux_err_ujy = val;
      },
      { signal },
    );
  }

  private syncTabs(): void {
    syncRovingTablistState(
      Array.from(this.el.querySelectorAll<HTMLElement>('.sed-tab-btn')),
      (btn) => btn.dataset.tab === this.activeTab,
    );
    this.el.querySelectorAll<HTMLElement>('.sed-panel').forEach((panel) => {
      const active = panel.dataset.panel === this.activeTab;
      panel.classList.toggle('active', active);
      panel.setAttribute('aria-hidden', active ? 'false' : 'true');
    });
  }

  private applyPresetSpec(spec: SedPresetSpec): void {
    if (Number.isFinite(spec.redshift)) {
      this.redshift = Math.max(0.001, Math.min(18, spec.redshift));
    }
    if (VALID_DUST_LAWS.has(spec.dust_law)) {
      this.dustLaw = spec.dust_law;
    }
    this.includeAgn = Boolean(spec.include_agn);
    this.photometry = Array.isArray(spec.photometry)
      ? spec.photometry
          .filter((b): b is SedPhotometryBand => isPlainObject(b) && typeof b.band === 'string')
          .map((b) => ({ ...b }))
      : [];
    if (this.redshiftInput) this.redshiftInput.value = formatRedshiftInput(this.redshift);
    if (this.dustSelect) this.dustSelect.value = this.dustLaw;
    if (this.agnCheckbox) this.agnCheckbox.checked = this.includeAgn;
  }

  private async loadPresetsAndRun(): Promise<void> {
    if (this.destroyed || !this.openFlag) return;
    const startGen = this.runGeneration;
    this._presetsAbortController?.abort();
    const controller = new AbortController();
    this._presetsAbortController = controller;
    if (this.statusEl) this.statusEl.textContent = 'Loading presets...';
    try {
      const resp = await fetch(`${API_BASE}/api/sed-fitter/presets`, {
        signal: controller.signal,
      });
      if (this.destroyed || startGen !== this.runGeneration || controller.signal.aborted) return;
      if (resp.ok) {
        const data = (await resp.json().catch(() => null)) as { presets?: unknown } | null;
        if (this.destroyed || startGen !== this.runGeneration || controller.signal.aborted) return;
        const rawPresets = Array.isArray(data?.presets) ? data.presets : [];
        const validPresets = rawPresets.filter(
          (p): p is SedPresetSpec =>
            isPlainObject(p) && typeof p.id === 'string' && typeof p.name === 'string',
        );
        this.presets = validPresets;
        if (this.presets.length > 0) {
          if (this.presetSelect) {
            this.presetSelect.innerHTML = this.presets
              .map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}</option>`)
              .join('');
          }
          const initial = this.presets.find((p) => p.id === this.selectedPresetId) ?? this.presets[0];
          this.selectedPresetId = initial.id;
          if (this.presetSelect) this.presetSelect.value = initial.id;
          this.applyPresetSpec(initial);
        }
      }
    } catch (err) {
      if (
        this.destroyed ||
        startGen !== this.runGeneration ||
        controller.signal.aborted ||
        SedFitterModal.isAbortError(err)
      ) {
        return;
      }
      // Fallback to server-side preset resolution on runFit
    } finally {
      if (this._presetsAbortController === controller) {
        this._presetsAbortController = null;
      }
    }
    if (!this.destroyed && this.openFlag && startGen === this.runGeneration) {
      await this.runFit();
    }
  }

  private async runFit(): Promise<void> {
    if (this.destroyed || !this.openFlag) return;
    const gen = ++this.runGeneration;
    this.activeAbortController?.abort();
    const controller = new AbortController();
    this.activeAbortController = controller;
    if (this.statusEl) this.statusEl.textContent = 'Sampling MCMC...';

    const useServerPreset = this.photometry.length < 3;
    const safeRedshift = Number.isFinite(this.redshift)
      ? Math.max(0.001, Math.min(18, this.redshift))
      : 0.25;
    const safeWalkers = Number.isFinite(this.nWalkers)
      ? Math.max(16, Math.min(64, Math.round(this.nWalkers / 2) * 2))
      : 32;
    const safeSteps = Number.isFinite(this.nSteps)
      ? Math.max(120, Math.min(1500, Math.round(this.nSteps)))
      : 420;
    const payload = {
      preset_id: useServerPreset ? this.selectedPresetId : null,
      ...(useServerPreset ? {} : { redshift: safeRedshift }),
      dust_law: this.dustLaw,
      include_agn: this.includeAgn,
      apply_igm: this.applyIgm,
      photometry: this.photometry,
      n_walkers: safeWalkers,
      n_steps: safeSteps,
      burn_fraction: 0.35,
      seed: 422025,
    };

    try {
      const t0 = performance.now();
      const resp = await fetch(`${API_BASE}/api/sed-fitter/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (this.destroyed || gen !== this.runGeneration || controller.signal.aborted) return;
      if (!resp.ok) {
        const errBody = (await resp.json().catch(() => null)) as { error?: unknown } | null;
        if (this.destroyed || gen !== this.runGeneration || controller.signal.aborted) return;
        const serverMsg =
          isPlainObject(errBody) && typeof errBody.error === 'string' && errBody.error.trim()
            ? errBody.error.trim()
            : `HTTP ${resp.status}`;
        throw new Error(serverMsg);
      }
      const rawRes = (await resp.json().catch(() => null)) as SedFitterResult | null;
      if (this.destroyed || gen !== this.runGeneration || controller.signal.aborted) return;
      if (!isPlainObject(rawRes)) {
        throw new Error('Malformed SED fitter response');
      }
      const residuals = Array.isArray(rawRes.band_residuals)
        ? rawRes.band_residuals.filter((b): b is SedBandResidual => isPlainObject(b))
        : [];
      const res: SedFitterResult = {
        ...rawRes,
        posteriors: Array.isArray(rawRes.posteriors)
          ? rawRes.posteriors.filter((p): p is SedPosteriorSummary => isPlainObject(p))
          : [],
        band_residuals: residuals,
        sed_curve: Array.isArray(rawRes.sed_curve)
          ? rawRes.sed_curve.filter((pt): pt is SedCurvePoint => isPlainObject(pt))
          : [],
        samples: Array.isArray(rawRes.samples)
          ? rawRes.samples.filter((s): s is SedPosteriorSample => isPlainObject(s))
          : [],
      };
      const elapsed = Math.round(performance.now() - t0);
      this.result = res;
      if (Number.isFinite(res.redshift)) {
        this.redshift = Math.max(0.001, Math.min(18, res.redshift));
        if (this.redshiftInput) this.redshiftInput.value = formatRedshiftInput(this.redshift);
      }
      this.photometry = residuals.map((b) => ({
        band: b.band,
        flux_ujy: b.flux_obs_ujy,
        flux_err_ujy: b.flux_err_ujy,
        lambda_eff_um: b.lambda_eff_um,
        width_um: b.width_um,
      }));
      const chi2Label = safeFixed(res.reduced_chi2, 2);
      const accLabel = Number.isFinite(res.acceptance_fraction)
        ? `${(res.acceptance_fraction * 100).toFixed(0)}%`
        : '\u2014';
      if (this.statusEl) {
        this.statusEl.textContent = `χ²/ν = ${chi2Label}, Acc ${accLabel}, ${elapsed} ms`;
      }
      this.renderKpis(res);
      this.renderPosteriorTable(res);
      this.renderPhotometryTable(res);
      this.scheduleRedraw(gen);
    } catch (err) {
      if (
        this.destroyed ||
        gen !== this.runGeneration ||
        controller.signal.aborted ||
        SedFitterModal.isAbortError(err)
      ) {
        return;
      }
      const msg = sanitizeErrorMessage(err instanceof Error ? err.message : String(err));
      if (this.statusEl) this.statusEl.textContent = `Error: ${msg}`;
      this.opts.onNotify?.('SED MCMC fit failed', msg);
    } finally {
      if (this.activeAbortController === controller) {
        this.activeAbortController = null;
      }
    }
  }

  private renderKpis(res: SedFitterResult): void {
    if (!this.kpiStripEl) return;
    const posteriors = (Array.isArray(res.posteriors) ? res.posteriors : []).filter(
      (p): p is SedPosteriorSummary => isPlainObject(p),
    );
    const pick = (name: string) => posteriors.find((p) => p.name === name);
    const kpiItems: Array<{ label: string; val: string; sub: string }> = [];
    for (const name of ['log_mstar', 'log_sfr', 'a_v', 'age_gyr', 'log_z_zsun']) {
      const p = pick(name);
      if (!p) continue;
      const hi = Number.isFinite(p.p84) && Number.isFinite(p.p50) ? safeFixed(p.p84 - p.p50, 2) : '\u2014';
      const lo = Number.isFinite(p.p50) && Number.isFinite(p.p16) ? safeFixed(p.p50 - p.p16, 2) : '\u2014';
      kpiItems.push({
        label: formatParamHtml(name),
        val: safeFixed(p.p50, 2),
        sub: `+${hi} / -${lo}`,
      });
    }
    const dofLabel = Number.isFinite(res.dof) ? String(res.dof) : '\u2014';
    const drawsLabel = Number.isFinite(res.n_posterior_draws) ? String(res.n_posterior_draws) : '\u2014';
    kpiItems.push({
      label: '<i>&#967;</i><sup>2</sup><sub>&#957;</sub>',
      val: safeFixed(res.reduced_chi2, 2),
      sub: `dof ${dofLabel}, ${drawsLabel} draws`,
    });

    this.kpiStripEl.innerHTML = kpiItems
      .map(
        (k) => `
          <div class="sed-kpi">
            <div class="sed-kpi-label">${k.label}</div>
            <div class="sed-kpi-val">${escapeHtml(k.val)}</div>
            <div class="sed-kpi-sub">${escapeHtml(k.sub)}</div>
          </div>
        `,
      )
      .join('');
  }

  private renderPosteriorTable(res: SedFitterResult): void {
    if (!this.postTableBody) return;
    const posteriors = (Array.isArray(res.posteriors) ? res.posteriors : []).filter(
      (p): p is SedPosteriorSummary => isPlainObject(p),
    );
    this.postTableBody.innerHTML = posteriors
      .map((p) => {
        const hi = Number.isFinite(p.p84) && Number.isFinite(p.p50) ? safeFixed(p.p84 - p.p50, 3) : '\u2014';
        const lo = Number.isFinite(p.p50) && Number.isFinite(p.p16) ? safeFixed(p.p50 - p.p16, 3) : '\u2014';
        return `
          <tr>
            <td>${formatParamHtml(p.name)}</td>
            <td>${safeFixed(p.p50, 3)} (+${hi} / -${lo})</td>
            <td>${safeFixed(p.map_value, 3)}</td>
            <td>${safeFixed(p.std, 3)}</td>
            <td>${safeFixed(p.r_hat, 3)}</td>
          </tr>
        `;
      })
      .join('');
  }

  private renderPhotometryTable(res: SedFitterResult): void {
    if (!this.photTableBody) return;
    const residuals = (Array.isArray(res.band_residuals) ? res.band_residuals : []).filter(
      (b): b is SedBandResidual => isPlainObject(b),
    );
    this.photTableBody.innerHTML = residuals
      .map(
        (b, idx) => `
          <tr>
            <td>${escapeHtml(b.band)}</td>
            <td>${escapeHtml(b.survey)}</td>
            <td>${safeFixed(b.lambda_eff_um, 3)}</td>
            <td><input type="number" step="any" data-phot-idx="${idx}" data-phot-field="flux" aria-label="Observed flux for ${escapeHtml(b.band)} in microJanskys" value="${safePrecision(b.flux_obs_ujy, 4, '')}" /></td>
            <td><input type="number" step="any" data-phot-idx="${idx}" data-phot-field="err" aria-label="Flux uncertainty for ${escapeHtml(b.band)} in microJanskys" value="${safePrecision(b.flux_err_ujy, 3, '')}" /></td>
            <td>${safePrecision(b.flux_model_ujy, 4)}</td>
            <td>${typeof b.residual_sigma === 'number' && Number.isFinite(b.residual_sigma) ? `${b.residual_sigma >= 0 ? '+' : ''}${b.residual_sigma.toFixed(2)}` : '\u2014'}</td>
          </tr>
        `,
      )
      .join('');
  }

  private redrawCanvases(): void {
    if (this.destroyed || !this.result) return;
    if (this.activeTab === 'sed') {
      this.drawSedPlot(this.result);
    } else if (this.activeTab === 'posteriors') {
      this.drawCornerPlot(this.result);
    }
  }

  private drawSedPlot(res: SedFitterResult): void {
    if (!this.sedCanvas) return;
    const setup = setupHiDpiCanvas(this.sedCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const theme = getPlotTheme();

    ctx.fillStyle = theme.bg;
    ctx.fillRect(0, 0, w, h);

    const padL = 64;
    const padR = 20;
    const padT = 22;
    const padB = 42;
    const gap = 14;
    const plotW = w - padL - padR;
    const topH = Math.floor((h - padT - padB - gap) * 0.72);
    const botTop = padT + topH + gap;
    const botH = h - padB - botTop;
    if (plotW <= 10 || topH <= 10 || botH <= 10) return;

    const sedCurve = Array.isArray(res.sed_curve) ? res.sed_curve : [];
    const bandResiduals = Array.isArray(res.band_residuals) ? res.band_residuals : [];

    const logLMin = Math.log10(0.11);
    const logLMax = Math.log10(30.0);
    const toX = (lam: number) =>
      padL + ((Math.log10(Math.max(lam, 0.05)) - logLMin) / (logLMax - logLMin)) * plotW;

    let minObsF = Number.POSITIVE_INFINITY;
    let maxObsF = Number.NEGATIVE_INFINITY;
    for (const pt of sedCurve) {
      if (pt && Number.isFinite(pt.flux_total_ujy) && pt.flux_total_ujy > 1e-6) {
        if (pt.flux_total_ujy < minObsF) minObsF = pt.flux_total_ujy;
        if (pt.flux_total_ujy > maxObsF) maxObsF = pt.flux_total_ujy;
      }
    }
    for (const b of bandResiduals) {
      if (b && Number.isFinite(b.flux_obs_ujy) && b.flux_obs_ujy > 1e-6) {
        if (b.flux_obs_ujy < minObsF) minObsF = b.flux_obs_ujy;
        if (b.flux_obs_ujy > maxObsF) maxObsF = b.flux_obs_ujy;
      }
    }
    const maxF = Number.isFinite(maxObsF) && maxObsF > 1e-3 ? maxObsF : 1e-3;
    const minCandidate = Number.isFinite(minObsF) ? Math.min(minObsF, maxF * 1e-3) : maxF * 1e-3;
    const minF = Math.max(maxF * 1e-4, minCandidate * 0.35);
    const logFMin = Math.log10(minF);
    const logFMax = Math.log10(maxF * 2.2);
    const logFSpan = Number.isFinite(logFMax - logFMin) && logFMax > logFMin ? logFMax - logFMin : 1;
    const toY = (f: number) => {
      const safeF = Number.isFinite(f) ? Math.max(f, minF * 0.5) : minF * 0.5;
      const lf = Math.log10(safeF);
      return padT + topH - ((lf - logFMin) / logFSpan) * topH;
    };

    // Panel backgrounds
    ctx.fillStyle = theme.panelBg;
    ctx.fillRect(padL, padT, plotW, topH);
    ctx.fillRect(padL, botTop, plotW, botH);

    // Wavelength gridlines
    const waveTicks = [0.2, 0.5, 1, 2, 5, 10, 20];
    ctx.strokeStyle = theme.grid;
    ctx.lineWidth = 1;
    ctx.font = `11px ${UI_SANS}`;
    ctx.fillStyle = theme.textSec;
    ctx.textAlign = 'center';
    for (const wt of waveTicks) {
      const x = toX(wt);
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + topH);
      ctx.moveTo(x, botTop);
      ctx.lineTo(x, botTop + botH);
      ctx.stroke();
      ctx.fillText(`${wt}`, x, h - 18);
    }
    ctx.fillText('Observed Wavelength λ (μm)', padL + plotW / 2, h - 4);

    // Flux Y ticks
    ctx.textAlign = 'right';
    if (Number.isFinite(logFMin) && Number.isFinite(logFMax)) {
      const dMin = Math.ceil(logFMin);
      const dMax = Math.min(dMin + 24, Math.floor(logFMax));
      for (let d = dMin; d <= dMax; d++) {
        const y = toY(Math.pow(10, d));
        if (!Number.isFinite(y) || y < padT || y > padT + topH) continue;
        ctx.beginPath();
        ctx.moveTo(padL, y);
        ctx.lineTo(padL + plotW, y);
        ctx.stroke();
        ctx.fillText(formatPowerOfTen(d), padL - 7, y + 4);
      }
    }

    // 16-84% posterior envelope
    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, plotW, topH);
    ctx.clip();

    if (sedCurve.length > 1) {
      const validEnv = sedCurve.filter(
        (pt) =>
          pt &&
          Number.isFinite(pt.lambda_obs_um) &&
          pt.lambda_obs_um > 0 &&
          Number.isFinite(pt.flux_p16_ujy) &&
          Number.isFinite(pt.flux_p84_ujy),
      );
      if (validEnv.length > 1) {
        ctx.beginPath();
        validEnv.forEach((pt, i) => {
          const x = toX(pt.lambda_obs_um);
          const y = toY(pt.flux_p84_ujy);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        for (let i = validEnv.length - 1; i >= 0; i--) {
          const pt = validEnv[i];
          ctx.lineTo(toX(pt.lambda_obs_um), toY(pt.flux_p16_ujy));
        }
        ctx.closePath();
        ctx.fillStyle = theme.isLight ? 'rgba(3, 105, 161, 0.14)' : 'rgba(56, 189, 248, 0.16)';
        ctx.fill();
      }

      // Dust IR component (dashed)
      ctx.beginPath();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = theme.amber;
      ctx.lineWidth = 1.2;
      let startedDust = false;
      for (const pt of sedCurve) {
        if (!pt || !Number.isFinite(pt.lambda_obs_um) || pt.lambda_obs_um <= 0 || !Number.isFinite(pt.flux_dust_ujy)) {
          startedDust = false;
          continue;
        }
        if (pt.flux_dust_ujy <= minF * 0.6) continue;
        const x = toX(pt.lambda_obs_um);
        const y = toY(pt.flux_dust_ujy);
        if (!startedDust) {
          ctx.moveTo(x, y);
          startedDust = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();

      // AGN torus component (dashed violet)
      if (res.include_agn) {
        ctx.beginPath();
        ctx.strokeStyle = theme.violet;
        let startedAgn = false;
        for (const pt of sedCurve) {
          if (!pt || !Number.isFinite(pt.lambda_obs_um) || pt.lambda_obs_um <= 0 || !Number.isFinite(pt.flux_agn_ujy)) {
            startedAgn = false;
            continue;
          }
          if (pt.flux_agn_ujy <= minF * 0.6) continue;
          const x = toX(pt.lambda_obs_um);
          const y = toY(pt.flux_agn_ujy);
          if (!startedAgn) {
            ctx.moveTo(x, y);
            startedAgn = true;
          } else {
            ctx.lineTo(x, y);
          }
        }
        ctx.stroke();
      }
      ctx.setLineDash([]);

      // Total best-fit SED curve
      ctx.beginPath();
      ctx.strokeStyle = theme.cyan;
      ctx.lineWidth = 2;
      let startedTotal = false;
      for (const pt of sedCurve) {
        if (!pt || !Number.isFinite(pt.lambda_obs_um) || pt.lambda_obs_um <= 0 || !Number.isFinite(pt.flux_total_ujy)) {
          startedTotal = false;
          continue;
        }
        const x = toX(pt.lambda_obs_um);
        const y = toY(pt.flux_total_ujy);
        if (!startedTotal) {
          ctx.moveTo(x, y);
          startedTotal = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
    }

    // Observed photometry points + 1-sigma error bars
    for (const b of bandResiduals) {
      if (!b || !Number.isFinite(b.lambda_eff_um) || b.lambda_eff_um <= 0 || !Number.isFinite(b.flux_obs_ujy)) {
        continue;
      }
      const x = toX(b.lambda_eff_um);
      const y = toY(b.flux_obs_ujy);
      if (Number.isFinite(b.flux_err_ujy) && b.flux_err_ujy >= 0) {
        const yHi = toY(b.flux_obs_ujy + b.flux_err_ujy);
        const yLo = toY(Math.max(b.flux_obs_ujy - b.flux_err_ujy, minF * 0.5));
        ctx.strokeStyle = theme.rose;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(x, yLo);
        ctx.lineTo(x, yHi);
        ctx.stroke();
      }

      ctx.fillStyle = theme.rose;
      ctx.beginPath();
      ctx.arc(x, y, 3.6, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    // Residual panel (-4 to +4 sigma)
    const rMax = 4.0;
    const toRY = (r: number) => botTop + botH / 2 - (Math.max(-rMax, Math.min(rMax, r)) / rMax) * (botH * 0.44);
    ctx.strokeStyle = theme.border;
    ctx.beginPath();
    ctx.moveTo(padL, toRY(0));
    ctx.lineTo(padL + plotW, toRY(0));
    ctx.stroke();

    for (const b of bandResiduals) {
      if (!b || !Number.isFinite(b.lambda_eff_um) || b.lambda_eff_um <= 0 || !Number.isFinite(b.residual_sigma)) {
        continue;
      }
      const x = toX(b.lambda_eff_um);
      const y = toRY(b.residual_sigma);
      ctx.fillStyle = Math.abs(b.residual_sigma) > 2.5 ? theme.amber : theme.emerald;
      ctx.beginPath();
      ctx.arc(x, y, 3.2, 0, Math.PI * 2);
      ctx.fill();
    }

    // Borders & Y axis labels
    ctx.strokeStyle = theme.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, plotW, topH);
    ctx.strokeRect(padL, botTop, plotW, botH);

    ctx.save();
    ctx.fillStyle = theme.text;
    ctx.font = `11.5px ${UI_SANS}`;
    ctx.translate(15, padT + topH / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.fillText('Flux Density fν (μJy)', 0, 0);
    ctx.restore();

    ctx.save();
    ctx.fillStyle = theme.textSec;
    ctx.font = `11px ${UI_SANS}`;
    ctx.translate(15, botTop + botH / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.fillText('Residual (σ)', 0, 0);
    ctx.restore();
  }

  private drawCornerPlot(res: SedFitterResult): void {
    if (!this.cornerCanvas) return;
    const setup = setupHiDpiCanvas(this.cornerCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const theme = getPlotTheme();

    ctx.fillStyle = theme.bg;
    ctx.fillRect(0, 0, w, h);

    const samples = Array.isArray(res.samples) ? res.samples : [];
    if (samples.length === 0) {
      ctx.fillStyle = theme.textSec;
      ctx.font = `12px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('No posterior samples available', w / 2, h / 2);
      return;
    }

    const dims: Array<{ key: keyof SedPosteriorSample; label: string }> = [
      { key: 'log_mstar', label: 'log₁₀(M★/M☉)' },
      { key: 'a_v', label: 'Aᵥ (mag)' },
      { key: 'age_gyr', label: 'Age (Gyr)' },
      { key: 'log_sfr', label: 'log₁₀(SFR)' },
    ];
    const k = dims.length;
    const padL = 58;
    const padT = 16;
    const padR = 16;
    const padB = 34;
    const gap = 8;
    const cellW = (w - padL - padR - gap * (k - 1)) / k;
    const cellH = (h - padT - padB - gap * (k - 1)) / k;
    if (cellW <= 4 || cellH <= 4) return;

    const bounds = dims.map((d) => {
      let lo = Number.POSITIVE_INFINITY;
      let hi = Number.NEGATIVE_INFINITY;
      for (const s of samples) {
        if (!s) continue;
        const v = s[d.key];
        if (!Number.isFinite(v)) continue;
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
        return { lo: 0, hi: 1, valid: false };
      }
      const rawSpan = hi - lo;
      const span = Number.isFinite(rawSpan) && rawSpan > 0.05 ? rawSpan : 0.05;
      return { lo: lo - 0.08 * span, hi: hi + 0.08 * span, valid: true };
    });

    ctx.font = `10.5px ${UI_SANS}`;
    for (let row = 0; row < k; row++) {
      for (let col = 0; col <= row; col++) {
        const x0 = padL + col * (cellW + gap);
        const y0 = padT + row * (cellH + gap);

        ctx.fillStyle = theme.panelBg;
        ctx.fillRect(x0, y0, cellW, cellH);
        ctx.strokeStyle = theme.border;
        ctx.strokeRect(x0, y0, cellW, cellH);

        if (row === col) {
          // 1D marginal histogram
          const bx = bounds[col];
          const span = bx.hi - bx.lo;
          if (bx.valid && Number.isFinite(span) && span > 0) {
            const bins = 18;
            const counts = Array.from({ length: bins }, (): number => 0);
            for (const s of samples) {
              if (!s) continue;
              const v = s[dims[col].key];
              if (!Number.isFinite(v)) continue;
              const rawIdx = Math.floor(((v - bx.lo) / span) * bins);
              if (!Number.isFinite(rawIdx)) continue;
              const bi = Math.min(bins - 1, Math.max(0, rawIdx));
              counts[bi] += 1;
            }
            let maxC = 1;
            for (let i = 0; i < bins; i++) {
              if (counts[i] > maxC) maxC = counts[i];
            }
            const bw = cellW / bins;
            ctx.fillStyle = theme.isLight ? 'rgba(3, 105, 161, 0.55)' : 'rgba(56, 189, 248, 0.55)';
            for (let i = 0; i < bins; i++) {
              const bh = (counts[i] / maxC) * (cellH - 8);
              ctx.fillRect(x0 + i * bw, y0 + cellH - bh, Math.max(1, bw - 1), bh);
            }
          }
        } else {
          // 2D posterior scatter
          const bx = bounds[col];
          const by = bounds[row];
          const xSpan = bx.hi - bx.lo;
          const ySpan = by.hi - by.lo;
          if (
            bx.valid &&
            by.valid &&
            Number.isFinite(xSpan) &&
            xSpan > 0 &&
            Number.isFinite(ySpan) &&
            ySpan > 0
          ) {
            ctx.fillStyle = theme.isLight ? 'rgba(3, 105, 161, 0.42)' : 'rgba(56, 189, 248, 0.45)';
            for (const s of samples) {
              if (!s) continue;
              const xv = s[dims[col].key];
              const yv = s[dims[row].key];
              if (!Number.isFinite(xv) || !Number.isFinite(yv)) continue;
              const px = x0 + ((xv - bx.lo) / xSpan) * cellW;
              const py = y0 + cellH - ((yv - by.lo) / ySpan) * cellH;
              ctx.fillRect(px - 1, py - 1, 2.2, 2.2);
            }
          }
        }

        if (row === k - 1) {
          ctx.fillStyle = theme.textSec;
          ctx.textAlign = 'center';
          ctx.fillText(dims[col].label, x0 + cellW / 2, y0 + cellH + 16);
        }
        if (col === 0 && row > 0) {
          ctx.save();
          ctx.fillStyle = theme.textSec;
          ctx.translate(x0 - 12, y0 + cellH / 2);
          ctx.rotate(-Math.PI / 2);
          ctx.textAlign = 'center';
          ctx.fillText(dims[row].label, 0, 0);
          ctx.restore();
        }
      }
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.cancelScheduledRedraw();
    this._unbindRovingTablists();
    this.close({ silent: true });
    this._listenerAbort.abort();
    this._unbindBackdropClick?.();
    this._unbindBackdropClick = null;
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this._unsubStore?.();
    this._unsubStore = null;
    if (this.sedCanvas) {
      this.sedCanvas.width = 0;
      this.sedCanvas.height = 0;
    }
    if (this.cornerCanvas) {
      this.cornerCanvas.width = 0;
      this.cornerCanvas.height = 0;
    }
    this.el.remove();
  }
}
