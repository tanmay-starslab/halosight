import '../styles/pdr-astrochem-modal.css';
import { API_BASE } from '../api/client';
import { store } from '../state/store';
import { escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { downloadTextFile as triggerDownload } from '../lib/exportUtils';
import { UI_SANS, UI_MONO } from '../utils/typography';
import { getPlotTheme, type PlotTheme } from '../utils/plotTheme';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
export type PdrTabId = 'depth' | 'sled' | 'diagnostics' | 'benchmarks';
export type PdrPresetId =
  | 'orion_bar_pdr'
  | 'milky_way_gmc'
  | 'm82_starburst'
  | 'arp220_ulirg'
  | 'low_z_dwarf_lmc';

interface PdrPresetSpec {
  id: PdrPresetId;
  name: string;
  short_label: string;
  regime: string;
  log10_nh_cm3: number;
  log10_g0: number;
  metallicity_zsun: number;
  log10_zeta_cr_s_inv: number;
  xray_flux_cgs: number;
  delta_v_kms: number;
  redshift: number;
  observatories: string;
  reference: string;
  notes: string;
}

interface PdrDepthSlab {
  av_mag: number;
  nh_col_cm2: number;
  nh2_col_cm2: number;
  nco_col_cm2: number;
  x_hi: number;
  f_h2: number;
  f_cplus: number;
  f_c0: number;
  f_co: number;
  f_o0: number;
  f_h2o_oh: number;
  x_e: number;
  is_co_dark: boolean;
  t_gas_k: number;
  t_dust_k: number;
  gamma_pe_cgs: number;
  gamma_cr_cgs: number;
  gamma_xray_cgs: number;
  lambda_tot_cgs: number;
  cool_cii_cgs: number;
  cool_oi_cgs: number;
  cool_ci_cgs: number;
  cool_co_cgs: number;
}

interface CoSledTransition {
  j_upper: number;
  label: string;
  freq_ghz: number;
  e_upper_k: number;
  einstein_a_s_inv: number;
  tau: number;
  beta_esc: number;
  t_ex_k: number;
  t_r_k: number;
  intensity_w_m2_sr: number;
  flux_norm_to_10: number;
  flux_norm_to_peak: number;
}

interface CoSledTemplate {
  id: string;
  label: string;
  j_peak: number;
  norm_flux_to_peak: number[];
  norm_flux_to_10: number[];
}

interface PdrObsBenchmarkPoint {
  name: string;
  category: string;
  log10_g0_over_n: number;
  log10_cii_over_fir: number;
  oi63_over_cii158: number;
  hcn_over_co: number;
  hcop_over_hcn: number;
  alpha_co: number;
  reference: string;
}

interface PdrBenchmarkRow {
  preset_id: PdrPresetId;
  name: string;
  regime: string;
  log10_nh_cm3: number;
  log10_g0: number;
  metallicity_zsun: number;
  xray_flux_cgs: number;
  av_h2_mag: number;
  av_co_mag: number;
  co_dark_h2_fraction: number;
  alpha_co: number;
  co_j_peak: number;
  t_gas_surface_k: number;
  t_gas_av10_k: number;
  log10_cii_over_fir: number;
  oi63_over_cii158: number;
  hcn_over_co: number;
  hcop_over_hcn: number;
  reference: string;
}

interface PdrBibtexRef {
  key: string;
  citation: string;
  bibtex: string;
}

interface PdrBenchmarksBundle {
  presets: PdrPresetSpec[];
  obs_benchmarks: PdrObsBenchmarkPoint[];
  sled_templates: CoSledTemplate[];
  bibtex_refs: PdrBibtexRef[];
}

interface PdrAstrochemResult {
  preset_id: PdrPresetId;
  preset_name: string;
  regime_classification: string;
  log10_nh_cm3: number;
  log10_g0: number;
  metallicity_zsun: number;
  log10_zeta_cr_s_inv: number;
  xray_flux_cgs: number;
  delta_v_kms: number;
  redshift: number;
  t_cmb_k: number;
  log10_g0_over_n: number;
  av_h2_transition_mag: number;
  av_co_transition_mag: number;
  av_co_dark_width_mag: number;
  co_dark_h2_fraction: number;
  alpha_co: number;
  x_co_1e20: number;
  t_gas_surface_k: number;
  t_gas_av10_k: number;
  t_dust_surface_k: number;
  t_mol_lvg_k: number;
  n_h2_lvg_cm3: number;
  co_j_peak: number;
  cii_over_fir: number;
  log10_cii_over_fir: number;
  oi63_over_cii158: number;
  oi145_over_oi63: number;
  ci609_over_co10: number;
  hcn_over_co: number;
  hcop_over_hcn: number;
  co76_over_co10: number;
  slabs: PdrDepthSlab[];
  co_sled: CoSledTransition[];
  sled_templates: CoSledTemplate[];
  obs_benchmarks: PdrObsBenchmarkPoint[];
  benchmark_scorecard: PdrBenchmarkRow[];
  elapsed_ms: number;
}

export interface PdrAstrochemModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}
function prepCanvas(
  canvas: HTMLCanvasElement,
): { ctx: CanvasRenderingContext2D; w: number; h: number } | null {
  const rect = canvas.getBoundingClientRect();
  if (rect.width < 12 || rect.height < 12) return null;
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

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function drawLegendBox(
  ctx: CanvasRenderingContext2D,
  th: PlotTheme,
  x: number,
  y: number,
  items: { label: string; color: string; dashed?: boolean; marker?: 'circle' | 'star' | 'box' }[],
): void {
  ctx.save();
  ctx.font = `500 10.5px ${UI_SANS}`;
  const lineH = 16;
  const padX = 8;
  const padY = 6;
  let maxTextW = 0;
  for (const it of items) {
    maxTextW = Math.max(maxTextW, ctx.measureText(it.label).width);
  }
  const boxW = padX * 2 + 22 + maxTextW;
  const boxH = padY * 2 + items.length * lineH;

  ctx.fillStyle = th.isLight ? 'rgba(255, 255, 255, 0.92)' : 'rgba(16, 18, 22, 0.88)';
  ctx.strokeStyle = th.border;
  ctx.lineWidth = 1;
  drawRoundedRect(ctx, x, y, boxW, boxH, 6);
  ctx.fill();
  ctx.stroke();

  items.forEach((it, idx) => {
    const cy = y + padY + idx * lineH + lineH * 0.5;
    ctx.strokeStyle = it.color;
    ctx.fillStyle = it.color;
    if (it.marker === 'star') {
      drawStar(ctx, x + padX + 7, cy, 5, 5, 2.3);
      ctx.fill();
    } else if (it.marker === 'circle') {
      ctx.beginPath();
      ctx.arc(x + padX + 7, cy, 3.4, 0, Math.PI * 2);
      ctx.fill();
    } else if (it.marker === 'box') {
      ctx.globalAlpha = 0.28;
      ctx.fillRect(x + padX + 1, cy - 4, 13, 8);
      ctx.globalAlpha = 1;
      ctx.lineWidth = 1;
      ctx.strokeRect(x + padX + 1, cy - 4, 13, 8);
    } else {
      ctx.lineWidth = 2;
      ctx.setLineDash(it.dashed ? [4, 3] : []);
      ctx.beginPath();
      ctx.moveTo(x + padX, cy);
      ctx.lineTo(x + padX + 15, cy);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.fillStyle = th.text;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(it.label, x + padX + 20, cy);
  });
  ctx.restore();
}

function drawStar(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  spikes: number,
  outerR: number,
  innerR: number,
): void {
  let rot = (Math.PI / 2) * 3;
  const step = Math.PI / spikes;
  ctx.beginPath();
  ctx.moveTo(cx, cy - outerR);
  for (let i = 0; i < spikes; i++) {
    ctx.lineTo(cx + Math.cos(rot) * outerR, cy + Math.sin(rot) * outerR);
    rot += step;
    ctx.lineTo(cx + Math.cos(rot) * innerR, cy + Math.sin(rot) * innerR);
    rot += step;
  }
  ctx.closePath();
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

const PRESET_DEFAULTS: Record<
  PdrPresetId,
  {
    log10_nh_cm3: number;
    log10_g0: number;
    metallicity_zsun: number;
    log10_zeta_cr_s_inv: number;
    xray_flux_cgs: number;
    delta_v_kms: number;
    redshift: number;
  }
> = {
  orion_bar_pdr: {
    log10_nh_cm3: 4.7,
    log10_g0: 4.5,
    metallicity_zsun: 1.0,
    log10_zeta_cr_s_inv: -16.5,
    xray_flux_cgs: 0.0,
    delta_v_kms: 2.5,
    redshift: 0.0,
  },
  milky_way_gmc: {
    log10_nh_cm3: 2.8,
    log10_g0: 0.7,
    metallicity_zsun: 1.0,
    log10_zeta_cr_s_inv: -16.5,
    xray_flux_cgs: 0.0,
    delta_v_kms: 3.0,
    redshift: 0.0,
  },
  m82_starburst: {
    log10_nh_cm3: 4.0,
    log10_g0: 3.5,
    metallicity_zsun: 1.2,
    log10_zeta_cr_s_inv: -14.5,
    xray_flux_cgs: 0.5,
    delta_v_kms: 12.0,
    redshift: 0.0007,
  },
  arp220_ulirg: {
    log10_nh_cm3: 5.2,
    log10_g0: 4.8,
    metallicity_zsun: 1.5,
    log10_zeta_cr_s_inv: -14.0,
    xray_flux_cgs: 25.0,
    delta_v_kms: 25.0,
    redshift: 0.0181,
  },
  low_z_dwarf_lmc: {
    log10_nh_cm3: 3.0,
    log10_g0: 2.0,
    metallicity_zsun: 0.2,
    log10_zeta_cr_s_inv: -16.0,
    xray_flux_cgs: 0.0,
    delta_v_kms: 3.5,
    redshift: 0.0,
  },
};

export class PdrAstrochemModal {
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
  private activeTab: PdrTabId = 'depth';

  private preset: PdrPresetId = 'orion_bar_pdr';
  private log10Nh = 4.7;
  private log10G0 = 4.5;
  private metallicity = 1.0;
  private log10ZetaCr = -16.5;
  private xrayFlux = 0.0;
  private deltaV = 2.5;
  private redshift = 0.0;

  private showCoDarkShade = true;
  private showOxygenTrace = true;
  private sledNormMode: 'peak' | 'co10' = 'peak';
  private showObsOverlay = true;

  private data: PdrAstrochemResult | null = null;
  private benchmarks: PdrBenchmarksBundle | null = null;
  private fetchTimer: number | null = null;
  private reqSeq = 0;

  private statusEl!: HTMLElement;
  private presetSelect!: HTMLSelectElement;
  private sledNormSelect!: HTMLSelectElement;
  private kpiStripEl!: HTMLElement;

  private chemCanvas!: HTMLCanvasElement;
  private thermalCanvas!: HTMLCanvasElement;
  private sledCanvas!: HTMLCanvasElement;
  private texCanvas!: HTMLCanvasElement;
  private ciiCanvas!: HTMLCanvasElement;
  private pdrXdrCanvas!: HTMLCanvasElement;

  private benchBodyEl!: HTMLElement;
  private budgetCardEl!: HTMLElement;
  private refsCardEl!: HTMLElement;

  private resizeObserver: ResizeObserver | null = null;
  private abortCtrl: AbortController | null = null;
  private benchAbortCtrl: AbortController | null = null;
  private unsubStore: (() => void) | null = null;

  constructor(private opts: PdrAstrochemModalOptions = {}) {
    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop pdr-backdrop';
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
      <div class="pdr-card" role="dialog" aria-modal="true" aria-label="PDR and XDR Astrochemistry and Non-LTE CO SLED Lab">
        <div class="pdr-header">
          <div class="pdr-header-left">
            <span class="pdr-header-icon">${iconSvg('jwst-prism', 14)}</span>
            <h2 class="pdr-title">PDR / XDR Astrochemistry &amp; Non-LTE CO SLED Lab</h2>
            <span class="pdr-status mono" data-slot="status" role="status" aria-live="polite">Ready</span>
          </div>
          <div class="pdr-header-controls">
            <div class="pdr-select-wrap">
              <label class="pdr-ctrl-label" for="pdr-preset-select">Environment</label>
              <select id="pdr-preset-select" class="pdr-select" data-slot="preset-select" data-cursor="pointer">
                <option value="orion_bar_pdr">Orion Bar PDR (JWST ERS / Herschel)</option>
                <option value="milky_way_gmc">Milky Way Quiescent GMC</option>
                <option value="m82_starburst">M82 Nuclear Starburst</option>
                <option value="arp220_ulirg">Arp 220 ULIRG / XDR Core</option>
                <option value="low_z_dwarf_lmc">Low-Metallicity Dwarf (LMC / SMC 0.2 Z&#9737;)</option>
              </select>
            </div>
            <button class="pdr-btn" type="button" data-action="export-csv" data-cursor="pointer" data-tooltip="Download depth stratification and non-LTE CO SLED as RFC-4180 CSV">CSV</button>
            <button class="pdr-btn" type="button" data-action="export-latex" data-cursor="pointer" data-tooltip="Download ApJ deluxetable* LaTeX astrochemical scorecard">ApJ LaTeX</button>
            <button class="pdr-btn" type="button" data-action="export-bibtex" data-cursor="pointer" data-tooltip="Download ADS BibTeX references">BibTeX</button>
            <button class="pdr-btn" type="button" data-action="reset" data-cursor="pointer" data-tooltip="Reset sliders to active environment preset">Reset</button>
            <button class="pdr-close-btn" type="button" data-action="close" data-cursor="pointer" aria-label="Close Lab">
              ${iconSvg('close', 14)}
            </button>
          </div>
        </div>

        <div class="pdr-tabs" role="tablist" aria-label="PDR and XDR Astrochemistry Views">
          <button class="pdr-tab-btn active" type="button" role="tab" tabindex="0" aria-selected="true" data-tab="depth" data-cursor="pointer">
            1. PDR / XDR Chemical &amp; Thermal Depth
          </button>
          <button class="pdr-tab-btn" type="button" role="tab" tabindex="-1" aria-selected="false" data-tab="sled" data-cursor="pointer">
            2. Non-LTE LVG CO SLED (J=1-0 to 10-9)
          </button>
          <button class="pdr-tab-btn" type="button" role="tab" tabindex="-1" aria-selected="false" data-tab="diagnostics" data-cursor="pointer">
            3. ALMA / Herschel Diagnostic Planes
          </button>
          <button class="pdr-tab-btn" type="button" role="tab" tabindex="-1" aria-selected="false" data-tab="benchmarks" data-cursor="pointer">
            <span>4. Astrochemical Benchmarks &amp; &#945;<sub>CO</sub> Budget</span>
          </button>
        </div>

        <div class="pdr-body">
          <aside class="pdr-sidebar">
            <div class="pdr-section-head">Cloud Density &amp; Radiation Field</div>

            <div class="pdr-slider-row">
              <div class="pdr-slider-head">
                <span>Gas Density log<sub>10</sub> n<sub>H</sub></span>
                <span class="mono" data-val="logNh">10<sup>4.70</sup> cm<sup>-3</sup></span>
              </div>
              <input type="range" min="1.0" max="7.0" step="0.05" value="4.7" data-param="logNh" data-cursor="pointer" aria-label="Log10 Gas Hydrogen Density" />
            </div>

            <div class="pdr-slider-row">
              <div class="pdr-slider-head">
                <span>Habing FUV log<sub>10</sub> G<sub>0</sub></span>
                <span class="mono" data-val="logG0">4.50</span>
              </div>
              <input type="range" min="0.0" max="6.0" step="0.05" value="4.5" data-param="logG0" data-cursor="pointer" aria-label="Log10 Habing FUV Field" />
            </div>

            <div class="pdr-slider-row">
              <div class="pdr-slider-head">
                <span>Metallicity Z / Z<sub>&#9737;</sub></span>
                <span class="mono" data-val="metallicity">1.00 Z<sub>&#9737;</sub></span>
              </div>
              <input type="range" min="0.05" max="3.0" step="0.05" value="1.0" data-param="metallicity" data-cursor="pointer" aria-label="Gas Metallicity Relative to Solar" />
            </div>

            <div class="pdr-section-head">Cosmic Rays, X-Rays (XDR) &amp; Turbulence</div>

            <div class="pdr-slider-row">
              <div class="pdr-slider-head">
                <span>Cosmic Rays log<sub>10</sub> &#950;<sub>CR</sub></span>
                <span class="mono" data-val="logZeta">10<sup>-16.50</sup> s<sup>-1</sup></span>
              </div>
              <input type="range" min="-17.5" max="-13.0" step="0.1" value="-16.5" data-param="logZeta" data-cursor="pointer" aria-label="Log10 Cosmic Ray Ionization Rate" />
            </div>

            <div class="pdr-slider-row">
              <div class="pdr-slider-head">
                <span>Incident X-Ray Flux F<sub>X</sub></span>
                <span class="mono" data-val="xrayFlux">0.0 erg s<sup>-1</sup> cm<sup>-2</sup></span>
              </div>
              <input type="range" min="0.0" max="100.0" step="0.5" value="0.0" data-param="xrayFlux" data-cursor="pointer" aria-label="Incident X-Ray Flux" />
            </div>

            <div class="pdr-slider-row">
              <div class="pdr-slider-head">
                <span>Microturbulence &#916;v</span>
                <span class="mono" data-val="deltaV">2.5 km s<sup>-1</sup></span>
              </div>
              <input type="range" min="0.5" max="40.0" step="0.5" value="2.5" data-param="deltaV" data-cursor="pointer" aria-label="Microturbulent Line Width" />
            </div>

            <div class="pdr-slider-row">
              <div class="pdr-slider-head">
                <span>Redshift z (T<sub>CMB</sub> floor)</span>
                <span class="mono" data-val="redshift">0.00</span>
              </div>
              <input type="range" min="0.0" max="6.0" step="0.1" value="0.0" data-param="redshift" data-cursor="pointer" aria-label="Cosmological Redshift" />
            </div>

            <div class="pdr-section-head">Display &amp; SLED Options</div>

            <div class="pdr-field-row">
              <label class="pdr-field-label" for="pdr-sled-norm">CO SLED Normalization</label>
              <select id="pdr-sled-norm" class="pdr-select pdr-select-full" data-slot="sled-norm" data-cursor="pointer">
                <option value="peak">Normalized to SLED Peak (I / Imax)</option>
                <option value="co10">Normalized to CO(1-0) (I / I1-0)</option>
              </select>
            </div>

            <div class="pdr-toggles">
              <label class="pdr-check" data-cursor="pointer">
                <input type="checkbox" checked data-toggle="coDarkShade" />
                <span>Shade CO-Dark H<sub>2</sub> Zone</span>
              </label>
              <label class="pdr-check" data-cursor="pointer">
                <input type="checkbox" checked data-toggle="oxygenTrace" />
                <span>Overlay O<sup>0</sup> &amp; H<sub>2</sub>O/OH</span>
              </label>
              <label class="pdr-check" data-cursor="pointer">
                <input type="checkbox" checked data-toggle="obsOverlay" />
                <span>ALMA / Herschel Galaxy Benchmarks</span>
              </label>
            </div>

            <div class="pdr-physics-box">
              <div class="pdr-physics-title">Astrochemistry &amp; LVG Engine</div>
              <div class="pdr-physics-line">Draine &amp; Bertoldi (1996) H<sub>2</sub> self-shielding</div>
              <div class="pdr-physics-line">Bakes &amp; Tielens (1994) PE + XDR Coulomb heating</div>
              <div class="pdr-physics-line">11-level RADEX-style LVG CO (J = 0 to 10)</div>
            </div>
          </aside>

          <main class="pdr-main">
            <div class="pdr-kpi-strip" data-slot="kpi-strip"></div>

            <!-- Tab 1: PDR / XDR Chemical & Thermal Depth -->
            <section class="pdr-panel active" data-panel="depth">
              <div class="pdr-grid-2">
                <div class="pdr-canvas-card">
                  <div class="pdr-card-head">
                    <span class="pdr-card-title">Chemical Stratification vs. A<sub>V</sub> (H I, H<sub>2</sub>, C<sup>+</sup>, C<sup>0</sup>, CO)</span>
                    <span class="pdr-badge mono" data-badge="co-dark-badge">CO-Dark Zone</span>
                  </div>
                  <div class="pdr-canvas-wrap pdr-tall-wrap">
                    <canvas role="img" class="pdr-canvas" data-canvas="chem" data-cursor="crosshair" aria-label="Pdr Astrochem chem plot"></canvas>
                  </div>
                </div>
                <div class="pdr-canvas-card">
                  <div class="pdr-card-head">
                    <span class="pdr-card-title">Thermal Balance T<sub>gas</sub> vs. T<sub>dust</sub> &amp; Heating Channels</span>
                    <span class="pdr-badge mono" data-badge="thermal-badge">PDR Thermal Balance</span>
                  </div>
                  <div class="pdr-canvas-wrap pdr-tall-wrap">
                    <canvas role="img" class="pdr-canvas" data-canvas="thermal" data-cursor="crosshair" aria-label="Pdr Astrochem thermal plot"></canvas>
                  </div>
                </div>
              </div>
            </section>

            <!-- Tab 2: Non-LTE LVG CO SLED -->
            <section class="pdr-panel" data-panel="sled">
              <div class="pdr-grid-2">
                <div class="pdr-canvas-card">
                  <div class="pdr-card-head">
                    <span class="pdr-card-title">Non-LTE LVG CO SLED (J = 1-0 to 10-9) vs. Templates</span>
                    <span class="pdr-badge mono" data-badge="sled-badge">Jpeak</span>
                  </div>
                  <div class="pdr-canvas-wrap pdr-tall-wrap">
                    <canvas role="img" class="pdr-canvas" data-canvas="sled" data-cursor="crosshair" aria-label="Pdr Astrochem sled plot"></canvas>
                  </div>
                </div>
                <div class="pdr-canvas-card">
                  <div class="pdr-card-head">
                    <span class="pdr-card-title">Excitation T<sub>ex</sub>(J), T<sub>R</sub>(J) &amp; Optical Depth &#964;<sub>J</sub></span>
                    <span class="pdr-badge mono" data-badge="tex-badge">RADEX LVG</span>
                  </div>
                  <div class="pdr-canvas-wrap pdr-tall-wrap">
                    <canvas role="img" class="pdr-canvas" data-canvas="tex" data-cursor="crosshair" aria-label="Pdr Astrochem tex plot"></canvas>
                  </div>
                </div>
              </div>
            </section>

            <!-- Tab 3: ALMA / Herschel Diagnostic Planes -->
            <section class="pdr-panel" data-panel="diagnostics">
              <div class="pdr-grid-2">
                <div class="pdr-canvas-card">
                  <div class="pdr-card-head">
                    <span class="pdr-card-title">[C II] 158 &#956;m / FIR Deficit vs. log<sub>10</sub>(G<sub>0</sub> / n<sub>H</sub>)</span>
                    <span class="pdr-badge mono" data-badge="cii-badge">[C II] Deficit</span>
                  </div>
                  <div class="pdr-canvas-wrap pdr-tall-wrap">
                    <canvas role="img" class="pdr-canvas" data-canvas="cii" data-cursor="crosshair" aria-label="Pdr Astrochem cii plot"></canvas>
                  </div>
                </div>
                <div class="pdr-canvas-card">
                  <div class="pdr-card-head">
                    <span class="pdr-card-title">[O I] 63 / [C II] 158 vs. HCN / CO (PDR / XDR)</span>
                    <span class="pdr-badge mono" data-badge="xdr-badge">PDR / XDR Separator</span>
                  </div>
                  <div class="pdr-canvas-wrap pdr-tall-wrap">
                    <canvas role="img" class="pdr-canvas" data-canvas="pdrxdr" data-cursor="crosshair" aria-label="Pdr Astrochem pdrxdr plot"></canvas>
                  </div>
                </div>
              </div>
            </section>

            <!-- Tab 4: Astrochemical Benchmarks & alpha_CO Budget -->
            <section class="pdr-panel" data-panel="benchmarks">
              <div class="pdr-table-card">
                <div class="pdr-card-head">
                  <span class="pdr-card-title">5 Curated ALMA / Herschel / JWST Astrochemical Environments (Click Row to Load)</span>
                  <span class="pdr-badge mono">Live Rust PDR/XDR + LVG Engine</span>
                </div>
                <div class="pdr-table-scroll">
                  <table class="pdr-table">
                    <thead>
                      <tr>
                        <th>Environment</th>
                        <th>Regime</th>
                        <th>log n<sub>H</sub></th>
                        <th>log G<sub>0</sub></th>
                        <th>Z / Z<sub>&#9737;</sub></th>
                        <th>F<sub>X</sub></th>
                        <th>A<sub>V</sub>(H<sub>2</sub>)</th>
                        <th>A<sub>V</sub>(CO)</th>
                        <th>CO-Dark H<sub>2</sub></th>
                        <th>&#945;<sub>CO</sub></th>
                        <th>J<sub>peak</sub></th>
                        <th>T(A<sub>V</sub>=10)</th>
                        <th>log([C II]/FIR)</th>
                        <th>HCN/CO</th>
                      </tr>
                    </thead>
                    <tbody data-slot="bench-body"></tbody>
                  </table>
                </div>
              </div>

              <div class="pdr-grid-2">
                <div class="pdr-diag-card" data-slot="budget-card"></div>
                <div class="pdr-diag-card" data-slot="refs-card"></div>
              </div>
            </section>
          </main>
        </div>
      </div>
    `;

    this.statusEl = this.el.querySelector('[data-slot="status"]') as HTMLElement;
    this.presetSelect = this.el.querySelector('[data-slot="preset-select"]') as HTMLSelectElement;
    this.sledNormSelect = this.el.querySelector('[data-slot="sled-norm"]') as HTMLSelectElement;
    this.kpiStripEl = this.el.querySelector('[data-slot="kpi-strip"]') as HTMLElement;

    this.chemCanvas = this.el.querySelector('[data-canvas="chem"]') as HTMLCanvasElement;
    this.thermalCanvas = this.el.querySelector('[data-canvas="thermal"]') as HTMLCanvasElement;
    this.sledCanvas = this.el.querySelector('[data-canvas="sled"]') as HTMLCanvasElement;
    this.texCanvas = this.el.querySelector('[data-canvas="tex"]') as HTMLCanvasElement;
    this.ciiCanvas = this.el.querySelector('[data-canvas="cii"]') as HTMLCanvasElement;
    this.pdrXdrCanvas = this.el.querySelector('[data-canvas="pdrxdr"]') as HTMLCanvasElement;

    this.benchBodyEl = this.el.querySelector('[data-slot="bench-body"]') as HTMLElement;
    this.budgetCardEl = this.el.querySelector('[data-slot="budget-card"]') as HTMLElement;
    this.refsCardEl = this.el.querySelector('[data-slot="refs-card"]') as HTMLElement;
  }

  private bindEvents(): void {
    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) {
        this.close();
      }
    });

    this.el.querySelector('[data-action="close"]')?.addEventListener('click', () => this.close());
    this.el.querySelector('[data-action="reset"]')?.addEventListener('click', () => {
      this.applyPresetDefaults(this.preset);
      this.scheduleFetch(0);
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

    this.presetSelect.addEventListener('change', () => {
      const next = this.presetSelect.value as PdrPresetId;
      if (next in PRESET_DEFAULTS) {
        this.preset = next;
        this.applyPresetDefaults(next);
        this.scheduleFetch(0);
      }
    });

    this.sledNormSelect.addEventListener('change', () => {
      this.sledNormMode = this.sledNormSelect.value === 'co10' ? 'co10' : 'peak';
      this.renderActiveTabVisuals();
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.tab as PdrTabId;
        this.setActiveTab(tab);
      });
    });

    this.el.querySelectorAll<HTMLInputElement>('input[data-param]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const key = inp.dataset.param;
        const val = parseFloat(inp.value);
        if (!Number.isFinite(val)) return;
        switch (key) {
          case 'logNh':
            this.log10Nh = val;
            break;
          case 'logG0':
            this.log10G0 = val;
            break;
          case 'metallicity':
            this.metallicity = val;
            break;
          case 'logZeta':
            this.log10ZetaCr = val;
            break;
          case 'xrayFlux':
            this.xrayFlux = val;
            break;
          case 'deltaV':
            this.deltaV = val;
            break;
          case 'redshift':
            this.redshift = val;
            break;
        }
        this.syncSliderReadouts();
        this.scheduleFetch(90);
      });
    });

    this.el.querySelectorAll<HTMLInputElement>('input[data-toggle]').forEach((chk) => {
      chk.addEventListener('change', () => {
        const key = chk.dataset.toggle;
        if (key === 'coDarkShade') this.showCoDarkShade = chk.checked;
        if (key === 'oxygenTrace') this.showOxygenTrace = chk.checked;
        if (key === 'obsOverlay') this.showObsOverlay = chk.checked;
        this.renderActiveTabVisuals();
      });
    });

    const activateBenchRow = (target: EventTarget | null) => {
      const tr = (target as HTMLElement | null)?.closest('tr[data-preset-id]') as HTMLElement | null;
      if (!tr) return;
      const pid = tr.dataset.presetId as PdrPresetId;
      if (pid in PRESET_DEFAULTS) {
        this.preset = pid;
        this.presetSelect.value = pid;
        this.applyPresetDefaults(pid);
        this.scheduleFetch(0);
      }
    };
    this.benchBodyEl.addEventListener('click', (e) => {
      activateBenchRow(e.target);
    });
    this.benchBodyEl.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === ' ') {
        const tr = (e.target as HTMLElement | null)?.closest('tr[data-preset-id]');
        if (!tr) return;
        e.preventDefault();
        activateBenchRow(tr);
      }
    });

    this.syncSliderReadouts();
  }

  private setActiveTab(tab: PdrTabId): void {
    if (this.activeTab === tab) return;
    this.activeTab = tab;
    uisfx.play('click');
    syncRovingTablistState(Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-tab]')), (b) => b.dataset.tab === tab);
    this.el.querySelectorAll<HTMLElement>('[data-panel]').forEach((p) => {
      p.classList.toggle('active', p.dataset.panel === tab);
    });
    requestAnimationFrame(() => this.renderActiveTabVisuals());
  }

  private applyPresetDefaults(preset: PdrPresetId): void {
    const d = PRESET_DEFAULTS[preset];
    this.log10Nh = d.log10_nh_cm3;
    this.log10G0 = d.log10_g0;
    this.metallicity = d.metallicity_zsun;
    this.log10ZetaCr = d.log10_zeta_cr_s_inv;
    this.xrayFlux = d.xray_flux_cgs;
    this.deltaV = d.delta_v_kms;
    this.redshift = d.redshift;
    this.syncSliderInputs();
    this.syncSliderReadouts();
  }

  private syncSliderInputs(): void {
    const set = (param: string, value: number) => {
      const el = this.el.querySelector<HTMLInputElement>(`input[data-param="${param}"]`);
      if (el) el.value = String(value);
    };
    set('logNh', this.log10Nh);
    set('logG0', this.log10G0);
    set('metallicity', this.metallicity);
    set('logZeta', this.log10ZetaCr);
    set('xrayFlux', this.xrayFlux);
    set('deltaV', this.deltaV);
    set('redshift', this.redshift);
  }

  private syncSliderReadouts(): void {
    const setHtml = (valKey: string, html: string) => {
      const el = this.el.querySelector<HTMLElement>(`[data-val="${valKey}"]`);
      if (el) el.innerHTML = html;
    };
    setHtml('logNh', `10<sup>${this.log10Nh.toFixed(2)}</sup> cm<sup>-3</sup>`);
    setHtml('logG0', `${this.log10G0.toFixed(2)}`);
    setHtml('metallicity', `${this.metallicity.toFixed(2)} Z<sub>&#9737;</sub>`);
    setHtml('logZeta', `10<sup>${this.log10ZetaCr.toFixed(2)}</sup> s<sup>-1</sup>`);
    setHtml('xrayFlux', `${this.xrayFlux.toFixed(1)} erg s<sup>-1</sup> cm<sup>-2</sup>`);
    setHtml('deltaV', `${this.deltaV.toFixed(1)} km s<sup>-1</sup>`);
    setHtml('redshift', `${this.redshift.toFixed(2)}`);
  }

  private attachResizeObserver(): void {
    if (typeof ResizeObserver === 'undefined') return;
    if (this.resizeObserver) this.resizeObserver.disconnect();
    this.resizeObserver = new ResizeObserver(() => {
      if (this.openFlag && this.data) {
        requestAnimationFrame(() => this.renderActiveTabVisuals());
      }
    });
    const main = this.el.querySelector('.pdr-main');
    if (main) this.resizeObserver.observe(main);
  }

  private detachResizeObserver(): void {
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }
  }

  private scheduleFetch(delayMs: number): void {
    if (this.fetchTimer !== null) {
      window.clearTimeout(this.fetchTimer);
      this.fetchTimer = null;
    }
    if (delayMs <= 0) {
      void this.fetchAnalysis();
    } else {
      this.fetchTimer = window.setTimeout(() => {
        this.fetchTimer = null;
        void this.fetchAnalysis();
      }, delayMs);
    }
  }

  private buildRequestPayload(): Record<string, unknown> {
    return {
      preset: this.preset,
      log10_nh_cm3: this.log10Nh,
      log10_g0: this.log10G0,
      metallicity_zsun: this.metallicity,
      log10_zeta_cr_s_inv: this.log10ZetaCr,
      xray_flux_cgs: this.xrayFlux,
      delta_v_kms: this.deltaV,
      redshift: this.redshift,
    };
  }

  private async loadBenchmarks(): Promise<void> {
    this.benchAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.benchAbortCtrl = ctrl;
    try {
      const resp = await fetch(`${API_BASE}/api/pdr/benchmarks`, { signal: ctrl.signal });
      if (!resp.ok) return;
      const bench = (await resp.json()) as PdrBenchmarksBundle;
      if (ctrl.signal.aborted) return;
      this.benchmarks = bench;
      if (this.data) {
        this.renderBenchmarksTab();
      }
    } catch {
      // Ignore transient network errors; primary analyze endpoint supplies full data
    } finally {
      if (this.benchAbortCtrl === ctrl) {
        this.benchAbortCtrl = null;
        if (!this.benchmarks && this.data && !ctrl.signal.aborted) {
          this.renderBenchmarksTab();
        }
      }
    }
  }

  private renderColdSkeletons(): void {
    if (this.kpiStripEl) {
      this.kpiStripEl.innerHTML = `<div style="grid-column:1 / -1">${renderSkeletonCardStack({
        label: 'Solving PDR and XDR astrochemistry metrics',
        cards: [{ titleWidth: 42, lineWidths: [76, 54], compact: true }],
      })}</div>`;
    }
    if (this.benchBodyEl) {
      this.benchBodyEl.innerHTML = `<tr><td colspan="14">${renderSkeletonLines({
        label: 'Loading astrochemical benchmark environments',
        widths: [88, 72, 80],
        compact: true,
      })}</td></tr>`;
    }
    if (this.budgetCardEl) {
      this.budgetCardEl.innerHTML = renderSkeletonCardStack({
        label: 'Loading alpha_CO molecular gas scorecard',
        cards: [{ titleWidth: 48, lineWidths: [82, 66, 74], compact: true }],
      });
    }
    if (this.refsCardEl) {
      this.refsCardEl.innerHTML = renderSkeletonCardStack({
        label: 'Loading ADS astrochemistry bibliography',
        cards: [{ titleWidth: 46, lineWidths: [86, 72], compact: true }],
      });
    }
  }

  private clearColdSkeletonsOnError(): void {
    if (this.kpiStripEl) this.kpiStripEl.innerHTML = '';
    if (this.benchBodyEl) this.benchBodyEl.innerHTML = '';
    if (this.budgetCardEl) this.budgetCardEl.innerHTML = '';
    if (this.refsCardEl) this.refsCardEl.innerHTML = '';
  }

  private async fetchAnalysis(): Promise<void> {
    this.abortCtrl?.abort();
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;
    const seq = ++this.reqSeq;
    if (!this.data) {
      this.renderColdSkeletons();
    }
    this.statusEl.textContent = 'Solving LVG + PDR...';
    try {
      const resp = await fetch(`${API_BASE}/api/pdr/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify(this.buildRequestPayload()),
      });
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
      const result = (await resp.json()) as PdrAstrochemResult;
      if (ctrl.signal.aborted || seq !== this.reqSeq) return;
      this.data = result;
      this.statusEl.textContent = `${result.co_j_peak ? `J=${result.co_j_peak}-${result.co_j_peak - 1}` : 'Ready'} | ${result.elapsed_ms.toFixed(1)} ms`;
      this.renderKpis();
      this.renderBadges();
      this.renderBenchmarksTab();
      this.renderActiveTabVisuals();
    } catch (err) {
      if (ctrl.signal.aborted || (err as { name?: string })?.name === 'AbortError' || seq !== this.reqSeq) return;
      const msg = err instanceof Error ? err.message : 'Request failed';
      if (!this.data) {
        this.clearColdSkeletonsOnError();
      }
      this.statusEl.textContent = `Error: ${msg}`;
    } finally {
      if (this.abortCtrl === ctrl) this.abortCtrl = null;
    }
  }

  private async handleExport(format: 'csv' | 'latex' | 'bibtex'): Promise<void> {
    try {
      const resp = await fetch(`${API_BASE}/api/pdr/export`, {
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
          : format === 'latex'
            ? 'application/x-tex;charset=utf-8'
            : 'application/x-bibtex;charset=utf-8';
      triggerDownload(payload.content, payload.filename, mime);
      this.opts.onNotify?.(`Exported ${payload.filename}`, `PDR / XDR ${format.toUpperCase()}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Export failed';
      this.opts.onNotify?.('Export failed', msg);
    }
  }

  private renderKpis(): void {
    const d = this.data;
    if (!d) return;
    const darkPct = (d.co_dark_h2_fraction * 100).toFixed(1);
    const alphaClass = d.alpha_co > 10 ? 'pdr-kpi-warn' : d.alpha_co < 1.5 ? 'pdr-kpi-accent' : '';
    const xdrClass = d.xray_flux_cgs >= 5 ? 'pdr-kpi-warn' : 'pdr-kpi-good';
    this.kpiStripEl.innerHTML = `
      <div class="pdr-kpi pdr-kpi-accent">
        <span class="pdr-kpi-label">CO SLED Peak</span>
        <span class="pdr-kpi-val mono">J = ${d.co_j_peak}-${d.co_j_peak - 1}</span>
        <span class="pdr-kpi-sub mono">T<sub>mol</sub> = ${d.t_mol_lvg_k.toFixed(0)} K | CO(7-6)/1-0 = ${d.co76_over_co10.toFixed(1)}</span>
      </div>
      <div class="pdr-kpi ${alphaClass}">
        <span class="pdr-kpi-label">CO-to-H<sub>2</sub> Factor &#945;<sub>CO</sub></span>
        <span class="pdr-kpi-val mono">${d.alpha_co.toFixed(2)}</span>
        <span class="pdr-kpi-sub mono">X<sub>CO</sub> = ${d.x_co_1e20.toFixed(2)} x 10<sup>20</sup></span>
      </div>
      <div class="pdr-kpi">
        <span class="pdr-kpi-label">CO-Dark H<sub>2</sub> Fraction</span>
        <span class="pdr-kpi-val mono">${darkPct}%</span>
        <span class="pdr-kpi-sub mono">A<sub>V</sub>(H<sub>2</sub>)=${d.av_h2_transition_mag.toFixed(2)} to CO=${d.av_co_transition_mag.toFixed(2)}</span>
      </div>
      <div class="pdr-kpi ${xdrClass}">
        <span class="pdr-kpi-label">Thermal State T<sub>gas</sub></span>
        <span class="pdr-kpi-val mono">${d.t_gas_surface_k.toFixed(0)} K to ${d.t_gas_av10_k.toFixed(0)} K</span>
        <span class="pdr-kpi-sub mono">Surface to A<sub>V</sub> = 10 mag</span>
      </div>
      <div class="pdr-kpi">
        <span class="pdr-kpi-label">[C II] 158 &#956;m / FIR</span>
        <span class="pdr-kpi-val mono">${d.log10_cii_over_fir.toFixed(2)} dex</span>
        <span class="pdr-kpi-sub mono">[O I] 63 / [C II] = ${d.oi63_over_cii158.toFixed(2)}</span>
      </div>
      <div class="pdr-kpi">
        <span class="pdr-kpi-label">Dense Gas &amp; XDR Ratios</span>
        <span class="pdr-kpi-val mono">HCN/CO = ${d.hcn_over_co.toFixed(3)}</span>
        <span class="pdr-kpi-sub mono">HCO<sup>+</sup>/HCN = ${d.hcop_over_hcn.toFixed(2)}</span>
      </div>
    `;
  }

  private renderBadges(): void {
    const d = this.data;
    if (!d) return;
    const setBadge = (key: string, text: string) => {
      const el = this.el.querySelector<HTMLElement>(`[data-badge="${key}"]`);
      if (el) el.textContent = text;
    };
    setBadge(
      'co-dark-badge',
      `CO-Dark: ${(d.co_dark_h2_fraction * 100).toFixed(1)}% (dAv = ${d.av_co_dark_width_mag.toFixed(2)} mag)`,
    );
    setBadge(
      'thermal-badge',
      d.xray_flux_cgs >= 5
        ? `XDR Core: T(Av=10) = ${d.t_gas_av10_k.toFixed(0)} K`
        : `PDR: T0 = ${d.t_gas_surface_k.toFixed(0)} K, T10 = ${d.t_gas_av10_k.toFixed(0)} K`,
    );
    setBadge('sled-badge', `Peak CO(${d.co_j_peak}-${d.co_j_peak - 1})`);
    setBadge('tex-badge', `Tmol = ${d.t_mol_lvg_k.toFixed(0)} K | TCMB = ${d.t_cmb_k.toFixed(2)} K`);
    setBadge('cii-badge', `log([C II]/FIR) = ${d.log10_cii_over_fir.toFixed(2)}`);
    setBadge('xdr-badge', `HCO+/HCN = ${d.hcop_over_hcn.toFixed(2)}`);
  }

  private renderActiveTabVisuals(): void {
    if (!this.data) return;
    if (this.activeTab === 'depth') {
      this.drawChemicalDepthCanvas();
      this.drawThermalDepthCanvas();
    } else if (this.activeTab === 'sled') {
      this.drawCoSledCanvas();
      this.drawTexTauCanvas();
    } else if (this.activeTab === 'diagnostics') {
      this.drawCiiDeficitCanvas();
      this.drawPdrXdrPlaneCanvas();
    } else if (this.activeTab === 'benchmarks') {
      this.renderBenchmarksTab();
    }
  }

  private drawChemicalDepthCanvas(): void {
    const prep = prepCanvas(this.chemCanvas);
    if (!prep || !this.data) return;
    const { ctx, w, h } = prep;
    const th = getPlotTheme();
    const d = this.data;

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(0, 0, w, h);

    const m = { l: 56, r: 20, t: 24, b: 46 };
    const pw = w - m.l - m.r;
    const ph = h - m.t - m.b;

    const logAvMin = Math.log10(0.01);
    const logAvMax = Math.log10(20.0);
    const logYMin = -3.0;
    const logYMax = 0.12;

    const xOf = (av: number) =>
      m.l + ((Math.log10(Math.max(av, 0.01)) - logAvMin) / (logAvMax - logAvMin)) * pw;
    const yOf = (frac: number) => {
      const lf = Math.log10(Math.max(frac, 1.0e-3));
      return m.t + ((logYMax - lf) / (logYMax - logYMin)) * ph;
    };

    // Shaded CO-dark H2 layer between A_V(H2) and A_V(CO)
    if (this.showCoDarkShade && d.av_co_transition_mag > d.av_h2_transition_mag) {
      const x1 = xOf(d.av_h2_transition_mag);
      const x2 = xOf(d.av_co_transition_mag);
      ctx.fillStyle = th.isLight ? 'rgba(180, 83, 9, 0.12)' : 'rgba(245, 158, 11, 0.16)';
      ctx.fillRect(x1, m.t, Math.max(2, x2 - x1), ph);
      ctx.strokeStyle = th.amber;
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(x1, m.t);
      ctx.lineTo(x1, m.t + ph);
      ctx.moveTo(x2, m.t);
      ctx.lineTo(x2, m.t + ph);
      ctx.stroke();
      ctx.setLineDash([]);

      if (x2 - x1 > 46) {
        ctx.fillStyle = th.amber;
        ctx.font = `600 10px ${UI_SANS}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText('CO-Dark H\u2082', 0.5 * (x1 + x2), m.t + 6);
      }
    }

    // Grid lines
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (const avTick of [0.01, 0.03, 0.1, 0.3, 1, 3, 10, 20]) {
      const gx = xOf(avTick);
      ctx.beginPath();
      ctx.moveTo(gx, m.t);
      ctx.lineTo(gx, m.t + ph);
      ctx.stroke();
    }
    for (let ly = -3; ly <= 0; ly++) {
      const gy = yOf(Math.pow(10, ly));
      ctx.beginPath();
      ctx.moveTo(m.l, gy);
      ctx.lineTo(m.l + pw, gy);
      ctx.stroke();
    }

    const plotSeries = (
      getter: (s: PdrDepthSlab) => number,
      color: string,
      width: number,
      dashed = false,
    ) => {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.setLineDash(dashed ? [5, 3] : []);
      ctx.beginPath();
      d.slabs.forEach((s, idx) => {
        const px = xOf(s.av_mag);
        const py = yOf(getter(s));
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
      ctx.restore();
    };

    plotSeries((s) => s.x_hi, th.slate, 1.8, true);
    plotSeries((s) => s.f_h2, th.cyan, 2.5, false);
    plotSeries((s) => s.f_cplus, th.rose, 2.2, false);
    plotSeries((s) => s.f_c0, th.amber, 2.1, false);
    plotSeries((s) => s.f_co, th.emerald, 2.6, false);
    if (this.showOxygenTrace) {
      plotSeries((s) => s.f_o0, th.violet, 1.5, true);
      plotSeries((s) => s.f_h2o_oh, th.teal, 1.5, true);
    }

    // Axes frame
    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(m.l, m.t, pw, ph);

    // X ticks
    ctx.fillStyle = th.textMuted;
    ctx.font = `500 10.5px ${UI_MONO}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const avTick of [0.01, 0.1, 1, 3, 10, 20]) {
      ctx.fillText(avTick < 1 ? avTick.toFixed(avTick < 0.1 ? 2 : 1) : String(avTick), xOf(avTick), m.t + ph + 6);
    }
    ctx.fillStyle = th.textSec;
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.fillText('Visual Extinction Av (mag)', m.l + pw * 0.5, h - 16);

    // Y ticks
    ctx.fillStyle = th.textMuted;
    ctx.font = `500 10.5px ${UI_MONO}`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let ly = -3; ly <= 0; ly++) {
      ctx.fillText(ly === 0 ? '1' : fmtSuperExp(ly), m.l - 7, yOf(Math.pow(10, ly)));
    }
    ctx.save();
    ctx.translate(15, m.t + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    ctx.fillStyle = th.textSec;
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('Elemental Fraction (H, C, O)', 0, 0);
    ctx.restore();

    const legendItems: {
      label: string;
      color: string;
      dashed?: boolean;
      marker?: 'circle' | 'star' | 'box';
    }[] = [
      { label: 'H\u2082 (2n(H\u2082)/nH)', color: th.cyan },
      { label: 'H I (atomic)', color: th.slate, dashed: true },
      { label: 'C\u207a / Ctot', color: th.rose },
      { label: 'C\u2070 / Ctot', color: th.amber },
      { label: 'CO / Ctot', color: th.emerald },
    ];
    if (this.showOxygenTrace) {
      legendItems.push({ label: 'O\u2070 / Otot', color: th.violet, dashed: true });
      legendItems.push({ label: 'H\u2082O + OH / Otot', color: th.teal, dashed: true });
    }
    if (this.showCoDarkShade) {
      legendItems.push({ label: 'CO-Dark H\u2082 Zone', color: th.amber, marker: 'box' });
    }
    drawLegendBox(ctx, th, m.l + 8, m.t + ph - legendItems.length * 16 - 18, legendItems);
  }

  private drawThermalDepthCanvas(): void {
    const prep = prepCanvas(this.thermalCanvas);
    if (!prep || !this.data) return;
    const { ctx, w, h } = prep;
    const th = getPlotTheme();
    const d = this.data;

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(0, 0, w, h);

    // Split into top 62% (T_gas vs T_dust) and bottom 38% (Heating channels)
    const mL = 56;
    const mR = 20;
    const topT = 22;
    const gap = 30;
    const botB = 42;
    const availH = h - topT - gap - botB;
    const topH = Math.round(availH * 0.6);
    const botH = availH - topH;
    const botT = topT + topH + gap;
    const pw = w - mL - mR;

    const logAvMin = Math.log10(0.01);
    const logAvMax = Math.log10(20.0);
    const xOf = (av: number) =>
      mL + ((Math.log10(Math.max(av, 0.01)) - logAvMin) / (logAvMax - logAvMin)) * pw;

    // --- TOP SUBPANEL: T_gas(A_V) vs T_dust(A_V) ---
    let maxT = 1000;
    for (const s of d.slabs) {
      if (s.t_gas_k > maxT) maxT = s.t_gas_k;
    }
    const logTMin = Math.log10(5.0);
    const logTMax = Math.max(3.6, Math.ceil(Math.log10(maxT * 1.35) * 2) / 2);
    const yTOf = (tk: number) =>
      topT + ((logTMax - Math.log10(Math.max(tk, 5.0))) / (logTMax - logTMin)) * topH;

    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (const avTick of [0.01, 0.1, 1, 3, 10, 20]) {
      const gx = xOf(avTick);
      ctx.beginPath();
      ctx.moveTo(gx, topT);
      ctx.lineTo(gx, topT + topH);
      ctx.stroke();
    }
    for (const tTick of [10, 30, 100, 300, 1000, 3000, 10000]) {
      const lt = Math.log10(tTick);
      if (lt < logTMin || lt > logTMax) continue;
      const gy = yTOf(tTick);
      ctx.beginPath();
      ctx.moveTo(mL, gy);
      ctx.lineTo(mL + pw, gy);
      ctx.stroke();
    }

    // Highlight A_V = 10 reference marker
    const xAv10 = xOf(10.0);
    ctx.save();
    ctx.strokeStyle = th.violet;
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(xAv10, topT);
    ctx.lineTo(xAv10, topT + topH);
    ctx.stroke();
    ctx.restore();

    // T_gas curve
    ctx.strokeStyle = th.orange;
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    d.slabs.forEach((s, i) => {
      const px = xOf(s.av_mag);
      const py = yTOf(s.t_gas_k);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();

    // T_dust curve
    ctx.strokeStyle = th.cyan;
    ctx.lineWidth = 2.2;
    ctx.setLineDash([5, 3]);
    ctx.beginPath();
    d.slabs.forEach((s, i) => {
      const px = xOf(s.av_mag);
      const py = yTOf(s.t_dust_k);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(mL, topT, pw, topH);

    ctx.fillStyle = th.textMuted;
    ctx.font = `500 10px ${UI_MONO}`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const tTick of [10, 30, 100, 300, 1000, 3000, 10000]) {
      const lt = Math.log10(tTick);
      if (lt < logTMin || lt > logTMax) continue;
      ctx.fillText(String(tTick), mL - 7, yTOf(tTick));
    }
    ctx.save();
    ctx.translate(15, topT + topH * 0.5);
    ctx.rotate(-Math.PI / 2);
    ctx.fillStyle = th.textSec;
    ctx.font = `600 10.5px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('Temperature (K)', 0, 0);
    ctx.restore();

    drawLegendBox(ctx, th, mL + pw - 178, topT + 8, [
      { label: `Tgas (Av=10: ${d.t_gas_av10_k.toFixed(0)} K)`, color: th.orange },
      { label: `Tdust (surf: ${d.t_dust_surface_k.toFixed(0)} K)`, color: th.cyan, dashed: true },
    ]);

    // --- BOTTOM SUBPANEL: Heating Channels (PE, CR, X-ray) ---
    let logGMin = -26;
    let logGMax = -16;
    let maxG = 1e-24;
    for (const s of d.slabs) {
      maxG = Math.max(maxG, s.gamma_pe_cgs, s.gamma_cr_cgs, s.gamma_xray_cgs, s.lambda_tot_cgs);
    }
    logGMax = Math.ceil(Math.log10(maxG) + 0.5);
    logGMin = logGMax - 7;
    const yGOf = (gVal: number) => {
      const lg = Math.log10(Math.max(gVal, Math.pow(10, logGMin)));
      return botT + ((logGMax - lg) / (logGMax - logGMin)) * botH;
    };

    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (const avTick of [0.01, 0.1, 1, 3, 10, 20]) {
      const gx = xOf(avTick);
      ctx.beginPath();
      ctx.moveTo(gx, botT);
      ctx.lineTo(gx, botT + botH);
      ctx.stroke();
    }
    for (let lg = logGMin; lg <= logGMax; lg += 2) {
      const gy = yGOf(Math.pow(10, lg));
      ctx.beginPath();
      ctx.moveTo(mL, gy);
      ctx.lineTo(mL + pw, gy);
      ctx.stroke();
    }

    const plotHeat = (getter: (s: PdrDepthSlab) => number, color: string, dashed = false) => {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.setLineDash(dashed ? [4, 3] : []);
      ctx.beginPath();
      d.slabs.forEach((s, i) => {
        const px = xOf(s.av_mag);
        const py = yGOf(getter(s));
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
      ctx.restore();
    };

    plotHeat((s) => s.gamma_pe_cgs, th.amber);
    plotHeat((s) => s.gamma_cr_cgs, th.emerald, true);
    if (d.xray_flux_cgs > 0.01) {
      plotHeat((s) => s.gamma_xray_cgs, th.rose);
    }

    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(mL, botT, pw, botH);

    // Subpanel label
    ctx.fillStyle = th.textSec;
    ctx.font = `600 10.5px ${UI_SANS}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    ctx.fillText('Volumetric Heating Balance (erg cm\u207b\u00b3 s\u207b\u00b9)', mL, botT - 5);

    ctx.fillStyle = th.textMuted;
    ctx.font = `500 10px ${UI_MONO}`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let lg = logGMin; lg <= logGMax; lg += 2) {
      ctx.fillText(fmtSuperExp(lg), mL - 7, yGOf(Math.pow(10, lg)));
    }

    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const avTick of [0.01, 0.1, 1, 3, 10, 20]) {
      ctx.fillText(avTick < 1 ? avTick.toFixed(avTick < 0.1 ? 2 : 1) : String(avTick), xOf(avTick), botT + botH + 5);
    }
    ctx.fillStyle = th.textSec;
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.fillText('Visual Extinction Av (mag)', mL + pw * 0.5, h - 14);

    const heatLeg = [
      { label: 'Photoelectric (PE)', color: th.amber },
      { label: 'Cosmic Rays (CR)', color: th.emerald, dashed: true },
    ];
    if (d.xray_flux_cgs > 0.01) {
      heatLeg.push({ label: 'X-Ray Coulomb (XDR)', color: th.rose });
    }
    drawLegendBox(ctx, th, mL + pw - 160, botT + 6, heatLeg);
  }

  private drawCoSledCanvas(): void {
    const prep = prepCanvas(this.sledCanvas);
    if (!prep || !this.data) return;
    const { ctx, w, h } = prep;
    const th = getPlotTheme();
    const d = this.data;

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(0, 0, w, h);

    const m = { l: 58, r: 22, t: 26, b: 48 };
    const pw = w - m.l - m.r;
    const ph = h - m.t - m.b;

    const isPeakNorm = this.sledNormMode === 'peak';
    const activeVals = d.co_sled.map((tr) =>
      isPeakNorm ? tr.flux_norm_to_peak : tr.flux_norm_to_10,
    );
    const tplColors = [th.slate, th.cyan, th.rose];

    let maxY = isPeakNorm ? 1.32 : 2.0;
    if (!isPeakNorm) {
      for (const v of activeVals) maxY = Math.max(maxY, v);
      for (const tpl of d.sled_templates) {
        for (const v of tpl.norm_flux_to_10) maxY = Math.max(maxY, v);
      }
      maxY = Math.min(maxY * 1.15, 1e5);
    }
    const useLogY = !isPeakNorm && maxY > 40;
    const logYMin = -0.3;
    const logYMax = Math.ceil(Math.log10(Math.max(maxY, 10)) + 0.25);

    const xOf = (j: number) => m.l + ((j - 1) / 9) * pw;
    const yOf = (val: number) => {
      if (useLogY) {
        const lv = Math.log10(Math.max(val, Math.pow(10, logYMin)));
        return m.t + ((logYMax - lv) / (logYMax - logYMin)) * ph;
      }
      return m.t + (1 - Math.max(0, val) / maxY) * ph;
    };

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (let j = 1; j <= 10; j++) {
      const gx = xOf(j);
      ctx.beginPath();
      ctx.moveTo(gx, m.t);
      ctx.lineTo(gx, m.t + ph);
      ctx.stroke();
    }
    if (useLogY) {
      for (let ly = 0; ly <= Math.floor(logYMax); ly++) {
        const gy = yOf(Math.pow(10, ly));
        ctx.beginPath();
        ctx.moveTo(m.l, gy);
        ctx.lineTo(m.l + pw, gy);
        ctx.stroke();
      }
    } else {
      const nTicks = 5;
      for (let i = 0; i <= nTicks; i++) {
        const gy = m.t + (i / nTicks) * ph;
        ctx.beginPath();
        ctx.moveTo(m.l, gy);
        ctx.lineTo(m.l + pw, gy);
        ctx.stroke();
      }
    }

    // Reference templates (Milky Way, M82, Arp 220)
    d.sled_templates.forEach((tpl, tIdx) => {
      const vals = isPeakNorm ? tpl.norm_flux_to_peak : tpl.norm_flux_to_10;
      const col = tplColors[tIdx % tplColors.length];
      ctx.save();
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.9;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      vals.forEach((v, i) => {
        const px = xOf(i + 1);
        const py = yOf(v);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = col;
      vals.forEach((v, i) => {
        ctx.beginPath();
        ctx.arc(xOf(i + 1), yOf(v), 2.8, 0, Math.PI * 2);
        ctx.fill();
      });
      ctx.restore();
    });

    // Active model SLED (solid bold curve + filled markers)
    ctx.save();
    ctx.strokeStyle = th.accent;
    ctx.lineWidth = 3.0;
    ctx.beginPath();
    activeVals.forEach((v, i) => {
      const px = xOf(i + 1);
      const py = yOf(v);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();

    activeVals.forEach((v, i) => {
      const j = i + 1;
      const px = xOf(j);
      const py = yOf(v);
      ctx.fillStyle = j === d.co_j_peak ? th.emerald : th.accent;
      ctx.beginPath();
      ctx.arc(px, py, j === d.co_j_peak ? 5.6 : 4.0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = th.panelBg;
      ctx.lineWidth = 1.4;
      ctx.stroke();
    });

    // J_peak callout
    const peakIdx = Math.max(0, Math.min(9, d.co_j_peak - 1));
    const peakX = xOf(d.co_j_peak);
    const peakY = yOf(activeVals[peakIdx]);
    ctx.fillStyle = th.emerald;
    ctx.font = `700 10.5px ${UI_MONO}`;
    ctx.textAlign = d.co_j_peak >= 8 ? 'right' : 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText(`Jpeak = ${d.co_j_peak}-${d.co_j_peak - 1}`, peakX, Math.max(m.t + 16, peakY - 9));
    ctx.restore();

    // Axes frame
    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(m.l, m.t, pw, ph);

    // X ticks
    ctx.fillStyle = th.textMuted;
    ctx.font = `500 10.5px ${UI_MONO}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let j = 1; j <= 10; j++) {
      ctx.fillText(`${j}-${j - 1}`, xOf(j), m.t + ph + 7);
    }
    ctx.fillStyle = th.textSec;
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.fillText('CO Rotational Transition (Jup - Jlow)', m.l + pw * 0.5, h - 16);

    // Y ticks
    ctx.fillStyle = th.textMuted;
    ctx.font = `500 10.5px ${UI_MONO}`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    if (useLogY) {
      for (let ly = 0; ly <= Math.floor(logYMax); ly++) {
        ctx.fillText(ly === 0 ? '1' : fmtSuperExp(ly), m.l - 7, yOf(Math.pow(10, ly)));
      }
    } else {
      const nTicks = 5;
      for (let i = 0; i <= nTicks; i++) {
        const val = maxY * (1 - i / nTicks);
        ctx.fillText(isPeakNorm ? val.toFixed(2) : val.toFixed(0), m.l - 7, m.t + (i / nTicks) * ph);
      }
    }

    ctx.save();
    ctx.translate(15, m.t + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    ctx.fillStyle = th.textSec;
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText(
      isPeakNorm ? 'Normalized CO Flux I(J) / Imax' : 'Normalized CO Flux I(J) / I(1-0)',
      0,
      0,
    );
    ctx.restore();

    const legItems = [
      { label: `Active Model (Jpeak=${d.co_j_peak})`, color: th.accent },
      ...d.sled_templates.map((tpl, idx) => ({
        label: tpl.label,
        color: tplColors[idx % tplColors.length],
        dashed: true,
      })),
    ];
    drawLegendBox(ctx, th, m.l + 10, m.t + 10, legItems);
  }

  private drawTexTauCanvas(): void {
    const prep = prepCanvas(this.texCanvas);
    if (!prep || !this.data) return;
    const { ctx, w, h } = prep;
    const th = getPlotTheme();
    const d = this.data;

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(0, 0, w, h);

    const m = { l: 56, r: 58, t: 26, b: 48 };
    const pw = w - m.l - m.r;
    const ph = h - m.t - m.b;

    const xOf = (j: number) => m.l + ((j - 1) / 9) * pw;

    let maxT = Math.max(d.t_mol_lvg_k * 1.15, 30);
    let maxTau = 2.0;
    for (const tr of d.co_sled) {
      maxT = Math.max(maxT, tr.t_ex_k * 1.15, tr.t_r_k * 1.15);
      maxTau = Math.max(maxTau, tr.tau);
    }
    const logTMin = Math.log10(2.0);
    const logTMax = Math.max(2.0, Math.log10(maxT * 1.25));
    const yTOf = (tk: number) =>
      m.t + ((logTMax - Math.log10(Math.max(tk, 2.0))) / (logTMax - logTMin)) * ph;

    const logTauMin = -2.0;
    const logTauMax = Math.max(1.5, Math.ceil(Math.log10(maxTau * 1.4)));
    const yTauOf = (tau: number) =>
      m.t + ((logTauMax - Math.log10(Math.max(tau, 0.01))) / (logTauMax - logTauMin)) * ph;

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (let j = 1; j <= 10; j++) {
      const gx = xOf(j);
      ctx.beginPath();
      ctx.moveTo(gx, m.t);
      ctx.lineTo(gx, m.t + ph);
      ctx.stroke();
    }
    for (const tTick of [3, 10, 30, 100, 300, 1000]) {
      const lt = Math.log10(tTick);
      if (lt < logTMin || lt > logTMax) continue;
      const gy = yTOf(tTick);
      ctx.beginPath();
      ctx.moveTo(m.l, gy);
      ctx.lineTo(m.l + pw, gy);
      ctx.stroke();
    }

    // Horizontal reference lines: T_mol (LTE ceiling) and T_CMB (background floor)
    const yTkin = yTOf(d.t_mol_lvg_k);
    ctx.save();
    ctx.strokeStyle = th.amber;
    ctx.lineWidth = 1.2;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(m.l, yTkin);
    ctx.lineTo(m.l + pw, yTkin);
    ctx.stroke();
    ctx.fillStyle = th.amber;
    ctx.font = `600 9.8px ${UI_MONO}`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'bottom';
    ctx.fillText(`LTE Tkin = ${d.t_mol_lvg_k.toFixed(0)} K`, m.l + pw - 6, yTkin - 3);
    ctx.restore();

    // T_ex(J) curve (left axis)
    ctx.strokeStyle = th.cyan;
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    d.co_sled.forEach((tr, i) => {
      const px = xOf(tr.j_upper);
      const py = yTOf(tr.t_ex_k);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();

    // T_R(J) curve (left axis)
    ctx.strokeStyle = th.emerald;
    ctx.lineWidth = 2.1;
    ctx.setLineDash([5, 3]);
    ctx.beginPath();
    d.co_sled.forEach((tr, i) => {
      const px = xOf(tr.j_upper);
      const py = yTOf(Math.max(tr.t_r_k, 2.0));
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();
    ctx.setLineDash([]);

    // Optical depth tau_J curve (right axis)
    ctx.strokeStyle = th.rose;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    d.co_sled.forEach((tr, i) => {
      const px = xOf(tr.j_upper);
      const py = yTauOf(tr.tau);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();

    d.co_sled.forEach((tr) => {
      ctx.fillStyle = th.cyan;
      ctx.beginPath();
      ctx.arc(xOf(tr.j_upper), yTOf(tr.t_ex_k), 3.4, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = th.rose;
      ctx.beginPath();
      ctx.arc(xOf(tr.j_upper), yTauOf(tr.tau), 3.1, 0, Math.PI * 2);
      ctx.fill();
    });

    // Axes frame
    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(m.l, m.t, pw, ph);

    // X ticks
    ctx.fillStyle = th.textMuted;
    ctx.font = `500 10.5px ${UI_MONO}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let j = 1; j <= 10; j++) {
      ctx.fillText(String(j), xOf(j), m.t + ph + 7);
    }
    ctx.fillStyle = th.textSec;
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.fillText('Upper Rotational Level Jup', m.l + pw * 0.5, h - 16);

    // Left Y ticks (Temperature K)
    ctx.fillStyle = th.cyan;
    ctx.font = `500 10px ${UI_MONO}`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const tTick of [3, 10, 30, 100, 300, 1000]) {
      const lt = Math.log10(tTick);
      if (lt < logTMin || lt > logTMax) continue;
      ctx.fillText(String(tTick), m.l - 7, yTOf(tTick));
    }
    ctx.save();
    ctx.translate(15, m.t + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    ctx.fillStyle = th.cyan;
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('Excitation / Brightness Temp (K)', 0, 0);
    ctx.restore();

    // Right Y ticks (Optical depth tau)
    ctx.fillStyle = th.rose;
    ctx.font = `500 10px ${UI_MONO}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    for (let lt = Math.ceil(logTauMin); lt <= Math.floor(logTauMax); lt++) {
      ctx.fillText(lt === 0 ? '1' : fmtSuperExp(lt), m.l + pw + 7, yTauOf(Math.pow(10, lt)));
    }
    ctx.save();
    ctx.translate(w - 14, m.t + ph * 0.5);
    ctx.rotate(Math.PI / 2);
    ctx.fillStyle = th.rose;
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('Line-Center Optical Depth \u03c4(J)', 0, 0);
    ctx.restore();

    drawLegendBox(ctx, th, m.l + 10, m.t + ph - 68, [
      { label: 'Tex(J) Excitation Temp (left)', color: th.cyan },
      { label: 'TR(J) Radiation Temp (left)', color: th.emerald, dashed: true },
      { label: 'Optical Depth \u03c4(J) (right)', color: th.rose },
    ]);
  }

  private drawCiiDeficitCanvas(): void {
    const prep = prepCanvas(this.ciiCanvas);
    if (!prep || !this.data) return;
    const { ctx, w, h } = prep;
    const th = getPlotTheme();
    const d = this.data;

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(0, 0, w, h);

    const m = { l: 58, r: 22, t: 26, b: 48 };
    const pw = w - m.l - m.r;
    const ph = h - m.t - m.b;

    const xMin = -3.0;
    const xMax = 1.5;
    const yMin = -4.55;
    const yMax = -1.7;

    const xOf = (v: number) => m.l + ((Math.max(xMin, Math.min(xMax, v)) - xMin) / (xMax - xMin)) * pw;
    const yOf = (v: number) => m.t + ((yMax - Math.max(yMin, Math.min(yMax, v))) / (yMax - yMin)) * ph;

    // Shaded [C II] deficit band (Kaufman+99 / Diaz-Santos+17 locus)
    ctx.save();
    ctx.fillStyle = th.isLight ? 'rgba(3, 105, 161, 0.08)' : 'rgba(56, 189, 248, 0.10)';
    ctx.beginPath();
    const xs = [-2.8, -2.0, -1.2, -0.5, 0.2, 1.2];
    const yHi = [-2.05, -2.25, -2.45, -2.8, -3.2, -3.65];
    const yLo = [-2.65, -2.85, -3.05, -3.55, -3.95, -4.25];
    xs.forEach((xv, i) => {
      if (i === 0) ctx.moveTo(xOf(xv), yOf(yHi[i]));
      else ctx.lineTo(xOf(xv), yOf(yHi[i]));
    });
    for (let i = xs.length - 1; i >= 0; i--) {
      ctx.lineTo(xOf(xs[i]), yOf(yLo[i]));
    }
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (let gxVal = -3; gxVal <= 1; gxVal++) {
      const gx = xOf(gxVal);
      ctx.beginPath();
      ctx.moveTo(gx, m.t);
      ctx.lineTo(gx, m.t + ph);
      ctx.stroke();
    }
    for (const gyVal of [-4.0, -3.5, -3.0, -2.5, -2.0]) {
      const gy = yOf(gyVal);
      ctx.beginPath();
      ctx.moveTo(m.l, gy);
      ctx.lineTo(m.l + pw, gy);
      ctx.stroke();
    }

    // Empirical ALMA / Herschel benchmark galaxies
    if (this.showObsOverlay) {
      for (const obs of d.obs_benchmarks) {
        const px = xOf(obs.log10_g0_over_n);
        const py = yOf(obs.log10_cii_over_fir);
        const col = obs.category.includes('ULIRG')
          ? th.rose
          : obs.category.includes('Low-Z')
            ? th.emerald
            : obs.category.includes('Starburst')
              ? th.orange
              : th.cyan;
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.arc(px, py, 4.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = th.panelBg;
        ctx.lineWidth = 1.2;
        ctx.stroke();

        ctx.fillStyle = th.textSec;
        ctx.font = `500 9.5px ${UI_SANS}`;
        ctx.textAlign = px > m.l + pw * 0.72 ? 'right' : 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(obs.name, px + (px > m.l + pw * 0.72 ? -7 : 7), py);
      }
    }

    // 5 live model presets as hollow diamonds
    for (const row of d.benchmark_scorecard) {
      const px = xOf(row.log10_g0 - row.log10_nh_cm3);
      const py = yOf(row.log10_cii_over_fir);
      ctx.save();
      ctx.strokeStyle = th.violet;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(px, py - 5);
      ctx.lineTo(px + 5, py);
      ctx.lineTo(px, py + 5);
      ctx.lineTo(px - 5, py);
      ctx.closePath();
      ctx.stroke();
      ctx.restore();
    }

    // Active model star
    const actX = xOf(d.log10_g0_over_n);
    const actY = yOf(d.log10_cii_over_fir);
    ctx.save();
    ctx.fillStyle = th.accent;
    ctx.strokeStyle = th.panelBg;
    ctx.lineWidth = 1.6;
    drawStar(ctx, actX, actY, 5, 8.5, 4.0);
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    // Axes frame
    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(m.l, m.t, pw, ph);

    ctx.fillStyle = th.textMuted;
    ctx.font = `500 10.5px ${UI_MONO}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let gxVal = -3; gxVal <= 1; gxVal++) {
      ctx.fillText(gxVal.toFixed(1), xOf(gxVal), m.t + ph + 7);
    }
    ctx.fillStyle = th.textSec;
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.fillText('Radiation-to-Density Ratio log\u2081\u2080(G\u2080 / nH) [cm\u00b3]', m.l + pw * 0.5, h - 16);

    ctx.fillStyle = th.textMuted;
    ctx.font = `500 10.5px ${UI_MONO}`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const gyVal of [-4.0, -3.5, -3.0, -2.5, -2.0]) {
      ctx.fillText(gyVal.toFixed(1), m.l - 7, yOf(gyVal));
    }
    ctx.save();
    ctx.translate(15, m.t + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    ctx.fillStyle = th.textSec;
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('log\u2081\u2080([C II] 158 \u03bcm / FIR)', 0, 0);
    ctx.restore();

    drawLegendBox(ctx, th, m.l + 10, m.t + ph - 98, [
      { label: 'Active PDR / XDR Model', color: th.accent, marker: 'star' },
      { label: 'Low-Z Dwarfs (LMC/SMC)', color: th.emerald, marker: 'circle' },
      { label: 'Normal Spirals / PDRs', color: th.cyan, marker: 'circle' },
      { label: 'Starbursts (M82 / NGC 253)', color: th.orange, marker: 'circle' },
      { label: 'ULIRGs / XDRs (Arp 220)', color: th.rose, marker: 'circle' },
    ]);
  }

  private drawPdrXdrPlaneCanvas(): void {
    const prep = prepCanvas(this.pdrXdrCanvas);
    if (!prep || !this.data) return;
    const { ctx, w, h } = prep;
    const th = getPlotTheme();
    const d = this.data;

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(0, 0, w, h);

    const m = { l: 58, r: 22, t: 26, b: 48 };
    const pw = w - m.l - m.r;
    const ph = h - m.t - m.b;

    const logXMin = -2.1; // HCN/CO ~ 0.008
    const logXMax = -0.25; // HCN/CO ~ 0.56
    const logYMin = -0.8; // [OI]/[CII] ~ 0.16
    const logYMax = 1.95; // [OI]/[CII] ~ 89

    const xOf = (hcnCo: number) => {
      const lx = Math.log10(Math.max(hcnCo, 0.008));
      return m.l + ((Math.max(logXMin, Math.min(logXMax, lx)) - logXMin) / (logXMax - logXMin)) * pw;
    };
    const yOf = (oiCii: number) => {
      const ly = Math.log10(Math.max(oiCii, 0.16));
      return m.t + ((logYMax - Math.max(logYMin, Math.min(logYMax, ly))) / (logYMax - logYMin)) * ph;
    };

    // Shaded XDR / ULIRG upper-right sector (HCN/CO > 0.12 and [O I]/[C II] > 3)
    const xSep = xOf(0.11);
    const ySep = yOf(2.8);
    ctx.fillStyle = th.isLight ? 'rgba(190, 18, 60, 0.08)' : 'rgba(251, 113, 133, 0.11)';
    ctx.fillRect(xSep, m.t, m.l + pw - xSep, ySep - m.t);
    ctx.strokeStyle = th.rose;
    ctx.lineWidth = 1.1;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(xSep, m.t);
    ctx.lineTo(xSep, ySep);
    ctx.lineTo(m.l + pw, ySep);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = th.rose;
    ctx.font = `700 10px ${UI_SANS}`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'top';
    ctx.fillText('Dense ULIRG / XDR Core Zone', m.l + pw - 8, m.t + 8);

    ctx.fillStyle = th.emerald;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    ctx.fillText('Diffuse GMC / Low-Z PDR Zone', m.l + 8, m.t + ph - 8);

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (const xv of [0.01, 0.03, 0.1, 0.3]) {
      const gx = xOf(xv);
      ctx.beginPath();
      ctx.moveTo(gx, m.t);
      ctx.lineTo(gx, m.t + ph);
      ctx.stroke();
    }
    for (const yv of [0.3, 1, 3, 10, 30]) {
      const gy = yOf(yv);
      ctx.beginPath();
      ctx.moveTo(m.l, gy);
      ctx.lineTo(m.l + pw, gy);
      ctx.stroke();
    }

    // Empirical observations
    if (this.showObsOverlay) {
      for (const obs of d.obs_benchmarks) {
        const px = xOf(obs.hcn_over_co);
        const py = yOf(obs.oi63_over_cii158);
        const col = obs.category.includes('ULIRG')
          ? th.rose
          : obs.category.includes('Low-Z')
            ? th.emerald
            : obs.category.includes('Starburst')
              ? th.orange
              : th.cyan;
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.arc(px, py, 4.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = th.panelBg;
        ctx.lineWidth = 1.2;
        ctx.stroke();

        ctx.fillStyle = th.textSec;
        ctx.font = `500 9.5px ${UI_SANS}`;
        ctx.textAlign = px > m.l + pw * 0.68 ? 'right' : 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(obs.name, px + (px > m.l + pw * 0.68 ? -7 : 7), py);
      }
    }

    // Active model star + HCO+/HCN readout
    const actX = xOf(d.hcn_over_co);
    const actY = yOf(d.oi63_over_cii158);
    ctx.save();
    ctx.fillStyle = th.accent;
    ctx.strokeStyle = th.panelBg;
    ctx.lineWidth = 1.6;
    drawStar(ctx, actX, actY, 5, 8.8, 4.1);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = th.accent;
    ctx.font = `700 10px ${UI_MONO}`;
    ctx.textAlign = actX > m.l + pw * 0.55 ? 'right' : 'left';
    const placeBelow = actY < m.t + 36;
    ctx.textBaseline = placeBelow ? 'top' : 'bottom';
    ctx.fillText(
      `Active (HCO+/HCN=${d.hcop_over_hcn.toFixed(2)})`,
      actX + (actX > m.l + pw * 0.55 ? -10 : 10),
      placeBelow ? actY + 10 : actY - 8,
    );
    ctx.restore();

    // Axes frame
    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(m.l, m.t, pw, ph);

    ctx.fillStyle = th.textMuted;
    ctx.font = `500 10.5px ${UI_MONO}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const xv of [0.01, 0.03, 0.1, 0.3]) {
      ctx.fillText(String(xv), xOf(xv), m.t + ph + 7);
    }
    ctx.fillStyle = th.textSec;
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.fillText('Dense-Gas Ratio HCN(1-0) / CO(1-0)', m.l + pw * 0.5, h - 16);

    ctx.fillStyle = th.textMuted;
    ctx.font = `500 10.5px ${UI_MONO}`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const yv of [0.3, 1, 3, 10, 30]) {
      ctx.fillText(String(yv), m.l - 7, yOf(yv));
    }
    ctx.save();
    ctx.translate(15, m.t + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    ctx.fillStyle = th.textSec;
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('[O I] 63 \u03bcm / [C II] 158 \u03bcm', 0, 0);
    ctx.restore();
  }

  private renderBenchmarksTab(): void {
    const d = this.data;
    if (!d) return;

    this.benchBodyEl.innerHTML = d.benchmark_scorecard
      .map((row) => {
        const isAct = row.preset_id === this.preset;
        const pillCls = row.xray_flux_cgs >= 5 ? 'pdr-pill-xdr' : 'pdr-pill-pdr';
        return `
          <tr class="pdr-row-click ${isAct ? 'pdr-row-highlight' : ''}" data-preset-id="${escapeHtml(row.preset_id)}" data-cursor="pointer" tabindex="0" role="button" aria-pressed="${isAct}">
            <td><strong>${escapeHtml(row.name)}</strong></td>
            <td><span class="pdr-regime-pill ${pillCls}">${escapeHtml(row.regime)}</span></td>
            <td class="mono">${row.log10_nh_cm3.toFixed(2)}</td>
            <td class="mono">${row.log10_g0.toFixed(2)}</td>
            <td class="mono">${row.metallicity_zsun.toFixed(2)}</td>
            <td class="mono">${row.xray_flux_cgs.toFixed(1)}</td>
            <td class="mono">${row.av_h2_mag.toFixed(2)}</td>
            <td class="mono">${row.av_co_mag.toFixed(2)}</td>
            <td class="mono">${(row.co_dark_h2_fraction * 100).toFixed(1)}%</td>
            <td class="mono"><strong>${row.alpha_co.toFixed(2)}</strong></td>
            <td class="mono">J=${row.co_j_peak}-${row.co_j_peak - 1}</td>
            <td class="mono">${row.t_gas_av10_k.toFixed(0)} K</td>
            <td class="mono">${row.log10_cii_over_fir.toFixed(2)}</td>
            <td class="mono">${row.hcn_over_co.toFixed(3)}</td>
          </tr>
        `;
      })
      .join('');

    this.budgetCardEl.innerHTML = `
      <div class="pdr-diag-head">
        <span class="pdr-diag-title">Active &#945;<sub>CO</sub> &amp; Molecular Gas Scorecard</span>
        <span class="pdr-badge mono">${escapeHtml(d.regime_classification)}</span>
      </div>
      <div class="pdr-diag-grid">
        <div class="pdr-diag-stat">
          <span class="pdr-diag-k">&#945;<sub>CO</sub> Conversion Factor</span>
          <span class="pdr-diag-v mono">${d.alpha_co.toFixed(2)} M<sub>&#9737;</sub> (K km s<sup>-1</sup> pc<sup>2</sup>)<sup>-1</sup></span>
        </div>
        <div class="pdr-diag-stat">
          <span class="pdr-diag-k">X<sub>CO</sub> Column Factor</span>
          <span class="pdr-diag-v mono">${d.x_co_1e20.toFixed(2)} x 10<sup>20</sup> cm<sup>-2</sup> (K km s<sup>-1</sup>)<sup>-1</sup></span>
        </div>
        <div class="pdr-diag-stat">
          <span class="pdr-diag-k">CO-Dark H<sub>2</sub> Mass Fraction</span>
          <span class="pdr-diag-v mono">${(d.co_dark_h2_fraction * 100).toFixed(1)}% (&#916;A<sub>V</sub> = ${d.av_co_dark_width_mag.toFixed(2)} mag)</span>
        </div>
        <div class="pdr-diag-stat">
          <span class="pdr-diag-k">LVG Molecular Core (T<sub>mol</sub> / n<sub>H2</sub>)</span>
          <span class="pdr-diag-v mono">${d.t_mol_lvg_k.toFixed(1)} K / ${d.n_h2_lvg_cm3.toExponential(2)} cm<sup>-3</sup></span>
        </div>
        <div class="pdr-diag-stat">
          <span class="pdr-diag-k">HCN(1-0) / CO(1-0) | HCO<sup>+</sup> / HCN</span>
          <span class="pdr-diag-v mono">${d.hcn_over_co.toFixed(3)} | ${d.hcop_over_hcn.toFixed(2)}</span>
        </div>
        <div class="pdr-diag-stat">
          <span class="pdr-diag-k">[O I] 145 / 63 | [C I] 609 / CO(1-0)</span>
          <span class="pdr-diag-v mono">${d.oi145_over_oi63.toFixed(3)} | ${d.ci609_over_co10.toFixed(1)}</span>
        </div>
      </div>
    `;

    const refs = this.benchmarks?.bibtex_refs ?? [];
    this.refsCardEl.innerHTML = `
      <div class="pdr-diag-head">
        <span class="pdr-diag-title">Astrochemistry &amp; LVG Literature References</span>
      </div>
      <div class="pdr-refs-list">
        ${
          refs.length > 0
            ? refs
                .map(
                  (r) =>
                    `<div class="pdr-ref-item"><strong>[${escapeHtml(r.key)}]</strong>${escapeHtml(r.citation)}</div>`,
                )
                .join('')
            : this.benchAbortCtrl
              ? renderSkeletonLines({
                  label: 'Loading ADS astrochemistry bibliography',
                  widths: [86, 72, 64],
                  compact: true,
                })
              : '<div class="pdr-ref-item">ADS bibliography unavailable.</div>'
        }
      </div>
    `;
  }

}
