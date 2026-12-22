import '../styles/reionization-modal.css';
import { API_BASE } from '../api/client';
import { store } from '../state/store';
import { drawMathText, escapeHtml } from '../utils/mathFormat';
import { safeFixed, safeSignedFixed } from '../utils/safeFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { bindBackdropClickGuard } from '../lib/modalOverlayGuard';
import { setupHiDpiCanvas } from '../utils/canvasHiDpi';
import { downloadTextFile, sanitizeExportFilename } from '../lib/exportUtils';
import { UI_SANS } from '../utils/typography';
import { getPlotTheme } from '../utils/plotTheme';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
export type ReionizationTabId = 'history' | 'uvlf' | 'signal21' | 'benchmarks';
export type ReionizationPresetId =
  | 'fiducial_jwst_planck'
  | 'bursty_fire_z12'
  | 'late_reionization_thesan'
  | 'early_high_fesc'
  | 'cold_igm_low_fx';
export type UvlfModelId = 'schechter' | 'double_power_law';

const VALID_REION_TABS: ReadonlySet<ReionizationTabId> = new Set([
  'history',
  'uvlf',
  'signal21',
  'benchmarks',
]);
const VALID_UVLF_MODELS: ReadonlySet<UvlfModelId> = new Set([
  'schechter',
  'double_power_law',
]);
const VALID_EXPORT_FORMATS: ReadonlySet<'csv' | 'latex' | 'bibtex'> = new Set([
  'csv',
  'latex',
  'bibtex',
]);
const SLIDER_BOUNDS: Record<string, readonly [number, number, number]> = {
  fesc: [0.03, 0.5, 0.165],
  xi: [24.8, 26.0, 25.4],
  mlim: [-18.0, -11.0, -13.0],
  chii: [1.0, 8.0, 3.0],
  sigmauv: [0.0, 1.8, 0.45],
  dust: [0.0, 1.8, 1.0],
  fx: [-1.5, 1.0, 0.0],
  falpha: [0.2, 3.0, 1.0],
};

function clampFinite(val: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(val)) return fallback;
  return Math.max(min, Math.min(max, val));
}

function truncateErrorText(err: unknown, maxLen = 200): string {
  const raw = err instanceof Error ? err.message : String(err ?? 'Unknown error');
  let clean = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    clean += code < 0x20 || code === 0x7f ? ' ' : raw[i];
  }
  const collapsed = clean.replace(/\s+/g, ' ').trim() || 'Unknown error';
  return collapsed.length > maxLen ? `${collapsed.slice(0, maxLen - 3)}...` : collapsed;
}

function isValidReionizationResult(val: unknown): val is ReionizationResult {
  if (!val || typeof val !== 'object') return false;
  const d = val as Record<string, unknown>;
  return (
    Array.isArray(d.history) &&
    Array.isArray(d.uvlf_slices) &&
    Array.isArray(d.global_21cm) &&
    Array.isArray(d.preset_comparison)
  );
}

function isValidBenchmarksBundle(val: unknown): val is ReionizationBenchmarksBundle {
  if (!val || typeof val !== 'object') return false;
  const d = val as Record<string, unknown>;
  return (
    Array.isArray(d.xhi_constraints) &&
    Array.isArray(d.radio_experiments) &&
    Array.isArray(d.uvlf_points)
  );
}

interface ReionizationHistoryPoint {
  z: number;
  age_gyr: number;
  q_hii: number;
  x_hi: number;
  log10_rho_uv: number;
  sfrd_msun_yr_mpc3: number;
  log10_n_dot_ion: number;
  log10_n_dot_rec: number;
  t_rec_gyr: number;
  c_hii: number;
  f_esc_z: number;
  tau_e_cumulative: number;
}

interface UvlfCurvePoint {
  m_uv: number;
  log10_phi_intrinsic: number;
  log10_phi_observed: number;
  log10_phi_no_burst: number;
  a_uv_mag: number;
}

interface UvlfRedshiftSlice {
  z: number;
  m_star: number;
  log10_phi_star: number;
  alpha_faint: number;
  sigma_uv_eff: number;
  log10_rho_uv: number;
  sfrd_msun_yr_mpc3: number;
  points: UvlfCurvePoint[];
}

interface Global21cmPoint {
  nu_mhz: number;
  z: number;
  x_hi: number;
  t_gamma_k: number;
  t_k_k: number;
  t_s_k: number;
  x_c: number;
  x_alpha: number;
  delta_tb_mk: number;
}

interface PresetComparisonRow {
  preset_id: string;
  preset_name: string;
  uvlf_model_id: string;
  f_esc: number;
  log10_xi_ion: number;
  sigma_uv: number;
  f_x: number;
  z_50: number;
  delta_z: number;
  tau_e: number;
  tau_planck_sigma: number;
  t21_min_mk: number;
  nu_min_mhz: number;
  chi2_xhi: number;
  chi2_uvlf_z12: number;
  chi2_total: number;
}

interface ReionizationResult {
  preset_id: string;
  preset_name: string;
  uvlf_model_id: string;
  uvlf_model_label: string;
  f_esc: number;
  f_esc_slope: number;
  log10_xi_ion: number;
  m_uv_lim: number;
  c_hii_z6: number;
  sigma_uv: number;
  dust_scale: number;
  f_x: number;
  f_alpha: number;
  z_25: number;
  z_50: number;
  z_75: number;
  z_end_99: number;
  delta_z_25_75: number;
  tau_e: number;
  planck18_tau_e: number;
  planck18_tau_e_err: number;
  tau_e_planck_sigma: number;
  x_hi_at_z6: number;
  x_hi_at_z8: number;
  x_hi_at_z10: number;
  log10_rho_uv_z6: number;
  log10_rho_uv_z12: number;
  bright_z12_boost_dex: number;
  t21_min_mk: number;
  nu_min_mhz: number;
  z_min_21cm: number;
  t21_peak_emission_mk: number;
  nu_peak_emission_mhz: number;
  z_heating_transition: number;
  z_lya_coupling: number;
  chi2_xhi: number;
  n_xhi_constraints: number;
  chi2_uvlf_z12: number;
  n_uvlf_z12_points: number;
  chi2_tau_planck: number;
  chi2_total: number;
  history: ReionizationHistoryPoint[];
  uvlf_slices: UvlfRedshiftSlice[];
  global_21cm: Global21cmPoint[];
  preset_comparison: PresetComparisonRow[];
  elapsed_ms: number;
}

interface UvlfObsPoint {
  z: number;
  m_uv: number;
  log10_phi: number;
  err_lo: number;
  err_hi: number;
  survey: string;
  reference: string;
}

interface XhiObsConstraint {
  z: number;
  x_hi: number;
  err_lo: number;
  err_hi: number;
  is_upper_limit: boolean;
  is_lower_limit: boolean;
  probe: string;
  reference: string;
}

interface Radio21cmExperiment {
  id: string;
  name: string;
  nu_min_mhz: number;
  nu_max_mhz: number;
  noise_rms_mk: number;
  status: string;
  reference: string;
}

interface ReionizationBenchmarksBundle {
  presets: Array<{ id: string; name: string; tagline: string }>;
  planck18_tau_e: number;
  planck18_tau_e_err: number;
  uvlf_points: UvlfObsPoint[];
  xhi_constraints: XhiObsConstraint[];
  radio_experiments: Radio21cmExperiment[];
}

export interface ReionizationModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}
interface PresetDefaults {
  uvlfModel: UvlfModelId;
  fEsc: number;
  logXiIon: number;
  mLim: number;
  cHii: number;
  sigmaUv: number;
  dustScale: number;
  logFx: number;
  fAlpha: number;
}

const PRESET_DEFAULTS: Record<ReionizationPresetId, PresetDefaults> = {
  fiducial_jwst_planck: {
    uvlfModel: 'schechter',
    fEsc: 0.165,
    logXiIon: 25.40,
    mLim: -13.0,
    cHii: 3.0,
    sigmaUv: 0.45,
    dustScale: 1.0,
    logFx: 0.0,
    fAlpha: 1.0,
  },
  bursty_fire_z12: {
    uvlfModel: 'schechter',
    fEsc: 0.155,
    logXiIon: 25.40,
    mLim: -13.0,
    cHii: 3.0,
    sigmaUv: 1.40,
    dustScale: 0.85,
    logFx: 0.08,
    fAlpha: 1.15,
  },
  late_reionization_thesan: {
    uvlfModel: 'double_power_law',
    fEsc: 0.155,
    logXiIon: 25.35,
    mLim: -13.5,
    cHii: 3.4,
    sigmaUv: 0.55,
    dustScale: 1.0,
    logFx: -0.07,
    fAlpha: 0.90,
  },
  early_high_fesc: {
    uvlfModel: 'schechter',
    fEsc: 0.29,
    logXiIon: 25.50,
    mLim: -12.5,
    cHii: 2.6,
    sigmaUv: 0.65,
    dustScale: 0.80,
    logFx: 0.16,
    fAlpha: 1.30,
  },
  cold_igm_low_fx: {
    uvlfModel: 'schechter',
    fEsc: 0.165,
    logXiIon: 25.40,
    mLim: -13.0,
    cHii: 3.0,
    sigmaUv: 0.45,
    dustScale: 1.0,
    logFx: -1.30,
    fAlpha: 1.0,
  },
};

function formatPresetNameHtml(raw: string): string {
  return escapeHtml(raw)
    .replace(/f_esc/g, '<i>f</i><sub>esc</sub>')
    .replace(/tau_e/g, '<i>τ</i><sub>e</sub>')
    .replace(/sigma_UV/g, '<i>σ</i><sub>UV</sub>');
}

function formatProbeHtml(raw: string): string {
  return escapeHtml(raw)
    .replace(/Ly-alpha/g, 'Lyα')
    .replace(/x_HI/g, '<i>x</i><sub>HI</sub>');
}

export class ReionizationModal {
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
  readonly el: HTMLElement;
  private openFlag = false;
  private destroyed = false;
  private redrawRafId: number | null = null;
  private unbindBackdropClick: (() => void) | null = null;
  private activeTab: ReionizationTabId = 'history';

  private preset: ReionizationPresetId = 'fiducial_jwst_planck';
  private uvlfModel: UvlfModelId = 'schechter';
  private fEsc = 0.165;
  private logXiIon = 25.40;
  private mLim = -13.0;
  private cHii = 3.0;
  private sigmaUv = 0.45;
  private dustScale = 1.0;
  private logFx = 0.0;
  private fAlpha = 1.0;

  private showObsData = true;
  private showSmoothBaseline = true;
  private showRadioFloors = true;

  private data: ReionizationResult | null = null;
  private benchmarks: ReionizationBenchmarksBundle | null = null;
  private fetchTimer: number | null = null;
  private reqSeq = 0;

  private statusEl!: HTMLElement;
  private presetSelect!: HTMLSelectElement;
  private uvlfModelSelect!: HTMLSelectElement;
  private kpiStripEl!: HTMLElement;
  private presetTableBodyEl!: HTMLElement;
  private xhiTableBodyEl!: HTMLElement;
  private radioTableBodyEl!: HTMLElement;

  private xhiCanvas!: HTMLCanvasElement;
  private budgetCanvas!: HTMLCanvasElement;
  private tauCanvas!: HTMLCanvasElement;
  private uvlfCanvas!: HTMLCanvasElement;
  private rhoUvCanvas!: HTMLCanvasElement;
  private signal21Canvas!: HTMLCanvasElement;
  private thermalCanvas!: HTMLCanvasElement;

  private abortCtrl: AbortController | null = null;
  private exportAbortCtrl: AbortController | null = null;
  private exportSeq = 0;
  private needsRefresh = false;
  private resizeObserver: ResizeObserver | null = null;
  private unsubStore: (() => void) | null = null;

  constructor(private opts: ReionizationModalOptions = {}) {
    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop reion-backdrop';
    this.el.setAttribute('aria-hidden', 'true');
    this.renderShell();
    this.bindEvents();

    this.unsubStore = store.subscribe((_state, changed) => {
      if (!this.destroyed && this.openFlag && (changed.has('theme') || changed.has('colorblindSafe'))) {
        this.redrawActiveTab();
      }
    });
  }

  isOpen(): boolean {
    return this.openFlag;
  }

