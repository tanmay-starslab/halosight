import '../styles/grb-afterglow-modal.css';
import { API_BASE } from '../api/client';
import { store } from '../state/store';
import { drawMathText, escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { setupHiDpiCanvas } from '../utils/canvasHiDpi';
import { downloadTextFile } from '../lib/exportUtils';
import { UI_SANS, UI_MONO } from '../utils/typography';
import { getPlotTheme } from '../utils/plotTheme';
import { fmtSci } from '../utils/safeFormat';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
export type GrbTabId = 'lightcurves' | 'sed' | 'closure' | 'benchmarks';
export type GrbPresetId =
  | 'grb170817a_gw'
  | 'grb221009a_boat'
  | 'grb190114c_tev'
  | 'grb130427a'
  | 'grb090510_short';
export type MediumKindId = 'ism' | 'wind';
export type JetStructureId = 'gaussian' | 'power_law' | 'top_hat';

interface GrbPresetSpec {
  id: GrbPresetId;
  name: string;
  short_label: string;
  grb_class: string;
  medium_kind: MediumKindId;
  density_k: number;
  jet_structure: JetStructureId;
  log10_ek_iso_erg: number;
  log10_n0_or_astar: number;
  electron_p: number;
  log10_eps_e: number;
  log10_eps_b: number;
  theta_j_deg: number;
  theta_v_deg: number;
  gamma_0: number;
  redshift: number;
  sed_epoch_days: number;
  prompt_log10_eiso_erg: number;
  prompt_epi_kev: number;
  reference: string;
  notes: string;
}

interface GrbLightCurvePoint {
  t_days: number;
  f_radio_3ghz_mjy: number;
  f_submm_100ghz_mjy: number;
  f_optical_r_mjy: number;
  f_xray_1kev_mjy: number;
  f_gev_1gev_mjy: number;
  f_tev_1tev_mjy: number;
  f_radio_on_axis_mjy: number;
  gamma_core: number;
  nu_a_hz: number;
  nu_m_hz: number;
  nu_c_hz: number;
  compton_y: number;
}

interface JetAngularPoint {
  theta_deg: number;
  e_iso_erg: number;
  e_norm: number;
  gamma_0_theta: number;
  doppler_at_sed_epoch: number;
  doppler_at_peak: number;
}

interface GrbSedPoint {
  freq_hz: number;
  f_nu_syn_mjy: number;
  f_nu_ssc_mjy: number;
  f_nu_total_mjy: number;
  nu_fnu_syn_cgs: number;
  nu_fnu_ssc_intrinsic_cgs: number;
  nu_fnu_ssc_obs_cgs: number;
  nu_fnu_total_obs_cgs: number;
  ebl_tau: number;
}

interface ObservatorySensitivity {
  name: string;
  freq_min_hz: number;
  freq_max_hz: number;
  nu_fnu_limit_cgs: number;
}

interface ClosureRelationEntry {
  regime_id: string;
  regime_label: string;
  medium: string;
  cooling_regime: string;
  spectral_segment: string;
  beta_formula: string;
  alpha_formula: string;
  beta_val: number;
  alpha_val: number;
  delta_alpha_jet_break: number;
  alpha_post_jet_break: number;
}

interface ClosureTrackPoint {
  p: number;
  beta_slow_opt: number;
  alpha_ism_slow_opt: number;
  alpha_wind_slow_opt: number;
  beta_above_nuc: number;
  alpha_above_nuc: number;
  alpha_post_jb_edge_ism: number;
  alpha_post_jb_spread: number;
}

interface AmatiGrbPoint {
  id: string;
  name: string;
  grb_class: string;
  redshift: number;
  log10_eiso_erg: number;
  epi_kev: number;
  has_vhe_tev: boolean;
  is_off_axis: boolean;
  reference: string;
}

interface Gw170817ObsPoint {
  t_days: number;
  band: string;
  freq_hz: number;
  flux_mjy: number;
  flux_err_mjy: number;
  instrument: string;
}

interface GrbBenchmarkRow {
  preset_id: GrbPresetId;
  name: string;
  grb_class: string;
  medium: string;
  redshift: number;
  d_l_mpc: number;
  log10_ek_iso_erg: number;
  log10_e_true_erg: number;
  theta_j_deg: number;
  theta_v_deg: number;
  t_jet_days: number;
  t_peak_radio_days: number;
  peak_radio_mjy: number;
  peak_xray_cgs: number;
  compton_y_1d: number;
  reference: string;
}

interface GrbBibtexRef {
  key: string;
  citation: string;
  bibtex: string;
}

interface GrbBenchmarksBundle {
  presets: GrbPresetSpec[];
  amati_catalog: AmatiGrbPoint[];
  gw170817_obs_points: Gw170817ObsPoint[];
  observatories: ObservatorySensitivity[];
  bibtex_refs: GrbBibtexRef[];
}

interface GrbAfterglowResult {
  preset_id: GrbPresetId;
  preset_name: string;
  grb_class: string;
  medium_kind: MediumKindId;
  medium_label: string;
  density_k: number;
  jet_structure: JetStructureId;
  jet_structure_label: string;
  log10_ek_iso_erg: number;
  log10_n0_or_astar: number;
  electron_p: number;
  eps_e: number;
  eps_b: number;
  theta_j_deg: number;
  theta_v_deg: number;
  gamma_0: number;
  redshift: number;
  d_l_mpc: number;
  sed_epoch_days: number;
  beaming_factor_fb: number;
  log10_e_true_erg: number;
  t_dec_days: number;
  t_jet_days: number;
  t_nr_days: number;
  t_peak_radio_days: number;
  peak_radio_3ghz_mjy: number;
  peak_xray_1kev_mjy: number;
  gamma_at_sed_epoch: number;
  nu_a_at_sed_hz: number;
  nu_m_at_sed_hz: number;
  nu_c_at_sed_hz: number;
  cooling_regime_at_sed: string;
  compton_y_at_sed: number;
  delta_alpha_jet_break: number;
  alpha_xray_sed: number;
  beta_xray_sed: number;
  alpha_opt_sed: number;
  beta_opt_sed: number;
  alpha_late_radio: number;
  active_prompt_log10_eiso: number;
  active_prompt_epi_kev: number;
  light_curves: GrbLightCurvePoint[];
  jet_profile: JetAngularPoint[];
  sed: GrbSedPoint[];
  observatories: ObservatorySensitivity[];
  closure_table: ClosureRelationEntry[];
  closure_tracks: ClosureTrackPoint[];
  amati_catalog: AmatiGrbPoint[];
  gw170817_obs_points: Gw170817ObsPoint[];
  benchmark_scorecard: GrbBenchmarkRow[];
  elapsed_ms: number;
}

export interface GrbAfterglowModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}

function fmtFreq(hz: number): string {
  if (!Number.isFinite(hz) || hz <= 0) return '0 Hz';
  if (hz >= 1e24) return `${(hz / 2.418e26).toFixed(2)} TeV`;
  if (hz >= 1e17) return `${(hz / 2.418e17).toFixed(2)} keV`;
  if (hz >= 1e12) return `${(hz / 1e12).toFixed(1)} THz`;
  if (hz >= 1e9) return `${(hz / 1e9).toFixed(2)} GHz`;
  return `${(hz / 1e6).toFixed(1)} MHz`;
}

function fmtDays(d: number): string {
  if (!Number.isFinite(d)) return '0 d';
  if (d < 0.05) return `${(d * 24.0).toFixed(2)} hr`;
  if (d < 10.0) return `${d.toFixed(2)} d`;
  if (d < 1000.0) return `${d.toFixed(1)} d`;
  return `${(d / 365.25).toFixed(1)} yr`;
}

function fmtSuperExp(exp: number): string {
  const map: Record<string, string> = {
    '-': '\u207b',
    '0': '\u2070',
    '1': '\u00b9',
    '2': '\u00b2',
    '3': '\u00b3',
    '4': '\u2074',
    '5': '\u2075',
    '6': '\u2076',
    '7': '\u2077',
    '8': '\u2078',
    '9': '\u2079',
  };
  return `10${String(Math.round(exp))
    .split('')
    .map((c) => map[c] ?? c)
    .join('')}`;
}

export class GrbAfterglowModal {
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
  private activeTab: GrbTabId = 'lightcurves';

  private preset: GrbPresetId = 'grb170817a_gw';
  private mediumKind: MediumKindId = 'ism';
  private jetStructure: JetStructureId = 'gaussian';
  private log10EkIso = 52.48;
  private log10Density = -3.0;
  private electronP = 2.17;
  private log10EpsE = -1.0;
  private log10EpsB = -3.0;
  private thetaJDeg = 4.5;
  private thetaVDeg = 22.0;
  private gamma0 = 250.0;
  private redshift = 0.0099;
  private log10SedEpoch = Math.log10(155.0);

  private showGwObs = true;
  private showOnAxisRef = true;
  private showObservatories = true;
  private showEblAtten = true;

  private data: GrbAfterglowResult | null = null;
  private benchmarks: GrbBenchmarksBundle | null = null;
  private fetchTimer: number | null = null;
  private reqSeq = 0;

  private statusEl!: HTMLElement;
  private presetSelect!: HTMLSelectElement;
  private mediumSelect!: HTMLSelectElement;
  private structureSelect!: HTMLSelectElement;
  private densityLabelEl!: HTMLElement;
  private kpiStripEl!: HTMLElement;

  private lcCanvas!: HTMLCanvasElement;
  private jetCanvas!: HTMLCanvasElement;
  private sedCanvas!: HTMLCanvasElement;
  private nuCanvas!: HTMLCanvasElement;
  private closureCanvas!: HTMLCanvasElement;
  private amatiCanvas!: HTMLCanvasElement;

  private benchBodyEl!: HTMLElement;
  private budgetCardEl!: HTMLElement;
  private refsCardEl!: HTMLElement;

  private resizeObserver: ResizeObserver | null = null;
  private abortCtrl: AbortController | null = null;
  private benchAbortCtrl: AbortController | null = null;
  private unsubStore: (() => void) | null = null;

  constructor(private opts: GrbAfterglowModalOptions = {}) {
    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop grb-backdrop';
    this.el.setAttribute('aria-hidden', 'true');
    this.render();
    this.bindEvents();

    this.unsubStore = store.subscribe((_state, changed) => {
      if (this.openFlag && changed.has('theme')) {
        this.renderActiveTabVisuals();
      }
    });
  }

  isOpen(): boolean {
    return this.openFlag;
  }

  open(): void {
    (this._focusTrap ??= new ModalFocusTrap(this.el)).activate();
    if (this.openFlag) return;
    this.openFlag = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    uisfx.play('popover-open');
    this.attachResizeObserver();
    if (!this.benchmarks) {
      void this.loadBenchmarks();
    }
    void this.fetchAnalysis();
      this._bindRovingTablists();
  }

