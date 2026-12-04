import '../styles/radex-toolkit-modal.css';
import { copyTextToClipboard, triggerBlobDownload } from '../lib/exportUtils';
import { consumeEscapeEvent } from '../lib/modalOverlayGuard';
import { API_BASE } from '../api/client';
import { store } from '../state/store';
import { prepareHiDpiCanvas } from '../utils/canvasHiDpi';
import { escapeHtml, formatSciUnicode } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { UI_SANS, UI_MONO } from '../utils/typography';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { bindRovingTablist } from '../lib/rovingTablist';
import { setDetectedOnlyBadge } from '../lib/engineLabel';
export type RadexMoleculeId = 'co' | 'hcn' | 'hco_plus' | 'cs';
export type RadexGeometryId = 'lvg' | 'uniform_sphere' | 'plane_parallel_slab';
export type RadexPresetId =
  | 'gmc_milky_way'
  | 'starburst_ulirg'
  | 'dense_core_hcn'
  | 'highz_smg_z4';
export type RadexTabId = 'sled' | 'diagnostics' | 'scripts';

export interface RadexRunConfig {
  preset?: string | null;
  target_name: string;
  molecule: RadexMoleculeId;
  geometry: RadexGeometryId;
  t_kin_k: number;
  log_n_h2: number;
  log_col_density: number;
  line_width_kms: number;
  t_bg_k: number;
}

export interface RadexTransitionResult {
  j_upper: number;
  j_lower: number;
  label: string;
  freq_ghz: number;
  wavelength_um: number;
  e_up_k: number;
  einstein_a_s_inv: number;
  n_crit_cm3: number;
  n_eff_cm3: number;
  t_ex_k: number;
  tau: number;
  escape_prob: number;
  t_r_k: number;
  integrated_intensity_k_kms: number;
  surface_flux_cgs: number;
  cooling_rate_erg_s_mol: number;
  pop_upper: number;
  pop_lower: number;
}

export interface RadexSummaryMetrics {
  molecule: string;
  geometry: string;
  converged: boolean;
  iterations: number;
  max_pop_residual: number;
  population_sum: number;
  peak_sled_j_upper: number;
  peak_sled_label: string;
  peak_sled_flux_cgs: number;
  peak_t_r_k: number;
  j10_t_ex_k: number;
  j10_tau: number;
  j10_t_r_k: number;
  j10_w_k_kms: number;
  r21_ratio: number;
  r31_ratio: number;
  total_cooling_erg_s_mol: number;
  effective_redshift_cmb: number;
}

export interface RadexRunResponse {
  toolkit_id: string;
  engine_mode: string;
  collision_rate_model?: string;
  provenance_note?: string;
  config: RadexRunConfig;
  summary: RadexSummaryMetrics;
  transitions: RadexTransitionResult[];
  radex_inp: string;
  run_despotic_py: string;
  bibtex: string;
}

export interface RadexBridgeStatus {
  toolkit_id: string;
  native_engine: string;
  collision_rate_model?: string;
  external_available: boolean;
  radex_available: boolean;
  despotic_available: boolean;
  spectralradex_available: boolean;
  despotic_version: string | null;
  spectralradex_version: string | null;
  active_mode: string;
  install_hint: string;
}

export interface RadexToolkitModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}


export const RADEX_PRESETS: Record<
  RadexPresetId,
  Omit<RadexRunConfig, 'preset'> & { label: string }
> = {
  gmc_milky_way: {
    label: 'Milky Way GMC (CO)',
    target_name: 'MW_GMC_Cloud',
    molecule: 'co',
    geometry: 'lvg',
    t_kin_k: 15.0,
    log_n_h2: 2.7,
    log_col_density: 17.5,
    line_width_kms: 2.5,
    t_bg_k: 2.73,
  },
  starburst_ulirg: {
    label: 'Starburst / ULIRG (CO)',
    target_name: 'Arp220_Nucleus',
    molecule: 'co',
    geometry: 'lvg',
    t_kin_k: 85.0,
    log_n_h2: 4.3,
    log_col_density: 18.8,
    line_width_kms: 18.0,
    t_bg_k: 2.73,
  },
  dense_core_hcn: {
    label: 'Dense Core (HCN)',
    target_name: 'Orion_Dense_Core',
    molecule: 'hcn',
    geometry: 'uniform_sphere',
    t_kin_k: 35.0,
    log_n_h2: 5.5,
    log_col_density: 14.5,
    line_width_kms: 3.0,
    t_bg_k: 2.73,
  },
  highz_smg_z4: {
    label: 'High-z SMG (z = 4 CMB)',
    target_name: 'SMG_z4_CMB',
    molecule: 'co',
    geometry: 'lvg',
    t_kin_k: 60.0,
    log_n_h2: 3.8,
    log_col_density: 18.3,
    line_width_kms: 25.0,
    t_bg_k: 13.63,
  },
};

export function fmtFinite(value: number | null | undefined, digits = 2, fallback = 'N/A'): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return value.toFixed(digits);
}

export function fmtSciFinite(value: number | null | undefined, digits = 2, fallback = 'N/A'): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  if (value === 0) return '0.00';
  return value.toExponential(digits);
}

export interface SledYAxisScale {
  minFlux: number;
  maxFlux: number;
  hasNegative: boolean;
  hasPositive: boolean;
  zeroFraction: number;
}

