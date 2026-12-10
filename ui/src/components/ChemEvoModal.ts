import '../styles/chem-evo-modal.css';
import { triggerBlobDownload } from '../lib/exportUtils';
import { API_BASE } from '../api/client';
import { store } from '../state/store';
import { uisfx } from '../utils/uisfx';
import { drawMathText, escapeHtml, formatMathHtml } from '../utils/mathFormat';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { UI_SANS } from '../utils/typography';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
export type ChemPresetId =
  | 'milky_way_disk'
  | 'jwst_highz_starburst'
  | 'dwarf_irregular_lmc'
  | 'massive_quenched_elliptical'
  | 'closed_box_analytical'
  | 'active';

export type ChemTabId = 'alpha_fe' | 'no_co' | 'metal_budget' | 'yield_channels';
export type YieldViewMode = 'cumulative' | 'rate';

interface ResolvedChemParams {
  preset_id: string;
  preset_label: string;
  sfe_gyr_inv: number;
  eta_m: number;
  tau_ia_myr: number;
  f_dust: number;
  f_esc: number;
  inflow_mass_msun: number;
  inflow_timescale_gyr: number;
  initial_gas_msun: number;
  recycle_rate_gyr_inv: number;
  t_max_gyr: number;
  quench_time_gyr: number | null;
  vms_nitrogen_boost: number;
  closed_box_analytical: boolean;
  n_steps: number;
  return_fraction: number;
  effective_yield_z: number;
}

interface ChemEvoStep {
  time_gyr: number;
  sfr_msun_yr: number;
  m_gas_msun: number;
  m_star_msun: number;
  m_cgm_msun: number;
  m_igm_msun: number;
  f_gas: number;
  z_total: number;
  z_solar: number;
  z_closed_box_analytic: number;
  fe_h: number;
  alpha_fe: number;
  o_fe: number;
  mg_fe: number;
  si_fe: number;
  oh_12_plus_log: number;
  log_n_o: number;
  log_c_o: number;
  n_o_bracket: number;
  c_o_bracket: number;
  rate_o_ccsn: number;
  rate_o_snia: number;
  rate_o_agb: number;
  rate_fe_ccsn: number;
  rate_fe_snia: number;
  rate_n_ccsn: number;
  rate_n_agb: number;
  rate_n_vms: number;
  rate_c_ccsn: number;
  rate_c_agb: number;
  cum_o_ccsn: number;
  cum_o_snia: number;
  cum_fe_ccsn: number;
  cum_fe_snia: number;
  cum_n_ccsn: number;
  cum_n_agb: number;
  cum_n_vms: number;
  cum_c_ccsn: number;
  cum_c_agb: number;
  m_z_produced_msun: number;
  m_z_reservoirs_sum_msun: number;
}

interface AlphaKneeSummary {
  knee_time_gyr: number;
  knee_fe_h: number;
  knee_alpha_fe: number;
  plateau_alpha_fe: number;
  final_alpha_fe: number;
  final_fe_h: number;
  alpha_drop_dex: number;
}

interface Peeples14Benchmark {
  citation: string;
  log_mstar_msun: number;
  frac_stars: number;
  frac_stars_err: number;
  frac_ism_gas: number;
  frac_ism_gas_err: number;
  frac_dust: number;
  frac_dust_err: number;
  frac_cgm_cool: number;
  frac_cgm_warm: number;
  frac_cgm_hot: number;
  frac_cgm_total: number;
  frac_cgm_err: number;
  frac_ejected_igm: number;
  frac_ejected_err: number;
}

interface SnapshotAbundancePoint {
  r_kpc: number;
  fe_h: number;
  alpha_fe: number;
  oh_12_plus_log: number;
  log_n_o: number;
  log_c_o: number;
  z_zsun: number;
  phase_label: string;
}

interface MetalBudgetResult {
  source_label: string;
  total_metals_produced_msun: number;
  total_metals_accounted_msun: number;
  conservation_rel_error: number;
  m_z_stars_msun: number;
  m_z_ism_gas_msun: number;
  m_z_dust_msun: number;
  m_z_cgm_cool_msun: number;
  m_z_cgm_warm_msun: number;
  m_z_cgm_hot_msun: number;
  m_z_cgm_total_msun: number;
  m_z_ejected_igm_msun: number;
  frac_stars: number;
  frac_ism_gas: number;
  frac_dust: number;
  frac_cgm_cool: number;
  frac_cgm_warm: number;
  frac_cgm_hot: number;
  frac_cgm_total: number;
  frac_ejected_igm: number;
  outside_galaxy_fraction: number;
  missing_metals_fraction: number;
  m_star_msun: number;
  z_ism_zsun: number;
  z_cgm_zsun: number;
  peeples14_comparison: Peeples14Benchmark;
  snapshot_abundance_points: SnapshotAbundancePoint[];
}

interface ChemEvoResult {
  params: ResolvedChemParams;
  steps: ChemEvoStep[];
  knee: AlphaKneeSummary;
  metal_budget: MetalBudgetResult;
  peak_log_n_o: number;
  final_oh_12: number;
  final_log_n_o: number;
  final_log_c_o: number;
  max_conservation_rel_error: number;
  closed_box_max_rel_error: number | null;
  elapsed_ms: number;
  provenance: string;
}

interface SequenceBandPoint {
  x: number;
  y: number;
  y_lo: number;
  y_hi: number;
}

interface JwstNoGalaxyPoint {
  name: string;
  redshift: number;
  citation: string;
  oh_12: number;
  oh_12_err: number;
  log_n_o: number;
  log_n_o_err: number;
  log_c_o: number;
  log_c_o_err: number;
}

interface ChemPresetInfo {
  id: string;
  label: string;
  summary: string;
  default_params: ResolvedChemParams;
}

interface ChemBenchmarksBundle {
  apogee_high_alpha: SequenceBandPoint[];
  apogee_low_alpha: SequenceBandPoint[];
  jwst_highz_galaxies: JwstNoGalaxyPoint[];
  sdss_no_sequence: SequenceBandPoint[];
  sdss_co_sequence: SequenceBandPoint[];
  peeples14: Peeples14Benchmark;
  presets: ChemPresetInfo[];
}

export interface ChemEvoModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}


const PRESET_SLIDER_DEFAULTS: Record<
  ChemPresetId,
  { sfe: number; etaM: number; tauIa: number }
> = {
  milky_way_disk: { sfe: 0.55, etaM: 1.65, tauIa: 80 },
  jwst_highz_starburst: { sfe: 3.2, etaM: 1.65, tauIa: 60 },
  dwarf_irregular_lmc: { sfe: 0.16, etaM: 3.1, tauIa: 100 },
  massive_quenched_elliptical: { sfe: 2.4, etaM: 0.42, tauIa: 80 },
  closed_box_analytical: { sfe: 0.35, etaM: 0.0, tauIa: 80 },
  active: { sfe: 0.55, etaM: 1.65, tauIa: 80 },
};

function fmtSigned(v: number, digits = 2): string {
  if (!Number.isFinite(v)) return '0.00';
  const sign = v < 0 ? '\u2212' : '+';
  return `${sign}${Math.abs(v).toFixed(digits)}`;
}

const SUP_DIGITS = ['\u2070', '\u00b9', '\u00b2', '\u00b3', '\u2074', '\u2075', '\u2076', '\u2077', '\u2078', '\u2079'];

function toSuperscriptInt(n: number): string {
  const sign = n < 0 ? '\u207b' : '';
  const digits = String(Math.abs(n))
    .split('')
    .map((d) => SUP_DIGITS[Number(d)] ?? d)
    .join('');
  return `${sign}${digits}`;
}

function fmtSci(v: number): string {
  if (!Number.isFinite(v) || v <= 0) return '0';
  const exp = Math.floor(Math.log10(v));
  const mant = v / Math.pow(10, exp);
  return `${mant.toFixed(2)}\u00d710${toSuperscriptInt(exp)}`;
}

function fmtPct(f: number): string {
  if (!Number.isFinite(f)) return '0.0%';
  return `${(f * 100).toFixed(1)}%`;
}

export class ChemEvoModal {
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
  private readonly opts: ChemEvoModalOptions;

  private openState = false;
  private preset: ChemPresetId = 'milky_way_disk';
  private activeTab: ChemTabId = 'alpha_fe';
  private yieldView: YieldViewMode = 'cumulative';

  private sfeGyrInv = 0.55;
  private etaM = 1.65;
  private tauIaMyr = 80;

  private evo: ChemEvoResult | null = null;
  private benchmarks: ChemBenchmarksBundle | null = null;

  private hoverAlphaStepIdx: number | null = null;
  private hoverYieldStepIdx: number | null = null;

  private reqSeq = 0;
  private abortCtrl: AbortController | null = null;
  private sliderDebounce: number | null = null;
  private ro: ResizeObserver | null = null;
  private unsubStore: (() => void) | null = null;

  private statusEl!: HTMLElement;
  private kpiStripEl!: HTMLElement;
  private presetSelectEl!: HTMLSelectElement;
  private sfeSliderEl!: HTMLInputElement;
  private sfeValEl!: HTMLElement;
  private etaSliderEl!: HTMLInputElement;
  private etaValEl!: HTMLElement;
  private tauSliderEl!: HTMLInputElement;
  private tauValEl!: HTMLElement;

  private alphaCanvasEl!: HTMLCanvasElement;
  private alphaReadoutEl!: HTMLElement;
  private alphaLegendEl!: HTMLElement;

  private noCanvasEl!: HTMLCanvasElement;
  private coCanvasEl!: HTMLCanvasElement;
  private noLegendEl!: HTMLElement;
  private noReadoutEl!: HTMLElement;

