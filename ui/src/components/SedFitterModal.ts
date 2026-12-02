import { API_BASE } from '../api/client';
import { store } from '../state/store';
import { uisfx } from '../utils/uisfx';
import { escapeHtml } from '../utils/mathFormat';
import { safeFixed, safePrecision } from '../utils/safeFormat';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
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

interface PlotTheme {
  isLight: boolean;
  bg: string;
  panelBg: string;
  border: string;
  grid: string;
  text: string;
  textSec: string;
  accent: string;
  cyan: string;
  emerald: string;
  rose: string;
  violet: string;
  amber: string;
}

const UI_SANS =
  "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', 'Helvetica Neue', system-ui, sans-serif";

function getPlotTheme(): PlotTheme {
  const isLight = store.get().theme === 'light';
  if (isLight) {
    return {
      isLight: true,
      bg: '#f8f8f5',
      panelBg: '#ffffff',
      border: 'rgba(17, 19, 24, 0.24)',
      grid: 'rgba(17, 19, 24, 0.10)',
      text: '#111318',
      textSec: '#3b4250',
      accent: '#9a6508',
      cyan: '#0369a1',
      emerald: '#15803d',
      rose: '#be123c',
      violet: '#6d28d9',
      amber: '#b45309',
    };
  }
  return {
    isLight: false,
    bg: '#0c0d12',
    panelBg: '#12141c',
    border: 'rgba(255, 255, 255, 0.18)',
    grid: 'rgba(255, 255, 255, 0.08)',
    text: '#f4f5f7',
    textSec: '#b0b7c6',
    accent: '#f2cf80',
    cyan: '#38bdf8',
    emerald: '#4ade80',
    rose: '#fb7185',
    violet: '#a78bfa',
    amber: '#fbbf24',
  };
}

function setupHiDpiCanvas(canvas: HTMLCanvasElement): {
  ctx: CanvasRenderingContext2D;
  w: number;
  h: number;
} | null {
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(240, Math.floor(rect.width || canvas.clientWidth || 720));
  const h = Math.max(180, Math.floor(rect.height || canvas.clientHeight || 360));
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h };
}

function downloadTextFile(filename: string, content: string, mime = 'text/plain;charset=utf-8'): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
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

export class SedFitterModal {
  private _focusTrap: ModalFocusTrap | null = null;
  private _unsubStore: (() => void) | null = null;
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

  private presetSelect!: HTMLSelectElement;
  private redshiftInput!: HTMLInputElement;
  private dustSelect!: HTMLSelectElement;
  private walkersInput!: HTMLInputElement;
  private stepsInput!: HTMLInputElement;
  private agnCheckbox!: HTMLInputElement;
  private igmCheckbox!: HTMLInputElement;
  private statusEl!: HTMLElement;
  private kpiStripEl!: HTMLElement;
  private sedCanvas!: HTMLCanvasElement;
  private cornerCanvas!: HTMLCanvasElement;
  private postTableBody!: HTMLElement;
  private photTableBody!: HTMLElement;

  constructor(private opts: SedFitterModalOptions = {}) {
    injectStylesOnce();
    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop sed-backdrop';
    this.el.setAttribute('aria-hidden', 'true');
    this.renderShell();
    this.bindEvents();

    this._unsubStore = store.subscribe((_state, changed) => {
      if (this.openFlag && (changed.has('theme') || changed.has('colorblindSafe'))) {
        this.redrawCanvases();
      }
    });
  }

  isOpen(): boolean {
    return this.openFlag;
  }

  open(tab?: SedFitterTabId): void {
    (this._focusTrap ??= new ModalFocusTrap(this.el)).activate();
    if (tab) this.activeTab = tab;
    this.openFlag = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    uisfx.play('popover-open');
    this.syncTabs();
    if (this.presets.length === 0) {
      void this.loadPresetsAndRun();
    } else if (!this.result) {
      void this.runFit();
    } else {
      requestAnimationFrame(() => this.redrawCanvases());
    }
  }

  close(opts?: { silent?: boolean }): void {
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!this.openFlag) return;
    this.openFlag = false;
    this.runGeneration += 1;
    this.activeAbortController?.abort();
    this.activeAbortController = null;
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