export function computeSledYAxisScale(fluxes: number[]): SledYAxisScale {
  const finite = fluxes.filter((f) => Number.isFinite(f));
  if (finite.length === 0) {
    return {
      minFlux: 0,
      maxFlux: 1e-12,
      hasNegative: false,
      hasPositive: false,
      zeroFraction: 1,
    };
  }
  const rawMin = Math.min(...finite);
  const rawMax = Math.max(...finite);
  const hasNegative = rawMin < 0;
  const hasPositive = rawMax > 0;

  if (!hasNegative) {
    const maxFlux = Math.max(rawMax, 1e-12);
    return {
      minFlux: 0,
      maxFlux,
      hasNegative: false,
      hasPositive,
      zeroFraction: 1,
    };
  }

  const minFlux = Math.min(rawMin, -1e-12);
  const maxFlux = hasPositive ? Math.max(rawMax, 1e-12) : 0;
  const span = Math.max(maxFlux - minFlux, 1e-12);
  const zeroFraction = maxFlux / span;
  return {
    minFlux,
    maxFlux,
    hasNegative: true,
    hasPositive,
    zeroFraction,
  };
}

export function formatRadexParamHtml(name: string): string {
  switch (name) {
    case 't_kin_k':
      return 'T<sub>kin</sub> (K)';
    case 'log_n_h2':
      return 'log<sub>10</sub>(n<sub>H<sub>2</sub></sub> / cm<sup>&minus;3</sup>)';
    case 'log_col_density':
      return 'log<sub>10</sub>(N<sub>mol</sub> / cm<sup>&minus;2</sup>)';
    case 'line_width_kms':
      return '&Delta;v (km s<sup>&minus;1</sup>)';
    case 't_bg_k':
      return 'T<sub>bg</sub> (K)';
    default:
      return escapeHtml(name);
  }
}

export class RadexToolkitModal {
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
  private readonly opts: RadexToolkitModalOptions;
  private domInitialized = false;
  private openState = false;
  private popoutMode = false;
  private activeTab: RadexTabId = 'sled';
  private activePreset: RadexPresetId = 'gmc_milky_way';
  private errorMsg: string | null = null;
  private result: RadexRunResponse | null = null;
  private bridgeProbed = false;
  private unsubTheme: (() => void) | null = null;
  private runTimer: number | null = null;
  private runAbortController: AbortController | null = null;
  private bridgeAbortController: AbortController | null = null;
  private runRequestGen = 0;
  private resizeObserver: ResizeObserver | null = null;

  private config: RadexRunConfig = {
    preset: 'gmc_milky_way',
    ...RADEX_PRESETS.gmc_milky_way,
  };

  private sledCanvas: HTMLCanvasElement | null = null;
  private diagCanvas: HTMLCanvasElement | null = null;
  private kpiStripEl: HTMLElement | null = null;
  private tableEl: HTMLElement | null = null;
  private radexInpPreEl: HTMLElement | null = null;
  private despoticPyPreEl: HTMLElement | null = null;
  private bibtexPreEl: HTMLElement | null = null;
  private statusEl: HTMLElement | null = null;
  private bridgeBadgeEl: HTMLElement | null = null;
  private provenanceEl: HTMLElement | null = null;
  private previouslyFocused: HTMLElement | null = null;

  constructor(opts: RadexToolkitModalOptions = {}) {
    this.opts = opts;
    this.el = document.createElement('div');
    this.el.className = 'modal-overlay radex-modal-overlay';
    this.el.hidden = true;
    this.el.setAttribute('role', 'dialog');
    this.el.setAttribute('aria-modal', 'true');
    this.el.setAttribute('aria-hidden', 'true');
    this.el.setAttribute('aria-label', 'RADEX and DESPOTIC Non-LTE Molecular Line RT Studio');
    document.body.appendChild(this.el);
  }

  private readonly handleKeyDown = (e: KeyboardEvent): void => {
    if (!e.defaultPrevented && this.openState && !this.popoutMode && e.key === 'Escape') {
      consumeEscapeEvent(e);
      uisfx.play('popover-close');
      this.close();
    }
  };

  public isOpen(): boolean {
    return this.openState;
  }

  public open(options?: { popout?: boolean; preset?: string | null; presetId?: string | null }): void {
    this.previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.popoutMode = Boolean(options?.popout);
    const requestedPreset = options?.presetId ?? options?.preset ?? null;
    if (requestedPreset && requestedPreset in RADEX_PRESETS) {
      this.applyPreset(requestedPreset as RadexPresetId, false);
    }
    this.ensureDom();
    this.el.hidden = false;
    (this.focusTrap ??= new ModalFocusTrap(this.el)).activate();
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    this.el.classList.toggle('toolkit-popout-overlay', this.popoutMode);
    this.openState = true;
    if (typeof document !== 'undefined') {
      document.addEventListener('keydown', this.handleKeyDown);
    }
    this.syncControlsFromConfig();
    const dialog = this.el.querySelector<HTMLElement>('.radex-modal-card, .modal-card') ?? this.el;
    if (!dialog.hasAttribute('tabindex')) dialog.setAttribute('tabindex', '-1');
    const firstFocusable = dialog.querySelector<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
    (firstFocusable ?? dialog).focus();
    if (!this.bridgeProbed) {
      this.bridgeProbed = true;
      void this.probeBridge();
    }
    void this.runSolver();
      this._bindRovingTablists();
  }