  private budgetStackedEl!: HTMLElement;
  private budgetCanvasEl!: HTMLCanvasElement;
  private budgetMetaEl!: HTMLElement;

  private yieldCanvasEl!: HTMLCanvasElement;
  private yieldReadoutEl!: HTMLElement;
  private yieldLegendEl!: HTMLElement;

  private alphaPlotBox = { x: 58, y: 24, w: 300, h: 200, xMin: -2.2, xMax: 0.55, yMin: -0.15, yMax: 0.55 };
  private yieldPlotBox = { x: 64, y: 24, w: 300, h: 200, xMin: 0, xMax: 13.8 };

  constructor(opts: ChemEvoModalOptions = {}) {
    this.opts = opts;
    this.el = document.createElement('div');
    this.el.id = 'chem-evo-modal';
    this.el.className = 'modal-backdrop ce-backdrop';
    this.el.setAttribute('data-chem-evo-modal', '');
    this.el.setAttribute('aria-hidden', 'true');

    this.render();
    this.bindEvents();

    this.unsubStore = store.subscribe((_state, changed) => {
      if (!this.openState) return;
      if (changed.has('theme') || changed.has('colorblindSafe')) {
        this.updateLegends();
        this.renderBudgetStackedBar();
        this.redrawActiveCanvas();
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
      grid: light ? 'rgba(15, 23, 42, 0.11)' : 'rgba(148, 163, 184, 0.15)',
      axis: light ? 'rgba(15, 23, 42, 0.55)' : 'rgba(203, 213, 225, 0.48)',
      text: light ? '#0f172a' : '#f1f5f9',
      textMuted: light ? '#475569' : '#94a3b8',
      trackStart: light ? '#1d4ed8' : '#38bdf8',
      trackMid: light ? '#047857' : '#34d399',
      trackEnd: light ? '#b45309' : '#fbbf24',
      knee: light ? '#be123c' : '#fb7185',
      highAlphaFill: light ? 'rgba(180, 83, 9, 0.14)' : 'rgba(251, 191, 36, 0.16)',
      highAlphaStroke: light ? '#b45309' : '#fbbf24',
      lowAlphaFill: light ? 'rgba(29, 78, 216, 0.13)' : 'rgba(56, 189, 248, 0.16)',
      lowAlphaStroke: light ? '#1d4ed8' : '#38bdf8',
      sdssFill: light ? 'rgba(71, 85, 105, 0.15)' : 'rgba(148, 163, 184, 0.18)',
      sdssStroke: light ? '#475569' : '#94a3b8',
      jwst: light ? '#be123c' : '#fb7185',
      snapPt: light ? '#6d28d9' : '#c084fc',
      stars: light ? '#b45309' : '#f59e0b',
      ism: light ? '#0284c7' : '#38bdf8',
      dust: light ? '#6d28d9' : '#a78bfa',
      cgmCool: light ? '#047857' : '#34d399',
      cgmWarm: light ? '#0d9488' : '#2dd4bf',
      cgmHot: light ? '#c2410c' : '#fb923c',
      ejected: light ? '#be123c' : '#fb7185',
      peeplesOutline: light ? '#0f172a' : '#e2e8f0',
      ccsn: light ? '#0284c7' : '#38bdf8',
      snia: light ? '#be123c' : '#fb7185',
      agb: light ? '#047857' : '#34d399',
      vms: light ? '#6d28d9' : '#c084fc',
      carbon: light ? '#b45309' : '#fbbf24',
    };
  }

  private render(): void {
    this.el.innerHTML = `
      <div
        class="ce-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cgs-chem-evo-title"
        tabindex="-1"
        data-chem-evo-dialog
      >
        <div class="ce-header">
          <div class="ce-header-left">
            <span class="ce-header-icon">${iconSvg('scatter', 15)}</span>
            <h2 id="cgs-chem-evo-title" class="ce-title">Chemical Evolution &amp; Nucleosynthesis Lab</h2>
            <span class="ce-status mono" data-slot="ce-status" role="status" aria-live="polite">Ready</span>
          </div>

          <div class="ce-header-controls">
            <select
              class="ce-select"
              data-slot="ce-preset"
              aria-label="Chemical evolution preset or active snapshot"
              data-tip-title="Galaxy Chemical Evolution Preset"
              data-tip="Switch between Milky Way disk, JWST GN-z11-like starburst, LMC dwarf, quenched elliptical, exact closed-box limit, or active snapshot."
            >
              <option value="milky_way_disk" selected>Milky Way Disk (L*)</option>
              <option value="jwst_highz_starburst">JWST High-z Starburst (GN-z11)</option>
              <option value="dwarf_irregular_lmc">Dwarf Irregular (LMC-like)</option>
              <option value="massive_quenched_elliptical">Massive Quenched Elliptical</option>
              <option value="closed_box_analytical">Closed-Box Analytical</option>
              <option value="active">Active 3D Snapshot</option>
            </select>

            <button
              type="button"
              class="ce-action-btn ce-action-secondary"
              data-ce-csv
              data-tip-title="Export Evolution &amp; Metal Budget CSV"
              data-tip="Download full cosmic-time chemical evolution track and 5-reservoir Peeples+14 census as CSV."
            >
              ${iconSvg('download', 12)}
              <span>CSV</span>
            </button>
            <button
              type="button"
              class="ce-action-btn ce-action-secondary"
              data-ce-latex
              data-tip-title="Copy ApJ LaTeX deluxetable*"
              data-tip="Generate and copy a publication-ready ApJ deluxetable* summarizing abundance milestones and the 5-reservoir CGM metal census."
            >
              <span>ApJ LaTeX</span>
            </button>
            <button
              type="button"
              class="icon-btn"
              data-ce-close
              aria-label="Close Chemical Evolution Lab"
              data-tooltip="Close (Esc)"
            >
              ${iconSvg('close', 14)}
            </button>
          </div>
        </div>

        <div class="ce-toolbar">
          <div class="ce-tabs" role="tablist" aria-label="Chemical evolution diagnostic tabs">
            <button
              type="button"
              class="ce-tab-btn active"
              role="tab" tabindex="0"
              aria-selected="true"
              data-ce-tab="alpha_fe"
              data-tip-title="[alpha/Fe] vs [Fe/H] Knee &amp; APOGEE DR17"
              data-tip="Track core-collapse alpha plateau to SN Ia iron enrichment knee overlaid on APOGEE DR17 high- and low-alpha sequences."
              data-tip-physics="CCSN prompt O, Mg, Si  |  Maoz &amp; Mannucci (2012) t⁻¹˙¹ SN Ia DTD"
            >${formatMathHtml('$[\\alpha/\\mathrm{Fe}]$ & APOGEE')}</button>
            <button
              type="button"
              class="ce-tab-btn"
              role="tab" tabindex="-1"
              aria-selected="false"
              data-ce-tab="no_co"
              data-tip-title="[N/O] &amp; [C/O] vs JWST High-z Galaxies"
              data-tip="Compare metallicity-dependent AGB + VMS nitrogen and carbon tracks against SDSS H II regions and JWST GN-z11 / CEERS-1019 / GLASS-z12."
              data-tip-physics="log(N/O) &amp; log(C/O) vs 12 + log(O/H)"
            >${formatMathHtml('$[\\mathrm{N}/\\mathrm{O}]$ & $[\\mathrm{C}/\\mathrm{O}]$ JWST')}</button>
            <button
              type="button"
              class="ce-tab-btn"
              role="tab" tabindex="-1"
              aria-selected="false"
              data-ce-tab="metal_budget"
              data-tip-title="Peeples et al. (2014) CGM Metal Budget"
              data-tip="5-reservoir mass-conserving metal census across Stars, ISM Gas, Dust, Cool/Warm/Hot CGM, and Ejected IGM."
              data-tip-physics="M_Z,prod = M_Z,stars + M_Z,ISM + M_Z,dust + M_Z,CGM + M_Z,IGM"
            >Peeples+14 CGM Budget</button>
            <button
              type="button"
              class="ce-tab-btn"
              role="tab" tabindex="-1"
              aria-selected="false"
              data-ce-tab="yield_channels"
              data-tip-title="Nucleosynthesis Yield Channels Over Time"
              data-tip="Inspect cumulative mass produced and instantaneous enrichment rates for O, Fe, N, and C from CCSN, SN Ia, and AGB/VMS channels."
              data-tip-physics="RK4 multi-zone integrator  |  t in [0, 13.8] Gyr"
            >Yield Channels (CCSN/Ia/AGB)</button>
          </div>

          <div class="ce-sliders">
            <label
              class="ce-slider-ctrl"
              data-tip-title="Star-Formation Efficiency"
              data-tip="Gas-to-star conversion rate SFE = SFR / M(gas) in Gyr⁻¹. Higher SFE shifts the SN Ia knee to higher [Fe/H]."
              data-tip-physics="SFR(t) = ε(SF) × M(gas)(t)"
            >
              <span class="ce-slider-lbl">${formatMathHtml('$\\epsilon_{\\rm SF}$')}</span>
              <input type="range" class="ce-slider" data-slot="ce-sfe-slider" min="0.05" max="4.0" step="0.05" value="0.42" aria-label="Star-formation efficiency epsilon_SF" />
              <span class="ce-slider-val mono" data-slot="ce-sfe-val">0.42 Gyr⁻¹</span>
            </label>

            <label
              class="ce-slider-ctrl"
              data-tip-title="Mass-Loading Factor"
              data-tip="Outflow mass-loading factor eta_M = Mdot_out / SFR driving metals from ISM into the CGM and IGM."
              data-tip-physics="Mdot_out = eta_M * SFR"
            >
              <span class="ce-slider-lbl">${formatMathHtml('$\\eta_M$')}</span>
              <input type="range" class="ce-slider" data-slot="ce-eta-slider" min="0.0" max="5.0" step="0.05" value="0.85" aria-label="Outflow mass-loading factor eta_M" />
              <span class="ce-slider-val mono" data-slot="ce-eta-val">0.85</span>
            </label>

            <label
              class="ce-slider-ctrl"
              data-tip-title="SN Ia Delay Time"
              data-tip="Minimum delay time τ(Ia) [Myr] for Maoz &amp; Mannucci (2012) t⁻¹˙¹ SN Ia iron enrichment onset."
              data-tip-physics="DTD(Ia)(Δt) ∝ Δt⁻¹˙¹ for Δt ≥ τ(Ia)"
            >
              <span class="ce-slider-lbl">${formatMathHtml('$\\tau_{\\rm Ia}$')}</span>
              <input type="range" class="ce-slider" data-slot="ce-tau-slider" min="30" max="250" step="5" value="80" aria-label="SN Ia minimum delay time tau_Ia in Myr" />
              <span class="ce-slider-val mono" data-slot="ce-tau-val">80 Myr</span>
            </label>
          </div>
        </div>

        <div class="ce-kpi-strip" data-slot="ce-kpi-strip"></div>

        <div class="ce-body">
          <!-- Tab 1: [alpha/Fe] vs [Fe/H] & APOGEE DR17 -->
          <section class="ce-pane active" data-ce-pane="alpha_fe" aria-label="Alpha to Iron Ratio and APOGEE DR17">
            <div class="ce-pane-head">
              <span class="ce-pane-title">${formatMathHtml('$[\\alpha/\\mathrm{Fe}]$ vs $[\\mathrm{Fe}/\\mathrm{H}]$ Evolutionary Track & APOGEE DR17 Contours')}</span>
              <span class="ce-pane-readout mono" data-slot="ce-alpha-readout">Hover plot to inspect cosmic epoch</span>
            </div>
            <div class="ce-canvas-wrap">
              <canvas role="img" class="ce-canvas" data-slot="ce-alpha-canvas" aria-label="Chem Evo ce alpha plot"></canvas>
            </div>
            <div class="ce-pane-foot">
              <div class="ce-legend-row" data-slot="ce-alpha-legend"></div>
            </div>
          </section>

          <!-- Tab 2: [N/O] & [C/O] vs JWST High-z -->
          <section class="ce-pane" data-ce-pane="no_co" aria-label="Nitrogen to Oxygen and Carbon to Oxygen vs JWST High-z">
            <div class="ce-pane-head">
              <span class="ce-pane-title">${formatMathHtml('$\\log(\\mathrm{N}/\\mathrm{O})$ & $\\log(\\mathrm{C}/\\mathrm{O})$ vs $12+\\log(\\mathrm{O}/\\mathrm{H})$ (SDSS + JWST High-$z$)')}</span>
              <span class="ce-pane-readout mono" data-slot="ce-no-readout"></span>
            </div>
            <div class="ce-dual-grid">
              <div class="ce-canvas-wrap">
                <canvas role="img" class="ce-canvas" data-slot="ce-no-canvas" aria-label="Chem Evo ce no plot"></canvas>
              </div>
              <div class="ce-canvas-wrap">
                <canvas role="img" class="ce-canvas" data-slot="ce-co-canvas" aria-label="Chem Evo ce co plot"></canvas>
              </div>
            </div>
            <div class="ce-pane-foot">
              <div class="ce-legend-row" data-slot="ce-no-legend"></div>
            </div>
          </section>

          <!-- Tab 3: Peeples+14 CGM Metal Budget -->
          <section class="ce-pane" data-ce-pane="metal_budget" aria-label="Peeples 2014 CGM Metal Budget">
            <div class="ce-pane-head">
              <span class="ce-pane-title">Peeples et al. (2014) 5-Reservoir CGM Metal Census (Model vs L* Benchmark)</span>
              <span class="ce-pane-readout mono" data-slot="ce-budget-meta"></span>
            </div>
            <div class="ce-budget-stacked" data-slot="ce-budget-stacked"></div>
            <div class="ce-canvas-wrap">
              <canvas role="img" class="ce-canvas" data-slot="ce-budget-canvas" aria-label="Chem Evo ce budget plot"></canvas>
            </div>
          </section>

          <!-- Tab 4: Yield Channels (CCSN / SN Ia / AGB) -->
          <section class="ce-pane" data-ce-pane="yield_channels" aria-label="Nucleosynthesis Yield Channels Over Cosmic Time">
            <div class="ce-pane-head">
              <div class="ce-pane-head-left">
                <span class="ce-pane-title">Nucleosynthesis Yield Channels (CCSN / SN Ia / AGB / VMS)</span>
                <div class="ce-mini-seg" role="group" aria-label="Yield curve mode">
                  <button type="button" class="ce-mini-btn active" data-ce-yield-mode="cumulative" aria-pressed="true">Cumulative Mass</button>
                  <button type="button" class="ce-mini-btn" data-ce-yield-mode="rate" aria-pressed="false">Instantaneous Rate</button>
                </div>
              </div>
              <div class="ce-pane-head-right">
                <span class="ce-pane-readout mono" data-slot="ce-yield-readout">Hover curve to inspect channel rates</span>
                <button type="button" class="ce-mini-action" data-ce-csv-inline>Download CSV</button>
                <button type="button" class="ce-mini-action" data-ce-latex-inline>Copy ApJ LaTeX</button>
              </div>
            </div>
            <div class="ce-canvas-wrap">
              <canvas role="img" class="ce-canvas" data-slot="ce-yield-canvas" aria-label="Chem Evo ce yield plot"></canvas>
            </div>
            <div class="ce-pane-foot">
              <div class="ce-legend-row" data-slot="ce-yield-legend"></div>
            </div>
          </section>
        </div>
      </div>
    `;

    this.statusEl = this.el.querySelector('[data-slot="ce-status"]')!;
    this.kpiStripEl = this.el.querySelector('[data-slot="ce-kpi-strip"]')!;
    this.presetSelectEl = this.el.querySelector('[data-slot="ce-preset"]')!;
    this.sfeSliderEl = this.el.querySelector('[data-slot="ce-sfe-slider"]')!;
    this.sfeValEl = this.el.querySelector('[data-slot="ce-sfe-val"]')!;
    this.etaSliderEl = this.el.querySelector('[data-slot="ce-eta-slider"]')!;
    this.etaValEl = this.el.querySelector('[data-slot="ce-eta-val"]')!;
    this.tauSliderEl = this.el.querySelector('[data-slot="ce-tau-slider"]')!;
    this.tauValEl = this.el.querySelector('[data-slot="ce-tau-val"]')!;

    this.alphaCanvasEl = this.el.querySelector('[data-slot="ce-alpha-canvas"]')!;
    this.alphaReadoutEl = this.el.querySelector('[data-slot="ce-alpha-readout"]')!;
    this.alphaLegendEl = this.el.querySelector('[data-slot="ce-alpha-legend"]')!;

    this.noCanvasEl = this.el.querySelector('[data-slot="ce-no-canvas"]')!;
    this.coCanvasEl = this.el.querySelector('[data-slot="ce-co-canvas"]')!;
    this.noLegendEl = this.el.querySelector('[data-slot="ce-no-legend"]')!;
    this.noReadoutEl = this.el.querySelector('[data-slot="ce-no-readout"]')!;

    this.budgetStackedEl = this.el.querySelector('[data-slot="ce-budget-stacked"]')!;
    this.budgetCanvasEl = this.el.querySelector('[data-slot="ce-budget-canvas"]')!;
    this.budgetMetaEl = this.el.querySelector('[data-slot="ce-budget-meta"]')!;

    this.yieldCanvasEl = this.el.querySelector('[data-slot="ce-yield-canvas"]')!;
    this.yieldReadoutEl = this.el.querySelector('[data-slot="ce-yield-readout"]')!;
    this.yieldLegendEl = this.el.querySelector('[data-slot="ce-yield-legend"]')!;

    this.updateLegends();
  }

  private bindEvents(): void {
    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) this.close();
    });