  close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!this.openFlag) return;
    this.openFlag = false;
    this.cancelPendingRequests();
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    if (!opts?.silent) uisfx.play('popover-close');
    this.detachResizeObserver();
    this.opts.onClose?.();
  }

  destroy(): void {
    this._unbindRovingTablists();
    this.openFlag = false;
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.cancelPendingRequests();
    this.detachResizeObserver();
    this.unsubStore?.();
    this.unsubStore = null;
  }

  dispose(): void {
    this.destroy();
  }

  private cancelPendingRequests(): void {
    if (this.fetchTimer !== null) {
      window.clearTimeout(this.fetchTimer);
      this.fetchTimer = null;
    }
    this.abortCtrl?.abort();
    this.abortCtrl = null;
    this.benchAbortCtrl?.abort();
    this.benchAbortCtrl = null;
    this.reqSeq += 1;
  }

  private render(): void {
    this.el.innerHTML = `
      <div class="grb-card" role="dialog" aria-modal="true" aria-label="GRB Relativistic Jets and Afterglow Observatory">
        <div class="grb-header">
          <div class="grb-header-left">
            <span class="grb-header-icon">${iconSvg('shockwave', 14)}</span>
            <h2 class="grb-title">GRB Relativistic Jets &amp; Afterglow Observatory</h2>
            <span class="grb-status mono" data-slot="status" role="status" aria-live="polite">Ready</span>
          </div>
          <div class="grb-header-controls">
            <div class="grb-select-wrap">
              <label class="grb-ctrl-label" for="grb-preset-select">GRB Preset</label>
              <select id="grb-preset-select" class="grb-select" data-slot="preset-select" data-cursor="pointer">
                <option value="grb170817a_gw">GRB 170817A / GW170817 (Off-Axis BNS)</option>
                <option value="grb221009a_boat">GRB 221009A (BOAT 10&#x2075;&#x2075; erg VHE)</option>
                <option value="grb190114c_tev">GRB 190114C (MAGIC TeV SSC)</option>
                <option value="grb130427a">GRB 130427A (Wolf-Rayet Wind)</option>
                <option value="grb090510_short">GRB 090510 (On-Axis Short GeV)</option>
              </select>
            </div>
            <button class="grb-btn" type="button" data-action="export-csv" data-cursor="pointer" data-tooltip="Download multi-band afterglow light curves as RFC-4180 CSV">CSV</button>
            <button class="grb-btn" type="button" data-action="export-latex" data-cursor="pointer" data-tooltip="Download ApJ deluxetable* LaTeX GRB energetics scorecard">ApJ LaTeX</button>
            <button class="grb-btn" type="button" data-action="export-bibtex" data-cursor="pointer" data-tooltip="Download ADS BibTeX references">BibTeX</button>
            <button class="grb-btn" type="button" data-action="reset" data-cursor="pointer" data-tooltip="Reset sliders to active preset values">Reset</button>
            <button class="grb-close-btn" type="button" data-action="close" data-cursor="pointer" aria-label="Close Observatory">
              ${iconSvg('close', 14)}
            </button>
          </div>
        </div>

        <div class="grb-tabs" role="tablist" aria-label="GRB Afterglow Observatory Views">
          <button class="grb-tab-btn active" type="button" role="tab" tabindex="0" aria-selected="true" data-tab="lightcurves" data-cursor="pointer">
            1. Multi-Band Light Curves &amp; Off-Axis Jet
          </button>
          <button class="grb-tab-btn" type="button" role="tab" tabindex="-1" aria-selected="false" data-tab="sed" data-cursor="pointer">
            2. Broadband Synchrotron + SSC SED
          </button>
          <button class="grb-tab-btn" type="button" role="tab" tabindex="-1" aria-selected="false" data-tab="closure" data-cursor="pointer">
            3. Closure Relations (&#945;-&#946;) &amp; Amati Plane
          </button>
          <button class="grb-tab-btn" type="button" role="tab" tabindex="-1" aria-selected="false" data-tab="benchmarks" data-cursor="pointer">
            4. GRB Benchmarks &amp; Relativistic Budget
          </button>
        </div>

        <div class="grb-body">
          <aside class="grb-sidebar">
            <div class="grb-section-head">Fireball &amp; Circumburst Medium</div>

            <div class="grb-field-row">
              <label class="grb-field-label" for="grb-medium-select">Circumburst Profile</label>
              <select id="grb-medium-select" class="grb-select grb-select-full" data-slot="medium-select" data-cursor="pointer">
                <option value="ism">Uniform ISM (k = 0)</option>
                <option value="wind">Stellar Wind (k = 2)</option>
              </select>
            </div>

            <div class="grb-field-row">
              <label class="grb-field-label" for="grb-structure-select">Jet Angular Profile</label>
              <select id="grb-structure-select" class="grb-select grb-select-full" data-slot="structure-select" data-cursor="pointer">
                <option value="gaussian">Gaussian Structured Jet</option>
                <option value="power_law">Power-Law Structured Jet</option>
                <option value="top_hat">Uniform Top-Hat Jet</option>
              </select>
            </div>

            <div class="grb-slider-row">
              <div class="grb-slider-head">
                <span>log<sub>10</sub> E<sub>K,iso</sub></span>
                <span class="mono" data-val="logEk">52.48 erg</span>
              </div>
              <input type="range" min="49.0" max="55.5" step="0.05" value="52.48" data-param="logEk" data-cursor="pointer" aria-label="Log10 Isotropic Kinetic Energy" />
            </div>

            <div class="grb-slider-row">
              <div class="grb-slider-head">
                <span data-slot="density-label">log<sub>10</sub> n<sub>0</sub></span>
                <span class="mono" data-val="logDens">-3.00 cm<sup>-3</sup></span>
              </div>
              <input type="range" min="-5.0" max="2.0" step="0.05" value="-3.0" data-param="logDens" data-cursor="pointer" aria-label="Log10 Circumburst Density" />
            </div>

            <div class="grb-slider-row">
              <div class="grb-slider-head">
                <span>Initial Lorentz &#915;<sub>0</sub></span>
                <span class="mono" data-val="gamma0">250</span>
              </div>
              <input type="range" min="30" max="1000" step="10" value="250" data-param="gamma0" data-cursor="pointer" aria-label="Initial Bulk Lorentz Factor" />
            </div>

            <div class="grb-section-head">Jet Geometry &amp; Viewing Angle</div>

            <div class="grb-slider-row">
              <div class="grb-slider-head">
                <span>Jet Core Angle &#952;<sub>j</sub></span>
                <span class="mono" data-val="thetaJ">4.5&#176;</span>
              </div>
              <input type="range" min="0.8" max="20.0" step="0.1" value="4.5" data-param="thetaJ" data-cursor="pointer" aria-label="Jet Half-Opening Angle" />
            </div>

            <div class="grb-slider-row">
              <div class="grb-slider-head">
                <span>Viewing Angle &#952;<sub>v</sub></span>
                <span class="mono" data-val="thetaV">22.0&#176;</span>
              </div>
              <input type="range" min="0.0" max="45.0" step="0.5" value="22.0" data-param="thetaV" data-cursor="pointer" aria-label="Observer Viewing Angle" />
            </div>

            <div class="grb-slider-row">
              <div class="grb-slider-head">
                <span>Redshift z</span>
                <span class="mono" data-val="redshift">0.0099</span>
              </div>
              <input type="range" min="0.005" max="4.5" step="0.005" value="0.0099" data-param="redshift" data-cursor="pointer" aria-label="Cosmological Redshift" />
            </div>

            <div class="grb-section-head">Shock Microphysics &amp; SED Epoch</div>

            <div class="grb-slider-row">
              <div class="grb-slider-head">
                <span>Electron Index p</span>
                <span class="mono" data-val="electronP">2.17</span>
              </div>
              <input type="range" min="2.05" max="2.90" step="0.01" value="2.17" data-param="electronP" data-cursor="pointer" aria-label="Electron Power-Law Index" />
            </div>

            <div class="grb-slider-row">
              <div class="grb-slider-head">
                <span>log<sub>10</sub> &#949;<sub>e</sub></span>
                <span class="mono" data-val="logEpsE">-1.00</span>
              </div>
              <input type="range" min="-3.0" max="-0.3" step="0.05" value="-1.0" data-param="logEpsE" data-cursor="pointer" aria-label="Log10 Electron Energy Fraction" />
            </div>

            <div class="grb-slider-row">
              <div class="grb-slider-head">
                <span>log<sub>10</sub> &#949;<sub>B</sub></span>
                <span class="mono" data-val="logEpsB">-3.00</span>
              </div>
              <input type="range" min="-5.5" max="-0.5" step="0.05" value="-3.0" data-param="logEpsB" data-cursor="pointer" aria-label="Log10 Magnetic Energy Fraction" />
            </div>

            <div class="grb-slider-row">
              <div class="grb-slider-head">
                <span>SED Epoch t<sub>obs</sub></span>
                <span class="mono" data-val="sedEpoch">155.0 d</span>
              </div>
              <input type="range" min="-2.0" max="2.8" step="0.02" value="2.19" data-param="sedEpoch" data-cursor="pointer" aria-label="SED Snapshot Observer Epoch" />
            </div>

            <div class="grb-toggles">
              <label class="grb-check" data-cursor="pointer">
                <input type="checkbox" checked data-toggle="gwObs" data-cursor="pointer" />
                <span>GW170817 VLA / Chandra Data</span>
              </label>
              <label class="grb-check" data-cursor="pointer">
                <input type="checkbox" checked data-toggle="onAxisRef" data-cursor="pointer" />
                <span>On-Axis 3 GHz Reference</span>
              </label>
              <label class="grb-check" data-cursor="pointer">
                <input type="checkbox" checked data-toggle="observatories" data-cursor="pointer" />
                <span>VLA / Rubin / Swift / CTA Limits</span>
              </label>
              <label class="grb-check" data-cursor="pointer">
                <input type="checkbox" checked data-toggle="eblAtten" data-cursor="pointer" />
                <span>EBL TeV Attenuation</span>
              </label>
            </div>

            <div class="grb-physics-box">
              <div class="grb-physics-title">Relativistic Fireball Engine</div>
              <div class="grb-physics-line">Blandford-McKee ISM (k = 0) &amp; Wind (k = 2)</div>
              <div class="grb-physics-line">EATS concentric-ring Doppler beaming &#948;(&#952;, &#966;, t)</div>
              <div class="grb-physics-line">Granot &amp; Sari (2002) + Sari &amp; Esin SSC TeV</div>
            </div>
          </aside>

          <main class="grb-main">
            <div class="grb-kpi-strip" data-slot="kpi-strip"></div>

            <!-- Tab 1: Multi-Band Light Curves & Off-Axis Jet -->
            <section class="grb-panel active" data-panel="lightcurves">
              <div class="grb-grid-2">
                <div class="grb-canvas-card">
                  <div class="grb-card-head">
                    <span class="grb-card-title">Multi-Band Light Curves (3 GHz to 1 TeV)</span>
                    <span class="grb-badge mono" data-badge="lc-badge">Off-Axis Peak</span>
                  </div>
                  <div class="grb-canvas-wrap grb-tall-wrap">
                    <canvas role="img" class="grb-canvas" data-canvas="lightcurves" data-cursor="crosshair" aria-label="Grb Afterglow lightcurves plot"></canvas>
                  </div>
                </div>
                <div class="grb-canvas-card">
                  <div class="grb-card-head">
                    <span class="grb-card-title">Structured Jet E(&#952;), &#915;<sub>0</sub>(&#952;) &amp; Doppler &#948;(&#952;)</span>
                    <span class="grb-badge mono" data-badge="jet-badge">Gaussian Core</span>
                  </div>
                  <div class="grb-canvas-wrap grb-tall-wrap">
                    <canvas role="img" class="grb-canvas" data-canvas="jet" data-cursor="crosshair" aria-label="Grb Afterglow jet plot"></canvas>
                  </div>
                </div>
              </div>
            </section>

            <!-- Tab 2: Broadband Synchrotron + SSC SED -->
            <section class="grb-panel" data-panel="sed">
              <div class="grb-grid-2">
                <div class="grb-canvas-card">
                  <div class="grb-card-head">
                    <span class="grb-card-title">Broadband Synchrotron + SSC SED (1 GHz to 10 TeV)</span>
                    <span class="grb-badge mono" data-badge="sed-badge">t = 155 d</span>
                  </div>
                  <div class="grb-canvas-wrap grb-tall-wrap">
                    <canvas role="img" class="grb-canvas" data-canvas="sed" data-cursor="crosshair" aria-label="Grb Afterglow SED plot"></canvas>
                  </div>
                </div>
                <div class="grb-canvas-card">
                  <div class="grb-card-head">
                    <span class="grb-card-title">Characteristic Synchrotron Breaks &#957;<sub>a</sub>(t), &#957;<sub>m</sub>(t), &#957;<sub>c</sub>(t)</span>
                    <span class="grb-badge mono" data-badge="nu-badge">Slow Cooling</span>
                  </div>
                  <div class="grb-canvas-wrap grb-tall-wrap">
                    <canvas role="img" class="grb-canvas" data-canvas="nu" data-cursor="crosshair" aria-label="Grb Afterglow nu plot"></canvas>
                  </div>
                </div>
              </div>
            </section>

            <!-- Tab 3: Closure Relations (alpha-beta) & Amati Plane -->
            <section class="grb-panel" data-panel="closure">
              <div class="grb-grid-2">
                <div class="grb-canvas-card">
                  <div class="grb-card-head">
                    <span class="grb-card-title">Synchrotron Closure Relations (&#945; vs &#946;: ISM, Wind &amp; Jet Break)</span>
                    <span class="grb-badge mono" data-badge="closure-badge">F<sub>&#957;</sub> ~ t<sup>-&#945;</sup> &#957;<sup>-&#946;</sup></span>
                  </div>
                  <div class="grb-canvas-wrap grb-tall-wrap">
                    <canvas role="img" class="grb-canvas" data-canvas="closure" data-cursor="crosshair" aria-label="Grb Afterglow closure plot"></canvas>
                  </div>
                </div>
                <div class="grb-canvas-card">
                  <div class="grb-card-head">
                    <span class="grb-card-title">Amati Classification Plane (E<sub>p,i</sub> vs E<sub>iso</sub>: Long vs Short GRBs)</span>
                    <span class="grb-badge mono" data-badge="amati-badge">14 Landmark GRBs</span>
                  </div>
                  <div class="grb-canvas-wrap grb-tall-wrap">
                    <canvas role="img" class="grb-canvas" data-canvas="amati" data-cursor="crosshair" aria-label="Grb Afterglow amati plot"></canvas>
                  </div>
                </div>
              </div>
            </section>

            <!-- Tab 4: GRB Benchmarks & Relativistic Budget -->
            <section class="grb-panel" data-panel="benchmarks">
              <div class="grb-table-card">
                <div class="grb-card-head">
                  <span class="grb-card-title">Curated Observational GRB Benchmarks (GW170817, BOAT 221009A, MAGIC 190114C, 130427A, 090510)</span>
                  <span class="grb-badge mono">Click any row to load GRB</span>
                </div>
                <div class="grb-table-scroll">
                  <table class="grb-table">
                    <thead>
                      <tr>
                        <th>GRB Target</th>
                        <th>Class</th>
                        <th>Medium</th>
                        <th>z</th>
                        <th>d<sub>L</sub> (Mpc)</th>
                        <th>log E<sub>K,iso</sub></th>
                        <th>log E<sub>true</sub></th>
                        <th>&#952;<sub>j</sub> / &#952;<sub>v</sub></th>
                        <th>t<sub>j</sub></th>
                        <th>t<sub>peak,3GHz</sub></th>
                        <th>F<sub>3GHz,pk</sub></th>
                        <th>Y<sub>IC</sub>(1d)</th>
                        <th>Reference</th>
                      </tr>
                    </thead>
                    <tbody data-slot="bench-tbody"></tbody>
                  </table>
                </div>
              </div>
              <div class="grb-grid-2">
                <div class="grb-diag-card" data-slot="budget-card"></div>
                <div class="grb-diag-card" data-slot="refs-card"></div>
              </div>
            </section>
          </main>
        </div>
      </div>
    `;

    this.statusEl = this.el.querySelector('[data-slot="status"]')!;
    this.presetSelect = this.el.querySelector('[data-slot="preset-select"]')!;
    this.mediumSelect = this.el.querySelector('[data-slot="medium-select"]')!;
    this.structureSelect = this.el.querySelector('[data-slot="structure-select"]')!;
    this.densityLabelEl = this.el.querySelector('[data-slot="density-label"]')!;
    this.kpiStripEl = this.el.querySelector('[data-slot="kpi-strip"]')!;
    this.benchBodyEl = this.el.querySelector('[data-slot="bench-tbody"]')!;
    this.budgetCardEl = this.el.querySelector('[data-slot="budget-card"]')!;
    this.refsCardEl = this.el.querySelector('[data-slot="refs-card"]')!;

    this.lcCanvas = this.el.querySelector('[data-canvas="lightcurves"]')!;
    this.jetCanvas = this.el.querySelector('[data-canvas="jet"]')!;
    this.sedCanvas = this.el.querySelector('[data-canvas="sed"]')!;
    this.nuCanvas = this.el.querySelector('[data-canvas="nu"]')!;
    this.closureCanvas = this.el.querySelector('[data-canvas="closure"]')!;
    this.amatiCanvas = this.el.querySelector('[data-canvas="amati"]')!;
    this.renderColdSkeletons();
  }

  private renderColdSkeletons(): void {
    if (!this.data) {
      this.kpiStripEl.innerHTML = `<div style="grid-column:1 / -1">${renderSkeletonCardStack({
        label: 'Loading GRB relativistic jet and afterglow telemetry',
        cards: [{ titleWidth: 44, lineWidths: [78, 56], compact: true }],
      })}</div>`;
      this.benchBodyEl.innerHTML = `<tr><td colspan="13">${renderSkeletonCardStack({
        label: 'Loading GRB afterglow benchmarks',
        cards: [
          { titleWidth: 46, lineWidths: [82], compact: true },
          { titleWidth: 38, lineWidths: [74], compact: true },
        ],
      })}</td></tr>`;
      this.budgetCardEl.innerHTML = renderSkeletonLines({
        label: 'Computing GRB relativistic energetics and closure relations',
        widths: [56, 86, 72, 64],
        includeTitle: true,
      });
    }
    if (!this.benchmarks && this.benchAbortCtrl !== null) {
      this.refsCardEl.innerHTML = renderSkeletonLines({
        label: 'Loading ADS literature references',
        widths: [60, 88, 74, 62],
        includeTitle: true,
      });
    }
  }

  private bindEvents(): void {
    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) {
        this.close();
      }
    });

    this.el.querySelector('[data-action="close"]')?.addEventListener('click', () => this.close());

    this.el.querySelector('[data-action="reset"]')?.addEventListener('click', () => {
      uisfx.play('click');
      this.applyPresetDefaults(this.preset);
      void this.fetchAnalysis();
    });

    this.el.querySelector('[data-action="export-csv"]')?.addEventListener('click', () => {
      void this.runExport('csv');
    });
    this.el.querySelector('[data-action="export-latex"]')?.addEventListener('click', () => {
      void this.runExport('latex');
    });
    this.el.querySelector('[data-action="export-bibtex"]')?.addEventListener('click', () => {
      void this.runExport('bibtex');
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.tab as GrbTabId;
        if (!tab || tab === this.activeTab) return;
        uisfx.play('click');
        this.setActiveTab(tab);
      });
    });

    this.presetSelect.addEventListener('change', () => {
      this.preset = this.presetSelect.value as GrbPresetId;
      uisfx.play('click');
      this.applyPresetDefaults(this.preset);
      void this.fetchAnalysis();
    });

    this.mediumSelect.addEventListener('change', () => {
      this.mediumKind = this.mediumSelect.value as MediumKindId;
      uisfx.play('click');
      this.syncSliderReadouts();
      this.scheduleFetch();
    });

    this.structureSelect.addEventListener('change', () => {
      this.jetStructure = this.structureSelect.value as JetStructureId;
      uisfx.play('click');
      this.scheduleFetch();
    });

    const bindSlider = (param: string, onValue: (val: number) => void) => {
      const input = this.el.querySelector<HTMLInputElement>(`input[data-param="${param}"]`);
      if (!input) return;
      input.addEventListener('input', () => {
        onValue(parseFloat(input.value));
        this.syncSliderReadouts();
        this.scheduleFetch();
      });
    };

    bindSlider('logEk', (v) => {
      this.log10EkIso = v;
    });
    bindSlider('logDens', (v) => {
      this.log10Density = v;
    });
    bindSlider('gamma0', (v) => {
      this.gamma0 = v;
    });
    bindSlider('thetaJ', (v) => {
      this.thetaJDeg = v;
    });
    bindSlider('thetaV', (v) => {
      this.thetaVDeg = v;
    });
    bindSlider('redshift', (v) => {
      this.redshift = v;
    });
    bindSlider('electronP', (v) => {
      this.electronP = v;
    });
    bindSlider('logEpsE', (v) => {
      this.log10EpsE = v;
    });
    bindSlider('logEpsB', (v) => {
      this.log10EpsB = v;
    });
    bindSlider('sedEpoch', (v) => {
      this.log10SedEpoch = v;
    });

    const bindToggle = (name: string, setter: (v: boolean) => void) => {
      const input = this.el.querySelector<HTMLInputElement>(`input[data-toggle="${name}"]`);
      if (!input) return;
      input.addEventListener('change', () => {
        setter(input.checked);
        this.renderActiveTabVisuals();
      });
    };

    bindToggle('gwObs', (v) => {
      this.showGwObs = v;
    });
    bindToggle('onAxisRef', (v) => {
      this.showOnAxisRef = v;
    });
    bindToggle('observatories', (v) => {
      this.showObservatories = v;
    });
    bindToggle('eblAtten', (v) => {
      this.showEblAtten = v;
    });
  }

  private applyPresetDefaults(id: GrbPresetId): void {
    const spec = this.benchmarks?.presets.find((p) => p.id === id);
    if (spec) {
      this.mediumKind = spec.medium_kind;
      this.jetStructure = spec.jet_structure;
      this.log10EkIso = spec.log10_ek_iso_erg;
      this.log10Density = spec.log10_n0_or_astar;
      this.electronP = spec.electron_p;
      this.log10EpsE = spec.log10_eps_e;
      this.log10EpsB = spec.log10_eps_b;
      this.thetaJDeg = spec.theta_j_deg;
      this.thetaVDeg = spec.theta_v_deg;
      this.gamma0 = spec.gamma_0;
      this.redshift = spec.redshift;
      this.log10SedEpoch = Math.log10(Math.max(0.01, spec.sed_epoch_days));
      this.syncControlsToState();
      return;
    }

    const fallback: Record<
      GrbPresetId,
      [MediumKindId, JetStructureId, number, number, number, number, number, number, number, number, number, number]
    > = {
      grb170817a_gw: ['ism', 'gaussian', 52.48, -3.0, 2.17, -1.0, -3.0, 4.5, 22.0, 250, 0.0099, 155.0],
      grb221009a_boat: ['ism', 'gaussian', 55.0, -0.7, 2.25, -1.1, -3.5, 1.6, 0.0, 560, 0.151, 0.05],
      grb190114c_tev: ['ism', 'gaussian', 53.9, -0.3, 2.4, -1.15, -4.1, 4.0, 0.0, 350, 0.4245, 0.01],
      grb130427a: ['wind', 'gaussian', 54.15, -1.5, 2.22, -0.92, -2.7, 3.4, 0.0, 400, 0.34, 0.5],
      grb090510_short: ['ism', 'gaussian', 53.18, -3.0, 2.4, -0.7, -3.0, 2.0, 0.0, 900, 0.903, 0.02],
    };
    const f = fallback[id];
    if (f) {
      [
        this.mediumKind,
        this.jetStructure,
        this.log10EkIso,
        this.log10Density,
        this.electronP,
        this.log10EpsE,
        this.log10EpsB,
        this.thetaJDeg,
        this.thetaVDeg,
        this.gamma0,
        this.redshift,
      ] = f;
      this.log10SedEpoch = Math.log10(Math.max(0.01, f[11]));
      this.syncControlsToState();
    }
  }

  private syncControlsToState(): void {
    this.presetSelect.value = this.preset;
    this.mediumSelect.value = this.mediumKind;
    this.structureSelect.value = this.jetStructure;
    const setSlider = (param: string, val: number) => {
      const inp = this.el.querySelector<HTMLInputElement>(`input[data-param="${param}"]`);
      if (inp) inp.value = String(val);
    };
    setSlider('logEk', this.log10EkIso);
    setSlider('logDens', this.log10Density);
    setSlider('gamma0', this.gamma0);
    setSlider('thetaJ', this.thetaJDeg);
    setSlider('thetaV', this.thetaVDeg);
    setSlider('redshift', this.redshift);
    setSlider('electronP', this.electronP);
    setSlider('logEpsE', this.log10EpsE);
    setSlider('logEpsB', this.log10EpsB);
    setSlider('sedEpoch', this.log10SedEpoch);
    this.syncSliderReadouts();
  }

  private syncSliderReadouts(): void {
    const setVal = (key: string, html: string) => {
      const el = this.el.querySelector(`[data-val="${key}"]`);
      if (el) el.innerHTML = html;
    };
    this.densityLabelEl.innerHTML =
      this.mediumKind === 'wind'
        ? 'log<sub>10</sub> A<sub>*</sub>'
        : 'log<sub>10</sub> n<sub>0</sub>';
    setVal('logEk', `${this.log10EkIso.toFixed(2)} erg`);
    setVal(
      'logDens',
      this.mediumKind === 'wind'
        ? `${this.log10Density.toFixed(2)}`
        : `${this.log10Density.toFixed(2)} cm<sup>-3</sup>`,
    );
    setVal('gamma0', `${Math.round(this.gamma0)}`);
    setVal('thetaJ', `${this.thetaJDeg.toFixed(1)}&#176;`);
    setVal('thetaV', `${this.thetaVDeg.toFixed(1)}&#176;`);
    setVal('redshift', this.redshift < 0.05 ? this.redshift.toFixed(4) : this.redshift.toFixed(3));
    setVal('electronP', this.electronP.toFixed(2));
    setVal('logEpsE', this.log10EpsE.toFixed(2));
    setVal('logEpsB', this.log10EpsB.toFixed(2));
    setVal('sedEpoch', fmtDays(Math.pow(10, this.log10SedEpoch)));
  }

  private setActiveTab(tab: GrbTabId): void {
    this.activeTab = tab;
    syncRovingTablistState(Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-tab]')), (btn) => btn.dataset.tab === tab);
    this.el.querySelectorAll<HTMLElement>('[data-panel]').forEach((panel) => {
      panel.classList.toggle('active', panel.dataset.panel === tab);
    });
    requestAnimationFrame(() => this.renderActiveTabVisuals());
  }

  private attachResizeObserver(): void {
    if (this.resizeObserver || typeof ResizeObserver === 'undefined') return;
    this.resizeObserver = new ResizeObserver(() => {
      if (this.openFlag && this.data) {
        this.renderActiveTabVisuals();
      }
    });
    const main = this.el.querySelector('.grb-main');
    if (main) this.resizeObserver.observe(main);
  }

  private detachResizeObserver(): void {
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
  }

  private scheduleFetch(): void {
    if (this.fetchTimer !== null) {
      window.clearTimeout(this.fetchTimer);
    }
    this.fetchTimer = window.setTimeout(() => {
      this.fetchTimer = null;
      void this.fetchAnalysis();
    }, 90);
  }

  private buildApiPayload(): Record<string, unknown> {
    return {
      preset: this.preset,
      medium_kind: this.mediumKind,
      jet_structure: this.jetStructure,
      log10_ek_iso_erg: this.log10EkIso,
      log10_n0_or_astar: this.log10Density,
      electron_p: this.electronP,
      log10_eps_e: this.log10EpsE,
      log10_eps_b: this.log10EpsB,
      theta_j_deg: this.thetaJDeg,
      theta_v_deg: this.thetaVDeg,
      gamma_0: this.gamma0,
      redshift: this.redshift,
      sed_epoch_days: Math.pow(10, this.log10SedEpoch),
    };
  }

  private async loadBenchmarks(): Promise<void> {
    this.benchAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.benchAbortCtrl = ctrl;
    this.renderColdSkeletons();
    try {
      const res = await fetch(`${API_BASE}/api/grb/benchmarks`, { signal: ctrl.signal });
      if (!res.ok) {
        if (!this.benchmarks) this.refsCardEl.innerHTML = '';
        return;
      }
      const bench = (await res.json()) as GrbBenchmarksBundle;
      if (ctrl.signal.aborted) return;
      this.benchmarks = bench;
      this.renderBenchmarksTab();
    } catch {
      if (!ctrl.signal.aborted && !this.benchmarks) {
        this.refsCardEl.innerHTML = '';
      }
    } finally {
      if (this.benchAbortCtrl === ctrl) this.benchAbortCtrl = null;
    }
  }

  private async fetchAnalysis(): Promise<void> {
    this.abortCtrl?.abort();
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;
    const seq = ++this.reqSeq;
    this.statusEl.textContent = 'Integrating EATS...';
    this.renderColdSkeletons();
    try {
      const res = await fetch(`${API_BASE}/api/grb/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify(this.buildApiPayload()),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as GrbAfterglowResult;
      if (ctrl.signal.aborted || seq !== this.reqSeq) return;
      this.data = json;
      this.statusEl.textContent = `Ready\u2003${json.elapsed_ms.toFixed(1)} ms`;
      this.renderKpis();
      this.renderBenchmarksTab();
      this.renderActiveTabVisuals();
    } catch (err) {
      if (ctrl.signal.aborted || (err as { name?: string })?.name === 'AbortError' || seq !== this.reqSeq) return;
      if (!this.data) {
        this.kpiStripEl.innerHTML = '';
        this.benchBodyEl.innerHTML = '';
        this.budgetCardEl.innerHTML = '';
      }
      const msg = err instanceof Error ? err.message : String(err);
      this.statusEl.textContent = `Error: ${msg}`;
    } finally {
      if (this.abortCtrl === ctrl) this.abortCtrl = null;
    }
  }

  private async runExport(format: 'csv' | 'latex' | 'bibtex'): Promise<void> {
    try {
      const res = await fetch(`${API_BASE}/api/grb/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ format, params: this.buildApiPayload() }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const payload = (await res.json()) as { filename: string; content: string };
      const mime =
        format === 'csv'
          ? 'text/csv;charset=utf-8'
          : format === 'latex'
            ? 'application/x-tex;charset=utf-8'
            : 'application/x-bibtex;charset=utf-8';
      downloadTextFile(payload.content, payload.filename, mime);
      uisfx.play('select');
      this.opts.onNotify?.(`Exported ${payload.filename}`, 'GRB Afterglow Observatory');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.opts.onNotify?.('GRB export failed', msg);
    }
  }

  private renderKpis(): void {
    const d = this.data;
    if (!d) return;
    const isOffAxis = d.theta_v_deg > d.theta_j_deg * 1.2;
    const badgeLc = this.el.querySelector('[data-badge="lc-badge"]');
    if (badgeLc) {
      badgeLc.textContent = isOffAxis
        ? `Off-Axis Peak ${fmtDays(d.t_peak_radio_days)}`
        : `On-Axis t_j = ${fmtDays(d.t_jet_days)}`.replace('t_j', 'tj');
    }
    const badgeJet = this.el.querySelector('[data-badge="jet-badge"]');
    if (badgeJet) {
      badgeJet.textContent = `${d.jet_structure_label}\u2003\u03b8v = ${d.theta_v_deg.toFixed(1)}\u00b0`;
    }
    const badgeSed = this.el.querySelector('[data-badge="sed-badge"]');
    if (badgeSed) {
      badgeSed.textContent = `t = ${fmtDays(d.sed_epoch_days)}\u2003Y = ${d.compton_y_at_sed.toFixed(2)}`;
    }
    const badgeNu = this.el.querySelector('[data-badge="nu-badge"]');
    if (badgeNu) {
      badgeNu.textContent = d.cooling_regime_at_sed.includes('Fast') ? 'Fast Cooling' : 'Slow Cooling';
    }

    this.kpiStripEl.innerHTML = `
      <div class="grb-kpi grb-kpi-accent">
        <div class="grb-kpi-label">Beaming-Corrected E<sub>true</sub></div>
        <div class="grb-kpi-val mono">10<sup>${d.log10_e_true_erg.toFixed(2)}</sup> erg</div>
        <div class="grb-kpi-sub">f<sub>b</sub> = ${fmtSci(d.beaming_factor_fb, 2)}\u2003E<sub>iso</sub> 10<sup>${d.log10_ek_iso_erg.toFixed(1)}</sup></div>
      </div>
      <div class="grb-kpi">
        <div class="grb-kpi-label">Jet Break Time t<sub>j</sub></div>
        <div class="grb-kpi-val mono">${fmtDays(d.t_jet_days)}</div>
        <div class="grb-kpi-sub">&#916;&#945; = +${d.delta_alpha_jet_break.toFixed(2)} (${d.medium_kind === 'wind' ? 'Wind' : 'ISM'})</div>
      </div>
      <div class="grb-kpi ${isOffAxis ? 'grb-kpi-good' : ''}">
        <div class="grb-kpi-label">3 GHz Radio Peak</div>
        <div class="grb-kpi-val mono">${fmtDays(d.t_peak_radio_days)}</div>
        <div class="grb-kpi-sub">F<sub>pk</sub> = ${fmtSci(d.peak_radio_3ghz_mjy, 2)} mJy</div>
      </div>
      <div class="grb-kpi">
        <div class="grb-kpi-label">Luminosity Distance d<sub>L</sub></div>
        <div class="grb-kpi-val mono">${d.d_l_mpc < 1000 ? `${d.d_l_mpc.toFixed(1)} Mpc` : `${(d.d_l_mpc / 1000).toFixed(2)} Gpc`}</div>
        <div class="grb-kpi-sub">z = ${d.redshift < 0.05 ? d.redshift.toFixed(4) : d.redshift.toFixed(3)} (Planck18)</div>
      </div>
      <div class="grb-kpi ${d.compton_y_at_sed >= 1.0 ? 'grb-kpi-warn' : ''}">
        <div class="grb-kpi-label">Compton Y &amp; Lorentz &#915;</div>
        <div class="grb-kpi-val mono">Y = ${d.compton_y_at_sed.toFixed(2)}</div>
        <div class="grb-kpi-sub">&#915;(t<sub>SED</sub>) = ${d.gamma_at_sed_epoch.toFixed(2)}</div>
      </div>
      <div class="grb-kpi">
        <div class="grb-kpi-label">X-Ray Closure (&#945;, &#946;)</div>
        <div class="grb-kpi-val mono">${d.alpha_xray_sed.toFixed(2)}, ${d.beta_xray_sed.toFixed(2)}</div>
        <div class="grb-kpi-sub">p = ${d.electron_p.toFixed(2)}\u2003Late &#945; = ${d.alpha_late_radio.toFixed(2)}</div>
      </div>
    `;
  }

  private renderActiveTabVisuals(): void {
    if (!this.data) return;
    if (this.activeTab === 'lightcurves') {
      this.drawLightCurves();
      this.drawJetProfile();
    } else if (this.activeTab === 'sed') {
      this.drawBroadbandSed();
      this.drawBreakEvolution();
    } else if (this.activeTab === 'closure') {
      this.drawClosureRelations();
      this.drawAmatiPlane();
    }
  }

  // -------------------------------------------------------------------------
  // Tab 1 Left: Multi-Band Afterglow Light Curves + GW170817 Overlay
  // -------------------------------------------------------------------------
  private drawLightCurves(): void {
    const setup = setupHiDpiCanvas(this.lcCanvas);
    if (!setup || !this.data) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();
    const d = this.data;

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(0, 0, w, h);

    const padL = 62;
    const padR = 18;
    const padT = 26;
    const padB = 46;
    const pw = Math.max(40, w - padL - padR);
    const ph = Math.max(40, h - padT - padB);

    const logTMin = -2.0;
    const logTMax = 3.0;

    // Determine dynamic y-range in log10(mJy) spanning radio, optical, X-ray, TeV cleanly
    let maxLogF = -20;
    for (const pt of d.light_curves) {
      const vals = [pt.f_radio_3ghz_mjy, pt.f_optical_r_mjy, pt.f_xray_1kev_mjy];
      for (const v of vals) {
        if (v > 0) maxLogF = Math.max(maxLogF, Math.log10(v));
      }
    }
    if (this.showGwObs && this.preset === 'grb170817a_gw') {
      maxLogF = Math.max(maxLogF, -0.5);
    }
    const yMax = Math.ceil(maxLogF + 0.8);
    const yMin = yMax - 11.0;

    const xOf = (t: number) => padL + ((Math.log10(Math.max(1e-3, t)) - logTMin) / (logTMax - logTMin)) * pw;
    const yOf = (f: number) => padT + ((yMax - Math.log10(Math.max(1e-35, f))) / (yMax - yMin)) * ph;

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (let lt = -2; lt <= 3; lt++) {
      const x = padL + ((lt - logTMin) / (logTMax - logTMin)) * pw;
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + ph);
      ctx.stroke();
    }
    for (let lf = Math.ceil(yMin); lf <= Math.floor(yMax); lf += 2) {
      const y = padT + ((yMax - lf) / (yMax - yMin)) * ph;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + pw, y);
      ctx.stroke();
    }

    // Clip plot region
    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, pw, ph);
    ctx.clip();

    // Vertical jet-break time marker
    if (d.t_jet_days >= 1e-2 && d.t_jet_days <= 1e3) {
      const xj = xOf(d.t_jet_days);
      ctx.save();
      ctx.setLineDash([5, 4]);
      ctx.strokeStyle = th.amber;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(xj, padT);
      ctx.lineTo(xj, padT + ph);
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = th.amber;
      ctx.font = `600 10px ${UI_MONO}`;
      drawMathText(ctx, `t_{j} = ${fmtDays(d.t_jet_days)}`, Math.min(padL + pw - 78, xj + 4), padT + 14, {
        color: th.amber,
        align: 'left',
      });
    }

    // Vertical SED epoch marker
    const sedT = d.sed_epoch_days;
    if (sedT >= 1e-2 && sedT <= 1e3) {
      const xs = xOf(sedT);
      ctx.save();
      ctx.setLineDash([2, 3]);
      ctx.strokeStyle = th.slate;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(xs, padT);
      ctx.lineTo(xs, padT + ph);
      ctx.stroke();
      ctx.restore();
    }

    // Optional on-axis 3 GHz dashed reference curve
    if (this.showOnAxisRef && d.theta_v_deg > 1.0) {
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = th.isLight ? 'rgba(194, 65, 12, 0.45)' : 'rgba(251, 146, 60, 0.45)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      d.light_curves.forEach((pt, idx) => {
        const x = xOf(pt.t_days);
        const y = yOf(pt.f_radio_on_axis_mjy);
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
      ctx.restore();
    }

    const drawSeries = (getter: (pt: GrbLightCurvePoint) => number, color: string, width = 2.1) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      d.light_curves.forEach((pt, idx) => {
        const x = xOf(pt.t_days);
        const y = yOf(getter(pt));
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    };

    drawSeries((p) => p.f_radio_3ghz_mjy, th.orange, 2.3);
    drawSeries((p) => p.f_optical_r_mjy, th.emerald, 2.1);
    drawSeries((p) => p.f_xray_1kev_mjy, th.cyan, 2.1);
    drawSeries((p) => p.f_tev_1tev_mjy * 1e6, th.violet, 1.8); // scaled x1e6 for visual comparability in mJy panel

    // Digitized GW170817 VLA 3 GHz & Chandra 1 keV points when enabled
    if (this.showGwObs && this.preset === 'grb170817a_gw') {
      for (const obs of d.gw170817_obs_points) {
        const x = xOf(obs.t_days);
        const y = yOf(obs.flux_mjy);
        const yHi = yOf(obs.flux_mjy + obs.flux_err_mjy);
        const yLo = yOf(Math.max(1e-12, obs.flux_mjy - obs.flux_err_mjy));
        const col = obs.instrument === 'VLA' ? th.orange : th.cyan;
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.moveTo(x, yHi);
        ctx.lineTo(x, yLo);
        ctx.stroke();

        ctx.fillStyle = th.panelBg;
        ctx.beginPath();
        ctx.arc(x, y, 3.8, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.8;
        ctx.stroke();
      }
    }

    // Mark off-axis radio peak with crisp star/ring
    if (d.theta_v_deg > d.theta_j_deg) {
      const xp = xOf(d.t_peak_radio_days);
      const yp = yOf(d.peak_radio_3ghz_mjy);
      ctx.fillStyle = th.rose;
      ctx.beginPath();
      ctx.arc(xp, yp, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.font = `600 10px ${UI_MONO}`;
      ctx.fillStyle = th.rose;
      ctx.fillText(`Peak ${fmtDays(d.t_peak_radio_days)}`, Math.min(padL + pw - 90, xp + 6), Math.max(padT + 26, yp - 8));
    }

    ctx.restore();

    // Axes border
    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(padL, padT, pw, ph);

    // X ticks & label
    ctx.fillStyle = th.textSec;
    ctx.font = `10.5px ${UI_MONO}`;
    ctx.textAlign = 'center';
    for (let lt = -2; lt <= 3; lt++) {
      const x = padL + ((lt - logTMin) / (logTMax - logTMin)) * pw;
      ctx.fillText(fmtSuperExp(lt), x, padT + ph + 16);
    }
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.fillText('Observer Time t (days)', padL + pw * 0.5, h - 10);

    // Y ticks & label
    ctx.textAlign = 'right';
    ctx.font = `10.5px ${UI_MONO}`;
    for (let lf = Math.ceil(yMin); lf <= Math.floor(yMax); lf += 2) {
      const y = padT + ((yMax - lf) / (yMax - yMin)) * ph;
      ctx.fillText(fmtSuperExp(lf), padL - 7, y + 3.5);
    }
    ctx.save();
    ctx.translate(15, padT + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.fillText('Flux Density F\u03bd (mJy)', 0, 0);
    ctx.restore();

    // Legend box (bottom-left inside plot)
    const legendItems: [string, string, boolean][] = [
      ['Radio 3 GHz', th.orange, false],
      ['Optical r-band', th.emerald, false],
      ['X-Ray 1 keV', th.cyan, false],
      ['VHE 1 TeV (x10\u2076)', th.violet, false],
    ];
    if (this.showOnAxisRef && d.theta_v_deg > 1.0) {
      legendItems.push(['On-Axis 3 GHz Ref', th.orange, true]);
    }
    if (this.showGwObs && this.preset === 'grb170817a_gw') {
      legendItems.push(['GW170817 VLA / Chandra', th.text, false]);
    }
    const legW = 148;
    const legH = legendItems.length * 15 + 10;
    const lx = padL + 8;
    const ly = padT + ph - legH - 8;
    ctx.fillStyle = th.isLight ? 'rgba(255,255,255,0.90)' : 'rgba(9,11,16,0.84)';
    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1;
    ctx.fillRect(lx, ly, legW, legH);
    ctx.strokeRect(lx, ly, legW, legH);
    ctx.textAlign = 'left';
    ctx.font = `10px ${UI_SANS}`;
    legendItems.forEach(([label, col, dashed], idx) => {
      const y = ly + 12 + idx * 15;
      if (label.startsWith('GW170817')) {
        ctx.strokeStyle = th.orange;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(lx + 11, y - 3, 3.2, 0, Math.PI * 2);
        ctx.stroke();
      } else {
        ctx.save();
        if (dashed) ctx.setLineDash([4, 3]);
        ctx.strokeStyle = col;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(lx + 6, y - 3);
        ctx.lineTo(lx + 20, y - 3);
        ctx.stroke();
        ctx.restore();
      }
      ctx.fillStyle = th.textSec;
      ctx.fillText(label, lx + 25, y);
    });
  }

  // -------------------------------------------------------------------------
  // Tab 1 Right: Structured Jet Angular Profile E(theta), Gamma0(theta), delta(theta)
  // -------------------------------------------------------------------------
  private drawJetProfile(): void {
    const setup = setupHiDpiCanvas(this.jetCanvas);
    if (!setup || !this.data) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();
    const d = this.data;

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(0, 0, w, h);

    const padL = 56;
    const padR = 56;
    const padT = 26;
    const padB = 46;
    const pw = Math.max(40, w - padL - padR);
    const ph = Math.max(40, h - padT - padB);

    const maxTh = d.jet_profile[d.jet_profile.length - 1]?.theta_deg || 30;
    const logEMin = -4.0;
    const logEMax = 0.2;

    let maxDop = 1.0;
    for (const pt of d.jet_profile) {
      maxDop = Math.max(maxDop, pt.doppler_at_peak, pt.doppler_at_sed_epoch);
    }
    const logDopMax = Math.ceil(Math.log10(Math.max(10, maxDop)));
    const logDopMin = -1.5;

    const xOf = (deg: number) => padL + (deg / maxTh) * pw;
    const yLeft = (norm: number) =>
      padT + ((logEMax - Math.max(logEMin, Math.log10(Math.max(1e-6, norm)))) / (logEMax - logEMin)) * ph;
    const yRight = (dop: number) =>
      padT + ((logDopMax - Math.max(logDopMin, Math.log10(Math.max(1e-3, dop)))) / (logDopMax - logDopMin)) * ph;

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    const thStep = maxTh > 35 ? 10 : 5;
    for (let deg = 0; deg <= maxTh; deg += thStep) {
      const x = xOf(deg);
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + ph);
      ctx.stroke();
    }
    for (let le = -4; le <= 0; le++) {
      const y = padT + ((logEMax - le) / (logEMax - logEMin)) * ph;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + pw, y);
      ctx.stroke();
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, pw, ph);
    ctx.clip();

    // Shaded jet core [0, theta_j]
    const xCore = xOf(d.theta_j_deg);
    ctx.fillStyle = th.isLight ? 'rgba(3, 105, 161, 0.09)' : 'rgba(56, 189, 248, 0.10)';
    ctx.fillRect(padL, padT, Math.max(0, xCore - padL), ph);

    // E(theta) / E0 curve
    ctx.strokeStyle = th.cyan;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    d.jet_profile.forEach((pt, idx) => {
      const x = xOf(pt.theta_deg);
      const y = yLeft(pt.e_norm);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Gamma0(theta) / Gamma0 curve
    ctx.strokeStyle = th.emerald;
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    d.jet_profile.forEach((pt, idx) => {
      const x = xOf(pt.theta_deg);
      const y = yLeft(pt.gamma_0_theta / Math.max(1.0, d.gamma_0));
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Relativistic Doppler factor delta(theta) at peak epoch (right axis)
    ctx.save();
    ctx.setLineDash([5, 3]);
    ctx.strokeStyle = th.amber;
    ctx.lineWidth = 1.9;
    ctx.beginPath();
    d.jet_profile.forEach((pt, idx) => {
      const x = xOf(pt.theta_deg);
      const y = yRight(pt.doppler_at_peak);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.restore();

    // Jet core vertical line theta_j
    ctx.save();
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = th.cyan;
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.moveTo(xCore, padT);
    ctx.lineTo(xCore, padT + ph);
    ctx.stroke();
    ctx.restore();
    ctx.fillStyle = th.cyan;
    ctx.font = `600 10px ${UI_MONO}`;
    ctx.fillText(`\u03b8j = ${d.theta_j_deg.toFixed(1)}\u00b0`, xCore + 4, padT + 14);

    // Observer viewing angle vertical indicator theta_v
    const xObs = xOf(d.theta_v_deg);
    ctx.strokeStyle = th.rose;
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    ctx.moveTo(xObs, padT);
    ctx.lineTo(xObs, padT + ph);
    ctx.stroke();
    ctx.fillStyle = th.rose;
    ctx.font = `600 10.5px ${UI_MONO}`;
    const obsTextX = xObs > padL + pw - 95 ? xObs - 86 : xObs + 5;
    ctx.fillText(`Obs \u03b8v = ${d.theta_v_deg.toFixed(1)}\u00b0`, obsTextX, padT + 30);

    ctx.restore();

    // Border
    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(padL, padT, pw, ph);

    // X ticks
    ctx.fillStyle = th.textSec;
    ctx.font = `10.5px ${UI_MONO}`;
    ctx.textAlign = 'center';
    for (let deg = 0; deg <= maxTh; deg += thStep) {
      ctx.fillText(`${deg}\u00b0`, xOf(deg), padT + ph + 16);
    }
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.fillText('Polar Angle from Jet Axis \u03b8 (deg)', padL + pw * 0.5, h - 10);

    // Left Y ticks (E/E0, Gamma0/Gamma0,core)
    ctx.textAlign = 'right';
    ctx.font = `10.5px ${UI_MONO}`;
    for (let le = -4; le <= 0; le++) {
      const y = padT + ((logEMax - le) / (logEMax - logEMin)) * ph;
      ctx.fillText(fmtSuperExp(le), padL - 7, y + 3.5);
    }
    ctx.save();
    ctx.translate(14, padT + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.fillText('Normalized E(\u03b8)/E\u2080 & \u0393\u2080(\u03b8)/\u0393\u2080', 0, 0);
    ctx.restore();

    // Right Y ticks (Doppler factor delta)
    ctx.textAlign = 'left';
    ctx.fillStyle = th.amber;
    ctx.font = `10px ${UI_MONO}`;
    for (let ld = -1; ld <= logDopMax; ld++) {
      const y = padT + ((logDopMax - ld) / (logDopMax - logDopMin)) * ph;
      if (y >= padT + 4 && y <= padT + ph - 4) {
        ctx.fillText(fmtSuperExp(ld), padL + pw + 6, y + 3.5);
      }
    }
    ctx.save();
    ctx.translate(w - 13, padT + ph * 0.5);
    ctx.rotate(Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.font = `600 10.5px ${UI_SANS}`;
    ctx.fillText('Doppler Factor \u03b4(\u03b8, t peak)', 0, 0);
    ctx.restore();

    // Legend
    const legW = 166;
    const legH = 56;
    const lx = padL + pw - legW - 8;
    const ly = padT + ph - legH - 8;
    ctx.fillStyle = th.isLight ? 'rgba(255,255,255,0.92)' : 'rgba(9,11,16,0.85)';
    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1;
    ctx.fillRect(lx, ly, legW, legH);
    ctx.strokeRect(lx, ly, legW, legH);
    const entries: [string, string, boolean][] = [
      ['E(\u03b8) / E\u2080 Energy Profile', th.cyan, false],
      ['\u0393\u2080(\u03b8) / \u0393\u2080 Lorentz Profile', th.emerald, false],
      ['Doppler \u03b4(\u03b8) (Right Axis)', th.amber, true],
    ];
    ctx.textAlign = 'left';
    ctx.font = `10px ${UI_SANS}`;
    entries.forEach(([lbl, col, dash], i) => {
      const y = ly + 14 + i * 15;
      ctx.save();
      if (dash) ctx.setLineDash([4, 3]);
      ctx.strokeStyle = col;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(lx + 7, y - 3);
      ctx.lineTo(lx + 21, y - 3);
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = th.textSec;
      ctx.fillText(lbl, lx + 26, y);
    });
  }

  // -------------------------------------------------------------------------
  // Tab 2 Left: Broadband Synchrotron + SSC SED (nu F_nu)
  // -------------------------------------------------------------------------
  private drawBroadbandSed(): void {
    const setup = setupHiDpiCanvas(this.sedCanvas);
    if (!setup || !this.data) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();
    const d = this.data;

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(0, 0, w, h);

    const padL = 62;
    const padR = 18;
    const padT = 26;
    const padB = 46;
    const pw = Math.max(40, w - padL - padR);
    const ph = Math.max(40, h - padT - padB);

    const logNuMin = 9.0;
    const logNuMax = 27.0;

    let maxLogY = -22;
    for (const sp of d.sed) {
      maxLogY = Math.max(maxLogY, Math.log10(Math.max(1e-40, sp.nu_fnu_total_obs_cgs)));
      maxLogY = Math.max(maxLogY, Math.log10(Math.max(1e-40, sp.nu_fnu_ssc_intrinsic_cgs)));
    }
    const yMax = Math.ceil(maxLogY + 1.0);
    const yMin = yMax - 12.0;

    const xOf = (nu: number) => padL + ((Math.log10(Math.max(1e8, nu)) - logNuMin) / (logNuMax - logNuMin)) * pw;
    const yOf = (nufnu: number) => padT + ((yMax - Math.log10(Math.max(1e-40, nufnu))) / (yMax - yMin)) * ph;

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (let lnu = 9; lnu <= 27; lnu += 3) {
      const x = padL + ((lnu - logNuMin) / (logNuMax - logNuMin)) * pw;
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + ph);
      ctx.stroke();
    }
    for (let ly = Math.ceil(yMin); ly <= Math.floor(yMax); ly += 2) {
      const y = padT + ((yMax - ly) / (yMax - yMin)) * ph;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + pw, y);
      ctx.stroke();
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, pw, ph);
    ctx.clip();

    // Observatory sensitivity curves
    if (this.showObservatories) {
      ctx.font = `9.5px ${UI_MONO}`;
      for (const obs of d.observatories) {
        const x1 = Math.max(padL + 2, xOf(obs.freq_min_hz));
        const x2 = Math.min(padL + pw - 2, xOf(obs.freq_max_hz));
        const y = yOf(obs.nu_fnu_limit_cgs);
        if (y < padT || y > padT + ph) continue;
        ctx.strokeStyle = th.isLight ? 'rgba(71, 85, 105, 0.55)' : 'rgba(148, 163, 184, 0.50)';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(x1, y);
        ctx.lineTo(x2, y);
        ctx.stroke();
        ctx.fillStyle = th.textMuted;
        let shortName = obs.name.split(' (')[0];
        if (shortName.startsWith('Rubin')) shortName = 'Rubin';
        else if (shortName.startsWith('Chandra')) shortName = 'Swift/Chandra';
        else if (shortName.startsWith('CTA')) shortName = 'CTA/LHAASO';
        const midX = 0.5 * (x1 + x2);
        const labelY = shortName === 'Swift/Chandra' ? y + 11 : y - 4;
        if (midX > padL + pw - 42) {
          ctx.textAlign = 'right';
          ctx.fillText(shortName, padL + pw - 5, labelY);
        } else if (midX < padL + 36) {
          ctx.textAlign = 'left';
          ctx.fillText(shortName, padL + 5, labelY);
        } else {
          ctx.textAlign = 'center';
          ctx.fillText(shortName, midX, labelY);
        }
      }
    }

    // Characteristic frequency vertical guides (nu_a, nu_m, nu_c)
    const cleanBreaks: [number, string, string][] = [
      [d.nu_a_at_sed_hz, '\u03bda'.replace('\u03bb', '\u03bd'), th.orange],
      [d.nu_m_at_sed_hz, '\u03bdm', th.emerald],
      [d.nu_c_at_sed_hz, '\u03bdc', th.cyan],
    ];
    cleanBreaks.forEach(([nu, lbl, col], idx) => {
      if (nu >= 1e9 && nu <= 1e27) {
        const xb = xOf(nu);
        ctx.save();
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.moveTo(xb, padT);
        ctx.lineTo(xb, padT + ph);
        ctx.stroke();
        ctx.restore();
        ctx.fillStyle = col;
        ctx.textAlign = 'left';
        ctx.font = `600 10px ${UI_MONO}`;
        ctx.fillText(lbl, Math.min(padL + pw - 24, xb + 3), padT + 14 + idx * 14);
      }
    });

    // Intrinsic SSC (dashed violet) when EBL enabled
    if (this.showEblAtten) {
      ctx.save();
      ctx.setLineDash([5, 3]);
      ctx.strokeStyle = th.violet;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      d.sed.forEach((sp, i) => {
        const x = xOf(sp.freq_hz);
        const y = yOf(sp.nu_fnu_ssc_intrinsic_cgs);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
      ctx.restore();
    }

    // Synchrotron component (cyan)
    ctx.strokeStyle = th.cyan;
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    d.sed.forEach((sp, i) => {
      const x = xOf(sp.freq_hz);
      const y = yOf(sp.nu_fnu_syn_cgs);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // SSC component (rose)
    ctx.strokeStyle = th.rose;
    ctx.lineWidth = 1.9;
    ctx.beginPath();
    d.sed.forEach((sp, i) => {
      const val = this.showEblAtten ? sp.nu_fnu_ssc_obs_cgs : sp.nu_fnu_ssc_intrinsic_cgs;
      const x = xOf(sp.freq_hz);
      const y = yOf(val);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Total observed SED (bold gold/accent)
    ctx.strokeStyle = th.accent;
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    d.sed.forEach((sp, i) => {
      const val = this.showEblAtten
        ? sp.nu_fnu_total_obs_cgs
        : sp.nu_fnu_syn_cgs + sp.nu_fnu_ssc_intrinsic_cgs;
      const x = xOf(sp.freq_hz);
      const y = yOf(val);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    ctx.restore();

    // Border & ticks
    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(padL, padT, pw, ph);

    ctx.fillStyle = th.textSec;
    ctx.font = `10.5px ${UI_MONO}`;
    ctx.textAlign = 'center';
    for (let lnu = 9; lnu <= 27; lnu += 3) {
      const x = padL + ((lnu - logNuMin) / (logNuMax - logNuMin)) * pw;
      ctx.fillText(fmtSuperExp(lnu), x, padT + ph + 16);
    }
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.fillText('Observed Frequency \u03bd (Hz)  [Radio \u2192 Optical \u2192 X-Ray \u2192 GeV \u2192 TeV]', padL + pw * 0.5, h - 10);

    ctx.textAlign = 'right';
    ctx.font = `10.5px ${UI_MONO}`;
    for (let ly = Math.ceil(yMin); ly <= Math.floor(yMax); ly += 2) {
      const y = padT + ((yMax - ly) / (yMax - yMin)) * ph;
      ctx.fillText(fmtSuperExp(ly), padL - 7, y + 3.5);
    }
    ctx.save();
    ctx.translate(15, padT + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.fillText('\u03bd F\u03bd (erg s\u207b\u00b9 cm\u207b\u00b2)', 0, 0);
    ctx.restore();

    // Legend (bottom-left)
    const legItems: [string, string, boolean][] = [
      ['Total Observed SED', th.accent, false],
      ['Synchrotron (GS02)', th.cyan, false],
      ['SSC GeV-TeV (EBL)', th.rose, false],
      ['SSC Intrinsic (Unatt.)', th.violet, true],
    ];
    const legW = 148;
    const legH = legItems.length * 15 + 10;
    const lx = padL + 8;
    const ly = padT + ph - legH - 8;
    ctx.fillStyle = th.isLight ? 'rgba(255,255,255,0.92)' : 'rgba(9,11,16,0.85)';
    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1;
    ctx.fillRect(lx, ly, legW, legH);
    ctx.strokeRect(lx, ly, legW, legH);
    ctx.textAlign = 'left';
    ctx.font = `10px ${UI_SANS}`;
    legItems.forEach(([lbl, col, dash], i) => {
      const y = ly + 13 + i * 15;
      ctx.save();
      if (dash) ctx.setLineDash([4, 3]);
      ctx.strokeStyle = col;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(lx + 7, y - 3);
      ctx.lineTo(lx + 21, y - 3);
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = th.textSec;
      ctx.fillText(lbl, lx + 26, y);
    });
  }

  // -------------------------------------------------------------------------
  // Tab 2 Right: Characteristic Frequency Evolution nu_a(t), nu_m(t), nu_c(t)
  // -------------------------------------------------------------------------
  private drawBreakEvolution(): void {
    const setup = setupHiDpiCanvas(this.nuCanvas);
    if (!setup || !this.data) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();
    const d = this.data;

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(0, 0, w, h);

    const padL = 62;
    const padR = 18;
    const padT = 26;
    const padB = 46;
    const pw = Math.max(40, w - padL - padR);
    const ph = Math.max(40, h - padT - padB);

    const logTMin = -2.0;
    const logTMax = 3.0;
    const logNuMin = 8.0;
    const logNuMax = 21.0;

    const xOf = (t: number) => padL + ((Math.log10(Math.max(1e-3, t)) - logTMin) / (logTMax - logTMin)) * pw;
    const yOf = (nu: number) => padT + ((logNuMax - Math.log10(Math.max(1e7, nu))) / (logNuMax - logNuMin)) * ph;

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (let lt = -2; lt <= 3; lt++) {
      const x = padL + ((lt - logTMin) / (logTMax - logTMin)) * pw;
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + ph);
      ctx.stroke();
    }
    for (let lnu = 8; lnu <= 20; lnu += 2) {
      const y = padT + ((logNuMax - lnu) / (logNuMax - logNuMin)) * ph;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + pw, y);
      ctx.stroke();
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, pw, ph);
    ctx.clip();

    // Reference observing bands
    const refBands: [number, string][] = [
      [3.0e9, 'Radio 3 GHz'],
      [4.8e14, 'Optical r'],
      [2.418e17, 'X-Ray 1 keV'],
    ];
    ctx.font = `9.5px ${UI_MONO}`;
    ctx.textAlign = 'right';
    for (const [f, lbl] of refBands) {
      const y = yOf(f);
      ctx.save();
      ctx.setLineDash([3, 4]);
      ctx.strokeStyle = th.isLight ? 'rgba(71, 85, 105, 0.35)' : 'rgba(148, 163, 184, 0.32)';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + pw, y);
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = th.textMuted;
      ctx.fillText(lbl, padL + pw - 6, y - 3);
    }

    // SED Epoch vertical marker
    const xSed = xOf(d.sed_epoch_days);
    ctx.save();
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = th.rose;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(xSed, padT);
    ctx.lineTo(xSed, padT + ph);
    ctx.stroke();
    ctx.restore();

    const drawNu = (getter: (p: GrbLightCurvePoint) => number, col: string) => {
      ctx.strokeStyle = col;
      ctx.lineWidth = 2.3;
      ctx.beginPath();
      d.light_curves.forEach((pt, i) => {
        const x = xOf(pt.t_days);
        const y = yOf(getter(pt));
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    };

    drawNu((p) => p.nu_a_hz, th.orange);
    drawNu((p) => p.nu_m_hz, th.emerald);
    drawNu((p) => p.nu_c_hz, th.cyan);

    ctx.restore();

    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(padL, padT, pw, ph);

    ctx.fillStyle = th.textSec;
    ctx.font = `10.5px ${UI_MONO}`;
    ctx.textAlign = 'center';
    for (let lt = -2; lt <= 3; lt++) {
      ctx.fillText(fmtSuperExp(lt), padL + ((lt - logTMin) / (logTMax - logTMin)) * pw, padT + ph + 16);
    }
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.fillText('Observer Time t (days)', padL + pw * 0.5, h - 10);

    ctx.textAlign = 'right';
    ctx.font = `10.5px ${UI_MONO}`;
    for (let lnu = 8; lnu <= 20; lnu += 2) {
      const y = padT + ((logNuMax - lnu) / (logNuMax - logNuMin)) * ph;
      ctx.fillText(fmtSuperExp(lnu), padL - 7, y + 3.5);
    }
    ctx.save();
    ctx.translate(15, padT + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.fillText('Characteristic Frequency \u03bd (Hz)', 0, 0);
    ctx.restore();

    // Legend
    const legItems: [string, string][] = [
      ['\u03bdc(t) Cooling Break', th.cyan],
      ['\u03bdm(t) Injection Break', th.emerald],
      ['\u03bda(t) Self-Absorption', th.orange],
    ];
    const legW = 148;
    const legH = 56;
    const lx = padL + 8;
    const ly = padT + 8;
    ctx.fillStyle = th.isLight ? 'rgba(255,255,255,0.92)' : 'rgba(9,11,16,0.85)';
    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1;
    ctx.fillRect(lx, ly, legW, legH);
    ctx.strokeRect(lx, ly, legW, legH);
    ctx.textAlign = 'left';
    ctx.font = `10px ${UI_SANS}`;
    legItems.forEach(([lbl, col], i) => {
      const y = ly + 14 + i * 15;
      ctx.strokeStyle = col;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(lx + 7, y - 3);
      ctx.lineTo(lx + 21, y - 3);
      ctx.stroke();
      ctx.fillStyle = th.textSec;
      ctx.fillText(lbl, lx + 26, y);
    });
  }

  // -------------------------------------------------------------------------
  // Tab 3 Left: Synchrotron Closure Relations (alpha vs beta)
  // -------------------------------------------------------------------------
  private drawClosureRelations(): void {
    const setup = setupHiDpiCanvas(this.closureCanvas);
    if (!setup || !this.data) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();
    const d = this.data;

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(0, 0, w, h);

    const padL = 58;
    const padR = 18;
    const padT = 26;
    const padB = 46;
    const pw = Math.max(40, w - padL - padR);
    const ph = Math.max(40, h - padT - padB);

    const bMin = 0.35;
    const bMax = 1.65;
    const aMin = 0.0;
    const aMax = 3.1;

    const xOf = (beta: number) => padL + ((beta - bMin) / (bMax - bMin)) * pw;
    const yOf = (alpha: number) => padT + ((aMax - alpha) / (aMax - aMin)) * ph;

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (let b = 0.4; b <= 1.61; b += 0.2) {
      const x = xOf(b);
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + ph);
      ctx.stroke();
    }
    for (let a = 0.0; a <= 3.01; a += 0.5) {
      const y = yOf(a);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + pw, y);
      ctx.stroke();
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, pw, ph);
    ctx.clip();

    const drawLocus = (
      xFn: (pt: ClosureTrackPoint) => number,
      yFn: (pt: ClosureTrackPoint) => number,
      col: string,
      dashed = false,
      label?: string,
    ) => {
      ctx.save();
      if (dashed) ctx.setLineDash([5, 4]);
      ctx.strokeStyle = col;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      d.closure_tracks.forEach((pt, idx) => {
        const x = xOf(xFn(pt));
        const y = yOf(yFn(pt));
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
      ctx.restore();
      if (label && d.closure_tracks.length > 0) {
        const last = d.closure_tracks[d.closure_tracks.length - 1];
        ctx.fillStyle = col;
        ctx.font = `600 9.5px ${UI_MONO}`;
        ctx.textAlign = 'left';
        ctx.fillText(label, Math.min(padL + pw - 96, xOf(xFn(last)) + 4), yOf(yFn(last)) + 3);
      }
    };

    // Analytic closure loci
    drawLocus((p) => p.beta_slow_opt, (p) => p.alpha_ism_slow_opt, th.cyan, false, 'ISM Slow');
    drawLocus((p) => p.beta_slow_opt, (p) => p.alpha_wind_slow_opt, th.orange, false, 'Wind Slow');
    drawLocus((p) => p.beta_above_nuc, (p) => p.alpha_above_nuc, th.emerald, false, '\u03bd > \u03bdc');
    drawLocus((p) => p.beta_slow_opt, (p) => p.alpha_post_jb_edge_ism, th.violet, true, 'Post-JB Edge');
    drawLocus((p) => p.beta_slow_opt, (p) => p.alpha_post_jb_spread, th.rose, true, 'Post-JB Spread');

    // Fast-cooling anchor point (beta=0.5, alpha=0.25)
    ctx.fillStyle = th.slate;
    ctx.beginPath();
    ctx.arc(xOf(0.5), yOf(0.25), 4.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = th.textSec;
    ctx.font = `9.5px ${UI_MONO}`;
    ctx.textAlign = 'left';
    ctx.fillText('Fast Cool (0.5, 0.25)', xOf(0.5) + 7, yOf(0.25) + 3);

    // Active model measured Optical & X-Ray markers (clamped into plot range for visibility)
    const drawMarker = (beta: number, alpha: number, col: string, label: string) => {
      const bx = xOf(Math.min(bMax - 0.04, Math.max(bMin + 0.04, beta)));
      const ay = yOf(Math.min(aMax - 0.08, Math.max(aMin + 0.08, alpha)));
      ctx.fillStyle = col;
      ctx.strokeStyle = th.panelBg;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(bx, ay, 6.0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = th.text;
      ctx.font = `600 10px ${UI_MONO}`;
      ctx.textAlign = bx > padL + pw - 110 ? 'right' : 'left';
      ctx.fillText(label, bx + (bx > padL + pw - 110 ? -9 : 9), ay - 6);
    };

    drawMarker(
      d.beta_xray_sed,
      d.alpha_xray_sed,
      th.accent,
      `Active X-Ray (${d.beta_xray_sed.toFixed(2)}, ${d.alpha_xray_sed.toFixed(2)})`,
    );
    drawMarker(
      d.beta_opt_sed,
      d.alpha_opt_sed,
      th.teal,
      `Active Optical (${d.beta_opt_sed.toFixed(2)}, ${d.alpha_opt_sed.toFixed(2)})`,
    );

    ctx.restore();

    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(padL, padT, pw, ph);

    ctx.fillStyle = th.textSec;
    ctx.font = `10.5px ${UI_MONO}`;
    ctx.textAlign = 'center';
    for (let b = 0.4; b <= 1.61; b += 0.2) {
      ctx.fillText(b.toFixed(1), xOf(b), padT + ph + 16);
    }
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.fillText('Spectral Index \u03b2   (F\u03bd \u221d t\u207b\u03b1 \u03bd\u207b\u03b2)', padL + pw * 0.5, h - 10);

    ctx.textAlign = 'right';
    ctx.font = `10.5px ${UI_MONO}`;
    for (let a = 0.0; a <= 3.01; a += 0.5) {
      ctx.fillText(a.toFixed(1), padL - 7, yOf(a) + 3.5);
    }
    ctx.save();
    ctx.translate(15, padT + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.fillText('Temporal Decay Index \u03b1', 0, 0);
    ctx.restore();
  }

  // -------------------------------------------------------------------------
  // Tab 3 Right: Amati Relation Plane (E_p,i vs E_iso)
  // -------------------------------------------------------------------------
  private drawAmatiPlane(): void {
    const setup = setupHiDpiCanvas(this.amatiCanvas);
    if (!setup || !this.data) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();
    const d = this.data;

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(0, 0, w, h);

    const padL = 62;
    const padR = 18;
    const padT = 26;
    const padB = 46;
    const pw = Math.max(40, w - padL - padR);
    const ph = Math.max(40, h - padT - padB);

    const logEMin = 46.0;
    const logEMax = 55.8;
    const logEpMin = 0.3;
    const logEpMax = 4.3;

    const xOf = (logE: number) => padL + ((logE - logEMin) / (logEMax - logEMin)) * pw;
    const yOf = (epi: number) => padT + ((logEpMax - Math.log10(Math.max(1.0, epi))) / (logEpMax - logEpMin)) * ph;

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (let le = 46; le <= 55; le += 2) {
      const x = xOf(le);
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + ph);
      ctx.stroke();
    }
    for (let lep = 1; lep <= 4; lep++) {
      const y = padT + ((logEpMax - lep) / (logEpMax - logEpMin)) * ph;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + pw, y);
      ctx.stroke();
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, pw, ph);
    ctx.clip();

    // Amati (2002) Long GRB 2-sigma band: log10(Ep,i) = 2.0 + 0.50 * (log10(Eiso) - 52) +- 0.35
    ctx.fillStyle = th.isLight ? 'rgba(3, 105, 161, 0.11)' : 'rgba(56, 189, 248, 0.12)';
    ctx.beginPath();
    ctx.moveTo(xOf(48.5), yOf(Math.pow(10, 2.0 + 0.5 * (48.5 - 52.0) + 0.35)));
    ctx.lineTo(xOf(55.6), yOf(Math.pow(10, 2.0 + 0.5 * (55.6 - 52.0) + 0.35)));
    ctx.lineTo(xOf(55.6), yOf(Math.pow(10, 2.0 + 0.5 * (55.6 - 52.0) - 0.35)));
    ctx.lineTo(xOf(48.5), yOf(Math.pow(10, 2.0 + 0.5 * (48.5 - 52.0) - 0.35)));
    ctx.closePath();
    ctx.fill();

    // Long GRB central line
    ctx.strokeStyle = th.cyan;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(xOf(48.5), yOf(Math.pow(10, 2.0 + 0.5 * (48.5 - 52.0))));
    ctx.lineTo(xOf(55.6), yOf(Math.pow(10, 2.0 + 0.5 * (55.6 - 52.0))));
    ctx.stroke();

    // Short BNS GRB offset band: log10(Ep,i) = 3.05 + 0.48 * (log10(Eiso) - 52) +- 0.32
    ctx.fillStyle = th.isLight ? 'rgba(190, 18, 60, 0.09)' : 'rgba(251, 113, 133, 0.11)';
    ctx.beginPath();
    ctx.moveTo(xOf(49.5), yOf(Math.pow(10, 3.05 + 0.48 * (49.5 - 52.0) + 0.32)));
    ctx.lineTo(xOf(53.4), yOf(Math.pow(10, 3.05 + 0.48 * (53.4 - 52.0) + 0.32)));
    ctx.lineTo(xOf(53.4), yOf(Math.pow(10, 3.05 + 0.48 * (53.4 - 52.0) - 0.32)));
    ctx.lineTo(xOf(49.5), yOf(Math.pow(10, 3.05 + 0.48 * (49.5 - 52.0) - 0.32)));
    ctx.closePath();
    ctx.fill();

    ctx.save();
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = th.rose;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(xOf(49.5), yOf(Math.pow(10, 3.05 + 0.48 * (49.5 - 52.0))));
    ctx.lineTo(xOf(53.4), yOf(Math.pow(10, 3.05 + 0.48 * (53.4 - 52.0))));
    ctx.stroke();
    ctx.restore();

    // Plot all 14 curated GRBs with selective clean labels
    const labeledIds = new Set([
      'grb221009a',
      'grb190114c',
      'grb130427a',
      'grb030329',
      'grb060218',
      'grb090510',
      'grb211211a',
      'grb170817a',
    ]);

    for (const g of d.amati_catalog) {
      const x = xOf(g.log10_eiso_erg);
      const y = yOf(g.epi_kev);
      const isLong = g.grb_class === 'Long';
      const col = isLong ? th.cyan : th.rose;
      const isActive =
        (this.preset === 'grb170817a_gw' && g.id === 'grb170817a') ||
        (this.preset === 'grb221009a_boat' && g.id === 'grb221009a') ||
        (this.preset === 'grb190114c_tev' && g.id === 'grb190114c') ||
        (this.preset === 'grb130427a' && g.id === 'grb130427a') ||
        (this.preset === 'grb090510_short' && g.id === 'grb090510');

      // VHE TeV halo
      if (g.has_vhe_tev) {
        ctx.strokeStyle = th.violet;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(x, y, 7.5, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Active highlight ring
      if (isActive) {
        ctx.strokeStyle = th.accent;
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.arc(x, y, 9.5, 0, Math.PI * 2);
        ctx.stroke();
      }

      ctx.fillStyle = col;
      ctx.beginPath();
      if (isLong) {
        ctx.arc(x, y, 4.4, 0, Math.PI * 2);
      } else {
        // Diamond for Short BNS GRBs
        ctx.moveTo(x, y - 5.2);
        ctx.lineTo(x + 5.2, y);
        ctx.lineTo(x, y + 5.2);
        ctx.lineTo(x - 5.2, y);
        ctx.closePath();
      }
      ctx.fill();

      if (labeledIds.has(g.id) || isActive) {
        ctx.fillStyle = isActive ? th.accent : th.textSec;
        ctx.font = `${isActive ? '700' : '500'} 9.5px ${UI_MONO}`;
        const rightSide = x > padL + pw - 95;
        ctx.textAlign = rightSide ? 'right' : 'left';
        const dx = rightSide ? -10 : 9;
        const dy = g.id === 'grb190114c' ? -8 : g.id === 'grb130427a' ? 12 : -4;
        const shortTxt = g.name.replace(' (BOAT)', ' BOAT').replace(' (GW170817)', ' GW170817');
        ctx.fillText(shortTxt, x + dx, y + dy);
      }
    }

    ctx.restore();

    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(padL, padT, pw, ph);

    ctx.fillStyle = th.textSec;
    ctx.font = `10.5px ${UI_MONO}`;
    ctx.textAlign = 'center';
    for (let le = 46; le <= 55; le += 2) {
      ctx.fillText(fmtSuperExp(le), xOf(le), padT + ph + 16);
    }
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.fillText('Isotropic Prompt Gamma-Ray Energy Eiso (erg)', padL + pw * 0.5, h - 10);

    ctx.textAlign = 'right';
    ctx.font = `10.5px ${UI_MONO}`;
    for (let lep = 1; lep <= 4; lep++) {
      const y = padT + ((logEpMax - lep) / (logEpMax - logEpMin)) * ph;
      ctx.fillText(fmtSuperExp(lep), padL - 7, y + 3.5);
    }
    ctx.save();
    ctx.translate(15, padT + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.fillText('Rest-Frame Spectral Peak Ep,i (keV)', 0, 0);
    ctx.restore();

    // Legend (top-left)
    const lx = padL + 8;
    const ly = padT + 8;
    ctx.fillStyle = th.isLight ? 'rgba(255,255,255,0.92)' : 'rgba(9,11,16,0.85)';
    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1;
    ctx.fillRect(lx, ly, 160, 58);
    ctx.strokeRect(lx, ly, 160, 58);
    ctx.textAlign = 'left';
    ctx.font = `10px ${UI_SANS}`;
    ctx.fillStyle = th.cyan;
    ctx.beginPath();
    ctx.arc(lx + 12, ly + 13, 3.8, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = th.textSec;
    ctx.fillText('Long Collapsar (Amati)', lx + 23, ly + 16);

    ctx.fillStyle = th.rose;
    ctx.beginPath();
    ctx.moveTo(lx + 12, ly + 24);
    ctx.lineTo(lx + 16, ly + 28);
    ctx.lineTo(lx + 12, ly + 32);
    ctx.lineTo(lx + 8, ly + 28);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = th.textSec;
    ctx.fillText('Short BNS Merger', lx + 23, ly + 31);

    ctx.strokeStyle = th.violet;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(lx + 12, ly + 44, 4.5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = th.textSec;
    ctx.fillText('VHE TeV Detected', lx + 23, ly + 47);
  }

  // -------------------------------------------------------------------------
  // Tab 4: GRB Benchmarks Table, Relativistic Energetics Budget & BibTeX
  // -------------------------------------------------------------------------
  private renderBenchmarksTab(): void {
    const d = this.data;
    if (d) {
      this.benchBodyEl.innerHTML = d.benchmark_scorecard
        .map((row) => {
          const active = row.preset_id === this.preset;
          const isShort = row.grb_class.includes('Short');
          return `
            <tr class="grb-row-click ${active ? 'grb-row-highlight' : ''}" data-load-preset="${escapeHtml(row.preset_id)}" data-cursor="pointer" tabindex="0" role="button" aria-pressed="${active}">
              <td><strong>${escapeHtml(row.name)}</strong></td>
              <td><span class="grb-class-pill ${isShort ? 'grb-pill-short' : 'grb-pill-long'}">${escapeHtml(row.grb_class)}</span></td>
              <td class="mono">${escapeHtml(row.medium)}</td>
              <td class="mono">${row.redshift < 0.05 ? row.redshift.toFixed(4) : row.redshift.toFixed(3)}</td>
              <td class="mono">${row.d_l_mpc.toFixed(1)}</td>
              <td class="mono">${row.log10_ek_iso_erg.toFixed(2)}</td>
              <td class="mono">${row.log10_e_true_erg.toFixed(2)}</td>
              <td class="mono">${row.theta_j_deg.toFixed(1)}&#176; / ${row.theta_v_deg.toFixed(1)}&#176;</td>
              <td class="mono">${fmtDays(row.t_jet_days)}</td>
              <td class="mono">${fmtDays(row.t_peak_radio_days)}</td>
              <td class="mono">${fmtSci(row.peak_radio_mjy, 2)} mJy</td>
              <td class="mono">${row.compton_y_1d.toFixed(2)}</td>
              <td>${escapeHtml(row.reference)}</td>
            </tr>
          `;
        })
        .join('');

      this.benchBodyEl.querySelectorAll<HTMLTableRowElement>('[data-load-preset]').forEach((tr) => {
        const activate = () => {
          const id = tr.dataset.loadPreset as GrbPresetId;
          if (!id) return;
          this.preset = id;
          uisfx.play('select');
          this.applyPresetDefaults(id);
          void this.fetchAnalysis();
        };
        tr.addEventListener('click', activate);
        tr.addEventListener('keydown', (e: KeyboardEvent) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            activate();
          }
        });
      });

      const closureRows = d.closure_table
        .slice(0, 4)
        .map(
          (c) => `
          <tr>
            <td>${escapeHtml(c.medium)} (${escapeHtml(c.cooling_regime)})</td>
            <td class="mono">${escapeHtml(c.beta_val.toFixed(2))}</td>
            <td class="mono">${escapeHtml(c.alpha_val.toFixed(2))}</td>
            <td class="mono">+${escapeHtml(c.delta_alpha_jet_break.toFixed(2))}</td>
            <td class="mono">${escapeHtml(c.alpha_post_jet_break.toFixed(2))}</td>
          </tr>
        `,
        )
        .join('');

      this.budgetCardEl.innerHTML = `
        <div class="grb-diag-head">
          <span class="grb-diag-title">Relativistic Energetics &amp; Closure Diagnostics</span>
          <span class="grb-badge mono">${escapeHtml(d.medium_label)}</span>
        </div>
        <div class="grb-diag-grid">
          <div class="grb-diag-stat">
            <span class="grb-diag-k">Deceleration Time t<sub>dec</sub></span>
            <span class="grb-diag-v mono">${fmtDays(d.t_dec_days)}</span>
          </div>
          <div class="grb-diag-stat">
            <span class="grb-diag-k">Jet Break Time t<sub>j</sub></span>
            <span class="grb-diag-v mono">${fmtDays(d.t_jet_days)}</span>
          </div>
          <div class="grb-diag-stat">
            <span class="grb-diag-k">Non-Relativistic t<sub>NR</sub></span>
            <span class="grb-diag-v mono">${fmtDays(d.t_nr_days)}</span>
          </div>
          <div class="grb-diag-stat">
            <span class="grb-diag-k">SED Characteristic Breaks</span>
            <span class="grb-diag-v mono">${fmtFreq(d.nu_a_at_sed_hz)} / ${fmtFreq(d.nu_m_at_sed_hz)} / ${fmtFreq(d.nu_c_at_sed_hz)}</span>
          </div>
        </div>
        <div class="grb-table-scroll">
          <table class="grb-table">
            <thead>
              <tr>
                <th>Closure Regime</th>
                <th>&#946;</th>
                <th>&#945;<sub>pre</sub></th>
                <th>&#916;&#945;<sub>jb</sub></th>
                <th>&#945;<sub>post</sub></th>
              </tr>
            </thead>
            <tbody>${closureRows}</tbody>
          </table>
        </div>
      `;
    }

    const refs = this.benchmarks?.bibtex_refs ?? [];
    this.refsCardEl.innerHTML = `
      <div class="grb-diag-head">
        <span class="grb-diag-title">ADS Literature References (${refs.length} Papers)</span>
        <span class="grb-badge mono">BibTeX Ready</span>
      </div>
      <div class="grb-refs-list">
        ${
          refs.length > 0
            ? refs
                .map(
                  (r) =>
                    `<div class="grb-ref-item"><strong>${escapeHtml(r.key)}</strong>${escapeHtml(r.citation)}</div>`,
                )
                .join('')
            : this.benchAbortCtrl !== null
              ? renderSkeletonLines({
                  label: 'Loading ADS literature references',
                  widths: [60, 88, 74, 62],
                  includeTitle: true,
                })
              : '<div class="grb-ref-item">No ADS references available.</div>'
        }
      </div>
    `;
  }

}