  public close(): void {
    this._unbindRovingTablists();
    this.focusTrap?.deactivate();
    if (!this.openState) return;
    this.openState = false;
    if (typeof document !== 'undefined') {
      document.removeEventListener('keydown', this.handleKeyDown);
    }
    this.el.hidden = true;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    this.clearPendingWork();
    if (this.previouslyFocused && document.contains(this.previouslyFocused)) {
      this.previouslyFocused.focus();
    }
    this.previouslyFocused = null;
    this.opts.onClose?.();
  }

  public destroy(): void {
    this._unbindRovingTablists();
    this.focusTrap?.destroy();
    if (typeof document !== 'undefined') {
      document.removeEventListener('keydown', this.handleKeyDown);
    }
    this.clearPendingWork();
    this.unsubTheme?.();
    this.unsubTheme = null;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.el.remove();
  }

  private clearPendingWork(): void {
    if (this.runTimer !== null) {
      window.clearTimeout(this.runTimer);
      this.runTimer = null;
    }
    this.runAbortController?.abort();
    this.runAbortController = null;
    this.bridgeAbortController?.abort();
    this.bridgeAbortController = null;
  }

  private applyPreset(presetId: RadexPresetId, triggerRun = true): void {
    const p = RADEX_PRESETS[presetId];
    if (!p) return;
    this.activePreset = presetId;
    this.config = {
      preset: presetId,
      target_name: p.target_name,
      molecule: p.molecule,
      geometry: p.geometry,
      t_kin_k: p.t_kin_k,
      log_n_h2: p.log_n_h2,
      log_col_density: p.log_col_density,
      line_width_kms: p.line_width_kms,
      t_bg_k: p.t_bg_k,
    };
    this.syncControlsFromConfig();
    if (triggerRun) {
      void this.runSolver();
    }
  }

  private scheduleRun(): void {
    if (this.runTimer !== null) {
      window.clearTimeout(this.runTimer);
    }
    this.runTimer = window.setTimeout(() => {
      this.runTimer = null;
      void this.runSolver();
    }, 140);
  }