  private cancelScheduledRedraw(): void {
    if (this.redrawRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.redrawRafId);
    }
    this.redrawRafId = null;
  }

  private scheduleRedraw(): void {
    this.cancelScheduledRedraw();
    if (typeof requestAnimationFrame === 'function') {
      this.redrawRafId = requestAnimationFrame(() => {
        this.redrawRafId = null;
        if (this.destroyed || !this.openFlag) return;
        this.redrawActiveTab();
      });
    } else if (!this.destroyed && this.openFlag) {
      this.redrawActiveTab();
    }
  }

  open(tab?: ReionizationTabId): void {
    if (this.destroyed) return;
    if (tab && VALID_REION_TABS.has(tab)) this.activeTab = tab;
    this.openFlag = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    (this._focusTrap ??= new ModalFocusTrap(this.el, {
      onEscape: () => {
        if (!this.destroyed) this.close();
      },
    })).activate();
    uisfx.play('popover-open');
    this.attachResizeObserver();
    this.syncTabButtons();
    if (this.needsRefresh || !this.data || !this.benchmarks) {
      this.needsRefresh = false;
      void this.refreshAll(!this.benchmarks);
    } else {
      this.scheduleRedraw();
    }
    this._bindRovingTablists();
  }

  close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    this.cancelPendingRequests(true);
    this.cancelScheduledRedraw();
    this.detachResizeObserver();
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!this.openFlag) return;
    this.openFlag = false;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    if (!opts?.silent) uisfx.play('popover-close');
    this.opts.onClose?.();
  }

  dispose(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.openFlag = false;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    this._unbindRovingTablists();
    this.unbindBackdropClick?.();
    this.unbindBackdropClick = null;
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.cancelPendingRequests(true);
    this.cancelScheduledRedraw();
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.unsubStore?.();
    this.unsubStore = null;
  }

  destroy(): void {
    this.dispose();
  }

  private attachResizeObserver(): void {
    if (this.resizeObserver || typeof ResizeObserver === 'undefined') return;
    const card = this.el.querySelector('.reion-card');
    if (!card) return;
    this.resizeObserver = new ResizeObserver(() => {
      if (!this.destroyed && this.openFlag) this.redrawActiveTab();
    });
    this.resizeObserver.observe(card);
  }

  private detachResizeObserver(): void {
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
  }

  private cancelPendingRequests(markDirty = false): void {
    const hadPending = this.fetchTimer !== null || this.abortCtrl !== null;
    if (this.fetchTimer !== null) {
      if (typeof window !== 'undefined' && typeof window.clearTimeout === 'function') {
        window.clearTimeout(this.fetchTimer);
      } else {
        clearTimeout(this.fetchTimer);
      }
      this.fetchTimer = null;
    }
    this.abortCtrl?.abort();
    this.abortCtrl = null;
    this.exportSeq += 1;
    this.exportAbortCtrl?.abort();
    this.exportAbortCtrl = null;
    this.reqSeq += 1;
    if (hadPending && markDirty) {
      this.needsRefresh = true;
    }
  }

  private renderShell(): void {
    this.el.innerHTML = `
      <div class="reion-card" role="dialog" aria-modal="true" aria-label="Cosmic Dawn, JWST UVLF and Reionization Lab" tabindex="-1">
        <header class="reion-header">
          <div class="reion-header-left">
            <span class="reion-header-icon" aria-hidden="true">${iconSvg('morph-web', 14)}</span>
            <h2 class="reion-title">Cosmic Dawn, JWST UVLF &amp; Reionization Lab</h2>
            <span class="reion-status mono" data-slot="status" role="status" aria-live="polite">Ready</span>
          </div>
          <div class="reion-header-controls">
            <label class="reion-select-wrap" data-tip-title="Reionization &amp; Cosmic Dawn Preset" data-tip="Switch between 5 physically calibrated reionization &amp; 21 cm scenarios spanning Planck18 fiducial, FIRE-2 bursty UV stochasticity, THESAN late EoR, early high escape fraction, and cold low-X-ray IGM.">
              <span class="reion-ctrl-label">Preset</span>
              <select class="reion-select" data-slot="preset-select" data-cursor="pointer" aria-label="Reionization Preset">
                <option value="fiducial_jwst_planck">JWST + Planck18 Fiducial</option>
                <option value="bursty_fire_z12">FIRE-2 Bursty UV (z &gt; 10)</option>
                <option value="late_reionization_thesan">THESAN Late &amp; Rapid EoR</option>
                <option value="early_high_fesc">Early High Escape Fraction</option>
                <option value="cold_igm_low_fx">Cold IGM / Weak X-Ray (21 cm)</option>
              </select>
            </label>
            <label class="reion-select-wrap" data-tip-title="High-z UVLF Functional Form" data-tip="Compare Schechter exponential bright-end cutoff against Double-Power-Law (DPL) galaxy luminosity functions.">
              <span class="reion-ctrl-label">UVLF</span>
              <select class="reion-select" data-slot="uvlf-select" data-cursor="pointer" aria-label="UVLF Functional Model">
                <option value="schechter">Schechter</option>
                <option value="double_power_law">Double Power Law</option>
              </select>
            </label>
            <button type="button" class="reion-btn" data-action="export-csv" data-cursor="pointer" data-tip-title="Export History CSV" data-tip="Download RFC-4180 CSV of z=4-20 reionization history, UV luminosity density, SFRD, ionizing emissivity, and cumulative CMB optical depth.">CSV</button>
            <button type="button" class="reion-btn" data-action="export-latex" data-cursor="pointer" data-tip-title="Export ApJ LaTeX Table" data-tip="Download AASTeX deluxetable* summarizing active model and all 5 presets against Planck18 and 21 cm milestones.">ApJ TeX</button>
            <button type="button" class="reion-btn" data-action="export-bibtex" data-cursor="pointer" data-tip-title="Export ADS BibTeX" data-tip="Download 10 verified ADS BibTeX citations (Madau+99, Robertson+15/24, Planck 2020, Bouwens+21, Harikane+23, Furlanetto+06, Pritchard &amp; Loeb 2012, Kannan+22, Sun+23).">BibTeX</button>
            <button type="button" class="reion-close-btn" data-action="close" data-cursor="pointer" aria-label="Close Cosmic Dawn and Reionization Lab">
              ${iconSvg('close', 14)}
            </button>
          </div>
        </header>

        <nav class="reion-tabs" role="tablist" aria-label="Cosmic Dawn and Reionization Views">
          <button type="button" class="reion-tab-btn active" role="tab" id="reion-tab-history" aria-controls="reion-panel-history" tabindex="0" aria-selected="true" data-tab="history" data-cursor="pointer">
            1. Reionization&nbsp;<i>x</i><sub>HI</sub>(<i>z</i>)&nbsp;&amp; Planck&nbsp;<i>τ</i><sub>e</sub>
          </button>
          <button type="button" class="reion-tab-btn" role="tab" id="reion-tab-uvlf" aria-controls="reion-panel-uvlf" tabindex="-1" aria-selected="false" data-tab="uvlf" data-cursor="pointer">
            2. JWST High-<i>z</i>&nbsp;UV Luminosity Function
          </button>
          <button type="button" class="reion-tab-btn" role="tab" id="reion-tab-signal21" aria-controls="reion-panel-signal21" tabindex="-1" aria-selected="false" data-tab="signal21" data-cursor="pointer">
            3. 21 cm Global Signal&nbsp;<i>δT</i><sub>b</sub>(<i>ν</i>)
          </button>
          <button type="button" class="reion-tab-btn" role="tab" id="reion-tab-benchmarks" aria-controls="reion-panel-benchmarks" tabindex="-1" aria-selected="false" data-tab="benchmarks" data-cursor="pointer">
            4. Survey Benchmarks &amp; Model Budget
          </button>
        </nav>

        <div class="reion-body">
          <aside class="reion-sidebar" aria-label="Reionization and Cosmic Dawn Physics Controls">
            <div class="reion-section-head">Ionizing Photon Budget</div>

            <div class="reion-slider-row">
              <div class="reion-slider-head">
                <span>Escape Fraction <i>f</i><sub>esc</sub></span>
                <span class="mono" data-val="fesc">0.165</span>
              </div>
              <input type="range" data-slider="fesc" min="0.03" max="0.50" step="0.005" value="0.165" aria-valuetext="0.165" aria-label="Ionizing escape fraction f_esc" />
            </div>

            <div class="reion-slider-row">
              <div class="reion-slider-head">
                <span>Ionizing Efficiency log<sub>10</sub> <i>ξ</i><sub>ion</sub></span>
                <span class="mono" data-val="xi">25.40</span>
              </div>
              <input type="range" data-slider="xi" min="24.80" max="26.00" step="0.02" value="25.40" aria-valuetext="25.40" aria-label="Log10 ionizing photon production efficiency xi_ion" />
            </div>

            <div class="reion-slider-row">
              <div class="reion-slider-head">
                <span>Faint Limit <i>M</i><sub>UV,lim</sub></span>
                <span class="mono" data-val="mlim">−13.0</span>
              </div>
              <input type="range" data-slider="mlim" min="-18.0" max="-11.0" step="0.5" value="-13.0" aria-valuetext="−13.0" aria-label="Limiting faint UV magnitude" />
            </div>

            <div class="reion-slider-row">
              <div class="reion-slider-head">
                <span>IGM Clumping <i>C</i><sub>HII</sub>(<i>z</i>=6)</span>
                <span class="mono" data-val="chii">3.0</span>
              </div>
              <input type="range" data-slider="chii" min="1.0" max="8.0" step="0.2" value="3.0" aria-valuetext="3.0" aria-label="IGM clumping factor C_HII at z=6" />
            </div>

            <div class="reion-section-head">JWST UVLF &amp; Burstiness</div>

            <div class="reion-slider-row">
              <div class="reion-slider-head">
                <span>UV Stochasticity <i>σ</i><sub>UV</sub></span>
                <span class="mono" data-val="sigmauv">0.45 mag</span>
              </div>
              <input type="range" data-slider="sigmauv" min="0.00" max="1.80" step="0.05" value="0.45" aria-valuetext="0.45 mag" aria-label="Bursty star formation UV magnitude scatter sigma_UV" />
            </div>

            <div class="reion-slider-row">
              <div class="reion-slider-head">
                <span>UV Dust <i>A</i><sub>UV</sub> Scale</span>
                <span class="mono" data-val="dust">1.00×</span>
              </div>
              <input type="range" data-slider="dust" min="0.00" max="1.80" step="0.05" value="1.00" aria-valuetext="1.00×" aria-label="Meurer IRX-beta dust attenuation scale" />
            </div>

            <div class="reion-section-head">Cosmic Dawn 21 cm Heating</div>

            <div class="reion-slider-row">
              <div class="reion-slider-head">
                <span>X-Ray Heating <i>f</i><sub>X</sub></span>
                <span class="mono" data-val="fx">1.00</span>
              </div>
              <input type="range" data-slider="fx" min="-1.50" max="1.00" step="0.05" value="0.00" aria-valuetext="1.00" aria-label="Log10 X-ray heating efficiency f_X" />
            </div>

            <div class="reion-slider-row">
              <div class="reion-slider-head">
                <span>Lyα Coupling <i>f</i><sub>α</sub></span>
                <span class="mono" data-val="falpha">1.00</span>
              </div>
              <input type="range" data-slider="falpha" min="0.20" max="3.00" step="0.05" value="1.00" aria-valuetext="1.00" aria-label="Wouthuysen-Field Ly-alpha coupling efficiency f_alpha" />
            </div>

            <div class="reion-section-head">Plot Overlays</div>
            <div class="reion-toggles">
              <label class="reion-check">
                <input type="checkbox" data-toggle="obs" checked />
                <span>JWST / HST / QSO Data</span>
              </label>
              <label class="reion-check">
                <input type="checkbox" data-toggle="smooth" checked />
                <span>Smooth Baseline (<i>σ</i><sub>UV</sub> = 0)</span>
              </label>
              <label class="reion-check">
                <input type="checkbox" data-toggle="radio" checked />
                <span>21 cm Sensitivity Floors</span>
              </label>
            </div>

            <div class="reion-physics-box">
              <div class="reion-physics-title">Core Physics</div>
              <div class="reion-physics-line">d<i>Q</i><sub>HII</sub>/d<i>t</i> = <i>ṅ</i><sub>ion</sub>/⟨<i>n</i><sub>H</sub>⟩ − <i>Q</i><sub>HII</sub>/<i>t</i><sub>rec</sub></div>
              <div class="reion-physics-line"><i>ṅ</i><sub>ion</sub> = <i>f</i><sub>esc</sub> <i>ξ</i><sub>ion</sub> <i>ρ</i><sub>UV</sub>(<i>z</i>)</div>
              <div class="reion-physics-line">Planck18: <i>τ</i><sub>e</sub> = 0.054 ± 0.007</div>
            </div>
          </aside>

          <main class="reion-main">
            <section class="reion-kpi-strip" data-slot="kpi-strip" aria-label="Reionization and Cosmic Dawn Metrics"></section>

            <!-- Tab 1: Reionization History & Planck tau_e -->
            <section class="reion-panel active" role="tabpanel" id="reion-panel-history" aria-labelledby="reion-tab-history" data-panel="history">
              <div class="reion-grid-2">
                <div class="reion-canvas-card">
                  <div class="reion-card-head">
                    <span class="reion-card-title">Neutral Fraction <i>x</i><sub>HI</sub>(<i>z</i>) vs. QSO / JWST / Lyα Constraints</span>
                    <span class="reion-badge mono" data-slot="badge-xhi">z = 4.5–16</span>
                  </div>
                  <div class="reion-canvas-wrap reion-tall-wrap">
                    <canvas role="img" class="reion-canvas" data-canvas="xhi" data-cursor="crosshair" aria-label="Reionization xhi plot"></canvas>
                  </div>
                </div>

                <div class="reion-stack-col">
                  <div class="reion-canvas-card">
                    <div class="reion-card-head">
                      <span class="reion-card-title">Ionizing Emissivity <i>ṅ</i><sub>ion</sub>(<i>z</i>) vs. Recombination Rate</span>
                      <span class="reion-badge mono" data-slot="badge-budget">Madau+99 ODE</span>
                    </div>
                    <div class="reion-canvas-wrap reion-half-wrap">
                      <canvas role="img" class="reion-canvas" data-canvas="budget" data-cursor="crosshair" aria-label="Reionization budget plot"></canvas>
                    </div>
                  </div>

                  <div class="reion-canvas-card">
                    <div class="reion-card-head">
                      <span class="reion-card-title">Cumulative CMB Optical Depth <i>τ</i><sub>e</sub>(&lt;<i>z</i>) vs. Planck 2018</span>
                      <span class="reion-badge mono" data-slot="badge-tau">τ = 0.054 ± 0.007</span>
                    </div>
                    <div class="reion-canvas-wrap reion-half-wrap">
                      <canvas role="img" class="reion-canvas" data-canvas="tau" data-cursor="crosshair" aria-label="Reionization tau plot"></canvas>
                    </div>
                  </div>
                </div>
              </div>
            </section>

            <!-- Tab 2: JWST High-z UVLF & Cosmic SFRD -->
            <section class="reion-panel" role="tabpanel" id="reion-panel-uvlf" aria-labelledby="reion-tab-uvlf" data-panel="uvlf" hidden>
              <div class="reion-grid-2">
                <div class="reion-canvas-card">
                  <div class="reion-card-head">
                    <span class="reion-card-title">High-<i>z</i> UV Luminosity Function log<sub>10</sub> <i>Φ</i>(<i>M</i><sub>UV</sub>, <i>z</i>) vs. JWST / HST</span>
                    <span class="reion-badge mono" data-slot="badge-uvlf">z = 6, 8, 10, 12</span>
                  </div>
                  <div class="reion-canvas-wrap reion-tall-wrap">
                    <canvas role="img" class="reion-canvas" data-canvas="uvlf" data-cursor="crosshair" aria-label="Reionization uvlf plot"></canvas>
                  </div>
                </div>

                <div class="reion-canvas-card">
                  <div class="reion-card-head">
                    <span class="reion-card-title">Cosmic UV Density log<sub>10</sub> <i>ρ</i><sub>UV</sub>(<i>z</i>) &amp; SFRD(<i>z</i>)</span>
                    <span class="reion-badge mono" data-slot="badge-rhouv">Madau &amp; Dickinson 14</span>
                  </div>
                  <div class="reion-canvas-wrap reion-tall-wrap">
                    <canvas role="img" class="reion-canvas" data-canvas="rhouv" data-cursor="crosshair" aria-label="Reionization rhouv plot"></canvas>
                  </div>
                </div>
              </div>
            </section>

            <!-- Tab 3: 21 cm Global Signal & Thermal History -->
            <section class="reion-panel" role="tabpanel" id="reion-panel-signal21" aria-labelledby="reion-tab-signal21" data-panel="signal21" hidden>
              <div class="reion-grid-2">
                <div class="reion-canvas-card">
                  <div class="reion-card-head">
                    <span class="reion-card-title">21 cm Global Signal <i>δT</i><sub>b</sub>(<i>ν</i>) &amp; Radio Sensitivity Floors</span>
                    <span class="reion-badge mono" data-slot="badge-21cm">40–220 MHz</span>
                  </div>
                  <div class="reion-canvas-wrap reion-tall-wrap">
                    <canvas role="img" class="reion-canvas" data-canvas="signal21" data-cursor="crosshair" aria-label="Reionization signal21 plot"></canvas>
                  </div>
                </div>

                <div class="reion-canvas-card">
                  <div class="reion-card-head">
                    <span class="reion-card-title">Cosmic Dawn Thermal State <i>T</i><sub>γ</sub>(<i>z</i>), <i>T</i><sub>K</sub>(<i>z</i>) &amp; <i>T</i><sub>S</sub>(<i>z</i>)</span>
                    <span class="reion-badge mono" data-slot="badge-thermal">Wouthuysen–Field + X-Ray</span>
                  </div>
                  <div class="reion-canvas-wrap reion-tall-wrap">
                    <canvas role="img" class="reion-canvas" data-canvas="thermal" data-cursor="crosshair" aria-label="Reionization thermal plot"></canvas>
                  </div>
                </div>
              </div>
            </section>

            <!-- Tab 4: Survey Benchmarks & Model Budget -->
            <section class="reion-panel" role="tabpanel" id="reion-panel-benchmarks" aria-labelledby="reion-tab-benchmarks" data-panel="benchmarks" hidden>
              <div class="reion-table-card">
                <div class="reion-card-head">
                  <span class="reion-card-title">5-Preset Cosmic Dawn &amp; Reionization Scorecard (Click Row to Load)</span>
                  <span class="reion-badge mono">Planck18 + JWST + QSO</span>
                </div>
                <div class="reion-table-scroll">
                  <table class="reion-table">
                    <thead>
                      <tr>
                        <th>Preset Scenario</th>
                        <th>UVLF</th>
                        <th><i>f</i><sub>esc</sub></th>
                        <th>log<sub>10</sub> <i>ξ</i><sub>ion</sub></th>
                        <th><i>σ</i><sub>UV</sub></th>
                        <th><i>f</i><sub>X</sub></th>
                        <th><i>z</i><sub>50</sub></th>
                        <th>Δ<i>z</i></th>
                        <th><i>τ</i><sub>e</sub></th>
                        <th>Planck σ</th>
                        <th><i>δT</i><sub>b,min</sub></th>
                        <th><i>χ</i><sup>2</sup><sub>tot</sub></th>
                      </tr>
                    </thead>
                    <tbody data-slot="preset-table"></tbody>
                  </table>
                </div>
              </div>

              <div class="reion-grid-2">
                <div class="reion-table-card">
                  <div class="reion-card-head">
                    <span class="reion-card-title">Observational <i>x</i><sub>HI</sub>(<i>z</i>) Constraints vs. Active Model</span>
                    <span class="reion-badge mono" data-slot="badge-chi2">10 Benchmarks</span>
                  </div>
                  <div class="reion-table-scroll">
                    <table class="reion-table">
                      <thead>
                        <tr>
                          <th><i>z</i></th>
                          <th>Observational Probe</th>
                          <th>Obs. <i>x</i><sub>HI</sub></th>
                          <th>Model <i>x</i><sub>HI</sub></th>
                          <th>Ref.</th>
                        </tr>
                      </thead>
                      <tbody data-slot="xhi-table"></tbody>
                    </table>
                  </div>
                </div>

                <div class="reion-table-card">
                  <div class="reion-card-head">
                    <span class="reion-card-title">21 cm Global Signal Experiments &amp; Thermal Noise Floors</span>
                    <span class="reion-badge mono">40–200 MHz</span>
                  </div>
                  <div class="reion-table-scroll">
                    <table class="reion-table">
                      <thead>
                        <tr>
                          <th>Experiment</th>
                          <th>Band (MHz)</th>
                          <th>RMS (mK)</th>
                          <th>Status</th>
                          <th>Ref.</th>
                        </tr>
                      </thead>
                      <tbody data-slot="radio-table"></tbody>
                    </table>
                  </div>
                </div>
              </div>
            </section>
          </main>
        </div>
      </div>
    `;

    this.statusEl = this.el.querySelector('[data-slot="status"]') as HTMLElement;
    this.presetSelect = this.el.querySelector('[data-slot="preset-select"]') as HTMLSelectElement;
    this.uvlfModelSelect = this.el.querySelector('[data-slot="uvlf-select"]') as HTMLSelectElement;
    this.kpiStripEl = this.el.querySelector('[data-slot="kpi-strip"]') as HTMLElement;
    this.presetTableBodyEl = this.el.querySelector('[data-slot="preset-table"]') as HTMLElement;
    this.xhiTableBodyEl = this.el.querySelector('[data-slot="xhi-table"]') as HTMLElement;
    this.radioTableBodyEl = this.el.querySelector('[data-slot="radio-table"]') as HTMLElement;

    this.xhiCanvas = this.el.querySelector('[data-canvas="xhi"]') as HTMLCanvasElement;
    this.budgetCanvas = this.el.querySelector('[data-canvas="budget"]') as HTMLCanvasElement;
    this.tauCanvas = this.el.querySelector('[data-canvas="tau"]') as HTMLCanvasElement;
    this.uvlfCanvas = this.el.querySelector('[data-canvas="uvlf"]') as HTMLCanvasElement;
    this.rhoUvCanvas = this.el.querySelector('[data-canvas="rhouv"]') as HTMLCanvasElement;
    this.signal21Canvas = this.el.querySelector('[data-canvas="signal21"]') as HTMLCanvasElement;
    this.thermalCanvas = this.el.querySelector('[data-canvas="thermal"]') as HTMLCanvasElement;
  }

  private bindEvents(): void {
    this.unbindBackdropClick = bindBackdropClickGuard(this.el, () => {
      if (!this.destroyed) this.close();
    });

    this.el.querySelector('[data-action="close"]')?.addEventListener('click', () => {
      if (!this.destroyed) this.close();
    });
    this.el
      .querySelector('[data-action="export-csv"]')
      ?.addEventListener('click', () => {
        if (!this.destroyed) void this.handleExport('csv');
      });
    this.el
      .querySelector('[data-action="export-latex"]')
      ?.addEventListener('click', () => {
        if (!this.destroyed) void this.handleExport('latex');
      });
    this.el
      .querySelector('[data-action="export-bibtex"]')
      ?.addEventListener('click', () => {
        if (!this.destroyed) void this.handleExport('bibtex');
      });

    this.el.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (this.destroyed) return;
        const tab = btn.dataset.tab as ReionizationTabId | undefined;
        if (!tab || !VALID_REION_TABS.has(tab) || tab === this.activeTab) return;
        this.activeTab = tab;
        uisfx.play('select');
        this.syncTabButtons();
        this.scheduleRedraw();
      });
    });

    this.presetSelect?.addEventListener('change', () => {
      if (this.destroyed) return;
      const val = this.presetSelect.value as ReionizationPresetId;
      if (!Object.hasOwn(PRESET_DEFAULTS, val)) {
        this.presetSelect.value = this.preset;
        return;
      }
      this.applyPresetDefaults(val);
      this.scheduleFetch(true);
    });

    this.uvlfModelSelect?.addEventListener('change', () => {
      if (this.destroyed) return;
      const val = this.uvlfModelSelect.value as UvlfModelId;
      if (!VALID_UVLF_MODELS.has(val)) {
        this.uvlfModelSelect.value = this.uvlfModel;
        return;
      }
      this.uvlfModel = val;
      this.scheduleFetch(true);
    });

    const bindSlider = (key: string, setter: (v: number) => void, fmt: (v: number) => string) => {
      const input = this.el.querySelector<HTMLInputElement>(`[data-slider="${key}"]`);
      const valEl = this.el.querySelector<HTMLElement>(`[data-val="${key}"]`);
      const bounds = SLIDER_BOUNDS[key];
      if (!input || !valEl || !bounds) return;
      const [min, max, fallback] = bounds;
      input.addEventListener('input', () => {
        if (this.destroyed) return;
        const raw = Number(input.value);
        if (!Number.isFinite(raw)) {
          input.value = String(fallback);
          return;
        }
        const v = clampFinite(raw, min, max, fallback);
        if (v !== raw) input.value = String(v);
        setter(v);
        const text = fmt(v);
        valEl.textContent = text;
        input.setAttribute('aria-valuetext', text);
        this.scheduleFetch(false);
      });
    };

    bindSlider('fesc', (v) => (this.fEsc = v), (v) => v.toFixed(3));
    bindSlider('xi', (v) => (this.logXiIon = v), (v) => v.toFixed(2));
    bindSlider('mlim', (v) => (this.mLim = v), (v) => `−${Math.abs(v).toFixed(1)}`);
    bindSlider('chii', (v) => (this.cHii = v), (v) => v.toFixed(1));
    bindSlider('sigmauv', (v) => (this.sigmaUv = v), (v) => `${v.toFixed(2)} mag`);
    bindSlider('dust', (v) => (this.dustScale = v), (v) => `${v.toFixed(2)}×`);
    bindSlider('fx', (v) => (this.logFx = v), (v) => Math.pow(10, v).toFixed(2));
    bindSlider('falpha', (v) => (this.fAlpha = v), (v) => v.toFixed(2));

    const bindToggle = (key: string, setter: (checked: boolean) => void) => {
      const el = this.el.querySelector<HTMLInputElement>(`[data-toggle="${key}"]`);
      if (!el) return;
      el.addEventListener('change', () => {
        if (this.destroyed) return;
        setter(el.checked);
        this.redrawActiveTab();
      });
    };
    bindToggle('obs', (c) => (this.showObsData = c));
    bindToggle('smooth', (c) => (this.showSmoothBaseline = c));
    bindToggle('radio', (c) => (this.showRadioFloors = c));
  }

  private applyPresetDefaults(presetId: ReionizationPresetId): void {
    if (!Object.hasOwn(PRESET_DEFAULTS, presetId)) return;
    const d = PRESET_DEFAULTS[presetId];
    if (!d) return;
    this.preset = presetId;
    if (this.presetSelect) this.presetSelect.value = presetId;
    this.uvlfModel = d.uvlfModel;
    if (this.uvlfModelSelect) this.uvlfModelSelect.value = d.uvlfModel;
    this.fEsc = d.fEsc;
    this.logXiIon = d.logXiIon;
    this.mLim = d.mLim;
    this.cHii = d.cHii;
    this.sigmaUv = d.sigmaUv;
    this.dustScale = d.dustScale;
    this.logFx = d.logFx;
    this.fAlpha = d.fAlpha;

    const setS = (key: string, val: number, text: string) => {
      const inp = this.el.querySelector<HTMLInputElement>(`[data-slider="${key}"]`);
      const lbl = this.el.querySelector<HTMLElement>(`[data-val="${key}"]`);
      if (inp) {
        inp.value = String(val);
        inp.setAttribute('aria-valuetext', text);
      }
      if (lbl) lbl.textContent = text;
    };
    setS('fesc', this.fEsc, this.fEsc.toFixed(3));
    setS('xi', this.logXiIon, this.logXiIon.toFixed(2));
    setS('mlim', this.mLim, `−${Math.abs(this.mLim).toFixed(1)}`);
    setS('chii', this.cHii, this.cHii.toFixed(1));
    setS('sigmauv', this.sigmaUv, `${this.sigmaUv.toFixed(2)} mag`);
    setS('dust', this.dustScale, `${this.dustScale.toFixed(2)}×`);
    setS('fx', this.logFx, Math.pow(10, this.logFx).toFixed(2));
    setS('falpha', this.fAlpha, this.fAlpha.toFixed(2));
  }

  private syncTabButtons(): void {
    syncRovingTablistState(
      Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-tab]')),
      (btn) => btn.dataset.tab === this.activeTab,
    );
    this.el.querySelectorAll<HTMLElement>('[data-panel]').forEach((panel) => {
      const active = panel.dataset.panel === this.activeTab;
      panel.classList.toggle('active', active);
      panel.hidden = !active;
    });
  }

  private buildRequestPayload(): Record<string, unknown> {
    const fEsc = clampFinite(this.fEsc, ...SLIDER_BOUNDS.fesc);
    const logXiIon = clampFinite(this.logXiIon, ...SLIDER_BOUNDS.xi);
    const mLim = clampFinite(this.mLim, ...SLIDER_BOUNDS.mlim);
    const cHii = clampFinite(this.cHii, ...SLIDER_BOUNDS.chii);
    const sigmaUv = clampFinite(this.sigmaUv, ...SLIDER_BOUNDS.sigmauv);
    const dustScale = clampFinite(this.dustScale, ...SLIDER_BOUNDS.dust);
    const logFx = clampFinite(this.logFx, ...SLIDER_BOUNDS.fx);
    const fAlpha = clampFinite(this.fAlpha, ...SLIDER_BOUNDS.falpha);
    const fxVal = Math.pow(10, logFx);
    return {
      preset: this.preset,
      uvlf_model: this.uvlfModel,
      f_esc: fEsc,
      log10_xi_ion: logXiIon,
      m_uv_lim: mLim,
      c_hii_z6: cHii,
      sigma_uv: sigmaUv,
      dust_scale: dustScale,
      f_x: Number.isFinite(fxVal) && fxVal > 0 ? fxVal : 1.0,
      f_alpha: fAlpha,
    };
  }

  private scheduleFetch(immediate: boolean): void {
    if (this.destroyed) return;
    if (this.fetchTimer !== null) {
      if (typeof window !== 'undefined' && typeof window.clearTimeout === 'function') {
        window.clearTimeout(this.fetchTimer);
      } else {
        clearTimeout(this.fetchTimer);
      }
      this.fetchTimer = null;
    }
    if (immediate) {
      void this.refreshAll(false);
    } else {
      const run = () => {
        this.fetchTimer = null;
        if (this.destroyed || !this.openFlag) return;
        void this.refreshAll(false);
      };
      this.fetchTimer = (
        typeof window !== 'undefined' && typeof window.setTimeout === 'function'
          ? window.setTimeout(run, 95)
          : setTimeout(run, 95)
      ) as unknown as number;
    }
  }

  private async refreshAll(loadBenchmarks: boolean): Promise<void> {
    if (this.destroyed) return;
    this.abortCtrl?.abort();
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;
    this.needsRefresh = false;
    const seq = ++this.reqSeq;
    if (this.statusEl) this.statusEl.textContent = 'Solving ODE...';
    if (!this.data) {
      if (this.kpiStripEl) {
        this.kpiStripEl.innerHTML = `<div style="grid-column:1/-1">${renderSkeletonLines({
          label: 'Loading cosmic dawn and reionization metrics',
          widths: [58, 86],
          includeTitle: true,
          compact: true,
        })}</div>`;
      }
      if (this.presetTableBodyEl) {
        this.presetTableBodyEl.innerHTML = `<tr><td colspan="12">${renderSkeletonCardStack({
          label: 'Loading reionization preset scorecard',
          cards: [
            { titleWidth: 46, lineWidths: [82, 60], compact: true },
            { titleWidth: 38, lineWidths: [72], compact: true },
          ],
        })}</td></tr>`;
      }
      if (this.xhiTableBodyEl) {
        this.xhiTableBodyEl.innerHTML = `<tr><td colspan="5">${renderSkeletonCardStack({
          label: 'Loading neutral fraction constraints',
          cards: [
            { titleWidth: 44, lineWidths: [78], compact: true },
            { titleWidth: 36, lineWidths: [68], compact: true },
          ],
        })}</td></tr>`;
      }
      if (this.radioTableBodyEl) {
        this.radioTableBodyEl.innerHTML = `<tr><td colspan="5">${renderSkeletonCardStack({
          label: 'Loading 21 cm radio experiments',
          cards: [
            { titleWidth: 42, lineWidths: [76], compact: true },
            { titleWidth: 34, lineWidths: [66], compact: true },
          ],
        })}</td></tr>`;
      }
    }
    try {
      const tasks: Array<Promise<unknown>> = [
        fetch(`${API_BASE}/api/reionization/analyze`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: ctrl.signal,
          body: JSON.stringify(this.buildRequestPayload()),
        }).then((r) => {
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          return r.json();
        }),
      ];

      const shouldLoadBenchmarks = loadBenchmarks || !this.benchmarks;
      if (shouldLoadBenchmarks) {
        tasks.push(
          fetch(`${API_BASE}/api/reionization/benchmarks`, { signal: ctrl.signal }).then((r) => {
            if (!r.ok) throw new Error(`Benchmarks HTTP ${r.status}`);
            return r.json();
          }),
        );
      }

      const [analysisRes, bmRes] = await Promise.all(tasks);
      if (this.destroyed || ctrl.signal.aborted || seq !== this.reqSeq) return;
      if (!isValidReionizationResult(analysisRes)) {
        throw new Error('Invalid reionization analysis response');
      }
      this.data = analysisRes;
      if (shouldLoadBenchmarks) {
        if (isValidBenchmarksBundle(bmRes)) {
          this.benchmarks = bmRes;
        } else {
          this.benchmarks = null;
          this.opts.onNotify?.('Reionization benchmarks error', 'Invalid benchmarks response');
        }
      }

      if (this.statusEl) this.statusEl.textContent = `${safeFixed(this.data.elapsed_ms, 1, '0.0')} ms`;
      this.renderKpis();
      this.renderTables();
      this.redrawActiveTab();
    } catch (err) {
      if (this.destroyed || ctrl.signal.aborted || seq !== this.reqSeq) return;
      if (this.statusEl) this.statusEl.textContent = 'Error';
      const safeErr = truncateErrorText(err);
      if (!this.data) {
        const msg = escapeHtml(safeErr);
        if (this.kpiStripEl) {
          this.kpiStripEl.innerHTML = `<div class="reion-kpi" role="alert" style="grid-column:1/-1"><span class="reion-kpi-label">Status</span><span class="reion-kpi-sub">${msg}</span></div>`;
        }
        if (this.presetTableBodyEl) this.presetTableBodyEl.innerHTML = `<tr><td colspan="12">${msg}</td></tr>`;
        if (this.xhiTableBodyEl) this.xhiTableBodyEl.innerHTML = `<tr><td colspan="5">${msg}</td></tr>`;
        if (this.radioTableBodyEl) this.radioTableBodyEl.innerHTML = `<tr><td colspan="5">${msg}</td></tr>`;
      }
      this.opts.onNotify?.('Reionization solver error', safeErr);
    } finally {
      if (this.abortCtrl === ctrl) this.abortCtrl = null;
    }
  }

  private async handleExport(format: 'csv' | 'latex' | 'bibtex'): Promise<void> {
    if (this.destroyed || !VALID_EXPORT_FORMATS.has(format)) return;
    this.exportAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.exportAbortCtrl = ctrl;
    const seq = ++this.exportSeq;
    try {
      const resp = await fetch(`${API_BASE}/api/reionization/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({ format, params: this.buildRequestPayload() }),
      });
      if (this.destroyed || ctrl.signal.aborted || seq !== this.exportSeq) return;
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const payload = (await resp.json()) as { filename?: unknown; content?: unknown } | null;
      if (this.destroyed || ctrl.signal.aborted || seq !== this.exportSeq) return;
      if (!payload || typeof payload.content !== 'string' || typeof payload.filename !== 'string') {
        throw new Error('Invalid export response');
      }
      const fallbackName =
        format === 'csv'
          ? 'halosight_reionization.csv'
          : format === 'latex'
            ? 'halosight_reionization.tex'
            : 'halosight_reionization.bib';
      const cleanName = sanitizeExportFilename(payload.filename, fallbackName);
      downloadTextFile(payload.content, cleanName);
      this.opts.onNotify?.(`Exported ${cleanName}`, `Cosmic Dawn & Reionization ${format.toUpperCase()}`);
    } catch (err) {
      if (this.destroyed || ctrl.signal.aborted || seq !== this.exportSeq) return;
      this.opts.onNotify?.('Export failed', truncateErrorText(err));
    } finally {
      if (this.exportAbortCtrl === ctrl) this.exportAbortCtrl = null;
    }
  }

  private renderKpis(): void {
    const d = this.data;
    if (!d || !this.kpiStripEl) return;
    const planckTone =
      Number.isFinite(d.tau_e_planck_sigma) && Math.abs(d.tau_e_planck_sigma) <= 1.2
        ? 'reion-kpi-good'
        : 'reion-kpi-warn';
    const boostLabel = Number.isFinite(d.bright_z12_boost_dex)
      ? `+${Math.max(0, d.bright_z12_boost_dex).toFixed(2)} dex`
      : '—';

    this.kpiStripEl.innerHTML = `
      <div class="reion-kpi reion-kpi-accent">
        <span class="reion-kpi-label">Midpoint <i>z</i><sub>50</sub></span>
        <span class="reion-kpi-val mono">${safeFixed(d.z_50, 2)}</span>
        <span class="reion-kpi-sub">Δ<i>z</i> = ${safeFixed(d.delta_z_25_75, 2)}, <i>z</i><sub>end</sub> = ${safeFixed(d.z_end_99, 2)}</span>
      </div>
      <div class="reion-kpi ${planckTone}">
        <span class="reion-kpi-label">CMB <i>τ</i><sub>e</sub> (Planck18)</span>
        <span class="reion-kpi-val mono">${safeFixed(d.tau_e, 4)}</span>
        <span class="reion-kpi-sub">${safeSignedFixed(d.tau_e_planck_sigma, 2)}σ vs 0.054 ± 0.007</span>
      </div>
      <div class="reion-kpi">
        <span class="reion-kpi-label">Neutral <i>x</i><sub>HI</sub>(<i>z</i> = 6)</span>
        <span class="reion-kpi-val mono">${safeFixed(d.x_hi_at_z6, 3)}</span>
        <span class="reion-kpi-sub"><i>z</i>=8: ${safeFixed(d.x_hi_at_z8, 2)}, <i>z</i>=10: ${safeFixed(d.x_hi_at_z10, 2)}</span>
      </div>
      <div class="reion-kpi">
        <span class="reion-kpi-label">UV Density (<i>z</i> = 12)</span>
        <span class="reion-kpi-val mono">${safeFixed(d.log10_rho_uv_z12, 2)}</span>
        <span class="reion-kpi-sub">log<sub>10</sub> <i>ρ</i><sub>UV</sub>, ${boostLabel} bursty</span>
      </div>
      <div class="reion-kpi">
        <span class="reion-kpi-label">21 cm Trough <i>δT</i><sub>b,min</sub></span>
        <span class="reion-kpi-val mono">${safeSignedFixed(d.t21_min_mk, 1)} mK</span>
        <span class="reion-kpi-sub"><i>ν</i> = ${safeFixed(d.nu_min_mhz, 0)} MHz (<i>z</i> = ${safeFixed(d.z_min_21cm, 1)})</span>
      </div>
      <div class="reion-kpi">
        <span class="reion-kpi-label">Obs. Scorecard <i>χ</i><sup>2</sup></span>
        <span class="reion-kpi-val mono">${safeFixed(d.chi2_total, 1)}</span>
        <span class="reion-kpi-sub"><i>x</i><sub>HI</sub> ${safeFixed(d.chi2_xhi, 1)}, UVLF ${safeFixed(d.chi2_uvlf_z12, 1)}</span>
      </div>
    `;

    const badgeXhi = this.el.querySelector('[data-slot="badge-xhi"]');
    if (badgeXhi) badgeXhi.innerHTML = `<i>z</i><sub>50</sub> = ${safeFixed(d.z_50, 2)}, Δ<i>z</i> = ${safeFixed(d.delta_z_25_75, 2)}`;
    const badgeTau = this.el.querySelector('[data-slot="badge-tau"]');
    if (badgeTau) badgeTau.innerHTML = `<i>τ</i><sub>e</sub> = ${safeFixed(d.tau_e, 4)} (${safeSignedFixed(d.tau_e_planck_sigma, 2)}σ)`;
    const badgeUvlf = this.el.querySelector('[data-slot="badge-uvlf"]');
    if (badgeUvlf) badgeUvlf.innerHTML = `<i>σ</i><sub>UV</sub> = ${safeFixed(d.sigma_uv, 2)} mag, ${boostLabel}`;
    const badge21 = this.el.querySelector('[data-slot="badge-21cm"]');
    if (badge21) badge21.innerHTML = `${safeSignedFixed(d.t21_min_mk, 1)} mK @ ${safeFixed(d.nu_min_mhz, 0)} MHz`;
  }

  private renderTables(): void {
    const d = this.data;
    const bm = this.benchmarks;
    if (!d) return;

    const comparisonRows = Array.isArray(d.preset_comparison) ? d.preset_comparison : [];
    if (this.presetTableBodyEl) {
      this.presetTableBodyEl.innerHTML = comparisonRows
        .map((row) => {
          if (!row || typeof row !== 'object') return '';
          const isCurrent = row.preset_id === d.preset_id;
          const sigClass =
            Number.isFinite(row.tau_planck_sigma) && Math.abs(row.tau_planck_sigma) <= 1.2
              ? 'reion-sig-good'
              : 'reion-sig-warn';
          const uvlfTag = row.uvlf_model_id === 'double_power_law' ? 'DPL' : 'Schechter';
          const t21Label = Number.isFinite(row.t21_min_mk)
            ? `−${Math.abs(row.t21_min_mk).toFixed(0)} mK`
            : '—';
          return `
            <tr class="reion-bench-click ${isCurrent ? 'reion-row-highlight' : ''}" data-pick-preset="${escapeHtml(String(row.preset_id ?? ''))}" data-cursor="pointer" tabindex="0" role="button" aria-pressed="${isCurrent}">
              <td><strong>${formatPresetNameHtml(String(row.preset_name ?? ''))}</strong></td>
              <td class="mono">${uvlfTag}</td>
              <td class="mono">${safeFixed(row.f_esc, 3)}</td>
              <td class="mono">${safeFixed(row.log10_xi_ion, 2)}</td>
              <td class="mono">${safeFixed(row.sigma_uv, 2)}</td>
              <td class="mono">${safeFixed(row.f_x, 2)}</td>
              <td class="mono"><strong>${safeFixed(row.z_50, 2)}</strong></td>
              <td class="mono">${safeFixed(row.delta_z, 2)}</td>
              <td class="mono">${safeFixed(row.tau_e, 4)}</td>
              <td class="mono ${sigClass}"><strong>${safeSignedFixed(row.tau_planck_sigma, 2)}σ</strong></td>
              <td class="mono">${t21Label}</td>
              <td class="mono">${safeFixed(row.chi2_total, 1)}</td>
            </tr>
          `;
        })
        .join('');

      this.presetTableBodyEl.querySelectorAll<HTMLTableRowElement>('[data-pick-preset]').forEach((tr) => {
        const activate = () => {
          if (this.destroyed) return;
          const pid = tr.dataset.pickPreset as ReionizationPresetId | undefined;
          if (!pid || !Object.hasOwn(PRESET_DEFAULTS, pid)) return;
          this.applyPresetDefaults(pid);
          this.scheduleFetch(true);
        };
        tr.addEventListener('click', activate);
        tr.addEventListener('keydown', (e: KeyboardEvent) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            activate();
          }
        });
      });
    }

    if (bm) {
      const historyPts = (Array.isArray(d.history) ? d.history : []).filter(
        (p) => p && Number.isFinite(p.z) && Number.isFinite(p.x_hi),
      );
      const interpXhi = (zq: number): number => {
        if (!Number.isFinite(zq) || !historyPts.length) return Number.NaN;
        if (zq <= historyPts[0].z) return historyPts[0].x_hi;
        if (zq >= historyPts[historyPts.length - 1].z) return historyPts[historyPts.length - 1].x_hi;
        for (let i = 0; i < historyPts.length - 1; i++) {
          if (zq >= historyPts[i].z && zq <= historyPts[i + 1].z) {
            const f = (zq - historyPts[i].z) / Math.max(1e-9, historyPts[i + 1].z - historyPts[i].z);
            return historyPts[i].x_hi + f * (historyPts[i + 1].x_hi - historyPts[i].x_hi);
          }
        }
        return historyPts[0].x_hi;
      };

      const xhiRows = Array.isArray(bm.xhi_constraints) ? bm.xhi_constraints : [];
      if (this.xhiTableBodyEl) {
        this.xhiTableBodyEl.innerHTML = xhiRows
          .map((c) => {
            if (!c || typeof c !== 'object') return '';
            const obsStr = c.is_upper_limit
              ? `&lt; ${safeFixed(c.x_hi, 2)}`
              : c.is_lower_limit
                ? `&gt; ${safeFixed(c.x_hi, 2)}`
                : `${safeFixed(c.x_hi, 2)} (+${safeFixed(c.err_hi, 2)}/−${safeFixed(c.err_lo, 2)})`;
            const pred = interpXhi(c.z);
            return `
              <tr>
                <td class="mono"><strong>${safeFixed(c.z, 2)}</strong></td>
                <td>${formatProbeHtml(String(c.probe ?? ''))}</td>
                <td class="mono">${obsStr}</td>
                <td class="mono"><strong>${safeFixed(pred, 3)}</strong></td>
                <td>${escapeHtml(String(c.reference ?? ''))}</td>
              </tr>
            `;
          })
          .join('');
      }

      const radioRows = Array.isArray(bm.radio_experiments) ? bm.radio_experiments : [];
      if (this.radioTableBodyEl) {
        this.radioTableBodyEl.innerHTML = radioRows
          .map((exp) => {
            if (!exp || typeof exp !== 'object') return '';
            return `
              <tr>
                <td><strong>${escapeHtml(String(exp.name ?? ''))}</strong></td>
                <td class="mono">${safeFixed(exp.nu_min_mhz, 0)}–${safeFixed(exp.nu_max_mhz, 0)}</td>
                <td class="mono"><strong>${safeFixed(exp.noise_rms_mk, 0)} mK</strong></td>
                <td>${escapeHtml(String(exp.status ?? ''))}</td>
                <td>${escapeHtml(String(exp.reference ?? ''))}</td>
              </tr>
            `;
          })
          .join('');
      }
    } else {
      const msg = 'Observational benchmarks unavailable';
      if (this.xhiTableBodyEl) this.xhiTableBodyEl.innerHTML = `<tr><td colspan="5">${msg}</td></tr>`;
      if (this.radioTableBodyEl) this.radioTableBodyEl.innerHTML = `<tr><td colspan="5">${msg}</td></tr>`;
    }
  }

  private redrawActiveTab(): void {
    if (this.destroyed || !this.data) return;
    if (this.activeTab === 'history') {
      this.drawXhiPlot();
      this.drawBudgetPlot();
      this.drawTauPlot();
    } else if (this.activeTab === 'uvlf') {
      this.drawUvlfPlot();
      this.drawRhoUvPlot();
    } else if (this.activeTab === 'signal21') {
      this.drawSignal21Plot();
      this.drawThermalPlot();
    }
  }

  // -------------------------------------------------------------------------
  // Tab 1 Left: x_HI(z) vs. Observational Constraints
  // -------------------------------------------------------------------------
  private drawXhiPlot(): void {
    const d = this.data;
    if (!d) return;
    const setup = setupHiDpiCanvas(this.xhiCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const t = getPlotTheme();

    ctx.fillStyle = t.panelBg;
    ctx.fillRect(0, 0, w, h);

    const padL = 56;
    const padR = 20;
    const padT = 26;
    const padB = 42;
    const pw = Math.max(80, w - padL - padR);
    const ph = Math.max(80, h - padT - padB);

    const zMin = 4.5;
    const zMax = 15.5;
    const xOf = (z: number) => padL + ((z - zMin) / (zMax - zMin)) * pw;
    const yOf = (xhi: number) => padT + (1.0 - xhi) * ph;

    // Grid
    ctx.strokeStyle = t.grid;
    ctx.lineWidth = 1;
    for (let z = 5; z <= 15; z += 1) {
      const gx = xOf(z);
      ctx.beginPath();
      ctx.moveTo(gx, padT);
      ctx.lineTo(gx, padT + ph);
      ctx.stroke();
    }
    for (let v = 0; v <= 1.001; v += 0.2) {
      const gy = yOf(v);
      ctx.beginPath();
      ctx.moveTo(padL, gy);
      ctx.lineTo(padL + pw, gy);
      ctx.stroke();
    }

    // Shaded z_75..z_25 transition band (50% central reionization phase)
    if (Number.isFinite(d.z_75) && Number.isFinite(d.z_25)) {
      const xLate = xOf(Math.max(zMin, Math.min(zMax, d.z_75)));
      const xEarly = xOf(Math.max(zMin, Math.min(zMax, d.z_25)));
      ctx.fillStyle = t.isLight ? 'rgba(3, 105, 161, 0.11)' : 'rgba(56, 189, 248, 0.12)';
      ctx.fillRect(Math.min(xLate, xEarly), padT, Math.abs(xEarly - xLate), ph);
    }

    // Midpoint z_50 vertical dashed line
    if (Number.isFinite(d.z_50)) {
      const x50 = xOf(Math.max(zMin, Math.min(zMax, d.z_50)));
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = t.accent;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(x50, padT);
      ctx.lineTo(x50, padT + ph);
      ctx.stroke();
      ctx.restore();

      drawMathText(ctx, `z_50 = ${d.z_50.toFixed(2)}`, Math.min(x50 + 6, padL + pw - 74), padT + 14, {
        font: `600 11px ${UI_SANS}`,
        color: t.accent,
        align: 'left',
      });
    }

    // Model curve x_HI(z)
    const historyPts = Array.isArray(d.history) ? d.history : [];
    ctx.beginPath();
    let started = false;
    for (const pt of historyPts) {
      if (!pt || !Number.isFinite(pt.z) || !Number.isFinite(pt.x_hi)) continue;
      if (pt.z < zMin - 0.1 || pt.z > zMax + 0.1) continue;
      const px = xOf(Math.max(zMin, Math.min(zMax, pt.z)));
      const py = yOf(Math.max(0, Math.min(1, pt.x_hi)));
      if (!started) {
        ctx.moveTo(px, py);
        started = true;
      } else {
        ctx.lineTo(px, py);
      }
    }
    ctx.strokeStyle = t.cyan;
    ctx.lineWidth = 2.6;
    ctx.stroke();

    // Observational constraints
    const xhiConstraints = Array.isArray(this.benchmarks?.xhi_constraints) ? this.benchmarks.xhi_constraints : [];
    if (this.showObsData && xhiConstraints.length > 0) {
      for (const c of xhiConstraints) {
        if (!c || !Number.isFinite(c.z) || !Number.isFinite(c.x_hi)) continue;
        if (c.z < zMin || c.z > zMax) continue;
        const px = xOf(c.z);
        const py = yOf(Math.max(0, Math.min(1, c.x_hi)));
        const ref = typeof c.reference === 'string' ? c.reference : '';
        const probe = typeof c.probe === 'string' ? c.probe : '';
        const isJwst = ref.includes('Umeda');
        const isQso = probe.includes('QSO');
        const isDark = probe.includes('Dark') || probe.includes('Forest');
        const color = isJwst ? t.rose : isQso ? t.amber : isDark ? t.emerald : t.violet;

        ctx.strokeStyle = color;
        ctx.fillStyle = color;
        ctx.lineWidth = 1.5;

        if (c.is_upper_limit) {
          // Horizontal cap + downward arrow
          ctx.beginPath();
          ctx.moveTo(px - 5, py);
          ctx.lineTo(px + 5, py);
          ctx.moveTo(px, py);
          ctx.lineTo(px, Math.min(padT + ph - 3, py + 14));
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(px - 3.5, Math.min(padT + ph - 6, py + 10));
          ctx.lineTo(px + 3.5, Math.min(padT + ph - 6, py + 10));
          ctx.lineTo(px, Math.min(padT + ph - 2, py + 15));
          ctx.closePath();
          ctx.fill();
        } else if (c.is_lower_limit) {
          ctx.beginPath();
          ctx.moveTo(px - 5, py);
          ctx.lineTo(px + 5, py);
          ctx.moveTo(px, py);
          ctx.lineTo(px, Math.max(padT + 3, py - 14));
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(px - 3.5, Math.max(padT + 6, py - 10));
          ctx.lineTo(px + 3.5, Math.max(padT + 6, py - 10));
          ctx.lineTo(px, Math.max(padT + 2, py - 15));
          ctx.closePath();
          ctx.fill();
        } else {
          const errHi = Number.isFinite(c.err_hi) ? Math.max(0, c.err_hi) : 0;
          const errLo = Number.isFinite(c.err_lo) ? Math.max(0, c.err_lo) : 0;
          const yHi = yOf(Math.min(1.0, Math.max(0, c.x_hi + errHi)));
          const yLo = yOf(Math.min(1.0, Math.max(0, c.x_hi - errLo)));
          ctx.beginPath();
          ctx.moveTo(px, yHi);
          ctx.lineTo(px, yLo);
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(px, py, 4.2, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = t.panelBg;
          ctx.lineWidth = 1;
          ctx.stroke();
        }
      }
    }

    // Axes & ticks
    ctx.strokeStyle = t.border;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(padL, padT, pw, ph);

    ctx.fillStyle = t.textMuted;
    ctx.font = `500 10.5px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let z = 5; z <= 15; z += 2) {
      ctx.fillText(String(z), xOf(z), padT + ph + 6);
    }
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let v = 0; v <= 1.001; v += 0.2) {
      ctx.fillText(v.toFixed(1), padL - 7, yOf(v));
    }

    drawMathText(ctx, 'Redshift z', padL + pw / 2, h - 10, {
      font: `600 11.5px ${UI_SANS}`,
      color: t.textSec,
      align: 'center',
    });
    ctx.save();
    ctx.translate(15, padT + ph / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Volume-Averaged Neutral Fraction x_HI(z)', 0, 0, {
      font: `600 11.5px ${UI_SANS}`,
      color: t.textSec,
      align: 'center',
    });
    ctx.restore();

    // Compact legend in bottom-right corner
    const legItems = [
      { label: 'Model x_HI(z)', color: t.cyan, kind: 'line' as const },
      { label: 'JWST Damping Wing (Umeda+24)', color: t.rose, kind: 'dot' as const },
      { label: 'QSO Damping Wing (Greig+17/22)', color: t.amber, kind: 'dot' as const },
      { label: 'Lyα EW / LAE (Mason+18/19)', color: t.violet, kind: 'dot' as const },
      { label: 'Dark Pixels / XQR-30 (McGreer+15)', color: t.emerald, kind: 'dot' as const },
    ];
    const legW = 202;
    const legH = 14 + legItems.length * 16;
    const legX = padL + pw - legW - 8;
    const legY = padT + ph - legH - 8;
    ctx.fillStyle = t.isLight ? 'rgba(255,255,255,0.92)' : 'rgba(13,16,23,0.88)';
    ctx.fillRect(legX, legY, legW, legH);
    ctx.strokeStyle = t.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(legX, legY, legW, legH);
    legItems.forEach((it, idx) => {
      const ly = legY + 13 + idx * 16;
      ctx.strokeStyle = it.color;
      ctx.fillStyle = it.color;
      if (it.kind === 'line') {
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.moveTo(legX + 8, ly);
        ctx.lineTo(legX + 22, ly);
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.arc(legX + 15, ly, 3.5, 0, Math.PI * 2);
        ctx.fill();
      }
      drawMathText(ctx, it.label, legX + 28, ly, {
        font: `500 10px ${UI_SANS}`,
        color: t.textSec,
        align: 'left',
        baseline: 'middle',
      });
    });
  }

  // -------------------------------------------------------------------------
  // Tab 1 Top-Right: Ionizing Emissivity vs. Recombination Rate
  // -------------------------------------------------------------------------
  private drawBudgetPlot(): void {
    const d = this.data;
    if (!d) return;
    const setup = setupHiDpiCanvas(this.budgetCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const t = getPlotTheme();

    ctx.fillStyle = t.panelBg;
    ctx.fillRect(0, 0, w, h);

    const padL = 54;
    const padR = 16;
    const padT = 18;
    const padB = 34;
    const pw = Math.max(80, w - padL - padR);
    const ph = Math.max(60, h - padT - padB);

    const zMin = 4.5;
    const zMax = 15.5;
    const yMin = 48.0;
    const yMax = 52.0;
    const xOf = (z: number) => padL + ((z - zMin) / (zMax - zMin)) * pw;
    const yOf = (val: number) => padT + ((yMax - val) / (yMax - yMin)) * ph;

    ctx.strokeStyle = t.grid;
    ctx.lineWidth = 1;
    for (let z = 6; z <= 14; z += 2) {
      ctx.beginPath();
      ctx.moveTo(xOf(z), padT);
      ctx.lineTo(xOf(z), padT + ph);
      ctx.stroke();
    }
    for (let y = 48; y <= 52; y += 1) {
      ctx.beginPath();
      ctx.moveTo(padL, yOf(y));
      ctx.lineTo(padL + pw, yOf(y));
      ctx.stroke();
    }

    const historyPts = Array.isArray(d.history) ? d.history : [];
    const drawSeries = (getter: (p: ReionizationHistoryPoint) => number, color: string, dash: number[]) => {
      ctx.save();
      ctx.setLineDash(dash);
      ctx.beginPath();
      let started = false;
      for (const pt of historyPts) {
        if (!pt || !Number.isFinite(pt.z) || pt.z < zMin || pt.z > zMax) continue;
        const raw = getter(pt);
        if (!Number.isFinite(raw)) continue;
        const val = Math.max(yMin, Math.min(yMax, raw));
        const px = xOf(pt.z);
        const py = yOf(val);
        if (!started) {
          ctx.moveTo(px, py);
          started = true;
        } else {
          ctx.lineTo(px, py);
        }
      }
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.2;
      ctx.stroke();
      ctx.restore();
    };

    drawSeries((p) => p.log10_n_dot_ion, t.emerald, []);
    drawSeries((p) => p.log10_n_dot_rec, t.rose, [5, 4]);

    ctx.strokeStyle = t.border;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(padL, padT, pw, ph);

    ctx.fillStyle = t.textMuted;
    ctx.font = `500 10px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let z = 6; z <= 14; z += 2) {
      ctx.fillText(String(z), xOf(z), padT + ph + 4);
    }
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let y = 48; y <= 52; y += 1) {
      ctx.fillText(String(y), padL - 6, yOf(y));
    }

    drawMathText(ctx, 'Redshift z', padL + pw / 2, h - 8, {
      font: `600 10.5px ${UI_SANS}`,
      color: t.textSec,
      align: 'center',
    });
    ctx.save();
    ctx.translate(14, padT + ph / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'log_10 ṅ (s^-1 Mpc^-3)', 0, 0, {
      font: `600 10.5px ${UI_SANS}`,
      color: t.textSec,
      align: 'center',
    });
    ctx.restore();

    // Compact legend top-right
    const lx = padL + pw - 165;
    const ly = padT + 7;
    ctx.fillStyle = t.isLight ? 'rgba(255,255,255,0.9)' : 'rgba(13,16,23,0.85)';
    ctx.fillRect(lx, ly, 158, 36);
    ctx.strokeStyle = t.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(lx, ly, 158, 36);
    ctx.strokeStyle = t.emerald;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(lx + 7, ly + 11);
    ctx.lineTo(lx + 21, ly + 11);
    ctx.stroke();
    drawMathText(ctx, 'Ionizing ṅ_ion(z)', lx + 26, ly + 11, {
      font: `500 10px ${UI_SANS}`,
      color: t.textSec,
      align: 'left',
      baseline: 'middle',
    });
    ctx.save();
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = t.rose;
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    ctx.moveTo(lx + 7, ly + 25);
    ctx.lineTo(lx + 21, ly + 25);
    ctx.stroke();
    ctx.restore();
    drawMathText(ctx, 'Recomb. ⟨n_H⟩ / t_rec', lx + 26, ly + 25, {
      font: `500 10px ${UI_SANS}`,
      color: t.textSec,
      align: 'left',
      baseline: 'middle',
    });
  }

  // -------------------------------------------------------------------------
  // Tab 1 Bottom-Right: Cumulative CMB Optical Depth tau_e(<z) vs Planck18
  // -------------------------------------------------------------------------
  private drawTauPlot(): void {
    const d = this.data;
    if (!d) return;
    const setup = setupHiDpiCanvas(this.tauCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const t = getPlotTheme();

    ctx.fillStyle = t.panelBg;
    ctx.fillRect(0, 0, w, h);

    const padL = 54;
    const padR = 16;
    const padT = 18;
    const padB = 34;
    const pw = Math.max(80, w - padL - padR);
    const ph = Math.max(60, h - padT - padB);

    const zMin = 4.0;
    const zMax = 16.0;
    const yMin = 0.015;
    const tauE = Number.isFinite(d.tau_e) ? d.tau_e : Number.NaN;
    const yMax = Math.min(1.0, Math.max(0.085, Number.isFinite(tauE) ? tauE + 0.014 : 0.085));
    const xOf = (z: number) => padL + ((z - zMin) / (zMax - zMin)) * pw;
    const yOf = (v: number) => padT + ((yMax - v) / (yMax - yMin)) * ph;

    // Planck 2018 1-sigma and 2-sigma shaded bands
    const pMean = Number.isFinite(d.planck18_tau_e) ? d.planck18_tau_e : 0.054;
    const pErr = Number.isFinite(d.planck18_tau_e_err) && d.planck18_tau_e_err >= 0 ? d.planck18_tau_e_err : 0.007;
    const clampY = (v: number) => Math.max(yMin, Math.min(yMax, v));
    ctx.fillStyle = t.isLight ? 'rgba(180, 83, 9, 0.08)' : 'rgba(234, 179, 8, 0.09)';
    const y2Hi = yOf(clampY(pMean + 2 * pErr));
    const y2Lo = yOf(clampY(pMean - 2 * pErr));
    if (y2Lo > y2Hi) {
      ctx.fillRect(padL, y2Hi, pw, y2Lo - y2Hi);
    }

    ctx.fillStyle = t.isLight ? 'rgba(180, 83, 9, 0.16)' : 'rgba(234, 179, 8, 0.18)';
    const y1Hi = yOf(clampY(pMean + pErr));
    const y1Lo = yOf(clampY(pMean - pErr));
    if (y1Lo > y1Hi) {
      ctx.fillRect(padL, y1Hi, pw, y1Lo - y1Hi);
    }

    if (pMean >= yMin && pMean <= yMax) {
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = t.accent;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(padL, yOf(pMean));
      ctx.lineTo(padL + pw, yOf(pMean));
      ctx.stroke();
      ctx.restore();
    }

    // Grid
    ctx.strokeStyle = t.grid;
    ctx.lineWidth = 1;
    for (let z = 6; z <= 14; z += 2) {
      ctx.beginPath();
      ctx.moveTo(xOf(z), padT);
      ctx.lineTo(xOf(z), padT + ph);
      ctx.stroke();
    }

    // Cumulative tau_e curve
    const historyPts = Array.isArray(d.history) ? d.history : [];
    ctx.beginPath();
    let started = false;
    for (const pt of historyPts) {
      if (!pt || !Number.isFinite(pt.z) || !Number.isFinite(pt.tau_e_cumulative)) continue;
      if (pt.z < zMin || pt.z > zMax) continue;
      const px = xOf(pt.z);
      const py = yOf(Math.max(yMin, Math.min(yMax, pt.tau_e_cumulative)));
      if (!started) {
        ctx.moveTo(px, py);
        started = true;
      } else {
        ctx.lineTo(px, py);
      }
    }
    ctx.strokeStyle = t.cyan;
    ctx.lineWidth = 2.4;
    ctx.stroke();

    // Labels
    drawMathText(ctx, 'Planck 2018 (1σ / 2σ)', padL + 8, Math.min(padT + ph - 10, y1Hi + 10), {
      font: `600 10px ${UI_SANS}`,
      color: t.accent,
      align: 'left',
    });
    if (Number.isFinite(tauE)) {
      drawMathText(ctx, `Model τ_e = ${tauE.toFixed(4)}`, padL + pw - 8, yOf(Math.max(yMin, Math.min(yMax, tauE))) - 8, {
        font: `600 10.5px ${UI_SANS}`,
        color: t.cyan,
        align: 'right',
      });
    }

    ctx.strokeStyle = t.border;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(padL, padT, pw, ph);

    ctx.fillStyle = t.textMuted;
    ctx.font = `500 10px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let z = 4; z <= 16; z += 2) {
      ctx.fillText(String(z), xOf(z), padT + ph + 4);
    }
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    const ySpan = yMax - yMin;
    const yStep = ySpan > 0.6 ? 0.2 : ySpan > 0.3 ? 0.1 : ySpan > 0.12 ? 0.05 : 0.02;
    const firstTick = Math.ceil((yMin - 1e-9) / yStep) * yStep;
    for (let y = firstTick; y <= yMax + 1e-9; y += yStep) {
      if (y < yMin - 1e-9) continue;
      ctx.fillText(y.toFixed(2), padL - 6, yOf(y));
    }

    drawMathText(ctx, 'Redshift z', padL + pw / 2, h - 8, {
      font: `600 10.5px ${UI_SANS}`,
      color: t.textSec,
      align: 'center',
    });
    ctx.save();
    ctx.translate(14, padT + ph / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Optical Depth τ_e(< z)', 0, 0, {
      font: `600 10.5px ${UI_SANS}`,
      color: t.textSec,
      align: 'center',
    });
    ctx.restore();
  }

  // -------------------------------------------------------------------------
  // Tab 2 Left: JWST High-z UV Luminosity Function
  // -------------------------------------------------------------------------
  private drawUvlfPlot(): void {
    const d = this.data;
    if (!d) return;
    const setup = setupHiDpiCanvas(this.uvlfCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const t = getPlotTheme();

    ctx.fillStyle = t.panelBg;
    ctx.fillRect(0, 0, w, h);

    const padL = 56;
    const padR = 18;
    const padT = 24;
    const padB = 42;
    const pw = Math.max(80, w - padL - padR);
    const ph = Math.max(80, h - padT - padB);

    const mMin = -23.0;
    const mMax = -14.5;
    const yMin = -7.2;
    const yMax = -0.8;
    const xOf = (m: number) => padL + ((m - mMin) / (mMax - mMin)) * pw;
    const yOf = (lp: number) => padT + ((yMax - lp) / (yMax - yMin)) * ph;

    // Grid
    ctx.strokeStyle = t.grid;
    ctx.lineWidth = 1;
    for (let m = -22; m <= -15; m += 1) {
      ctx.beginPath();
      ctx.moveTo(xOf(m), padT);
      ctx.lineTo(xOf(m), padT + ph);
      ctx.stroke();
    }
    for (let y = -7; y <= -1; y += 1) {
      ctx.beginPath();
      ctx.moveTo(padL, yOf(y));
      ctx.lineTo(padL + pw, yOf(y));
      ctx.stroke();
    }

    const zColors: Record<number, string> = {
      6: t.cyan,
      8: t.emerald,
      10: t.amber,
      12: t.rose,
    };

    // Draw z = 6, 8, 10, 12 curves
    const uvlfSlices = Array.isArray(d.uvlf_slices) ? d.uvlf_slices : [];
    const hasBurst = Number.isFinite(d.sigma_uv) && d.sigma_uv > 0.05;
    for (const sl of uvlfSlices) {
      if (!sl || !Number.isFinite(sl.z) || !Array.isArray(sl.points)) continue;
      const zKey = Math.round(sl.z);
      const col = zColors[zKey];
      if (!col) continue;

      // Dashed smooth baseline (sigma_UV = 0)
      if (this.showSmoothBaseline && hasBurst) {
        ctx.save();
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        let started = false;
        for (const pt of sl.points) {
          if (!pt || !Number.isFinite(pt.m_uv) || !Number.isFinite(pt.log10_phi_no_burst)) continue;
          if (pt.m_uv < mMin || pt.m_uv > mMax) continue;
          if (pt.log10_phi_no_burst < yMin - 0.5) continue;
          const px = xOf(pt.m_uv);
          const py = yOf(Math.max(yMin, Math.min(yMax, pt.log10_phi_no_burst)));
          if (!started) {
            ctx.moveTo(px, py);
            started = true;
          } else {
            ctx.lineTo(px, py);
          }
        }
        ctx.strokeStyle = col;
        ctx.globalAlpha = 0.45;
        ctx.lineWidth = 1.4;
        ctx.stroke();
        ctx.restore();
      }

      // Solid bursty + dust observed UVLF curve
      ctx.beginPath();
      let started = false;
      for (const pt of sl.points) {
        if (!pt || !Number.isFinite(pt.m_uv) || !Number.isFinite(pt.log10_phi_observed)) continue;
        if (pt.m_uv < mMin || pt.m_uv > mMax) continue;
        if (pt.log10_phi_observed < yMin - 0.5) continue;
        const px = xOf(pt.m_uv);
        const py = yOf(Math.max(yMin, Math.min(yMax, pt.log10_phi_observed)));
        if (!started) {
          ctx.moveTo(px, py);
          started = true;
        } else {
          ctx.lineTo(px, py);
        }
      }
      ctx.strokeStyle = col;
      ctx.lineWidth = 2.3;
      ctx.stroke();
    }

    // Observational HST/JWST data points
    const uvlfObs = Array.isArray(this.benchmarks?.uvlf_points) ? this.benchmarks.uvlf_points : [];
    if (this.showObsData && uvlfObs.length > 0) {
      for (const pt of uvlfObs) {
        if (!pt || !Number.isFinite(pt.z) || !Number.isFinite(pt.m_uv) || !Number.isFinite(pt.log10_phi)) continue;
        const col = zColors[Math.round(pt.z)];
        if (!col || pt.m_uv < mMin || pt.m_uv > mMax) continue;
        const px = xOf(pt.m_uv);
        const py = yOf(Math.max(yMin, Math.min(yMax, pt.log10_phi)));
        const errHi = Number.isFinite(pt.err_hi) ? Math.max(0, pt.err_hi) : 0;
        const errLo = Number.isFinite(pt.err_lo) ? Math.max(0, pt.err_lo) : 0;
        const yHi = yOf(Math.max(yMin, Math.min(yMax, pt.log10_phi + errHi)));
        const yLo = yOf(Math.max(yMin, Math.min(yMax, pt.log10_phi - errLo)));

        ctx.strokeStyle = col;
        ctx.fillStyle = col;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(px, yHi);
        ctx.lineTo(px, yLo);
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(px, py, 3.8, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = t.panelBg;
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }

    ctx.strokeStyle = t.border;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(padL, padT, pw, ph);

    ctx.fillStyle = t.textMuted;
    ctx.font = `500 10.5px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let m = -22; m <= -15; m += 1) {
      ctx.fillText(`−${Math.abs(m)}`, xOf(m), padT + ph + 6);
    }
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let y = -7; y <= -1; y += 1) {
      ctx.fillText(`−${Math.abs(y)}`, padL - 7, yOf(y));
    }

    drawMathText(ctx, 'Rest-Frame UV Absolute Magnitude M_UV (AB mag)', padL + pw / 2, h - 10, {
      font: `600 11.5px ${UI_SANS}`,
      color: t.textSec,
      align: 'center',
    });
    ctx.save();
    ctx.translate(15, padT + ph / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'log_10 Φ(M_UV) (Mpc^-3 mag^-1)', 0, 0, {
      font: `600 11.5px ${UI_SANS}`,
      color: t.textSec,
      align: 'center',
    });
    ctx.restore();

    // Legend top-left
    const legItems = [
      { label: 'z = 6 (HST Bouwens+21)', color: t.cyan },
      { label: 'z = 8 (HST + Donnan+24)', color: t.emerald },
      { label: 'z = 10 (JWST CEERS / JADES)', color: t.amber },
      { label: 'z = 12 (JWST JADES / GLASS)', color: t.rose },
    ];
    const lx = padL + 8;
    const ly = padT + 8;
    const lw = 186;
    const lh = 14 + legItems.length * 16 + (this.showSmoothBaseline ? 14 : 0);
    ctx.fillStyle = t.isLight ? 'rgba(255,255,255,0.92)' : 'rgba(13,16,23,0.88)';
    ctx.fillRect(lx, ly, lw, lh);
    ctx.strokeStyle = t.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(lx, ly, lw, lh);
    legItems.forEach((it, i) => {
      const y = ly + 13 + i * 16;
      ctx.strokeStyle = it.color;
      ctx.lineWidth = 2.3;
      ctx.beginPath();
      ctx.moveTo(lx + 8, y);
      ctx.lineTo(lx + 22, y);
      ctx.stroke();
      drawMathText(ctx, it.label, lx + 28, y, {
        font: `500 10px ${UI_SANS}`,
        color: t.textSec,
        align: 'left',
        baseline: 'middle',
      });
    });
    if (this.showSmoothBaseline) {
      drawMathText(ctx, 'Dashed: Smooth SFH (σ_UV = 0)', lx + 10, ly + lh - 10, {
        font: `500 9.5px ${UI_SANS}`,
        color: t.textMuted,
        align: 'left',
        baseline: 'middle',
      });
    }
  }

  // -------------------------------------------------------------------------
  // Tab 2 Right: Cosmic UV Luminosity Density & SFRD(z)
  // -------------------------------------------------------------------------
  private drawRhoUvPlot(): void {
    const d = this.data;
    if (!d) return;
    const setup = setupHiDpiCanvas(this.rhoUvCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const t = getPlotTheme();

    ctx.fillStyle = t.panelBg;
    ctx.fillRect(0, 0, w, h);

    const padL = 56;
    const padR = 54;
    const padT = 24;
    const padB = 42;
    const pw = Math.max(80, w - padL - padR);
    const ph = Math.max(80, h - padT - padB);

    const zMin = 5.0;
    const zMax = 16.0;
    const yMin = 23.0;
    const yMax = 27.0;
    // log10(SFRD) = log10(rho_UV) + log10(1.15e-28) = log10(rho_UV) - 27.939
    const logKappa = Math.log10(1.15e-28);
    const xOf = (z: number) => padL + ((z - zMin) / (zMax - zMin)) * pw;
    const yOf = (lr: number) => padT + ((yMax - lr) / (yMax - yMin)) * ph;

    ctx.strokeStyle = t.grid;
    ctx.lineWidth = 1;
    for (let z = 6; z <= 16; z += 2) {
      ctx.beginPath();
      ctx.moveTo(xOf(z), padT);
      ctx.lineTo(xOf(z), padT + ph);
      ctx.stroke();
    }
    for (let y = 23; y <= 27; y += 1) {
      ctx.beginPath();
      ctx.moveTo(padL, yOf(y));
      ctx.lineTo(padL + pw, yOf(y));
      ctx.stroke();
    }

    // Vertical z_50 marker
    if (Number.isFinite(d.z_50)) {
      const x50 = xOf(Math.max(zMin, Math.min(zMax, d.z_50)));
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = t.accent;
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.moveTo(x50, padT);
      ctx.lineTo(x50, padT + ph);
      ctx.stroke();
      ctx.restore();
      drawMathText(ctx, `z_50 = ${d.z_50.toFixed(2)}`, Math.min(x50 + 6, padL + pw - 74), padT + 14, {
        font: `600 10.5px ${UI_SANS}`,
        color: t.accent,
        align: 'left',
      });
    }

    // Shaded area under rho_UV(z)
    const historyPts = Array.isArray(d.history) ? d.history : [];
    ctx.beginPath();
    let started = false;
    let lastX = padL;
    for (const pt of historyPts) {
      if (!pt || !Number.isFinite(pt.z) || !Number.isFinite(pt.log10_rho_uv)) continue;
      if (pt.z < zMin || pt.z > zMax) continue;
      const px = xOf(pt.z);
      const py = yOf(Math.max(yMin, Math.min(yMax, pt.log10_rho_uv)));
      if (!started) {
        ctx.moveTo(px, padT + ph);
        ctx.lineTo(px, py);
        started = true;
      } else {
        ctx.lineTo(px, py);
      }
      lastX = px;
    }
    if (started) {
      ctx.lineTo(lastX, padT + ph);
      ctx.closePath();
      ctx.fillStyle = t.isLight ? 'rgba(109, 40, 217, 0.09)' : 'rgba(167, 139, 250, 0.12)';
      ctx.fill();
    }

    // Curve
    ctx.beginPath();
    started = false;
    for (const pt of historyPts) {
      if (!pt || !Number.isFinite(pt.z) || !Number.isFinite(pt.log10_rho_uv)) continue;
      if (pt.z < zMin || pt.z > zMax) continue;
      const px = xOf(pt.z);
      const py = yOf(Math.max(yMin, Math.min(yMax, pt.log10_rho_uv)));
      if (!started) {
        ctx.moveTo(px, py);
        started = true;
      } else {
        ctx.lineTo(px, py);
      }
    }
    ctx.strokeStyle = t.violet;
    ctx.lineWidth = 2.6;
    ctx.stroke();

    // Highlight UVLF slices (z=6,8,10,12,14) as markers
    const uvlfSlices = Array.isArray(d.uvlf_slices) ? d.uvlf_slices : [];
    for (const sl of uvlfSlices) {
      if (!sl || !Number.isFinite(sl.z) || !Number.isFinite(sl.log10_rho_uv)) continue;
      if (sl.z < zMin || sl.z > zMax) continue;
      const px = xOf(sl.z);
      const py = yOf(Math.max(yMin, Math.min(yMax, sl.log10_rho_uv)));
      ctx.fillStyle = t.violet;
      ctx.beginPath();
      ctx.arc(px, py, 4.0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = t.panelBg;
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }

    ctx.strokeStyle = t.border;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(padL, padT, pw, ph);

    ctx.fillStyle = t.textMuted;
    ctx.font = `500 10.5px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let z = 6; z <= 16; z += 2) {
      ctx.fillText(String(z), xOf(z), padT + ph + 6);
    }
    // Left y-axis: log10 rho_UV
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let y = 23; y <= 27; y += 1) {
      ctx.fillText(String(y), padL - 7, yOf(y));
    }
    // Right y-axis: log10 SFRD
    ctx.textAlign = 'left';
    for (let y = 23; y <= 27; y += 1) {
      const sfrdLog = y + logKappa;
      ctx.fillText(`−${Math.abs(sfrdLog).toFixed(1)}`, padL + pw + 7, yOf(y));
    }

    drawMathText(ctx, 'Redshift z', padL + pw / 2, h - 10, {
      font: `600 11.5px ${UI_SANS}`,
      color: t.textSec,
      align: 'center',
    });
    ctx.save();
    ctx.translate(15, padT + ph / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'log_10 ρ_UV (erg s^-1 Hz^-1 Mpc^-3)', 0, 0, {
      font: `600 11px ${UI_SANS}`,
      color: t.textSec,
      align: 'center',
    });
    ctx.restore();
    ctx.save();
    ctx.translate(w - 14, padT + ph / 2);
    ctx.rotate(Math.PI / 2);
    drawMathText(ctx, 'log_10 SFRD (M_⊙ yr^-1 Mpc^-3)', 0, 0, {
      font: `600 11px ${UI_SANS}`,
      color: t.textSec,
      align: 'center',
    });
    ctx.restore();
  }

  // -------------------------------------------------------------------------
  // Tab 3 Left: 21 cm Global Signal delta T_b(nu) (40 - 220 MHz)
  // -------------------------------------------------------------------------
  private drawSignal21Plot(): void {
    const d = this.data;
    if (!d) return;
    const setup = setupHiDpiCanvas(this.signal21Canvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const t = getPlotTheme();

    ctx.fillStyle = t.panelBg;
    ctx.fillRect(0, 0, w, h);

    const padL = 56;
    const padR = 18;
    const padT = 34;
    const padB = 42;
    const pw = Math.max(80, w - padL - padR);
    const ph = Math.max(80, h - padT - padB);

    const nuMin = 40.0;
    const nuMax = 220.0;
    const t21Min = Number.isFinite(d.t21_min_mk) ? d.t21_min_mk : -180;
    const t21Peak = Number.isFinite(d.t21_peak_emission_mk) ? d.t21_peak_emission_mk : 20;
    const yMin = Math.max(-2000, Math.min(-210, Math.floor((t21Min - 25) / 25) * 25));
    const yMax = Math.min(2000, Math.max(40, Math.ceil((t21Peak + 20) / 20) * 20));
    const xOf = (nu: number) => padL + ((nu - nuMin) / (nuMax - nuMin)) * pw;
    const yOf = (tb: number) => padT + ((yMax - tb) / (yMax - yMin)) * ph;

    // Grid
    ctx.strokeStyle = t.grid;
    ctx.lineWidth = 1;
    for (let nu = 60; nu <= 200; nu += 20) {
      ctx.beginPath();
      ctx.moveTo(xOf(nu), padT);
      ctx.lineTo(xOf(nu), padT + ph);
      ctx.stroke();
    }
    const ySpan = yMax - yMin;
    const yStep = Math.max(25, ySpan > 600 ? 100 : yMin < -240 ? 50 : 40);
    for (let y = Math.ceil(yMin / yStep) * yStep; y <= yMax; y += yStep) {
      ctx.beginPath();
      ctx.moveTo(padL, yOf(y));
      ctx.lineTo(padL + pw, yOf(y));
      ctx.stroke();
    }

    // Zero baseline
    const yZero = yOf(0);
    ctx.strokeStyle = t.border;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(padL, yZero);
    ctx.lineTo(padL + pw, yZero);
    ctx.stroke();

    // Radio experiment sensitivity floor bars (SARAS-3, REACH, PRIZM, SKA-Low)
    const radioExps = Array.isArray(this.benchmarks?.radio_experiments) ? this.benchmarks.radio_experiments : [];
    if (this.showRadioFloors && radioExps.length > 0) {
      const expColors: Record<string, string> = {
        saras3: t.rose,
        reach: t.amber,
        prizm: t.violet,
        ska_low: t.emerald,
      };
      radioExps.forEach((exp, idx) => {
        if (
          !exp ||
          !Number.isFinite(exp.nu_min_mhz) ||
          !Number.isFinite(exp.nu_max_mhz) ||
          !Number.isFinite(exp.noise_rms_mk)
        ) {
          return;
        }
        const col = Object.hasOwn(expColors, exp.id) ? expColors[exp.id] : t.slate;
        const x1 = xOf(Math.max(nuMin, exp.nu_min_mhz));
        const x2 = xOf(Math.min(nuMax, exp.nu_max_mhz));
        const yBar = yOf(Math.max(yMin, Math.min(yMax, -exp.noise_rms_mk)));
        ctx.save();
        ctx.setLineDash([3, 3]);
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(x1, yBar);
        ctx.lineTo(x2, yBar);
        ctx.stroke();
        ctx.restore();

        // Subtle top band bar showing frequency coverage
        const bandY = padT + 4 + idx * 5;
        ctx.fillStyle = col;
        ctx.globalAlpha = 0.55;
        ctx.fillRect(x1, bandY, Math.max(4, x2 - x1), 2.8);
        ctx.globalAlpha = 1.0;
      });
    }

    const sigPts = (Array.isArray(d.global_21cm) ? d.global_21cm : []).filter(
      (pt) => pt && Number.isFinite(pt.nu_mhz) && Number.isFinite(pt.delta_tb_mk),
    );
    if (sigPts.length > 0) {
      // Shaded absorption fill between 0 and delta T_b
      ctx.beginPath();
      ctx.moveTo(xOf(sigPts[0].nu_mhz), yZero);
      for (const pt of sigPts) {
        ctx.lineTo(xOf(pt.nu_mhz), yOf(Math.max(yMin, Math.min(yMax, pt.delta_tb_mk))));
      }
      ctx.lineTo(xOf(sigPts[sigPts.length - 1].nu_mhz), yZero);
      ctx.closePath();
      ctx.fillStyle = t.isLight ? 'rgba(3, 105, 161, 0.12)' : 'rgba(56, 189, 248, 0.15)';
      ctx.fill();

      // Main 21 cm curve
      ctx.beginPath();
      sigPts.forEach((pt, idx) => {
        const px = xOf(pt.nu_mhz);
        const py = yOf(Math.max(yMin, Math.min(yMax, pt.delta_tb_mk)));
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.strokeStyle = t.cyan;
      ctx.lineWidth = 2.6;
      ctx.stroke();
    }

    // Mark Cosmic Dawn absorption trough minimum
    if (Number.isFinite(d.nu_min_mhz) && Number.isFinite(d.t21_min_mk)) {
      const xm = xOf(Math.max(nuMin, Math.min(nuMax, d.nu_min_mhz)));
      const ym = yOf(Math.max(yMin, Math.min(yMax, d.t21_min_mk)));
      ctx.fillStyle = t.rose;
      ctx.beginPath();
      ctx.arc(xm, ym, 4.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = t.panelBg;
      ctx.lineWidth = 1.3;
      ctx.stroke();

      const callX = Math.min(xm + 8, padL + pw - 148);
      const callY = Math.min(ym + 14, padT + ph - 12);
      drawMathText(
        ctx,
        `Trough: −${Math.abs(d.t21_min_mk).toFixed(0)} mK @ ${d.nu_min_mhz.toFixed(0)} MHz`,
        callX,
        callY,
        {
          font: `600 10.5px ${UI_SANS}`,
          color: t.rose,
          align: 'left',
        },
      );
    }

    ctx.strokeStyle = t.border;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(padL, padT, pw, ph);

    // Bottom axis: Frequency (MHz)
    ctx.fillStyle = t.textMuted;
    ctx.font = `500 10.5px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let nu = 40; nu <= 220; nu += 20) {
      ctx.fillText(String(nu), xOf(nu), padT + ph + 6);
    }

    // Top axis: corresponding redshift z
    ctx.textBaseline = 'bottom';
    for (const zMark of [30, 20, 15, 10, 8, 6]) {
      const nuMark = 1420.40575 / (1 + zMark);
      if (nuMark < nuMin + 4 || nuMark > nuMax - 4) continue;
      const gx = xOf(nuMark);
      ctx.strokeStyle = t.border;
      ctx.beginPath();
      ctx.moveTo(gx, padT);
      ctx.lineTo(gx, padT - 4);
      ctx.stroke();
      ctx.fillStyle = t.textMuted;
      ctx.fillText(`z=${zMark}`, gx, padT - 6);
    }

    // Left y-axis
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let y = Math.ceil(yMin / yStep) * yStep; y <= yMax; y += yStep) {
      const lbl = y < 0 ? `−${Math.abs(y)}` : String(y);
      ctx.fillText(lbl, padL - 7, yOf(y));
    }

    drawMathText(ctx, 'Observed Frequency ν (MHz)', padL + pw / 2, h - 10, {
      font: `600 11.5px ${UI_SANS}`,
      color: t.textSec,
      align: 'center',
    });
    ctx.save();
    ctx.translate(15, padT + ph / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, '21 cm Brightness Temp δT_b (mK)', 0, 0, {
      font: `600 11.5px ${UI_SANS}`,
      color: t.textSec,
      align: 'center',
    });
    ctx.restore();

    // Radio floors legend bottom-right
    if (this.showRadioFloors) {
      const items = [
        { label: 'SARAS-3 (15 mK)', color: t.rose },
        { label: 'REACH (8 mK)', color: t.amber },
        { label: 'PRIZM (20 mK)', color: t.violet },
        { label: 'SKA-Low (3 mK)', color: t.emerald },
      ];
      const lw = 124;
      const lh = 12 + items.length * 15;
      const lx = padL + pw - lw - 8;
      const ly = padT + ph - lh - 8;
      ctx.fillStyle = t.isLight ? 'rgba(255,255,255,0.92)' : 'rgba(13,16,23,0.88)';
      ctx.fillRect(lx, ly, lw, lh);
      ctx.strokeStyle = t.border;
      ctx.lineWidth = 1;
      ctx.strokeRect(lx, ly, lw, lh);
      items.forEach((it, i) => {
        const y = ly + 12 + i * 15;
        ctx.strokeStyle = it.color;
        ctx.lineWidth = 2.0;
        ctx.beginPath();
        ctx.moveTo(lx + 7, y);
        ctx.lineTo(lx + 19, y);
        ctx.stroke();
        drawMathText(ctx, it.label, lx + 24, y, {
          font: `500 9.5px ${UI_SANS}`,
          color: t.textSec,
          align: 'left',
          baseline: 'middle',
        });
      });
    }
  }

  // -------------------------------------------------------------------------
  // Tab 3 Right: Thermal History T_gamma(z), T_K(z), T_S(z)
  // -------------------------------------------------------------------------
  private drawThermalPlot(): void {
    const d = this.data;
    if (!d) return;
    const setup = setupHiDpiCanvas(this.thermalCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const t = getPlotTheme();

    ctx.fillStyle = t.panelBg;
    ctx.fillRect(0, 0, w, h);

    const padL = 56;
    const padR = 18;
    const padT = 26;
    const padB = 42;
    const pw = Math.max(80, w - padL - padR);
    const ph = Math.max(80, h - padT - padB);

    const zMin = 5.5;
    const zMax = 32.0;
    const yMin = 0.4; // log10(2.5 K)
    const yMax = 3.6; // log10(4000 K)
    const xOf = (z: number) => padL + ((z - zMin) / (zMax - zMin)) * pw;
    const yOf = (logT: number) => padT + ((yMax - logT) / (yMax - yMin)) * ph;

    ctx.strokeStyle = t.grid;
    ctx.lineWidth = 1;
    for (let z = 10; z <= 30; z += 5) {
      ctx.beginPath();
      ctx.moveTo(xOf(z), padT);
      ctx.lineTo(xOf(z), padT + ph);
      ctx.stroke();
    }
    for (let y = 1; y <= 3; y += 1) {
      ctx.beginPath();
      ctx.moveTo(padL, yOf(y));
      ctx.lineTo(padL + pw, yOf(y));
      ctx.stroke();
    }

    const pts = (Array.isArray(d.global_21cm) ? d.global_21cm : [])
      .filter((p) => p && Number.isFinite(p.z) && p.z >= zMin && p.z <= zMax)
      .sort((a, b) => a.z - b.z);

    const drawT = (getter: (p: Global21cmPoint) => number, color: string, width: number, dash: number[]) => {
      ctx.save();
      ctx.setLineDash(dash);
      ctx.beginPath();
      let started = false;
      for (const p of pts) {
        const raw = getter(p);
        if (!Number.isFinite(raw)) continue;
        const lt = Math.max(yMin, Math.min(yMax, Math.log10(Math.max(1.0, raw))));
        const px = xOf(p.z);
        const py = yOf(lt);
        if (!started) {
          ctx.moveTo(px, py);
          started = true;
        } else {
          ctx.lineTo(px, py);
        }
      }
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.stroke();
      ctx.restore();
    };

    drawT((p) => p.t_gamma_k, t.amber, 1.9, [5, 4]);
    drawT((p) => p.t_k_k, t.cyan, 2.3, []);
    drawT((p) => p.t_s_k, t.rose, 2.6, []);

    // Vertical marker for heating transition (if within plot range)
    if (
      Number.isFinite(d.z_heating_transition) &&
      d.z_heating_transition >= zMin &&
      d.z_heating_transition <= zMax
    ) {
      const xh = xOf(d.z_heating_transition);
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = t.emerald;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(xh, padT);
      ctx.lineTo(xh, padT + ph);
      ctx.stroke();
      ctx.restore();
      drawMathText(ctx, `z_heat = ${d.z_heating_transition.toFixed(1)}`, xh + 5, padT + 14, {
        font: `600 10px ${UI_SANS}`,
        color: t.emerald,
        align: 'left',
      });
    }

    ctx.strokeStyle = t.border;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(padL, padT, pw, ph);

    ctx.fillStyle = t.textMuted;
    ctx.font = `500 10.5px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let z = 10; z <= 30; z += 5) {
      ctx.fillText(String(z), xOf(z), padT + ph + 6);
    }
    for (let y = 1; y <= 3; y += 1) {
      drawMathText(ctx, `10^${y}`, padL - 7, yOf(y), {
        font: `500 10.5px ${UI_SANS}`,
        color: t.textMuted,
        align: 'right',
        baseline: 'middle',
      });
    }

    drawMathText(ctx, 'Redshift z', padL + pw / 2, h - 10, {
      font: `600 11.5px ${UI_SANS}`,
      color: t.textSec,
      align: 'center',
    });
    ctx.save();
    ctx.translate(15, padT + ph / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'IGM Temperature (K, log scale)', 0, 0, {
      font: `600 11.5px ${UI_SANS}`,
      color: t.textSec,
      align: 'center',
    });
    ctx.restore();

    // Legend top-right
    const items = [
      { label: 'CMB T_γ(z) = 2.725(1+z)', color: t.amber, dash: [4, 3] },
      { label: 'Gas Kinetic T_K(z)', color: t.cyan, dash: [] },
      { label: '21 cm Spin T_S(z)', color: t.rose, dash: [] },
    ];
    const lw = 166;
    const lh = 12 + items.length * 16;
    const lx = padL + pw - lw - 8;
    const ly = padT + 8;
    ctx.fillStyle = t.isLight ? 'rgba(255,255,255,0.92)' : 'rgba(13,16,23,0.88)';
    ctx.fillRect(lx, ly, lw, lh);
    ctx.strokeStyle = t.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(lx, ly, lw, lh);
    items.forEach((it, i) => {
      const y = ly + 12 + i * 16;
      ctx.save();
      ctx.setLineDash(it.dash);
      ctx.strokeStyle = it.color;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(lx + 8, y);
      ctx.lineTo(lx + 22, y);
      ctx.stroke();
      ctx.restore();
      drawMathText(ctx, it.label, lx + 27, y, {
        font: `500 10px ${UI_SANS}`,
        color: t.textSec,
        align: 'left',
        baseline: 'middle',
      });
    });
  }

}
