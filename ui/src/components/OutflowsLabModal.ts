import '../styles/outflows-lab-modal.css';
import { triggerBlobDownload } from '../lib/exportUtils';
import { API_BASE } from '../api/client';
import { store } from '../state/store';
import { uisfx } from '../utils/uisfx';
import { drawMathText, formatMathHtml } from '../utils/mathFormat';
import { safeFixed, safeLog10Fixed } from '../utils/safeFormat';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { sampleRgb, type RgbStop } from '../utils/colorScale';
import { UI_SANS } from '../utils/typography';
export type OutflowSourceId =
  | 'demo_starburst_wind'
  | 'demo_milkyway_fountain'
  | 'demo_dwarf_blowout'
  | 'active';

export type OutflowTabMode = 'overview' | 'loading' | 'bernoulli' | 'dtb' | 'scalings';
export type LoadingMetricId = 'eta_m' | 'eta_e' | 'eta_z' | 'eta_p';
export type BernoulliMapLayer = 'vr' | 'vb_ratio' | 'log_t' | 'phase_tvb';
export type DtbIonCode = 'MgII' | 'SiII' | 'CIV' | 'OVI' | 'NaID';
export type Panel4Mode = 'budget' | 'scaling_mstar' | 'scaling_vcirc';

interface RadialLoadingBin {
  r_min_kpc: number;
  r_max_kpc: number;
  r_mid_kpc: number;
  dr_kpc: number;
  cell_count_out: number;
  cell_count_in: number;
  mdot_out_total: number;
  mdot_out_cold: number;
  mdot_out_warm: number;
  mdot_out_hot: number;
  mdot_out_cold_mol: number;
  mdot_out_cool_ion: number;
  mdot_in_total: number;
  mdot_in_cold: number;
  mdot_in_warm: number;
  mdot_in_hot: number;
  mdot_net_total: number;
  eta_m_total: number;
  eta_m_cold: number;
  eta_m_warm: number;
  eta_m_hot: number;
  edot_out_total_erg_s: number;
  eta_e_total: number;
  eta_e_cold: number;
  eta_e_warm: number;
  eta_e_hot: number;
  mdot_z_out_total: number;
  eta_z_total: number;
  eta_z_cold: number;
  eta_z_warm: number;
  eta_z_hot: number;
  eta_z_yield: number;
  eta_p_total: number;
  eta_p_cold: number;
  eta_p_warm: number;
  eta_p_hot: number;
  v_out_mass_weighted_kms: number;
  v_out_p90_kms: number;
  v_esc_kms: number;
  v_bernoulli_median_kms: number;
  f_escape_mass: number;
  f_fountain_mass: number;
  f_escape_energy: number;
}

interface LoadingProfileResult {
  snapshot_name: string;
  redshift: number;
  r_min_kpc: number;
  r_max_kpc: number;
  cone_half_angle_deg: number;
  v_cut_kms: number;
  sfr_msun_yr: number;
  sigma_sfr_msun_yr_kpc2: number;
  m_star_msun: number;
  m200c_msun: number;
  rvir_kpc: number;
  v_circ_kms: number;
  z_ism_zsun: number;
  ref_radius_kpc: number;
  peak_eta_m: number;
  peak_eta_e: number;
  peak_eta_z: number;
  peak_eta_p: number;
  ref_eta_m: number;
  ref_eta_e: number;
  ref_eta_z: number;
  ref_mdot_out_msun_yr: number;
  ref_mdot_in_msun_yr: number;
  cold_mass_flux_frac: number;
  warm_mass_flux_frac: number;
  hot_mass_flux_frac: number;
  hot_energy_flux_frac: number;
  bins: RadialLoadingBin[];
  elapsed_ms: number;
}

interface BernoulliDiagnosticsResult {
  map_size: number;
  half_extent_kpc: number;
  map_vr_kms: Array<number | null>;
  map_vb_over_vesc: Array<number | null>;
  map_log_temp: Array<number | null>;
  phase_bins: number;
  log_t_min: number;
  log_t_max: number;
  vb_min_kms: number;
  vb_max_kms: number;
  phase_logt_vb_flux: number[];
  r_hist_min_kpc: number;
  r_hist_max_kpc: number;
  vr_min_kms: number;
  vr_max_kms: number;
  phase_r_vr_flux: number[];
  global_f_escape_mass: number;
  global_f_fountain_mass: number;
  global_f_escape_energy: number;
  cold_f_escape_mass: number;
  warm_f_escape_mass: number;
  hot_f_escape_mass: number;
  median_v_bernoulli_out_kms: number;
  median_v_esc_kms: number;
  elapsed_ms: number;
}

interface DownTheBarrelResult {
  ion: string;
  ion_label: string;
  transition_label: string;
  survey_ref: string;
  lambda_blue_ang: number;
  lambda_red_ang: number;
  is_resonant_doublet: boolean;
  fluorescent_label: string | null;
  doublet_sep_kms: number;
  inclination_deg: number;
  num_rays: number;
  b_turb_kms: number;
  lsf_fwhm_kms: number;
  include_pcygni_emission: boolean;
  velocity_kms: number[];
  flux_total: number[];
  flux_abs_blue: number[];
  flux_abs_red_aligned: number[];
  flux_emission: number[];
  flux_fluorescent_aligned: number[];
  covering_fraction_true: number[];
  covering_fraction_doublet: number[];
  tau_blue: number[];
  v_cen_kms: number;
  v_50_kms: number;
  v_90_kms: number;
  v_max_kms: number;
  ew_abs_ang: number;
  ew_em_ang: number;
  ew_net_ang: number;
  mean_covering_fraction: number;
  log10_column_density_cm2: number;
  elapsed_ms: number;
}

interface ScalingCurvePoint {
  x: number;
  y: number;
  y_lo: number | null;
  y_hi: number | null;
}

interface OutflowScalingSeries {
  id: string;
  label: string;
  citation: string;
  x_axis: string;
  y_axis: string;
  points: ScalingCurvePoint[];
}

interface ObsOutflowGalaxyPoint {
  name: string;
  survey: string;
  log_mstar: number;
  v_circ_kms: number;
  sigma_sfr: number;
  v_out_kms: number;
  eta_m: number;
  eta_e: number;
}

interface OutflowBenchmarksBundle {
  eta_m_vs_mstar: OutflowScalingSeries[];
  loading_vs_sigma_sfr: OutflowScalingSeries[];
  vout_vs_vcirc: OutflowScalingSeries[];
  radial_reference_eta_m: OutflowScalingSeries[];
  obs_galaxies: ObsOutflowGalaxyPoint[];
}

interface OutflowsAnalyzeApiResponse {
  source: string;
  source_label: string;
  loading: LoadingProfileResult;
  bernoulli: BernoulliDiagnosticsResult;
  dtb: DownTheBarrelResult;
  benchmarks: OutflowBenchmarksBundle;
  provenance: string;
  elapsed_ms: number;
  csv: string;
  apj_latex: string;
}

export interface OutflowsLabModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}


// Perceptually uniform diverging colormap for radial velocity (Blue inflow -> Neutral -> Red/Gold outflow)
const CMAP_RDBU_DARK: readonly RgbStop[] = [
  [37, 99, 235],
  [56, 189, 248],
  [30, 41, 59],
  [245, 158, 11],
  [244, 63, 94],
];

const CMAP_RDBU_LIGHT: readonly RgbStop[] = [
  [29, 78, 216],
  [56, 189, 248],
  [241, 245, 249],
  [245, 158, 11],
  [190, 18, 60],
];

// Fountain (< 1) vs Escaping (> 1) colormap
const CMAP_BERNOULLI_DARK: readonly RgbStop[] = [
  [30, 58, 138],
  [59, 130, 246],
  [45, 55, 72],
  [16, 185, 129],
  [250, 204, 21],
];

const CMAP_BERNOULLI_LIGHT: readonly RgbStop[] = [
  [30, 64, 175],
  [96, 165, 250],
  [226, 232, 240],
  [5, 150, 105],
  [217, 119, 6],
];

// Inferno thermal colormap for log10(T/K) & 2D phase-flux histogram
const CMAP_INFERNO: readonly RgbStop[] = [
  [9, 7, 26],
  [58, 15, 110],
  [136, 34, 106],
  [203, 65, 73],
  [247, 132, 32],
  [252, 235, 132],
];

function fmtSigned(v: number, digits = 0): string {
  if (!Number.isFinite(v)) return '0';
  const sign = v < 0 ? '\u2212' : '+';
  return `${sign}${Math.abs(v).toFixed(digits)}`;
}

function fmtCompact(v: number, digits = 2): string {
  if (!Number.isFinite(v)) return '0';
  if (Math.abs(v) >= 100) return v.toFixed(0);
  if (Math.abs(v) >= 10) return v.toFixed(1);
  return v.toFixed(digits);
}

export class OutflowsLabModal {
  private _focusTrap: ModalFocusTrap | null = null;
  readonly el: HTMLElement;
  private readonly opts: OutflowsLabModalOptions;

  private openState = false;
  private source: OutflowSourceId = 'demo_starburst_wind';
  private tabMode: OutflowTabMode = 'overview';
  private loadingMetric: LoadingMetricId = 'eta_m';
  private mapLayer: BernoulliMapLayer = 'vr';
  private dtbIon: DtbIonCode = 'MgII';
  private panel4Mode: Panel4Mode = 'budget';

  private coneHalfAngleDeg = 55;
  private vCutKms = 25;
  private inclinationDeg = 15;
  private rShellKpc: number | null = null;
  private activePhases: string[] = [];

  private data: OutflowsAnalyzeApiResponse | null = null;
  private hoverLoadingBinIdx: number | null = null;
  private hoverBudgetBinIdx: number | null = null;
  private hoverDtbVelKms: number | null = null;

  private reqSeq = 0;
  private dtbReqSeq = 0;
  private abortCtrl: AbortController | null = null;
  private dtbAbortCtrl: AbortController | null = null;
  private paramDebounceTimer: number | null = null;
  private dtbDebounceTimer: number | null = null;

  private cachedMapKey = '';
  private cachedMapCanvas: HTMLCanvasElement | null = null;

  private statusEl!: HTMLElement;
  private kpiStripEl!: HTMLElement;
  private gridEl!: HTMLElement;

  private loadingCanvasEl!: HTMLCanvasElement;
  private loadingReadoutEl!: HTMLElement;
  private loadingLegendEl!: HTMLElement;

  private mapCanvasEl!: HTMLCanvasElement;
  private mapReadoutEl!: HTMLElement;
  private mapLegendEl!: HTMLElement;

  private dtbCanvasEl!: HTMLCanvasElement;
  private dtbReadoutEl!: HTMLElement;
  private dtbLegendEl!: HTMLElement;

  private budgetCanvasEl!: HTMLCanvasElement;
  private budgetReadoutEl!: HTMLElement;
  private budgetLegendEl!: HTMLElement;

  private coneSliderEl!: HTMLInputElement;
  private coneValEl!: HTMLElement;
  private vcutSliderEl!: HTMLInputElement;
  private vcutValEl!: HTMLElement;
  private incSliderEl!: HTMLInputElement;
  private incValEl!: HTMLElement;

  private loadingPlotBox = { x: 48, y: 18, w: 200, h: 140, rMin: 2, rMax: 60 };
  private budgetPlotBox = { x: 48, y: 18, w: 200, h: 140, rMin: 2, rMax: 60 };
  private dtbPlotBox = { x: 48, y: 18, w: 200, h: 120, vMin: -1000, vMax: 1000 };

  private ro: ResizeObserver | null = null;
  private unsubStore: (() => void) | null = null;

  constructor(opts: OutflowsLabModalOptions = {}) {
    this.opts = opts;
    this.el = document.createElement('div');
    this.el.id = 'outflows-lab-modal';
    this.el.className = 'modal-backdrop of-backdrop';
    this.el.setAttribute('data-outflows-lab-modal', '');
    this.el.setAttribute('aria-hidden', 'true');

    this.render();
    this.bindEvents();

    this.unsubStore = store.subscribe((_state, changed) => {
      if (!this.openState) return;
      if (changed.has('theme') || changed.has('colorblindSafe')) {
        this.cachedMapKey = '';
        this.updateLegends();
        this.redrawAll();
      }
    });
  }

