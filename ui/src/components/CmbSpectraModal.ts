import '../styles/cmb-spectra-modal.css';
import { API_BASE } from '../api/client';
import { store } from '../state/store';
import { escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { setupHiDpiCanvas } from '../utils/canvasHiDpi';
import { downloadTextFile } from '../lib/exportUtils';
import { UI_SANS } from '../utils/typography';
import { getPlotTheme, type PlotTheme } from '../utils/plotTheme';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
export type CmbTabId = 'tt' | 'pol' | 'bb_lens' | 'scorecard';
export type CmbPresetId =
  | 'planck18_lcdm'
  | 'act_dr6_high_l'
  | 'early_dark_energy_h0'
  | 'neutrino_mass_03ev'
  | 'inflation_r003_bicep';

interface CmbCosmoParams {
  h0: number;
  omega_b_h2: number;
  omega_c_h2: number;
  n_s: number;
  ln10_as: number;
  tau_reio: number;
  r_tensor: number;
  n_eff: number;
  sum_mnu_ev: number;
  a_lens: number;
}

interface CmbPresetSpec extends CmbCosmoParams {
  id: CmbPresetId;
  name: string;
  survey_focus: string;
  summary: string;
  citation: string;
}

interface CmbAcousticGeometry {
  h: number;
  omega_b: number;
  omega_c: number;
  omega_nu_h2: number;
  omega_m_h2: number;
  omega_m: number;
  omega_lambda: number;
  omega_r_h2: number;
  a_s: number;
  z_star: number;
  z_eq: number;
  r_s_star_mpc: number;
  d_m_star_mpc: number;
  d_a_star_mpc: number;
  theta_star_rad: number;
  hundred_theta_star: number;
  ell_a: number;
  r_baryon_star: number;
  r_rad_star: number;
  ell_d_silk: number;
  k_d_silk_mpc_inv: number;
  sigma8: number;
  s8_param: number;
  z_reio: number;
  n_tensor: number;
}

interface CmbPeakMarker {
  order: number;
  label: string;
  ell: number;
  dl_tt_uk2: number;
  kind: string;
}

interface CmbSpectrumPoint {
  ell: number;
  dl_tt_uk2: number;
  dl_tt_unlensed_uk2: number;
  dl_te_uk2: number;
  dl_ee_uk2: number;
  dl_bb_uk2: number;
  dl_bb_prim_uk2: number;
  dl_bb_lens_uk2: number;
  cl_phiphi_l4_2pi: number;
  dl_tt_planck18_uk2: number;
  tt_frac_resid_pct: number;
  cl_phiphi_planck18: number;
}

interface CmbBandpowerPoint {
  survey: string;
  spectrum: string;
  ell: number;
  ell_min: number;
  ell_max: number;
  value: number;
  err_low: number;
  err_high: number;
  is_upper_limit: boolean;
  citation: string;
}

interface CmbForecastPoint {
  ell: number;
  litebird_bb_1sigma_uk2: number;
  cmbs4_bb_1sigma_uk2: number;
  dl_bb_r001_uk2: number;
  dl_bb_r0001_uk2: number;
}

interface CmbPresetScorecardRow {
  preset_id: string;
  name: string;
  h0: number;
  omega_b_h2: number;
  omega_c_h2: number;
  n_eff: number;
  sum_mnu_ev: number;
  r_tensor: number;
  z_star: number;
  r_s_star_mpc: number;
  hundred_theta_star: number;
  ell_a: number;
  ell_1: number;
  dl_tt_peak1_uk2: number;
  peak1_to_peak2_ratio: number;
  ell_d_silk: number;
  sigma8: number;
  lensing_peak_1e7: number;
  chi2_red: number;
}

interface CmbSpectraResult {
  preset_id: string;
  preset_name: string;
  survey_focus: string;
  params: CmbCosmoParams;
  geometry: CmbAcousticGeometry;
  ell_1: number;
  dl_tt_peak1_uk2: number;
  ell_2: number;
  dl_tt_peak2_uk2: number;
  ell_3: number;
  dl_tt_peak3_uk2: number;
  peak1_to_peak2_ratio: number;
  ee_reio_bump_uk2: number;
  bb_prim_ell80_uk2: number;
  bb_lens_peak_uk2: number;
  lensing_peak_l: number;
  lensing_peak_val: number;
  chi2_tt: number;
  ndof_tt: number;
  chi2_pol: number;
  ndof_pol: number;
  chi2_lens: number;
  ndof_lens: number;
  chi2_total: number;
  ndof_total: number;
  chi2_red: number;
  peak_markers: CmbPeakMarker[];
  spectra: CmbSpectrumPoint[];
  preset_scorecard: CmbPresetScorecardRow[];
  elapsed_ms: number;
}

interface CmbBenchmarksBundle {
  presets: CmbPresetSpec[];
  planck18_tt: CmbBandpowerPoint[];
  act_dr6_tt: CmbBandpowerPoint[];
  spt3g_tt: CmbBandpowerPoint[];
  planck18_te: CmbBandpowerPoint[];
  planck18_ee: CmbBandpowerPoint[];
  bicep_keck_bk18_bb: CmbBandpowerPoint[];
  planck18_lensing: CmbBandpowerPoint[];
  act_dr6_lensing: CmbBandpowerPoint[];
  bb_forecasts: CmbForecastPoint[];
  preset_scorecard: CmbPresetScorecardRow[];
  bk18_r_upper_95: number;
}

export interface CmbSpectraModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}
const PRESET_DEFAULTS: Record<CmbPresetId, CmbCosmoParams> = {
  planck18_lcdm: {
    h0: 67.36,
    omega_b_h2: 0.02237,
    omega_c_h2: 0.12,
    n_s: 0.9649,
    ln10_as: 3.044,
    tau_reio: 0.0544,
    r_tensor: 0.0,
    n_eff: 3.046,
    sum_mnu_ev: 0.06,
    a_lens: 1.0,
  },
  act_dr6_high_l: {
    h0: 67.62,
    omega_b_h2: 0.02242,
    omega_c_h2: 0.1196,
    n_s: 0.9685,
    ln10_as: 3.05,
    tau_reio: 0.056,
    r_tensor: 0.0,
    n_eff: 2.98,
    sum_mnu_ev: 0.06,
    a_lens: 1.01,
  },
  early_dark_energy_h0: {
    h0: 72.5,
    omega_b_h2: 0.0228,
    omega_c_h2: 0.1265,
    n_s: 0.981,
    ln10_as: 3.065,
    tau_reio: 0.056,
    r_tensor: 0.0,
    n_eff: 3.55,
    sum_mnu_ev: 0.06,
    a_lens: 1.0,
  },
  neutrino_mass_03ev: {
    h0: 65.4,
    omega_b_h2: 0.02225,
    omega_c_h2: 0.1205,
    n_s: 0.962,
    ln10_as: 3.044,
    tau_reio: 0.0544,
    r_tensor: 0.0,
    n_eff: 3.046,
    sum_mnu_ev: 0.3,
    a_lens: 1.0,
  },
  inflation_r003_bicep: {
    h0: 67.36,
    omega_b_h2: 0.02237,
    omega_c_h2: 0.12,
    n_s: 0.9649,
    ln10_as: 3.044,
    tau_reio: 0.0544,
    r_tensor: 0.03,
    n_eff: 3.046,
    sum_mnu_ev: 0.06,
    a_lens: 1.0,
  },
};

function fmtSignedPct(val: number, digits = 1): string {
  if (val > 0) return `+${val.toFixed(digits)}%`;
  if (val < 0) return `\u2212${Math.abs(val).toFixed(digits)}%`;
  return `0.${'0'.repeat(digits)}%`;
}

function fmtSciShort(val: number): string {
  if (!Number.isFinite(val) || val <= 0) return '0';
  if (val >= 0.01 && val < 1000) return val.toFixed(3);
  const exp = Math.floor(Math.log10(Math.abs(val)));
  const mant = val / Math.pow(10, exp);
  const sign = exp < 0 ? '\u2212' : '';
  return `${mant.toFixed(2)} \u00d7 10<sup>${sign}${Math.abs(exp)}</sup>`;
}

export class CmbSpectraModal {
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
  private activeTab: CmbTabId = 'tt';

  private preset: CmbPresetId = 'planck18_lcdm';
  private params: CmbCosmoParams = { ...PRESET_DEFAULTS.planck18_lcdm };

  private showObsData = true;
  private showPlanckRef = true;
  private showForecasts = true;

  private data: CmbSpectraResult | null = null;
  private benchmarks: CmbBenchmarksBundle | null = null;
  private lastError: string | null = null;
  private fetchTimer: number | null = null;
  private reqSeq = 0;

  private statusEl!: HTMLElement;
  private presetSelect!: HTMLSelectElement;
  private kpiStripEl!: HTMLElement;
  private geomTableBodyEl!: HTMLElement;
  private peaksTableBodyEl!: HTMLElement;
  private scorecardBodyEl!: HTMLElement;

  private ttCanvas!: HTMLCanvasElement;
  private residCanvas!: HTMLCanvasElement;
  private teCanvas!: HTMLCanvasElement;
  private eeCanvas!: HTMLCanvasElement;
  private bbCanvas!: HTMLCanvasElement;
  private lensCanvas!: HTMLCanvasElement;

  private abortCtrl: AbortController | null = null;
  private needsRefresh = false;
  private resizeObserver: ResizeObserver | null = null;
  private unsubStore: (() => void) | null = null;