    this.el.querySelector('[data-ce-close]')?.addEventListener('click', () => {
      this.close();
    });

    // Preset selector
    this.presetSelectEl.addEventListener('change', () => {
      this.preset = this.presetSelectEl.value as ChemPresetId;
      const defs = PRESET_SLIDER_DEFAULTS[this.preset] ?? PRESET_SLIDER_DEFAULTS.milky_way_disk;
      this.sfeGyrInv = defs.sfe;
      this.etaM = defs.etaM;
      this.tauIaMyr = defs.tauIa;
      this.syncSlidersToDom();
      uisfx.play('select');
      void this.fetchEvolution();
    });

    // 4 main tabs
    this.el.querySelectorAll<HTMLButtonElement>('[data-ce-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.ceTab as ChemTabId;
        if (!tab || tab === this.activeTab) return;
        this.setActiveTab(tab);
        uisfx.play('select');
      });
    });

    // Yield view toggle (Cumulative vs Instantaneous Rate)
    this.el.querySelectorAll<HTMLButtonElement>('[data-ce-yield-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.ceYieldMode as YieldViewMode;
        if (!mode || mode === this.yieldView) return;
        this.yieldView = mode;
        this.el.querySelectorAll<HTMLButtonElement>('[data-ce-yield-mode]').forEach((b) => {
          const on = b.dataset.ceYieldMode === mode;
          b.classList.toggle('active', on);
          b.setAttribute('aria-pressed', String(on));
        });
        uisfx.play('select');
        this.drawYieldChannels();
      });
    });

    // Live sliders
    const scheduleFetch = () => {
      if (this.sliderDebounce !== null) window.clearTimeout(this.sliderDebounce);
      this.sliderDebounce = window.setTimeout(() => {
        void this.fetchEvolution();
      }, 95);
    };

    this.sfeSliderEl.addEventListener('input', () => {
      this.sfeGyrInv = Number(this.sfeSliderEl.value);
      this.sfeValEl.textContent = `${this.sfeGyrInv.toFixed(2)} Gyr\u207b\u00b9`;
      scheduleFetch();
    });

    this.etaSliderEl.addEventListener('input', () => {
      this.etaM = Number(this.etaSliderEl.value);
      this.etaValEl.textContent = this.etaM.toFixed(2);
      scheduleFetch();
    });

    this.tauSliderEl.addEventListener('input', () => {
      this.tauIaMyr = Number(this.tauSliderEl.value);
      this.tauValEl.textContent = `${Math.round(this.tauIaMyr)} Myr`;
      scheduleFetch();
    });

    // CSV & ApJ LaTeX exports (header + inline tab 4 buttons)
    const doCsv = () => void this.handleExport('csv');
    const doLatex = () => void this.handleExport('latex');
    this.el.querySelector('[data-ce-csv]')?.addEventListener('click', doCsv);
    this.el.querySelector('[data-ce-csv-inline]')?.addEventListener('click', doCsv);
    this.el.querySelector('[data-ce-latex]')?.addEventListener('click', doLatex);
    this.el.querySelector('[data-ce-latex-inline]')?.addEventListener('click', doLatex);

    // Canvas hover crosshairs on Tab 1 ([alpha/Fe])
    this.alphaCanvasEl.addEventListener('mousemove', (e) => {
      if (!this.evo?.steps.length) return;
      const rect = this.alphaCanvasEl.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const pb = this.alphaPlotBox;
      if (mx < pb.x || mx > pb.x + pb.w || my < pb.y || my > pb.y + pb.h) {
        if (this.hoverAlphaStepIdx !== null) {
          this.hoverAlphaStepIdx = null;
          this.drawAlphaFe();
        }
        return;
      }
      let bestIdx = 0;
      let bestDist = Infinity;
      const steps = this.evo.steps;
      for (let i = 1; i < steps.length; i++) {
        const s = steps[i];
        const px = pb.x + ((s.fe_h - pb.xMin) / (pb.xMax - pb.xMin)) * pb.w;
        const py = pb.y + pb.h - ((s.alpha_fe - pb.yMin) / (pb.yMax - pb.yMin)) * pb.h;
        const d2 = (px - mx) * (px - mx) + (py - my) * (py - my);
        if (d2 < bestDist) {
          bestDist = d2;
          bestIdx = i;
        }
      }
      if (bestIdx !== this.hoverAlphaStepIdx) {
        this.hoverAlphaStepIdx = bestIdx;
        this.drawAlphaFe();
      }
    });
    this.alphaCanvasEl.addEventListener('mouseleave', () => {
      if (this.hoverAlphaStepIdx !== null) {
        this.hoverAlphaStepIdx = null;
        this.drawAlphaFe();
      }
    });

    // Canvas hover crosshairs on Tab 4 (Yield channels)
    this.yieldCanvasEl.addEventListener('mousemove', (e) => {
      if (!this.evo?.steps.length) return;
      const rect = this.yieldCanvasEl.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const pb = this.yieldPlotBox;
      if (mx < pb.x || mx > pb.x + pb.w) {
        if (this.hoverYieldStepIdx !== null) {
          this.hoverYieldStepIdx = null;
          this.drawYieldChannels();
        }
        return;
      }
      const tTarget = pb.xMin + ((mx - pb.x) / pb.w) * (pb.xMax - pb.xMin);
      const steps = this.evo.steps;
      let bestIdx = 0;
      let bestDt = Infinity;
      for (let i = 0; i < steps.length; i++) {
        const dt = Math.abs(steps[i].time_gyr - tTarget);
        if (dt < bestDt) {
          bestDt = dt;
          bestIdx = i;
        }
      }
      if (bestIdx !== this.hoverYieldStepIdx) {
        this.hoverYieldStepIdx = bestIdx;
        this.drawYieldChannels();
      }
    });
    this.yieldCanvasEl.addEventListener('mouseleave', () => {
      if (this.hoverYieldStepIdx !== null) {
        this.hoverYieldStepIdx = null;
        this.drawYieldChannels();
      }
    });
  }

  private syncSlidersToDom(): void {
    const isClosedBox = this.preset === 'closed_box_analytical';
    this.sfeSliderEl.value = String(this.sfeGyrInv);
    this.sfeValEl.textContent = `${this.sfeGyrInv.toFixed(2)} Gyr\u207b\u00b9`;
    this.etaSliderEl.value = String(this.etaM);
    this.etaSliderEl.disabled = isClosedBox;
    this.etaValEl.textContent = this.etaM.toFixed(2);
    this.tauSliderEl.value = String(this.tauIaMyr);
    this.tauSliderEl.disabled = isClosedBox;
    this.tauValEl.textContent = `${Math.round(this.tauIaMyr)} Myr`;
  }

  setActiveTab(tab: ChemTabId): void {
    this.activeTab = tab;
    syncRovingTablistState(Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-ce-tab]')), (b) => b.dataset.ceTab === tab);
    this.el.querySelectorAll<HTMLElement>('[data-ce-pane]').forEach((p) => {
      p.classList.toggle('active', p.dataset.cePane === tab);
    });
    requestAnimationFrame(() => this.redrawActiveCanvas());
  }

  isOpen(): boolean {
    return this.openState;
  }

  open(): void {
    (this._focusTrap ??= new ModalFocusTrap(this.el)).activate();
    if (this.openState) return;
    this.openState = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    uisfx.play('popover-open');

    if (!this.ro && typeof ResizeObserver !== 'undefined') {
      this.ro = new ResizeObserver(() => {
        if (this.openState) this.redrawActiveCanvas();
      });
      const body = this.el.querySelector('.ce-body');
      if (body) this.ro.observe(body);
    }

    this.syncSlidersToDom();
    void this.ensureBenchmarksAndEvolve();
      this._bindRovingTablists();
  }

  close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!this.openState) return;
    this.openState = false;
    this.cancelPendingRequests();
    this.ro?.disconnect();
    this.ro = null;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    if (!opts?.silent) uisfx.play('popover-close');
    this.opts.onClose?.();
  }

  destroy(): void {
    this._unbindRovingTablists();
    this.openState = false;
    this.cancelPendingRequests();
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.ro?.disconnect();
    this.ro = null;
    this.unsubStore?.();
    this.unsubStore = null;
  }

  dispose(): void {
    this.destroy();
  }

  private cancelPendingRequests(): void {
    if (this.sliderDebounce !== null) {
      window.clearTimeout(this.sliderDebounce);
      this.sliderDebounce = null;
    }
    this.abortCtrl?.abort();
    this.abortCtrl = null;
    this.reqSeq += 1;
  }

  private buildRequestBody(): Record<string, unknown> {
    const isClosedBox = this.preset === 'closed_box_analytical';
    const isActiveSnap = this.preset === 'active';
    return {
      preset: isActiveSnap ? 'milky_way_disk' : this.preset,
      source: isActiveSnap ? 'active' : 'preset',
      sfe_gyr_inv: this.sfeGyrInv,
      eta_m: isClosedBox ? 0.0 : this.etaM,
      tau_ia_myr: this.tauIaMyr,
      closed_box_analytical: isClosedBox,
    };
  }

  private async ensureBenchmarksAndEvolve(): Promise<void> {
    const tasks: Promise<void>[] = [];
    if (!this.benchmarks) {
      tasks.push(
        fetch(`${API_BASE}/api/chem/benchmarks`)
          .then((r) => (r.ok ? r.json() : null))
          .then((j: ChemBenchmarksBundle | null) => {
            if (j) this.benchmarks = j;
          })
          .catch(() => {}),
      );
    }
    tasks.push(this.fetchEvolution());
    await Promise.all(tasks);
    this.renderKpis();
    this.renderBudgetStackedBar();
    this.redrawActiveCanvas();
  }

  private async fetchEvolution(): Promise<void> {
    const seq = ++this.reqSeq;
    this.abortCtrl?.abort();
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;
    this.statusEl.textContent = 'Integrating RK4...';

    try {
      const resp = await fetch(`${API_BASE}/api/chem/evolve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(this.buildRequestBody()),
        signal: ctrl.signal,
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const json = (await resp.json()) as ChemEvoResult;
      if (ctrl.signal.aborted || seq !== this.reqSeq) return;
      this.evo = json;
      this.statusEl.textContent = `${json.steps.length} steps\u2003${json.elapsed_ms.toFixed(1)} ms`;
      this.renderKpis();
      this.renderBudgetStackedBar();
      this.redrawActiveCanvas();
    } catch (err) {
      if (ctrl.signal.aborted || (err as { name?: string })?.name === 'AbortError' || seq !== this.reqSeq) return;
      this.statusEl.textContent = 'Backend offline';
    } finally {
      if (this.abortCtrl === ctrl) this.abortCtrl = null;
    }
  }

  private async handleExport(format: 'csv' | 'latex'): Promise<void> {
    try {
      const resp = await fetch(`${API_BASE}/api/chem/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          format,
          ...this.buildRequestBody(),
        }),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = (await resp.json()) as {
        preset_id: string;
        preset_label: string;
        csv?: string | null;
        apj_latex?: string | null;
      };
      if (format === 'csv' && data.csv) {
        const blob = new Blob([data.csv], { type: 'text/csv;charset=utf-8' });
        triggerBlobDownload(blob, `halosight_chem_evo_${data.preset_id}.csv`);
        uisfx.play('select');
        this.opts.onNotify?.('Exported Chemical Evolution CSV', data.preset_label);
      } else if (format === 'latex' && data.apj_latex) {
        try {
          await navigator.clipboard.writeText(data.apj_latex);
          uisfx.play('select');
          this.opts.onNotify?.('Copied ApJ LaTeX deluxetable*', data.preset_label);
        } catch {
          const blob = new Blob([data.apj_latex], { type: 'text/plain;charset=utf-8' });
          triggerBlobDownload(blob, `halosight_chem_evo_${data.preset_id}.tex`);
          this.opts.onNotify?.('Downloaded ApJ LaTeX Table', data.preset_label);
        }
      }
    } catch {
      this.opts.onNotify?.('Export failed', 'Ensure cgs-server backend is running');
    }
  }

  private renderKpis(): void {
    const e = this.evo;
    if (!e) return;
    const b = e.metal_budget;
    const consStr = e.max_conservation_rel_error < 1e-12
      ? '< 1e-12'
      : e.max_conservation_rel_error.toExponential(1);
    const cbNote = e.closed_box_max_rel_error !== null
      ? `Closed-box err ${e.closed_box_max_rel_error.toExponential(1)}`
      : `Peak log(N/O) = ${fmtSigned(e.peak_log_n_o, 2)}`;

    const cards = [
      {
        lbl: formatMathHtml('SN Ia Knee ($[\\mathrm{Fe}/\\mathrm{H}]$)'),
        val: `${fmtSigned(e.knee.knee_fe_h, 2)} dex`,
        sub: `t = ${e.knee.knee_time_gyr.toFixed(2)} Gyr\u2003drop ${e.knee.alpha_drop_dex.toFixed(2)} dex`,
        tip: 'Iron abundance at which delayed Maoz & Mannucci (2012) SN Ia enrichment pulls [alpha/Fe] off the prompt CCSN plateau.',
      },
      {
        lbl: formatMathHtml('Final $[\\alpha/\\mathrm{Fe}]$ & $[\\mathrm{Fe}/\\mathrm{H}]$'),
        val: `${fmtSigned(e.knee.final_alpha_fe, 2)} / ${fmtSigned(e.knee.final_fe_h, 2)}`,
        sub: `Plateau ${fmtSigned(e.knee.plateau_alpha_fe, 2)} dex`,
        tip: 'Final gas-phase alpha-to-iron ratio and metallicity at t_max.',
      },
      {
        lbl: formatMathHtml('Final $12+\\log(\\mathrm{O}/\\mathrm{H})$'),
        val: e.final_oh_12.toFixed(2),
        sub: `log(N/O) ${fmtSigned(e.final_log_n_o, 2)}\u2003log(C/O) ${fmtSigned(e.final_log_c_o, 2)}`,
        tip: 'Oxygen abundance on the Asplund+09 scale (solar = 8.69) with N/O and C/O ratios.',
      },
      {
        lbl: 'CGM Metal Fraction',
        val: fmtPct(b.frac_cgm_total),
        sub: `Peeples+14 L*: ${fmtPct(b.peeples14_comparison.frac_cgm_total)}`,
        tip: 'Fraction of all nucleosynthetically produced metals currently residing in Cool, Warm, and Hot CGM phases.',
      },
      {
        lbl: 'Missing / Ejected Metals',
        val: fmtPct(b.missing_metals_fraction),
        sub: `Outside disk: ${fmtPct(b.outside_galaxy_fraction)}`,
        tip: 'Metals expelled past R₂₀₀c into the IGM compared against the Peeples+14 missing-metals budget.',
      },
      {
        lbl: '5-Reservoir Conservation',
        val: consStr,
        sub: cbNote,
        tip: 'Exact relative conservation error |Sum(5 reservoirs) - M_Z,produced| / M_Z,produced across RK4 integration.',
      },
    ];

    this.kpiStripEl.innerHTML = cards
      .map(
        (c) => `
      <div class="ce-kpi-card" data-tip-title="${escapeHtml(c.lbl.replace(/<[^>]+>/g, ''))}" data-tip="${escapeHtml(c.tip)}">
        <span class="ce-kpi-label">${c.lbl}</span>
        <span class="ce-kpi-val mono">${escapeHtml(c.val)}</span>
        <span class="ce-kpi-sub mono">${escapeHtml(c.sub)}</span>
      </div>`,
      )
      .join('');
  }

  private updateLegends(): void {
    const p = this.palette();
    this.alphaLegendEl.innerHTML = [
      `<span class="ce-legend-pill"><span class="ce-swatch" style="--sw:${p.trackStart}"></span>RK4 Track (Early -> Late)</span>`,
      `<span class="ce-legend-pill"><span class="ce-swatch" style="--sw:${p.knee}"></span>SN Ia Knee (${formatMathHtml('$\\tau_{\\rm Ia}$')})</span>`,
      `<span class="ce-legend-pill"><span class="ce-swatch dashed" style="--sw:${p.highAlphaStroke}"></span>APOGEE DR17 High-${formatMathHtml('$\\alpha$')}</span>`,
      `<span class="ce-legend-pill"><span class="ce-swatch dashed" style="--sw:${p.lowAlphaStroke}"></span>APOGEE DR17 Low-${formatMathHtml('$\\alpha$')}</span>`,
    ].join('');

    this.noLegendEl.innerHTML = [
      `<span class="ce-legend-pill"><span class="ce-swatch" style="--sw:${p.trackStart}"></span>Model Evolutionary Track</span>`,
      `<span class="ce-legend-pill"><span class="ce-swatch dashed" style="--sw:${p.sdssStroke}"></span>SDSS Local H II Sequence (1 sigma)</span>`,
      `<span class="ce-legend-pill"><span class="ce-swatch" style="--sw:${p.jwst}"></span>JWST High-z (GN-z11 / CEERS-1019 / GLASS-z12)</span>`,
    ].join('');

    this.yieldLegendEl.innerHTML = [
      `<span class="ce-legend-pill"><span class="ce-swatch" style="--sw:${p.ccsn}"></span>O (CCSN)</span>`,
      `<span class="ce-legend-pill"><span class="ce-swatch dashed" style="--sw:${p.ccsn}"></span>Fe (CCSN)</span>`,
      `<span class="ce-legend-pill"><span class="ce-swatch" style="--sw:${p.snia}"></span>Fe (SN Ia DTD)</span>`,
      `<span class="ce-legend-pill"><span class="ce-swatch" style="--sw:${p.agb}"></span>N (AGB + VMS)</span>`,
      `<span class="ce-legend-pill"><span class="ce-swatch" style="--sw:${p.carbon}"></span>C (CCSN + AGB)</span>`,
    ].join('');
  }

  private renderBudgetStackedBar(): void {
    const b = this.evo?.metal_budget;
    if (!b) return;
    const p14 = b.peeples14_comparison;
    const pal = this.palette();

    this.budgetMetaEl.innerHTML = formatMathHtml(
      `${b.source_label}\u2003M_Z,prod = ${fmtSci(b.total_metals_produced_msun)} Msun\u2003Err ${b.conservation_rel_error.toExponential(1)}`,
    );

    const segs = (src: {
      stars: number;
      ism: number;
      dust: number;
      cgmCool: number;
      cgmWarm: number;
      cgmHot: number;
      ejected: number;
    }) => [
      { label: 'Stars', frac: src.stars, color: pal.stars },
      { label: 'ISM Gas', frac: src.ism, color: pal.ism },
      { label: 'Dust', frac: src.dust, color: pal.dust },
      { label: 'Cool CGM', frac: src.cgmCool, color: pal.cgmCool },
      { label: 'Warm CGM', frac: src.cgmWarm, color: pal.cgmWarm },
      { label: 'Hot CGM', frac: src.cgmHot, color: pal.cgmHot },
      { label: 'Ejected IGM', frac: src.ejected, color: pal.ejected },
    ];

    const renderRow = (title: string, items: Array<{ label: string; frac: number; color: string }>) => `
      <div class="ce-stack-row">
        <span class="ce-stack-title">${escapeHtml(title)}</span>
        <div class="ce-stack-track">
          ${items
            .map((it) => {
              const pct = Math.max(0, it.frac * 100);
              const showText = pct >= 8.5 ? `${it.label} ${pct.toFixed(0)}%` : '';
              return `<div class="ce-stack-seg" style="width:${pct.toFixed(2)}%;background:${it.color}" data-tooltip="${escapeHtml(it.label)}: ${pct.toFixed(1)}%">${escapeHtml(showText)}</div>`;
            })
            .join('')}
        </div>
      </div>`;

    const modelSegs = segs({
      stars: b.frac_stars,
      ism: b.frac_ism_gas,
      dust: b.frac_dust,
      cgmCool: b.frac_cgm_cool,
      cgmWarm: b.frac_cgm_warm,
      cgmHot: b.frac_cgm_hot,
      ejected: b.frac_ejected_igm,
    });
    const p14Segs = segs({
      stars: p14.frac_stars,
      ism: p14.frac_ism_gas,
      dust: p14.frac_dust,
      cgmCool: p14.frac_cgm_cool,
      cgmWarm: p14.frac_cgm_warm,
      cgmHot: p14.frac_cgm_hot,
      ejected: p14.frac_ejected_igm,
    });

    this.budgetStackedEl.innerHTML = `
      ${renderRow('Model Census', modelSegs)}
      ${renderRow('Peeples+14 L*', p14Segs)}
      <div class="ce-stack-legend">
        ${modelSegs
          .map(
            (it) =>
              `<span class="ce-legend-pill"><span class="ce-swatch" style="--sw:${it.color}"></span>${escapeHtml(it.label)} (${(it.frac * 100).toFixed(1)}%)</span>`,
          )
          .join('')}
      </div>
    `;
  }

  private setupCanvas(canvas: HTMLCanvasElement): {
    ctx: CanvasRenderingContext2D;
    w: number;
    h: number;
  } | null {
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(120, Math.floor(rect.width));
    const h = Math.max(100, Math.floor(rect.height));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const pw = Math.round(w * dpr);
    const ph = Math.round(h * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w, h };
  }

  private redrawActiveCanvas(): void {
    if (!this.openState) return;
    switch (this.activeTab) {
      case 'alpha_fe':
        this.drawAlphaFe();
        break;
      case 'no_co':
        this.drawNoCo();
        break;
      case 'metal_budget':
        this.drawBudgetComparison();
        break;
      case 'yield_channels':
        this.drawYieldChannels();
        break;
    }
  }

  private drawBand(
    ctx: CanvasRenderingContext2D,
    pts: SequenceBandPoint[],
    mapX: (x: number) => number,
    mapY: (y: number) => number,
    fill: string,
    stroke: string,
  ): void {
    if (pts.length < 2) return;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(mapX(pts[0].x), mapY(pts[0].y_hi));
    for (let i = 1; i < pts.length; i++) {
      ctx.lineTo(mapX(pts[i].x), mapY(pts[i].y_hi));
    }
    for (let i = pts.length - 1; i >= 0; i--) {
      ctx.lineTo(mapX(pts[i].x), mapY(pts[i].y_lo));
    }
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();

    ctx.beginPath();
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1.4;
    ctx.moveTo(mapX(pts[0].x), mapY(pts[0].y));
    for (let i = 1; i < pts.length; i++) {
      ctx.lineTo(mapX(pts[i].x), mapY(pts[i].y));
    }
    ctx.stroke();
    ctx.restore();
  }

  private drawAlphaFe(): void {
    const setup = this.setupCanvas(this.alphaCanvasEl);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const pal = this.palette();

    ctx.fillStyle = pal.panelBg;
    ctx.fillRect(0, 0, w, h);

    const padL = 62;
    const padR = 24;
    const padT = 22;
    const padB = 44;
    const pw = Math.max(80, w - padL - padR);
    const ph = Math.max(80, h - padT - padB);

    const xMin = -2.2;
    const xMax = 0.55;
    const yMin = -0.14;
    const yMax = 0.54;
    this.alphaPlotBox = { x: padL, y: padT, w: pw, h: ph, xMin, xMax, yMin, yMax };

    const mapX = (x: number) => padL + ((x - xMin) / (xMax - xMin)) * pw;
    const mapY = (y: number) => padT + ph - ((y - yMin) / (yMax - yMin)) * ph;

    // Grid & ticks
    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 1;
    ctx.font = `11px ${UI_SANS}`;
    ctx.fillStyle = pal.textMuted;

    for (let x = -2.0; x <= 0.501; x += 0.5) {
      const gx = mapX(x);
      ctx.beginPath();
      ctx.moveTo(gx, padT);
      ctx.lineTo(gx, padT + ph);
      ctx.stroke();
      ctx.textAlign = 'center';
      ctx.fillText(x === 0 ? '0.0' : fmtSigned(x, 1), gx, padT + ph + 16);
    }
    for (let y = -0.1; y <= 0.501; y += 0.1) {
      const gy = mapY(y);
      ctx.beginPath();
      ctx.moveTo(padL, gy);
      ctx.lineTo(padL + pw, gy);
      ctx.stroke();
      ctx.textAlign = 'right';
      ctx.fillText(Math.abs(y) < 1e-6 ? '0.0' : fmtSigned(y, 1), padL - 8, gy + 4);
    }

    // Solar reference crosshair (0, 0)
    ctx.save();
    ctx.strokeStyle = pal.axis;
    ctx.setLineDash([3, 3]);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(mapX(0), padT);
    ctx.lineTo(mapX(0), padT + ph);
    ctx.moveTo(padL, mapY(0));
    ctx.lineTo(padL + pw, mapY(0));
    ctx.stroke();
    ctx.restore();

    // Clip data region
    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, pw, ph);
    ctx.clip();

    // APOGEE DR17 high-alpha & low-alpha contour bands
    if (this.benchmarks) {
      this.drawBand(
        ctx,
        this.benchmarks.apogee_high_alpha,
        mapX,
        mapY,
        pal.highAlphaFill,
        pal.highAlphaStroke,
      );
      this.drawBand(
        ctx,
        this.benchmarks.apogee_low_alpha,
        mapX,
        mapY,
        pal.lowAlphaFill,
        pal.lowAlphaStroke,
      );
      ctx.font = `600 10.5px ${UI_SANS}`;
      ctx.fillStyle = pal.highAlphaStroke;
      ctx.textAlign = 'left';
      ctx.fillText('APOGEE DR17 High-α', mapX(-1.72), mapY(0.45));
      ctx.fillStyle = pal.lowAlphaStroke;
      ctx.fillText('APOGEE DR17 Low-α', mapX(-0.78), mapY(-0.07));
    }

    // Evolutionary track colored by cosmic age
    if (this.evo && this.evo.steps.length > 2) {
      const steps = this.evo.steps;
      const tMax = Math.max(0.1, this.evo.params.t_max_gyr);
      ctx.lineWidth = 2.6;
      ctx.lineCap = 'round';
      for (let i = 2; i < steps.length; i++) {
        const a = steps[i - 1];
        const b = steps[i];
        if (a.fe_h < xMin - 0.5 && b.fe_h < xMin - 0.5) continue;
        const frac = b.time_gyr / tMax;
        ctx.strokeStyle =
          frac < 0.35 ? pal.trackStart : frac < 0.72 ? pal.trackMid : pal.trackEnd;
        ctx.beginPath();
        ctx.moveTo(mapX(a.fe_h), mapY(a.alpha_fe));
        ctx.lineTo(mapX(b.fe_h), mapY(b.alpha_fe));
        ctx.stroke();
      }

      // Optional snapshot radial points
      for (const sp of this.evo.metal_budget.snapshot_abundance_points) {
        const px = mapX(sp.fe_h);
        const py = mapY(sp.alpha_fe);
        ctx.fillStyle = pal.snapPt;
        ctx.beginPath();
        ctx.arc(px, py, 4.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = pal.panelBg;
        ctx.lineWidth = 1.2;
        ctx.stroke();
      }

      // SN Ia Knee Marker
      const kn = this.evo.knee;
      const kx = mapX(kn.knee_fe_h);
      const ky = mapY(kn.knee_alpha_fe);
      ctx.save();
      ctx.strokeStyle = pal.knee;
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(kx, padT + ph);
      ctx.lineTo(kx, ky);
      ctx.stroke();
      ctx.restore();

      ctx.fillStyle = pal.knee;
      ctx.beginPath();
      ctx.arc(kx, ky, 5.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = pal.panelBg;
      ctx.lineWidth = 1.8;
      ctx.stroke();

      const labelLeft = kx > padL + pw * 0.62;
      ctx.font = `600 11px ${UI_SANS}`;
      ctx.fillStyle = pal.knee;
      ctx.textAlign = labelLeft ? 'right' : 'left';
      const lx = labelLeft ? kx - 10 : kx + 10;
      ctx.fillText(
        `SN Ia Knee ([Fe/H]=${fmtSigned(kn.knee_fe_h, 2)}, t=${kn.knee_time_gyr.toFixed(2)} Gyr)`,
        lx,
        Math.max(padT + 16, ky - 10),
      );

      // Final epoch endpoint
      const last = steps[steps.length - 1];
      const fx = mapX(last.fe_h);
      const fy = mapY(last.alpha_fe);
      ctx.fillStyle = pal.trackEnd;
      ctx.beginPath();
      ctx.arc(fx, fy, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = pal.text;
      ctx.lineWidth = 1.5;
      ctx.stroke();

      // Hover highlight
      if (this.hoverAlphaStepIdx !== null && steps[this.hoverAlphaStepIdx]) {
        const hs = steps[this.hoverAlphaStepIdx];
        const hx = mapX(hs.fe_h);
        const hy = mapY(hs.alpha_fe);
        ctx.strokeStyle = pal.text;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(hx, hy, 7, 0, Math.PI * 2);
        ctx.stroke();
        this.alphaReadoutEl.textContent = `t=${hs.time_gyr.toFixed(2)} Gyr\u2003[Fe/H]=${fmtSigned(hs.fe_h, 2)}\u2003[α/Fe]=${fmtSigned(hs.alpha_fe, 2)} (O ${fmtSigned(hs.o_fe, 2)}, Mg ${fmtSigned(hs.mg_fe, 2)})`;
      } else {
        this.alphaReadoutEl.textContent = `Knee at [Fe/H]=${fmtSigned(kn.knee_fe_h, 2)}\u2003Final [α/Fe]=${fmtSigned(kn.final_alpha_fe, 2)} at t=${this.evo.params.t_max_gyr.toFixed(1)} Gyr`;
      }
    }
    ctx.restore();

    // Frame border & axis titles
    ctx.strokeStyle = pal.axis;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(padL, padT, pw, ph);

    drawMathText(ctx, '[Fe/H] [dex]', padL + pw * 0.5, h - 10, {
      align: 'center',
      color: pal.text,
      size: 12,
    });
    ctx.save();
    ctx.translate(16, padT + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, '[α/Fe] [dex]', 0, 0, {
      align: 'center',
      color: pal.text,
      size: 12,
    });
    ctx.restore();
  }

  private drawNoCo(): void {
    this.drawElementRatioSubpanel(this.noCanvasEl, 'no');
    this.drawElementRatioSubpanel(this.coCanvasEl, 'co');
    if (this.evo) {
      this.noReadoutEl.textContent = `Peak log(N/O) = ${fmtSigned(this.evo.peak_log_n_o, 2)}\u2003Final 12+log(O/H) = ${this.evo.final_oh_12.toFixed(2)}\u2003log(C/O) = ${fmtSigned(this.evo.final_log_c_o, 2)}`;
    }
  }

  private drawElementRatioSubpanel(canvas: HTMLCanvasElement, kind: 'no' | 'co'): void {
    const setup = this.setupCanvas(canvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const pal = this.palette();

    ctx.fillStyle = pal.panelBg;
    ctx.fillRect(0, 0, w, h);

    const padL = 56;
    const padR = 18;
    const padT = 24;
    const padB = 42;
    const pw = Math.max(80, w - padL - padR);
    const ph = Math.max(80, h - padT - padB);

    const xMin = 7.0;
    const xMax = 9.15;
    const yMin = kind === 'no' ? -1.78 : -1.15;
    const yMax = kind === 'no' ? 0.12 : 0.15;

    const mapX = (x: number) => padL + ((x - xMin) / (xMax - xMin)) * pw;
    const mapY = (y: number) => padT + ph - ((y - yMin) / (yMax - yMin)) * ph;

    // Grid
    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 1;
    ctx.font = `10.5px ${UI_SANS}`;
    ctx.fillStyle = pal.textMuted;

    for (let x = 7.2; x <= 9.01; x += 0.4) {
      const gx = mapX(x);
      ctx.beginPath();
      ctx.moveTo(gx, padT);
      ctx.lineTo(gx, padT + ph);
      ctx.stroke();
      ctx.textAlign = 'center';
      ctx.fillText(x.toFixed(1), gx, padT + ph + 15);
    }
    const yStep = kind === 'no' ? 0.4 : 0.25;
    for (let y = Math.ceil(yMin / yStep) * yStep; y <= yMax + 1e-6; y += yStep) {
      const gy = mapY(y);
      ctx.beginPath();
      ctx.moveTo(padL, gy);
      ctx.lineTo(padL + pw, gy);
      ctx.stroke();
      ctx.textAlign = 'right';
      ctx.fillText(Math.abs(y) < 1e-6 ? '0.0' : fmtSigned(y, 1), padL - 7, gy + 4);
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, pw, ph);
    ctx.clip();

    // SDSS local sequence band
    if (this.benchmarks) {
      const seq = kind === 'no' ? this.benchmarks.sdss_no_sequence : this.benchmarks.sdss_co_sequence;
      this.drawBand(ctx, seq, mapX, mapY, pal.sdssFill, pal.sdssStroke);

      // Solar marker
      const sx = mapX(8.69);
      const sy = mapY(kind === 'no' ? -0.86 : -0.26);
      ctx.strokeStyle = pal.trackEnd;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(sx, sy, 5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = pal.trackEnd;
      ctx.beginPath();
      ctx.arc(sx, sy, 1.8, 0, Math.PI * 2);
      ctx.fill();

      // JWST high-z galaxies with error bars
      const labelOffsets: Record<string, [number, number]> = {
        'GN-z11': [8, -6],
        'CEERS-1019': [8, -10],
        'GLASS-z12': [-6, -12],
        'GS-z9-0': [8, 12],
        'RXCJ2248-ID': [-8, 14],
      };

      for (const g of this.benchmarks.jwst_highz_galaxies) {
        const gx = mapX(g.oh_12);
        const gy = mapY(kind === 'no' ? g.log_n_o : g.log_c_o);
        const ex = (g.oh_12_err / (xMax - xMin)) * pw;
        const ey = ((kind === 'no' ? g.log_n_o_err : g.log_c_o_err) / (yMax - yMin)) * ph;

        ctx.strokeStyle = pal.jwst;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(gx - ex, gy);
        ctx.lineTo(gx + ex, gy);
        ctx.moveTo(gx, gy - ey);
        ctx.lineTo(gx, gy + ey);
        ctx.stroke();

        // Diamond marker for JWST
        ctx.fillStyle = pal.jwst;
        ctx.beginPath();
        ctx.moveTo(gx, gy - 5);
        ctx.lineTo(gx + 5, gy);
        ctx.lineTo(gx, gy + 5);
        ctx.lineTo(gx - 5, gy);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = pal.panelBg;
        ctx.lineWidth = 1;
        ctx.stroke();

        const [ox, oy] = labelOffsets[g.name] ?? [7, -7];
        ctx.font = `600 9.5px ${UI_SANS}`;
        ctx.fillStyle = pal.jwst;
        ctx.textAlign = ox < 0 ? 'right' : 'left';
        ctx.fillText(g.name, gx + ox, gy + oy);
      }
    }

    // Model track
    if (this.evo && this.evo.steps.length > 2) {
      const steps = this.evo.steps;
      const tMax = Math.max(0.1, this.evo.params.t_max_gyr);
      ctx.lineWidth = 2.6;
      ctx.lineCap = 'round';
      for (let i = 2; i < steps.length; i++) {
        const a = steps[i - 1];
        const b = steps[i];
        if (a.oh_12_plus_log < xMin - 0.5 && b.oh_12_plus_log < xMin - 0.5) continue;
        const frac = b.time_gyr / tMax;
        ctx.strokeStyle =
          frac < 0.35 ? pal.trackStart : frac < 0.72 ? pal.trackMid : pal.trackEnd;
        const ya = kind === 'no' ? a.log_n_o : a.log_c_o;
        const yb = kind === 'no' ? b.log_n_o : b.log_c_o;
        ctx.beginPath();
        ctx.moveTo(mapX(a.oh_12_plus_log), mapY(ya));
        ctx.lineTo(mapX(b.oh_12_plus_log), mapY(yb));
        ctx.stroke();
      }
      const last = steps[steps.length - 1];
      const lx = mapX(last.oh_12_plus_log);
      const ly = mapY(kind === 'no' ? last.log_n_o : last.log_c_o);
      ctx.fillStyle = pal.trackEnd;
      ctx.beginPath();
      ctx.arc(lx, ly, 4.8, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = pal.text;
      ctx.lineWidth = 1.4;
      ctx.stroke();
    }

    ctx.restore();

    ctx.strokeStyle = pal.axis;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(padL, padT, pw, ph);

    const panelTitle = kind === 'no' ? 'N/O vs O/H (AGB + VMS)' : 'C/O vs O/H (CCSN + AGB)';
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.fillStyle = pal.text;
    ctx.textAlign = 'left';
    ctx.fillText(panelTitle, padL + 4, padT - 7);

    drawMathText(ctx, '12 + log(O/H)', padL + pw * 0.5, h - 10, {
      align: 'center',
      color: pal.text,
      size: 11.5,
    });
    ctx.save();
    ctx.translate(15, padT + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(
      ctx,
      kind === 'no' ? 'log(N/O)' : 'log(C/O)',
      0,
      0,
      { align: 'center', color: pal.text, size: 11.5 },
    );
    ctx.restore();
  }

  private drawBudgetComparison(): void {
    const setup = this.setupCanvas(this.budgetCanvasEl);
    if (!setup || !this.evo) return;
    const { ctx, w, h } = setup;
    const pal = this.palette();
    const b = this.evo.metal_budget;
    const p14 = b.peeples14_comparison;

    ctx.fillStyle = pal.panelBg;
    ctx.fillRect(0, 0, w, h);

    const padL = 56;
    const padR = 24;
    const padT = 26;
    const padB = 46;
    const pw = Math.max(120, w - padL - padR);
    const ph = Math.max(80, h - padT - padB);

    const cats = [
      { label: 'Stars', mod: b.frac_stars, obs: p14.frac_stars, err: p14.frac_stars_err, color: pal.stars },
      { label: 'ISM Gas', mod: b.frac_ism_gas, obs: p14.frac_ism_gas, err: p14.frac_ism_gas_err, color: pal.ism },
      { label: 'ISM Dust', mod: b.frac_dust, obs: p14.frac_dust, err: p14.frac_dust_err, color: pal.dust },
      { label: 'CGM (All)', mod: b.frac_cgm_total, obs: p14.frac_cgm_total, err: p14.frac_cgm_err, color: pal.cgmCool },
      { label: 'Ejected IGM', mod: b.frac_ejected_igm, obs: p14.frac_ejected_igm, err: p14.frac_ejected_err, color: pal.ejected },
    ];

    const yMax = Math.max(
      0.55,
      ...cats.map((c) => Math.max(c.mod, c.obs + c.err) * 1.15),
    );
    const mapY = (v: number) => padT + ph - (v / yMax) * ph;

    // Grid
    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 1;
    ctx.font = `10.5px ${UI_SANS}`;
    ctx.fillStyle = pal.textMuted;
    for (let pct = 0; pct <= Math.ceil(yMax * 100); pct += 10) {
      const v = pct / 100;
      if (v > yMax + 1e-6) break;
      const gy = mapY(v);
      ctx.beginPath();
      ctx.moveTo(padL, gy);
      ctx.lineTo(padL + pw, gy);
      ctx.stroke();
      ctx.textAlign = 'right';
      ctx.fillText(`${pct}%`, padL - 8, gy + 4);
    }

    const groupW = pw / cats.length;
    const barW = Math.min(42, groupW * 0.30);

    cats.forEach((c, idx) => {
      const cx = padL + (idx + 0.5) * groupW;
      const xMod = cx - barW - 3;
      const xObs = cx + 3;
      const yMod = mapY(c.mod);
      const yObs = mapY(c.obs);
      const base = padT + ph;

      // Model solid bar
      ctx.fillStyle = c.color;
      ctx.fillRect(xMod, yMod, barW, Math.max(1, base - yMod));

      // Peeples+14 hatched/outlined bar
      ctx.fillStyle = pal.light ? 'rgba(15,23,42,0.10)' : 'rgba(226,232,240,0.12)';
      ctx.fillRect(xObs, yObs, barW, Math.max(1, base - yObs));
      ctx.strokeStyle = pal.peeplesOutline;
      ctx.lineWidth = 1.5;
      ctx.strokeRect(xObs, yObs, barW, Math.max(1, base - yObs));

      // Observational error bar on Peeples+14
      const eTop = mapY(Math.min(yMax, c.obs + c.err));
      const eBot = mapY(Math.max(0, c.obs - c.err));
      const ex = xObs + barW * 0.5;
      ctx.strokeStyle = pal.peeplesOutline;
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.moveTo(ex, eTop);
      ctx.lineTo(ex, eBot);
      ctx.moveTo(ex - 4, eTop);
      ctx.lineTo(ex + 4, eTop);
      ctx.moveTo(ex - 4, eBot);
      ctx.lineTo(ex + 4, eBot);
      ctx.stroke();

      // Percentage labels
      ctx.font = `600 10px ${UI_SANS}`;
      ctx.fillStyle = pal.text;
      ctx.textAlign = 'center';
      ctx.fillText(`${(c.mod * 100).toFixed(1)}%`, xMod + barW * 0.5, Math.max(padT + 11, yMod - 5));
      ctx.fillStyle = pal.textMuted;
      ctx.fillText(`${(c.obs * 100).toFixed(0)}%`, xObs + barW * 0.5, Math.max(padT + 11, eTop - 5));

      // Category label
      ctx.font = `600 11px ${UI_SANS}`;
      ctx.fillStyle = pal.text;
      ctx.fillText(c.label, cx, base + 18);
    });

    // Legend inside top-right
    ctx.font = `600 10.5px ${UI_SANS}`;
    ctx.fillStyle = pal.text;
    ctx.textAlign = 'right';
    ctx.fillText('Solid = Model  \u2003  Outlined + Error Bar = Peeples+14 L*', padL + pw - 6, padT - 9);

    ctx.strokeStyle = pal.axis;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(padL, padT, pw, ph);

    ctx.save();
    ctx.translate(15, padT + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    ctx.font = `600 11.5px ${UI_SANS}`;
    ctx.fillStyle = pal.text;
    ctx.textAlign = 'center';
    ctx.fillText('Fraction of Total Metals Produced', 0, 0);
    ctx.restore();
  }

  private drawYieldChannels(): void {
    const setup = this.setupCanvas(this.yieldCanvasEl);
    if (!setup || !this.evo) return;
    const { ctx, w, h } = setup;
    const pal = this.palette();
    const steps = this.evo.steps;
    if (steps.length < 2) return;

    ctx.fillStyle = pal.panelBg;
    ctx.fillRect(0, 0, w, h);

    const padL = 68;
    const padR = 24;
    const padT = 24;
    const padB = 42;
    const pw = Math.max(100, w - padL - padR);
    const ph = Math.max(80, h - padT - padB);

    const xMin = 0.0;
    const xMax = Math.max(0.5, this.evo.params.t_max_gyr);
    this.yieldPlotBox = { x: padL, y: padT, w: pw, h: ph, xMin, xMax };

    const isCum = this.yieldView === 'cumulative';
    const series = [
      {
        name: 'O (CCSN)',
        color: pal.ccsn,
        dashed: false,
        get: (s: ChemEvoStep) => (isCum ? s.cum_o_ccsn : s.rate_o_ccsn),
      },
      {
        name: 'Fe (CCSN)',
        color: pal.ccsn,
        dashed: true,
        get: (s: ChemEvoStep) => (isCum ? s.cum_fe_ccsn : s.rate_fe_ccsn),
      },
      {
        name: 'Fe (SN Ia)',
        color: pal.snia,
        dashed: false,
        get: (s: ChemEvoStep) => (isCum ? s.cum_fe_snia : s.rate_fe_snia),
      },
      {
        name: 'N (AGB+VMS)',
        color: pal.agb,
        dashed: false,
        get: (s: ChemEvoStep) =>
          isCum ? s.cum_n_agb + s.cum_n_vms : s.rate_n_agb + s.rate_n_vms,
      },
      {
        name: 'C (CCSN+AGB)',
        color: pal.carbon,
        dashed: false,
        get: (s: ChemEvoStep) =>
          isCum ? s.cum_c_ccsn + s.cum_c_agb : s.rate_c_ccsn + s.rate_c_agb,
      },
    ];

    let maxVal = 1.0e3;
    for (const ser of series) {
      for (const s of steps) {
        const v = ser.get(s);
        if (v > maxVal) maxVal = v;
      }
    }
    const logMax = Math.ceil(Math.log10(maxVal * 1.3));
    const logMin = Math.max(0, logMax - 4.5);

    const mapX = (t: number) => padL + ((t - xMin) / (xMax - xMin)) * pw;
    const mapY = (v: number) => {
      const lv = Math.log10(Math.max(v, Math.pow(10, logMin - 0.5)));
      const clamped = Math.max(logMin, Math.min(logMax, lv));
      return padT + ph - ((clamped - logMin) / (logMax - logMin)) * ph;
    };

    // Grid
    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 1;
    ctx.font = `10.5px ${UI_SANS}`;
    ctx.fillStyle = pal.textMuted;

    const xTickStep = xMax <= 2.5 ? 0.25 : 2.0;
    for (let t = 0; t <= xMax + 1e-6; t += xTickStep) {
      const gx = mapX(t);
      ctx.beginPath();
      ctx.moveTo(gx, padT);
      ctx.lineTo(gx, padT + ph);
      ctx.stroke();
      ctx.textAlign = 'center';
      ctx.fillText(xMax <= 2.5 ? t.toFixed(2) : t.toFixed(0), gx, padT + ph + 15);
    }

    for (let lp = Math.ceil(logMin); lp <= logMax; lp += 1) {
      const gy = mapY(Math.pow(10, lp));
      ctx.beginPath();
      ctx.moveTo(padL, gy);
      ctx.lineTo(padL + pw, gy);
      ctx.stroke();
      ctx.textAlign = 'right';
      drawMathText(ctx, `10^{${lp}}`, padL - 8, gy + 4, { align: 'right', size: 10, color: pal.textMuted, family: 'ui-monospace, SFMono-Regular, Menlo, monospace' });
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, pw, ph);
    ctx.clip();

    // Vertical marker at tau_Ia
    const tauGyr = this.evo.params.tau_ia_myr * 1e-3;
    if (tauGyr > xMin && tauGyr < xMax) {
      const tx = mapX(tauGyr);
      ctx.save();
      ctx.strokeStyle = pal.snia;
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(tx, padT);
      ctx.lineTo(tx, padT + ph);
      ctx.stroke();
      ctx.restore();
    }

    for (const ser of series) {
      ctx.save();
      ctx.strokeStyle = ser.color;
      ctx.lineWidth = 2.2;
      if (ser.dashed) ctx.setLineDash([5, 4]);
      ctx.beginPath();
      let started = false;
      for (const s of steps) {
        const v = ser.get(s);
        if (v <= Math.pow(10, logMin - 0.4)) continue;
        const px = mapX(s.time_gyr);
        const py = mapY(v);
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

    // Hover crosshair
    if (this.hoverYieldStepIdx !== null && steps[this.hoverYieldStepIdx]) {
      const hs = steps[this.hoverYieldStepIdx];
      const hx = mapX(hs.time_gyr);
      ctx.strokeStyle = pal.axis;
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(hx, padT);
      ctx.lineTo(hx, padT + ph);
      ctx.stroke();
      if (isCum) {
        this.yieldReadoutEl.innerHTML = formatMathHtml(
          `t = ${hs.time_gyr.toFixed(2)} Gyr\u2003O_CC = ${fmtSci(hs.cum_o_ccsn)}\u2003Fe_Ia = ${fmtSci(hs.cum_fe_snia)}\u2003N_AGB = ${fmtSci(hs.cum_n_agb + hs.cum_n_vms)} Msun`,
        );
      } else {
        this.yieldReadoutEl.innerHTML = formatMathHtml(
          `t = ${hs.time_gyr.toFixed(2)} Gyr\u2003O_CC = ${fmtSci(hs.rate_o_ccsn)}\u2003Fe_Ia = ${fmtSci(hs.rate_fe_snia)}\u2003N_AGB = ${fmtSci(hs.rate_n_agb + hs.rate_n_vms)} Msun/Gyr`,
        );
      }
    } else {
      const last = steps[steps.length - 1];
      const sniaShare =
        last.cum_fe_snia / Math.max(1, last.cum_fe_ccsn + last.cum_fe_snia);
      this.yieldReadoutEl.innerHTML = formatMathHtml(
        `SN Ia Fe Share: ${(sniaShare * 100).toFixed(1)}%\u2003Total Produced Z = ${fmtSci(last.m_z_produced_msun)} Msun`,
      );
    }

    ctx.restore();

    ctx.strokeStyle = pal.axis;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(padL, padT, pw, ph);

    drawMathText(ctx, 'Cosmic Time t [Gyr]', padL + pw * 0.5, h - 10, {
      align: 'center',
      color: pal.text,
      size: 11.5,
    });
    ctx.save();
    ctx.translate(16, padT + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(
      ctx,
      isCum
        ? 'Cumulative Mass Produced [M_⊙]'
        : 'Enrichment Rate [M_⊙ Gyr^{-1}]',
      0,
      0,
      { align: 'center', color: pal.text, size: 11.5 },
    );
    ctx.restore();
  }
}