  private ensureDom(): void {
    if (this.domInitialized) return;
    this.domInitialized = true;

    const presetButtons = (Object.keys(RADEX_PRESETS) as RadexPresetId[])
      .map(
        (id) =>
          `<button type="button" class="radex-preset-btn" data-radex-preset="${id}">${escapeHtml(
            RADEX_PRESETS[id].label,
          )}</button>`,
      )
      .join('');

    if (typeof document !== 'undefined' && typeof document.getElementById === 'function' && document.head && !document.getElementById('cgs-radex-responsive-styles')) {
      const style = document.createElement('style');
      style.id = 'cgs-radex-responsive-styles';
      style.textContent = `
        @media (max-width: 1024px) {
          .radex-body { grid-template-columns: 1fr !important; overflow-y: auto; }
          .radex-controls { max-height: 320px; border-right: none !important; border-bottom: 1px solid var(--border-hairline, rgba(148, 163, 184, 0.2)); }
          .radex-kpi-strip { grid-template-columns: repeat(2, minmax(0, 1fr)) !important; }
        }
      `;
      document.head.appendChild(style);
    }
    this.el.innerHTML = `
      <div class="modal-card radex-modal-card">
        <div class="radex-header">
          <div class="radex-header-title-group">
            <h2 class="radex-title">RADEX / DESPOTIC Non-LTE Molecular Line RT Studio</h2>
            <p class="radex-subtitle">Escape-probability statistical equilibrium (native analytic LAMDA-calibrated approximation; export radex.inp / run_despotic.py for exact LAMDA tables)</p>
          </div>
          <div class="radex-header-actions">
            <span class="radex-bridge-badge" data-radex-bridge aria-live="polite">Native Analytic LAMDA Approx</span>
            <button type="button" class="radex-action-btn" data-radex-popout aria-label="Open in pop-out window">Pop Out</button>
            <button type="button" class="radex-close-btn" data-radex-close aria-label="Close RADEX studio">Close</button>
          </div>
        </div>

        <div class="radex-preset-bar" role="group" aria-label="Astrophysical cloud presets">
          ${presetButtons}
        </div>

        <div class="radex-body">
          <aside class="radex-controls" aria-label="Radiative transfer parameters">
            <div class="radex-field">
              <label for="radex-molecule">Molecular Species</label>
              <select id="radex-molecule" data-radex-input="molecule">
                <option value="co">CO (J=1-0 to 12-11)</option>
                <option value="hcn">HCN (J=1-0 to 8-7)</option>
                <option value="hco_plus">HCO+ (J=1-0 to 8-7)</option>
                <option value="cs">CS (J=1-0 to 10-9)</option>
              </select>
            </div>

            <div class="radex-field">
              <label for="radex-geometry">Escape Probability Geometry</label>
              <select id="radex-geometry" data-radex-input="geometry">
                <option value="lvg">LVG (Expanding Velocity Gradient)</option>
                <option value="uniform_sphere">Uniform Expanding Sphere</option>
                <option value="plane_parallel_slab">Plane-Parallel Slab</option>
              </select>
            </div>

            <div class="radex-field">
              <div class="radex-field-head">
                <label for="radex-tkin">${formatRadexParamHtml('t_kin_k')}</label>
                <output for="radex-tkin" data-radex-val="t_kin_k">15.0</output>
              </div>
              <input id="radex-tkin" type="range" min="5" max="300" step="1" value="15" data-radex-input="t_kin_k" />
            </div>

            <div class="radex-field">
              <div class="radex-field-head">
                <label for="radex-nh2">${formatRadexParamHtml('log_n_h2')}</label>
                <output for="radex-nh2" data-radex-val="log_n_h2">2.70</output>
              </div>
              <input id="radex-nh2" type="range" min="1.5" max="8.0" step="0.05" value="2.7" data-radex-input="log_n_h2" />
            </div>

            <div class="radex-field">
              <div class="radex-field-head">
                <label for="radex-ncol">${formatRadexParamHtml('log_col_density')}</label>
                <output for="radex-ncol" data-radex-val="log_col_density">17.50</output>
              </div>
              <input id="radex-ncol" type="range" min="11.0" max="20.0" step="0.1" value="17.5" data-radex-input="log_col_density" />
            </div>

            <div class="radex-field">
              <div class="radex-field-head">
                <label for="radex-dv">${formatRadexParamHtml('line_width_kms')}</label>
                <output for="radex-dv" data-radex-val="line_width_kms">2.5</output>
              </div>
              <input id="radex-dv" type="range" min="0.5" max="60.0" step="0.5" value="2.5" data-radex-input="line_width_kms" />
            </div>

            <div class="radex-field">
              <div class="radex-field-head">
                <label for="radex-tbg">${formatRadexParamHtml('t_bg_k')}</label>
                <output for="radex-tbg" data-radex-val="t_bg_k">2.73</output>
              </div>
              <input id="radex-tbg" type="range" min="2.73" max="30.0" step="0.1" value="2.73" data-radex-input="t_bg_k" />
            </div>

            <div class="radex-status-line" data-radex-status aria-live="polite">Ready</div>
          </aside>

          <section class="radex-main" aria-label="Radiative transfer visualizations and outputs">
            <div class="radex-provenance-note" data-radex-provenance>
              Native Rust solver uses an analytic LAMDA-calibrated H<sub>2</sub> collisional rate approximation. Export <code>radex.inp</code> or <code>run_despotic.py</code> for exact state-resolved LAMDA tables.
            </div>
            <div class="radex-kpi-strip" data-radex-kpis></div>

            <div class="radex-tabs" role="tablist" aria-label="RADEX output views">
              <button type="button" role="tab" id="radex-tab-sled" aria-selected="true" aria-controls="radex-panel-sled" class="radex-tab-btn is-active" data-radex-tab="sled">Molecular SLED & Table</button>
              <button type="button" role="tab" id="radex-tab-diagnostics" aria-selected="false" aria-controls="radex-panel-diagnostics" class="radex-tab-btn" data-radex-tab="diagnostics">T_ex & Optical Depth</button>
              <button type="button" role="tab" id="radex-tab-scripts" aria-selected="false" aria-controls="radex-panel-scripts" class="radex-tab-btn" data-radex-tab="scripts">radex.inp / DESPOTIC / BibTeX</button>
            </div>

            <div id="radex-panel-sled" role="tabpanel" aria-labelledby="radex-tab-sled" class="radex-panel" data-radex-panel="sled">
              <div class="radex-canvas-wrap">
                <canvas class="radex-canvas" data-radex-sled-canvas aria-label="Molecular Spectral Line Energy Distribution chart"></canvas>
              </div>
              <div class="radex-table-wrap" data-radex-table></div>
            </div>

            <div id="radex-panel-diagnostics" role="tabpanel" aria-labelledby="radex-tab-diagnostics" class="radex-panel" data-radex-panel="diagnostics" hidden>
              <div class="radex-canvas-wrap radex-canvas-tall">
                <canvas class="radex-canvas" data-radex-diag-canvas aria-label="Excitation temperature and optical depth diagnostics chart"></canvas>
              </div>
            </div>

            <div id="radex-panel-scripts" role="tabpanel" aria-labelledby="radex-tab-scripts" class="radex-panel" data-radex-panel="scripts" hidden>
              <div class="radex-export-block">
                <div class="radex-export-head">
                  <h3>RADEX Input Deck (radex.inp)</h3>
                  <div class="radex-export-btns">
                    <button type="button" class="radex-action-btn" data-radex-copy="radex_inp">Copy</button>
                    <button type="button" class="radex-action-btn" data-radex-download="radex_inp">Download</button>
                  </div>
                </div>
                <pre class="radex-code" data-radex-inp-pre></pre>
              </div>

              <div class="radex-export-block">
                <div class="radex-export-head">
                  <h3>DESPOTIC Python Script (run_despotic.py)</h3>
                  <div class="radex-export-btns">
                    <button type="button" class="radex-action-btn" data-radex-copy="run_despotic_py">Copy</button>
                    <button type="button" class="radex-action-btn" data-radex-download="run_despotic_py">Download</button>
                  </div>
                </div>
                <pre class="radex-code" data-radex-despotic-pre></pre>
              </div>

              <div class="radex-export-block">
                <div class="radex-export-head">
                  <h3>BibTeX Citations</h3>
                  <div class="radex-export-btns">
                    <button type="button" class="radex-action-btn" data-radex-copy="bibtex">Copy BibTeX</button>
                  </div>
                </div>
                <pre class="radex-code" data-radex-bibtex-pre></pre>
              </div>
            </div>
          </section>
        </div>
      </div>
    `;

    this.sledCanvas = this.el.querySelector('[data-radex-sled-canvas]');
    this.diagCanvas = this.el.querySelector('[data-radex-diag-canvas]');
    this.kpiStripEl = this.el.querySelector('[data-radex-kpis]');
    this.tableEl = this.el.querySelector('[data-radex-table]');
    this.radexInpPreEl = this.el.querySelector('[data-radex-inp-pre]');
    this.despoticPyPreEl = this.el.querySelector('[data-radex-despotic-pre]');
    this.bibtexPreEl = this.el.querySelector('[data-radex-bibtex-pre]');
    this.statusEl = this.el.querySelector('[data-radex-status]');
    this.bridgeBadgeEl = this.el.querySelector('[data-radex-bridge]');
    this.provenanceEl = this.el.querySelector('[data-radex-provenance]');

    this.bindEvents();
  }