  constructor(private opts: CmbSpectraModalOptions = {}) {
    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop cmb-backdrop';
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

  open(tab?: CmbTabId): void {
    (this._focusTrap ??= new ModalFocusTrap(this.el)).activate();
    if (tab) this.activeTab = tab;
    this.openFlag = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    uisfx.play('popover-open');
    this.attachResizeObserver();
    this.syncTabButtons();
    if (this.needsRefresh || !this.data || !this.benchmarks) {
      this.needsRefresh = false;
      void this.refreshAll(!this.benchmarks);
    } else {
      requestAnimationFrame(() => this.redrawActiveTab());
    }
      this._bindRovingTablists();
  }

  close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!this.openFlag) return;
    this.openFlag = false;
    this.cancelPendingRequests(true);
    this.detachResizeObserver();
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    if (!opts?.silent) uisfx.play('popover-close');
    this.opts.onClose?.();
  }

  dispose(): void {
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.openFlag = false;
    this.cancelPendingRequests(true);
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.unsubStore?.();
    this.unsubStore = null;
  }

  destroy(): void {
    this._unbindRovingTablists();
    this.dispose();
  }

  private attachResizeObserver(): void {
    if (this.resizeObserver || typeof ResizeObserver === 'undefined') return;
    const card = this.el.querySelector('.cmb-card');
    if (!card) return;
    this.resizeObserver = new ResizeObserver(() => {
      if (this.openFlag) this.redrawActiveTab();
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
      window.clearTimeout(this.fetchTimer);
      this.fetchTimer = null;
    }
    this.abortCtrl?.abort();
    this.abortCtrl = null;
    this.reqSeq += 1;
    if (hadPending && markDirty) {
      this.needsRefresh = true;
    }
  }

  private renderShell(): void {
    this.el.innerHTML = `
      <div class="cmb-card" role="dialog" aria-modal="true" aria-label="CMB Power Spectra and Inflationary Polarization Lab" tabindex="-1">
        <header class="cmb-header">
          <div class="cmb-header-left">
            <span class="cmb-header-icon" aria-hidden="true">${iconSvg('morph-web', 14)}</span>
            <h2 class="cmb-title">CMB Power Spectra &amp; Inflationary Polarization Lab</h2>
            <span class="cmb-status mono" data-slot="status" role="status" aria-live="polite">Ready</span>
          </div>
          <div class="cmb-header-controls">
            <label class="cmb-select-wrap" data-tip-title="Cosmological Model Preset" data-tip="Switch across 5 calibrated CMB benchmarks: Planck 2018 Fiducial, ACT DR6 High-ell, Hubble-Tension Early Expansion, Massive Neutrinos (0.30 eV), and Inflationary Tensor r = 0.030.">
              <span class="cmb-ctrl-label">Preset</span>
              <select class="cmb-select" data-slot="preset-select" data-cursor="pointer" aria-label="CMB Cosmology Preset">
                <option value="planck18_lcdm">Planck 2018 Fiducial</option>
                <option value="act_dr6_high_l">ACT DR6 + SPT High-ℓ</option>
                <option value="early_dark_energy_h0">Hubble Tension (H₀ = 72.5)</option>
                <option value="neutrino_mass_03ev">Massive Neutrinos (0.30 eV)</option>
                <option value="inflation_r003_bicep">Inflation Tensor (r = 0.030)</option>
              </select>
            </label>
            <button type="button" class="cmb-btn" data-action="export-csv" data-cursor="pointer" data-tip-title="Export Spectra CSV" data-tip="Download RFC-4180 CSV containing TT, TE, EE, BB (primordial + lensing), lensing potential, and Planck 2018 fractional residuals.">CSV</button>
            <button type="button" class="cmb-btn" data-action="export-latex" data-cursor="pointer" data-tip-title="Export ApJ LaTeX Table" data-tip="Download AASTeX deluxetable* summarizing acoustic geometry and fit quality across all 5 cosmological presets.">ApJ TeX</button>
            <button type="button" class="cmb-btn" data-action="export-bibtex" data-cursor="pointer" data-tip-title="Export ADS BibTeX" data-tip="Download 9 verified ADS BibTeX entries (Hu &amp; Sugiyama 1995/1996, Planck 2018 VI/VIII, ACT DR6, SPT-3G, BICEP/Keck BK18, CMB-S4, LiteBIRD).">BibTeX</button>
            <button type="button" class="cmb-close-btn" data-action="close" data-cursor="pointer" aria-label="Close CMB Power Spectra Lab">
              ${iconSvg('close', 14)}
            </button>
          </div>
        </header>

        <nav class="cmb-tabs" role="tablist" aria-label="CMB Spectra Analysis Views">
          <button type="button" class="cmb-tab-btn active" role="tab" tabindex="0" aria-selected="true" data-tab="tt" data-cursor="pointer">
            1. Temperature TT &amp; Acoustic Peaks
          </button>
          <button type="button" class="cmb-tab-btn" role="tab" tabindex="-1" aria-selected="false" data-tab="pol" data-cursor="pointer">
            2. Polarization TE &amp; EE Reionization
          </button>
          <button type="button" class="cmb-tab-btn" role="tab" tabindex="-1" aria-selected="false" data-tab="bb_lens" data-cursor="pointer">
            3. Inflationary B-Modes &amp; CMB Lensing
          </button>
          <button type="button" class="cmb-tab-btn" role="tab" tabindex="-1" aria-selected="false" data-tab="scorecard" data-cursor="pointer">
            4. Parameter Diagnostics &amp; Survey Scorecard
          </button>
        </nav>

        <div class="cmb-body">
          <aside class="cmb-sidebar" aria-label="Cosmological Parameters and Overlays">
            <div class="cmb-section-head">Base Cosmology (ΛCDM)</div>

            <div class="cmb-slider-row">
              <div class="cmb-slider-head">
                <span>Hubble Rate <i>H</i><sub>0</sub></span>
                <span class="mono" data-val="h0">67.36 km/s/Mpc</span>
              </div>
              <input type="range" data-slider="h0" min="55.0" max="82.0" step="0.1" value="67.36" data-cursor="pointer" aria-label="Hubble constant H0" />
            </div>

            <div class="cmb-slider-row">
              <div class="cmb-slider-head">
                <span>Baryons Ω<sub>b</sub><i>h</i><sup>2</sup></span>
                <span class="mono" data-val="omega_b_h2">0.02237</span>
              </div>
              <input type="range" data-slider="omega_b_h2" min="0.0150" max="0.0320" step="0.0001" value="0.02237" data-cursor="pointer" aria-label="Physical baryon density Omega_b h^2" />
            </div>

            <div class="cmb-slider-row">
              <div class="cmb-slider-head">
                <span>Cold Dark Matter Ω<sub>c</sub><i>h</i><sup>2</sup></span>
                <span class="mono" data-val="omega_c_h2">0.1200</span>
              </div>
              <input type="range" data-slider="omega_c_h2" min="0.0800" max="0.1700" step="0.0005" value="0.1200" data-cursor="pointer" aria-label="Physical CDM density Omega_c h^2" />
            </div>

            <div class="cmb-slider-row">
              <div class="cmb-slider-head">
                <span>Scalar Tilt <i>n</i><sub>s</sub></span>
                <span class="mono" data-val="n_s">0.9649</span>
              </div>
              <input type="range" data-slider="n_s" min="0.880" max="1.050" step="0.001" value="0.9649" data-cursor="pointer" aria-label="Scalar spectral index n_s" />
            </div>

            <div class="cmb-slider-row">
              <div class="cmb-slider-head">
                <span>Amplitude ln(10<sup>10</sup><i>A</i><sub>s</sub>)</span>
                <span class="mono" data-val="ln10_as">3.044</span>
              </div>
              <input type="range" data-slider="ln10_as" min="2.700" max="3.400" step="0.005" value="3.044" data-cursor="pointer" aria-label="Log primordial scalar amplitude" />
            </div>

            <div class="cmb-slider-row">
              <div class="cmb-slider-head">
                <span>Reionization Depth <i>τ</i><sub>e</sub></span>
                <span class="mono" data-val="tau_reio">0.0544</span>
              </div>
              <input type="range" data-slider="tau_reio" min="0.010" max="0.160" step="0.001" value="0.0544" data-cursor="pointer" aria-label="Optical depth to reionization tau_e" />
            </div>

            <div class="cmb-section-head">Inflation, Neutrinos &amp; Lensing</div>

            <div class="cmb-slider-row">
              <div class="cmb-slider-head">
                <span>Tensor Ratio <i>r</i><sub>0.05</sub></span>
                <span class="mono" data-val="r_tensor">0.000</span>
              </div>
              <input type="range" data-slider="r_tensor" min="0.000" max="0.100" step="0.001" value="0.000" data-cursor="pointer" aria-label="Tensor to scalar ratio r_0.05" />
            </div>

            <div class="cmb-slider-row">
              <div class="cmb-slider-head">
                <span>Relativistic Species <i>N</i><sub>eff</sub></span>
                <span class="mono" data-val="n_eff">3.046</span>
              </div>
              <input type="range" data-slider="n_eff" min="2.00" max="4.50" step="0.02" value="3.046" data-cursor="pointer" aria-label="Effective number of neutrino species N_eff" />
            </div>

            <div class="cmb-slider-row">
              <div class="cmb-slider-head">
                <span>Neutrino Mass Σ<i>m</i><sub>ν</sub></span>
                <span class="mono" data-val="sum_mnu_ev">0.06 eV</span>
              </div>
              <input type="range" data-slider="sum_mnu_ev" min="0.00" max="0.60" step="0.01" value="0.06" data-cursor="pointer" aria-label="Sum of neutrino masses in eV" />
            </div>

            <div class="cmb-slider-row">
              <div class="cmb-slider-head">
                <span>Lensing Amplitude <i>A</i><sub>L</sub></span>
                <span class="mono" data-val="a_lens">1.00</span>
              </div>
              <input type="range" data-slider="a_lens" min="0.00" max="2.00" step="0.05" value="1.00" data-cursor="pointer" aria-label="Gravitational lensing amplitude A_L" />
            </div>

            <div class="cmb-section-head">Plot Overlays</div>
            <div class="cmb-toggles">
              <label class="cmb-check" data-cursor="pointer">
                <input type="checkbox" data-toggle="obs" data-cursor="pointer" checked />
                <span>Planck 2018 / ACT / SPT / BK18 Data</span>
              </label>
              <label class="cmb-check" data-cursor="pointer">
                <input type="checkbox" data-toggle="ref" data-cursor="pointer" checked />
                <span>Planck 2018 Fiducial Baseline</span>
              </label>
              <label class="cmb-check" data-cursor="pointer">
                <input type="checkbox" data-toggle="forecasts" data-cursor="pointer" checked />
                <span>Unlensed TT / CMB-S4 / LiteBIRD</span>
              </label>
            </div>

            <div class="cmb-physics-box">
              <div class="cmb-physics-title">Acoustic &amp; Polarization Scalings</div>
              <div class="cmb-physics-line"><i>D</i><sub>ℓ</sub> = ℓ(ℓ + 1)<i>C</i><sub>ℓ</sub> / (2π) [μK<sup>2</sup>]</div>
              <div class="cmb-physics-line">100<i>θ</i><sub>*</sub> = 100 <i>r</i><sub>s</sub>(<i>z</i><sub>*</sub>) / <i>D</i><sub>M</sub>(<i>z</i><sub>*</sub>)\u2003ℓ<sub>A</sub> = π / <i>θ</i><sub>*</sub></div>
              <div class="cmb-physics-line">Odd/Even Peaks: <i>R</i><sub>*</sub> = 3<i>ρ</i><sub>b</sub> / (4<i>ρ</i><sub>γ</sub>)</div>
              <div class="cmb-physics-line">Reionization <i>EE</i> ∝ <i>τ</i><sub>e</sub><sup>2</sup>\u2003Primordial <i>BB</i> ∝ <i>r</i><sub>0.05</sub></div>
            </div>
          </aside>

          <main class="cmb-main">
            <section class="cmb-kpi-strip" data-slot="kpi-strip" aria-label="CMB Acoustic Geometry and Fit Diagnostics"></section>

            <!-- Tab 1: Temperature TT & Acoustic Peaks -->
            <section class="cmb-panel active" data-panel="tt">
              <div class="cmb-grid-2">
                <div class="cmb-canvas-card">
                  <div class="cmb-card-head">
                    <span class="cmb-card-title">CMB Temperature <i>D</i><sub>ℓ</sub><sup>TT</sup> (ℓ = 2 to 3500)</span>
                    <span class="cmb-badge mono" data-slot="badge-tt">Planck18\u2003ACT DR6\u2003SPT-3G</span>
                  </div>
                  <div class="cmb-canvas-wrap cmb-tall-wrap">
                    <canvas role="img" class="cmb-canvas" data-canvas="tt" data-cursor="crosshair" aria-label="Cmb Spectra tt plot"></canvas>
                  </div>
                </div>

                <div class="cmb-canvas-card">
                  <div class="cmb-card-head">
                    <span class="cmb-card-title">Fractional TT Residuals vs. Planck 2018 ΛCDM</span>
                    <span class="cmb-badge mono" data-slot="badge-resid">Δ<i>D</i><sub>ℓ</sub> / <i>D</i><sub>ℓ,P18</sub> (%)</span>
                  </div>
                  <div class="cmb-canvas-wrap cmb-tall-wrap">
                    <canvas role="img" class="cmb-canvas" data-canvas="resid" data-cursor="crosshair" aria-label="Cmb Spectra residuals plot"></canvas>
                  </div>
                </div>
              </div>
            </section>

            <!-- Tab 2: Polarization TE & EE Reionization -->
            <section class="cmb-panel" data-panel="pol">
              <div class="cmb-grid-2">
                <div class="cmb-canvas-card">
                  <div class="cmb-card-head">
                    <span class="cmb-card-title">Temperature–E-Mode Cross-Spectrum <i>D</i><sub>ℓ</sub><sup>TE</sup></span>
                    <span class="cmb-badge mono" data-slot="badge-te">Out-of-Phase Acoustic Sign</span>
                  </div>
                  <div class="cmb-canvas-wrap cmb-tall-wrap">
                    <canvas role="img" class="cmb-canvas" data-canvas="te" data-cursor="crosshair" aria-label="Cmb Spectra te plot"></canvas>
                  </div>
                </div>

                <div class="cmb-canvas-card">
                  <div class="cmb-card-head">
                    <span class="cmb-card-title">E-Mode Polarization <i>D</i><sub>ℓ</sub><sup>EE</sup> &amp; Reionization Bump</span>
                    <span class="cmb-badge mono" data-slot="badge-ee">Low-ℓ Bump ∝ <i>τ</i><sub>e</sub><sup>2</sup></span>
                  </div>
                  <div class="cmb-canvas-wrap cmb-tall-wrap">
                    <canvas role="img" class="cmb-canvas" data-canvas="ee" data-cursor="crosshair" aria-label="Cmb Spectra ee plot"></canvas>
                  </div>
                </div>
              </div>
            </section>

            <!-- Tab 3: Inflationary B-Modes & CMB Lensing -->
            <section class="cmb-panel" data-panel="bb_lens">
              <div class="cmb-grid-2">
                <div class="cmb-canvas-card">
                  <div class="cmb-card-head">
                    <span class="cmb-card-title">B-Mode Polarization <i>D</i><sub>ℓ</sub><sup>BB</sup> (Primordial + Lensing)</span>
                    <span class="cmb-badge mono" data-slot="badge-bb">BK18\u2003LiteBIRD\u2003CMB-S4</span>
                  </div>
                  <div class="cmb-canvas-wrap cmb-tall-wrap">
                    <canvas role="img" class="cmb-canvas" data-canvas="bb" data-cursor="crosshair" aria-label="Cmb Spectra bb plot"></canvas>
                  </div>
                </div>

                <div class="cmb-canvas-card">
                  <div class="cmb-card-head">
                    <span class="cmb-card-title">CMB Lensing Potential <i>L</i><sup>2</sup>(<i>L</i> + 1)<sup>2</sup><i>C</i><sub>L</sub><sup>φφ</sup> / (2π)</span>
                    <span class="cmb-badge mono" data-slot="badge-lens">Planck18\u2003ACT DR6\u2003Σ<i>m</i><sub>ν</sub></span>
                  </div>
                  <div class="cmb-canvas-wrap cmb-tall-wrap">
                    <canvas role="img" class="cmb-canvas" data-canvas="lens" data-cursor="crosshair" aria-label="Cmb Spectra lens plot"></canvas>
                  </div>
                </div>
              </div>
            </section>

            <!-- Tab 4: Parameter Diagnostics & Survey Scorecard -->
            <section class="cmb-panel" data-panel="scorecard">
              <div class="cmb-grid-2">
                <div class="cmb-table-card">
                  <div class="cmb-card-head">
                    <span class="cmb-card-title">Derived Recombination &amp; Acoustic Geometry</span>
                    <span class="cmb-badge mono" data-slot="badge-geom">Hu &amp; Sugiyama (1996)</span>
                  </div>
                  <div class="cmb-table-scroll">
                    <table class="cmb-table">
                      <thead>
                        <tr>
                          <th>Quantity</th>
                          <th>Active Value</th>
                          <th>Physical Role</th>
                        </tr>
                      </thead>
                      <tbody data-slot="geom-table-body"></tbody>
                    </table>
                  </div>
                </div>

                <div class="cmb-table-card">
                  <div class="cmb-card-head">
                    <span class="cmb-card-title">Acoustic Doppler Peak Atlas (ℓ<sub>1</sub> to ℓ<sub>5</sub>)</span>
                    <span class="cmb-badge mono" data-slot="badge-peaks">Baryon Loading &amp; Damping</span>
                  </div>
                  <div class="cmb-table-scroll">
                    <table class="cmb-table">
                      <thead>
                        <tr>
                          <th>Peak</th>
                          <th>Parity</th>
                          <th>Multipole ℓ<sub>m</sub></th>
                          <th><i>D</i><sub>ℓ</sub><sup>TT</sup> (μK<sup>2</sup>)</th>
                        </tr>
                      </thead>
                      <tbody data-slot="peaks-table-body"></tbody>
                    </table>
                  </div>
                </div>
              </div>

              <div class="cmb-table-card">
                <div class="cmb-card-head">
                  <span class="cmb-card-title">Cosmological Model Survey Scorecard (Click Row to Activate Preset)</span>
                  <span class="cmb-badge mono">5 Curated CMB Benchmarks</span>
                </div>
                <div class="cmb-table-scroll">
                  <table class="cmb-table">
                    <thead>
                      <tr>
                        <th>Cosmology Preset</th>
                        <th><i>H</i><sub>0</sub></th>
                        <th><i>N</i><sub>eff</sub></th>
                        <th>Σ<i>m</i><sub>ν</sub> (eV)</th>
                        <th><i>r</i><sub>0.05</sub></th>
                        <th>100<i>θ</i><sub>*</sub></th>
                        <th>ℓ<sub>A</sub></th>
                        <th>ℓ<sub>1</sub></th>
                        <th><i>D</i><sub>ℓ1</sub><sup>TT</sup></th>
                        <th>ℓ<sub>D</sub></th>
                        <th><i>σ</i><sub>8</sub></th>
                        <th>χ<sup>2</sup><sub>red</sub></th>
                      </tr>
                    </thead>
                    <tbody data-slot="scorecard-body"></tbody>
                  </table>
                </div>
              </div>
            </section>
          </main>
        </div>
      </div>
    `;

    this.statusEl = this.el.querySelector('[data-slot="status"]') as HTMLElement;
    this.presetSelect = this.el.querySelector('[data-slot="preset-select"]') as HTMLSelectElement;
    this.kpiStripEl = this.el.querySelector('[data-slot="kpi-strip"]') as HTMLElement;
    this.geomTableBodyEl = this.el.querySelector('[data-slot="geom-table-body"]') as HTMLElement;
    this.peaksTableBodyEl = this.el.querySelector('[data-slot="peaks-table-body"]') as HTMLElement;
    this.scorecardBodyEl = this.el.querySelector('[data-slot="scorecard-body"]') as HTMLElement;

    this.ttCanvas = this.el.querySelector('[data-canvas="tt"]') as HTMLCanvasElement;
    this.residCanvas = this.el.querySelector('[data-canvas="resid"]') as HTMLCanvasElement;
    this.teCanvas = this.el.querySelector('[data-canvas="te"]') as HTMLCanvasElement;
    this.eeCanvas = this.el.querySelector('[data-canvas="ee"]') as HTMLCanvasElement;
    this.bbCanvas = this.el.querySelector('[data-canvas="bb"]') as HTMLCanvasElement;
    this.lensCanvas = this.el.querySelector('[data-canvas="lens"]') as HTMLCanvasElement;
  }

  private bindEvents(): void {
    this.el.addEventListener('click', (ev) => {
      if (ev.target === this.el) {
        this.close();
      }
    });

    const closeBtn = this.el.querySelector('[data-action="close"]');
    closeBtn?.addEventListener('click', () => this.close());

    this.el.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.tab as CmbTabId;
        if (tab && tab !== this.activeTab) {
          this.activeTab = tab;
          uisfx.play('select');
          this.syncTabButtons();
          requestAnimationFrame(() => this.redrawActiveTab());
        }
      });
    });

    this.presetSelect.addEventListener('change', () => {
      const id = this.presetSelect.value as CmbPresetId;
      this.applyPreset(id);
    });

    const sliderKeys: Array<keyof CmbCosmoParams> = [
      'h0',
      'omega_b_h2',
      'omega_c_h2',
      'n_s',
      'ln10_as',
      'tau_reio',
      'r_tensor',
      'n_eff',
      'sum_mnu_ev',
      'a_lens',
    ];
    sliderKeys.forEach((key) => {
      const input = this.el.querySelector<HTMLInputElement>(`[data-slider="${key}"]`);
      input?.addEventListener('input', () => {
        const val = Number(input.value);
        if (Number.isFinite(val)) {
          this.params[key] = val;
          this.syncSliderReadouts();
          this.scheduleAnalyze();
        }
      });
    });

    const bindToggle = (name: string, setter: (checked: boolean) => void) => {
      const input = this.el.querySelector<HTMLInputElement>(`[data-toggle="${name}"]`);
      input?.addEventListener('change', () => {
        setter(input.checked);
        this.redrawActiveTab();
      });
    };
    bindToggle('obs', (v) => {
      this.showObsData = v;
    });
    bindToggle('ref', (v) => {
      this.showPlanckRef = v;
    });
    bindToggle('forecasts', (v) => {
      this.showForecasts = v;
    });

    this.el.querySelector('[data-action="export-csv"]')?.addEventListener('click', () => {
      void this.handleExport('csv');
    });
    this.el.querySelector('[data-action="export-latex"]')?.addEventListener('click', () => {
      void this.handleExport('latex');
    });
    this.el.querySelector('[data-action="export-bibtex"]')?.addEventListener('click', () => {
      void this.handleExport('bibtex');
    });

    this.syncSliderInputsAndReadouts();
  }

  private applyPreset(id: CmbPresetId): void {
    const def = PRESET_DEFAULTS[id];
    if (!def) return;
    this.preset = id;
    this.params = { ...def };
    this.presetSelect.value = id;
    this.syncSliderInputsAndReadouts();
    this.scheduleAnalyze(0);
  }

  private syncSliderInputsAndReadouts(): void {
    const entries: Array<[keyof CmbCosmoParams, number]> = [
      ['h0', this.params.h0],
      ['omega_b_h2', this.params.omega_b_h2],
      ['omega_c_h2', this.params.omega_c_h2],
      ['n_s', this.params.n_s],
      ['ln10_as', this.params.ln10_as],
      ['tau_reio', this.params.tau_reio],
      ['r_tensor', this.params.r_tensor],
      ['n_eff', this.params.n_eff],
      ['sum_mnu_ev', this.params.sum_mnu_ev],
      ['a_lens', this.params.a_lens],
    ];
    for (const [k, v] of entries) {
      const input = this.el.querySelector<HTMLInputElement>(`[data-slider="${k}"]`);
      if (input) input.value = String(v);
    }
    this.syncSliderReadouts();
  }

  private syncSliderReadouts(): void {
    const setVal = (key: string, text: string) => {
      const node = this.el.querySelector<HTMLElement>(`[data-val="${key}"]`);
      if (node) node.textContent = text;
    };
    setVal('h0', `${this.params.h0.toFixed(2)} km/s/Mpc`);
    setVal('omega_b_h2', this.params.omega_b_h2.toFixed(5));
    setVal('omega_c_h2', this.params.omega_c_h2.toFixed(4));
    setVal('n_s', this.params.n_s.toFixed(4));
    setVal('ln10_as', this.params.ln10_as.toFixed(3));
    setVal('tau_reio', this.params.tau_reio.toFixed(4));
    setVal('r_tensor', this.params.r_tensor.toFixed(3));
    setVal('n_eff', this.params.n_eff.toFixed(3));
    setVal('sum_mnu_ev', `${this.params.sum_mnu_ev.toFixed(2)} eV`);
    setVal('a_lens', this.params.a_lens.toFixed(2));
  }

  private syncTabButtons(): void {
    syncRovingTablistState(Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-tab]')), (btn) => btn.dataset.tab === this.activeTab);
    this.el.querySelectorAll<HTMLElement>('[data-panel]').forEach((panel) => {
      panel.classList.toggle('active', panel.dataset.panel === this.activeTab);
    });
  }

  private scheduleAnalyze(delayMs = 55): void {
    if (this.fetchTimer !== null) {
      window.clearTimeout(this.fetchTimer);
      this.fetchTimer = null;
    }
    this.fetchTimer = window.setTimeout(() => {
      this.fetchTimer = null;
      void this.refreshAll(false);
    }, delayMs);
  }

  private buildRequestPayload(): Record<string, unknown> {
    return {
      preset: this.preset,
      h0: this.params.h0,
      omega_b_h2: this.params.omega_b_h2,
      omega_c_h2: this.params.omega_c_h2,
      n_s: this.params.n_s,
      ln10_as: this.params.ln10_as,
      tau_reio: this.params.tau_reio,
      r_tensor: this.params.r_tensor,
      n_eff: this.params.n_eff,
      sum_mnu_ev: this.params.sum_mnu_ev,
      a_lens: this.params.a_lens,
    };
  }

  private renderColdSkeletons(): void {
    if (this.lastError) return;
    if (this.kpiStripEl) {
      this.kpiStripEl.innerHTML = `<div style="grid-column:1 / -1">${renderSkeletonCardStack({
        label: 'Computing CMB acoustic geometry and power spectra metrics',
        cards: [
          { titleWidth: 44, lineWidths: [78, 56], compact: true },
          { titleWidth: 38, lineWidths: [72, 50], compact: true },
        ],
      })}</div>`;
    }
    if (this.geomTableBodyEl) {
      this.geomTableBodyEl.innerHTML = `<tr><td colspan="3">${renderSkeletonLines({
        label: 'Loading derived recombination and acoustic geometry',
        widths: [84, 72, 60],
        compact: true,
      })}</td></tr>`;
    }
    if (this.peaksTableBodyEl) {
      this.peaksTableBodyEl.innerHTML = `<tr><td colspan="4">${renderSkeletonLines({
        label: 'Loading acoustic Doppler peak atlas',
        widths: [82, 68, 58],
        compact: true,
      })}</td></tr>`;
    }
    if (this.scorecardBodyEl) {
      this.scorecardBodyEl.innerHTML = `<tr><td colspan="12">${renderSkeletonCardStack({
        label: 'Loading cosmological model survey scorecard',
        cards: [
          { titleWidth: 46, lineWidths: [86, 70] },
          { titleWidth: 40, lineWidths: [78, 64], compact: true },
        ],
      })}</td></tr>`;
    }
  }

  private clearColdSkeletonsOnError(): void {
    if (this.kpiStripEl && this.kpiStripEl.querySelector('.cgs-skeleton-stack')) {
      this.kpiStripEl.innerHTML = '';
    }
    if (this.geomTableBodyEl && this.geomTableBodyEl.querySelector('.cgs-skeleton-stack')) {
      this.geomTableBodyEl.innerHTML = '';
    }
    if (this.peaksTableBodyEl && this.peaksTableBodyEl.querySelector('.cgs-skeleton-stack')) {
      this.peaksTableBodyEl.innerHTML = '';
    }
    if (this.scorecardBodyEl && this.scorecardBodyEl.querySelector('.cgs-skeleton-stack')) {
      this.scorecardBodyEl.innerHTML = '';
    }
  }

  private async refreshAll(loadBenchmarks: boolean): Promise<void> {
    this.abortCtrl?.abort();
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;
    this.needsRefresh = false;
    const seq = ++this.reqSeq;
    this.lastError = null;
    if (!this.data) {
      this.renderColdSkeletons();
    }
    this.statusEl.textContent = 'Computing...';
    try {
      const tasks: Array<Promise<Response>> = [
        fetch(`${API_BASE}/api/cmb/analyze`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: ctrl.signal,
          body: JSON.stringify(this.buildRequestPayload()),
        }),
      ];
      if (loadBenchmarks || !this.benchmarks) {
        tasks.push(fetch(`${API_BASE}/api/cmb/benchmarks`, { signal: ctrl.signal }));
      }
      const resps = await Promise.all(tasks);
      if (ctrl.signal.aborted || seq !== this.reqSeq) return;

      if (!resps[0].ok) {
        throw new Error(`HTTP ${resps[0].status}`);
      }
      const analysis = (await resps[0].json()) as CmbSpectraResult;
      if (ctrl.signal.aborted || seq !== this.reqSeq) return;
      if (resps[1] && resps[1].ok) {
        const bench = (await resps[1].json()) as CmbBenchmarksBundle;
        if (ctrl.signal.aborted || seq !== this.reqSeq) return;
        this.benchmarks = bench;
      }
      this.data = analysis;
      this.lastError = null;
      this.statusEl.textContent = `${analysis.elapsed_ms.toFixed(1)} ms\u2003ℓ ≤ 4000`;
      this.renderKpiStrip();
      this.renderScorecardTab();
      this.updateDynamicBadges();
      this.redrawActiveTab();
    } catch (err) {
      if (ctrl.signal.aborted || seq !== this.reqSeq) return;
      this.lastError = err instanceof Error ? err.message : String(err);
      if (!this.data) {
        this.clearColdSkeletonsOnError();
      }
      this.statusEl.textContent = 'Error';
      this.opts.onNotify?.('CMB Spectra request failed', String(err));
    } finally {
      if (this.abortCtrl === ctrl) this.abortCtrl = null;
    }
  }

  private async handleExport(format: 'csv' | 'latex' | 'bibtex'): Promise<void> {
    try {
      const resp = await fetch(`${API_BASE}/api/cmb/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          format,
          params: this.buildRequestPayload(),
        }),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const payload = (await resp.json()) as {
        format: string;
        filename: string;
        content: string;
      };
      const mime =
        format === 'csv'
          ? 'text/csv;charset=utf-8'
          : 'text/plain;charset=utf-8';
      downloadTextFile(payload.content, payload.filename, mime);
      uisfx.play('click');
      this.opts.onNotify?.(`Exported ${payload.filename}`, 'CMB Power Spectra Lab');
    } catch (err) {
      this.opts.onNotify?.('CMB Export failed', String(err));
    }
  }

  private updateDynamicBadges(): void {
    if (!this.data) return;
    const setBadge = (slot: string, text: string) => {
      const el = this.el.querySelector<HTMLElement>(`[data-slot="${slot}"]`);
      if (el) el.textContent = text;
    };
    setBadge(
      'badge-tt',
      `ℓ₁ = ${this.data.ell_1.toFixed(0)}\u2003D₁ = ${this.data.dl_tt_peak1_uk2.toFixed(0)} μK²`,
    );
    setBadge(
      'badge-resid',
      `χ²/ν = ${this.data.chi2_red.toFixed(2)}\u2003ℓD = ${this.data.geometry.ell_d_silk.toFixed(0)}`,
    );
    setBadge('badge-te', `R* = ${this.data.geometry.r_baryon_star.toFixed(3)}\u2003Planck18 TE`);
    setBadge(
      'badge-ee',
      `τ = ${this.data.params.tau_reio.toFixed(4)}\u2003Bump ${this.data.ee_reio_bump_uk2.toFixed(3)} μK²`,
    );
    setBadge(
      'badge-bb',
      `r = ${this.data.params.r_tensor.toFixed(3)}\u2003BK18 < 0.036`,
    );
    setBadge(
      'badge-lens',
      `Σmν = ${this.data.params.sum_mnu_ev.toFixed(2)} eV\u2003σ₈ = ${this.data.geometry.sigma8.toFixed(3)}`,
    );
  }

  private renderKpiStrip(): void {
    if (!this.data) return;
    const d = this.data;
    const g = d.geometry;
    const chiClass = d.chi2_red <= 1.35 ? 'cmb-kpi-good' : '';
    const rLimitStatus = d.params.r_tensor <= 0.036 ? 'Below BK18 95% bound' : 'Exceeds BK18 95% bound';

    this.kpiStripEl.innerHTML = `
      <div class="cmb-kpi cmb-kpi-accent">
        <div class="cmb-kpi-label">Acoustic Angle 100<i>θ</i><sub>*</sub></div>
        <div class="cmb-kpi-val mono">${g.hundred_theta_star.toFixed(4)}</div>
        <div class="cmb-kpi-sub">ℓ<sub>A</sub> = ${g.ell_a.toFixed(1)}\u2003<i>r</i><sub>s</sub> = ${g.r_s_star_mpc.toFixed(1)} Mpc</div>
      </div>
      <div class="cmb-kpi">
        <div class="cmb-kpi-label">1st Doppler Peak ℓ<sub>1</sub></div>
        <div class="cmb-kpi-val mono">${d.ell_1.toFixed(0)}\u2003${d.dl_tt_peak1_uk2.toFixed(0)} μK<sup>2</sup></div>
        <div class="cmb-kpi-sub"><i>D</i><sub>1</sub>/<i>D</i><sub>2</sub> = ${d.peak1_to_peak2_ratio.toFixed(2)}\u2003<i>R</i><sub>*</sub> = ${g.r_baryon_star.toFixed(3)}</div>
      </div>
      <div class="cmb-kpi">
        <div class="cmb-kpi-label">Silk Damping ℓ<sub>D</sub></div>
        <div class="cmb-kpi-val mono">${g.ell_d_silk.toFixed(0)}</div>
        <div class="cmb-kpi-sub"><i>z</i><sub>*</sub> = ${g.z_star.toFixed(1)}\u2003<i>N</i><sub>eff</sub> = ${d.params.n_eff.toFixed(2)}</div>
      </div>
      <div class="cmb-kpi">
        <div class="cmb-kpi-label">Reionization <i>EE</i> Bump</div>
        <div class="cmb-kpi-val mono">${d.ee_reio_bump_uk2.toFixed(4)} μK<sup>2</sup></div>
        <div class="cmb-kpi-sub"><i>τ</i><sub>e</sub> = ${d.params.tau_reio.toFixed(4)}\u2003<i>z</i><sub>re</sub> = ${g.z_reio.toFixed(1)}</div>
      </div>
      <div class="cmb-kpi">
        <div class="cmb-kpi-label">Tensor <i>BB</i> (ℓ = 80)</div>
        <div class="cmb-kpi-val mono">${d.params.r_tensor > 0 ? fmtSciShort(d.bb_prim_ell80_uk2) + ' μK<sup>2</sup>' : '0 (Lensing Only)'}</div>
        <div class="cmb-kpi-sub">${escapeHtml(rLimitStatus)}</div>
      </div>
      <div class="cmb-kpi ${chiClass}">
        <div class="cmb-kpi-label">Planck18 Fit &amp; Lensing</div>
        <div class="cmb-kpi-val mono">χ<sup>2</sup><sub>red</sub> = ${d.chi2_red.toFixed(2)}</div>
        <div class="cmb-kpi-sub"><i>σ</i><sub>8</sub> = ${g.sigma8.toFixed(3)}\u2003<i>S</i><sub>8</sub> = ${g.s8_param.toFixed(3)}</div>
      </div>
    `;
  }

  private renderScorecardTab(): void {
    if (!this.data) return;
    const d = this.data;
    const g = d.geometry;

    const geomRows: Array<[string, string, string]> = [
      ['Recombination Redshift <i>z</i><sub>*</sub>', g.z_star.toFixed(2), 'Hu &amp; Sugiyama (1996) last-scattering surface'],
      ['Matter–Radiation Equality <i>z</i><sub>eq</sub>', g.z_eq.toFixed(0), 'Sets radiation driving &amp; early ISW peak boost'],
      ['Sound Horizon <i>r</i><sub>s</sub>(<i>z</i><sub>*</sub>)', `${g.r_s_star_mpc.toFixed(2)} Mpc`, 'Comoving acoustic standard ruler at decoupling'],
      ['Comoving Distance <i>D</i><sub>M</sub>(<i>z</i><sub>*</sub>)', `${g.d_m_star_mpc.toFixed(1)} Mpc`, 'Flat-geometry distance to last scattering'],
      ['Angular Diameter <i>D</i><sub>A</sub>(<i>z</i><sub>*</sub>)', `${g.d_a_star_mpc.toFixed(3)} Mpc`, 'Physical angular diameter distance at <i>z</i><sub>*</sub>'],
      ['Acoustic Angle 100<i>θ</i><sub>*</sub>', g.hundred_theta_star.toFixed(5), 'Sub-0.03% Planck geometric anchor'],
      ['Acoustic Multipole ℓ<sub>A</sub>', g.ell_a.toFixed(2), 'Fundamental harmonic spacing π / <i>θ</i><sub>*</sub>'],
      ['Baryon Loading <i>R</i><sub>*</sub>', g.r_baryon_star.toFixed(4), '3<i>ρ</i><sub>b</sub> / (4<i>ρ</i><sub>γ</sub>); boosts odd peaks 1, 3, 5'],
      ['Silk Damping Scale ℓ<sub>D</sub>', `${g.ell_d_silk.toFixed(1)} (<i>k</i><sub>D</sub> = ${g.k_d_silk_mpc_inv.toFixed(4)} Mpc<sup>−1</sup>)`, 'Photon diffusion cutoff probed by ACT / SPT-3G'],
      ['Clustering <i>σ</i><sub>8</sub> / <i>S</i><sub>8</sub>', `${g.sigma8.toFixed(4)} / ${g.s8_param.toFixed(4)}`, 'Suppressed by massive neutrino free-streaming'],
      ['Reionization Midpoint <i>z</i><sub>re</sub>', `${g.z_reio.toFixed(2)} (<i>τ</i><sub>e</sub> = ${d.params.tau_reio.toFixed(4)})`, 'Controls low-ℓ <i>EE</i> bump amplitude ∝ <i>τ</i><sub>e</sub><sup>2</sup>'],
      ['Slow-Roll Tensor Tilt <i>n</i><sub>t</sub>', `${g.n_tensor.toFixed(4)} (<i>r</i><sub>0.05</sub> = ${d.params.r_tensor.toFixed(3)})`, 'Single-field consistency relation <i>n</i><sub>t</sub> = −<i>r</i>/8'],
      ['Goodness of Fit χ<sup>2</sup><sub>red</sub>', `${d.chi2_red.toFixed(2)} (TT ${d.chi2_tt.toFixed(1)}, Pol ${d.chi2_pol.toFixed(1)}, Lens ${d.chi2_lens.toFixed(1)})`, 'Joint Planck 2018 TT + TE + EE + Lensing'],
    ];

    this.geomTableBodyEl.innerHTML = geomRows
      .map(
        ([label, val, desc]) => `
        <tr>
          <td>${label}</td>
          <td class="mono"><strong>${val}</strong></td>
          <td>${desc}</td>
        </tr>
      `,
      )
      .join('');

    this.peaksTableBodyEl.innerHTML = d.peak_markers
      .map(
        (pk) => `
        <tr>
          <td><strong>${escapeHtml(pk.label)}</strong></td>
          <td>${escapeHtml(pk.kind)}</td>
          <td class="mono">ℓ = ${pk.ell.toFixed(0)}</td>
          <td class="mono"><strong>${pk.dl_tt_uk2.toFixed(0)}</strong></td>
        </tr>
      `,
      )
      .join('');

    this.scorecardBodyEl.innerHTML = d.preset_scorecard
      .map((row) => {
        const isActive = row.preset_id === this.preset;
        const chiCls = row.chi2_red <= 1.35 ? 'cmb-sig-good' : 'cmb-sig-warn';
        return `
          <tr class="cmb-bench-click ${isActive ? 'cmb-row-highlight' : ''}" data-preset-row="${escapeHtml(row.preset_id)}" data-cursor="pointer" tabindex="0" role="button" aria-pressed="${isActive}">
            <td><strong>${escapeHtml(row.name)}</strong></td>
            <td class="mono">${row.h0.toFixed(2)}</td>
            <td class="mono">${row.n_eff.toFixed(2)}</td>
            <td class="mono">${row.sum_mnu_ev.toFixed(2)}</td>
            <td class="mono">${row.r_tensor.toFixed(3)}</td>
            <td class="mono">${row.hundred_theta_star.toFixed(4)}</td>
            <td class="mono">${row.ell_a.toFixed(1)}</td>
            <td class="mono">${row.ell_1.toFixed(0)}</td>
            <td class="mono">${row.dl_tt_peak1_uk2.toFixed(0)}</td>
            <td class="mono">${row.ell_d_silk.toFixed(0)}</td>
            <td class="mono">${row.sigma8.toFixed(3)}</td>
            <td class="mono ${chiCls}"><strong>${row.chi2_red.toFixed(2)}</strong></td>
          </tr>
        `;
      })
      .join('');

    this.scorecardBodyEl.querySelectorAll<HTMLTableRowElement>('[data-preset-row]').forEach((tr) => {
      const activate = () => {
        const pid = tr.dataset.presetRow as CmbPresetId;
        if (pid) {
          uisfx.play('click');
          this.applyPreset(pid);
        }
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

  private redrawActiveTab(): void {
    if (!this.data) return;
    if (this.activeTab === 'tt') {
      this.drawTtCanvas();
      this.drawResidCanvas();
    } else if (this.activeTab === 'pol') {
      this.drawTeCanvas();
      this.drawEeCanvas();
    } else if (this.activeTab === 'bb_lens') {
      this.drawBbCanvas();
      this.drawLensingCanvas();
    }
  }

  /** Hybrid Planck x-mapping: log10 for ell in [2, 30] (first 22% width), linear for ell in [30, ellMax]. */
  private makeHybridEllMapper(
    x0: number,
    plotW: number,
    ellSplit: number,
    ellMax: number,
    splitFrac = 0.22,
  ): (ell: number) => number {
    const logMin = Math.log10(2);
    const logSplit = Math.log10(ellSplit);
    const splitX = x0 + plotW * splitFrac;
    const linW = plotW * (1 - splitFrac);
    return (ell: number) => {
      const clamped = Math.max(2, Math.min(ellMax, ell));
      if (clamped <= ellSplit) {
        const t = (Math.log10(clamped) - logMin) / (logSplit - logMin);
        return x0 + t * (plotW * splitFrac);
      }
      const t = (clamped - ellSplit) / (ellMax - ellSplit);
      return splitX + t * linW;
    };
  }

  private drawTtCanvas(): void {
    const setup = setupHiDpiCanvas(this.ttCanvas);
    if (!setup || !this.data) return;
    const { ctx, w, h } = setup;
    const theme = getPlotTheme();
    const d = this.data;

    ctx.fillStyle = theme.panelBg;
    ctx.fillRect(0, 0, w, h);

    const padL = 58;
    const padR = 16;
    const padT = 34;
    const padB = 42;
    const plotW = Math.max(120, w - padL - padR);
    const plotH = Math.max(120, h - padT - padB);

    const ellSplit = 30;
    const ellMax = 3500;
    const xMap = this.makeHybridEllMapper(padL, plotW, ellSplit, ellMax, 0.22);

    const maxPeak = Math.max(6300, d.dl_tt_peak1_uk2 * 1.15);
    const yMax = Math.ceil(maxPeak / 1000) * 1000;
    const yMin = 0;
    const yMap = (val: number) =>
      padT + plotH - ((Math.max(yMin, Math.min(yMax, val)) - yMin) / (yMax - yMin)) * plotH;

    // Silk diffusion damping shaded band (ell >= ell_D)
    const xSilk = xMap(d.geometry.ell_d_silk);
    ctx.fillStyle = theme.shadeSilk;
    ctx.fillRect(xSilk, padT, padL + plotW - xSilk, plotH);

    // Hybrid split vertical guide at ell = 30
    const xSplit = xMap(ellSplit);
    ctx.save();
    ctx.strokeStyle = theme.border;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(xSplit, padT);
    ctx.lineTo(xSplit, padT + plotH);
    ctx.stroke();
    ctx.restore();

    // Grid lines
    ctx.strokeStyle = theme.grid;
    ctx.lineWidth = 1;
    const yStep = yMax <= 7000 ? 1000 : 2000;
    for (let yv = yStep; yv < yMax; yv += yStep) {
      const py = yMap(yv);
      ctx.beginPath();
      ctx.moveTo(padL, py);
      ctx.lineTo(padL + plotW, py);
      ctx.stroke();
    }
    const xTicks = [2, 10, 30, 500, 1000, 1500, 2000, 2500, 3000, 3500];
    for (const xt of xTicks) {
      const px = xMap(xt);
      ctx.beginPath();
      ctx.moveTo(px, padT);
      ctx.lineTo(px, padT + plotH);
      ctx.stroke();
    }

    // Silk damping label
    ctx.fillStyle = theme.violet;
    ctx.font = `600 10px ${UI_SANS}`;
    ctx.textAlign = 'left';
    ctx.fillText(`Silk Damping (ℓ > ${d.geometry.ell_d_silk.toFixed(0)})`, Math.min(xSilk + 6, padL + plotW - 125), padT + 15);

    // Region tags for log vs linear
    ctx.fillStyle = theme.textMuted;
    ctx.font = `500 9.5px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('SW + ISW (log ℓ)', (padL + xSplit) * 0.5, padT + plotH - 8);

    // Planck18 fiducial dashed reference
    if (this.showPlanckRef) {
      ctx.save();
      ctx.strokeStyle = theme.slate;
      ctx.lineWidth = 1.3;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      let started = false;
      for (const pt of d.spectra) {
        if (pt.ell > ellMax) break;
        const px = xMap(pt.ell);
        const py = yMap(pt.dl_tt_planck18_uk2);
        if (!started) {
          ctx.moveTo(px, py);
          started = true;
        } else {
          ctx.lineTo(px, py);
        }
      }
      ctx.stroke();
      ctx.restore();
    }

    // Unlensed TT curve (shows lensing smoothing controlled by A_L)
    if (this.showForecasts) {
      ctx.save();
      ctx.strokeStyle = theme.orange;
      ctx.globalAlpha = 0.65;
      ctx.lineWidth = 1.25;
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      let started = false;
      for (const pt of d.spectra) {
        if (pt.ell > ellMax) break;
        const px = xMap(pt.ell);
        const py = yMap(pt.dl_tt_unlensed_uk2);
        if (!started) {
          ctx.moveTo(px, py);
          started = true;
        } else {
          ctx.lineTo(px, py);
        }
      }
      ctx.stroke();
      ctx.restore();
    }

    // Observational bandpowers: Planck18, ACT DR6, SPT-3G
    if (this.showObsData && this.benchmarks) {
      const drawSeries = (
        pts: CmbBandpowerPoint[],
        color: string,
        shape: 'circle' | 'square' | 'diamond',
      ) => {
        ctx.strokeStyle = color;
        ctx.fillStyle = color;
        ctx.lineWidth = 1.1;
        for (const p of pts) {
          if (p.ell > ellMax) continue;
          const px = xMap(p.ell);
          const py = yMap(p.value);
          const pyLo = yMap(p.value - p.err_low);
          const pyHi = yMap(p.value + p.err_high);
          ctx.beginPath();
          ctx.moveTo(px, pyLo);
          ctx.lineTo(px, pyHi);
          ctx.stroke();
          if (shape === 'circle') {
            ctx.beginPath();
            ctx.arc(px, py, 2.7, 0, Math.PI * 2);
            ctx.fill();
          } else if (shape === 'square') {
            ctx.fillRect(px - 2.4, py - 2.4, 4.8, 4.8);
          } else {
            ctx.beginPath();
            ctx.moveTo(px, py - 3.2);
            ctx.lineTo(px + 3.2, py);
            ctx.lineTo(px, py + 3.2);
            ctx.lineTo(px - 3.2, py);
            ctx.closePath();
            ctx.fill();
          }
        }
      };
      drawSeries(this.benchmarks.planck18_tt, theme.cyan, 'circle');
      drawSeries(this.benchmarks.act_dr6_tt, theme.emerald, 'square');
      drawSeries(this.benchmarks.spt3g_tt, theme.violet, 'diamond');
    }

    // Active lensed D_l^TT curve
    ctx.strokeStyle = theme.accent;
    ctx.lineWidth = 2.3;
    ctx.beginPath();
    let started = false;
    for (const pt of d.spectra) {
      if (pt.ell > ellMax) break;
      const px = xMap(pt.ell);
      const py = yMap(pt.dl_tt_uk2);
      if (!started) {
        ctx.moveTo(px, py);
        started = true;
      } else {
        ctx.lineTo(px, py);
      }
    }
    ctx.stroke();

    // Acoustic peak annotations l1..l5
    ctx.font = `600 9.5px ${UI_SANS}`;
    ctx.textAlign = 'center';
    for (const pk of d.peak_markers) {
      if (pk.ell > ellMax) continue;
      const px = xMap(pk.ell);
      const py = yMap(pk.dl_tt_uk2);
      ctx.fillStyle = theme.accent;
      ctx.beginPath();
      ctx.arc(px, py, 3.2, 0, Math.PI * 2);
      ctx.fill();
      const subDigit = ['\u2081', '\u2082', '\u2083', '\u2084', '\u2085'][pk.order - 1] ?? String(pk.order);
      ctx.fillStyle = theme.text;
      ctx.fillText(`\u2113${subDigit}`, px, Math.max(padT + 11, py - 8));
    }

    // Frame border
    ctx.strokeStyle = theme.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, plotW, plotH);

    // Axis ticks & labels
    ctx.fillStyle = theme.textSec;
    ctx.font = `500 10px ${UI_SANS}`;
    ctx.textAlign = 'right';
    for (let yv = 0; yv <= yMax; yv += yStep) {
      ctx.fillText(String(yv), padL - 7, yMap(yv) + 3.5);
    }
    ctx.textAlign = 'center';
    for (const xt of [2, 10, 30, 500, 1000, 1500, 2000, 2500, 3000, 3500]) {
      ctx.fillText(String(xt), xMap(xt), padT + plotH + 15);
    }

    ctx.fillStyle = theme.text;
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.fillText('Multipole Moment \u2113 (log \u2113 \u2264 30, linear \u2113 > 30)', padL + plotW * 0.5, h - 8);

    ctx.save();
    ctx.translate(15, padT + plotH * 0.5);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.fillText('D\u2113 TT [\u03bcK\u00b2]', 0, 0);
    ctx.restore();

    // Compact legend along top
    const legendItems: Array<[string, string, boolean]> = [
      ['Active Lensed TT', theme.accent, false],
      ['Unlensed TT', theme.orange, true],
      ['Planck18', theme.cyan, false],
      ['ACT DR6', theme.emerald, false],
      ['SPT-3G', theme.violet, false],
    ];
    this.drawInlineLegend(ctx, padL, 14, legendItems, theme);
  }

  private drawResidCanvas(): void {
    const setup = setupHiDpiCanvas(this.residCanvas);
    if (!setup || !this.data) return;
    const { ctx, w, h } = setup;
    const theme = getPlotTheme();
    const d = this.data;

    ctx.fillStyle = theme.panelBg;
    ctx.fillRect(0, 0, w, h);

    const padL = 56;
    const padR = 16;
    const padT = 34;
    const padB = 42;
    const plotW = Math.max(120, w - padL - padR);
    const plotH = Math.max(120, h - padT - padB);

    const ellSplit = 30;
    const ellMax = 3500;
    const xMap = this.makeHybridEllMapper(padL, plotW, ellSplit, ellMax, 0.22);

    // Compute dynamic symmetric y-range (minimum +/-12%, capped at +/-80%)
    let maxAbs = 12;
    for (const pt of d.spectra) {
      if (pt.ell <= ellMax) {
        maxAbs = Math.max(maxAbs, Math.abs(pt.tt_frac_resid_pct));
      }
    }
    const yBound = Math.min(80, Math.ceil((maxAbs * 1.18) / 5) * 5);
    const yMap = (val: number) =>
      padT + plotH - ((Math.max(-yBound, Math.min(yBound, val)) + yBound) / (2 * yBound)) * plotH;

    // +/- 2% Planck calibration precision band
    ctx.fillStyle = theme.shadeBand;
    const pyP2 = yMap(2);
    const pyM2 = yMap(-2);
    ctx.fillRect(padL, pyP2, plotW, pyM2 - pyP2);

    // Grid
    ctx.strokeStyle = theme.grid;
    ctx.lineWidth = 1;
    const step = yBound <= 20 ? 5 : yBound <= 45 ? 10 : 20;
    for (let yv = -yBound; yv <= yBound; yv += step) {
      const py = yMap(yv);
      ctx.beginPath();
      ctx.moveTo(padL, py);
      ctx.lineTo(padL + plotW, py);
      ctx.stroke();
    }
    for (const xt of [2, 10, 30, 500, 1000, 1500, 2000, 2500, 3000, 3500]) {
      const px = xMap(xt);
      ctx.beginPath();
      ctx.moveTo(px, padT);
      ctx.lineTo(px, padT + plotH);
      ctx.stroke();
    }

    // Zero reference line (Planck 2018 fiducial)
    ctx.save();
    ctx.strokeStyle = theme.slate;
    ctx.lineWidth = 1.4;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(padL, yMap(0));
    ctx.lineTo(padL + plotW, yMap(0));
    ctx.stroke();
    ctx.restore();

    // Helper to look up Planck18 baseline at ell
    const lookupP18 = (ell: number): number => {
      let best = d.spectra[0];
      let bestDist = Infinity;
      for (const s of d.spectra) {
        const dist = Math.abs(s.ell - ell);
        if (dist < bestDist) {
          bestDist = dist;
          best = s;
        }
      }
      return Math.max(1e-3, best.dl_tt_planck18_uk2);
    };

    // Observational bandpower residuals vs Planck18 baseline (clipped cleanly to plot frame)
    if (this.showObsData && this.benchmarks) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(padL, padT, plotW, plotH);
      ctx.clip();
      const drawResPts = (pts: CmbBandpowerPoint[], color: string) => {
        ctx.strokeStyle = color;
        ctx.fillStyle = color;
        ctx.lineWidth = 1.05;
        for (const p of pts) {
          if (p.ell < 30 || p.ell > ellMax) continue;
          const base = lookupP18(p.ell);
          const pct = (100 * (p.value - base)) / base;
          const errPct = (100 * p.err_high) / base;
          if (errPct > yBound * 1.4) continue;
          const px = xMap(p.ell);
          const py = yMap(pct);
          const pyLo = yMap(pct - errPct);
          const pyHi = yMap(pct + errPct);
          ctx.globalAlpha = errPct > 10 ? 0.55 : 0.85;
          ctx.beginPath();
          ctx.moveTo(px, pyLo);
          ctx.lineTo(px, pyHi);
          ctx.stroke();
          ctx.globalAlpha = 0.92;
          ctx.beginPath();
          ctx.arc(px, py, 2.4, 0, Math.PI * 2);
          ctx.fill();
        }
      };
      drawResPts(this.benchmarks.planck18_tt, theme.cyan);
      drawResPts(this.benchmarks.act_dr6_tt, theme.emerald);
      drawResPts(this.benchmarks.spt3g_tt, theme.violet);
      ctx.restore();
    }

    // Active model fractional residual curve (clipped cleanly)
    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, plotW, plotH);
    ctx.clip();
    ctx.strokeStyle = theme.accent;
    ctx.lineWidth = 2.3;
    ctx.beginPath();
    let started = false;
    for (const pt of d.spectra) {
      if (pt.ell > ellMax) break;
      const px = xMap(pt.ell);
      const py = yMap(pt.tt_frac_resid_pct);
      if (!started) {
        ctx.moveTo(px, py);
        started = true;
      } else {
        ctx.lineTo(px, py);
      }
    }
    ctx.stroke();
    ctx.restore();

    // Frame
    ctx.strokeStyle = theme.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, plotW, plotH);

    // Callout summarizing peak fractional shift (with crisp pill backdrop)
    const maxShift = d.spectra
      .filter((p) => p.ell >= 30 && p.ell <= 2500)
      .reduce((acc, p) => (Math.abs(p.tt_frac_resid_pct) > Math.abs(acc) ? p.tt_frac_resid_pct : acc), 0);
    const pillText = `Peak Acoustic Residual: ${fmtSignedPct(maxShift, 1)}`;
    ctx.font = `600 10px ${UI_SANS}`;
    const pillW = ctx.measureText(pillText).width + 12;
    ctx.fillStyle = theme.panelBg;
    ctx.fillRect(padL + plotW - pillW - 6, padT + 4, pillW, 17);
    ctx.strokeStyle = theme.border;
    ctx.lineWidth = 0.8;
    ctx.strokeRect(padL + plotW - pillW - 6, padT + 4, pillW, 17);
    ctx.fillStyle = theme.textSec;
    ctx.textAlign = 'right';
    ctx.fillText(pillText, padL + plotW - 12, padT + 16);

    // Axis ticks & labels
    ctx.fillStyle = theme.textSec;
    ctx.font = `500 10px ${UI_SANS}`;
    ctx.textAlign = 'right';
    for (let yv = -yBound; yv <= yBound; yv += step) {
      const label = yv > 0 ? `+${yv}%` : yv < 0 ? `\u2212${Math.abs(yv)}%` : '0%';
      ctx.fillText(label, padL - 7, yMap(yv) + 3.5);
    }
    ctx.textAlign = 'center';
    for (const xt of [2, 10, 30, 500, 1000, 1500, 2000, 2500, 3000, 3500]) {
      ctx.fillText(String(xt), xMap(xt), padT + plotH + 15);
    }

    ctx.fillStyle = theme.text;
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.fillText('Multipole Moment \u2113', padL + plotW * 0.5, h - 8);

    ctx.save();
    ctx.translate(14, padT + plotH * 0.5);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.fillText('\u0394D\u2113 TT / D\u2113 Planck18 [%]', 0, 0);
    ctx.restore();

    this.drawInlineLegend(
      ctx,
      padL,
      14,
      [
        ['Active Model Residual', theme.accent, false],
        ['Planck18 Baseline (0%)', theme.slate, true],
        ['Planck18 Data', theme.cyan, false],
        ['ACT / SPT', theme.emerald, false],
      ],
      theme,
    );
  }

  private drawTeCanvas(): void {
    const setup = setupHiDpiCanvas(this.teCanvas);
    if (!setup || !this.data) return;
    const { ctx, w, h } = setup;
    const theme = getPlotTheme();
    const d = this.data;

    ctx.fillStyle = theme.panelBg;
    ctx.fillRect(0, 0, w, h);

    const padL = 56;
    const padR = 16;
    const padT = 34;
    const padB = 42;
    const plotW = Math.max(120, w - padL - padR);
    const plotH = Math.max(120, h - padT - padB);

    const ellMin = 2;
    const ellMax = 2100;
    const xMap = (ell: number) => padL + ((Math.max(ellMin, Math.min(ellMax, ell)) - ellMin) / (ellMax - ellMin)) * plotW;

    let maxAbs = 145;
    for (const pt of d.spectra) {
      if (pt.ell <= ellMax) maxAbs = Math.max(maxAbs, Math.abs(pt.dl_te_uk2) * 1.15);
    }
    const yBound = Math.ceil(maxAbs / 30) * 30;
    const yMap = (val: number) =>
      padT + plotH - ((Math.max(-yBound, Math.min(yBound, val)) + yBound) / (2 * yBound)) * plotH;

    // Grid
    ctx.strokeStyle = theme.grid;
    ctx.lineWidth = 1;
    const yStep = yBound <= 180 ? 30 : 50;
    for (let yv = -yBound; yv <= yBound; yv += yStep) {
      const py = yMap(yv);
      ctx.beginPath();
      ctx.moveTo(padL, py);
      ctx.lineTo(padL + plotW, py);
      ctx.stroke();
    }
    for (const xt of [200, 500, 800, 1100, 1400, 1700, 2000]) {
      const px = xMap(xt);
      ctx.beginPath();
      ctx.moveTo(px, padT);
      ctx.lineTo(px, padT + plotH);
      ctx.stroke();
    }

    // Zero correlation line
    ctx.strokeStyle = theme.border;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(padL, yMap(0));
    ctx.lineTo(padL + plotW, yMap(0));
    ctx.stroke();

    // Planck 2018 TE data
    if (this.showObsData && this.benchmarks) {
      ctx.strokeStyle = theme.cyan;
      ctx.fillStyle = theme.cyan;
      ctx.lineWidth = 1.15;
      for (const p of this.benchmarks.planck18_te) {
        if (p.ell > ellMax) continue;
        const px = xMap(p.ell);
        const py = yMap(p.value);
        ctx.beginPath();
        ctx.moveTo(px, yMap(p.value - p.err_low));
        ctx.lineTo(px, yMap(p.value + p.err_high));
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(px, py, 2.8, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Active TE curve
    ctx.strokeStyle = theme.accent;
    ctx.lineWidth = 2.3;
    ctx.beginPath();
    let started = false;
    for (const pt of d.spectra) {
      if (pt.ell > ellMax) break;
      const px = xMap(pt.ell);
      const py = yMap(pt.dl_te_uk2);
      if (!started) {
        ctx.moveTo(px, py);
        started = true;
      } else {
        ctx.lineTo(px, py);
      }
    }
    ctx.stroke();

    // Annotate key anti-correlation trough (~145) & positive peak (~310)
    const pt145 = d.spectra.find((p) => Math.abs(p.ell - 145) < 4);
    const pt310 = d.spectra.find((p) => Math.abs(p.ell - 310) < 4);
    ctx.font = `600 9.5px ${UI_SANS}`;
    if (pt145) {
      ctx.fillStyle = theme.rose;
      ctx.textAlign = 'left';
      ctx.fillText(`Anti-correlation (\u2113 \u2248 145)`, xMap(155), Math.min(padT + plotH - 8, yMap(pt145.dl_te_uk2) + 14));
    }
    if (pt310) {
      ctx.fillStyle = theme.emerald;
      ctx.textAlign = 'left';
      ctx.fillText(`Peak (\u2113 \u2248 310)`, xMap(325), Math.max(padT + 14, yMap(pt310.dl_te_uk2) - 8));
    }

    // Frame
    ctx.strokeStyle = theme.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, plotW, plotH);

    // Axis labels
    ctx.fillStyle = theme.textSec;
    ctx.font = `500 10px ${UI_SANS}`;
    ctx.textAlign = 'right';
    for (let yv = -yBound; yv <= yBound; yv += yStep) {
      const lbl = yv < 0 ? `\u2212${Math.abs(yv)}` : String(yv);
      ctx.fillText(lbl, padL - 7, yMap(yv) + 3.5);
    }
    ctx.textAlign = 'center';
    for (const xt of [200, 500, 800, 1100, 1400, 1700, 2000]) {
      ctx.fillText(String(xt), xMap(xt), padT + plotH + 15);
    }

    ctx.fillStyle = theme.text;
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.fillText('Multipole Moment \u2113', padL + plotW * 0.5, h - 8);

    ctx.save();
    ctx.translate(14, padT + plotH * 0.5);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.fillText('D\u2113 TE [\u03bcK\u00b2]', 0, 0);
    ctx.restore();

    this.drawInlineLegend(
      ctx,
      padL,
      14,
      [
        ['Active TE Cross-Spectrum', theme.accent, false],
        ['Planck 2018 TE Data', theme.cyan, false],
      ],
      theme,
    );
  }

  private drawEeCanvas(): void {
    const setup = setupHiDpiCanvas(this.eeCanvas);
    if (!setup || !this.data) return;
    const { ctx, w, h } = setup;
    const theme = getPlotTheme();
    const d = this.data;

    ctx.fillStyle = theme.panelBg;
    ctx.fillRect(0, 0, w, h);

    const padL = 56;
    const padR = 16;
    const padT = 34;
    const padB = 42;
    const plotW = Math.max(120, w - padL - padR);
    const plotH = Math.max(120, h - padT - padB);

    const logXMin = Math.log10(2);
    const logXMax = Math.log10(2500);
    const logYMin = -2.5; // 3e-3 uK^2
    const logYMax = 2.0; // 100 uK^2
    const xMap = (ell: number) =>
      padL + ((Math.log10(Math.max(2, Math.min(2500, ell))) - logXMin) / (logXMax - logXMin)) * plotW;
    const yMap = (val: number) =>
      padT + plotH - ((Math.log10(Math.max(1e-3, val)) - logYMin) / (logYMax - logYMin)) * plotH;

    // Highlight low-ell reionization bump band (ell = 2 to 15)
    ctx.fillStyle = theme.shadeReio;
    ctx.fillRect(xMap(2), padT, xMap(15) - xMap(2), plotH);

    // Grid
    ctx.strokeStyle = theme.grid;
    ctx.lineWidth = 1;
    for (const xt of [2, 5, 10, 30, 100, 300, 1000, 2000]) {
      const px = xMap(xt);
      ctx.beginPath();
      ctx.moveTo(px, padT);
      ctx.lineTo(px, padT + plotH);
      ctx.stroke();
    }
    for (const ye of [-2, -1, 0, 1, 2]) {
      const py = yMap(Math.pow(10, ye));
      ctx.beginPath();
      ctx.moveTo(padL, py);
      ctx.lineTo(padL + plotW, py);
      ctx.stroke();
    }

    // Reionization bump callout
    ctx.fillStyle = theme.cyan;
    ctx.font = `600 9.5px ${UI_SANS}`;
    ctx.textAlign = 'left';
    ctx.fillText('Reionization Bump', xMap(2.3), padT + 15);
    ctx.fillStyle = theme.textMuted;
    ctx.font = `500 9px ${UI_SANS}`;
    ctx.fillText(`(\u03c4 = ${d.params.tau_reio.toFixed(4)}, \u221d \u03c4\u00b2)`, xMap(2.3), padT + 27);

    // Planck18 EE data
    if (this.showObsData && this.benchmarks) {
      ctx.strokeStyle = theme.cyan;
      ctx.fillStyle = theme.cyan;
      ctx.lineWidth = 1.15;
      for (const p of this.benchmarks.planck18_ee) {
        if (p.ell > 2500) continue;
        const px = xMap(p.ell);
        const py = yMap(p.value);
        const pyLo = yMap(Math.max(1e-3, p.value - p.err_low));
        const pyHi = yMap(p.value + p.err_high);
        ctx.beginPath();
        ctx.moveTo(px, pyLo);
        ctx.lineTo(px, pyHi);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(px, py, 2.7, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Active EE curve
    ctx.strokeStyle = theme.accent;
    ctx.lineWidth = 2.3;
    ctx.beginPath();
    let started = false;
    for (const pt of d.spectra) {
      if (pt.ell > 2500) break;
      const px = xMap(pt.ell);
      const py = yMap(Math.max(1e-3, pt.dl_ee_uk2));
      if (!started) {
        ctx.moveTo(px, py);
        started = true;
      } else {
        ctx.lineTo(px, py);
      }
    }
    ctx.stroke();

    // Frame
    ctx.strokeStyle = theme.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, plotW, plotH);

    // Ticks
    ctx.fillStyle = theme.textSec;
    ctx.font = `500 10px ${UI_SANS}`;
    ctx.textAlign = 'right';
    const yLabels: Array<[number, string]> = [
      [0.01, '0.01'],
      [0.1, '0.1'],
      [1, '1'],
      [10, '10'],
      [100, '100'],
    ];
    for (const [val, lbl] of yLabels) {
      ctx.fillText(lbl, padL - 7, yMap(val) + 3.5);
    }
    ctx.textAlign = 'center';
    for (const xt of [2, 5, 10, 30, 100, 300, 1000, 2000]) {
      ctx.fillText(String(xt), xMap(xt), padT + plotH + 15);
    }

    ctx.fillStyle = theme.text;
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.fillText('Multipole Moment \u2113 (log scale)', padL + plotW * 0.5, h - 8);

    ctx.save();
    ctx.translate(14, padT + plotH * 0.5);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.fillText('D\u2113 EE [\u03bcK\u00b2]', 0, 0);
    ctx.restore();

    this.drawInlineLegend(
      ctx,
      padL,
      14,
      [
        ['Active EE Auto-Spectrum', theme.accent, false],
        ['Planck 2018 EE Data', theme.cyan, false],
      ],
      theme,
    );
  }

  private drawBbCanvas(): void {
    const setup = setupHiDpiCanvas(this.bbCanvas);
    if (!setup || !this.data) return;
    const { ctx, w, h } = setup;
    const theme = getPlotTheme();
    const d = this.data;

    ctx.fillStyle = theme.panelBg;
    ctx.fillRect(0, 0, w, h);

    const padL = 58;
    const padR = 16;
    const padT = 34;
    const padB = 42;
    const plotW = Math.max(120, w - padL - padR);
    const plotH = Math.max(120, h - padT - padB);

    const logXMin = Math.log10(2);
    const logXMax = Math.log10(3000);
    const logYMin = -5.0; // 1e-5 uK^2
    const logYMax = -0.6; // 0.25 uK^2
    const xMap = (ell: number) =>
      padL + ((Math.log10(Math.max(2, Math.min(3000, ell))) - logXMin) / (logXMax - logXMin)) * plotW;
    const yMap = (val: number) =>
      padT + plotH - ((Math.log10(Math.max(1e-5, Math.min(0.25, val))) - logYMin) / (logYMax - logYMin)) * plotH;

    // Grid
    ctx.strokeStyle = theme.grid;
    ctx.lineWidth = 1;
    for (const xt of [2, 5, 10, 30, 80, 200, 500, 1000, 2500]) {
      const px = xMap(xt);
      ctx.beginPath();
      ctx.moveTo(px, padT);
      ctx.lineTo(px, padT + plotH);
      ctx.stroke();
    }
    for (const ye of [-5, -4, -3, -2, -1]) {
      const py = yMap(Math.pow(10, ye));
      ctx.beginPath();
      ctx.moveTo(padL, py);
      ctx.lineTo(padL + plotW, py);
      ctx.stroke();
    }

    // Forecast curves: LiteBIRD (emerald dashed) & CMB-S4 (violet dashed)
    if (this.showForecasts && this.benchmarks) {
      const drawForecast = (
        getter: (pt: CmbForecastPoint) => number,
        color: string,
        dash: number[],
      ) => {
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.45;
        ctx.setLineDash(dash);
        ctx.beginPath();
        let started = false;
        for (const fp of this.benchmarks!.bb_forecasts) {
          const val = getter(fp);
          if (val <= 1e-5 || val >= 0.22) {
            started = false;
            continue;
          }
          const px = xMap(fp.ell);
          const py = yMap(val);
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
      drawForecast((p) => p.litebird_bb_1sigma_uk2, theme.emerald, [6, 3]);
      drawForecast((p) => p.cmbs4_bb_1sigma_uk2, theme.violet, [3, 3]);
    }

    // Gravitational lensing B-modes (always present even at r = 0)
    ctx.save();
    ctx.strokeStyle = theme.cyan;
    ctx.lineWidth = 1.8;
    ctx.setLineDash([5, 3]);
    ctx.beginPath();
    let started = false;
    for (const pt of d.spectra) {
      if (pt.ell > 3000 || pt.dl_bb_lens_uk2 < 1e-5) continue;
      const px = xMap(pt.ell);
      const py = yMap(pt.dl_bb_lens_uk2);
      if (!started) {
        ctx.moveTo(px, py);
        started = true;
      } else {
        ctx.lineTo(px, py);
      }
    }
    ctx.stroke();
    ctx.restore();

    // Primordial Tensor B-modes (only when r > 0)
    if (d.params.r_tensor > 1e-5) {
      ctx.strokeStyle = theme.rose;
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      started = false;
      for (const pt of d.spectra) {
        if (pt.ell > 600 || pt.dl_bb_prim_uk2 < 1e-5) continue;
        const px = xMap(pt.ell);
        const py = yMap(pt.dl_bb_prim_uk2);
        if (!started) {
          ctx.moveTo(px, py);
          started = true;
        } else {
          ctx.lineTo(px, py);
        }
      }
      ctx.stroke();
    }

    // Total BB curve
    ctx.strokeStyle = theme.accent;
    ctx.lineWidth = 2.3;
    ctx.beginPath();
    started = false;
    for (const pt of d.spectra) {
      if (pt.ell > 3000 || pt.dl_bb_uk2 < 1e-5) continue;
      const px = xMap(pt.ell);
      const py = yMap(pt.dl_bb_uk2);
      if (!started) {
        ctx.moveTo(px, py);
        started = true;
      } else {
        ctx.lineTo(px, py);
      }
    }
    ctx.stroke();

    // BICEP/Keck BK18 bandpowers & upper limits
    if (this.showObsData && this.benchmarks) {
      ctx.strokeStyle = theme.orange;
      ctx.fillStyle = theme.orange;
      ctx.lineWidth = 1.25;
      for (const p of this.benchmarks.bicep_keck_bk18_bb) {
        const px = xMap(p.ell);
        const py = yMap(p.value);
        if (p.is_upper_limit) {
          // Downward 95% upper-limit arrow
          ctx.beginPath();
          ctx.moveTo(px - 4, py);
          ctx.lineTo(px + 4, py);
          ctx.moveTo(px, py);
          ctx.lineTo(px, py + 11);
          ctx.lineTo(px - 3, py + 7);
          ctx.moveTo(px, py + 11);
          ctx.lineTo(px + 3, py + 7);
          ctx.stroke();
        } else {
          ctx.beginPath();
          ctx.moveTo(px, yMap(Math.max(1e-5, p.value - p.err_low)));
          ctx.lineTo(px, yMap(p.value + p.err_high));
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(px, py, 2.8, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    // Feature labels
    ctx.font = `600 9.5px ${UI_SANS}`;
    ctx.fillStyle = theme.cyan;
    ctx.textAlign = 'center';
    ctx.fillText('Lensing Peak (\u2113 \u2248 1000)', xMap(980), yMap(0.068));

    if (d.params.r_tensor > 1e-5) {
      ctx.fillStyle = theme.rose;
      ctx.textAlign = 'left';
      ctx.fillText(`Primordial (r = ${d.params.r_tensor.toFixed(3)})`, xMap(3.2), yMap(Math.max(3e-5, d.bb_prim_ell80_uk2 * 1.45)));
    } else {
      ctx.fillStyle = theme.textMuted;
      ctx.textAlign = 'left';
      ctx.fillText('Raise r0.05 slider to inspect tensor B-modes', xMap(3.0), padT + 20);
    }

    // Frame
    ctx.strokeStyle = theme.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, plotW, plotH);

    // Axis labels
    ctx.fillStyle = theme.textSec;
    ctx.font = `500 10px ${UI_SANS}`;
    ctx.textAlign = 'right';
    const yLbls: Array<[number, string]> = [
      [1e-5, '10\u207b\u2075'],
      [1e-4, '10\u207b\u2074'],
      [1e-3, '10\u207b\u00b3'],
      [1e-2, '10\u207b\u00b2'],
      [1e-1, '0.1'],
    ];
    for (const [val, lbl] of yLbls) {
      ctx.fillText(lbl, padL - 7, yMap(val) + 3.5);
    }
    ctx.textAlign = 'center';
    for (const xt of [2, 5, 10, 30, 80, 200, 500, 1000, 2500]) {
      ctx.fillText(String(xt), xMap(xt), padT + plotH + 15);
    }

    ctx.fillStyle = theme.text;
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.fillText('Multipole Moment \u2113 (log scale)', padL + plotW * 0.5, h - 8);

    ctx.save();
    ctx.translate(14, padT + plotH * 0.5);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.fillText('D\u2113 BB [\u03bcK\u00b2]', 0, 0);
    ctx.restore();

    this.drawInlineLegend(
      ctx,
      padL,
      14,
      [
        ['Total BB', theme.accent, false],
        ['Primordial', theme.rose, false],
        ['Lensing', theme.cyan, true],
        ['BK18', theme.orange, false],
        ['LiteBIRD / S4', theme.emerald, true],
      ],
      theme,
    );
  }

  private drawLensingCanvas(): void {
    const setup = setupHiDpiCanvas(this.lensCanvas);
    if (!setup || !this.data) return;
    const { ctx, w, h } = setup;
    const theme = getPlotTheme();
    const d = this.data;

    ctx.fillStyle = theme.panelBg;
    ctx.fillRect(0, 0, w, h);

    const padL = 58;
    const padR = 16;
    const padT = 34;
    const padB = 42;
    const plotW = Math.max(120, w - padL - padR);
    const plotH = Math.max(120, h - padT - padB);

    const logXMin = Math.log10(8);
    const logXMax = Math.log10(2000);
    const logYMin = -2.0; // 0.01 x 10^-7
    const logYMax = 0.55; // 3.5 x 10^-7
    const xMap = (ell: number) =>
      padL + ((Math.log10(Math.max(8, Math.min(2000, ell))) - logXMin) / (logXMax - logXMin)) * plotW;
    const yMap = (valScaled1e7: number) =>
      padT +
      plotH -
      ((Math.log10(Math.max(0.01, Math.min(3.5, valScaled1e7))) - logYMin) / (logYMax - logYMin)) *
        plotH;

    // Neutrino free-streaming suppression band (L >= 115)
    ctx.fillStyle = theme.shadeSilk;
    ctx.fillRect(xMap(115), padT, padL + plotW - xMap(115), plotH);

    // Grid
    ctx.strokeStyle = theme.grid;
    ctx.lineWidth = 1;
    for (const xt of [10, 20, 40, 100, 200, 400, 1000, 2000]) {
      const px = xMap(xt);
      ctx.beginPath();
      ctx.moveTo(px, padT);
      ctx.lineTo(px, padT + plotH);
      ctx.stroke();
    }
    for (const yv of [0.02, 0.05, 0.1, 0.2, 0.5, 1.0, 2.0]) {
      const py = yMap(yv);
      ctx.beginPath();
      ctx.moveTo(padL, py);
      ctx.lineTo(padL + plotW, py);
      ctx.stroke();
    }

    // Planck18 fiducial lensing curve
    if (this.showPlanckRef) {
      ctx.save();
      ctx.strokeStyle = theme.slate;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      let started = false;
      for (const pt of d.spectra) {
        if (pt.ell < 8 || pt.ell > 2000) continue;
        const px = xMap(pt.ell);
        const py = yMap(pt.cl_phiphi_planck18 * 1e7);
        if (!started) {
          ctx.moveTo(px, py);
          started = true;
        } else {
          ctx.lineTo(px, py);
        }
      }
      ctx.stroke();
      ctx.restore();
    }

    // Planck 2018 & ACT DR6 lensing bandpowers
    if (this.showObsData && this.benchmarks) {
      const drawLensPts = (pts: CmbBandpowerPoint[], color: string, isSq: boolean) => {
        ctx.strokeStyle = color;
        ctx.fillStyle = color;
        ctx.lineWidth = 1.15;
        for (const p of pts) {
          if (p.ell < 8 || p.ell > 2000) continue;
          const px = xMap(p.ell);
          const v7 = p.value * 1e7;
          const eLo7 = p.err_low * 1e7;
          const eHi7 = p.err_high * 1e7;
          ctx.beginPath();
          ctx.moveTo(px, yMap(Math.max(0.01, v7 - eLo7)));
          ctx.lineTo(px, yMap(v7 + eHi7));
          ctx.stroke();
          if (isSq) {
            ctx.fillRect(px - 2.6, yMap(v7) - 2.6, 5.2, 5.2);
          } else {
            ctx.beginPath();
            ctx.arc(px, yMap(v7), 2.8, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      };
      drawLensPts(this.benchmarks.planck18_lensing, theme.cyan, false);
      drawLensPts(this.benchmarks.act_dr6_lensing, theme.emerald, true);
    }

    // Active lensing curve
    ctx.strokeStyle = theme.accent;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    let started = false;
    for (const pt of d.spectra) {
      if (pt.ell < 8 || pt.ell > 2000) continue;
      const px = xMap(pt.ell);
      const py = yMap(pt.cl_phiphi_l4_2pi * 1e7);
      if (!started) {
        ctx.moveTo(px, py);
        started = true;
      } else {
        ctx.lineTo(px, py);
      }
    }
    ctx.stroke();

    // Annotations
    ctx.font = `600 9.5px ${UI_SANS}`;
    ctx.fillStyle = theme.violet;
    ctx.textAlign = 'left';
    ctx.fillText('Neutrino Free-Streaming Regime (L > 115)', xMap(125), padT + 15);
    ctx.fillStyle = theme.textMuted;
    ctx.font = `500 9px ${UI_SANS}`;
    const p400 = d.spectra.find((p) => Math.abs(p.ell - 400) < 10);
    if (p400 && p400.cl_phiphi_planck18 > 0) {
      const pct = 100 * (p400.cl_phiphi_l4_2pi / p400.cl_phiphi_planck18 - 1);
      ctx.fillText(`L = 400 shift vs Planck18: ${fmtSignedPct(pct, 1)}`, xMap(125), padT + 27);
    }

    // Frame
    ctx.strokeStyle = theme.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, plotW, plotH);

    // Axis labels
    ctx.fillStyle = theme.textSec;
    ctx.font = `500 10px ${UI_SANS}`;
    ctx.textAlign = 'right';
    for (const [yv, lbl] of [
      [0.02, '0.02'],
      [0.05, '0.05'],
      [0.1, '0.1'],
      [0.2, '0.2'],
      [0.5, '0.5'],
      [1.0, '1.0'],
      [2.0, '2.0'],
    ] as Array<[number, string]>) {
      ctx.fillText(lbl, padL - 7, yMap(yv) + 3.5);
    }
    ctx.textAlign = 'center';
    for (const xt of [10, 20, 40, 100, 200, 400, 1000, 2000]) {
      ctx.fillText(String(xt), xMap(xt), padT + plotH + 15);
    }

    ctx.fillStyle = theme.text;
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.fillText('Lensing Multipole L (log scale)', padL + plotW * 0.5, h - 8);

    ctx.save();
    ctx.translate(14, padT + plotH * 0.5);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.fillText('10\u2077 L\u00b2(L+1)\u00b2 C\u03c6\u03c6 / (2\u03c0)', 0, 0);
    ctx.restore();

    this.drawInlineLegend(
      ctx,
      padL,
      14,
      [
        ['Active Lensing', theme.accent, false],
        ['Planck18 Fiducial', theme.slate, true],
        ['Planck18 Lens', theme.cyan, false],
        ['ACT DR6 Lens', theme.emerald, false],
      ],
      theme,
    );
  }

  private drawInlineLegend(
    ctx: CanvasRenderingContext2D,
    xStart: number,
    yCenter: number,
    items: Array<[string, string, boolean]>,
    theme: PlotTheme,
  ): void {
    ctx.font = `500 10px ${UI_SANS}`;
    ctx.textAlign = 'left';
    let x = xStart;
    for (const [label, color, dashed] of items) {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      if (dashed) ctx.setLineDash([4, 2.5]);
      ctx.beginPath();
      ctx.moveTo(x, yCenter);
      ctx.lineTo(x + 14, yCenter);
      ctx.stroke();
      ctx.restore();

      ctx.fillStyle = theme.textSec;
      ctx.fillText(label, x + 18, yCenter + 3.5);
      x += 26 + ctx.measureText(label).width;
    }
  }

}
