import '../styles/xrism-sz-modal.css';
import { API_BASE } from '../api/client';
import { store } from '../state/store';
import { uisfx } from '../utils/uisfx';
import { drawMathText, escapeHtml, formatMathHtml } from '../utils/mathFormat';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { sampleRgb, type RgbStop } from '../utils/colorScale';
import { setupHiDpiCanvas } from '../utils/canvasHiDpi';
import { downloadTextFile } from '../lib/exportUtils';
import { UI_SANS } from '../utils/typography';
import { getPlotTheme } from '../utils/plotTheme';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
export type XrismSzTabId = 'spectrum' | 'sz_maps' | 'hydrostatic' | 'benchmarks';
export type XrismPresetId =
  | 'perseus'
  | 'a2029'
  | 'coma'
  | 'centaurus'
  | 'virgo'
  | 'active_snapshot';

interface XrismClusterPresetSpec {
  id: XrismPresetId;
  label: string;
  morphology: string;
  redshift: number;
  kt_kev: number;
  sigma_turb_kms: number;
  v_bulk_kms: number;
  z_fe_solar: number;
  tau_w: number;
  ne0_cm3: number;
  rc_kpc: number;
  beta: number;
  r500_kpc: number;
  m500_msun: number;
  y500_mpc2: number;
  lx_erg_s: number;
  cool_core: boolean;
  citation: string;
}

interface XrismFeLineInfo {
  id: string;
  label: string;
  ion: string;
  rest_energy_kev: number;
  shifted_energy_kev: number;
  obs_energy_kev: number;
  emissivity_rel: number;
  optical_depth: number;
  escape_fraction: number;
  thermal_sigma_ev: number;
  turb_sigma_ev: number;
  lsf_sigma_ev: number;
  total_fwhm_ev: number;
  integrated_counts: number;
}

interface XrismSpectrumResult {
  preset_id: string;
  preset_label: string;
  source_note: string;
  redshift: number;
  kt_kev: number;
  sigma_turb_kms: number;
  v_bulk_kms: number;
  z_fe_solar: number;
  tau_w: number;
  exposure_ks: number;
  fwhm_lsf_ev: number;
  bin_width_ev: number;
  energy_rest_kev: number[];
  energy_obs_kev: number[];
  counts_model: number[];
  counts_observed: number[];
  counts_err: number[];
  continuum_counts: number[];
  counts_optically_thin: number[];
  counts_ccd_comparison: number[];
  comp_w: number[];
  comp_x: number[];
  comp_y: number[];
  comp_z: number[];
  comp_lya1: number[];
  comp_lya2: number[];
  lines: XrismFeLineInfo[];
  total_counts: number;
  fe_k_line_counts: number;
  recovered_v_bulk_kms: number;
  recovered_sigma_turb_kms: number;
  recovered_fwhm_ev: number;
  true_total_fwhm_ev: number;
  fwhm_recovery_error_pct: number;
  p_nt_over_p_tot: number;
  mach_1d: number;
  mach_3d: number;
  sound_speed_kms: number;
  w_to_z_ratio: number;
  w_to_z_optically_thin: number;
  resonance_suppression_frac: number;
  fe26_to_fe25_ratio: number;
  elapsed_ms: number;
}

interface XrismRadialProfileBin {
  r_kpc: number;
  r_over_r500: number;
  ne_cm3: number;
  kt_kev: number;
  sigma_turb_kms: number;
  p_th_kev_cm3: number;
  p_nt_kev_cm3: number;
  p_nt_over_p_tot: number;
  m_hse_msun: number;
  m_true_msun: number;
  one_minus_b: number;
  b_hse: number;
  compton_y: number;
  compton_y_beta_analytic: number;
  ksz_dt_uk: number;
  sx_rel: number;
}

interface XrismSzHydrostaticResult {
  preset_id: string;
  preset_label: string;
  source_note: string;
  redshift: number;
  kt_kev: number;
  sigma_turb_kms: number;
  ne0_cm3: number;
  rc_kpc: number;
  beta: number;
  r500_kpc: number;
  map_size: number;
  half_extent_kpc: number;
  pixel_kpc: number;
  compton_y_map: number[];
  ksz_dt_uk_map: number[];
  sx_map: number[];
  y_peak: number;
  y_min_pos: number;
  ksz_abs_max_uk: number;
  y500_mpc2: number;
  m500_true_msun: number;
  m500_hse_msun: number;
  lx_erg_s: number;
  b_hse_500: number;
  one_minus_b_500: number;
  p_nt_frac_core: number;
  p_nt_frac_r500: number;
  radial_bins: XrismRadialProfileBin[];
  elapsed_ms: number;
}

interface ClusterScalingPoint {
  name: string;
  survey: string;
  m500_1e14_msun: number;
  y500_1e5_mpc2: number;
  y500_err_1e5_mpc2: number;
  kt_kev: number;
  lx_1e44_erg_s: number;
  lx_err_1e44_erg_s: number;
  redshift: number;
}

interface XrismTurbulenceBenchmark {
  cluster: string;
  mission: string;
  sigma_turb_kms: number;
  sigma_turb_err_kms: number;
  p_nt_over_p_tot: number;
  kt_kev: number;
  reference: string;
}

interface HydrostaticBiasBenchmark {
  survey: string;
  method: string;
  one_minus_b: number;
  err: number;
  reference: string;
}

interface ScalingRelationBandPoint {
  x: number;
  y_median: number;
  y_lo: number;
  y_hi: number;
}

interface XrismBenchmarksBundle {
  presets: XrismClusterPresetSpec[];
  scaling_points: ClusterScalingPoint[];
  ym_planck_band: ScalingRelationBandPoint[];
  lxt_rexcess_erosita_band: ScalingRelationBandPoint[];
  xrism_turbulence_benchmarks: XrismTurbulenceBenchmark[];
  hydrostatic_bias_benchmarks: HydrostaticBiasBenchmark[];
}

export interface XrismSzModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}

const CMAP_INFERNO: readonly RgbStop[] = [
  [10, 7, 26],
  [54, 15, 102],
  [120, 26, 112],
  [184, 52, 86],
  [230, 95, 48],
  [250, 160, 24],
  [252, 218, 70],
  [253, 252, 192],
];

const CMAP_CIVIDIS: readonly RgbStop[] = [
  [0, 34, 78],
  [56, 78, 110],
  [122, 122, 120],
  [189, 173, 102],
  [253, 231, 55],
];

const CMAP_KSZ_DARK: readonly RgbStop[] = [
  [37, 99, 235],
  [56, 189, 248],
  [18, 22, 32],
  [245, 158, 11],
  [239, 68, 68],
];

const CMAP_KSZ_LIGHT: readonly RgbStop[] = [
  [29, 78, 216],
  [56, 152, 220],
  [242, 242, 238],
  [217, 119, 6],
  [185, 28, 28],
];

const PRESET_DEFAULTS: Record<
  XrismPresetId,
  { kt: number; sigma: number; vbulk: number; zfe: number; tauw: number; label: string }
> = {
  perseus: {
    kt: 4.05,
    sigma: 164,
    vbulk: 0,
    zfe: 0.65,
    tauw: 2.2,
    label: 'Perseus (XRISM / Hitomi)',
  },
  a2029: {
    kt: 7.6,
    sigma: 169,
    vbulk: 25,
    zfe: 0.48,
    tauw: 1.6,
    label: 'Abell 2029 (XRISM PV)',
  },
  coma: {
    kt: 8.2,
    sigma: 208,
    vbulk: -450,
    zfe: 0.36,
    tauw: 0.45,
    label: 'Coma (A1656 / XRISM)',
  },
  centaurus: {
    kt: 3.2,
    sigma: 122,
    vbulk: 135,
    zfe: 1.05,
    tauw: 2.6,
    label: 'Centaurus (A3526 / XRISM)',
  },
  virgo: {
    kt: 2.35,
    sigma: 148,
    vbulk: -35,
    zfe: 0.72,
    tauw: 1.9,
    label: 'Virgo / M87',
  },
  active_snapshot: {
    kt: 5.6,
    sigma: 185,
    vbulk: 40,
    zfe: 0.42,
    tauw: 1.1,
    label: 'TNG-Cluster Active Snapshot',
  },
};

export class XrismSzModal {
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
  private _roTargetEl: Element | null = null;
  readonly el: HTMLElement;
  private openFlag = false;
  private activeTab: XrismSzTabId = 'spectrum';
  private preset: XrismPresetId = 'perseus';
  private ktKev = 4.05;
  private sigmaTurbKms = 164;
  private vBulkKms = 0;
  private zFeSolar = 0.65;
  private tauW = 2.2;
  private exposureKs = 100;
  private editedParams = new Set<'kt' | 'sigma' | 'vbulk' | 'zfe' | 'tauw'>();

  private showComponents = true;
  private showOpticallyThin = true;
  private showPoisson = true;
  private showCcd = false;

  private specData: XrismSpectrumResult | null = null;
  private szData: XrismSzHydrostaticResult | null = null;
  private benchmarks: XrismBenchmarksBundle | null = null;
  private loading = false;
  private fetchTimer: number | null = null;
  private reqSeq = 0;

  private statusEl!: HTMLElement;
  private presetSelect!: HTMLSelectElement;
  private kpiStripEl!: HTMLElement;
  private specLoadingEl!: HTMLElement;
  private lineTableBodyEl!: HTMLElement;
  private benchTableBodyEl!: HTMLElement;

  private specCanvas!: HTMLCanvasElement;
  private tszCanvas!: HTMLCanvasElement;
  private kszCanvas!: HTMLCanvasElement;
  private szRadialCanvas!: HTMLCanvasElement;
  private massCanvas!: HTMLCanvasElement;
  private biasCanvas!: HTMLCanvasElement;
  private ymCanvas!: HTMLCanvasElement;
  private lxtCanvas!: HTMLCanvasElement;

  private abortCtrl: AbortController | null = null;
  private needsRefresh = false;
  private resizeObserver: ResizeObserver | null = null;
  private unsubStore: (() => void) | null = null;