  private isLightTheme(): boolean {
    return document.documentElement.getAttribute('data-theme') === 'light';
  }

  private palette() {
    const light = this.isLightTheme();
    return {
      light,
      bg: light ? '#f8f8f5' : '#0b0e15',
      panelBg: light ? '#ffffff' : '#10141f',
      grid: light ? 'rgba(15, 23, 42, 0.11)' : 'rgba(148, 163, 184, 0.14)',
      axis: light ? 'rgba(15, 23, 42, 0.45)' : 'rgba(203, 213, 225, 0.38)',
      text: light ? '#0f172a' : '#e2e8f0',
      textMuted: light ? '#475569' : '#94a3b8',
      cold: light ? '#0284c7' : '#38bdf8',
      coldFill: light ? 'rgba(2, 132, 199, 0.28)' : 'rgba(56, 189, 248, 0.30)',
      warm: light ? '#b45309' : '#f59e0b',
      warmFill: light ? 'rgba(180, 83, 9, 0.26)' : 'rgba(245, 158, 11, 0.28)',
      hot: light ? '#be123c' : '#fb7185',
      hotFill: light ? 'rgba(190, 18, 60, 0.26)' : 'rgba(251, 113, 133, 0.30)',
      total: light ? '#0f172a' : '#f8fafc',
      emerald: light ? '#047857' : '#34d399',
      violet: light ? '#6d28d9' : '#a78bfa',
      gold: light ? '#b45309' : '#fbbf24',
      inflow: light ? '#1d4ed8' : '#60a5fa',
      inflowFill: light ? 'rgba(29, 78, 216, 0.22)' : 'rgba(96, 165, 250, 0.24)',
      refTng: light ? '#6d28d9' : '#c084fc',
      refTigress: light ? '#047857' : '#34d399',
      refClassy: light ? '#b45309' : '#fbbf24',
    };
  }

  private render(): void {
    this.el.innerHTML = `
      <div
        class="of-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cgs-outflows-lab-title"
        tabindex="-1"
        data-outflows-lab-dialog
      >
        <div class="of-header">
          <div class="of-header-left">
            <span class="of-header-icon">${iconSvg('shockwave', 15)}</span>
            <h2 id="cgs-outflows-lab-title" class="of-title">Galactic Outflows &amp; Winds Lab</h2>
            <span class="of-status mono" data-slot="of-status" role="status" aria-live="polite">Ready</span>
          </div>

          <div class="of-header-controls">
            <select class="of-select" data-slot="of-source" aria-label="Target outflow preset or snapshot">
              <option value="demo_starburst_wind" selected>Starburst Wind</option>
              <option value="demo_milkyway_fountain">MW Fountain</option>
              <option value="demo_dwarf_blowout">Dwarf Blowout</option>
              <option value="active">Active Snap</option>
            </select>

            <div class="of-seg-group" role="group" aria-label="Outflows studio workspace view">
              <button type="button" class="of-seg-btn active" data-of-tab="overview" aria-pressed="true">4-Panel</button>
              <button type="button" class="of-seg-btn" data-of-tab="loading" aria-pressed="false">${formatMathHtml('$\\eta_M/\\eta_E$')}</button>
              <button type="button" class="of-seg-btn" data-of-tab="bernoulli" aria-pressed="false">Bernoulli</button>
              <button type="button" class="of-seg-btn" data-of-tab="dtb" aria-pressed="false">DTB Spec</button>
              <button type="button" class="of-seg-btn" data-of-tab="scalings" aria-pressed="false">Scalings</button>
            </div>

            <button type="button" class="of-action-btn of-action-secondary" data-of-csv data-tooltip="Export radial loading profiles, Bernoulli fractions and DTB spectrum as CSV">
              ${iconSvg('download', 12)}
              <span>CSV</span>
            </button>
            <button type="button" class="of-action-btn of-action-secondary" data-of-latex data-tooltip="Copy publication ApJ LaTeX deluxetable to clipboard">
              <span>LaTeX</span>
            </button>
            <button type="button" class="icon-btn" data-of-close aria-label="Close Galactic Outflows and Winds Lab" data-tooltip="Close (Esc)">
              ${iconSvg('close', 14)}
            </button>
          </div>
        </div>

        <div class="of-kpi-strip" data-slot="of-kpi-strip"></div>

        <div class="of-grid mode-overview" data-slot="of-grid">
          <!-- Panel 1: Phase-Decomposed Wind Loading Factors -->
          <section class="of-panel" data-of-panel="loading" aria-label="Phase-Decomposed Wind Loading Factors">
            <div class="of-panel-head">
              <div class="of-panel-head-left">
                <span class="of-panel-title">${formatMathHtml('Loading Factors $\\eta_M, \\eta_E, \\eta_Z$')}</span>
                <div class="of-mini-seg" role="group" aria-label="Loading factor metric">
                  <button type="button" class="of-mini-btn active" data-of-metric="eta_m" aria-pressed="true">${formatMathHtml('$\\eta_M$')}</button>
                  <button type="button" class="of-mini-btn" data-of-metric="eta_e" aria-pressed="false">${formatMathHtml('$\\eta_E$')}</button>
                  <button type="button" class="of-mini-btn" data-of-metric="eta_z" aria-pressed="false">${formatMathHtml('$\\eta_Z$')}</button>
                  <button type="button" class="of-mini-btn" data-of-metric="eta_p" aria-pressed="false">${formatMathHtml('$\\eta_p$')}</button>
                </div>
              </div>
              <div class="of-inline-sliders">
                <label class="of-slider-ctrl" data-tooltip="Biconical polar half-opening angle around disk angular momentum axis (90 deg = full 4pi sphere)">
                  <span class="of-slider-lbl">${formatMathHtml('$\\theta_{\\rm cone}$')}</span>
                  <input type="range" class="of-slider" data-slot="of-cone-slider" min="20" max="90" step="5" value="55" />
                  <span class="of-slider-val mono" data-slot="of-cone-val">55°</span>
                </label>
                <label class="of-slider-ctrl" data-tooltip="Minimum radial outflow velocity cut v_r > v_cut">
                  <span class="of-slider-lbl">${formatMathHtml('$v_{\\rm cut}$')}</span>
                  <input type="range" class="of-slider" data-slot="of-vcut-slider" min="0" max="200" step="25" value="25" />
                  <span class="of-slider-val mono" data-slot="of-vcut-val">25</span>
                </label>
              </div>
            </div>
            <div class="of-canvas-wrap">
              <canvas role="img" class="of-canvas" data-slot="of-loading-canvas" aria-label="Outflows Lab of loading plot"></canvas>
            </div>
            <div class="of-panel-foot">
              <div class="of-legend-row" data-slot="of-loading-legend"></div>
              <span class="of-panel-readout mono" data-slot="of-loading-readout">Hover shells for loading breakdown</span>
            </div>
          </section>

          <!-- Panel 2: 2D Edge-On Biconical Velocity & Bernoulli Map -->
          <section class="of-panel" data-of-panel="bernoulli" aria-label="2D Edge-On Biconical Velocity and Bernoulli Map">
            <div class="of-panel-head">
              <div class="of-panel-head-left">
                <span class="of-panel-title">Edge-On Bicone &amp; Bernoulli</span>
                <div class="of-mini-seg" role="group" aria-label="2D outflow map layer">
                  <button type="button" class="of-mini-btn active" data-of-layer="vr" aria-pressed="true">${formatMathHtml('$v_r$ Map')}</button>
                  <button type="button" class="of-mini-btn" data-of-layer="vb_ratio" aria-pressed="false">${formatMathHtml('$v_B/v_{\\rm esc}$')}</button>
                  <button type="button" class="of-mini-btn" data-of-layer="log_t" aria-pressed="false">${formatMathHtml('$\\log T$')}</button>
                  <button type="button" class="of-mini-btn" data-of-layer="phase_tvb" aria-pressed="false">${formatMathHtml('$T$ vs $v_B$')}</button>
                </div>
              </div>
              <span class="of-panel-readout mono" data-slot="of-map-readout">Escaping vs Fountain</span>
            </div>
            <div class="of-canvas-wrap">
              <canvas role="img" class="of-canvas" data-slot="of-map-canvas" aria-label="Outflows Lab of 2D spatial map plot"></canvas>
            </div>
            <div class="of-panel-foot">
              <div class="of-legend-row" data-slot="of-map-legend"></div>
            </div>
          </section>

          <!-- Panel 3: Down-the-Barrel (DTB) Mock Spectroscopy -->
          <section class="of-panel" data-of-panel="dtb" aria-label="Down-the-Barrel Mock Spectroscopy">
            <div class="of-panel-head">
              <div class="of-panel-head-left">
                <span class="of-panel-title">Down-the-Barrel Spectrum</span>
                <div class="of-mini-seg" role="group" aria-label="Down-the-barrel ion probe">
                  <button type="button" class="of-mini-btn active" data-of-ion="MgII" aria-pressed="true">Mg II</button>
                  <button type="button" class="of-mini-btn" data-of-ion="SiII" aria-pressed="false">Si II</button>
                  <button type="button" class="of-mini-btn" data-of-ion="CIV" aria-pressed="false">C IV</button>
                  <button type="button" class="of-mini-btn" data-of-ion="OVI" aria-pressed="false">O VI</button>
                  <button type="button" class="of-mini-btn" data-of-ion="NaID" aria-pressed="false">Na I D</button>
                </div>
              </div>
              <div class="of-inline-sliders">
                <label class="of-slider-ctrl" data-tooltip="Galaxy inclination i: 0 deg Face-on down-the-barrel to 90 deg Edge-on">
                  <span class="of-slider-lbl">${formatMathHtml('$i$')}</span>
                  <input type="range" class="of-slider of-slider-wide" data-slot="of-inc-slider" min="0" max="90" step="5" value="15" />
                  <span class="of-slider-val mono" data-slot="of-inc-val">15° Face-on</span>
                </label>
              </div>
            </div>
            <div class="of-canvas-wrap">
              <canvas role="img" class="of-canvas" data-slot="of-dtb-canvas" aria-label="Outflows Lab of dtb plot"></canvas>
            </div>
            <div class="of-panel-foot">
              <div class="of-legend-row" data-slot="of-dtb-legend"></div>
              <span class="of-panel-readout mono" data-slot="of-dtb-readout"></span>
            </div>
          </section>

          <!-- Panel 4: Radial Outflow vs Inflow Mass Flux Budget & Literature Scalings -->
          <section class="of-panel" data-of-panel="budget" aria-label="Radial Outflow vs Inflow Mass Flux Budget and Literature Scalings">
            <div class="of-panel-head">
              <div class="of-panel-head-left">
                <span class="of-panel-title" data-slot="of-p4-title">${formatMathHtml('Outflow vs Inflow Budget ($\\dot{M}(r)$)')}</span>
                <div class="of-mini-seg" role="group" aria-label="Flux budget or population scaling view">
                  <button type="button" class="of-mini-btn active" data-of-p4="budget" aria-pressed="true">Flux Budget</button>
                  <button type="button" class="of-mini-btn" data-of-p4="scaling_mstar" aria-pressed="false">${formatMathHtml('$\\eta_M$ vs $M_*$')}</button>
                  <button type="button" class="of-mini-btn" data-of-p4="scaling_vcirc" aria-pressed="false">${formatMathHtml('$v_{\\rm out}$ vs $v_{\\rm circ}$')}</button>
                </div>
              </div>
              <span class="of-panel-readout mono" data-slot="of-budget-readout"></span>
            </div>
            <div class="of-canvas-wrap">
              <canvas role="img" class="of-canvas" data-slot="of-budget-canvas" aria-label="Outflows Lab of budget plot"></canvas>
            </div>
            <div class="of-panel-foot">
              <div class="of-legend-row" data-slot="of-budget-legend"></div>
            </div>
          </section>
        </div>
      </div>
    `;

    this.statusEl = this.el.querySelector('[data-slot="of-status"]')!;
    this.kpiStripEl = this.el.querySelector('[data-slot="of-kpi-strip"]')!;
    this.gridEl = this.el.querySelector('[data-slot="of-grid"]')!;

    this.loadingCanvasEl = this.el.querySelector('[data-slot="of-loading-canvas"]')!;
    this.loadingReadoutEl = this.el.querySelector('[data-slot="of-loading-readout"]')!;
    this.loadingLegendEl = this.el.querySelector('[data-slot="of-loading-legend"]')!;

    this.mapCanvasEl = this.el.querySelector('[data-slot="of-map-canvas"]')!;
    this.mapReadoutEl = this.el.querySelector('[data-slot="of-map-readout"]')!;
    this.mapLegendEl = this.el.querySelector('[data-slot="of-map-legend"]')!;

    this.dtbCanvasEl = this.el.querySelector('[data-slot="of-dtb-canvas"]')!;
    this.dtbReadoutEl = this.el.querySelector('[data-slot="of-dtb-readout"]')!;
    this.dtbLegendEl = this.el.querySelector('[data-slot="of-dtb-legend"]')!;

    this.budgetCanvasEl = this.el.querySelector('[data-slot="of-budget-canvas"]')!;
    this.budgetReadoutEl = this.el.querySelector('[data-slot="of-budget-readout"]')!;
    this.budgetLegendEl = this.el.querySelector('[data-slot="of-budget-legend"]')!;

    this.coneSliderEl = this.el.querySelector('[data-slot="of-cone-slider"]')!;
    this.coneValEl = this.el.querySelector('[data-slot="of-cone-val"]')!;
    this.vcutSliderEl = this.el.querySelector('[data-slot="of-vcut-slider"]')!;
    this.vcutValEl = this.el.querySelector('[data-slot="of-vcut-val"]')!;
    this.incSliderEl = this.el.querySelector('[data-slot="of-inc-slider"]')!;
    this.incValEl = this.el.querySelector('[data-slot="of-inc-val"]')!;

    this.updateLegends();
  }