  private bindEvents(): void {
    this.el.querySelector('[data-radex-close]')?.addEventListener('click', () => {
      uisfx.play('popover-close');
      this.close();
    });

    this.el.addEventListener('click', (e) => {
      if (e.target === this.el && !this.popoutMode) {
        this.close();
      }
    });

    this.el.querySelector('[data-radex-popout]')?.addEventListener('click', () => {
      uisfx.play('popover-open');
      const url = new URL(window.location.href);
      url.searchParams.set('toolkit', 'radex');
      if (this.activePreset) {
        url.searchParams.set('preset', this.activePreset);
      }
      window.open(url.toString(), '_blank', 'noopener,noreferrer');
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-radex-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.radexPreset as RadexPresetId | undefined;
        if (id && id in RADEX_PRESETS) {
          uisfx.play('click');
          this.applyPreset(id, true);
        }
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-radex-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.radexTab as RadexTabId | undefined;
        if (tab) {
          uisfx.play('click');
          this.setActiveTab(tab);
        }
      });
    });

    this.el.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-radex-input]').forEach((input) => {
      const eventName = input.tagName === 'SELECT' ? 'change' : 'input';
      input.addEventListener(eventName, () => {
        const key = input.dataset.radexInput;
        if (!key) return;
        this.config.preset = null;
        if (key === 'molecule') {
          this.config.molecule = input.value as RadexMoleculeId;
        } else if (key === 'geometry') {
          this.config.geometry = input.value as RadexGeometryId;
        } else {
          const val = Number(input.value);
          if (Number.isFinite(val)) {
            if (key === 't_kin_k') this.config.t_kin_k = val;
            else if (key === 'log_n_h2') this.config.log_n_h2 = val;
            else if (key === 'log_col_density') this.config.log_col_density = val;
            else if (key === 'line_width_kms') this.config.line_width_kms = val;
            else if (key === 't_bg_k') this.config.t_bg_k = val;
          }
        }
        this.syncControlsFromConfig();
        this.scheduleRun();
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-radex-copy]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.radexCopy as 'radex_inp' | 'run_despotic_py' | 'bibtex' | undefined;
        if (!key || !this.result) return;
        const text = this.result[key];
        void copyTextToClipboard(text).then((ok) => {
          this.opts.onNotify?.(
            ok ? 'Copied to clipboard' : 'Copy unavailable',
            ok ? key : 'Clipboard access denied',
          );
        });
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-radex-download]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.radexDownload as 'radex_inp' | 'run_despotic_py' | undefined;
        if (!key || !this.result) return;
        const filename = key === 'radex_inp' ? 'radex.inp' : 'run_despotic.py';
        const blob = new Blob([this.result[key]], { type: 'text/plain;charset=utf-8' });
        triggerBlobDownload(blob, filename);
      });
    });

    this.unsubTheme = store.subscribe(() => {
      if (this.openState && this.result) {
        this.renderCanvases();
      }
    });

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        if (this.openState && this.result) {
          this.renderCanvases();
        }
      });
      if (this.sledCanvas) this.resizeObserver.observe(this.sledCanvas);
      if (this.diagCanvas) this.resizeObserver.observe(this.diagCanvas);
    }
  }

  private setActiveTab(tab: RadexTabId): void {
    this.activeTab = tab;
    this.el.querySelectorAll<HTMLButtonElement>('[data-radex-tab]').forEach((btn) => {
      const isAct = btn.dataset.radexTab === tab;
      btn.classList.toggle('is-active', isAct);
      btn.setAttribute('aria-selected', String(isAct));
    });
    this.el.querySelectorAll<HTMLElement>('[data-radex-panel]').forEach((panel) => {
      panel.hidden = panel.dataset.radexPanel !== tab;
    });
    if (this.result) {
      this.renderCanvases();
    }
  }

  private syncControlsFromConfig(): void {
    if (!this.domInitialized) return;
    const setVal = (key: string, val: string) => {
      const el = this.el.querySelector<HTMLInputElement | HTMLSelectElement>(`[data-radex-input="${key}"]`);
      if (el) el.value = val;
    };
    const setOut = (key: string, text: string) => {
      const el = this.el.querySelector<HTMLElement>(`[data-radex-val="${key}"]`);
      if (el) el.textContent = text;
    };

    setVal('molecule', this.config.molecule);
    setVal('geometry', this.config.geometry);
    setVal('t_kin_k', String(this.config.t_kin_k));
    setVal('log_n_h2', String(this.config.log_n_h2));
    setVal('log_col_density', String(this.config.log_col_density));
    setVal('line_width_kms', String(this.config.line_width_kms));
    setVal('t_bg_k', String(this.config.t_bg_k));

    setOut('t_kin_k', `${fmtFinite(this.config.t_kin_k, 1)} K`);
    setOut('log_n_h2', fmtFinite(this.config.log_n_h2, 2));
    setOut('log_col_density', fmtFinite(this.config.log_col_density, 2));
    setOut('line_width_kms', `${fmtFinite(this.config.line_width_kms, 1)} km s\u207b\u00b9`);
    setOut('t_bg_k', `${fmtFinite(this.config.t_bg_k, 2)} K`);

    this.el.querySelectorAll<HTMLButtonElement>('[data-radex-preset]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.radexPreset === this.config.preset);
    });
  }

  private async probeBridge(): Promise<void> {
    this.bridgeAbortController?.abort();
    const controller = new AbortController();
    this.bridgeAbortController = controller;
    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/radex/status`, {
        signal: controller.signal,
      });
      if (!resp.ok) return;
      const data = (await resp.json()) as RadexBridgeStatus;
      if (controller.signal.aborted) return;
      if (this.bridgeBadgeEl) {
        if (data.external_available) {
          const parts: string[] = [];
          if (data.radex_available) parts.push('RADEX');
          if (data.despotic_available) parts.push('DESPOTIC');
          if (data.spectralradex_available) parts.push('SpectralRadex');
          setDetectedOnlyBadge(this.bridgeBadgeEl, parts.join(', '));
        } else {
          this.bridgeBadgeEl.textContent = 'Native Analytic LAMDA Approx';
        }
      }
    } catch {
      // Ignore abort or offline probe errors
    }
  }

  private async runSolver(): Promise<void> {
    this.runAbortController?.abort();
    const controller = new AbortController();
    this.runAbortController = controller;
    const reqGen = ++this.runRequestGen;

    this.errorMsg = null;
    if (this.statusEl) {
      this.statusEl.textContent = 'Solving statistical equilibrium...';
    }

    try {
      const payload: RadexRunConfig = {
        ...this.config,
        preset: this.config.preset ?? null,
      };
      const resp = await fetch(`${API_BASE}/api/toolkits/radex/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
      const data = (await resp.json()) as RadexRunResponse;
      if (reqGen !== this.runRequestGen || controller.signal.aborted) return;

      this.result = data;
      this.renderResult();
    } catch (err) {
      if (controller.signal.aborted || reqGen !== this.runRequestGen) return;
      this.errorMsg = err instanceof Error ? err.message : 'Solver error';
      if (this.statusEl) {
        this.statusEl.textContent = `Error: ${this.errorMsg}`;
      }
    }
  }

  private renderResult(): void {
    const res = this.result;
    if (!res) return;
    const s = res.summary;

    if (this.statusEl) {
      const convLabel = s.converged ? 'Converged' : 'Max iterations reached';
      this.statusEl.textContent = `${convLabel} in ${s.iterations} iter (sum x = ${fmtFinite(s.population_sum, 4)})`;
    }

    if (this.provenanceEl && res.provenance_note) {
      this.provenanceEl.textContent = res.provenance_note;
    }

    if (this.kpiStripEl) {
      this.kpiStripEl.innerHTML = `
        <div class="radex-kpi">
          <span class="radex-kpi-label">Peak SLED Line</span>
          <strong class="radex-kpi-val">${escapeHtml(s.peak_sled_label)}</strong>
        </div>
        <div class="radex-kpi">
          <span class="radex-kpi-label">J=1-0 T<sub>ex</sub></span>
          <strong class="radex-kpi-val">${fmtFinite(s.j10_t_ex_k, 1)} K</strong>
        </div>
        <div class="radex-kpi">
          <span class="radex-kpi-label">J=1-0 &tau;</span>
          <strong class="radex-kpi-val">${fmtFinite(s.j10_tau, 2)}</strong>
        </div>
        <div class="radex-kpi">
          <span class="radex-kpi-label">r<sub>21</sub> / r<sub>31</sub></span>
          <strong class="radex-kpi-val">${fmtFinite(s.r21_ratio, 2)} / ${fmtFinite(s.r31_ratio, 2)}</strong>
        </div>
        <div class="radex-kpi">
          <span class="radex-kpi-label">Cooling &Lambda;<sub>mol</sub></span>
          <strong class="radex-kpi-val">${fmtSciFinite(s.total_cooling_erg_s_mol, 2)} erg s<sup>&minus;1</sup></strong>
        </div>
      `;
    }

    if (this.tableEl) {
      const rows = res.transitions
        .map(
          (t) => `
          <tr>
            <td>${escapeHtml(t.label)}</td>
            <td>${fmtFinite(t.freq_ghz, 2)}</td>
            <td>${fmtFinite(t.e_up_k, 1)}</td>
            <td>${fmtFinite(t.t_ex_k, 1)}</td>
            <td>${fmtFinite(t.tau, 3)}</td>
            <td>${fmtFinite(t.escape_prob, 3)}</td>
            <td>${fmtFinite(t.t_r_k, 2)}</td>
            <td>${fmtFinite(t.integrated_intensity_k_kms, 2)}</td>
            <td>${fmtSciFinite(t.surface_flux_cgs, 2)}</td>
            <td>${fmtSciFinite(t.n_eff_cm3, 1)}</td>
          </tr>`,
        )
        .join('');

      this.tableEl.innerHTML = `
        <table class="radex-table">
          <thead>
            <tr>
              <th>Line</th>
              <th>&nu; (GHz)</th>
              <th>E<sub>up</sub> (K)</th>
              <th>T<sub>ex</sub> (K)</th>
              <th>&tau;</th>
              <th>&beta;(&tau;)</th>
              <th>T<sub>R</sub> (K)</th>
              <th>W (K km s<sup>&minus;1</sup>)</th>
              <th>Flux (erg s<sup>&minus;1</sup> cm<sup>&minus;2</sup>)</th>
              <th>n<sub>eff</sub> (cm<sup>&minus;3</sup>)</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      `;
    }

    if (this.radexInpPreEl) this.radexInpPreEl.textContent = res.radex_inp;
    if (this.despoticPyPreEl) this.despoticPyPreEl.textContent = res.run_despotic_py;
    if (this.bibtexPreEl) this.bibtexPreEl.textContent = res.bibtex;

    this.renderCanvases();
  }

  private renderCanvases(): void {
    if (!this.result) return;
    if (this.activeTab === 'sled') {
      this.drawSledCanvas(this.result);
    } else if (this.activeTab === 'diagnostics') {
      this.drawDiagnosticsCanvas(this.result);
    }
  }

  private drawSledCanvas(res: RadexRunResponse): void {
    const setup = prepareHiDpiCanvas(this.sledCanvas, {
      minW: 320,
      minH: 220,
      fallbackW: 640,
      fallbackH: 260,
    });
    if (!setup) return;
    const { ctx, w: cssW, h: cssH } = setup;

    const isLight = store.get().theme === 'light';
    const bg = isLight ? '#f8fafc' : '#0f172a';
    const grid = isLight ? 'rgba(15,23,42,0.10)' : 'rgba(148,163,184,0.16)';
    const text = isLight ? '#0f172a' : '#e2e8f0';
    const muted = isLight ? '#475569' : '#94a3b8';
    const accent = isLight ? '#0284c7' : '#38bdf8';
    const absorptionColor = isLight ? '#e11d48' : '#fb7185';
    const zeroLineColor = isLight ? 'rgba(15,23,42,0.45)' : 'rgba(226,232,240,0.45)';
    const peakColor = isLight ? '#d97706' : '#fbbf24';

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, cssW, cssH);

    const transitions = res.transitions;
    if (transitions.length === 0) return;

    const rawFluxes = transitions.map((t) =>
      Number.isFinite(t.surface_flux_cgs) ? t.surface_flux_cgs : 0,
    );
    const scale = computeSledYAxisScale(rawFluxes);
    const span = Math.max(scale.maxFlux - scale.minFlux, 1e-12);

    const padL = scale.hasNegative ? 70 : 62;
    const padR = 24;
    const padT = 30;
    const padB = 40;
    const plotW = cssW - padL - padR;
    const plotH = cssH - padT - padB;
    const n = transitions.length;

    // Gridlines
    ctx.strokeStyle = grid;
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const y = padT + (plotH * i) / 4;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();

      const val = scale.maxFlux - (span * i) / 4;
      ctx.fillStyle = muted;
      ctx.font = `11px ${UI_MONO}`;
      ctx.textAlign = 'right';
      const label = Math.abs(val) < 1e-30 ? '0' : formatSciUnicode(val, 1);
      ctx.fillText(label, padL - 8, y + 4);
    }

    // SLED coordinate mapping (signed y-axis when negative absorption fluxes exist)
    const xAt = (idx: number) =>
      n === 1 ? padL + plotW / 2 : padL + (idx / (n - 1)) * plotW;
    const yAt = (flux: number) => {
      const clamped = Number.isFinite(flux) ? flux : 0;
      return padT + plotH * ((scale.maxFlux - clamped) / span);
    };
    const zeroY = padT + plotH * scale.zeroFraction;

    if (scale.hasNegative) {
      ctx.save();
      ctx.strokeStyle = zeroLineColor;
      ctx.lineWidth = 1.25;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(padL, zeroY);
      ctx.lineTo(padL + plotW, zeroY);
      ctx.stroke();
      ctx.restore();

      ctx.fillStyle = muted;
      ctx.font = `10px ${UI_MONO}`;
      ctx.textAlign = 'right';
      ctx.fillText('0', padL + plotW, Math.max(padT + 10, zeroY - 4));
    }

    // Peak highlight: strongest emission if positive fluxes exist, else deepest absorption
    let peakJ = res.summary.peak_sled_j_upper;
    if (scale.hasNegative && !scale.hasPositive) {
      let minIdx = 0;
      for (let i = 1; i < rawFluxes.length; i++) {
        if (rawFluxes[i] < rawFluxes[minIdx]) minIdx = i;
      }
      peakJ = transitions[minIdx].j_upper;
    }

    // Vertical stems from zero baseline when absorption lines are present
    if (scale.hasNegative) {
      transitions.forEach((_t, i) => {
        const flux = rawFluxes[i];
        const x = xAt(i);
        const y = yAt(flux);
        ctx.strokeStyle = flux < 0 ? absorptionColor : accent;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(x, zeroY);
        ctx.lineTo(x, y);
        ctx.stroke();
      });
    }

    // SLED polyline
    ctx.strokeStyle = scale.hasNegative && !scale.hasPositive ? absorptionColor : accent;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    transitions.forEach((_t, i) => {
      const x = xAt(i);
      const y = yAt(rawFluxes[i]);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    transitions.forEach((t, i) => {
      const flux = rawFluxes[i];
      const x = xAt(i);
      const y = yAt(flux);
      const isPeak = t.j_upper === peakJ;
      ctx.fillStyle = isPeak ? peakColor : flux < 0 ? absorptionColor : accent;
      ctx.beginPath();
      ctx.arc(x, y, isPeak ? 5.5 : 3.8, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = muted;
      ctx.font = `11px ${UI_MONO}`;
      ctx.textAlign = 'center';
      ctx.fillText(`${t.j_upper}`, x, padT + plotH + 16);
    });

    // Titles
    const modeSuffix = scale.hasNegative
      ? scale.hasPositive
        ? ' (Signed: Emission / Absorption)'
        : ' (Absorption)'
      : '';
    const titleText = `${res.summary.molecule} SLED Surface Flux${modeSuffix}`;
    ctx.fillStyle = text;
    ctx.font = `600 12px ${UI_SANS}`;
    ctx.textAlign = 'left';
    ctx.fillText(titleText, padL, 18);

    ctx.fillStyle = muted;
    ctx.font = `11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('Upper Rotational Quantum Number J(up)', padL + plotW / 2, cssH - 8);
  }

  private drawDiagnosticsCanvas(res: RadexRunResponse): void {
    const setup = prepareHiDpiCanvas(this.diagCanvas, {
      minW: 320,
      minH: 320,
      fallbackW: 640,
      fallbackH: 360,
    });
    if (!setup) return;
    const { ctx, w: cssW, h: cssH } = setup;

    const isLight = store.get().theme === 'light';
    const bg = isLight ? '#f8fafc' : '#0f172a';
    const grid = isLight ? 'rgba(15,23,42,0.10)' : 'rgba(148,163,184,0.16)';
    const text = isLight ? '#0f172a' : '#e2e8f0';
    const muted = isLight ? '#475569' : '#94a3b8';
    const texColor = isLight ? '#059669' : '#34d399';
    const tauColor = isLight ? '#7c3aed' : '#a78bfa';
    const refColor = isLight ? '#dc2626' : '#f87171';

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, cssW, cssH);

    const transitions = res.transitions;
    if (transitions.length === 0) return;

    const padL = 56;
    const padR = 24;
    const midY = Math.round(cssH * 0.5);
    const plotW = cssW - padL - padR;
    const n = transitions.length;
    const xAt = (idx: number) =>
      n === 1 ? padL + plotW / 2 : padL + (idx / (n - 1)) * plotW;

    // Top panel: T_ex vs J_up with T_kin reference line
    const topT = 28;
    const topH = midY - 46;
    const maxTex = Math.max(
      res.config.t_kin_k * 1.15,
      ...transitions.map((t) => (Number.isFinite(t.t_ex_k) && t.t_ex_k > 0 ? Math.min(t.t_ex_k, res.config.t_kin_k * 1.5) : 0)),
      10,
    );

    ctx.strokeStyle = grid;
    ctx.lineWidth = 1;
    for (let i = 0; i <= 3; i++) {
      const y = topT + (topH * i) / 3;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
      ctx.fillStyle = muted;
      ctx.font = `10px ${UI_MONO}`;
      ctx.textAlign = 'right';
      ctx.fillText(`${(maxTex * (1 - i / 3)).toFixed(0)} K`, padL - 6, y + 3);
    }

    // T_kin LTE dashed ceiling
    const yKin = topT + topH * (1 - res.config.t_kin_k / maxTex);
    ctx.save();
    ctx.strokeStyle = refColor;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(padL, yKin);
    ctx.lineTo(padL + plotW, yKin);
    ctx.stroke();
    ctx.restore();

    ctx.strokeStyle = texColor;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    transitions.forEach((t, i) => {
      const clampedTex = Math.max(0, Math.min(t.t_ex_k, maxTex));
      const x = xAt(i);
      const y = topT + topH * (1 - clampedTex / maxTex);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    ctx.fillStyle = text;
    ctx.font = `600 12px ${UI_SANS}`;
    ctx.textAlign = 'left';
    ctx.fillText(
      `Excitation Temperature T(ex) (K) vs LTE ceiling T(kin) = ${fmtFinite(res.config.t_kin_k, 1)} K`,
      padL,
      16,
    );

    // Bottom panel: Optical depth tau vs J_up
    const botT = midY + 26;
    const botH = cssH - botT - 34;
    const maxTau = Math.max(...transitions.map((t) => Math.max(0, t.tau)), 1.5);

    ctx.strokeStyle = grid;
    ctx.lineWidth = 1;
    for (let i = 0; i <= 3; i++) {
      const y = botT + (botH * i) / 3;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
      ctx.fillStyle = muted;
      ctx.font = `10px ${UI_MONO}`;
      ctx.textAlign = 'right';
      ctx.fillText((maxTau * (1 - i / 3)).toFixed(1), padL - 6, y + 3);
    }

    const barW = Math.max(10, Math.min(28, (plotW / n) * 0.55));
    transitions.forEach((t, i) => {
      const x = xAt(i);
      const h = (Math.max(0, t.tau) / maxTau) * botH;
      ctx.fillStyle = tauColor;
      ctx.fillRect(x - barW / 2, botT + botH - h, barW, h);

      ctx.fillStyle = muted;
      ctx.font = `11px ${UI_MONO}`;
      ctx.textAlign = 'center';
      ctx.fillText(`${t.j_upper}`, x, botT + botH + 15);
    });

    ctx.fillStyle = text;
    ctx.font = `600 12px ${UI_SANS}`;
    ctx.textAlign = 'left';
    ctx.fillText('Line Center Optical Depth \u03c4 vs J(up)', padL, midY + 14);
  }
}