  constructor(private opts: XrismSzModalOptions = {}) {
    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop xrism-backdrop';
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

  open(tab?: XrismSzTabId): void {
    if (this.resizeObserver && this._roTargetEl) this.resizeObserver.observe(this._roTargetEl);
    (this._focusTrap ??= new ModalFocusTrap(this.el)).activate();
    if (tab) this.activeTab = tab;
    this.openFlag = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    uisfx.play('popover-open');
    this.syncTabButtons();
    if (this.needsRefresh || !this.specData || !this.szData || !this.benchmarks) {
      this.needsRefresh = false;
      void this.refreshAll(!this.benchmarks);
    } else {
      this.renderKpis();
      requestAnimationFrame(() => this.redrawActiveTab());
    }
    this._bindRovingTablists();
  }

  close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    this.resizeObserver?.disconnect();
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!this.openFlag) return;
    this.openFlag = false;
    this.cancelPendingRequests(true);
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    if (!opts?.silent) uisfx.play('popover-close');
    this.opts.onClose?.();
  }

  dispose(): void {
    this._unbindRovingTablists();
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.openFlag = false;
    this.cancelPendingRequests(true);
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.unsubStore?.();
    this.unsubStore = null;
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
    if (hadPending) {
      this.loading = false;
      if (markDirty) this.needsRefresh = true;
    }
  }

  private renderShell(): void {
    this.el.innerHTML = `
      <div class="xrism-card" role="dialog" aria-modal="true" aria-label="XRISM Microcalorimeter, SZ and Hydrostatic Mass Bias Lab" tabindex="-1">
        <header class="xrism-header">
          <div class="xrism-header-left">
            <span class="xrism-header-icon" aria-hidden="true">${iconSvg('explainer', 14)}</span>
            <h2 class="xrism-title">${formatMathHtml('XRISM Resolve Fe-K Microcalorimeter, SZ & Hydrostatic Bias Lab')}</h2>
            <span class="xrism-status mono" data-slot="status" role="status" aria-live="polite">Ready</span>
          </div>
          <div class="xrism-header-controls">
            <label class="xrism-preset-wrap">
              <span class="xrism-ctrl-label">Cluster</span>
              <select class="xrism-select" data-slot="preset-select" data-cursor="pointer" aria-label="Cluster preset">
                <option value="perseus">Perseus (XRISM / Hitomi)</option>
                <option value="a2029">Abell 2029 (XRISM PV)</option>
                <option value="coma">Coma (A1656 / XRISM)</option>
                <option value="centaurus">Centaurus (A3526 / XRISM)</option>
                <option value="virgo">Virgo / M87</option>
                <option value="active_snapshot">TNG-Cluster Active Snapshot</option>
              </select>
            </label>
            <button type="button" class="xrism-btn" data-action="export-csv" data-cursor="pointer" data-tooltip="Export spectrum & radial profiles as CSV">
              ${iconSvg('download', 12)}<span>CSV</span>
            </button>
            <button type="button" class="xrism-btn" data-action="export-latex" data-cursor="pointer" data-tooltip="Export ApJ deluxetable* LaTeX">
              ${iconSvg('file', 12)}<span>ApJ LaTeX</span>
            </button>
            <button type="button" class="xrism-close-btn" data-action="close" data-cursor="pointer" aria-label="Close XRISM SZ Lab">
              ${iconSvg('close', 14)}
            </button>
          </div>
        </header>

        <nav class="xrism-tabs" role="tablist" aria-label="XRISM and SZ analysis views">
          <button type="button" id="xrism-tab-spectrum" class="xrism-tab-btn active" role="tab" aria-selected="true" aria-controls="xrism-panel-spectrum" tabindex="0" data-tab="spectrum" data-cursor="pointer">
            <span>1. ${formatMathHtml('XRISM Resolve Fe-K (6.5–7.1 keV)')}</span>
          </button>
          <button type="button" id="xrism-tab-sz_maps" class="xrism-tab-btn" role="tab" aria-selected="false" aria-controls="xrism-panel-sz_maps" tabindex="-1" data-tab="sz_maps" data-cursor="pointer">
            <span>2. ${formatMathHtml('Compton-y tSZ & kSZ Maps')}</span>
          </button>
          <button type="button" id="xrism-tab-hydrostatic" class="xrism-tab-btn" role="tab" aria-selected="false" aria-controls="xrism-panel-hydrostatic" tabindex="-1" data-tab="hydrostatic" data-cursor="pointer">
            <span>3. ${formatMathHtml('Hydrostatic Bias $b_{\\rm HSE}(r)$ & $P_{\\rm NT}/P_{\\rm tot}$')}</span>
          </button>
          <button type="button" id="xrism-tab-benchmarks" class="xrism-tab-btn" role="tab" aria-selected="false" aria-controls="xrism-panel-benchmarks" tabindex="-1" data-tab="benchmarks" data-cursor="pointer">
            <span>4. ${formatMathHtml('$Y_{500}$–$M_{500}$ & $L_X$–$T_X$ Benchmarks')}</span>
          </button>
        </nav>

        <div class="xrism-body">
          <aside class="xrism-sidebar" aria-label="Microcalorimeter and ICM parameters">
            <div class="xrism-section-head">ICM &amp; Microcalorimeter Controls</div>

            <div class="xrism-slider-row">
              <div class="xrism-slider-head">
                <label for="xrism-sigma">${formatMathHtml('Turbulence $\\sigma_{\\rm turb}$')}</label>
                <span class="mono" data-val="sigma">164 km s<sup>&minus;1</sup></span>
              </div>
              <input id="xrism-sigma" type="range" min="0" max="600" step="5" value="164" data-param="sigma" data-cursor="pointer" />
            </div>

            <div class="xrism-slider-row">
              <div class="xrism-slider-head">
                <label for="xrism-kt">${formatMathHtml('Temperature $k_B T$')}</label>
                <span class="mono" data-val="kt">4.05 keV</span>
              </div>
              <input id="xrism-kt" type="range" min="1.5" max="12.0" step="0.05" value="4.05" data-param="kt" data-cursor="pointer" />
            </div>

            <div class="xrism-slider-row">
              <div class="xrism-slider-head">
                <label for="xrism-zfe">${formatMathHtml('Iron Abundance $Z_{\\rm Fe}$')}</label>
                <span class="mono" data-val="zfe">0.65 Z<sub>&#8857;</sub></span>
              </div>
              <input id="xrism-zfe" type="range" min="0.10" max="1.50" step="0.05" value="0.65" data-param="zfe" data-cursor="pointer" />
            </div>

            <div class="xrism-slider-row">
              <div class="xrism-slider-head">
                <label for="xrism-tauw">${formatMathHtml('Resonance Scattering $\\tau_w$')}</label>
                <span class="mono" data-val="tauw">2.20</span>
              </div>
              <input id="xrism-tauw" type="range" min="0.0" max="4.0" step="0.1" value="2.2" data-param="tauw" data-cursor="pointer" />
            </div>

            <div class="xrism-slider-row">
              <div class="xrism-slider-head">
                <label for="xrism-vbulk">${formatMathHtml('Bulk Velocity $v_{\\rm bulk}$')}</label>
                <span class="mono" data-val="vbulk">+0 km s<sup>&minus;1</sup></span>
              </div>
              <input id="xrism-vbulk" type="range" min="-600" max="600" step="10" value="0" data-param="vbulk" data-cursor="pointer" />
            </div>

            <div class="xrism-slider-row">
              <div class="xrism-slider-head">
                <label for="xrism-exp">XRISM Exposure Time</label>
                <span class="mono" data-val="exp">100 ks</span>
              </div>
              <input id="xrism-exp" type="range" min="10" max="500" step="10" value="100" data-param="exp" data-cursor="pointer" />
            </div>

            <div class="xrism-section-head">Spectral Overlays</div>
            <div class="xrism-toggles">
              <label class="xrism-check" data-cursor="pointer">
                <input type="checkbox" data-toggle="components" data-cursor="pointer" checked />
                <span>${formatMathHtml('Fe XXV ($w, x, y, z$) & Fe XXVI (Ly$\\alpha_{1,2}$)')}</span>
              </label>
              <label class="xrism-check" data-cursor="pointer">
                <input type="checkbox" data-toggle="thin" data-cursor="pointer" checked />
                <span>${formatMathHtml('Optically Thin Reference ($\\tau_w = 0$)')}</span>
              </label>
              <label class="xrism-check" data-cursor="pointer">
                <input type="checkbox" data-toggle="poisson" data-cursor="pointer" checked />
                <span>Deterministic Poisson Counts</span>
              </label>
              <label class="xrism-check" data-cursor="pointer">
                <input type="checkbox" data-toggle="ccd" data-cursor="pointer" />
                <span>Chandra ACIS CCD (130 eV) Overlay</span>
              </label>
            </div>

            <div class="xrism-physics-box">
              <div class="xrism-physics-title">Core Relations</div>
              <div class="xrism-eq">${formatMathHtml('$P_{\\rm NT}/P_{\\rm tot} = \\mu m_p \\sigma_{\\rm turb}^2 / (k_B T + \\mu m_p \\sigma_{\\rm turb}^2)$')}</div>
              <div class="xrism-eq">${formatMathHtml('$1 - b(r) = M_{\\rm HSE}(r) / M_{\\rm true}(r)$')}</div>
              <div class="xrism-eq">${formatMathHtml('$y = (\\sigma_T / m_e c^2)\\,∫\\,n_e k_B T_e\\,dl$')}</div>
            </div>
          </aside>

          <main class="xrism-main">
            <div class="xrism-kpi-strip" data-slot="kpi-strip">
              <div style="grid-column: 1 / -1;">
                ${renderSkeletonCardStack({
                  label: 'Loading XRISM and SZ cluster KPIs',
                  cards: [{ titleWidth: 42, lineWidths: [76], compact: true }],
                })}
              </div>
            </div>

            <!-- Tab 1: XRISM Resolve Fe-K Microcalorimeter -->
            <section id="xrism-panel-spectrum" class="xrism-panel active" role="tabpanel" aria-labelledby="xrism-tab-spectrum" data-panel="spectrum">
              <div class="xrism-canvas-wrap xrism-spec-wrap">
                <canvas role="img" class="xrism-canvas" data-canvas="spectrum" data-cursor="crosshair" aria-label="Xrism Sz spectrum plot"></canvas>
                <div data-slot="xrism-spec-loading" style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;padding:16px;pointer-events:none;">
                  ${renderSkeletonCardStack({
                    label: 'Synthesizing XRISM Resolve Fe-K spectrum',
                    cards: [{ titleWidth: 48, lineWidths: [82, 64] }],
                  })}
                </div>
              </div>
              <div class="xrism-table-wrap">
                <table class="xrism-table">
                  <thead>
                    <tr>
                      <th>Transition</th>
                      <th>${formatMathHtml('Rest $E_0$ (keV)')}</th>
                      <th>${formatMathHtml('Obs $E$ (keV)')}</th>
                      <th>${formatMathHtml('$\\sigma_{\\rm th}$ (eV)')}</th>
                      <th>${formatMathHtml('$\\sigma_{\\rm turb}$ (eV)')}</th>
                      <th>Total FWHM (eV)</th>
                      <th>${formatMathHtml('$p_{\\rm esc}(\\tau_w)$')}</th>
                      <th>Counts</th>
                    </tr>
                  </thead>
                  <tbody data-slot="line-table">
                    <tr>
                      <td colspan="8">
                        ${renderSkeletonLines({
                          label: 'Loading Fe-K microcalorimeter line table',
                          widths: [72, 86, 60],
                        })}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </section>

            <!-- Tab 2: Compton-y tSZ & kSZ Maps -->
            <section id="xrism-panel-sz_maps" class="xrism-panel" role="tabpanel" aria-labelledby="xrism-tab-sz_maps" data-panel="sz_maps">
              <div class="xrism-grid-2">
                <div class="xrism-canvas-card">
                  <div class="xrism-card-title">${formatMathHtml('Thermal SZ Compton-$y$ Map ($\\log_{10} y$)')}</div>
                  <div class="xrism-canvas-wrap xrism-map-wrap">
                    <canvas role="img" class="xrism-canvas" data-canvas="tsz" data-cursor="crosshair" aria-label="Xrism Sz tsz plot"></canvas>
                  </div>
                </div>
                <div class="xrism-canvas-card">
                  <div class="xrism-card-title">${formatMathHtml('Kinematic SZ $\\Delta T_{\\rm kSZ}$ Map ($\\mu$K)')}</div>
                  <div class="xrism-canvas-wrap xrism-map-wrap">
                    <canvas role="img" class="xrism-canvas" data-canvas="ksz" data-cursor="crosshair" aria-label="Xrism Sz ksz plot"></canvas>
                  </div>
                </div>
              </div>
              <div class="xrism-canvas-card xrism-radial-card">
                <div class="xrism-card-title">${formatMathHtml('Radial Compton-$y(R)$ vs Analytical $\\beta$-Model & $|\\Delta T_{\\rm kSZ}(R)|$')}</div>
                <div class="xrism-canvas-wrap xrism-radial-wrap">
                  <canvas role="img" class="xrism-canvas" data-canvas="sz-radial" data-cursor="crosshair" aria-label="Xrism Sz sz radial profile plot"></canvas>
                </div>
              </div>
            </section>

            <!-- Tab 3: Hydrostatic Mass Bias & P_NT/P_tot -->
            <section id="xrism-panel-hydrostatic" class="xrism-panel" role="tabpanel" aria-labelledby="xrism-tab-hydrostatic" data-panel="hydrostatic">
              <div class="xrism-grid-2 xrism-grid-tall">
                <div class="xrism-canvas-card">
                  <div class="xrism-card-title">${formatMathHtml('Enclosed Mass $M_{\\rm true}(r)$ vs Hydrostatic $M_{\\rm HSE}(r)$')}</div>
                  <div class="xrism-canvas-wrap xrism-tall-wrap">
                    <canvas role="img" class="xrism-canvas" data-canvas="mass" data-cursor="crosshair" aria-label="Xrism Sz mass plot"></canvas>
                  </div>
                </div>
                <div class="xrism-canvas-card">
                  <div class="xrism-card-title">${formatMathHtml('Hydrostatic Bias $1 - b(r)$ & Non-Thermal Support $P_{\\rm NT}/P_{\\rm tot}(r)$')}</div>
                  <div class="xrism-canvas-wrap xrism-tall-wrap">
                    <canvas role="img" class="xrism-canvas" data-canvas="bias" data-cursor="crosshair" aria-label="Xrism Sz bias plot"></canvas>
                  </div>
                </div>
              </div>
            </section>

            <!-- Tab 4: Y500-M500 & Lx-Tx Benchmarks -->
            <section id="xrism-panel-benchmarks" class="xrism-panel" role="tabpanel" aria-labelledby="xrism-tab-benchmarks" data-panel="benchmarks">
              <div class="xrism-grid-2">
                <div class="xrism-canvas-card">
                  <div class="xrism-card-title">${formatMathHtml('$Y_{500}$–$M_{500}$ Scaling (Planck / ACT / SPT / XRISM)')}</div>
                  <div class="xrism-canvas-wrap xrism-bench-wrap">
                    <canvas role="img" class="xrism-canvas" data-canvas="ym" data-cursor="crosshair" aria-label="Xrism Sz ym plot"></canvas>
                  </div>
                </div>
                <div class="xrism-canvas-card">
                  <div class="xrism-card-title">${formatMathHtml('$L_X$–$T_X$ Scaling (REXCESS / eROSITA / XRISM)')}</div>
                  <div class="xrism-canvas-wrap xrism-bench-wrap">
                    <canvas role="img" class="xrism-canvas" data-canvas="lxt" data-cursor="crosshair" aria-label="Xrism Sz lxt plot"></canvas>
                  </div>
                </div>
              </div>
              <div class="xrism-table-wrap">
                <table class="xrism-table">
                  <thead>
                    <tr>
                      <th>Cluster / Survey</th>
                      <th>Mission / Method</th>
                      <th>${formatMathHtml('$\\sigma_{\\rm turb}$ (km s$^{-1}$)')}</th>
                      <th>${formatMathHtml('$P_{\\rm NT}/P_{\\rm tot}$ / $1 - b$')}</th>
                      <th>Reference</th>
                    </tr>
                  </thead>
                  <tbody data-slot="bench-table">
                    <tr>
                      <td colspan="5">
                        ${renderSkeletonLines({
                          label: 'Loading XRISM and SZ cluster benchmarks',
                          widths: [68, 82, 54],
                        })}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </section>
          </main>
        </div>
      </div>
    `;

    this.statusEl = this.el.querySelector('[data-slot="status"]')!;
    this.presetSelect = this.el.querySelector('[data-slot="preset-select"]')!;
    this.kpiStripEl = this.el.querySelector('[data-slot="kpi-strip"]')!;
    this.specLoadingEl = this.el.querySelector('[data-slot="xrism-spec-loading"]')!;
    this.lineTableBodyEl = this.el.querySelector('[data-slot="line-table"]')!;
    this.benchTableBodyEl = this.el.querySelector('[data-slot="bench-table"]')!;

    this.specCanvas = this.el.querySelector('[data-canvas="spectrum"]')!;
    this.tszCanvas = this.el.querySelector('[data-canvas="tsz"]')!;
    this.kszCanvas = this.el.querySelector('[data-canvas="ksz"]')!;
    this.szRadialCanvas = this.el.querySelector('[data-canvas="sz-radial"]')!;
    this.massCanvas = this.el.querySelector('[data-canvas="mass"]')!;
    this.biasCanvas = this.el.querySelector('[data-canvas="bias"]')!;
    this.ymCanvas = this.el.querySelector('[data-canvas="ym"]')!;
    this.lxtCanvas = this.el.querySelector('[data-canvas="lxt"]')!;
  }

  private bindEvents(): void {
    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) this.close();
    });

    this.el.querySelector('[data-action="close"]')?.addEventListener('click', () => this.close());
    this.el.querySelector('[data-action="export-csv"]')?.addEventListener('click', () => {
      void this.handleExport('csv');
    });
    this.el.querySelector('[data-action="export-latex"]')?.addEventListener('click', () => {
      void this.handleExport('latex');
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.tab as XrismSzTabId;
        if (!tab || tab === this.activeTab) return;
        uisfx.play('select');
        this.activeTab = tab;
        this.syncTabButtons();
        this.renderKpis();
        requestAnimationFrame(() => this.redrawActiveTab());
      });
    });

    this.presetSelect.addEventListener('change', () => {
      const next = this.presetSelect.value as XrismPresetId;
      uisfx.play('select');
      this.applyPresetDefaults(next);
      void this.refreshAll(false);
    });

    const bindSlider = (param: string, setter: (v: number) => void) => {
      const input = this.el.querySelector<HTMLInputElement>(`[data-param="${param}"]`);
      if (!input) return;
      input.addEventListener('input', () => {
        setter(parseFloat(input.value));
        this.syncSliderReadouts();
        this.scheduleFetch();
      });
    };

    bindSlider('sigma', (v) => {
      this.sigmaTurbKms = v;
      this.editedParams.add('sigma');
    });
    bindSlider('kt', (v) => {
      this.ktKev = v;
      this.editedParams.add('kt');
    });
    bindSlider('zfe', (v) => {
      this.zFeSolar = v;
      this.editedParams.add('zfe');
    });
    bindSlider('tauw', (v) => {
      this.tauW = v;
      this.editedParams.add('tauw');
    });
    bindSlider('vbulk', (v) => {
      this.vBulkKms = v;
      this.editedParams.add('vbulk');
    });
    bindSlider('exp', (v) => (this.exposureKs = v));

    const bindToggle = (name: string, setter: (checked: boolean) => void) => {
      const box = this.el.querySelector<HTMLInputElement>(`[data-toggle="${name}"]`);
      if (!box) return;
      box.addEventListener('change', () => {
        uisfx.play('click');
        setter(box.checked);
        this.redrawActiveTab();
      });
    };

    bindToggle('components', (v) => (this.showComponents = v));
    bindToggle('thin', (v) => (this.showOpticallyThin = v));
    bindToggle('poisson', (v) => (this.showPoisson = v));
    bindToggle('ccd', (v) => (this.showCcd = v));

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        if (this.openFlag) this.redrawActiveTab();
      });
      const mainEl = this.el.querySelector('.xrism-main');
      if (mainEl) this._roTargetEl = mainEl;
    }
  }

  private applyPresetDefaults(preset: XrismPresetId): void {
    this.preset = preset;
    this.editedParams.clear();
    const d = PRESET_DEFAULTS[preset];
    this.ktKev = d.kt;
    this.sigmaTurbKms = d.sigma;
    this.vBulkKms = d.vbulk;
    this.zFeSolar = d.zfe;
    this.tauW = d.tauw;

    this.syncSliderInputs();
    this.syncSliderReadouts();
  }

  private syncSliderInputs(): void {
    const setInput = (param: string, val: number) => {
      const el = this.el.querySelector<HTMLInputElement>(`[data-param="${param}"]`);
      if (el) el.value = String(val);
    };
    setInput('sigma', this.sigmaTurbKms);
    setInput('kt', this.ktKev);
    setInput('zfe', this.zFeSolar);
    setInput('tauw', this.tauW);
    setInput('vbulk', this.vBulkKms);
  }

  private syncSliderReadouts(): void {
    const setHtml = (key: string, html: string) => {
      const node = this.el.querySelector(`[data-val="${key}"]`);
      if (node) node.innerHTML = html;
    };
    setHtml('sigma', `${Math.round(this.sigmaTurbKms)} km s<sup>&minus;1</sup>`);
    setHtml('kt', `${this.ktKev.toFixed(2)} keV`);
    setHtml('zfe', `${this.zFeSolar.toFixed(2)} Z<sub>&#8857;</sub>`);
    setHtml('tauw', this.tauW.toFixed(2));
    const vSign = this.vBulkKms >= 0 ? '+' : '&minus;';
    setHtml('vbulk', `${vSign}${Math.abs(Math.round(this.vBulkKms))} km s<sup>&minus;1</sup>`);
    setHtml('exp', `${Math.round(this.exposureKs)} ks`);
  }

  private syncTabButtons(): void {
    const tabs = Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-tab]'));
    syncRovingTablistState(tabs, (btn) => btn.dataset.tab === this.activeTab);
    this.el.querySelectorAll<HTMLElement>('[data-panel]').forEach((panel) => {
      panel.classList.toggle('active', panel.dataset.panel === this.activeTab);
    });
  }

  private scheduleFetch(): void {
    if (this.fetchTimer !== null) window.clearTimeout(this.fetchTimer);
    this.fetchTimer = window.setTimeout(() => {
      this.fetchTimer = null;
      void this.refreshAll(false);
    }, 90);
  }

  private buildSpectrumPayload(): Record<string, unknown> {
    const isSnap = this.preset === 'active_snapshot';
    const payload: Record<string, unknown> = {
      preset: this.preset,
      exposure_ks: this.exposureKs,
      fwhm_lsf_ev: 5.0,
    };
    if (!isSnap || this.editedParams.has('kt')) payload.kt_kev = this.ktKev;
    if (!isSnap || this.editedParams.has('sigma')) payload.sigma_turb_kms = this.sigmaTurbKms;
    if (!isSnap || this.editedParams.has('vbulk')) payload.v_bulk_kms = this.vBulkKms;
    if (!isSnap || this.editedParams.has('zfe')) payload.z_fe_solar = this.zFeSolar;
    if (!isSnap || this.editedParams.has('tauw')) payload.tau_w = this.tauW;
    return payload;
  }

  private buildSzPayload(): Record<string, unknown> {
    const isSnap = this.preset === 'active_snapshot';
    const payload: Record<string, unknown> = {
      preset: this.preset,
      map_size: 80,
      n_radial_bins: 36,
    };
    if (!isSnap || this.editedParams.has('kt')) payload.kt_kev = this.ktKev;
    if (!isSnap || this.editedParams.has('sigma')) payload.sigma_turb_kms = this.sigmaTurbKms;
    if (!isSnap || this.editedParams.has('vbulk')) payload.v_bulk_kms = this.vBulkKms;
    return payload;
  }

  private setColdLoadingSkeletons(active: boolean): void {
    if (this.specLoadingEl) {
      this.specLoadingEl.hidden = !active;
      if (this.specLoadingEl.style) {
        this.specLoadingEl.style.display = active ? 'flex' : 'none';
      }
    }
    if (!this.specData || !this.szData) {
      if (this.kpiStripEl) {
        this.kpiStripEl.innerHTML = active
          ? `<div style="grid-column: 1 / -1;">${renderSkeletonCardStack({
              label: 'Loading XRISM and SZ cluster KPIs',
              cards: [{ titleWidth: 42, lineWidths: [76], compact: true }],
            })}</div>`
          : '';
      }
    }
    if (!this.specData && this.lineTableBodyEl) {
      this.lineTableBodyEl.innerHTML = active
        ? `<tr><td colspan="8">${renderSkeletonLines({
            label: 'Loading Fe-K microcalorimeter line table',
            widths: [72, 86, 60],
          })}</td></tr>`
        : '';
    }
    if (!this.benchmarks && this.benchTableBodyEl) {
      this.benchTableBodyEl.innerHTML = active
        ? `<tr><td colspan="5">${renderSkeletonLines({
            label: 'Loading XRISM and SZ cluster benchmarks',
            widths: [68, 82, 54],
          })}</td></tr>`
        : '';
    }
  }

  private async refreshAll(includeBenchmarks: boolean): Promise<void> {
    this.abortCtrl?.abort();
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;
    this.needsRefresh = false;
    const seq = ++this.reqSeq;
    this.loading = true;
    this.statusEl.textContent = 'Synthesizing...';
    if (!this.specData || !this.szData) {
      this.setColdLoadingSkeletons(true);
    }

    try {
      const specReq = fetch(`${API_BASE}/api/xrism/spectrum`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify(this.buildSpectrumPayload()),
      }).then((r) => {
        if (!r.ok) throw new Error(`Spectrum HTTP ${r.status}`);
        return r.json() as Promise<XrismSpectrumResult>;
      });

      const szReq = fetch(`${API_BASE}/api/xrism/sz-hydrostatic`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify(this.buildSzPayload()),
      }).then((r) => {
        if (!r.ok) throw new Error(`SZ/HSE HTTP ${r.status}`);
        return r.json() as Promise<XrismSzHydrostaticResult>;
      });

      const benchReq =
        includeBenchmarks || !this.benchmarks
          ? fetch(`${API_BASE}/api/xrism/benchmarks`, { signal: ctrl.signal }).then((r) => {
              if (!r.ok) throw new Error(`Benchmarks HTTP ${r.status}`);
              return r.json() as Promise<XrismBenchmarksBundle>;
            })
          : Promise.resolve(this.benchmarks);

      const [spec, sz, bench] = await Promise.all([specReq, szReq, benchReq]);
      if (ctrl.signal.aborted || seq !== this.reqSeq) return;

      this.specData = spec;
      this.szData = sz;
      this.benchmarks = bench;
      this.setColdLoadingSkeletons(false);
      if (this.preset === 'active_snapshot') {
        if (!this.editedParams.has('kt') && Number.isFinite(spec.kt_kev)) this.ktKev = spec.kt_kev;
        if (!this.editedParams.has('sigma') && Number.isFinite(spec.sigma_turb_kms)) {
          this.sigmaTurbKms = spec.sigma_turb_kms;
        }
        if (!this.editedParams.has('vbulk') && Number.isFinite(spec.v_bulk_kms)) {
          this.vBulkKms = spec.v_bulk_kms;
        }
        if (!this.editedParams.has('zfe') && Number.isFinite(spec.z_fe_solar)) {
          this.zFeSolar = spec.z_fe_solar;
        }
        if (!this.editedParams.has('tauw') && Number.isFinite(spec.tau_w)) this.tauW = spec.tau_w;
        this.syncSliderInputs();
        this.syncSliderReadouts();
      }
      this.loading = false;
      this.statusEl.textContent = `Resolve 5 eV | ${(spec.elapsed_ms + sz.elapsed_ms).toFixed(1)} ms`;

      this.renderKpis();
      this.renderLineTable();
      this.renderBenchmarkTable();
      requestAnimationFrame(() => this.redrawActiveTab());
    } catch (err) {
      if (ctrl.signal.aborted || seq !== this.reqSeq) return;
      this.loading = false;
      this.setColdLoadingSkeletons(false);
      const msg = err instanceof Error ? err.message : String(err);
      this.statusEl.textContent = `Error: ${msg}`;
    } finally {
      if (this.abortCtrl === ctrl) this.abortCtrl = null;
    }
  }

  private async handleExport(format: 'csv' | 'latex'): Promise<void> {
    uisfx.play('click');
    try {
      const resp = await fetch(`${API_BASE}/api/xrism/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          format,
          scope: 'combined',
          spectrum: this.buildSpectrumPayload(),
          sz_hydrostatic: this.buildSzPayload(),
        }),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = (await resp.json()) as { filename: string; content: string };
      downloadTextFile(data.content, data.filename, format === 'csv' ? 'text/csv;charset=utf-8' : 'application/x-tex;charset=utf-8');
      this.opts.onNotify?.(
        format === 'csv' ? 'Exported XRISM / SZ CSV' : 'Exported ApJ LaTeX Table',
        data.filename,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.opts.onNotify?.('Export failed', msg);
    }
  }

  private renderKpis(): void {
    const s = this.specData;
    const h = this.szData;
    if (!s || !h) {
      if (this.loading) {
        this.kpiStripEl.innerHTML = `<div style="grid-column: 1 / -1;">${renderSkeletonCardStack({
          label: 'Loading XRISM and SZ cluster KPIs',
          cards: [{ titleWidth: 42, lineWidths: [76], compact: true }],
        })}</div>`;
      } else {
        this.kpiStripEl.innerHTML = '';
      }
      return;
    }

    let cards: Array<{ label: string; value: string; sub: string }> = [];
    if (this.activeTab === 'spectrum') {
      cards = [
        {
          label: formatMathHtml('Recovered $\\sigma_{\\rm turb}$'),
          value: formatMathHtml(`${s.recovered_sigma_turb_kms.toFixed(1)} km/s`),
          sub: `FWHM ${s.recovered_fwhm_ev.toFixed(2)} eV (err ${s.fwhm_recovery_error_pct.toFixed(2)}%)`,
        },
        {
          label: formatMathHtml('$P_{\\rm NT}/P_{\\rm tot}$'),
          value: `${(s.p_nt_over_p_tot * 100).toFixed(1)}%`,
          sub: formatMathHtml(`$M_{\\rm 1D} = ${s.mach_1d.toFixed(2)}$ | $c_s = ${Math.round(s.sound_speed_kms)}$ km/s`),
        },
        {
          label: formatMathHtml('Resonance $w/z$ Ratio'),
          value: s.w_to_z_ratio.toFixed(2),
          sub: formatMathHtml(`Thin ${s.w_to_z_optically_thin.toFixed(2)} | −${(s.resonance_suppression_frac * 100).toFixed(0)}% at $\\tau_w=${s.tau_w.toFixed(1)}$`),
        },
        {
          label: formatMathHtml('Fe XXVI / Fe XXV'),
          value: s.fe26_to_fe25_ratio.toFixed(3),
          sub: formatMathHtml(`$k_B T = ${s.kt_kev.toFixed(2)}$ keV | $Z_{\\rm Fe} = ${s.z_fe_solar.toFixed(2)}\\,Z_\\odot$`),
        },
        {
          label: 'Fe-K Photon Budget',
          value: `${Math.round(s.fe_k_line_counts).toLocaleString()} cts`,
          sub: `${Math.round(s.exposure_ks)} ks | z = ${s.redshift.toFixed(4)}`,
        },
      ];
    } else if (this.activeTab === 'sz_maps') {
      cards = [
        {
          label: formatMathHtml('Peak Compton-$y_0$'),
          value: s ? `${(h.y_peak * 1e4).toFixed(2)} &times; 10<sup>&minus;4</sup>` : '-',
          sub: formatMathHtml(`$n_{e,0} = ${h.ne0_cm3.toFixed(3)}$ cm^-3`),
        },
        {
          label: formatMathHtml('Integrated $Y_{500}$'),
          value: `${(h.y500_mpc2 * 1e5).toFixed(2)} &times; 10<sup>&minus;5</sup> Mpc<sup>2</sup>`,
          sub: formatMathHtml(`$R_{500} = ${Math.round(h.r500_kpc)}$ kpc`),
        },
        {
          label: formatMathHtml('Peak $|\\Delta T_{\\rm kSZ}|$'),
          value: `${h.ksz_abs_max_uk.toFixed(1)} &mu;K`,
          sub: formatMathHtml(`$\\sigma_{\\rm turb} = ${Math.round(h.sigma_turb_kms)}$ km/s`),
        },
        {
          label: formatMathHtml('X-Ray Luminosity $L_X$'),
          value: `${(h.lx_erg_s / 1e44).toFixed(2)} &times; 10<sup>44</sup> erg s<sup>&minus;1</sup>`,
          sub: formatMathHtml(`$\\beta = ${h.beta.toFixed(2)}$ | $r_c = ${Math.round(h.rc_kpc)}$ kpc`),
        },
      ];
    } else if (this.activeTab === 'hydrostatic') {
      cards = [
        {
          label: formatMathHtml('Mass Bias $1 - b_{500}$'),
          value: h.one_minus_b_500.toFixed(3),
          sub: formatMathHtml(`$b_{\\rm HSE} = ${(h.b_hse_500 * 100).toFixed(1)}\\%$ at $R_{500}$`),
        },
        {
          label: formatMathHtml('True Mass $M_{500,\\rm true}$'),
          value: `${(h.m500_true_msun / 1e14).toFixed(2)} &times; 10<sup>14</sup> M<sub>&#8857;</sub>`,
          sub: formatMathHtml(`$R_{500} = ${Math.round(h.r500_kpc)}$ kpc`),
        },
        {
          label: formatMathHtml('HSE Mass $M_{500,\\rm HSE}$'),
          value: `${(h.m500_hse_msun / 1e14).toFixed(2)} &times; 10<sup>14</sup> M<sub>&#8857;</sub>`,
          sub: 'Thermal pressure only',
        },
        {
          label: formatMathHtml('Core vs $R_{500}$ $P_{\\rm NT}/P_{\\rm tot}$'),
          value: `${(h.p_nt_frac_core * 100).toFixed(1)}% &rarr; ${(h.p_nt_frac_r500 * 100).toFixed(1)}%`,
          sub: 'Radial turbulent support profile',
        },
      ];
    } else {
      cards = [
        {
          label: 'Active Cluster',
          value: escapeHtml(h.preset_label),
          sub: `z = ${h.redshift.toFixed(4)}`,
        },
        {
          label: formatMathHtml('$M_{500}$ & $Y_{500}$'),
          value: `${(h.m500_true_msun / 1e14).toFixed(2)} &times; 10<sup>14</sup> M<sub>&#8857;</sub>`,
          sub: formatMathHtml(`$Y_{500} = ${(h.y500_mpc2 * 1e5).toFixed(2)} \\times 10^{-5}$ Mpc^2`),
        },
        {
          label: formatMathHtml('$L_X$ & $k_B T$'),
          value: `${(h.lx_erg_s / 1e44).toFixed(2)} &times; 10<sup>44</sup> erg s<sup>&minus;1</sup>`,
          sub: formatMathHtml(`$k_B T = ${h.kt_kev.toFixed(2)}$ keV`),
        },
        {
          label: 'Benchmark Suites',
          value: `${this.benchmarks?.scaling_points.length ?? 0} Clusters`,
          sub: 'Planck / ACT / SPT / eROSITA / XRISM',
        },
      ];
    }

    this.kpiStripEl.innerHTML = cards
      .map(
        (c) => `
      <div class="xrism-kpi">
        <div class="xrism-kpi-label">${c.label}</div>
        <div class="xrism-kpi-val mono">${c.value}</div>
        <div class="xrism-kpi-sub">${c.sub}</div>
      </div>`,
      )
      .join('');
  }

  private renderLineTable(): void {
    const s = this.specData;
    if (!s) return;
    this.lineTableBodyEl.innerHTML = s.lines
      .map(
        (ln) => `
      <tr>
        <td><strong>${escapeHtml(ln.label)}</strong></td>
        <td class="mono">${ln.rest_energy_kev.toFixed(4)}</td>
        <td class="mono">${ln.obs_energy_kev.toFixed(4)}</td>
        <td class="mono">${ln.thermal_sigma_ev.toFixed(2)}</td>
        <td class="mono">${ln.turb_sigma_ev.toFixed(2)}</td>
        <td class="mono">${ln.total_fwhm_ev.toFixed(2)}</td>
        <td class="mono">${ln.escape_fraction.toFixed(3)}</td>
        <td class="mono">${Math.round(ln.integrated_counts).toLocaleString()}</td>
      </tr>`,
      )
      .join('');
  }

  private renderBenchmarkTable(): void {
    const bm = this.benchmarks;
    if (!bm) return;
    const rows: string[] = [];
    for (const t of bm.xrism_turbulence_benchmarks) {
      rows.push(`
        <tr>
          <td><strong>${escapeHtml(t.cluster)}</strong></td>
          <td>${escapeHtml(t.mission)}</td>
          <td class="mono">${t.sigma_turb_kms.toFixed(0)} &plusmn; ${t.sigma_turb_err_kms.toFixed(0)}</td>
          <td class="mono">${formatMathHtml(`$P_{\\rm NT}/P_{\\rm tot} = ${(t.p_nt_over_p_tot * 100).toFixed(1)}\\%$`)}</td>
          <td>${escapeHtml(t.reference)}</td>
        </tr>`);
    }
    for (const b of bm.hydrostatic_bias_benchmarks) {
      rows.push(`
        <tr>
          <td><strong>${escapeHtml(b.survey)}</strong></td>
          <td>${escapeHtml(b.method)}</td>
          <td class="mono">&mdash;</td>
          <td class="mono">${formatMathHtml(`$1 - b = ${b.one_minus_b.toFixed(2)} \\pm ${b.err.toFixed(2)}$`)}</td>
          <td>${escapeHtml(b.reference)}</td>
        </tr>`);
    }
    this.benchTableBodyEl.innerHTML = rows.join('');
  }

  private redrawActiveTab(): void {
    if (!this.openFlag) return;
    if (this.activeTab === 'spectrum') {
      this.drawSpectrumCanvas();
    } else if (this.activeTab === 'sz_maps') {
      this.drawSzMap(this.tszCanvas, 'tsz');
      this.drawSzMap(this.kszCanvas, 'ksz');
      this.drawSzRadialCanvas();
    } else if (this.activeTab === 'hydrostatic') {
      this.drawMassProfileCanvas();
      this.drawBiasProfileCanvas();
    } else if (this.activeTab === 'benchmarks') {
      this.drawYmScalingCanvas();
      this.drawLxtScalingCanvas();
    }
  }

  // =========================================================================
  // Tab 1: XRISM Resolve Fe-K Microcalorimeter Canvas (Spectrum + Residuals)
  // =========================================================================
  private drawSpectrumCanvas(): void {
    const s = this.specData;
    const setup = setupHiDpiCanvas(this.specCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    if (!s || s.energy_rest_kev.length === 0) {
      if (!this.loading) {
        ctx.fillStyle = th.textMuted;
        ctx.font = `12px ${UI_SANS}`;
        ctx.textAlign = 'center';
        ctx.fillText('No data', w / 2, h / 2);
      }
      return;
    }

    const padL = 62;
    const padR = 20;
    const padT = 30;
    const padB = 40;
    const gap = 14;
    const plotW = Math.max(120, w - padL - padR);
    const totalPlotH = Math.max(120, h - padT - padB - gap);
    const mainH = Math.round(totalPlotH * 0.74);
    const resH = totalPlotH - mainH;
    const mainTop = padT;
    const resTop = mainTop + mainH + gap;

    // Focus view on 6.55 - 7.04 keV so Fe XXV w/x/y/z and Fe XXVI Lyα1/2 fill the canvas crisply
    const eMin = 6.56;
    const eMax = 7.03;

    let yMax = 10;
    for (let i = 0; i < s.energy_rest_kev.length; i++) {
      const e = s.energy_rest_kev[i];
      if (e < eMin || e > eMax) continue;
      yMax = Math.max(yMax, s.counts_model[i], this.showPoisson ? s.counts_observed[i] : 0);
      if (this.showOpticallyThin) yMax = Math.max(yMax, s.counts_optically_thin[i]);
    }
    yMax *= 1.18;

    const toX = (e: number) => padL + ((e - eMin) / (eMax - eMin)) * plotW;
    const toY = (v: number) => mainTop + mainH - (Math.max(0, v) / yMax) * mainH;
    const toResY = (sig: number) => resTop + resH * 0.5 - (Math.max(-3.8, Math.min(3.8, sig)) / 4.0) * (resH * 0.45);

    // Panel backgrounds
    ctx.fillStyle = th.panelBg;
    ctx.fillRect(padL, mainTop, plotW, mainH);
    ctx.fillRect(padL, resTop, plotW, resH);

    // Grid lines
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    const eTicks = [6.60, 6.65, 6.70, 6.75, 6.80, 6.85, 6.90, 6.95, 7.00];
    for (const et of eTicks) {
      const x = toX(et);
      ctx.beginPath();
      ctx.moveTo(x, mainTop);
      ctx.lineTo(x, mainTop + mainH);
      ctx.moveTo(x, resTop);
      ctx.lineTo(x, resTop + resH);
      ctx.stroke();
    }
    for (let k = 1; k <= 4; k++) {
      const y = mainTop + (mainH * k) / 5;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
    }

    // Clip to main panel for curves
    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, mainTop, plotW, mainH);
    ctx.clip();

    // Individual component decomposition fills (w, x, y, z, Lyα1, Lyα2)
    if (this.showComponents) {
      const compSpecs: Array<{ arr: number[]; color: string }> = [
        { arr: s.comp_w, color: th.cyan },
        { arr: s.comp_x, color: th.violet },
        { arr: s.comp_y, color: th.orange },
        { arr: s.comp_z, color: th.emerald },
        { arr: s.comp_lya1, color: th.rose },
        { arr: s.comp_lya2, color: th.accent },
      ];
      for (const cs of compSpecs) {
        ctx.beginPath();
        let started = false;
        for (let i = 0; i < s.energy_rest_kev.length; i++) {
          const e = s.energy_rest_kev[i];
          if (e < eMin || e > eMax) continue;
          const x = toX(e);
          const y = toY(s.continuum_counts[i] + cs.arr[i]);
          if (!started) {
            ctx.moveTo(x, toY(s.continuum_counts[i]));
            ctx.lineTo(x, y);
            started = true;
          } else {
            ctx.lineTo(x, y);
          }
        }
        for (let i = s.energy_rest_kev.length - 1; i >= 0; i--) {
          const e = s.energy_rest_kev[i];
          if (e < eMin || e > eMax) continue;
          ctx.lineTo(toX(e), toY(s.continuum_counts[i]));
        }
        ctx.closePath();
        ctx.globalAlpha = th.isLight ? 0.22 : 0.24;
        ctx.fillStyle = cs.color;
        ctx.fill();
        ctx.globalAlpha = 0.85;
        ctx.strokeStyle = cs.color;
        ctx.lineWidth = 1.1;
        ctx.stroke();
      }
      ctx.globalAlpha = 1.0;
    }

    // Optically thin (tau_w = 0) dashed overlay to illustrate resonance scattering suppression
    if (this.showOpticallyThin && s.tau_w > 0.01) {
      ctx.save();
      ctx.setLineDash([4, 3]);
      ctx.strokeStyle = th.rose;
      ctx.lineWidth = 1.35;
      ctx.beginPath();
      let started = false;
      for (let i = 0; i < s.energy_rest_kev.length; i++) {
        const e = s.energy_rest_kev[i];
        if (e < eMin || e > eMax) continue;
        const x = toX(e);
        const y = toY(s.counts_optically_thin[i]);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
      ctx.restore();
    }

    // Chandra ACIS 130 eV CCD comparison
    if (this.showCcd) {
      ctx.save();
      ctx.setLineDash([2, 3]);
      ctx.strokeStyle = th.slate;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      let started = false;
      for (let i = 0; i < s.energy_rest_kev.length; i++) {
        const e = s.energy_rest_kev[i];
        if (e < eMin || e > eMax) continue;
        const x = toX(e);
        const y = toY(s.counts_ccd_comparison[i]);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
      ctx.restore();
    }

    // Bremsstrahlung continuum
    ctx.save();
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = th.textMuted;
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    let startedCont = false;
    for (let i = 0; i < s.energy_rest_kev.length; i++) {
      const e = s.energy_rest_kev[i];
      if (e < eMin || e > eMax) continue;
      const x = toX(e);
      const y = toY(s.continuum_counts[i]);
      if (!startedCont) {
        ctx.moveTo(x, y);
        startedCont = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();
    ctx.restore();

    // Poisson observed step histogram + error bars
    if (this.showPoisson) {
      ctx.strokeStyle = th.isLight ? 'rgba(17,19,24,0.52)' : 'rgba(244,245,247,0.52)';
      ctx.lineWidth = 1.0;
      ctx.beginPath();
      for (let i = 0; i < s.energy_rest_kev.length; i++) {
        const e = s.energy_rest_kev[i];
        if (e < eMin || e > eMax) continue;
        const x = toX(e);
        const y = toY(s.counts_observed[i]);
        const yLo = toY(s.counts_observed[i] - s.counts_err[i]);
        const yHi = toY(s.counts_observed[i] + s.counts_err[i]);
        ctx.moveTo(x, yLo);
        ctx.lineTo(x, yHi);
        ctx.moveTo(x - 1.2, y);
        ctx.lineTo(x + 1.2, y);
      }
      ctx.stroke();
    }

    // Total XRISM Resolve 5 eV model line
    ctx.strokeStyle = th.accent;
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    let startedTot = false;
    for (let i = 0; i < s.energy_rest_kev.length; i++) {
      const e = s.energy_rest_kev[i];
      if (e < eMin || e > eMax) continue;
      const x = toX(e);
      const y = toY(s.counts_model[i]);
      if (!startedTot) {
        ctx.moveTo(x, y);
        startedTot = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();

    // Vertical line markers with crisp labels
    const markerLabels: Record<string, { short: string; yOff: number }> = {
      z: { short: 'z (6.637)', yOff: 14 },
      y: { short: 'y', yOff: 28 },
      x: { short: 'x', yOff: 14 },
      w: { short: 'w (6.700)', yOff: 14 },
      lya2: { short: 'Lyα2', yOff: 28 },
      lya1: { short: 'Lyα1 (6.973)', yOff: 14 },
    };
    for (const ln of s.lines) {
      if (ln.shifted_energy_kev < eMin || ln.shifted_energy_kev > eMax) continue;
      const x = toX(ln.shifted_energy_kev);
      ctx.save();
      ctx.setLineDash([2, 3]);
      ctx.strokeStyle = th.border;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, mainTop);
      ctx.lineTo(x, mainTop + mainH);
      ctx.stroke();
      ctx.restore();

      const meta = markerLabels[ln.id] ?? { short: ln.id, yOff: 14 };
      drawMathText(ctx, meta.short, x + 3, mainTop + meta.yOff, {
        size: 10,
        weight: 600,
        color: th.textSec,
        align: ln.id === 'z' || ln.id === 'y' ? 'right' : 'left',
      });
    }

    ctx.restore();

    // Residual panel
    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, resTop, plotW, resH);
    ctx.clip();
    const zeroY = toResY(0);
    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padL, zeroY);
    ctx.lineTo(padL + plotW, zeroY);
    ctx.stroke();

    ctx.fillStyle = th.cyan;
    for (let i = 0; i < s.energy_rest_kev.length; i++) {
      const e = s.energy_rest_kev[i];
      if (e < eMin || e > eMax) continue;
      const resid = (s.counts_observed[i] - s.counts_model[i]) / Math.max(1.0, s.counts_err[i]);
      const x = toX(e);
      const y = toResY(resid);
      ctx.fillRect(x - 1, Math.min(zeroY, y), 2, Math.max(1.5, Math.abs(y - zeroY)));
    }
    ctx.restore();

    // Borders
    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, mainTop, plotW, mainH);
    ctx.strokeRect(padL, resTop, plotW, resH);

    // Axes ticks & labels
    ctx.fillStyle = th.textMuted;
    ctx.font = `10.5px ${UI_SANS}`;
    ctx.textAlign = 'center';
    for (const et of eTicks) {
      ctx.fillText(et.toFixed(2), toX(et), resTop + resH + 14);
    }
    ctx.textAlign = 'right';
    for (let k = 0; k <= 4; k++) {
      const val = (yMax * (4 - k)) / 4;
      const y = mainTop + (mainH * k) / 4;
      ctx.fillText(Math.round(val).toString(), padL - 6, y + 4);
    }
    ctx.fillText('+3σ', padL - 6, toResY(3) + 3);
    ctx.fillText('0', padL - 6, zeroY + 3);
    ctx.fillText('−3σ', padL - 6, toResY(-3) + 3);

    // Axis titles & header legend
    drawMathText(
      ctx,
      'Rest-Frame Photon Energy [keV]',
      padL + plotW / 2,
      resTop + resH + 31,
      { size: 11.5, weight: 500, color: th.textSec, align: 'center' },
    );

    ctx.save();
    ctx.translate(15, mainTop + mainH / 2);
    ctx.rotate(-Math.PI / 2);
    const yAxisLabel =
      Number.isFinite(s.bin_width_ev) && Math.abs(s.bin_width_ev - 1.0) >= 0.05
        ? `Counts / ${s.bin_width_ev.toFixed(1)} eV bin`
        : 'Counts / eV bin';
    drawMathText(ctx, yAxisLabel, 0, 0, {
      size: 11,
      weight: 500,
      color: th.textSec,
      align: 'center',
    });
    ctx.restore();

    drawMathText(
      ctx,
      `${s.preset_label}  |  XRISM Resolve 5 eV FWHM  |  k_B T = ${s.kt_kev.toFixed(2)} keV  |  sigma_turb = ${Math.round(s.sigma_turb_kms)} km/s`,
      padL + 2,
      18,
      { size: 11.5, weight: 600, color: th.text, align: 'left' },
    );
  }

  // =========================================================================
  // Tab 2: 2D Thermal SZ Compton-y & Kinematic SZ ΔT_kSZ Sky Maps
  // =========================================================================
  private drawSzMap(canvas: HTMLCanvasElement, kind: 'tsz' | 'ksz'): void {
    const h = this.szData;
    const setup = setupHiDpiCanvas(canvas);
    if (!setup) return;
    const { ctx, w, h: ch } = setup;
    const th = getPlotTheme();

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, ch);
    if (!h || h.map_size === 0) return;

    const padL = 42;
    const padR = 64;
    const padT = 14;
    const padB = 34;
    const sizePx = Math.max(100, Math.min(w - padL - padR, ch - padT - padB));
    const mapX = Math.floor(padL + (w - padL - padR - sizePx) / 2);
    const mapY = Math.floor(padT + (ch - padT - padB - sizePx) / 2);

    const n = h.map_size;
    const off = document.createElement('canvas');
    off.width = n;
    off.height = n;
    const octx = off.getContext('2d');
    if (!octx) return;
    const img = octx.createImageData(n, n);

    const cvd = store.get().colorblindSafe;
    const tszStops = cvd ? CMAP_CIVIDIS : CMAP_INFERNO;
    const kszStops = th.isLight ? CMAP_KSZ_LIGHT : CMAP_KSZ_DARK;

    const logMin = Math.log10(Math.max(1e-7, h.y_min_pos));
    const logMax = Math.log10(Math.max(h.y_peak, 1e-6));
    const logSpan = Math.max(0.5, logMax - logMin);
    const kMax = Math.max(5.0, h.ksz_abs_max_uk);

    for (let py = 0; py < n; py++) {
      for (let px = 0; px < n; px++) {
        const srcIdx = (n - 1 - py) * n + px;
        let rgb: [number, number, number];
        if (kind === 'tsz') {
          const val = h.compton_y_map[srcIdx];
          const t = (Math.log10(Math.max(1e-8, val)) - logMin) / logSpan;
          rgb = sampleRgb(tszStops, t);
        } else {
          const val = h.ksz_dt_uk_map[srcIdx];
          const t = 0.5 + 0.5 * (val / kMax);
          rgb = sampleRgb(kszStops, t);
        }
        const di = (py * n + px) * 4;
        img.data[di] = rgb[0];
        img.data[di + 1] = rgb[1];
        img.data[di + 2] = rgb[2];
        img.data[di + 3] = 255;
      }
    }
    octx.putImageData(img, 0, 0);

    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(off, mapX, mapY, sizePx, sizePx);
    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(mapX, mapY, sizePx, sizePx);

    // R_500 dashed aperture ring
    const r500Px = (h.r500_kpc / h.half_extent_kpc) * (sizePx * 0.5);
    const cx = mapX + sizePx * 0.5;
    const cy = mapY + sizePx * 0.5;
    ctx.save();
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = kind === 'tsz' ? '#ffffff' : th.accent;
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.arc(cx, cy, r500Px, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    drawMathText(ctx, 'R_500', cx + r500Px * 0.68, cy - r500Px * 0.68, {
      size: 10.5,
      weight: 600,
      color: kind === 'tsz' ? '#ffffff' : th.text,
      align: 'left',
    });

    // Colorbar
    const cbX = mapX + sizePx + 12;
    const cbW = 12;
    for (let y = 0; y < sizePx; y++) {
      const t = 1 - y / Math.max(1, sizePx - 1);
      const [r, g, b] = sampleRgb(kind === 'tsz' ? tszStops : kszStops, t);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(cbX, mapY + y, cbW, 1.5);
    }
    ctx.strokeStyle = th.border;
    ctx.strokeRect(cbX, mapY, cbW, sizePx);

    ctx.fillStyle = th.textMuted;
    ctx.font = `10px ${UI_SANS}`;
    ctx.textAlign = 'left';
    if (kind === 'tsz') {
      ctx.fillText(logMax.toFixed(1), cbX + cbW + 5, mapY + 9);
      ctx.fillText(((logMin + logMax) * 0.5).toFixed(1), cbX + cbW + 5, mapY + sizePx / 2 + 3);
      ctx.fillText(logMin.toFixed(1), cbX + cbW + 5, mapY + sizePx);
    } else {
      ctx.fillText(`+${kMax.toFixed(0)}`, cbX + cbW + 5, mapY + 9);
      ctx.fillText('0 μK', cbX + cbW + 5, mapY + sizePx / 2 + 3);
      ctx.fillText(`−${kMax.toFixed(0)}`, cbX + cbW + 5, mapY + sizePx);
    }

    // Spatial extent axis label
    const extMpc = (h.half_extent_kpc / 1000).toFixed(2);
    drawMathText(
      ctx,
      `Projected X [−${extMpc} to +${extMpc} Mpc]`,
      cx,
      mapY + sizePx + 22,
      { size: 10.5, color: th.textSec, align: 'center' },
    );
  }

  private drawSzRadialCanvas(): void {
    const h = this.szData;
    const setup = setupHiDpiCanvas(this.szRadialCanvas);
    if (!setup) return;
    const { ctx, w, h: ch } = setup;
    const th = getPlotTheme();

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, ch);
    if (!h || h.radial_bins.length === 0) return;

    const padL = 62;
    const padR = 58;
    const padT = 16;
    const padB = 34;
    const plotW = Math.max(120, w - padL - padR);
    const plotH = Math.max(80, ch - padT - padB);

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(padL, padT, plotW, plotH);

    const bins = h.radial_bins;
    const rMin = Math.log10(Math.max(0.02, bins[0].r_over_r500));
    const rMax = Math.log10(Math.max(1.2, bins[bins.length - 1].r_over_r500));

    let yLogMin = -7.0;
    let yLogMax = -3.0;
    let kMax = 10.0;
    const yLogs = bins.map((b) => Math.log10(Math.max(1e-8, b.compton_y)));
    yLogMin = Math.floor(Math.min(...yLogs) * 2) / 2 - 0.3;
    yLogMax = Math.ceil(Math.max(...yLogs) * 2) / 2 + 0.3;
    kMax = Math.max(10.0, ...bins.map((b) => Math.abs(b.ksz_dt_uk))) * 1.15;

    const toX = (r5: number) => padL + ((Math.log10(Math.max(1e-3, r5)) - rMin) / (rMax - rMin)) * plotW;
    const toY = (yv: number) => padT + plotH - ((Math.log10(Math.max(1e-8, yv)) - yLogMin) / (yLogMax - yLogMin)) * plotH;
    const toYKsz = (kv: number) => padT + plotH - (Math.abs(kv) / kMax) * plotH;

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (const rt of [0.05, 0.1, 0.2, 0.5, 1.0]) {
      const x = toX(rt);
      if (x >= padL && x <= padL + plotW) {
        ctx.beginPath();
        ctx.moveTo(x, padT);
        ctx.lineTo(x, padT + plotH);
        ctx.stroke();
      }
    }

    // Analytical beta-model dashed curve & model profiles clipped to plot area
    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, plotW, plotH);
    ctx.clip();

    ctx.save();
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = th.textMuted;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    bins.forEach((b, i) => {
      const x = toX(b.r_over_r500);
      const y = toY(b.compton_y_beta_analytic);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.restore();

    // Compton-y profile
    ctx.strokeStyle = th.accent;
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    bins.forEach((b, i) => {
      const x = toX(b.r_over_r500);
      const y = toY(b.compton_y);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // |Delta T_kSZ| curve on right axis
    ctx.strokeStyle = th.cyan;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    bins.forEach((b, i) => {
      const x = toX(b.r_over_r500);
      const y = toYKsz(b.ksz_dt_uk);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.restore();

    ctx.strokeStyle = th.border;
    ctx.strokeRect(padL, padT, plotW, plotH);

    // Ticks
    ctx.fillStyle = th.textMuted;
    ctx.font = `10px ${UI_SANS}`;
    ctx.textAlign = 'center';
    for (const rt of [0.05, 0.1, 0.2, 0.5, 1.0]) {
      const x = toX(rt);
      if (x >= padL && x <= padL + plotW) {
        ctx.fillText(rt.toString(), x, padT + plotH + 13);
      }
    }
    drawMathText(ctx, `10^{${yLogMax.toFixed(1)}}`, padL - 6, padT + 10, {
      size: 10,
      color: th.accent,
      align: 'right',
    });
    drawMathText(ctx, `10^{${yLogMin.toFixed(1)}}`, padL - 6, padT + plotH, {
      size: 10,
      color: th.accent,
      align: 'right',
    });

    ctx.textAlign = 'left';
    ctx.fillStyle = th.cyan;
    ctx.fillText(`${kMax.toFixed(0)} μK`, padL + plotW + 6, padT + 10);
    ctx.fillText('0 μK', padL + plotW + 6, padT + plotH);

    drawMathText(ctx, 'Radius R / R_500', padL + plotW / 2, padT + plotH + 27, {
      size: 10.5,
      color: th.textSec,
      align: 'center',
    });

    // Inline legend
    drawMathText(ctx, '— Compton-y (Model)', padL + 10, padT + 14, {
      size: 10,
      weight: 600,
      color: th.accent,
      align: 'left',
    });
    drawMathText(ctx, '- - Analytical β-Model', padL + 148, padT + 14, {
      size: 10,
      color: th.textMuted,
      align: 'left',
    });
    drawMathText(ctx, '— |ΔT_kSZ| [μK]', padL + 290, padT + 14, {
      size: 10,
      weight: 600,
      color: th.cyan,
      align: 'left',
    });
  }

  // =========================================================================
  // Tab 3: Hydrostatic Mass Profile & Bias 1-b(r) + P_NT/P_tot(r)
  // =========================================================================
  private drawMassProfileCanvas(): void {
    const h = this.szData;
    const setup = setupHiDpiCanvas(this.massCanvas);
    if (!setup) return;
    const { ctx, w, h: ch } = setup;
    const th = getPlotTheme();

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, ch);
    if (!h || h.radial_bins.length === 0) return;

    const padL = 62;
    const padR = 20;
    const padT = 26;
    const padB = 42;
    const plotW = Math.max(120, w - padL - padR);
    const plotH = Math.max(120, ch - padT - padB);

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(padL, padT, plotW, plotH);

    const bins = h.radial_bins;
    const rMin = Math.log10(Math.max(0.02, bins[0].r_over_r500));
    const rMax = Math.log10(Math.max(1.3, bins[bins.length - 1].r_over_r500));
    const mLogs = bins.flatMap((b) => [
      Math.log10(Math.max(1e11, b.m_hse_msun)),
      Math.log10(Math.max(1e11, b.m_true_msun)),
    ]);
    const mMin = Math.floor(Math.min(...mLogs) * 2) / 2 - 0.2;
    const mMax = Math.ceil(Math.max(...mLogs) * 2) / 2 + 0.2;

    const toX = (r5: number) => padL + ((Math.log10(Math.max(1e-3, r5)) - rMin) / (rMax - rMin)) * plotW;
    const toY = (m: number) => padT + plotH - ((Math.log10(Math.max(1e11, m)) - mMin) / (mMax - mMin)) * plotH;

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (const rt of [0.05, 0.1, 0.2, 0.5, 1.0]) {
      const x = toX(rt);
      if (x >= padL && x <= padL + plotW) {
        ctx.beginPath();
        ctx.moveTo(x, padT);
        ctx.lineTo(x, padT + plotH);
        ctx.stroke();
      }
    }
    for (let lm = Math.ceil(mMin); lm <= Math.floor(mMax); lm++) {
      const y = toY(10 ** lm);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
    }

    // Shaded hydrostatic bias gap & mass profiles clipped to plot area
    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, plotW, plotH);
    ctx.clip();

    ctx.beginPath();
    bins.forEach((b, i) => {
      const x = toX(b.r_over_r500);
      const y = toY(b.m_true_msun);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    for (let i = bins.length - 1; i >= 0; i--) {
      ctx.lineTo(toX(bins[i].r_over_r500), toY(bins[i].m_hse_msun));
    }
    ctx.closePath();
    ctx.fillStyle = th.rose;
    ctx.globalAlpha = th.isLight ? 0.18 : 0.22;
    ctx.fill();
    ctx.globalAlpha = 1.0;

    // M_true(r)
    ctx.strokeStyle = th.cyan;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    bins.forEach((b, i) => {
      const x = toX(b.r_over_r500);
      const y = toY(b.m_true_msun);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // M_HSE(r)
    ctx.strokeStyle = th.accent;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    bins.forEach((b, i) => {
      const x = toX(b.r_over_r500);
      const y = toY(b.m_hse_msun);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.restore();

    // R_500 vertical reference
    const x500 = toX(1.0);
    ctx.save();
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = th.border;
    ctx.beginPath();
    ctx.moveTo(x500, padT);
    ctx.lineTo(x500, padT + plotH);
    ctx.stroke();
    ctx.restore();

    ctx.strokeStyle = th.border;
    ctx.strokeRect(padL, padT, plotW, plotH);

    // Ticks & Labels
    ctx.fillStyle = th.textMuted;
    ctx.font = `10.5px ${UI_SANS}`;
    ctx.textAlign = 'center';
    for (const rt of [0.05, 0.1, 0.2, 0.5, 1.0]) {
      const x = toX(rt);
      if (x >= padL && x <= padL + plotW) {
        ctx.fillText(rt.toString(), x, padT + plotH + 15);
      }
    }
    for (let lm = Math.ceil(mMin); lm <= Math.floor(mMax); lm++) {
      const y = toY(10 ** lm);
      drawMathText(ctx, `10^{${lm}}`, padL - 6, y + 4, {
        size: 10.5,
        color: th.textMuted,
        align: 'right',
      });
    }

    drawMathText(ctx, 'Radius r / R_500', padL + plotW / 2, padT + plotH + 33, {
      size: 11,
      color: th.textSec,
      align: 'center',
    });
    ctx.save();
    ctx.translate(14, padT + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Enclosed Mass M(<r) [M_sun]', 0, 0, {
      size: 11,
      color: th.textSec,
      align: 'center',
    });
    ctx.restore();

    // Legend
    drawMathText(ctx, '— M_true(r) (Thermal + Non-Thermal)', padL + 10, padT + 16, {
      size: 10.5,
      weight: 600,
      color: th.cyan,
      align: 'left',
    });
    drawMathText(ctx, '— M_HSE(r) (Hydrostatic Thermal Only)', padL + 10, padT + 32, {
      size: 10.5,
      weight: 600,
      color: th.accent,
      align: 'left',
    });
    drawMathText(ctx, `R_500 (${Math.round(h.r500_kpc)} kpc)`, x500 - 4, padT + plotH - 8, {
      size: 10,
      color: th.textMuted,
      align: 'right',
    });
  }

  private drawBiasProfileCanvas(): void {
    const h = this.szData;
    const setup = setupHiDpiCanvas(this.biasCanvas);
    if (!setup) return;
    const { ctx, w, h: ch } = setup;
    const th = getPlotTheme();

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, ch);
    if (!h || h.radial_bins.length === 0) return;

    const padL = 56;
    const padR = 20;
    const padT = 26;
    const padB = 42;
    const plotW = Math.max(120, w - padL - padR);
    const plotH = Math.max(120, ch - padT - padB);

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(padL, padT, plotW, plotH);

    const bins = h.radial_bins;
    const rMin = Math.log10(Math.max(0.02, bins[0].r_over_r500));
    const rMax = Math.log10(Math.max(1.3, bins[bins.length - 1].r_over_r500));
    const toX = (r5: number) => padL + ((Math.log10(Math.max(1e-3, r5)) - rMin) / (rMax - rMin)) * plotW;
    const toY = (v: number) => padT + plotH - Math.max(0, Math.min(1.05, v)) / 1.05 * plotH;

    // Literature bands: Planck CMB-SZ (0.62 +/- 0.03) & Weak Lensing WtG/CCCP (0.72 - 0.85)
    ctx.fillStyle = th.rose;
    ctx.globalAlpha = th.isLight ? 0.14 : 0.16;
    ctx.fillRect(padL, toY(0.65), plotW, toY(0.59) - toY(0.65));

    ctx.fillStyle = th.violet;
    ctx.globalAlpha = th.isLight ? 0.12 : 0.15;
    ctx.fillRect(padL, toY(0.85), plotW, toY(0.72) - toY(0.85));
    ctx.globalAlpha = 1.0;

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (const yv of [0.2, 0.4, 0.6, 0.8, 1.0]) {
      const y = toY(yv);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
    }
    for (const rt of [0.05, 0.1, 0.2, 0.5, 1.0]) {
      const x = toX(rt);
      if (x >= padL && x <= padL + plotW) {
        ctx.beginPath();
        ctx.moveTo(x, padT);
        ctx.lineTo(x, padT + plotH);
        ctx.stroke();
      }
    }

    // 1 - b(r) and P_NT / P_tot (r) curves clipped to plot area
    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, plotW, plotH);
    ctx.clip();

    ctx.strokeStyle = th.emerald;
    ctx.lineWidth = 2.3;
    ctx.beginPath();
    bins.forEach((b, i) => {
      const x = toX(b.r_over_r500);
      const y = toY(b.one_minus_b);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // P_NT / P_tot (r) curve
    ctx.strokeStyle = th.orange;
    ctx.lineWidth = 2.3;
    ctx.beginPath();
    bins.forEach((b, i) => {
      const x = toX(b.r_over_r500);
      const y = toY(b.p_nt_over_p_tot);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.restore();

    ctx.strokeStyle = th.border;
    ctx.strokeRect(padL, padT, plotW, plotH);

    // Band annotations
    drawMathText(ctx, 'Weak Lensing (WtG / CCCP)', padL + 8, toY(0.81), {
      size: 9.5,
      color: th.violet,
      align: 'left',
    });
    drawMathText(ctx, 'Planck CMB+SZ (0.62 ± 0.03)', padL + 8, toY(0.615), {
      size: 9.5,
      color: th.rose,
      align: 'left',
    });

    // Ticks
    ctx.fillStyle = th.textMuted;
    ctx.font = `10.5px ${UI_SANS}`;
    ctx.textAlign = 'center';
    for (const rt of [0.05, 0.1, 0.2, 0.5, 1.0]) {
      const x = toX(rt);
      if (x >= padL && x <= padL + plotW) {
        ctx.fillText(rt.toString(), x, padT + plotH + 15);
      }
    }
    ctx.textAlign = 'right';
    for (const yv of [0.0, 0.2, 0.4, 0.6, 0.8, 1.0]) {
      ctx.fillText(yv.toFixed(1), padL - 6, toY(yv) + 4);
    }

    drawMathText(ctx, 'Radius r / R_500', padL + plotW / 2, padT + plotH + 33, {
      size: 11,
      color: th.textSec,
      align: 'center',
    });
    ctx.save();
    ctx.translate(14, padT + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Fraction / Mass Ratio', 0, 0, {
      size: 11,
      color: th.textSec,
      align: 'center',
    });
    ctx.restore();

    drawMathText(ctx, '— 1 − b_HSE(r) = M_HSE / M_true', padL + plotW - 8, padT + 15, {
      size: 10.5,
      weight: 600,
      color: th.emerald,
      align: 'right',
    });
    drawMathText(ctx, '— P_NT / P_tot (r)', padL + plotW - 8, padT + 31, {
      size: 10.5,
      weight: 600,
      color: th.orange,
      align: 'right',
    });
  }

  // =========================================================================
  // Tab 4: Y500-M500 & Lx-Tx Cluster Scaling Relation Benchmarks
  // =========================================================================
  private drawYmScalingCanvas(): void {
    const bm = this.benchmarks;
    const h = this.szData;
    const setup = setupHiDpiCanvas(this.ymCanvas);
    if (!setup) return;
    const { ctx, w, h: ch } = setup;
    const th = getPlotTheme();

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, ch);
    if (!bm) return;

    const padL = 62;
    const padR = 18;
    const padT = 20;
    const padB = 38;
    const plotW = Math.max(120, w - padL - padR);
    const plotH = Math.max(110, ch - padT - padB);

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(padL, padT, plotW, plotH);

    // X: log10(M500 / 1e14 Msun) in [-0.15, 1.38] (0.7 to 24e14)
    // Y: log10(Y500 / 1e-5 Mpc^2) in [-0.6, 1.85]
    const xMin = -0.15;
    const xMax = 1.38;
    const yMin = -0.6;
    const yMax = 1.85;
    const toX = (m14: number) => padL + ((Math.log10(Math.max(0.1, m14)) - xMin) / (xMax - xMin)) * plotW;
    const toY = (y5: number) => padT + plotH - ((Math.log10(Math.max(0.05, y5)) - yMin) / (yMax - yMin)) * plotH;

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (const xt of [1, 2, 5, 10, 20]) {
      const x = toX(xt);
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + plotH);
      ctx.stroke();
    }
    for (const yt of [0.5, 1, 5, 10, 50]) {
      const y = toY(yt);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
    }

    // Planck self-similar band, survey points, and active model star clipped to plot area
    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, plotW, plotH);
    ctx.clip();

    const band = bm.ym_planck_band;
    if (band.length > 1) {
      ctx.beginPath();
      band.forEach((p, i) => {
        const x = toX(p.x);
        const y = toY(p.y_hi);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      for (let i = band.length - 1; i >= 0; i--) {
        ctx.lineTo(toX(band[i].x), toY(band[i].y_lo));
      }
      ctx.closePath();
      ctx.fillStyle = th.cyan;
      ctx.globalAlpha = th.isLight ? 0.14 : 0.18;
      ctx.fill();
      ctx.globalAlpha = 1.0;

      ctx.strokeStyle = th.cyan;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      band.forEach((p, i) => {
        const x = toX(p.x);
        const y = toY(p.y_median);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    }

    // Survey points
    const surveyColor = (survey: string): string => {
      if (survey.includes('XRISM') || survey.includes('Hitomi')) return th.emerald;
      if (survey.includes('Planck')) return th.cyan;
      if (survey.includes('ACT')) return th.violet;
      if (survey.includes('SPT')) return th.rose;
      return th.orange;
    };

    for (const pt of bm.scaling_points) {
      const x = toX(pt.m500_1e14_msun);
      const y = toY(pt.y500_1e5_mpc2);
      const yLo = toY(Math.max(0.05, pt.y500_1e5_mpc2 - pt.y500_err_1e5_mpc2));
      const yHi = toY(pt.y500_1e5_mpc2 + pt.y500_err_1e5_mpc2);
      const col = surveyColor(pt.survey);

      ctx.strokeStyle = col;
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(x, yLo);
      ctx.lineTo(x, yHi);
      ctx.stroke();

      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(x, y, 4.0, 0, Math.PI * 2);
      ctx.fill();
    }

    // Active model star
    if (h) {
      const mx = toX(h.m500_true_msun / 1e14);
      const my = toY(h.y500_mpc2 * 1e5);
      drawStar(ctx, mx, my, 8.5, th.accent, th.bg);
      drawMathText(ctx, 'Active Model', mx + 10, my + 4, {
        size: 10,
        weight: 600,
        color: th.accent,
      });
    }
    ctx.restore();

    ctx.strokeStyle = th.border;
    ctx.strokeRect(padL, padT, plotW, plotH);

    ctx.fillStyle = th.textMuted;
    ctx.font = `10px ${UI_SANS}`;
    ctx.textAlign = 'center';
    for (const xt of [1, 2, 5, 10, 20]) {
      ctx.fillText(String(xt), toX(xt), padT + plotH + 14);
    }
    ctx.textAlign = 'right';
    for (const yt of [0.5, 1, 5, 10, 50]) {
      ctx.fillText(String(yt), padL - 6, toY(yt) + 3);
    }

    drawMathText(ctx, 'M_500 [10^{14} M_sun]', padL + plotW / 2, padT + plotH + 31, {
      size: 10.5,
      color: th.textSec,
      align: 'center',
    });
    ctx.save();
    ctx.translate(14, padT + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Y_500 [10^{-5} Mpc^2]', 0, 0, {
      size: 10.5,
      color: th.textSec,
      align: 'center',
    });
    ctx.restore();

    drawMathText(ctx, 'Planck 2015 | ACT-DR5 | SPT-SZ | eROSITA | XRISM', padL + 8, padT + 14, {
      size: 9.8,
      color: th.textSec,
      align: 'left',
    });
  }

  private drawLxtScalingCanvas(): void {
    const bm = this.benchmarks;
    const h = this.szData;
    const setup = setupHiDpiCanvas(this.lxtCanvas);
    if (!setup) return;
    const { ctx, w, h: ch } = setup;
    const th = getPlotTheme();

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, ch);
    if (!bm) return;

    const padL = 62;
    const padR = 18;
    const padT = 20;
    const padB = 38;
    const plotW = Math.max(120, w - padL - padR);
    const plotH = Math.max(110, ch - padT - padB);

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(padL, padT, plotW, plotH);

    // X: log10(kT [keV]) in [0.15, 1.22] (~1.4 to 16.5 keV)
    // Y: log10(L_X / 1e44 erg/s) in [-0.7, 1.85]
    const xMin = 0.15;
    const xMax = 1.22;
    const yMin = -0.7;
    const yMax = 1.85;
    const toX = (kt: number) => padL + ((Math.log10(Math.max(0.5, kt)) - xMin) / (xMax - xMin)) * plotW;
    const toY = (lx44: number) => padT + plotH - ((Math.log10(Math.max(0.05, lx44)) - yMin) / (yMax - yMin)) * plotH;

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (const xt of [2, 3, 5, 8, 12]) {
      const x = toX(xt);
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + plotH);
      ctx.stroke();
    }
    for (const yt of [0.5, 1, 5, 10, 50]) {
      const y = toY(yt);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
    }

    // REXCESS band, survey points, and active model star clipped to plot area
    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, plotW, plotH);
    ctx.clip();

    const band = bm.lxt_rexcess_erosita_band;
    if (band.length > 1) {
      ctx.beginPath();
      band.forEach((p, i) => {
        const x = toX(p.x);
        const y = toY(p.y_hi);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      for (let i = band.length - 1; i >= 0; i--) {
        ctx.lineTo(toX(band[i].x), toY(band[i].y_lo));
      }
      ctx.closePath();
      ctx.fillStyle = th.orange;
      ctx.globalAlpha = th.isLight ? 0.14 : 0.18;
      ctx.fill();
      ctx.globalAlpha = 1.0;

      ctx.strokeStyle = th.orange;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      band.forEach((p, i) => {
        const x = toX(p.x);
        const y = toY(p.y_median);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    }

    const surveyColor = (survey: string): string => {
      if (survey.includes('XRISM') || survey.includes('Hitomi')) return th.emerald;
      if (survey.includes('eROSITA')) return th.orange;
      if (survey.includes('Planck')) return th.cyan;
      if (survey.includes('ACT')) return th.violet;
      return th.rose;
    };

    for (const pt of bm.scaling_points) {
      const x = toX(pt.kt_kev);
      const y = toY(pt.lx_1e44_erg_s);
      const yLo = toY(Math.max(0.05, pt.lx_1e44_erg_s - pt.lx_err_1e44_erg_s));
      const yHi = toY(pt.lx_1e44_erg_s + pt.lx_err_1e44_erg_s);
      const col = surveyColor(pt.survey);

      ctx.strokeStyle = col;
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(x, yLo);
      ctx.lineTo(x, yHi);
      ctx.stroke();

      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(x, y, 4.0, 0, Math.PI * 2);
      ctx.fill();
    }

    if (h) {
      const mx = toX(h.kt_kev);
      const my = toY(h.lx_erg_s / 1e44);
      drawStar(ctx, mx, my, 8.5, th.accent, th.bg);
      drawMathText(ctx, 'Active Model', mx + 10, my + 4, {
        size: 10,
        weight: 600,
        color: th.accent,
      });
    }
    ctx.restore();

    ctx.strokeStyle = th.border;
    ctx.strokeRect(padL, padT, plotW, plotH);

    ctx.fillStyle = th.textMuted;
    ctx.font = `10px ${UI_SANS}`;
    ctx.textAlign = 'center';
    for (const xt of [2, 3, 5, 8, 12]) {
      ctx.fillText(String(xt), toX(xt), padT + plotH + 14);
    }
    ctx.textAlign = 'right';
    for (const yt of [0.5, 1, 5, 10, 50]) {
      ctx.fillText(String(yt), padL - 6, toY(yt) + 3);
    }

    drawMathText(ctx, 'ICM Temperature k_B T [keV]', padL + plotW / 2, padT + plotH + 31, {
      size: 10.5,
      color: th.textSec,
      align: 'center',
    });
    ctx.save();
    ctx.translate(14, padT + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'L_X [10^{44} erg/s]', 0, 0, {
      size: 10.5,
      color: th.textSec,
      align: 'center',
    });
    ctx.restore();

    drawMathText(ctx, 'REXCESS (Pratt+09) | eROSITA eRASS1 | XRISM', padL + 8, padT + 14, {
      size: 9.8,
      color: th.textSec,
      align: 'left',
    });
  }

  destroy(): void {
    this._unbindRovingTablists();
    this.close({ silent: true });
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.unsubStore?.();
    this.unsubStore = null;
    this.el.remove();
  }
}

function drawStar(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  outerR: number,
  fill: string,
  stroke: string,
): void {
  const innerR = outerR * 0.45;
  ctx.save();
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const r = i % 2 === 0 ? outerR : innerR;
    const ang = -Math.PI / 2 + (i * Math.PI) / 5;
    const x = cx + r * Math.cos(ang);
    const y = cy + r * Math.sin(ang);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = stroke;
  ctx.lineWidth = 1.4;
  ctx.stroke();
  ctx.restore();
}