  private bindEvents(): void {
    // Backdrop click to close
    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) {
        this.close();
      }
    });

    this.el.querySelector('[data-of-close]')?.addEventListener('click', () => {
      this.close();
    });

    // Source selector
    const srcSel = this.el.querySelector<HTMLSelectElement>('[data-slot="of-source"]');
    srcSel?.addEventListener('change', () => {
      this.source = srcSel.value as OutflowSourceId;
      uisfx.play('select');
      void this.fetchFullAnalysis();
    });

    // Workspace tab selector
    this.el.querySelectorAll<HTMLButtonElement>('[data-of-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.ofTab as OutflowTabMode;
        if (!tab || tab === this.tabMode) return;
        this.setTabMode(tab);
        uisfx.play('select');
      });
    });

    // Panel 1 metric selector
    this.el.querySelectorAll<HTMLButtonElement>('[data-of-metric]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const m = btn.dataset.ofMetric as LoadingMetricId;
        if (!m || m === this.loadingMetric) return;
        this.loadingMetric = m;
        this.el.querySelectorAll<HTMLButtonElement>('[data-of-metric]').forEach((b) => {
          const on = b.dataset.ofMetric === m;
          b.classList.toggle('active', on);
          b.setAttribute('aria-pressed', String(on));
        });
        uisfx.play('select');
        this.updateLegends();
        this.drawLoadingPanel();
      });
    });

    // Panel 2 layer selector
    this.el.querySelectorAll<HTMLButtonElement>('[data-of-layer]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const l = btn.dataset.ofLayer as BernoulliMapLayer;
        if (!l || l === this.mapLayer) return;
        this.mapLayer = l;
        this.cachedMapKey = '';
        this.el.querySelectorAll<HTMLButtonElement>('[data-of-layer]').forEach((b) => {
          const on = b.dataset.ofLayer === l;
          b.classList.toggle('active', on);
          b.setAttribute('aria-pressed', String(on));
        });
        uisfx.play('select');
        this.updateLegends();
        this.drawBernoulliPanel();
      });
    });

    // Panel 3 ion selector
    this.el.querySelectorAll<HTMLButtonElement>('[data-of-ion]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const ion = btn.dataset.ofIon as DtbIonCode;
        if (!ion || ion === this.dtbIon) return;
        this.dtbIon = ion;
        this.el.querySelectorAll<HTMLButtonElement>('[data-of-ion]').forEach((b) => {
          const on = b.dataset.ofIon === ion;
          b.classList.toggle('active', on);
          b.setAttribute('aria-pressed', String(on));
        });
        uisfx.play('select');
        void this.fetchDtbOnly();
      });
    });

    // Panel 4 mode selector
    this.el.querySelectorAll<HTMLButtonElement>('[data-of-p4]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.ofP4 as Panel4Mode;
        if (!mode || mode === this.panel4Mode) return;
        this.setPanel4Mode(mode);
        uisfx.play('select');
      });
    });

    // Sliders: cone opening angle & v_cut -> debounced full refresh
    this.coneSliderEl.addEventListener('input', () => {
      this.coneHalfAngleDeg = Number(this.coneSliderEl.value);
      this.coneValEl.textContent =
        this.coneHalfAngleDeg >= 90 ? '90° (4π)' : `${this.coneHalfAngleDeg}°`;
      this.drawBernoulliPanel(); // Immediate bicone guide update
      if (this.paramDebounceTimer !== null) window.clearTimeout(this.paramDebounceTimer);
      this.paramDebounceTimer = window.setTimeout(() => {
        void this.fetchFullAnalysis();
      }, 110);
    });

    this.vcutSliderEl.addEventListener('input', () => {
      this.vCutKms = Number(this.vcutSliderEl.value);
      this.vcutValEl.textContent = `${this.vCutKms}`;
      if (this.paramDebounceTimer !== null) window.clearTimeout(this.paramDebounceTimer);
      this.paramDebounceTimer = window.setTimeout(() => {
        void this.fetchFullAnalysis();
      }, 110);
    });

    // Live inclination slider -> fast DTB-only endpoint!
    this.incSliderEl.addEventListener('input', () => {
      this.inclinationDeg = Number(this.incSliderEl.value);
      this.updateInclinationLabel();
      if (this.dtbDebounceTimer !== null) window.clearTimeout(this.dtbDebounceTimer);
      this.dtbDebounceTimer = window.setTimeout(() => {
        void this.fetchDtbOnly();
      }, 65);
    });

    // CSV & LaTeX exports
    this.el.querySelector('[data-of-csv]')?.addEventListener('click', () => {
      if (!this.data?.csv) return;
      const blob = new Blob([this.data.csv], { type: 'text/csv;charset=utf-8' });
      triggerBlobDownload(blob, `halosight_outflows_${this.source}_${this.dtbIon.toLowerCase()}.csv`);
      uisfx.play('select');
      this.opts.onNotify?.('Exported Outflows CSV', `${this.data.source_label}`);
    });

    this.el.querySelector('[data-of-latex]')?.addEventListener('click', async () => {
      if (!this.data?.apj_latex) return;
      try {
        await navigator.clipboard.writeText(this.data.apj_latex);
        uisfx.play('select');
        this.opts.onNotify?.('Copied ApJ LaTeX Table', 'Ready to paste into manuscript');
      } catch {
        this.opts.onNotify?.('LaTeX Ready', 'Clipboard access unavailable in headless mode');
      }
    });

    // Canvas hover crosshairs
    this.loadingCanvasEl.addEventListener('mousemove', (e) => {
      if (!this.data?.loading.bins.length) return;
      const rect = this.loadingCanvasEl.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const pb = this.loadingPlotBox;
      if (x < pb.x || x > pb.x + pb.w) {
        this.hoverLoadingBinIdx = null;
      } else {
        const frac = (x - pb.x) / Math.max(1, pb.w);
        const rHover = pb.rMin + frac * (pb.rMax - pb.rMin);
        let best = 0;
        let bestD = Infinity;
        this.data.loading.bins.forEach((b, idx) => {
          const d = Math.abs(b.r_mid_kpc - rHover);
          if (d < bestD) {
            bestD = d;
            best = idx;
          }
        });
        this.hoverLoadingBinIdx = best;
      }
      this.drawLoadingPanel();
    });

    this.loadingCanvasEl.addEventListener('mouseleave', () => {
      this.hoverLoadingBinIdx = null;
      this.drawLoadingPanel();
    });

    this.dtbCanvasEl.addEventListener('mousemove', (e) => {
      if (!this.data?.dtb.velocity_kms.length) return;
      const rect = this.dtbCanvasEl.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const pb = this.dtbPlotBox;
      if (x < pb.x || x > pb.x + pb.w) {
        this.hoverDtbVelKms = null;
      } else {
        const frac = (x - pb.x) / Math.max(1, pb.w);
        this.hoverDtbVelKms = pb.vMin + frac * (pb.vMax - pb.vMin);
      }
      this.drawDtbPanel();
    });

    this.dtbCanvasEl.addEventListener('mouseleave', () => {
      this.hoverDtbVelKms = null;
      this.drawDtbPanel();
    });

    this.budgetCanvasEl.addEventListener('mousemove', (e) => {
      if (this.panel4Mode !== 'budget' || !this.data?.loading.bins.length) return;
      const rect = this.budgetCanvasEl.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const pb = this.budgetPlotBox;
      if (x < pb.x || x > pb.x + pb.w) {
        this.hoverBudgetBinIdx = null;
      } else {
        const frac = (x - pb.x) / Math.max(1, pb.w);
        const rHover = pb.rMin + frac * (pb.rMax - pb.rMin);
        let best = 0;
        let bestD = Infinity;
        this.data.loading.bins.forEach((b, idx) => {
          const d = Math.abs(b.r_mid_kpc - rHover);
          if (d < bestD) {
            bestD = d;
            best = idx;
          }
        });
        this.hoverBudgetBinIdx = best;
      }
      this.drawBudgetPanel();
    });

    this.budgetCanvasEl.addEventListener('mouseleave', () => {
      this.hoverBudgetBinIdx = null;
      this.drawBudgetPanel();
    });

    // ResizeObserver for crisp HiDPI canvas sizing
    this.ro = new ResizeObserver(() => {
      if (this.openState) {
        this.redrawAll();
      }
    });
    this.ro.observe(this.gridEl);
  }

  private updateInclinationLabel(): void {
    const tag =
      this.inclinationDeg <= 20
        ? 'Face-on'
        : this.inclinationDeg >= 70
          ? 'Edge-on'
          : 'Oblique';
    this.incValEl.textContent = `${this.inclinationDeg}° ${tag}`;
  }

  private setTabMode(tab: OutflowTabMode): void {
    this.tabMode = tab;
    this.el.querySelectorAll<HTMLButtonElement>('[data-of-tab]').forEach((b) => {
      const on = b.dataset.ofTab === tab;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    });

    if (tab === 'scalings' && this.panel4Mode === 'budget') {
      this.setPanel4Mode('scaling_mstar');
    }

    this.gridEl.className = `of-grid mode-${tab}`;
    const panels = this.el.querySelectorAll<HTMLElement>('[data-of-panel]');
    panels.forEach((p) => {
      const name = p.dataset.ofPanel;
      let visible = true;
      if (tab === 'loading') visible = name === 'loading' || name === 'budget';
      else if (tab === 'bernoulli') visible = name === 'bernoulli' || name === 'loading';
      else if (tab === 'dtb') visible = name === 'dtb' || name === 'bernoulli';
      else if (tab === 'scalings') visible = name === 'budget' || name === 'loading';
      p.style.display = visible ? 'flex' : 'none';
    });

    requestAnimationFrame(() => this.redrawAll());
  }

  private setPanel4Mode(mode: Panel4Mode): void {
    this.panel4Mode = mode;
    this.el.querySelectorAll<HTMLButtonElement>('[data-of-p4]').forEach((b) => {
      const on = b.dataset.ofP4 === mode;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    });
    const titleEl = this.el.querySelector('[data-slot="of-p4-title"]');
    if (titleEl) {
      if (mode === 'budget') {
        titleEl.innerHTML = formatMathHtml('Outflow vs Inflow Budget ($\\dot{M}(r)$)');
      } else if (mode === 'scaling_mstar') {
        titleEl.innerHTML = formatMathHtml('Population Scaling: $\\eta_M$ vs $M_*$');
      } else {
        titleEl.innerHTML = formatMathHtml('Outflow Velocity: $v_{\\rm out}$ vs $v_{\\rm circ}$');
      }
    }
    this.updateLegends();
    this.drawBudgetPanel();
  }

  isOpen(): boolean {
    return this.openState;
  }

  open(): void {
    (this._focusTrap ??= new ModalFocusTrap(this.el)).activate();
    this.openState = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    const card = this.el.querySelector<HTMLElement>('[data-outflows-lab-dialog]');
    card?.focus({ preventScroll: true });
    uisfx.play('popover-open');
    if (!this.data) {
      void this.fetchFullAnalysis();
    } else {
      requestAnimationFrame(() => this.redrawAll());
    }
  }

  /** Apply recorded macro parameters (r_shell_kpc, v_cut_kms, phases) and recompute. */
  applyMacroParams(params: {
    rShellKpc?: number;
    vCutKms?: number;
    phases?: string[];
  }): void {
    if (typeof params.vCutKms === 'number' && Number.isFinite(params.vCutKms)) {
      const clamped = Math.max(0, Math.min(500, Math.round(params.vCutKms)));
      this.vCutKms = clamped;
      if (this.vcutSliderEl) this.vcutSliderEl.value = String(clamped);
      if (this.vcutValEl) this.vcutValEl.textContent = `${clamped}`;
    }
    if (typeof params.rShellKpc === 'number' && Number.isFinite(params.rShellKpc) && params.rShellKpc > 0) {
      this.rShellKpc = params.rShellKpc;
    }
    if (Array.isArray(params.phases)) {
      this.activePhases = [...params.phases];
    }
    if (this.openState) {
      void this.fetchFullAnalysis();
    }
  }

  close(opts?: { silent?: boolean }): void {
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!this.openState) return;
    this.openState = false;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    if (!opts?.silent) {
      uisfx.play('popover-close');
      this.opts.onClose?.();
    }
  }

  private async fetchFullAnalysis(): Promise<void> {
    const seq = ++this.reqSeq;
    this.abortCtrl?.abort();
    this.abortCtrl = new AbortController();
    this.statusEl.textContent = 'Computing...';

    try {
      const resp = await fetch(`${API_BASE}/api/outflows/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: this.abortCtrl.signal,
        body: JSON.stringify({
          source: this.source,
          cone_half_angle_deg: this.coneHalfAngleDeg,
          v_cut_kms: this.vCutKms,
          inclination_deg: this.inclinationDeg,
          dtb_ion: this.dtbIon,
          ...(this.rShellKpc !== null ? { r_shell_kpc: this.rShellKpc } : {}),
          ...(this.activePhases.length > 0 ? { phases: this.activePhases } : {}),
          map_size: 72,
          n_radial_bins: 20,
        }),
      });
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
      const payload = (await resp.json()) as OutflowsAnalyzeApiResponse;
      if (seq !== this.reqSeq) return;
      this.data = payload;
      this.cachedMapKey = '';
      this.statusEl.textContent = `${payload.elapsed_ms.toFixed(0)} ms`;
      this.renderKpiStrip();
      this.updateLegends();
      this.redrawAll();
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return;
      this.statusEl.textContent = 'Error';
    }
  }

  private async fetchDtbOnly(): Promise<void> {
    if (!this.data) {
      void this.fetchFullAnalysis();
      return;
    }
    const seq = ++this.dtbReqSeq;
    this.dtbAbortCtrl?.abort();
    this.dtbAbortCtrl = new AbortController();
    this.statusEl.textContent = 'Synthesizing DTB...';

    try {
      const resp = await fetch(`${API_BASE}/api/outflows/down-the-barrel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: this.dtbAbortCtrl.signal,
        body: JSON.stringify({
          source: this.source,
          inclination_deg: this.inclinationDeg,
          dtb_ion: this.dtbIon,
          cone_half_angle_deg: this.coneHalfAngleDeg,
          v_cut_kms: this.vCutKms,
        }),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const dtbResp = (await resp.json()) as DownTheBarrelResult;
      if (seq !== this.dtbReqSeq || !this.data) return;
      this.data = {
        ...this.data,
        dtb: dtbResp,
      };
      this.statusEl.textContent = `DTB ${dtbResp.elapsed_ms.toFixed(0)} ms`;
      this.renderKpiStrip();
      this.updateLegends();
      this.drawDtbPanel();
      if (this.panel4Mode === 'scaling_vcirc') {
        this.drawBudgetPanel();
      }
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return;
      this.statusEl.textContent = 'Error';
    }
  }

  private renderKpiStrip(): void {
    if (!this.data) {
      this.kpiStripEl.innerHTML = '';
      return;
    }
    const { loading, bernoulli, dtb } = this.data;
    const coldPct = Math.round(loading.cold_mass_flux_frac * 100);
    const warmPct = Math.round(loading.warm_mass_flux_frac * 100);
    const hotPct = Math.round(loading.hot_mass_flux_frac * 100);
    const hotEPct = Math.round(loading.hot_energy_flux_frac * 100);
    const escPct = Math.round(bernoulli.global_f_escape_mass * 100);
    const fntPct = Math.round(bernoulli.global_f_fountain_mass * 100);
    const netFlux = loading.ref_mdot_out_msun_yr - loading.ref_mdot_in_msun_yr;

    this.kpiStripEl.innerHTML = `
      <div class="of-kpi-card" data-tooltip="Peak multiphase mass loading factor eta_M = Mdot_out / SFR across shells">
        <span class="of-kpi-label">${formatMathHtml('Mass Loading $\\eta_M$ (Peak / 10 kpc)')}</span>
        <span class="of-kpi-val">${fmtCompact(loading.peak_eta_m)} / ${fmtCompact(loading.ref_eta_m)}</span>
        <span class="of-kpi-sub">Cold ${coldPct}% / Warm ${warmPct}% / Hot ${hotPct}%</span>
      </div>
      <div class="of-kpi-card" data-tooltip="Peak energy loading factor eta_E = Edot_out / (eps_SN * SFR)">
        <span class="of-kpi-label">${formatMathHtml('Energy Loading $\\eta_E$')}</span>
        <span class="of-kpi-val">${loading.peak_eta_e.toFixed(3)} (10 kpc: ${loading.ref_eta_e.toFixed(3)})</span>
        <span class="of-kpi-sub">Hot wind carries ${hotEPct}% of energy</span>
      </div>
      <div class="of-kpi-card" data-tooltip="Metal loading factor eta_Z = Mdot_Z / (Z_ISM * SFR)">
        <span class="of-kpi-label">${formatMathHtml('Metal Loading $\\eta_Z$')}</span>
        <span class="of-kpi-val">${fmtCompact(loading.peak_eta_z)} (${formatMathHtml('$Z_{\\rm ISM}$')} ${loading.z_ism_zsun.toFixed(2)} ${formatMathHtml('$Z_\\odot$')})</span>
        <span class="of-kpi-sub">SFR ${loading.sfr_msun_yr.toFixed(1)} ${formatMathHtml('$M_\\odot\\,{\\rm yr}^{-1}$')}</span>
      </div>
      <div class="of-kpi-card" data-tooltip="Bernoulli escape fraction (vB > v(esc)) vs bound galactic fountain (vB ≤ v(esc))">
        <span class="of-kpi-label">${formatMathHtml('Bernoulli Escape ($v_B > v_{\\rm esc}$)')}</span>
        <span class="of-kpi-val">${escPct}% Escape / ${fntPct}% Fountain</span>
        <span class="of-kpi-sub">Hot ${Math.round(bernoulli.hot_f_escape_mass * 100)}% / Cold ${Math.round(bernoulli.cold_f_escape_mass * 100)}% unbound</span>
      </div>
      <div class="of-kpi-card" data-tooltip="Down-the-barrel blueshifted absorption centroid v_cen and 90% outflow velocity v_90">
        <span class="of-kpi-label">${formatMathHtml(`DTB ${dtb.ion_label} ($i$ = ${dtb.inclination_deg.toFixed(0)}°)`)}</span>
        <span class="of-kpi-val">${formatMathHtml(`$v_{\\rm cen}$ ${fmtSigned(dtb.v_cen_kms)} / $v_{90}$ ${fmtSigned(dtb.v_90_kms)} km/s`)}</span>
        <span class="of-kpi-sub">${formatMathHtml(`EW ${dtb.ew_abs_ang.toFixed(2)} Å / $C_f$ ${(dtb.mean_covering_fraction * 100).toFixed(0)}%`)}</span>
      </div>
      <div class="of-kpi-card" data-tooltip="Outflow vs inflow radial mass flux at reference radius">
        <span class="of-kpi-label">${formatMathHtml('Mass Flux $\\dot{M}_{\\rm out}$ / $\\dot{M}_{\\rm in}$')}</span>
        <span class="of-kpi-val">${loading.ref_mdot_out_msun_yr.toFixed(1)} / ${loading.ref_mdot_in_msun_yr.toFixed(1)} ${formatMathHtml('$M_\\odot\\,{\\rm yr}^{-1}$')}</span>
        <span class="of-kpi-sub">${formatMathHtml(`Net ${fmtSigned(netFlux, 1)} $M_\\odot\\,{\\rm yr}^{-1}$`)}</span>
      </div>
    `;
  }

  private updateLegends(): void {
    const p = this.palette();
    const pill = (color: string, labelHtml: string, dashed = false) =>
      `<span class="of-legend-pill"><span class="of-legend-swatch${dashed ? ' dashed' : ''}" style="--sw:${color}"></span><span>${labelHtml}</span></span>`;

    // Panel 1 legend
    let p1 =
      pill(p.cold, formatMathHtml('Cold ($<2\\times 10^4$ K)')) +
      pill(p.warm, 'Warm') +
      pill(p.hot, formatMathHtml('Hot ($>5\\times 10^5$ K)'));
    if (this.loadingMetric === 'eta_m') {
      p1 +=
        pill(p.refTng, 'TNG50', true) +
        pill(p.refTigress, 'TIGRESS', true) +
        pill(p.refClassy, 'CLASSY', true);
    }
    this.loadingLegendEl.innerHTML = p1;

    // Panel 2 legend
    if (this.mapLayer === 'vr') {
      this.mapLegendEl.innerHTML =
        pill(p.hot, formatMathHtml('Fast Outflow ($v_r > 0$)')) +
        pill(p.inflow, formatMathHtml('Inflow ($v_r < 0$)')) +
        pill(p.gold, formatMathHtml('Bicone $\\pm\\theta_{\\rm cone}$'), true);
    } else if (this.mapLayer === 'vb_ratio') {
      this.mapLegendEl.innerHTML =
        pill(p.emerald, formatMathHtml('Escaping ($v_B / v_{\\rm esc} > 1$)')) +
        pill(p.inflow, formatMathHtml('Fountain ($v_B / v_{\\rm esc} < 1$)')) +
        pill(p.gold, formatMathHtml('$v_B = v_{\\rm esc}$ Contour'), true);
    } else if (this.mapLayer === 'log_t') {
      this.mapLegendEl.innerHTML =
        pill('#fce884', formatMathHtml('Hot Wind ($>10^6$ K)')) +
        pill('#cb4149', formatMathHtml('Warm Interface ($10^5$ K)')) +
        pill('#3a0f6e', formatMathHtml('Cool Disk/Clouds ($10^4$ K)'));
    } else {
      this.mapLegendEl.innerHTML =
        pill(p.emerald, formatMathHtml('Unbound Escape ($v_B > 0$)')) +
        pill(p.inflow, formatMathHtml('Bound Fountain ($v_B < 0$)')) +
        pill(p.gold, formatMathHtml('$v_B = 0$ Separatrix'), true);
    }

    // Panel 3 legend
    const ion = this.data?.dtb;
    const fluorPill =
      ion?.fluorescent_label
        ? pill(p.violet, formatMathHtml('$\\text{Si II}^*\\,1265$ Fluor.'))
        : '';
    this.dtbLegendEl.innerHTML =
      pill(p.cold, 'Absorption') +
      pill(p.gold, 'P-Cygni Em.') +
      fluorPill +
      pill(p.hot, formatMathHtml('$v_{\\rm cen}$ / $v_{90}$'), true) +
      pill(p.emerald, formatMathHtml('$C_f(v)$'));

    // Panel 4 legend
    if (this.panel4Mode === 'budget') {
      this.budgetLegendEl.innerHTML =
        pill(p.hot, formatMathHtml('$\\dot{M}_{\\rm out}$ (Cold/Warm/Hot)')) +
        pill(p.inflow, formatMathHtml('$-\\dot{M}_{\\rm in}$ (Inflow)')) +
        pill(p.total, formatMathHtml('$\\dot{M}_{\\rm net}$')) +
        pill(p.emerald, formatMathHtml('$f_{\\rm esc}(r)$'), true);
    } else if (this.panel4Mode === 'scaling_mstar') {
      this.budgetLegendEl.innerHTML =
        pill(p.refTng, 'TNG50 (Nelson+19)') +
        pill(p.refClassy, 'CLASSY (Xu+22)') +
        pill(p.refTigress, 'TIGRESS (Kim+20)') +
        pill(p.gold, 'Active Galaxy');
    } else {
      this.budgetLegendEl.innerHTML =
        pill(p.refClassy, 'CLASSY (Xu+22)') +
        pill(p.hot, 'Heckman+15') +
        pill(p.refTng, 'TNG50 (Nelson+19)') +
        pill(p.gold, 'Active Galaxy');
    }
  }

  private setupCanvas(canvas: HTMLCanvasElement): {
    ctx: CanvasRenderingContext2D;
    w: number;
    h: number;
  } | null {
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return null;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const pw = Math.round(rect.width * dpr);
    const ph = Math.round(rect.height * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w: rect.width, h: rect.height };
  }

  private redrawAll(): void {
    this.drawLoadingPanel();
    this.drawBernoulliPanel();
    this.drawDtbPanel();
    this.drawBudgetPanel();
  }

  // -------------------------------------------------------------------------
  // Panel 1: Phase-Decomposed Wind Loading Factors
  // -------------------------------------------------------------------------
  private drawLoadingPanel(): void {
    const setup = this.setupCanvas(this.loadingCanvasEl);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const p = this.palette();

    ctx.fillStyle = p.bg;
    ctx.fillRect(0, 0, w, h);

    if (!this.data || !this.data.loading.bins.length) {
      ctx.fillStyle = p.textMuted;
      ctx.font = `12px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.fillText('Loading multiphase outflow profiles...', w / 2, h / 2);
      return;
    }

    const { loading, benchmarks } = this.data;
    const bins = loading.bins;
    const padL = 52;
    const padR = 16;
    const padT = 14;
    const padB = 30;
    const pw = Math.max(40, w - padL - padR);
    const ph = Math.max(40, h - padT - padB);

    const rMin = loading.r_min_kpc;
    const rMax = loading.r_max_kpc;
    this.loadingPlotBox = { x: padL, y: padT, w: pw, h: ph, rMin, rMax };

    const getVals = (b: RadialLoadingBin): [number, number, number, number] => {
      switch (this.loadingMetric) {
        case 'eta_m':
          return [b.eta_m_cold, b.eta_m_warm, b.eta_m_hot, b.eta_m_total];
        case 'eta_e':
          return [b.eta_e_cold, b.eta_e_warm, b.eta_e_hot, b.eta_e_total];
        case 'eta_z':
          return [b.eta_z_cold, b.eta_z_warm, b.eta_z_hot, b.eta_z_total];
        case 'eta_p':
          return [b.eta_p_cold, b.eta_p_warm, b.eta_p_hot, b.eta_p_total];
      }
    };

    let yMax = 0.01;
    for (const b of bins) {
      yMax = Math.max(yMax, getVals(b)[3]);
    }
    if (this.loadingMetric === 'eta_m') {
      for (const s of benchmarks.radial_reference_eta_m) {
        for (const pt of s.points) {
          if (pt.x >= rMin && pt.x <= rMax) {
            yMax = Math.max(yMax, Math.min(pt.y, yMax * 1.65));
          }
        }
      }
    }
    yMax *= 1.18;

    const toX = (r: number) => padL + ((r - rMin) / Math.max(1e-6, rMax - rMin)) * pw;
    const toY = (v: number) => padT + ph - (Math.max(0, Math.min(yMax, v)) / yMax) * ph;

    // Gridlines
    ctx.strokeStyle = p.grid;
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const yv = (yMax * i) / 4;
      const py = toY(yv);
      ctx.beginPath();
      ctx.moveTo(padL, py);
      ctx.lineTo(padL + pw, py);
      ctx.stroke();

      ctx.fillStyle = p.textMuted;
      ctx.font = `10px ${UI_SANS}`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(yv >= 10 ? yv.toFixed(0) : yv >= 1 ? yv.toFixed(1) : yv.toFixed(2), padL - 6, py);
    }

    const rTicks = 5;
    for (let i = 0; i <= rTicks; i++) {
      const rv = rMin + ((rMax - rMin) * i) / rTicks;
      const px = toX(rv);
      ctx.strokeStyle = p.grid;
      ctx.beginPath();
      ctx.moveTo(px, padT);
      ctx.lineTo(px, padT + ph);
      ctx.stroke();
      ctx.fillStyle = p.textMuted;
      ctx.font = `10px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(rv.toFixed(0), px, padT + ph + 4);
    }

    // Stacked areas: Cold (bottom), Warm (mid), Hot (top)
    const drawStackedBand = (
      yLoFn: (b: RadialLoadingBin) => number,
      yHiFn: (b: RadialLoadingBin) => number,
      fill: string,
      stroke: string,
    ) => {
      ctx.beginPath();
      bins.forEach((b, i) => {
        const px = toX(b.r_mid_kpc);
        const py = toY(yHiFn(b));
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      for (let i = bins.length - 1; i >= 0; i--) {
        ctx.lineTo(toX(bins[i].r_mid_kpc), toY(yLoFn(bins[i])));
      }
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();

      ctx.beginPath();
      bins.forEach((b, i) => {
        const px = toX(b.r_mid_kpc);
        const py = toY(yHiFn(b));
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1.4;
      ctx.stroke();
    };

    drawStackedBand(() => 0, (b) => getVals(b)[0], p.coldFill, p.cold);
    drawStackedBand(
      (b) => getVals(b)[0],
      (b) => getVals(b)[0] + getVals(b)[1],
      p.warmFill,
      p.warm,
    );
    drawStackedBand(
      (b) => getVals(b)[0] + getVals(b)[1],
      (b) => getVals(b)[3],
      p.hotFill,
      p.hot,
    );

    // Bold total loading curve
    ctx.beginPath();
    bins.forEach((b, i) => {
      const px = toX(b.r_mid_kpc);
      const py = toY(getVals(b)[3]);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.strokeStyle = p.total;
    ctx.lineWidth = 2.0;
    ctx.stroke();

    // Overlay TNG50 / TIGRESS / CLASSY radial scaling reference curves on eta_M
    if (this.loadingMetric === 'eta_m') {
      const refColors: Record<string, string> = {
        tng50_radial: p.refTng,
        tigress_radial: p.refTigress,
        classy_radial: p.refClassy,
      };
      ctx.save();
      ctx.beginPath();
      ctx.rect(padL, padT, pw, ph);
      ctx.clip();
      for (const series of benchmarks.radial_reference_eta_m) {
        const col = refColors[series.id] ?? p.textMuted;
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.5;
        ctx.setLineDash([5, 3]);
        ctx.beginPath();
        let started = false;
        for (const pt of series.points) {
          const px = toX(pt.x);
          const py = toY(pt.y);
          if (!started) {
            ctx.moveTo(px, py);
            started = true;
          } else {
            ctx.lineTo(px, py);
          }
        }
        ctx.stroke();
      }
      ctx.restore();
      ctx.setLineDash([]);
    }

    // Hover crosshair
    if (this.hoverLoadingBinIdx !== null && bins[this.hoverLoadingBinIdx]) {
      const b = bins[this.hoverLoadingBinIdx];
      const [vc, vw, vh, vt] = getVals(b);
      const px = toX(b.r_mid_kpc);
      ctx.strokeStyle = p.gold;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(px, padT);
      ctx.lineTo(px, padT + ph);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.fillStyle = p.gold;
      ctx.beginPath();
      ctx.arc(px, toY(vt), 3.6, 0, Math.PI * 2);
      ctx.fill();

      const sym =
        this.loadingMetric === 'eta_m'
          ? '$\\eta_M$'
          : this.loadingMetric === 'eta_e'
            ? '$\\eta_E$'
            : this.loadingMetric === 'eta_z'
              ? '$\\eta_Z$'
              : '$\\eta_p$';
      this.loadingReadoutEl.innerHTML = formatMathHtml(
        `$r$=${b.r_mid_kpc.toFixed(1)} kpc | ${sym}=${vt.toFixed(2)} (C:${vc.toFixed(2)} W:${vw.toFixed(2)} H:${vh.toFixed(2)})`,
      );
    } else {
      const sym =
        this.loadingMetric === 'eta_m'
          ? `Peak $\\eta_M$=${loading.peak_eta_m.toFixed(2)}`
          : this.loadingMetric === 'eta_e'
            ? `Peak $\\eta_E$=${loading.peak_eta_e.toFixed(3)}`
            : this.loadingMetric === 'eta_z'
              ? `Peak $\\eta_Z$=${loading.peak_eta_z.toFixed(2)}`
              : `Peak $\\eta_p$=${loading.peak_eta_p.toFixed(2)}`;
      this.loadingReadoutEl.innerHTML = formatMathHtml(
        `${sym} | $\\theta$=${loading.cone_half_angle_deg.toFixed(0)}°`,
      );
    }

    // Axes border & publication math labels
    ctx.strokeStyle = p.axis;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, pw, ph);

    drawMathText(ctx, 'r [kpc]', padL + pw / 2, h - 6, {
      align: 'center',
      baseline: 'bottom',
      color: p.textMuted,
      size: 10.5,
    });

    const yLabel =
      this.loadingMetric === 'eta_m'
        ? 'η_{M}(r)'
        : this.loadingMetric === 'eta_e'
          ? 'η_{E}(r)'
          : this.loadingMetric === 'eta_z'
            ? 'η_{Z}(r)'
            : 'η_{p}(r)';
    ctx.save();
    ctx.translate(13, padT + ph / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, yLabel, 0, 0, {
      align: 'center',
      baseline: 'middle',
      color: p.text,
      size: 11,
    });
    ctx.restore();
  }

  // -------------------------------------------------------------------------
  // Panel 2: 2D Edge-On Biconical Velocity & Bernoulli Map / (log T, v_B) Diagram
  // -------------------------------------------------------------------------
  private buildCached2dMap(): HTMLCanvasElement | null {
    if (!this.data) return null;
    const { bernoulli } = this.data;
    const light = this.isLightTheme();
    const key = `${this.source}|${this.mapLayer}|${light ? 'L' : 'D'}|${bernoulli.elapsed_ms}`;
    if (this.cachedMapKey === key && this.cachedMapCanvas) {
      return this.cachedMapCanvas;
    }

    const isPhase = this.mapLayer === 'phase_tvb';
    const dim = isPhase ? bernoulli.phase_bins : bernoulli.map_size;
    const off = document.createElement('canvas');
    off.width = dim;
    off.height = dim;
    const octx = off.getContext('2d');
    if (!octx) return null;
    const img = octx.createImageData(dim, dim);
    const px = img.data;

    const bgRgb: [number, number, number] = light ? [246, 246, 241] : [11, 14, 21];

    if (isPhase) {
      const vals = bernoulli.phase_logt_vb_flux;
      for (let iy = 0; iy < dim; iy++) {
        // flip y so high v_B is at top
        const srcY = dim - 1 - iy;
        for (let ix = 0; ix < dim; ix++) {
          const v = vals[srcY * dim + ix] ?? 0;
          const o = (iy * dim + ix) * 4;
          if (v <= 0.005) {
            px[o] = bgRgb[0];
            px[o + 1] = bgRgb[1];
            px[o + 2] = bgRgb[2];
            px[o + 3] = 255;
          } else {
            const [r, g, b] = sampleRgb(CMAP_INFERNO, v);
            px[o] = r;
            px[o + 1] = g;
            px[o + 2] = b;
            px[o + 3] = 255;
          }
        }
      }
    } else {
      const arr =
        this.mapLayer === 'vr'
          ? bernoulli.map_vr_kms
          : this.mapLayer === 'vb_ratio'
            ? bernoulli.map_vb_over_vesc
            : bernoulli.map_log_temp;

      for (let iy = 0; iy < dim; iy++) {
        for (let ix = 0; ix < dim; ix++) {
          const v = arr[iy * dim + ix];
          const o = (iy * dim + ix) * 4;
          if (v === null || !Number.isFinite(v)) {
            px[o] = bgRgb[0];
            px[o + 1] = bgRgb[1];
            px[o + 2] = bgRgb[2];
            px[o + 3] = 255;
            continue;
          }
          let rgb: [number, number, number];
          if (this.mapLayer === 'vr') {
            // Map [-350, +750] km/s with 0 at 0.5
            const t = v >= 0 ? 0.5 + 0.5 * Math.min(1, v / 650) : 0.5 + 0.5 * Math.max(-1, v / 260);
            rgb = sampleRgb(light ? CMAP_RDBU_LIGHT : CMAP_RDBU_DARK, t);
          } else if (this.mapLayer === 'vb_ratio') {
            // Map [0.2, 2.0] with 1.0 at 0.5 (fountain < 1, escaping > 1)
            const t =
              v >= 1.0
                ? 0.5 + 0.5 * Math.min(1, (v - 1.0) / 1.1)
                : 0.5 - 0.5 * Math.min(1, (1.0 - v) / 0.8);
            rgb = sampleRgb(light ? CMAP_BERNOULLI_LIGHT : CMAP_BERNOULLI_DARK, t);
          } else {
            const t = (v - 3.3) / (6.8 - 3.3);
            rgb = sampleRgb(CMAP_INFERNO, t);
          }
          px[o] = rgb[0];
          px[o + 1] = rgb[1];
          px[o + 2] = rgb[2];
          px[o + 3] = 255;
        }
      }
    }

    octx.putImageData(img, 0, 0);
    this.cachedMapKey = key;
    this.cachedMapCanvas = off;
    return off;
  }

  private drawBernoulliPanel(): void {
    const setup = this.setupCanvas(this.mapCanvasEl);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const p = this.palette();

    ctx.fillStyle = p.bg;
    ctx.fillRect(0, 0, w, h);

    if (!this.data) return;
    const { bernoulli } = this.data;
    const off = this.buildCached2dMap();
    if (!off) return;

    const padL = 50;
    const padR = 54;
    const padT = 14;
    const padB = 30;
    const availW = Math.max(40, w - padL - padR);
    const availH = Math.max(40, h - padT - padB);

    const isPhase = this.mapLayer === 'phase_tvb';
    const boxW = isPhase ? availW : Math.min(availW, availH);
    const boxH = isPhase ? availH : boxW;
    const ox = padL + (availW - boxW) * 0.5;
    const oy = padT + (availH - boxH) * 0.5;

    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(off, ox, oy, boxW, boxH);
    ctx.restore();

    if (isPhase) {
      // Draw v_B = 0 escape separatrix line
      const yZero =
        oy +
        boxH *
          (1 - (0 - bernoulli.vb_min_kms) / Math.max(1, bernoulli.vb_max_kms - bernoulli.vb_min_kms));
      ctx.strokeStyle = p.gold;
      ctx.lineWidth = 1.6;
      ctx.setLineDash([6, 3]);
      ctx.beginPath();
      ctx.moveTo(ox, yZero);
      ctx.lineTo(ox + boxW, yZero);
      ctx.stroke();
      ctx.setLineDash([]);

      // Zone labels
      ctx.font = `600 10px ${UI_SANS}`;
      ctx.fillStyle = p.emerald;
      ctx.textAlign = 'left';
      drawMathText(ctx, 'ESCAPING WIND (v_{B} > 0)', ox + 6, oy + 13, { align: 'left', size: 10, weight: 600, color: p.emerald });
      ctx.fillStyle = p.inflow;
      drawMathText(ctx, 'GALACTIC FOUNTAIN (v_{B} < 0)', ox + 6, oy + boxH - 6, { align: 'left', size: 10, weight: 600, color: p.inflow });

      // Ticks
      for (let lt = 3; lt <= 7; lt++) {
        const px =
          ox + ((lt - bernoulli.log_t_min) / (bernoulli.log_t_max - bernoulli.log_t_min)) * boxW;
        ctx.fillStyle = p.textMuted;
        ctx.font = `10px ${UI_SANS}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText(String(lt), px, oy + boxH + 4);
      }
      for (const vb of [-400, 0, 400, 800]) {
        const py =
          oy +
          boxH *
            (1 -
              (vb - bernoulli.vb_min_kms) /
                Math.max(1, bernoulli.vb_max_kms - bernoulli.vb_min_kms));
        ctx.fillStyle = p.textMuted;
        ctx.font = `10px ${UI_SANS}`;
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        ctx.fillText(fmtSigned(vb), ox - 5, py);
      }

      drawMathText(ctx, 'log_10(T / K)', ox + boxW / 2, h - 6, {
        align: 'center',
        baseline: 'bottom',
        color: p.textMuted,
        size: 10.5,
      });
      ctx.save();
      ctx.translate(12, oy + boxH / 2);
      ctx.rotate(-Math.PI / 2);
      drawMathText(ctx, 'v_{B} [km s^{-1}]', 0, 0, {
        align: 'center',
        baseline: 'middle',
        color: p.text,
        size: 10.5,
      });
      ctx.restore();
    } else {
      // Overlay biconical polar opening angle rays & galactic disk plane
      const cx = ox + boxW / 2;
      const cy = oy + boxH / 2;
      const rad = boxW * 0.49;
      const theta = (this.coneHalfAngleDeg * Math.PI) / 180;

      ctx.save();
      ctx.beginPath();
      ctx.rect(ox, oy, boxW, boxH);
      ctx.clip();

      // Disk midplane subtle line
      ctx.strokeStyle = p.light ? 'rgba(15, 23, 42, 0.35)' : 'rgba(248, 250, 252, 0.32)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(ox + 4, cy);
      ctx.lineTo(ox + boxW - 4, cy);
      ctx.stroke();

      // Bicone opening rays if cone < 90 deg
      if (this.coneHalfAngleDeg < 89) {
        ctx.strokeStyle = p.gold;
        ctx.lineWidth = 1.25;
        ctx.setLineDash([4, 3]);
        const dx = Math.sin(theta) * rad * 1.4;
        const dy = Math.cos(theta) * rad * 1.4;
        for (const sx of [-1, 1]) {
          for (const sy of [-1, 1]) {
            ctx.beginPath();
            ctx.moveTo(cx, cy);
            ctx.lineTo(cx + sx * dx, cy + sy * dy);
            ctx.stroke();
          }
        }
        ctx.setLineDash([]);
      }

      // Draw v_B / v_esc = 1 escape contour highlights
      if (this.mapLayer === 'vb_ratio') {
        const dim = bernoulli.map_size;
        const arr = bernoulli.map_vb_over_vesc;
        ctx.fillStyle = p.gold;
        const cellW = boxW / dim;
        const cellH = boxH / dim;
        for (let iy = 1; iy < dim - 1; iy++) {
          for (let ix = 1; ix < dim - 1; ix++) {
            const v = arr[iy * dim + ix];
            if (v === null || !Number.isFinite(v)) continue;
            const vr = arr[iy * dim + ix + 1];
            const vd = arr[(iy + 1) * dim + ix];
            const crossX = vr !== null && Number.isFinite(vr) && (v - 1.0) * (vr - 1.0) <= 0;
            const crossY = vd !== null && Number.isFinite(vd) && (v - 1.0) * (vd - 1.0) <= 0;
            if (crossX || crossY) {
              ctx.fillRect(ox + ix * cellW, oy + iy * cellH, Math.max(1.4, cellW * 0.7), Math.max(1.4, cellH * 0.7));
            }
          }
        }
      }
      ctx.restore();

      const ext = bernoulli.half_extent_kpc;
      const tickVals = [-ext, 0, ext];
      for (const tv of tickVals) {
        const frac = (tv + ext) / (2 * ext);
        ctx.fillStyle = p.textMuted;
        ctx.font = `10px ${UI_SANS}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText(tv === 0 ? '0' : `${tv > 0 ? '+' : '\u2212'}${Math.abs(tv).toFixed(0)}`, ox + frac * boxW, oy + boxH + 4);

        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        ctx.fillText(tv === 0 ? '0' : `${tv > 0 ? '+' : '\u2212'}${Math.abs(tv).toFixed(0)}`, ox - 5, oy + (1 - frac) * boxH);
      }

      drawMathText(ctx, 'R_{disk} [kpc]', ox + boxW / 2, h - 6, {
        align: 'center',
        baseline: 'bottom',
        color: p.textMuted,
        size: 10.5,
      });
      ctx.save();
      ctx.translate(12, oy + boxH / 2);
      ctx.rotate(-Math.PI / 2);
      drawMathText(ctx, 'z_{polar} [kpc]', 0, 0, {
        align: 'center',
        baseline: 'middle',
        color: p.text,
        size: 10.5,
      });
      ctx.restore();
    }

    // Border & Colorbar
    ctx.strokeStyle = p.axis;
    ctx.lineWidth = 1;
    ctx.strokeRect(ox, oy, boxW, boxH);

    const cbX = ox + boxW + 10;
    const cbW = 10;
    const stops =
      this.mapLayer === 'vr'
        ? p.light
          ? CMAP_RDBU_LIGHT
          : CMAP_RDBU_DARK
        : this.mapLayer === 'vb_ratio'
          ? p.light
            ? CMAP_BERNOULLI_LIGHT
            : CMAP_BERNOULLI_DARK
          : CMAP_INFERNO;
    for (let j = 0; j < boxH; j++) {
      const t = 1 - j / Math.max(1, boxH - 1);
      const [r, g, b] = sampleRgb(stops, t);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(cbX, oy + j, cbW, 1.5);
    }
    ctx.strokeStyle = p.axis;
    ctx.strokeRect(cbX, oy, cbW, boxH);

    ctx.fillStyle = p.textMuted;
    ctx.font = `9.5px ${UI_SANS}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const [cbTop, cbMid, cbBot] =
      this.mapLayer === 'vr'
        ? ['+650', '0', '\u2212260']
        : this.mapLayer === 'vb_ratio'
          ? ['2.1', '1.0', '0.2']
          : this.mapLayer === 'log_t'
            ? ['6.8', '5.0', '3.3']
            : ['High', 'Mid', 'Low'];
    ctx.fillText(cbTop, cbX + cbW + 4, oy + 5);
    ctx.fillText(cbMid, cbX + cbW + 4, oy + boxH / 2);
    ctx.fillText(cbBot, cbX + cbW + 4, oy + boxH - 5);

    this.mapReadoutEl.innerHTML = formatMathHtml(
      `$f_{\\rm esc}$=${(bernoulli.global_f_escape_mass * 100).toFixed(0)}% | $v_B$=${bernoulli.median_v_bernoulli_out_kms.toFixed(0)} vs $v_{\\rm esc}$=${bernoulli.median_v_esc_kms.toFixed(0)} km/s`,
    );
  }

  // -------------------------------------------------------------------------
  // Panel 3: Down-the-Barrel (DTB) Mock Spectrum + Doublet Covering Fraction C_f(v)
  // -------------------------------------------------------------------------
  private drawDtbPanel(): void {
    const setup = this.setupCanvas(this.dtbCanvasEl);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const p = this.palette();

    ctx.fillStyle = p.bg;
    ctx.fillRect(0, 0, w, h);

    if (!this.data?.dtb.velocity_kms.length) return;
    const dtb = this.data.dtb;

    const padL = 48;
    const padR = 14;
    const padT = 14;
    const padB = 28;
    const gap = 8;
    const pw = Math.max(40, w - padL - padR);
    const totalH = Math.max(60, h - padT - padB - gap);
    const topH = Math.round(totalH * 0.72);
    const botH = totalH - topH;
    const topY = padT;
    const botY = padT + topH + gap;

    const vMin = dtb.velocity_kms[0];
    const vMax = dtb.velocity_kms[dtb.velocity_kms.length - 1];
    this.dtbPlotBox = { x: padL, y: topY, w: pw, h: topH, vMin, vMax };

    let fMax = 1.28;
    for (const f of dtb.flux_total) {
      if (Number.isFinite(f)) fMax = Math.max(fMax, f + 0.14);
    }
    fMax = Math.min(2.1, fMax);
    const fMin = 0.0;

    const toX = (v: number) => padL + ((v - vMin) / Math.max(1, vMax - vMin)) * pw;
    const toYFlux = (f: number) =>
      topY + topH - ((Math.max(fMin, Math.min(fMax, f)) - fMin) / (fMax - fMin)) * topH;
    const toYCf = (cf: number) => botY + botH - Math.max(0, Math.min(1, cf)) * botH;

    // Velocity gridlines (shared top + bottom)
    for (const vt of [-800, -400, 0, 400, 800]) {
      const px = toX(vt);
      ctx.strokeStyle = vt === 0 ? p.axis : p.grid;
      ctx.lineWidth = vt === 0 ? 1.2 : 1;
      if (vt === 0) ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(px, topY);
      ctx.lineTo(px, topY + topH);
      ctx.moveTo(px, botY);
      ctx.lineTo(px, botY + botH);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.fillStyle = p.textMuted;
      ctx.font = `10px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(vt === 0 ? '0' : fmtSigned(vt), px, botY + botH + 4);
    }

    // Continuum F = 1.0 line
    const yOne = toYFlux(1.0);
    ctx.strokeStyle = p.axis;
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(padL, yOne);
    ctx.lineTo(padL + pw, yOne);
    ctx.stroke();
    ctx.setLineDash([]);

    // Y ticks for Flux
    for (const ft of [0, 0.5, 1.0, 1.5]) {
      if (ft > fMax) continue;
      const py = toYFlux(ft);
      ctx.strokeStyle = p.grid;
      ctx.beginPath();
      ctx.moveTo(padL, py);
      ctx.lineTo(padL + pw, py);
      ctx.stroke();
      ctx.fillStyle = p.textMuted;
      ctx.font = `9.5px ${UI_SANS}`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(ft.toFixed(1), padL - 5, py);
    }

    // Shaded blueshifted absorption trough (1 - F_abs_blue)
    ctx.beginPath();
    ctx.moveTo(toX(vMin), yOne);
    for (let i = 0; i < dtb.velocity_kms.length; i++) {
      ctx.lineTo(toX(dtb.velocity_kms[i]), toYFlux(Math.min(1.0, dtb.flux_abs_blue[i])));
    }
    ctx.lineTo(toX(vMax), yOne);
    ctx.closePath();
    ctx.fillStyle = p.coldFill;
    ctx.fill();

    // Shaded redshifted P-Cygni emission excess (above continuum 1.0)
    ctx.beginPath();
    ctx.moveTo(toX(vMin), yOne);
    for (let i = 0; i < dtb.velocity_kms.length; i++) {
      ctx.lineTo(toX(dtb.velocity_kms[i]), toYFlux(1.0 + Math.max(0, dtb.flux_emission[i])));
    }
    ctx.lineTo(toX(vMax), yOne);
    ctx.closePath();
    ctx.fillStyle = p.warmFill;
    ctx.fill();

    // Fluorescent Si II* 1265 overlay when Si II active
    if (dtb.fluorescent_label && dtb.flux_fluorescent_aligned.some((v) => v > 0.01)) {
      ctx.beginPath();
      for (let i = 0; i < dtb.velocity_kms.length; i++) {
        const px = toX(dtb.velocity_kms[i]);
        const py = toYFlux(1.0 + dtb.flux_fluorescent_aligned[i]);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.strokeStyle = p.violet;
      ctx.lineWidth = 1.6;
      ctx.setLineDash([4, 2]);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Total observed DTB spectrum curve
    ctx.beginPath();
    for (let i = 0; i < dtb.velocity_kms.length; i++) {
      const px = toX(dtb.velocity_kms[i]);
      const py = toYFlux(dtb.flux_total[i]);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.strokeStyle = p.total;
    ctx.lineWidth = 1.9;
    ctx.stroke();

    // Kinematic velocity markers: v_cen, v_90, v_max
    const drawVelMarker = (vel: number, label: string, col: string, rowOff: number) => {
      if (vel < vMin || vel > vMax) return;
      const px = toX(vel);
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.25;
      ctx.setLineDash([3, 2]);
      ctx.beginPath();
      ctx.moveTo(px, topY + 2);
      ctx.lineTo(px, topY + topH);
      ctx.stroke();
      ctx.setLineDash([]);
      drawMathText(ctx, label, px + 3, topY + 10 + rowOff * 12, {
        align: px > padL + pw - 55 ? 'right' : 'left',
        baseline: 'middle',
        color: col,
        size: 9.5,
      });
    };

    drawVelMarker(dtb.v_cen_kms, `v_{cen}`, p.hot, 0);
    drawVelMarker(dtb.v_90_kms, `v_{90}`, p.gold, 1);

    // Bottom panel: Covering Fraction C_f(v)
    ctx.fillStyle = p.textMuted;
    ctx.font = `9px ${UI_SANS}`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText('1.0', padL - 5, botY + 4);
    ctx.fillText('0.0', padL - 5, botY + botH - 3);

    // True covering fraction (dashed)
    ctx.beginPath();
    for (let i = 0; i < dtb.velocity_kms.length; i++) {
      const px = toX(dtb.velocity_kms[i]);
      const py = toYCf(dtb.covering_fraction_true[i]);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.strokeStyle = p.textMuted;
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.stroke();
    ctx.setLineDash([]);

    // Doublet-inverted C_f(v) (emerald solid + fill)
    ctx.beginPath();
    ctx.moveTo(toX(vMin), toYCf(0));
    for (let i = 0; i < dtb.velocity_kms.length; i++) {
      ctx.lineTo(toX(dtb.velocity_kms[i]), toYCf(dtb.covering_fraction_doublet[i]));
    }
    ctx.lineTo(toX(vMax), toYCf(0));
    ctx.closePath();
    ctx.fillStyle = p.light ? 'rgba(4, 120, 87, 0.20)' : 'rgba(52, 211, 153, 0.22)';
    ctx.fill();

    ctx.beginPath();
    for (let i = 0; i < dtb.velocity_kms.length; i++) {
      const px = toX(dtb.velocity_kms[i]);
      const py = toYCf(dtb.covering_fraction_doublet[i]);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.strokeStyle = p.emerald;
    ctx.lineWidth = 1.6;
    ctx.stroke();

    // Borders
    ctx.strokeStyle = p.axis;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, topY, pw, topH);
    ctx.strokeRect(padL, botY, pw, botH);

    // Hover crosshair
    if (this.hoverDtbVelKms !== null) {
      const hv = this.hoverDtbVelKms;
      const idx = Math.round(((hv - vMin) / Math.max(1, vMax - vMin)) * (dtb.velocity_kms.length - 1));
      const ci = Math.max(0, Math.min(dtb.velocity_kms.length - 1, idx));
      const px = toX(dtb.velocity_kms[ci]);
      ctx.strokeStyle = p.gold;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(px, topY);
      ctx.lineTo(px, botY + botH);
      ctx.stroke();
      this.dtbReadoutEl.innerHTML = formatMathHtml(
        `$v$=${fmtSigned(dtb.velocity_kms[ci])} km/s | $F$=${dtb.flux_total[ci].toFixed(2)} | $C_f$=${(dtb.covering_fraction_doublet[ci] * 100).toFixed(0)}%`,
      );
    } else {
      this.dtbReadoutEl.innerHTML = formatMathHtml(
        `${dtb.transition_label} | $v_{\\rm cen}$=${fmtSigned(dtb.v_cen_kms)} | $v_{90}$=${fmtSigned(dtb.v_90_kms)} | $v_{\\rm max}$=${fmtSigned(dtb.v_max_kms)} km/s`,
      );
    }

    drawMathText(ctx, 'v_los [km s^{-1}]', padL + pw / 2, h - 5, {
      align: 'center',
      baseline: 'bottom',
      color: p.textMuted,
      size: 10.5,
    });
    ctx.save();
    ctx.translate(12, topY + topH / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'F / F_{c}', 0, 0, {
      align: 'center',
      baseline: 'middle',
      color: p.text,
      size: 10.5,
    });
    ctx.restore();
    ctx.save();
    ctx.translate(12, botY + botH / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'C_{f}', 0, 0, {
      align: 'center',
      baseline: 'middle',
      color: p.emerald,
      size: 10,
    });
    ctx.restore();
  }

  // -------------------------------------------------------------------------
  // Panel 4: Radial Outflow vs Inflow Mass Flux Budget OR Population Scalings
  // -------------------------------------------------------------------------
  private drawBudgetPanel(): void {
    const setup = this.setupCanvas(this.budgetCanvasEl);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const p = this.palette();

    ctx.fillStyle = p.bg;
    ctx.fillRect(0, 0, w, h);

    if (!this.data) return;

    if (this.panel4Mode === 'budget') {
      this.drawFluxBudgetChart(ctx, w, h);
    } else if (this.panel4Mode === 'scaling_mstar') {
      this.drawScalingMstarChart(ctx, w, h);
    } else {
      this.drawScalingVcircChart(ctx, w, h);
    }
  }

  private drawFluxBudgetChart(ctx: CanvasRenderingContext2D, w: number, h: number): void {
    if (!this.data) return;
    const p = this.palette();
    const { loading } = this.data;
    const bins = loading.bins;
    if (!bins.length) return;

    const padL = 52;
    const padR = 42;
    const padT = 14;
    const padB = 30;
    const pw = Math.max(40, w - padL - padR);
    const ph = Math.max(40, h - padT - padB);

    const rMin = loading.r_min_kpc;
    const rMax = loading.r_max_kpc;
    this.budgetPlotBox = { x: padL, y: padT, w: pw, h: ph, rMin, rMax };

    let maxPos = 0.5;
    let maxNeg = 0.2;
    for (const b of bins) {
      maxPos = Math.max(maxPos, b.mdot_out_total);
      maxNeg = Math.max(maxNeg, b.mdot_in_total);
    }
    const yHi = maxPos * 1.18;
    const yLo = -Math.max(maxNeg * 1.25, yHi * 0.28);

    const toX = (r: number) => padL + ((r - rMin) / Math.max(1e-6, rMax - rMin)) * pw;
    const toY = (v: number) => padT + ph - ((v - yLo) / (yHi - yLo)) * ph;
    const toYEsc = (f: number) => padT + ph - Math.max(0, Math.min(1, f)) * ph;
    const yZero = toY(0);

    // Gridlines
    ctx.strokeStyle = p.grid;
    ctx.lineWidth = 1;
    const yStep = yHi > 20 ? 10 : yHi > 8 ? 5 : yHi > 2 ? 1 : 0.5;
    const firstTick = Math.ceil(yLo / yStep) * yStep;
    for (let yv = firstTick; yv <= yHi + 1e-6; yv += yStep) {
      const py = toY(yv);
      ctx.strokeStyle = Math.abs(yv) < 1e-6 ? p.axis : p.grid;
      ctx.beginPath();
      ctx.moveTo(padL, py);
      ctx.lineTo(padL + pw, py);
      ctx.stroke();

      ctx.fillStyle = p.textMuted;
      ctx.font = `9.5px ${UI_SANS}`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(Math.abs(yv) < 1e-6 ? '0' : fmtSigned(yv, yStep < 1 ? 1 : 0), padL - 6, py);
    }

    // X ticks
    for (let i = 0; i <= 5; i++) {
      const rv = rMin + ((rMax - rMin) * i) / 5;
      const px = toX(rv);
      ctx.strokeStyle = p.grid;
      ctx.beginPath();
      ctx.moveTo(px, padT);
      ctx.lineTo(px, padT + ph);
      ctx.stroke();
      ctx.fillStyle = p.textMuted;
      ctx.font = `10px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(rv.toFixed(0), px, padT + ph + 4);
    }

    // Stacked positive outflow bars/area: Cold + Warm + Hot
    const fillArea = (
      loFn: (b: RadialLoadingBin) => number,
      hiFn: (b: RadialLoadingBin) => number,
      fill: string,
    ) => {
      ctx.beginPath();
      bins.forEach((b, i) => {
        const px = toX(b.r_mid_kpc);
        const py = toY(hiFn(b));
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      for (let i = bins.length - 1; i >= 0; i--) {
        ctx.lineTo(toX(bins[i].r_mid_kpc), toY(loFn(bins[i])));
      }
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
    };

    fillArea(() => 0, (b) => b.mdot_out_cold, p.coldFill);
    fillArea((b) => b.mdot_out_cold, (b) => b.mdot_out_cold + b.mdot_out_warm, p.warmFill);
    fillArea((b) => b.mdot_out_cold + b.mdot_out_warm, (b) => b.mdot_out_total, p.hotFill);

    // Negative shaded inflow area (-Mdot_in)
    fillArea((b) => -b.mdot_in_total, () => 0, p.inflowFill);

    ctx.beginPath();
    bins.forEach((b, i) => {
      const px = toX(b.r_mid_kpc);
      const py = toY(-b.mdot_in_total);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.strokeStyle = p.inflow;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Net mass flux Mdot_net = Mdot_out - Mdot_in
    ctx.beginPath();
    bins.forEach((b, i) => {
      const px = toX(b.r_mid_kpc);
      const py = toY(b.mdot_net_total);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.strokeStyle = p.total;
    ctx.lineWidth = 2.0;
    ctx.stroke();

    // Zero baseline
    ctx.strokeStyle = p.axis;
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(padL, yZero);
    ctx.lineTo(padL + pw, yZero);
    ctx.stroke();

    // Right-axis Escape Fraction f_esc(r) curve (dashed emerald)
    ctx.beginPath();
    bins.forEach((b, i) => {
      const px = toX(b.r_mid_kpc);
      const py = toYEsc(b.f_escape_mass);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.strokeStyle = p.emerald;
    ctx.lineWidth = 1.7;
    ctx.setLineDash([5, 3]);
    ctx.stroke();
    ctx.setLineDash([]);

    // Right-axis ticks for f_esc
    for (const f of [0, 0.5, 1.0]) {
      const py = toYEsc(f);
      ctx.fillStyle = p.emerald;
      ctx.font = `9.5px ${UI_SANS}`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${Math.round(f * 100)}%`, padL + pw + 5, py);
    }

    // Hover crosshair
    if (this.hoverBudgetBinIdx !== null && bins[this.hoverBudgetBinIdx]) {
      const b = bins[this.hoverBudgetBinIdx];
      const px = toX(b.r_mid_kpc);
      ctx.strokeStyle = p.gold;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(px, padT);
      ctx.lineTo(px, padT + ph);
      ctx.stroke();
      ctx.setLineDash([]);
      this.budgetReadoutEl.innerHTML = formatMathHtml(
        `$r$=${b.r_mid_kpc.toFixed(1)} kpc | Out ${b.mdot_out_total.toFixed(1)} / In ${b.mdot_in_total.toFixed(1)} | $f_{\\rm esc}$=${(b.f_escape_mass * 100).toFixed(0)}%`,
      );
    } else {
      this.budgetReadoutEl.innerHTML = formatMathHtml(
        `10 kpc: Out ${loading.ref_mdot_out_msun_yr.toFixed(1)} / In ${loading.ref_mdot_in_msun_yr.toFixed(1)} $M_\\odot\\,{\\rm yr}^{-1}$`,
      );
    }

    ctx.strokeStyle = p.axis;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, pw, ph);

    drawMathText(ctx, 'r [kpc]', padL + pw / 2, h - 6, {
      align: 'center',
      baseline: 'bottom',
      color: p.textMuted,
      size: 10.5,
    });
    ctx.save();
    ctx.translate(12, padT + ph / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Ṁ [M_{⊙} yr^{-1}]', 0, 0, {
      align: 'center',
      baseline: 'middle',
      color: p.text,
      size: 10.5,
    });
    ctx.restore();
  }

  private drawScalingMstarChart(ctx: CanvasRenderingContext2D, w: number, h: number): void {
    if (!this.data) return;
    const p = this.palette();
    const { loading, benchmarks } = this.data;

    const padL = 52;
    const padR = 16;
    const padT = 14;
    const padB = 30;
    const pw = Math.max(40, w - padL - padR);
    const ph = Math.max(40, h - padT - padB);

    const xMin = 7.4;
    const xMax = 11.5;
    const logYMin = -0.8; // 0.16
    const logYMax = 1.6; // 40

    const toX = (lm: number) => padL + ((lm - xMin) / (xMax - xMin)) * pw;
    const toY = (eta: number) => {
      const ly = Math.log10(Math.max(1e-3, eta));
      return padT + ph - ((ly - logYMin) / (logYMax - logYMin)) * ph;
    };

    // Gridlines
    for (const lm of [8, 9, 10, 11]) {
      const px = toX(lm);
      ctx.strokeStyle = p.grid;
      ctx.beginPath();
      ctx.moveTo(px, padT);
      ctx.lineTo(px, padT + ph);
      ctx.stroke();
      ctx.fillStyle = p.textMuted;
      ctx.font = `10px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(String(lm), px, padT + ph + 4);
    }
    for (const eta of [0.2, 0.5, 1, 2, 5, 10, 30]) {
      const py = toY(eta);
      if (py < padT || py > padT + ph) continue;
      ctx.strokeStyle = p.grid;
      ctx.beginPath();
      ctx.moveTo(padL, py);
      ctx.lineTo(padL + pw, py);
      ctx.stroke();
      ctx.fillStyle = p.textMuted;
      ctx.font = `9.5px ${UI_SANS}`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(eta >= 1 ? String(eta) : eta.toFixed(1), padL - 5, py);
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, pw, ph);
    ctx.clip();

    const colors: Record<string, string> = {
      tng50_nelson19: p.refTng,
      classy_xu22: p.refClassy,
      tigress_kim20: p.refTigress,
    };

    for (const s of benchmarks.eta_m_vs_mstar) {
      const col = colors[s.id] ?? p.textMuted;
      // Uncertainty band
      ctx.beginPath();
      s.points.forEach((pt, i) => {
        const px = toX(pt.x);
        const py = toY(pt.y_hi ?? pt.y * 1.4);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      for (let i = s.points.length - 1; i >= 0; i--) {
        const pt = s.points[i];
        ctx.lineTo(toX(pt.x), toY(pt.y_lo ?? pt.y * 0.6));
      }
      ctx.closePath();
      ctx.fillStyle = col;
      ctx.globalAlpha = 0.13;
      ctx.fill();
      ctx.globalAlpha = 1;

      ctx.beginPath();
      s.points.forEach((pt, i) => {
        const px = toX(pt.x);
        const py = toY(pt.y);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.9;
      ctx.stroke();
    }

    // Observed CLASSY & Heckman+15 galaxies
    for (const g of benchmarks.obs_galaxies) {
      const px = toX(g.log_mstar);
      const py = toY(g.eta_m);
      ctx.fillStyle = g.survey.includes('CLASSY') ? p.refClassy : p.hot;
      ctx.beginPath();
      ctx.arc(px, py, 3.2, 0, Math.PI * 2);
      ctx.fill();
    }

    // Active galaxy star marker
    const gx = toX(Math.log10(Math.max(1e7, loading.m_star_msun)));
    const gy = toY(Math.max(0.05, loading.ref_eta_m));
    this.drawStar(ctx, gx, gy, 7.5, p.gold, p.total);

    ctx.restore();

    ctx.strokeStyle = p.axis;
    ctx.strokeRect(padL, padT, pw, ph);

    this.budgetReadoutEl.innerHTML = formatMathHtml(
      `$\\log M_\\star$=${safeLog10Fixed(loading.m_star_msun, 2)} | $\\eta_M$(10 kpc)=${safeFixed(loading.ref_eta_m, 2)}`,
    );

    drawMathText(ctx, 'log_10(M_{★} / M_{⊙})', padL + pw / 2, h - 6, {
      align: 'center',
      baseline: 'bottom',
      color: p.textMuted,
      size: 10.5,
    });
    ctx.save();
    ctx.translate(12, padT + ph / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'η_{M}', 0, 0, {
      align: 'center',
      baseline: 'middle',
      color: p.text,
      size: 11,
    });
    ctx.restore();
  }

  private drawScalingVcircChart(ctx: CanvasRenderingContext2D, w: number, h: number): void {
    if (!this.data) return;
    const p = this.palette();
    const { loading, dtb, benchmarks } = this.data;

    const padL = 52;
    const padR = 16;
    const padT = 14;
    const padB = 30;
    const pw = Math.max(40, w - padL - padR);
    const ph = Math.max(40, h - padT - padB);

    const xMin = 30;
    const xMax = 300;
    const yMin = 0;
    const yMax = 800;

    const toX = (vc: number) => padL + ((vc - xMin) / (xMax - xMin)) * pw;
    const toY = (vo: number) => padT + ph - ((vo - yMin) / (yMax - yMin)) * ph;

    for (const vc of [50, 100, 150, 200, 250]) {
      const px = toX(vc);
      ctx.strokeStyle = p.grid;
      ctx.beginPath();
      ctx.moveTo(px, padT);
      ctx.lineTo(px, padT + ph);
      ctx.stroke();
      ctx.fillStyle = p.textMuted;
      ctx.font = `10px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(String(vc), px, padT + ph + 4);
    }
    for (const vo of [0, 200, 400, 600, 800]) {
      const py = toY(vo);
      ctx.strokeStyle = p.grid;
      ctx.beginPath();
      ctx.moveTo(padL, py);
      ctx.lineTo(padL + pw, py);
      ctx.stroke();
      ctx.fillStyle = p.textMuted;
      ctx.font = `9.5px ${UI_SANS}`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(vo), padL - 5, py);
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, pw, ph);
    ctx.clip();

    const colors: Record<string, string> = {
      classy_vout: p.refClassy,
      heckman15_vout: p.hot,
      tng50_vout: p.refTng,
    };

    for (const s of benchmarks.vout_vs_vcirc) {
      const col = colors[s.id] ?? p.textMuted;
      ctx.beginPath();
      s.points.forEach((pt, i) => {
        const px = toX(pt.x);
        const py = toY(pt.y);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.9;
      ctx.stroke();
    }

    for (const g of benchmarks.obs_galaxies) {
      ctx.fillStyle = g.survey.includes('CLASSY') ? p.refClassy : p.hot;
      ctx.beginPath();
      ctx.arc(toX(g.v_circ_kms), toY(g.v_out_kms), 3.2, 0, Math.PI * 2);
      ctx.fill();
    }

    // Active galaxy plotted using |v_90| from active DTB spectrum
    const activeVout = Math.abs(dtb.v_90_kms);
    this.drawStar(ctx, toX(loading.v_circ_kms), toY(activeVout), 7.5, p.gold, p.total);
    ctx.restore();

    ctx.strokeStyle = p.axis;
    ctx.strokeRect(padL, padT, pw, ph);

    this.budgetReadoutEl.innerHTML = formatMathHtml(
      `$v_{\\rm circ}$=${loading.v_circ_kms.toFixed(0)} km/s | $|v_{90}|$=${activeVout.toFixed(0)} km/s`,
    );

    drawMathText(ctx, 'v_circ [km s^{-1}]', padL + pw / 2, h - 6, {
      align: 'center',
      baseline: 'bottom',
      color: p.textMuted,
      size: 10.5,
    });
    ctx.save();
    ctx.translate(12, padT + ph / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'v_{out} [km s^{-1}]', 0, 0, {
      align: 'center',
      baseline: 'middle',
      color: p.text,
      size: 10.5,
    });
    ctx.restore();
  }

  private drawStar(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    outerR: number,
    fill: string,
    stroke: string,
  ): void {
    const innerR = outerR * 0.45;
    ctx.beginPath();
    for (let i = 0; i < 10; i++) {
      const r = i % 2 === 0 ? outerR : innerR;
      const a = -Math.PI / 2 + (i * Math.PI) / 5;
      const x = cx + Math.cos(a) * r;
      const y = cy + Math.sin(a) * r;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1.2;
    ctx.stroke();
  }

  destroy(): void {
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.ro?.disconnect();
    this.unsubStore?.();
    this.abortCtrl?.abort();
    this.dtbAbortCtrl?.abort();
    if (this.paramDebounceTimer !== null) window.clearTimeout(this.paramDebounceTimer);
    if (this.dtbDebounceTimer !== null) window.clearTimeout(this.dtbDebounceTimer);
  }
}