        <nav class="sed-tabs" role="tablist">
          <div class="sed-tab-list">
            <button type="button" class="sed-tab-btn active" role="tab" aria-selected="true" data-tab="sed">SED &amp; Residuals</button>
            <button type="button" class="sed-tab-btn" role="tab" aria-selected="false" data-tab="posteriors">Posteriors</button>
            <button type="button" class="sed-tab-btn" role="tab" aria-selected="false" data-tab="photometry">Photometry</button>
          </div>
          <div class="sed-status" data-el="status" role="status" aria-live="polite">Ready</div>
        </nav>

        <div class="sed-body">
          <div class="sed-kpis" data-el="kpis"></div>

          <div class="sed-panel active" role="tabpanel" aria-hidden="false" data-panel="sed">
            <div class="sed-canvas-wrap">
              <canvas class="sed-canvas" data-el="sed-canvas"></canvas>
            </div>
          </div>

          <div class="sed-panel" role="tabpanel" aria-hidden="true" data-panel="posteriors">
            <div class="sed-canvas-wrap">
              <canvas class="sed-corner-canvas" data-el="corner-canvas"></canvas>
            </div>
            <table class="sed-table">
              <thead>
                <tr>
                  <th>Parameter</th>
                  <th>Median (16th&#8211;84th)</th>
                  <th>MAP</th>
                  <th>Std</th>
                  <th>R̂</th>
                </tr>
              </thead>
              <tbody data-el="post-tbody"></tbody>
            </table>
          </div>

          <div class="sed-panel" role="tabpanel" aria-hidden="true" data-panel="photometry">
            <table class="sed-table">
              <thead>
                <tr>
                  <th>Band</th>
                  <th>Survey</th>
                  <th>&#955;<sub>eff</sub> (&#956;m)</th>
                  <th><i>f</i><sub>obs</sub> (&#956;Jy)</th>
                  <th>&#963;<sub>obs</sub> (&#956;Jy)</th>
                  <th><i>f</i><sub>model</sub> (&#956;Jy)</th>
                  <th>Residual (&#963;)</th>
                </tr>
              </thead>
              <tbody data-el="phot-tbody"></tbody>
            </table>
          </div>
        </div>
      </div>
    `;

    this.presetSelect = this.el.querySelector('[data-el="preset"]') as HTMLSelectElement;
    this.redshiftInput = this.el.querySelector('[data-el="redshift"]') as HTMLInputElement;
    this.dustSelect = this.el.querySelector('[data-el="dust"]') as HTMLSelectElement;
    this.walkersInput = this.el.querySelector('[data-el="walkers"]') as HTMLInputElement;
    this.stepsInput = this.el.querySelector('[data-el="steps"]') as HTMLInputElement;
    this.agnCheckbox = this.el.querySelector('[data-el="agn"]') as HTMLInputElement;
    this.igmCheckbox = this.el.querySelector('[data-el="igm"]') as HTMLInputElement;
    this.statusEl = this.el.querySelector('[data-el="status"]') as HTMLElement;
    this.kpiStripEl = this.el.querySelector('[data-el="kpis"]') as HTMLElement;
    this.sedCanvas = this.el.querySelector('[data-el="sed-canvas"]') as HTMLCanvasElement;
    this.cornerCanvas = this.el.querySelector('[data-el="corner-canvas"]') as HTMLCanvasElement;
    this.postTableBody = this.el.querySelector('[data-el="post-tbody"]') as HTMLElement;
    this.photTableBody = this.el.querySelector('[data-el="phot-tbody"]') as HTMLElement;
  }

  private bindEvents(): void {
    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) {
        this.close();
        return;
      }
      const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-action],[data-tab]');
      if (!btn) return;
      const action = btn.dataset.action;
      if (action === 'close') {
        this.close();
      } else if (action === 'run') {
        void this.runFit();
      } else if (action === 'export-csv') {
        if (this.result) {
          downloadTextFile(`sed_mcmc_z${this.result.redshift.toFixed(2)}.csv`, this.result.csv_export, 'text/csv;charset=utf-8');
          this.opts.onNotify?.('Exported SED posterior CSV');
        }
      } else if (action === 'export-latex') {
        if (this.result) {
          downloadTextFile(`sed_mcmc_z${this.result.redshift.toFixed(2)}.tex`, this.result.latex_export);
          this.opts.onNotify?.('Exported ApJ LaTeX table');
        }
      } else if (btn.dataset.tab) {
        this.activeTab = btn.dataset.tab as SedFitterTabId;
        this.syncTabs();
        requestAnimationFrame(() => this.redrawCanvases());
      }
    });

    this.presetSelect.addEventListener('change', () => {
      this.selectedPresetId = this.presetSelect.value;
      const spec = this.presets.find((p) => p.id === this.selectedPresetId);
      if (spec) {
        this.applyPresetSpec(spec);
      } else {
        this.photometry = [];
      }
      void this.runFit();
    });

    this.redshiftInput.addEventListener('change', () => {
      const val = Number(this.redshiftInput.value);
      if (Number.isFinite(val) && val >= 0.001 && val <= 20) this.redshift = val;
    });
    this.dustSelect.addEventListener('change', () => {
      this.dustLaw = this.dustSelect.value as SedDustLawId;
    });
    this.walkersInput.addEventListener('change', () => {
      const val = Number(this.walkersInput.value);
      if (Number.isFinite(val)) this.nWalkers = Math.max(16, Math.min(64, Math.round(val / 2) * 2));
    });
    this.stepsInput.addEventListener('change', () => {
      const val = Number(this.stepsInput.value);
      if (Number.isFinite(val)) this.nSteps = Math.max(120, Math.min(1500, Math.round(val)));
    });
    this.agnCheckbox.addEventListener('change', () => {
      this.includeAgn = this.agnCheckbox.checked;
    });
    this.igmCheckbox.addEventListener('change', () => {
      this.applyIgm = this.igmCheckbox.checked;
    });
  }

  private syncTabs(): void {
    this.el.querySelectorAll<HTMLElement>('.sed-tab-btn').forEach((btn) => {
      const active = btn.dataset.tab === this.activeTab;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    this.el.querySelectorAll<HTMLElement>('.sed-panel').forEach((panel) => {
      const active = panel.dataset.panel === this.activeTab;
      panel.classList.toggle('active', active);
      panel.setAttribute('aria-hidden', active ? 'false' : 'true');
    });
  }

  private applyPresetSpec(spec: SedPresetSpec): void {
    this.redshift = spec.redshift;
    this.dustLaw = spec.dust_law;
    this.includeAgn = spec.include_agn;
    this.photometry = spec.photometry.map((b) => ({ ...b }));
    this.redshiftInput.value = spec.redshift.toFixed(2);
    this.dustSelect.value = spec.dust_law;
    this.agnCheckbox.checked = spec.include_agn;
  }

  private async loadPresetsAndRun(): Promise<void> {
    const startGen = this.runGeneration;
    this.statusEl.textContent = 'Loading presets...';
    try {
      const resp = await fetch(`${API_BASE}/api/sed-fitter/presets`);
      if (resp.ok) {
        const data = (await resp.json()) as { presets: SedPresetSpec[] };
        this.presets = data.presets ?? [];
        if (this.presets.length > 0) {
          this.presetSelect.innerHTML = this.presets
            .map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}</option>`)
            .join('');
          const initial = this.presets.find((p) => p.id === this.selectedPresetId) ?? this.presets[0];
          this.selectedPresetId = initial.id;
          this.presetSelect.value = initial.id;
          if (this.runGeneration === startGen) {
            this.applyPresetSpec(initial);
          }
        }
      }
    } catch {
      // Fallback to server-side preset resolution on runFit
    }
    if (this.runGeneration === startGen) {
      await this.runFit();
    }
  }

  private async runFit(): Promise<void> {
    const gen = ++this.runGeneration;
    this.activeAbortController?.abort();
    const controller = new AbortController();
    this.activeAbortController = controller;
    this.statusEl.textContent = 'Sampling MCMC...';

    const useServerPreset = this.photometry.length < 3;
    const payload = {
      preset_id: useServerPreset ? this.selectedPresetId : null,
      ...(useServerPreset ? {} : { redshift: this.redshift }),
      dust_law: this.dustLaw,
      include_agn: this.includeAgn,
      apply_igm: this.applyIgm,
      photometry: this.photometry,
      n_walkers: this.nWalkers,
      n_steps: this.nSteps,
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
      if (gen !== this.runGeneration) return;
      if (!resp.ok) {
        const err = (await resp.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || `HTTP ${resp.status}`);
      }
      const res = (await resp.json()) as SedFitterResult;
      if (gen !== this.runGeneration) return;
      const elapsed = Math.round(performance.now() - t0);
      this.result = res;
      this.redshift = res.redshift;
      this.redshiftInput.value = res.redshift.toFixed(2);
      this.photometry = res.band_residuals.map((b) => ({
        band: b.band,
        flux_ujy: b.flux_obs_ujy,
        flux_err_ujy: b.flux_err_ujy,
        lambda_eff_um: b.lambda_eff_um,
        width_um: b.width_um,
      }));
      this.statusEl.textContent = `χ²/ν = ${res.reduced_chi2.toFixed(2)} | Acc ${(res.acceptance_fraction * 100).toFixed(0)}% | ${elapsed} ms`;
      this.renderKpis(res);
      this.renderPosteriorTable(res);
      this.renderPhotometryTable(res);
      requestAnimationFrame(() => {
        if (gen === this.runGeneration) this.redrawCanvases();
      });
    } catch (err) {
      if (
        gen !== this.runGeneration ||
        (err instanceof DOMException && err.name === 'AbortError') ||
        (err instanceof Error && err.name === 'AbortError')
      ) {
        return;
      }
      const msg = err instanceof Error ? err.message : String(err);
      this.statusEl.textContent = `Error: ${msg}`;
      this.opts.onNotify?.('SED MCMC fit failed', msg);
    } finally {
      if (this.activeAbortController === controller) {
        this.activeAbortController = null;
      }
    }
  }

  private renderKpis(res: SedFitterResult): void {
    const pick = (name: string) => res.posteriors.find((p) => p.name === name);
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
    kpiItems.push({
      label: '<i>&#967;</i><sup>2</sup><sub>&#957;</sub>',
      val: safeFixed(res.reduced_chi2, 2),
      sub: `dof ${res.dof} | ${res.n_posterior_draws} draws`,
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
    this.postTableBody.innerHTML = res.posteriors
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
    this.photTableBody.innerHTML = res.band_residuals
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

    this.photTableBody.querySelectorAll<HTMLInputElement>('input[data-phot-idx]').forEach((inp) => {
      inp.addEventListener('change', () => {
        const idx = Number(inp.dataset.photIdx);
        const field = inp.dataset.photField;
        const val = Number(inp.value);
        if (!Number.isFinite(val) || val <= 0 || !this.photometry[idx]) return;
        if (field === 'flux') this.photometry[idx].flux_ujy = val;
        if (field === 'err') this.photometry[idx].flux_err_ujy = val;
      });
    });
  }

  private redrawCanvases(): void {
    if (!this.result) return;
    if (this.activeTab === 'sed') {
      this.drawSedPlot(this.result);
    } else if (this.activeTab === 'posteriors') {
      this.drawCornerPlot(this.result);
    }
  }

  private drawSedPlot(res: SedFitterResult): void {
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

    const logLMin = Math.log10(0.11);
    const logLMax = Math.log10(30.0);
    const toX = (lam: number) =>
      padL + ((Math.log10(Math.max(lam, 0.05)) - logLMin) / (logLMax - logLMin)) * plotW;

    const allFluxes: number[] = [];
    for (const pt of res.sed_curve) {
      if (pt.flux_total_ujy > 1e-6) allFluxes.push(pt.flux_total_ujy);
    }
    for (const b of res.band_residuals) {
      if (b.flux_obs_ujy > 1e-6) allFluxes.push(b.flux_obs_ujy);
    }
    const maxF = Math.max(...allFluxes, 1e-3);
    const minF = Math.max(maxF * 1e-4, Math.min(...allFluxes, maxF * 1e-3) * 0.35);
    const logFMin = Math.log10(minF);
    const logFMax = Math.log10(maxF * 2.2);
    const toY = (f: number) => {
      const lf = Math.log10(Math.max(f, minF * 0.5));
      return padT + topH - ((lf - logFMin) / (logFMax - logFMin)) * topH;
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
    const dMin = Math.ceil(logFMin);
    const dMax = Math.floor(logFMax);
    for (let d = dMin; d <= dMax; d++) {
      const y = toY(Math.pow(10, d));
      if (y < padT || y > padT + topH) continue;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
      ctx.fillText(formatPowerOfTen(d), padL - 7, y + 4);
    }

    // 16-84% posterior envelope
    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, plotW, topH);
    ctx.clip();

    if (res.sed_curve.length > 1) {
      ctx.beginPath();
      res.sed_curve.forEach((pt, i) => {
        const x = toX(pt.lambda_obs_um);
        const y = toY(pt.flux_p84_ujy);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      for (let i = res.sed_curve.length - 1; i >= 0; i--) {
        const pt = res.sed_curve[i];
        ctx.lineTo(toX(pt.lambda_obs_um), toY(pt.flux_p16_ujy));
      }
      ctx.closePath();
      ctx.fillStyle = theme.isLight ? 'rgba(3, 105, 161, 0.14)' : 'rgba(56, 189, 248, 0.16)';
      ctx.fill();

      // Dust IR component (dashed)
      ctx.beginPath();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = theme.amber;
      ctx.lineWidth = 1.2;
      let startedDust = false;
      for (const pt of res.sed_curve) {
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
        for (const pt of res.sed_curve) {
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
      res.sed_curve.forEach((pt, i) => {
        const x = toX(pt.lambda_obs_um);
        const y = toY(pt.flux_total_ujy);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    }

    // Observed photometry points + 1-sigma error bars
    for (const b of res.band_residuals) {
      const x = toX(b.lambda_eff_um);
      const y = toY(b.flux_obs_ujy);
      const yHi = toY(b.flux_obs_ujy + b.flux_err_ujy);
      const yLo = toY(Math.max(b.flux_obs_ujy - b.flux_err_ujy, minF * 0.5));
      ctx.strokeStyle = theme.rose;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(x, yLo);
      ctx.lineTo(x, yHi);
      ctx.stroke();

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

    for (const b of res.band_residuals) {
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
    const setup = setupHiDpiCanvas(this.cornerCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const theme = getPlotTheme();

    ctx.fillStyle = theme.bg;
    ctx.fillRect(0, 0, w, h);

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

    const bounds = dims.map((d) => {
      const vals = res.samples.map((s) => s[d.key]);
      const lo = Math.min(...vals);
      const hi = Math.max(...vals);
      const span = Math.max(hi - lo, 0.05);
      return { lo: lo - 0.08 * span, hi: hi + 0.08 * span };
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
          const bins = 18;
          const counts = new Array<number>(bins).fill(0);
          const { lo, hi } = bounds[col];
          for (const s of res.samples) {
            const v = s[dims[col].key];
            const bi = Math.min(bins - 1, Math.max(0, Math.floor(((v - lo) / (hi - lo)) * bins)));
            counts[bi] += 1;
          }
          const maxC = Math.max(...counts, 1);
          const bw = cellW / bins;
          ctx.fillStyle = theme.isLight ? 'rgba(3, 105, 161, 0.55)' : 'rgba(56, 189, 248, 0.55)';
          for (let i = 0; i < bins; i++) {
            const bh = (counts[i] / maxC) * (cellH - 8);
            ctx.fillRect(x0 + i * bw, y0 + cellH - bh, Math.max(1, bw - 1), bh);
          }
        } else {
          // 2D posterior scatter
          const bx = bounds[col];
          const by = bounds[row];
          ctx.fillStyle = theme.isLight ? 'rgba(3, 105, 161, 0.42)' : 'rgba(56, 189, 248, 0.45)';
          for (const s of res.samples) {
            const px = x0 + ((s[dims[col].key] - bx.lo) / (bx.hi - bx.lo)) * cellW;
            const py = y0 + cellH - ((s[dims[row].key] - by.lo) / (by.hi - by.lo)) * cellH;
            ctx.fillRect(px - 1, py - 1, 2.2, 2.2);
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
    this.close({ silent: true });
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this._unsubStore?.();
    this._unsubStore = null;
    this.el.remove();
  }
}
