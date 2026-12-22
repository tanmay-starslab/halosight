import '../styles/xray-binary-modal.css';
import { API_BASE } from '../api/client';
import { store } from '../state/store';
import { drawMathText, escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { bindBackdropClickGuard } from '../lib/modalOverlayGuard';
import { setupHiDpiCanvas } from '../utils/canvasHiDpi';
import { downloadTextFile } from '../lib/exportUtils';
import { UI_SANS, UI_MONO } from '../utils/typography';
import { getPlotTheme } from '../utils/plotTheme';
import { fmtSci, safeFixed, safeScaledFixed } from '../utils/safeFormat';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
export type XrayBinaryTabId = 'feka' | 'sed' | 'hid' | 'catalog';
export type BhxrbPresetId =
  | 'cygnus_x1'
  | 'gx339_4_hard'
  | 'grs1915_soft'
  | 'maxi_j1820'
  | 'lmc_x1';

interface BhxrbPresetSpec {
  id: BhxrbPresetId;
  name: string;
  short_label: string;
  binary_class: string;
  state_label: string;
  m_bh_msun: number;
  spin_a: number;
  inclination_deg: number;
  distance_kpc: number;
  edd_fraction: number;
  photon_index_gamma: number;
  e_cut_kev: number;
  scattering_frac: number;
  emissivity_q: number;
  reflection_frac: number;
  nh_1e22_cm2: number;
  r_in_over_isco: number;
  reference: string;
  notes: string;
}

interface FeLineBin {
  energy_kev: number;
  flux_active: number;
  flux_high_spin_ref: number;
  flux_schwarzschild_ref: number;
}

interface KerrSpinPoint {
  spin_a: number;
  r_isco_rg: number;
  r_horizon_rg: number;
  eta_efficiency: number;
  red_wing_edge_kev: number;
}

interface BroadbandSedPoint {
  energy_kev: number;
  ef_e_disk: number;
  ef_e_corona: number;
  ef_e_reflection: number;
  ef_e_total_unabs: number;
  ef_e_total_abs: number;
}

interface DiskRadialPoint {
  r_rg: number;
  r_km: number;
  kt_eff_kev: number;
  kt_col_kev: number;
  emissivity_norm: number;
  keplerian_v_over_c: number;
  grav_redshift_g0: number;
}

interface HidTrackPoint {
  phase: number;
  state_name: string;
  jet_regime: string;
  hardness_ratio: number;
  flux_2_10_cgs: number;
  edd_2_10: number;
}

interface FundamentalPlaneAnchor {
  id: string;
  name: string;
  class_name: string;
  m_bh_msun: number;
  log10_lx_erg_s: number;
  log10_lr_erg_s: number;
  fp_x_combo: number;
  reference: string;
}

interface BhxrbScorecardRow {
  preset_id: BhxrbPresetId;
  name: string;
  binary_class: string;
  state_label: string;
  m_bh_msun: number;
  spin_a: number;
  r_isco_rg: number;
  eta_percent: number;
  inclination_deg: number;
  kt_in_kev: number;
  ew_fe_ev: number;
  red_wing_frac_lt45: number;
  hardness_ratio: number;
  log10_lx_2_10: number;
  log10_lr_5ghz: number;
  reference: string;
}

interface XrayBinaryBibtexRef {
  key: string;
  citation: string;
  bibtex: string;
}

interface XrayBinaryResult {
  preset_id: BhxrbPresetId;
  preset_name: string;
  binary_class: string;
  m_bh_msun: number;
  spin_a: number;
  inclination_deg: number;
  distance_kpc: number;
  edd_fraction: number;
  photon_index_gamma: number;
  e_cut_kev: number;
  scattering_frac: number;
  emissivity_q: number;
  reflection_frac: number;
  nh_1e22_cm2: number;
  r_in_over_isco: number;
  rg_km: number;
  r_horizon_rg: number;
  r_isco_rg: number;
  r_in_rg: number;
  eta_efficiency: number;
  l_edd_erg_s: number;
  l_bol_erg_s: number;
  kt_in_kev: number;
  fe_ew_ev: number;
  fe_blue_horn_kev: number;
  fe_centroid_kev: number;
  fe_red_wing_frac_active: number;
  fe_red_wing_frac_schwarzschild: number;
  fe_red_wing_frac_high_spin: number;
  flux_2_6_cgs: number;
  flux_6_10_cgs: number;
  flux_2_10_cgs: number;
  flux_10_79_cgs: number;
  hardness_ratio: number;
  spectral_state: string;
  jet_regime: string;
  log10_lx_2_10: number;
  log10_lr_fp_5ghz: number;
  log10_lr_state_5ghz: number;
  fp_x_combo: number;
  fe_line_profile: FeLineBin[];
  kerr_spin_curve: KerrSpinPoint[];
  sed: BroadbandSedPoint[];
  disk_radial_profile: DiskRadialPoint[];
  hid_track: HidTrackPoint[];
  fundamental_plane_anchors: FundamentalPlaneAnchor[];
  catalog_scorecard: BhxrbScorecardRow[];
  elapsed_ms: number;
}

interface XrayBinaryBenchmarksBundle {
  presets: BhxrbPresetSpec[];
  fundamental_plane_anchors: FundamentalPlaneAnchor[];
  hid_jet_line_hr: number;
  fe_ka_rest_kev: number;
  bibtex_refs: XrayBinaryBibtexRef[];
}

export interface XrayBinaryModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}

const VALID_XRB_TABS = new Set<XrayBinaryTabId>(['feka', 'sed', 'hid', 'catalog']);
const VALID_XRB_PRESETS = new Set<BhxrbPresetId>([
  'cygnus_x1',
  'gx339_4_hard',
  'grs1915_soft',
  'maxi_j1820',
  'lmc_x1',
]);

interface ParamBound {
  min: number;
  max: number;
  fallback: number;
}

const PARAM_BOUNDS = {
  mBh: { min: 3.0, max: 30.0, fallback: 9.0 },
  spinA: { min: -0.998, max: 0.998, fallback: 0.94 },
  inc: { min: 10.0, max: 80.0, fallback: 45.0 },
  rIn: { min: 1.0, max: 6.0, fallback: 1.0 },
  distanceKpc: { min: 0.1, max: 1000.0, fallback: 8.4 },
  edd: { min: 0.005, max: 1.2, fallback: 0.095 },
  gamma: { min: 1.4, max: 2.8, fallback: 1.66 },
  ecut: { min: 20.0, max: 300.0, fallback: 120.0 },
  fsc: { min: 0.05, max: 0.92, fallback: 0.88 },
  emisQ: { min: 2.5, max: 7.0, fallback: 4.8 },
  refl: { min: 0.0, max: 2.5, fallback: 1.45 },
  nh: { min: 0.05, max: 8.0, fallback: 0.52 },
} as const satisfies Record<string, ParamBound>;

function clampFinite(val: unknown, min: number, max: number, fallback: number): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.min(max, Math.max(min, val));
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isAbortError(err: unknown): boolean {
  return (
    (typeof DOMException !== 'undefined' &&
      err instanceof DOMException &&
      err.name === 'AbortError') ||
    (err instanceof Error && err.name === 'AbortError') ||
    (isRecord(err) && err.name === 'AbortError')
  );
}

function safeInt(val: unknown, fallback = '\u2014'): string {
  if (!isFiniteNum(val)) return fallback;
  return String(Math.round(val));
}

function fmtSpin(val: unknown, digits = 3, fallback = '\u2014'): string {
  if (!isFiniteNum(val)) return fallback;
  return `${val >= 0 ? '+' : ''}${val.toFixed(digits)}`;
}

function safeProductFixed(a: unknown, b: unknown, digits = 1, fallback = '\u2014'): string {
  if (!isFiniteNum(a) || !isFiniteNum(b)) return fallback;
  const prod = a * b;
  return Number.isFinite(prod) ? prod.toFixed(digits) : fallback;
}

function safeErrorText(err: unknown, fallback = 'Request failed'): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  if (!cleaned) return fallback;
  return cleaned.length > 160 ? `${cleaned.slice(0, 157)}...` : cleaned;
}

function isValidXrayBinaryResult(v: unknown): v is XrayBinaryResult {
  if (!isRecord(v)) return false;
  if (!Array.isArray(v.fe_line_profile)) return false;
  if (!Array.isArray(v.kerr_spin_curve)) return false;
  if (!Array.isArray(v.sed)) return false;
  if (!Array.isArray(v.disk_radial_profile)) return false;
  if (!Array.isArray(v.hid_track)) return false;
  if (!Array.isArray(v.fundamental_plane_anchors)) return false;
  if (!Array.isArray(v.catalog_scorecard)) return false;
  return true;
}

function isValidBenchmarksBundle(v: unknown): v is XrayBinaryBenchmarksBundle {
  return (
    isRecord(v) &&
    Array.isArray(v.presets) &&
    Array.isArray(v.bibtex_refs)
  );
}

function isValidTab(v: unknown): v is XrayBinaryTabId {
  return typeof v === 'string' && VALID_XRB_TABS.has(v as XrayBinaryTabId);
}

function isValidPreset(v: unknown): v is BhxrbPresetId {
  return typeof v === 'string' && VALID_XRB_PRESETS.has(v as BhxrbPresetId);
}

export class XrayBinaryModal {
  private _rovingTablistCleanups: Array<() => void> = [];
  private listenerCleanups: Array<() => void> = [];
  private listenerAbort = new AbortController();
  private destroyed = false;
  private redrawRafId: number | null = null;
  private _bindRovingTablists(): void {
    this._unbindRovingTablists();
    if (this.destroyed || typeof this.el?.querySelectorAll !== 'function') return;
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
  private activeTab: XrayBinaryTabId = 'feka';

  private preset: BhxrbPresetId = 'gx339_4_hard';
  private mBhMsun = 9.0;
  private spinA = 0.94;
  private inclinationDeg = 45.0;
  private distanceKpc = 8.4;
  private eddFraction = 0.095;
  private photonIndexGamma = 1.66;
  private eCutKev = 120.0;
  private scatteringFrac = 0.88;
  private emissivityQ = 4.8;
  private reflectionFrac = 1.45;
  private nh1e22 = 0.52;
  private rInOverIsco = 1.0;

  private showSpinRefs = true;
  private showPassbands = true;
  private showIsmAbs = true;

  private data: XrayBinaryResult | null = null;
  private benchmarks: XrayBinaryBenchmarksBundle | null = null;
  private fetchTimer: number | null = null;
  private reqSeq = 0;

  private statusEl: HTMLElement | null = null;
  private presetSelect: HTMLSelectElement | null = null;
  private kpiStripEl: HTMLElement | null = null;

  private fekaCanvas: HTMLCanvasElement | null = null;
  private kerrCanvas: HTMLCanvasElement | null = null;
  private sedCanvas: HTMLCanvasElement | null = null;
  private radialCanvas: HTMLCanvasElement | null = null;
  private hidCanvas: HTMLCanvasElement | null = null;
  private fpCanvas: HTMLCanvasElement | null = null;

  private catalogBodyEl: HTMLElement | null = null;
  private diagCardEl: HTMLElement | null = null;
  private refsCardEl: HTMLElement | null = null;

  private resizeObserver: ResizeObserver | null = null;
  private abortCtrl: AbortController | null = null;
  private benchAbortCtrl: AbortController | null = null;
  private exportAbortCtrl: AbortController | null = null;
  private unsubStore: (() => void) | null = null;

  constructor(private opts: XrayBinaryModalOptions = {}) {
    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop xrb-backdrop';
    this.el.setAttribute('aria-hidden', 'true');
    this.render();
    this.bindEvents();

    this.unsubStore = store.subscribe((_state, changed) => {
      if (!this.destroyed && this.openFlag && changed.has('theme')) {
        this.renderActiveTabVisuals();
      }
    });
  }

  private listen(
    target: EventTarget | null,
    type: string,
    handler: EventListenerOrEventListenerObject,
  ): void {
    if (!target || typeof target.addEventListener !== 'function') return;
    target.addEventListener(type, handler);
    this.listenerCleanups.push(() => {
      if (typeof target.removeEventListener === 'function') {
        target.removeEventListener(type, handler);
      }
    });
  }

  private setStatus(text: string, isError = false): void {
    if (!this.statusEl) return;
    this.statusEl.textContent = text;
    this.statusEl.classList.toggle('is-error', isError);
  }

  isOpen(): boolean {
    return this.openFlag;
  }

  open(): void {
    if (this.destroyed || this.openFlag) return;
    this.openFlag = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    (this._focusTrap ??= new ModalFocusTrap(this.el, { onEscape: () => this.close() })).activate();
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
    this.cancelPendingRequests();
    this.detachResizeObserver();
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    if (!this.openFlag) return;
    this.openFlag = false;
    if (!opts?.silent) uisfx.play('popover-close');
    this.opts.onClose?.();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.openFlag = false;
    this._unbindRovingTablists();
    this.listenerAbort.abort();
    for (const cleanup of this.listenerCleanups) cleanup();
    this.listenerCleanups = [];
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.cancelPendingRequests();
    this.detachResizeObserver();
    this.unsubStore?.();
    this.unsubStore = null;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    this.el.remove();
  }

  dispose(): void {
    this.destroy();
  }

  private cancelPendingRequests(): void {
    if (this.fetchTimer !== null) {
      window.clearTimeout(this.fetchTimer);
      this.fetchTimer = null;
    }
    if (this.redrawRafId !== null) {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this.redrawRafId);
      }
      this.redrawRafId = null;
    }
    this.abortCtrl?.abort();
    this.abortCtrl = null;
    this.benchAbortCtrl?.abort();
    this.benchAbortCtrl = null;
    this.exportAbortCtrl?.abort();
    this.exportAbortCtrl = null;
    this.reqSeq += 1;
  }

  private render(): void {
    this.el.innerHTML = `
      <div class="xrb-card" role="dialog" aria-modal="true" aria-labelledby="xrb-modal-title">
        <div class="xrb-header">
          <div class="xrb-header-left">
            <span class="xrb-header-icon" aria-hidden="true">${iconSvg('shockwave', 14)}</span>
            <h2 id="xrb-modal-title" class="xrb-title">Black Hole X-Ray Binaries &amp; Relativistic Fe K&#945; Spin Lab</h2>
            <span class="xrb-status mono" data-slot="status" role="status" aria-live="polite">Ready</span>
          </div>
          <div class="xrb-header-controls">
            <div class="xrb-select-wrap">
              <label class="xrb-ctrl-label" for="xrb-preset-select">BHXRB Preset</label>
              <select id="xrb-preset-select" class="xrb-select" data-slot="preset-select">
                <option value="gx339_4_hard">GX 339-4 (Bright Hard State)</option>
                <option value="cygnus_x1">Cygnus X-1 (21.2 M&#9737;, a* = 0.99)</option>
                <option value="grs1915_soft">GRS 1915+105 (Super-Eddington Soft)</option>
                <option value="maxi_j1820">MAXI J1820+070 (Low-Spin Outburst)</option>
                <option value="lmc_x1">LMC X-1 (Persistent High/Soft)</option>
              </select>
            </div>
            <button class="xrb-btn" type="button" data-action="export-csv" data-tooltip="Download broadband X-ray SED and Fe K-alpha line profile as CSV">CSV</button>
            <button class="xrb-btn" type="button" data-action="export-latex" data-tooltip="Download ApJ deluxetable* LaTeX spin scorecard">ApJ LaTeX</button>
            <button class="xrb-btn" type="button" data-action="export-bibtex" data-tooltip="Download ADS BibTeX references">BibTeX</button>
            <button class="xrb-btn" type="button" data-action="reset" data-tooltip="Reset sliders to active preset values">Reset</button>
            <button class="xrb-close-btn" type="button" data-action="close" aria-label="Close Observatory" data-tooltip="Close (Esc)">
              ${iconSvg('close', 14)}
            </button>
          </div>
        </div>

        <div class="xrb-tabs" role="tablist" aria-label="Black Hole X-Ray Binary Lab Views">
          <button id="xrb-tab-feka" class="xrb-tab-btn active" type="button" role="tab" tabindex="0" aria-selected="true" aria-controls="xrb-panel-feka" data-tab="feka">
            1. Relativistic Fe K&#945; Line &amp; BH Spin
          </button>
          <button id="xrb-tab-sed" class="xrb-tab-btn" type="button" role="tab" tabindex="-1" aria-selected="false" aria-controls="xrb-panel-sed" data-tab="sed">
            2. Broadband X-Ray SED (0.5-200 keV)
          </button>
          <button id="xrb-tab-hid" class="xrb-tab-btn" type="button" role="tab" tabindex="-1" aria-selected="false" aria-controls="xrb-panel-hid" data-tab="hid">
            3. Hardness-Intensity Q-Diagram &amp; Jets
          </button>
          <button id="xrb-tab-catalog" class="xrb-tab-btn" type="button" role="tab" tabindex="-1" aria-selected="false" aria-controls="xrb-panel-catalog" data-tab="catalog">
            4. BHXRB Catalog &amp; Spin Scorecard
          </button>
        </div>

        <div class="xrb-body">
          <aside class="xrb-sidebar">
            <div class="xrb-section-head">Kerr Spacetime &amp; Geometry</div>

            <div class="xrb-slider-row">
              <div class="xrb-slider-head">
                <span>BH Mass M<sub>BH</sub></span>
                <span class="mono" data-val="mBh">9.0 M<sub>&#9737;</sub></span>
              </div>
              <input type="range" min="3.0" max="30.0" step="0.2" value="9.0" data-param="mBh" aria-label="Black Hole Mass in Solar Masses" />
            </div>

            <div class="xrb-slider-row">
              <div class="xrb-slider-head">
                <span>Kerr Spin a<sub>*</sub></span>
                <span class="mono" data-val="spinA">+0.940</span>
              </div>
              <input type="range" min="-0.998" max="0.998" step="0.01" value="0.94" data-param="spinA" aria-label="Dimensionless Kerr Spin" />
            </div>

            <div class="xrb-slider-row">
              <div class="xrb-slider-head">
                <span>Inclination i</span>
                <span class="mono" data-val="inc">45.0&#176;</span>
              </div>
              <input type="range" min="10" max="80" step="1" value="45" data-param="inc" aria-label="Disk Inclination Angle" />
            </div>

            <div class="xrb-slider-row">
              <div class="xrb-slider-head">
                <span>Inner Radius r<sub>in</sub> / r<sub>ISCO</sub></span>
                <span class="mono" data-val="rIn">1.00x</span>
              </div>
              <input type="range" min="1.0" max="6.0" step="0.1" value="1.0" data-param="rIn" aria-label="Inner Disk Truncation Factor" />
            </div>

            <div class="xrb-section-head">Disk &amp; Corona Comptonization</div>

            <div class="xrb-slider-row">
              <div class="xrb-slider-head">
                <span>Eddington Ratio L / L<sub>Edd</sub></span>
                <span class="mono" data-val="edd">0.095</span>
              </div>
              <input type="range" min="0.005" max="1.20" step="0.005" value="0.095" data-param="edd" aria-label="Eddington Luminosity Fraction" />
            </div>

            <div class="xrb-slider-row">
              <div class="xrb-slider-head">
                <span>Photon Index &#915;</span>
                <span class="mono" data-val="gamma">1.66</span>
              </div>
              <input type="range" min="1.40" max="2.80" step="0.02" value="1.66" data-param="gamma" aria-label="Compton Photon Index Gamma" />
            </div>

            <div class="xrb-slider-row">
              <div class="xrb-slider-head">
                <span>Corona Cutoff E<sub>cut</sub></span>
                <span class="mono" data-val="ecut">120 keV</span>
              </div>
              <input type="range" min="20" max="300" step="5" value="120" data-param="ecut" aria-label="Coronal Cutoff Energy" />
            </div>

            <div class="xrb-slider-row">
              <div class="xrb-slider-head">
                <span>Scattering Fraction f<sub>sc</sub></span>
                <span class="mono" data-val="fsc">0.88</span>
              </div>
              <input type="range" min="0.05" max="0.92" step="0.02" value="0.88" data-param="fsc" aria-label="Coronal Scattering Fraction" />
            </div>

            <div class="xrb-section-head">Reflection &amp; ISM Absorption</div>

            <div class="xrb-slider-row">
              <div class="xrb-slider-head">
                <span>Emissivity Index q</span>
                <span class="mono" data-val="emisQ">4.80</span>
              </div>
              <input type="range" min="2.5" max="7.0" step="0.1" value="4.8" data-param="emisQ" aria-label="Radial Emissivity Index" />
            </div>

            <div class="xrb-slider-row">
              <div class="xrb-slider-head">
                <span>Reflection Strength R<sub>refl</sub></span>
                <span class="mono" data-val="refl">1.45</span>
              </div>
              <input type="range" min="0.0" max="2.5" step="0.05" value="1.45" data-param="refl" aria-label="Reflection Fraction" />
            </div>

            <div class="xrb-slider-row">
              <div class="xrb-slider-head">
                <span>ISM Column N<sub>H</sub></span>
                <span class="mono" data-val="nh">0.52 &times; 10<sup>22</sup></span>
              </div>
              <input type="range" min="0.05" max="8.0" step="0.05" value="0.52" data-param="nh" aria-label="ISM Hydrogen Column Density" />
            </div>

            <div class="xrb-toggles">
              <label class="xrb-check">
                <input type="checkbox" checked data-toggle="spinRefs" />
                <span>Compare a<sub>*</sub> = 0.98 &amp; Schwarzschild</span>
              </label>
              <label class="xrb-check">
                <input type="checkbox" checked data-toggle="passbands" />
                <span>NICER / NuSTAR / XRISM Bands</span>
              </label>
              <label class="xrb-check">
                <input type="checkbox" checked data-toggle="ismAbs" />
                <span>ISM Photoelectric Absorption</span>
              </label>
            </div>

            <div class="xrb-physics-box">
              <div class="xrb-physics-title">Relativistic Ray-Trace Kernel</div>
              <div class="xrb-physics-line">Exact BPT72 Kerr ISCO &amp; Novikov-Thorne diskbb</div>
              <div class="xrb-physics-line">Relativistic F<sub>E</sub> &prop; g<sup>4</sup> (I<sub>E</sub> &prop; g<sup>3</sup>) + Beloborodov light bending</div>
              <div class="xrb-physics-line">Fender+04 HID Q-loop &amp; Merloni+03 FP</div>
            </div>
          </aside>

          <main class="xrb-main">
            <div class="xrb-kpi-strip" data-slot="kpi-strip"></div>

            <!-- Tab 1: Relativistic Fe K-alpha Line & BH Spin -->
            <section id="xrb-panel-feka" class="xrb-panel active" role="tabpanel" aria-labelledby="xrb-tab-feka" aria-hidden="false" data-panel="feka">
              <div class="xrb-grid-2">
                <div class="xrb-canvas-card">
                  <div class="xrb-card-head">
                    <span class="xrb-card-title">Relativistic Fe K&#945; (6.40 keV) Diskline Profile (2.5-8.5 keV)</span>
                    <span class="xrb-badge mono" data-badge="feka-badge">a* = +0.94</span>
                  </div>
                  <div class="xrb-canvas-wrap xrb-tall-wrap">
                    <canvas role="img" class="xrb-canvas" data-canvas="feka" aria-label="Xray Binary feka plot"></canvas>
                  </div>
                </div>
                <div class="xrb-canvas-card">
                  <div class="xrb-card-head">
                    <span class="xrb-card-title">Kerr Metric r<sub>ISCO</sub>(a<sub>*</sub>), Horizon r<sub>+</sub> &amp; Efficiency &#951;(a<sub>*</sub>)</span>
                    <span class="xrb-badge mono" data-badge="kerr-badge">BPT72 Exact</span>
                  </div>
                  <div class="xrb-canvas-wrap xrb-tall-wrap">
                    <canvas role="img" class="xrb-canvas" data-canvas="kerr" aria-label="Xray Binary kerr plot"></canvas>
                  </div>
                </div>
              </div>
            </section>

            <!-- Tab 2: Broadband X-Ray SED (0.5-200 keV) -->
            <section id="xrb-panel-sed" class="xrb-panel" role="tabpanel" aria-labelledby="xrb-tab-sed" aria-hidden="true" data-panel="sed">
              <div class="xrb-grid-2">
                <div class="xrb-canvas-card">
                  <div class="xrb-card-head">
                    <span class="xrb-card-title">Broadband X-Ray SED (0.5-200 keV): Diskbb + Corona + Reflection</span>
                    <span class="xrb-badge mono" data-badge="sed-badge">E F<sub>E</sub></span>
                  </div>
                  <div class="xrb-canvas-wrap xrb-tall-wrap">
                    <canvas role="img" class="xrb-canvas" data-canvas="sed" aria-label="Xray Binary SED plot"></canvas>
                  </div>
                </div>
                <div class="xrb-canvas-card">
                  <div class="xrb-card-head">
                    <span class="xrb-card-title">Radial Disk Temperature kT(r) &amp; Reflection Emissivity &#949;(r)</span>
                    <span class="xrb-badge mono" data-badge="radial-badge">Novikov-Thorne</span>
                  </div>
                  <div class="xrb-canvas-wrap xrb-tall-wrap">
                    <canvas role="img" class="xrb-canvas" data-canvas="radial" aria-label="Xray Binary radial profile plot"></canvas>
                  </div>
                </div>
              </div>
            </section>

            <!-- Tab 3: Hardness-Intensity Q-Diagram & Jets -->
            <section id="xrb-panel-hid" class="xrb-panel" role="tabpanel" aria-labelledby="xrb-tab-hid" aria-hidden="true" data-panel="hid">
              <div class="xrb-grid-2">
                <div class="xrb-canvas-card">
                  <div class="xrb-card-head">
                    <span class="xrb-card-title">Outburst Hardness-Intensity Q-Diagram &amp; Jet Line Hysteresis</span>
                    <span class="xrb-badge mono" data-badge="hid-badge">Fender+04</span>
                  </div>
                  <div class="xrb-canvas-wrap xrb-tall-wrap">
                    <canvas role="img" class="xrb-canvas" data-canvas="hid" aria-label="Xray Binary hid plot"></canvas>
                  </div>
                </div>
                <div class="xrb-canvas-card">
                  <div class="xrb-card-head">
                    <span class="xrb-card-title">Radio / X-Ray Fundamental Plane: BHXRBs to Sgr A* &amp; M87*</span>
                    <span class="xrb-badge mono" data-badge="fp-badge">Merloni+03 / Plotkin+12</span>
                  </div>
                  <div class="xrb-canvas-wrap xrb-tall-wrap">
                    <canvas role="img" class="xrb-canvas" data-canvas="fp" aria-label="Xray Binary fp plot"></canvas>
                  </div>
                </div>
              </div>
            </section>

            <!-- Tab 4: BHXRB Catalog & Spin Scorecard -->
            <section id="xrb-panel-catalog" class="xrb-panel" role="tabpanel" aria-labelledby="xrb-tab-catalog" aria-hidden="true" data-panel="catalog">
              <div class="xrb-table-card">
                <div class="xrb-card-head">
                  <span class="xrb-card-title">Curated Galactic &amp; Extragalactic Black Hole X-Ray Binary Spin Scorecard</span>
                  <span class="xrb-badge mono">Click any row to load target</span>
                </div>
                <div class="xrb-table-scroll">
                  <table class="xrb-table">
                    <thead>
                      <tr>
                        <th>Source</th>
                        <th>Class</th>
                        <th>State</th>
                        <th>M<sub>BH</sub></th>
                        <th>a<sub>*</sub></th>
                        <th>r<sub>ISCO</sub></th>
                        <th>&#951;</th>
                        <th>i</th>
                        <th>kT<sub>in</sub></th>
                        <th>EW<sub>Fe</sub></th>
                        <th>Red &lt;4.5</th>
                        <th>HR</th>
                        <th>Reference</th>
                      </tr>
                    </thead>
                    <tbody data-slot="catalog-tbody"></tbody>
                  </table>
                </div>
              </div>
              <div class="xrb-grid-2">
                <div class="xrb-diag-card" data-slot="diag-card"></div>
                <div class="xrb-diag-card" data-slot="refs-card"></div>
              </div>
            </section>
          </main>
        </div>
      </div>
    `;

    this.statusEl = this.el.querySelector('[data-slot="status"]');
    this.presetSelect = this.el.querySelector('[data-slot="preset-select"]');
    this.kpiStripEl = this.el.querySelector('[data-slot="kpi-strip"]');
    this.catalogBodyEl = this.el.querySelector('[data-slot="catalog-tbody"]');
    this.diagCardEl = this.el.querySelector('[data-slot="diag-card"]');
    this.refsCardEl = this.el.querySelector('[data-slot="refs-card"]');

    this.fekaCanvas = this.el.querySelector('[data-canvas="feka"]');
    this.kerrCanvas = this.el.querySelector('[data-canvas="kerr"]');
    this.sedCanvas = this.el.querySelector('[data-canvas="sed"]');
    this.radialCanvas = this.el.querySelector('[data-canvas="radial"]');
    this.hidCanvas = this.el.querySelector('[data-canvas="hid"]');
    this.fpCanvas = this.el.querySelector('[data-canvas="fp"]');
  }

  private bindEvents(): void {
    this.listenerCleanups.push(
      bindBackdropClickGuard(this.el, () => {
        if (!this.destroyed) this.close();
      }),
    );

    this.listen(this.el.querySelector('[data-action="close"]'), 'click', () => {
      if (!this.destroyed) this.close();
    });

    this.listen(this.el.querySelector('[data-action="reset"]'), 'click', () => {
      if (this.destroyed) return;
      uisfx.play('click');
      this.applyPresetDefaults(this.preset);
      void this.fetchAnalysis();
    });

    this.listen(this.el.querySelector('[data-action="export-csv"]'), 'click', () => {
      if (!this.destroyed) void this.runExport('csv');
    });
    this.listen(this.el.querySelector('[data-action="export-latex"]'), 'click', () => {
      if (!this.destroyed) void this.runExport('latex');
    });
    this.listen(this.el.querySelector('[data-action="export-bibtex"]'), 'click', () => {
      if (!this.destroyed) void this.runExport('bibtex');
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      this.listen(btn, 'click', () => {
        if (this.destroyed) return;
        const tab = btn.dataset.tab;
        if (!isValidTab(tab) || tab === this.activeTab) return;
        uisfx.play('click');
        this.setActiveTab(tab);
      });
    });

    this.listen(this.presetSelect, 'change', () => {
      if (this.destroyed || !this.presetSelect) return;
      const next = this.presetSelect.value;
      if (!isValidPreset(next)) {
        this.presetSelect.value = this.preset;
        return;
      }
      this.preset = next;
      uisfx.play('click');
      this.applyPresetDefaults(this.preset);
      void this.fetchAnalysis();
    });

    const bindSlider = (param: string, bound: ParamBound, onValue: (val: number) => void) => {
      const input = this.el.querySelector<HTMLInputElement>(`input[data-param="${param}"]`);
      if (!input) return;
      this.listen(input, 'input', () => {
        if (this.destroyed) return;
        const parsed = Number.parseFloat(input.value);
        if (!Number.isFinite(parsed)) return;
        const clamped = clampFinite(parsed, bound.min, bound.max, bound.fallback);
        if (clamped !== parsed) {
          input.value = String(clamped);
        }
        onValue(clamped);
        this.syncSliderReadouts();
        this.scheduleFetch();
      });
    };

    bindSlider('mBh', PARAM_BOUNDS.mBh, (v) => {
      this.mBhMsun = v;
    });
    bindSlider('spinA', PARAM_BOUNDS.spinA, (v) => {
      this.spinA = v;
    });
    bindSlider('inc', PARAM_BOUNDS.inc, (v) => {
      this.inclinationDeg = v;
    });
    bindSlider('rIn', PARAM_BOUNDS.rIn, (v) => {
      this.rInOverIsco = v;
    });
    bindSlider('edd', PARAM_BOUNDS.edd, (v) => {
      this.eddFraction = v;
    });
    bindSlider('gamma', PARAM_BOUNDS.gamma, (v) => {
      this.photonIndexGamma = v;
    });
    bindSlider('ecut', PARAM_BOUNDS.ecut, (v) => {
      this.eCutKev = v;
    });
    bindSlider('fsc', PARAM_BOUNDS.fsc, (v) => {
      this.scatteringFrac = v;
    });
    bindSlider('emisQ', PARAM_BOUNDS.emisQ, (v) => {
      this.emissivityQ = v;
    });
    bindSlider('refl', PARAM_BOUNDS.refl, (v) => {
      this.reflectionFrac = v;
    });
    bindSlider('nh', PARAM_BOUNDS.nh, (v) => {
      this.nh1e22 = v;
    });

    const bindToggle = (name: string, setter: (v: boolean) => void) => {
      const input = this.el.querySelector<HTMLInputElement>(`input[data-toggle="${name}"]`);
      if (!input) return;
      this.listen(input, 'change', () => {
        if (this.destroyed) return;
        setter(input.checked);
        this.renderActiveTabVisuals();
      });
    };

    bindToggle('spinRefs', (v) => {
      this.showSpinRefs = v;
    });
    bindToggle('passbands', (v) => {
      this.showPassbands = v;
    });
    bindToggle('ismAbs', (v) => {
      this.showIsmAbs = v;
    });

    const catalogBody = this.catalogBodyEl;
    if (catalogBody) {
      const activateRow = (tr: HTMLElement) => {
        if (this.destroyed) return;
        const pid = tr.dataset.presetRow;
        if (!isValidPreset(pid)) return;
        this.preset = pid;
        this.applyPresetDefaults(pid);
        uisfx.play('click');
        void this.fetchAnalysis();
      };
      this.listen(catalogBody, 'click', (e) => {
        const target = e.target as HTMLElement | null;
        const tr = target?.closest<HTMLElement>('[data-preset-row]');
        if (!tr || !catalogBody.contains(tr)) return;
        activateRow(tr);
      });
      catalogBody.addEventListener('keydown', (e: KeyboardEvent) => {
        if (e.key === 'Enter' || e.key === ' ') {
          const target = e.target as HTMLElement | null;
          const tr = target?.closest<HTMLElement>('[data-preset-row]');
          if (!tr || !catalogBody.contains(tr)) return;
          e.preventDefault();
          activateRow(tr);
        }
      }, { signal: this.listenerAbort.signal });
    }
  }

  private applyPresetDefaults(id: BhxrbPresetId): void {
    const safeId: BhxrbPresetId = isValidPreset(id)
      ? id
      : isValidPreset(this.preset)
        ? this.preset
        : 'gx339_4_hard';
    this.preset = safeId;

    const spec = this.benchmarks?.presets.find((p) => p?.id === safeId);
    if (spec) {
      this.mBhMsun = clampFinite(spec.m_bh_msun, PARAM_BOUNDS.mBh.min, PARAM_BOUNDS.mBh.max, PARAM_BOUNDS.mBh.fallback);
      this.spinA = clampFinite(spec.spin_a, PARAM_BOUNDS.spinA.min, PARAM_BOUNDS.spinA.max, PARAM_BOUNDS.spinA.fallback);
      this.inclinationDeg = clampFinite(spec.inclination_deg, PARAM_BOUNDS.inc.min, PARAM_BOUNDS.inc.max, PARAM_BOUNDS.inc.fallback);
      this.distanceKpc = clampFinite(spec.distance_kpc, PARAM_BOUNDS.distanceKpc.min, PARAM_BOUNDS.distanceKpc.max, PARAM_BOUNDS.distanceKpc.fallback);
      this.eddFraction = clampFinite(spec.edd_fraction, PARAM_BOUNDS.edd.min, PARAM_BOUNDS.edd.max, PARAM_BOUNDS.edd.fallback);
      this.photonIndexGamma = clampFinite(spec.photon_index_gamma, PARAM_BOUNDS.gamma.min, PARAM_BOUNDS.gamma.max, PARAM_BOUNDS.gamma.fallback);
      this.eCutKev = clampFinite(spec.e_cut_kev, PARAM_BOUNDS.ecut.min, PARAM_BOUNDS.ecut.max, PARAM_BOUNDS.ecut.fallback);
      this.scatteringFrac = clampFinite(spec.scattering_frac, PARAM_BOUNDS.fsc.min, PARAM_BOUNDS.fsc.max, PARAM_BOUNDS.fsc.fallback);
      this.emissivityQ = clampFinite(spec.emissivity_q, PARAM_BOUNDS.emisQ.min, PARAM_BOUNDS.emisQ.max, PARAM_BOUNDS.emisQ.fallback);
      this.reflectionFrac = clampFinite(spec.reflection_frac, PARAM_BOUNDS.refl.min, PARAM_BOUNDS.refl.max, PARAM_BOUNDS.refl.fallback);
      this.nh1e22 = clampFinite(spec.nh_1e22_cm2, PARAM_BOUNDS.nh.min, PARAM_BOUNDS.nh.max, PARAM_BOUNDS.nh.fallback);
      this.rInOverIsco = clampFinite(spec.r_in_over_isco, PARAM_BOUNDS.rIn.min, PARAM_BOUNDS.rIn.max, PARAM_BOUNDS.rIn.fallback);
      this.syncControlsToState();
      return;
    }

    // Immediate fallback defaults before benchmarks arrive
    const fallback: Record<
      BhxrbPresetId,
      [number, number, number, number, number, number, number, number, number, number, number, number]
    > = {
      cygnus_x1: [21.2, 0.99, 27.5, 2.22, 0.035, 1.72, 155, 0.85, 4.3, 1.15, 0.60, 1.0],
      gx339_4_hard: [9.0, 0.94, 45.0, 8.40, 0.095, 1.66, 120, 0.88, 4.8, 1.45, 0.52, 1.0],
      grs1915_soft: [12.4, 0.98, 60.0, 8.60, 0.62, 2.45, 65, 0.14, 3.8, 0.85, 4.50, 1.0],
      maxi_j1820: [8.5, 0.20, 63.0, 2.96, 0.14, 1.62, 110, 0.84, 3.2, 0.72, 0.15, 1.45],
      lmc_x1: [10.9, 0.92, 36.4, 48.1, 0.18, 2.35, 90, 0.12, 3.5, 0.65, 0.46, 1.0],
    };
    const f = fallback[safeId];
    if (f) {
      [
        this.mBhMsun,
        this.spinA,
        this.inclinationDeg,
        this.distanceKpc,
        this.eddFraction,
        this.photonIndexGamma,
        this.eCutKev,
        this.scatteringFrac,
        this.emissivityQ,
        this.reflectionFrac,
        this.nh1e22,
        this.rInOverIsco,
      ] = f;
    }
    this.syncControlsToState();
  }

  private syncControlsToState(): void {
    if (this.presetSelect) {
      this.presetSelect.value = this.preset;
    }
    const setVal = (param: string, val: number) => {
      const el = this.el.querySelector<HTMLInputElement>(`input[data-param="${param}"]`);
      if (el && Number.isFinite(val)) el.value = String(val);
    };
    setVal('mBh', this.mBhMsun);
    setVal('spinA', this.spinA);
    setVal('inc', this.inclinationDeg);
    setVal('rIn', this.rInOverIsco);
    setVal('edd', this.eddFraction);
    setVal('gamma', this.photonIndexGamma);
    setVal('ecut', this.eCutKev);
    setVal('fsc', this.scatteringFrac);
    setVal('emisQ', this.emissivityQ);
    setVal('refl', this.reflectionFrac);
    setVal('nh', this.nh1e22);
    this.syncSliderReadouts();
  }

  private syncSliderReadouts(): void {
    const setHtml = (slot: string, html: string) => {
      const el = this.el.querySelector(`[data-val="${slot}"]`);
      if (el) el.innerHTML = html;
    };
    setHtml('mBh', `${safeFixed(this.mBhMsun, 1)} M<sub>&#9737;</sub>`);
    setHtml('spinA', fmtSpin(this.spinA, 3));
    setHtml('inc', `${safeFixed(this.inclinationDeg, 1)}&#176;`);
    setHtml('rIn', `${safeFixed(this.rInOverIsco, 2)}x`);
    setHtml('edd', safeFixed(this.eddFraction, 3));
    setHtml('gamma', safeFixed(this.photonIndexGamma, 2));
    setHtml('ecut', `${safeInt(this.eCutKev)} keV`);
    setHtml('fsc', safeFixed(this.scatteringFrac, 2));
    setHtml('emisQ', safeFixed(this.emissivityQ, 2));
    setHtml('refl', safeFixed(this.reflectionFrac, 2));
    setHtml('nh', `${safeFixed(this.nh1e22, 2)} &times; 10<sup>22</sup>`);
  }

  private setActiveTab(tab: XrayBinaryTabId): void {
    if (!isValidTab(tab)) return;
    this.activeTab = tab;
    syncRovingTablistState(Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-tab]')), (btn) => btn.dataset.tab === tab);
    this.el.querySelectorAll<HTMLElement>('[data-panel]').forEach((panel) => {
      const isActive = panel.dataset.panel === tab;
      panel.classList.toggle('active', isActive);
      panel.setAttribute('aria-hidden', isActive ? 'false' : 'true');
    });
    if (this.redrawRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.redrawRafId);
      this.redrawRafId = null;
    }
    if (typeof requestAnimationFrame === 'function') {
      this.redrawRafId = requestAnimationFrame(() => {
        this.redrawRafId = null;
        if (!this.destroyed && this.openFlag) {
          this.renderActiveTabVisuals();
        }
      });
    } else if (!this.destroyed && this.openFlag) {
      this.renderActiveTabVisuals();
    }
  }

  private attachResizeObserver(): void {
    if (this.resizeObserver || typeof ResizeObserver === 'undefined') return;
    const main = this.el.querySelector('.xrb-main');
    if (!main) return;
    this.resizeObserver = new ResizeObserver(() => {
      if (!this.destroyed && this.openFlag && this.data) {
        this.renderActiveTabVisuals();
      }
    });
    this.resizeObserver.observe(main);
  }

  private detachResizeObserver(): void {
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }
  }

  private scheduleFetch(): void {
    if (this.destroyed || !this.openFlag) return;
    if (this.fetchTimer !== null) window.clearTimeout(this.fetchTimer);
    this.fetchTimer = window.setTimeout(() => {
      this.fetchTimer = null;
      if (!this.destroyed && this.openFlag) {
        void this.fetchAnalysis();
      }
    }, 85);
  }

  private buildRequestPayload(): Record<string, unknown> {
    const safePreset: BhxrbPresetId = isValidPreset(this.preset) ? this.preset : 'gx339_4_hard';
    return {
      preset: safePreset,
      m_bh_msun: clampFinite(this.mBhMsun, PARAM_BOUNDS.mBh.min, PARAM_BOUNDS.mBh.max, PARAM_BOUNDS.mBh.fallback),
      spin_a: clampFinite(this.spinA, PARAM_BOUNDS.spinA.min, PARAM_BOUNDS.spinA.max, PARAM_BOUNDS.spinA.fallback),
      inclination_deg: clampFinite(this.inclinationDeg, PARAM_BOUNDS.inc.min, PARAM_BOUNDS.inc.max, PARAM_BOUNDS.inc.fallback),
      distance_kpc: clampFinite(this.distanceKpc, PARAM_BOUNDS.distanceKpc.min, PARAM_BOUNDS.distanceKpc.max, PARAM_BOUNDS.distanceKpc.fallback),
      edd_fraction: clampFinite(this.eddFraction, PARAM_BOUNDS.edd.min, PARAM_BOUNDS.edd.max, PARAM_BOUNDS.edd.fallback),
      photon_index_gamma: clampFinite(this.photonIndexGamma, PARAM_BOUNDS.gamma.min, PARAM_BOUNDS.gamma.max, PARAM_BOUNDS.gamma.fallback),
      e_cut_kev: clampFinite(this.eCutKev, PARAM_BOUNDS.ecut.min, PARAM_BOUNDS.ecut.max, PARAM_BOUNDS.ecut.fallback),
      scattering_frac: clampFinite(this.scatteringFrac, PARAM_BOUNDS.fsc.min, PARAM_BOUNDS.fsc.max, PARAM_BOUNDS.fsc.fallback),
      emissivity_q: clampFinite(this.emissivityQ, PARAM_BOUNDS.emisQ.min, PARAM_BOUNDS.emisQ.max, PARAM_BOUNDS.emisQ.fallback),
      reflection_frac: clampFinite(this.reflectionFrac, PARAM_BOUNDS.refl.min, PARAM_BOUNDS.refl.max, PARAM_BOUNDS.refl.fallback),
      nh_1e22_cm2: clampFinite(this.nh1e22, PARAM_BOUNDS.nh.min, PARAM_BOUNDS.nh.max, PARAM_BOUNDS.nh.fallback),
      r_in_over_isco: clampFinite(this.rInOverIsco, PARAM_BOUNDS.rIn.min, PARAM_BOUNDS.rIn.max, PARAM_BOUNDS.rIn.fallback),
    };
  }

  private async loadBenchmarks(): Promise<void> {
    if (this.destroyed || !this.openFlag) return;
    this.benchAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.benchAbortCtrl = ctrl;
    try {
      const res = await fetch(`${API_BASE}/api/xray-binary/benchmarks`, { signal: ctrl.signal });
      if (!res.ok) return;
      const bench: unknown = await res.json();
      if (ctrl.signal.aborted || this.destroyed || !this.openFlag) return;
      if (!isValidBenchmarksBundle(bench)) return;
      this.benchmarks = bench;
      this.renderRefsCard();
    } catch {
      // ignore transient offline error
    } finally {
      if (this.benchAbortCtrl === ctrl) this.benchAbortCtrl = null;
    }
  }

  private async fetchAnalysis(): Promise<void> {
    if (this.destroyed || !this.openFlag) return;
    this.abortCtrl?.abort();
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;
    const seq = ++this.reqSeq;
    this.setStatus('Ray-tracing Kerr disk...', false);
    try {
      const res = await fetch(`${API_BASE}/api/xray-binary/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify(this.buildRequestPayload()),
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const json: unknown = await res.json();
      if (ctrl.signal.aborted || seq !== this.reqSeq || this.destroyed || !this.openFlag) return;
      if (!isValidXrayBinaryResult(json)) {
        throw new Error('Malformed analysis payload');
      }
      this.data = json;
      const stateLabel = typeof json.spectral_state === 'string' && json.spectral_state ? json.spectral_state : 'Solved';
      this.setStatus(`Solved in ${safeFixed(json.elapsed_ms, 1)} ms, ${stateLabel}`, false);
      this.renderKpis();
      this.renderCatalogAndDiagnostics();
      this.renderActiveTabVisuals();
    } catch (err) {
      if (
        ctrl.signal.aborted ||
        isAbortError(err) ||
        seq !== this.reqSeq ||
        this.destroyed ||
        !this.openFlag
      ) {
        return;
      }
      this.setStatus(`Error: ${safeErrorText(err, 'Unable to solve Kerr disk')}`, true);
    } finally {
      if (this.abortCtrl === ctrl) this.abortCtrl = null;
    }
  }

  private async runExport(format: 'csv' | 'latex' | 'bibtex'): Promise<void> {
    if (this.destroyed || !this.openFlag) return;
    this.exportAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.exportAbortCtrl = ctrl;
    try {
      const res = await fetch(`${API_BASE}/api/xray-binary/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({
          format,
          params: this.buildRequestPayload(),
        }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const payload: unknown = await res.json();
      if (ctrl.signal.aborted || this.destroyed || !this.openFlag) return;
      if (
        !isRecord(payload) ||
        typeof payload.content !== 'string' ||
        payload.content.length === 0
      ) {
        throw new Error('Empty export payload');
      }
      const ext = format === 'csv' ? 'csv' : format === 'latex' ? 'tex' : 'bib';
      const filename =
        typeof payload.filename === 'string' && payload.filename.trim().length > 0
          ? payload.filename
          : `xray_binary.${ext}`;
      const mime =
        format === 'csv'
          ? 'text/csv;charset=utf-8'
          : format === 'latex'
            ? 'application/x-tex;charset=utf-8'
            : 'application/x-bibtex;charset=utf-8';
      downloadTextFile(payload.content, filename, mime);
      uisfx.play('select');
      this.opts.onNotify?.(`Exported ${format.toUpperCase()}`, filename);
    } catch (err) {
      if (ctrl.signal.aborted || isAbortError(err) || this.destroyed || !this.openFlag) return;
      const msg = safeErrorText(err, 'Export failed');
      this.setStatus(`Export error: ${msg}`, true);
      this.opts.onNotify?.('Export failed', msg);
    } finally {
      if (this.exportAbortCtrl === ctrl) this.exportAbortCtrl = null;
    }
  }

  private renderKpis(): void {
    const d = this.data;
    if (!d || !this.kpiStripEl) return;
    const isSoft = d.spectral_state === 'High/Soft';
    const isHighSpin = isFiniteNum(d.spin_a) && d.spin_a >= 0.85;
    this.kpiStripEl.innerHTML = `
      <div class="xrb-kpi xrb-kpi-accent">
        <span class="xrb-kpi-label">Kerr Spin &amp; ISCO</span>
        <span class="xrb-kpi-val mono">a<sub>*</sub> = ${fmtSpin(d.spin_a, 3)}</span>
        <span class="xrb-kpi-sub mono">r<sub>ISCO</sub> = ${safeFixed(d.r_isco_rg, 3)} r<sub>g</sub></span>
      </div>
      <div class="xrb-kpi ${isHighSpin ? 'xrb-kpi-good' : ''}">
        <span class="xrb-kpi-label">Radiative Efficiency</span>
        <span class="xrb-kpi-val mono">&#951; = ${safeScaledFixed(d.eta_efficiency, 100, 2)}%</span>
        <span class="xrb-kpi-sub mono">r<sub>+</sub> = ${safeFixed(d.r_horizon_rg, 3)} r<sub>g</sub> (${safeProductFixed(d.r_horizon_rg, d.rg_km, 1)} km)</span>
      </div>
      <div class="xrb-kpi">
        <span class="xrb-kpi-label">Inner Disk Peak</span>
        <span class="xrb-kpi-val mono">kT<sub>in</sub> = ${safeFixed(d.kt_in_kev, 2)} keV</span>
        <span class="xrb-kpi-sub mono">L / L<sub>Edd</sub> = ${safeFixed(d.edd_fraction, 3)}</span>
      </div>
      <div class="xrb-kpi">
        <span class="xrb-kpi-label">Fe K&#945; Reflection</span>
        <span class="xrb-kpi-val mono">EW = ${safeInt(d.fe_ew_ev)} eV</span>
        <span class="xrb-kpi-sub mono">Red &lt;4.5 keV: ${safeScaledFixed(d.fe_red_wing_frac_active, 100, 1)}%</span>
      </div>
      <div class="xrb-kpi ${isSoft ? 'xrb-kpi-good' : 'xrb-kpi-warn'}">
        <span class="xrb-kpi-label">Spectral State</span>
        <span class="xrb-kpi-val">${escapeHtml(String(d.spectral_state ?? '—'))}</span>
        <span class="xrb-kpi-sub mono">HR = ${safeFixed(d.hardness_ratio, 2)}, &#915; = ${safeFixed(d.photon_index_gamma, 2)}</span>
      </div>
      <div class="xrb-kpi">
        <span class="xrb-kpi-label">5 GHz Radio / FP</span>
        <span class="xrb-kpi-val mono">log L<sub>R</sub> = ${safeFixed(d.log10_lr_state_5ghz, 2)}</span>
        <span class="xrb-kpi-sub">${escapeHtml(String(d.jet_regime ?? '—'))}</span>
      </div>
    `;

    const setBadge = (key: string, txt: string) => {
      const el = this.el.querySelector(`[data-badge="${key}"]`);
      if (el) el.textContent = txt;
    };
    setBadge('feka-badge', `a* = ${fmtSpin(d.spin_a, 2)}, i = ${safeFixed(d.inclination_deg, 0)} deg`);
    setBadge('kerr-badge', `r(ISCO) = ${safeFixed(d.r_isco_rg, 2)} rg, eta = ${safeScaledFixed(d.eta_efficiency, 100, 1)}%`);
    setBadge('sed-badge', `F(2-10) = ${fmtSci(d.flux_2_10_cgs, 2)} erg/s/cm2`);
    setBadge('radial-badge', `kT(in) = ${safeFixed(d.kt_in_kev, 2)} keV, q = ${safeFixed(d.emissivity_q, 1)}`);
    setBadge('hid-badge', `${String(d.spectral_state ?? '—')}, HR = ${safeFixed(d.hardness_ratio, 2)}`);
    setBadge('fp-badge', `log Lx = ${safeFixed(d.log10_lx_2_10, 2)}, log Lr = ${safeFixed(d.log10_lr_state_5ghz, 2)}`);
  }

  private renderCatalogAndDiagnostics(): void {
    const d = this.data;
    if (!d) return;

    if (this.catalogBodyEl) {
      const scorecard = Array.isArray(d.catalog_scorecard) ? d.catalog_scorecard : [];
      if (scorecard.length === 0) {
        this.catalogBodyEl.innerHTML = '<tr><td colspan="13">No catalog entries available</td></tr>';
      } else {
        this.catalogBodyEl.innerHTML = scorecard
          .filter(isRecord)
          .map((rawRow) => {
            const row = rawRow as unknown as BhxrbScorecardRow;
            const active = row.preset_id === this.preset;
            const isSoft = row.state_label === 'High/Soft';
            const stateCls = isSoft ? 'xrb-pill-soft' : 'xrb-pill-hard';
            return `
          <tr class="xrb-row-click ${active ? 'xrb-row-highlight' : ''}" data-preset-row="${escapeHtml(String(row.preset_id ?? ''))}" tabindex="0" role="button" aria-pressed="${active}">
            <td><strong>${escapeHtml(String(row.name ?? '—'))}</strong></td>
            <td>${escapeHtml(String(row.binary_class ?? '—'))}</td>
            <td><span class="xrb-state-pill ${stateCls}">${escapeHtml(String(row.state_label ?? '—'))}</span></td>
            <td class="mono">${safeFixed(row.m_bh_msun, 1)}</td>
            <td class="mono">${fmtSpin(row.spin_a, 2)}</td>
            <td class="mono">${safeFixed(row.r_isco_rg, 3)}</td>
            <td class="mono">${safeFixed(row.eta_percent, 1)}%</td>
            <td class="mono">${safeFixed(row.inclination_deg, 1)}</td>
            <td class="mono">${safeFixed(row.kt_in_kev, 2)}</td>
            <td class="mono">${safeInt(row.ew_fe_ev)}</td>
            <td class="mono">${safeScaledFixed(row.red_wing_frac_lt45, 100, 1)}%</td>
            <td class="mono">${safeFixed(row.hardness_ratio, 2)}</td>
            <td>${escapeHtml(String(row.reference ?? '—'))}</td>
          </tr>
        `;
          })
          .join('');
      }
    }

    if (this.diagCardEl) {
      this.diagCardEl.innerHTML = `
      <div class="xrb-diag-head">
        <div>
          <span class="xrb-diag-title">Active Kerr Spacetime &amp; Spectral Diagnostics</span>
          <span class="xrb-diag-sub">${escapeHtml(String(d.preset_name ?? '—'))} (${escapeHtml(String(d.binary_class ?? '—'))})</span>
        </div>
        <span class="xrb-state-pill ${d.spectral_state === 'High/Soft' ? 'xrb-pill-soft' : 'xrb-pill-hard'}">${escapeHtml(String(d.spectral_state ?? '—'))}</span>
      </div>
      <div class="xrb-diag-grid">
        <div class="xrb-diag-stat">
          <span class="xrb-diag-k">Gravitational Radius r<sub>g</sub></span>
          <span class="xrb-diag-v mono">${safeFixed(d.rg_km, 2)} km</span>
        </div>
        <div class="xrb-diag-stat">
          <span class="xrb-diag-k">Inner Disk Edge r<sub>in</sub></span>
          <span class="xrb-diag-v mono">${safeFixed(d.r_in_rg, 3)} r<sub>g</sub> (${safeProductFixed(d.r_in_rg, d.rg_km, 1)} km)</span>
        </div>
        <div class="xrb-diag-stat">
          <span class="xrb-diag-k">Eddington Luminosity L<sub>Edd</sub></span>
          <span class="xrb-diag-v mono">${fmtSci(d.l_edd_erg_s, 2)} erg s<sup>-1</sup></span>
        </div>
        <div class="xrb-diag-stat">
          <span class="xrb-diag-k">Bolometric Luminosity L<sub>bol</sub></span>
          <span class="xrb-diag-v mono">${fmtSci(d.l_bol_erg_s, 2)} erg s<sup>-1</sup></span>
        </div>
        <div class="xrb-diag-stat">
          <span class="xrb-diag-k">2-10 keV Unabsorbed Flux</span>
          <span class="xrb-diag-v mono">${fmtSci(d.flux_2_10_cgs, 2)} erg s<sup>-1</sup> cm<sup>-2</sup></span>
        </div>
        <div class="xrb-diag-stat">
          <span class="xrb-diag-k">NuSTAR 10-79 keV Hard Flux</span>
          <span class="xrb-diag-v mono">${fmtSci(d.flux_10_79_cgs, 2)} erg s<sup>-1</sup> cm<sup>-2</sup></span>
        </div>
        <div class="xrb-diag-stat">
          <span class="xrb-diag-k">Fe K&#945; Blue Horn / Centroid</span>
          <span class="xrb-diag-v mono">${safeFixed(d.fe_blue_horn_kev, 2)} / ${safeFixed(d.fe_centroid_kev, 2)} keV</span>
        </div>
        <div class="xrb-diag-stat">
          <span class="xrb-diag-k">Red Wing vs. Schwarzschild</span>
          <span class="xrb-diag-v mono">${safeScaledFixed(d.fe_red_wing_frac_active, 100, 1)}% vs. ${safeScaledFixed(d.fe_red_wing_frac_schwarzschild, 100, 1)}%</span>
        </div>
      </div>
    `;
    }

    this.renderRefsCard();
  }

  private renderRefsCard(): void {
    if (!this.refsCardEl) return;
    const refs = Array.isArray(this.benchmarks?.bibtex_refs) ? this.benchmarks.bibtex_refs : [];
    const items =
      refs.length > 0
        ? refs
            .filter(isRecord)
            .map(
              (r) =>
                `<div class="xrb-ref-item"><strong class="mono">${escapeHtml(String(r.key ?? ''))}</strong> <span>${escapeHtml(String(r.citation ?? ''))}</span></div>`,
            )
            .join('')
        : `<div class="xrb-ref-item">Shakura &amp; Sunyaev (1973); Novikov &amp; Thorne (1973); Bardeen, Press &amp; Teukolsky (1972); Fabian et al. (1989); Laor (1991); Reynolds (2021); Fender, Belloni &amp; Gallo (2004); Merloni, Heinz &amp; di Matteo (2003); Miller-Jones et al. (2021); Kara et al. (2019).</div>`;

    this.refsCardEl.innerHTML = `
      <div class="xrb-diag-head">
        <span class="xrb-diag-title">Literature &amp; Relativistic Model Provenance</span>
      </div>
      <div class="xrb-refs-list">${items}</div>
    `;
  }

  private renderActiveTabVisuals(): void {
    if (!this.data) return;
    if (this.activeTab === 'feka') {
      this.drawFeKaPlot();
      this.drawKerrSpinPlot();
    } else if (this.activeTab === 'sed') {
      this.drawSedPlot();
      this.drawRadialPlot();
    } else if (this.activeTab === 'hid') {
      this.drawHidPlot();
      this.drawFundamentalPlanePlot();
    }
  }

  // -------------------------------------------------------------------------
  // Tab 1A: Relativistic Fe K-alpha Diskline Profile (2.5 - 8.5 keV)
  // -------------------------------------------------------------------------

  private drawFeKaPlot(): void {
    const d = this.data;
    if (!d || !this.fekaCanvas) return;
    const setup = setupHiDpiCanvas(this.fekaCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();
    const profile = Array.isArray(d.fe_line_profile)
      ? d.fe_line_profile.filter((p) => isRecord(p) && isFiniteNum(p.energy_kev))
      : [];

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    const padL = 56;
    const padR = 22;
    const padT = 36;
    const padB = 46;
    const pw = Math.max(80, w - padL - padR);
    const ph = Math.max(80, h - padT - padB);

    const eMin = 2.5;
    const eMax = 8.5;
    const yMin = 0.0;
    const yMax = 1.15;

    const xOf = (e: number) => padL + ((e - eMin) / (eMax - eMin)) * pw;
    const yOf = (f: number) => padT + ph - ((f - yMin) / (yMax - yMin)) * ph;

    // Panel backdrop
    ctx.fillStyle = th.panelBg;
    ctx.fillRect(padL, padT, pw, ph);

    // Gravitational red-wing shading (< 4.5 keV)
    const x45 = xOf(4.5);
    ctx.fillStyle = th.isLight ? 'rgba(190, 18, 60, 0.07)' : 'rgba(251, 113, 133, 0.08)';
    ctx.fillRect(padL, padT, x45 - padL, ph);

    // Grid lines
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (let e = 3; e <= 8; e += 1) {
      const x = xOf(e);
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + ph);
      ctx.stroke();
    }
    for (let f = 0.2; f <= 1.01; f += 0.2) {
      const y = yOf(f);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + pw, y);
      ctx.stroke();
    }

    // Rest-frame 6.40 keV line
    const xRest = xOf(6.40);
    ctx.save();
    ctx.strokeStyle = th.textMuted;
    ctx.setLineDash([4, 4]);
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(xRest, padT);
    ctx.lineTo(xRest, padT + ph);
    ctx.stroke();
    ctx.restore();

    ctx.fillStyle = th.textMuted;
    ctx.font = `600 10px ${UI_MONO}`;
    ctx.textAlign = 'center';
    ctx.fillText('Rest 6.40 keV', xRest, padT + 14);

    // Reference curves: Schwarzschild (a*=0) & High-spin Kerr (a*=0.98)
    if (this.showSpinRefs && profile.length > 0) {
      ctx.save();
      ctx.strokeStyle = th.violet;
      ctx.lineWidth = 1.8;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      let started = false;
      for (const p of profile) {
        if (!isFiniteNum(p.flux_schwarzschild_ref)) {
          started = false;
          continue;
        }
        const x = xOf(p.energy_kev);
        const y = yOf(p.flux_schwarzschild_ref);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();

      ctx.strokeStyle = th.cyan;
      ctx.lineWidth = 1.6;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      started = false;
      for (const p of profile) {
        if (!isFiniteNum(p.flux_high_spin_ref)) {
          started = false;
          continue;
        }
        const x = xOf(p.energy_kev);
        const y = yOf(p.flux_high_spin_ref);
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

    // Active Fe K-alpha filled curve
    const activeProfile = profile.filter((p) => isFiniteNum(p.flux_active));
    if (activeProfile.length > 0) {
      const grad = ctx.createLinearGradient(0, padT, 0, padT + ph);
      grad.addColorStop(0, th.isLight ? 'rgba(154, 101, 8, 0.28)' : 'rgba(234, 179, 8, 0.34)');
      grad.addColorStop(1, th.isLight ? 'rgba(154, 101, 8, 0.02)' : 'rgba(234, 179, 8, 0.02)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(xOf(activeProfile[0].energy_kev), yOf(0));
      for (const p of activeProfile) {
        ctx.lineTo(xOf(p.energy_kev), yOf(p.flux_active));
      }
      ctx.lineTo(xOf(activeProfile[activeProfile.length - 1].energy_kev), yOf(0));
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = th.accent;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      activeProfile.forEach((p, idx) => {
        const x = xOf(p.energy_kev);
        const y = yOf(p.flux_active);
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    }

    // Red-wing callout label
    ctx.fillStyle = th.rose;
    ctx.font = `600 10.5px ${UI_SANS}`;
    ctx.textAlign = 'left';
    ctx.fillText('Gravitational Red Wing (<4.5 keV)', padL + 8, padT + 20);
    ctx.font = `600 10px ${UI_MONO}`;
    ctx.fillText(
      `Active: ${safeScaledFixed(d.fe_red_wing_frac_active, 100, 1)}% vs a*=0: ${safeScaledFixed(d.fe_red_wing_frac_schwarzschild, 100, 1)}%`,
      padL + 8,
      padT + 35,
    );

    // Blue horn marker
    if (isFiniteNum(d.fe_blue_horn_kev)) {
      const xBlue = xOf(d.fe_blue_horn_kev);
      ctx.fillStyle = th.accent;
      ctx.beginPath();
      ctx.arc(xBlue, yOf(1.0), 4.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.font = `600 10px ${UI_MONO}`;
      ctx.textAlign = xBlue > padL + pw - 95 ? 'right' : 'left';
      const blueLblX = xBlue > padL + pw - 95 ? xBlue - 8 : xBlue + 8;
      ctx.fillText(`Blue Horn ${d.fe_blue_horn_kev.toFixed(2)} keV`, blueLblX, yOf(1.0) - 6);
    }

    // Legend box (top-right inside plot or header bar)
    const legY = 18;
    ctx.font = `600 10px ${UI_SANS}`;
    ctx.textAlign = 'left';
    let lx = padL;
    const drawLegItem = (color: string, label: string, dashed: boolean) => {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.2;
      if (dashed) ctx.setLineDash([5, 3]);
      ctx.beginPath();
      ctx.moveTo(lx, legY - 3);
      ctx.lineTo(lx + 16, legY - 3);
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = th.textSec;
      ctx.fillText(label, lx + 20, legY);
      lx += ctx.measureText(label).width + 32;
    };
    drawLegItem(th.accent, `Active (a* = ${safeFixed(d.spin_a, 2)})`, false);
    if (this.showSpinRefs) {
      drawLegItem(th.cyan, 'Kerr a* = +0.98', true);
      drawLegItem(th.violet, 'Schwarzschild a* = 0', true);
    }

    // Frame & Axes ticks
    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, pw, ph);

    ctx.fillStyle = th.textSec;
    ctx.font = `10.5px ${UI_MONO}`;
    ctx.textAlign = 'center';
    for (let e = 2.5; e <= 8.51; e += 1.0) {
      const x = xOf(e);
      ctx.fillText(e.toFixed(1), x, padT + ph + 16);
    }
    ctx.textAlign = 'right';
    for (let f = 0; f <= 1.01; f += 0.2) {
      ctx.fillText(f.toFixed(1), padL - 7, yOf(f) + 3.5);
    }

    ctx.fillStyle = th.text;
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('Observed Photon Energy E (keV)', padL + pw / 2, h - 10);

    ctx.save();
    ctx.translate(15, padT + ph / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Normalized Relativistic Fe Kα Energy Flux F_{E}', 0, 0, {
      align: 'center',
      color: th.text,
      size: 11,
      weight: 600,
    });
    ctx.restore();
  }

  // -------------------------------------------------------------------------
  // Tab 1B: Kerr r_ISCO(a*), Horizon r_+(a*) & Radiative Efficiency eta(a*)
  // -------------------------------------------------------------------------

  private drawKerrSpinPlot(): void {
    const d = this.data;
    if (!d || !this.kerrCanvas) return;
    const setup = setupHiDpiCanvas(this.kerrCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();
    const spinCurve = Array.isArray(d.kerr_spin_curve)
      ? d.kerr_spin_curve.filter((p) => isRecord(p) && isFiniteNum(p.spin_a))
      : [];

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    const padL = 54;
    const padR = 54;
    const padT = 36;
    const padB = 46;
    const pw = Math.max(80, w - padL - padR);
    const ph = Math.max(80, h - padT - padB);

    const xOf = (a: number) => padL + ((a + 1.0) / 2.0) * pw;
    const yOfR = (r: number) => padT + ph - (r / 9.6) * ph;
    const yOfEta = (etaPct: number) => padT + ph - (etaPct / 38.0) * ph;

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(padL, padT, pw, ph);

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (const a of [-0.5, 0.0, 0.5]) {
      const x = xOf(a);
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + ph);
      ctx.stroke();
    }
    for (const r of [2, 4, 6, 8]) {
      const y = yOfR(r);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + pw, y);
      ctx.stroke();
    }

    const horizonPts = spinCurve.filter((p) => isFiniteNum(p.r_horizon_rg));
    if (horizonPts.length > 0) {
      // Event Horizon shaded forbidden interior
      ctx.fillStyle = th.isLight ? 'rgba(17, 19, 24, 0.10)' : 'rgba(148, 163, 184, 0.14)';
      ctx.beginPath();
      ctx.moveTo(xOf(horizonPts[0].spin_a), yOfR(0));
      for (const p of horizonPts) {
        ctx.lineTo(xOf(p.spin_a), yOfR(p.r_horizon_rg));
      }
      ctx.lineTo(xOf(horizonPts[horizonPts.length - 1].spin_a), yOfR(0));
      ctx.closePath();
      ctx.fill();

      // Horizon line
      ctx.strokeStyle = th.slate;
      ctx.lineWidth = 1.6;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      horizonPts.forEach((p, i) => {
        const x = xOf(p.spin_a);
        const y = yOfR(p.r_horizon_rg);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // r_ISCO(a*) curve
    ctx.strokeStyle = th.cyan;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    let started = false;
    for (const p of spinCurve) {
      if (!isFiniteNum(p.r_isco_rg)) {
        started = false;
        continue;
      }
      const x = xOf(p.spin_a);
      const y = yOfR(p.r_isco_rg);
      if (!started) {
        ctx.moveTo(x, y);
        started = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();

    // Radiative efficiency eta(a*) curve
    ctx.strokeStyle = th.emerald;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    started = false;
    for (const p of spinCurve) {
      if (!isFiniteNum(p.eta_efficiency)) {
        started = false;
        continue;
      }
      const x = xOf(p.spin_a);
      const y = yOfEta(p.eta_efficiency * 100.0);
      if (!started) {
        ctx.moveTo(x, y);
        started = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();

    // Active spin vertical guide + highlight dots
    if (isFiniteNum(d.spin_a)) {
      const xAct = xOf(d.spin_a);
      ctx.save();
      ctx.strokeStyle = th.accent;
      ctx.setLineDash([3, 3]);
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(xAct, padT);
      ctx.lineTo(xAct, padT + ph);
      ctx.stroke();
      ctx.restore();

      if (isFiniteNum(d.r_isco_rg)) {
        ctx.fillStyle = th.cyan;
        ctx.beginPath();
        ctx.arc(xAct, yOfR(d.r_isco_rg), 5, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = th.bg;
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }

      if (isFiniteNum(d.eta_efficiency)) {
        ctx.fillStyle = th.emerald;
        ctx.beginPath();
        ctx.arc(xAct, yOfEta(d.eta_efficiency * 100.0), 5, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = th.bg;
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
    }

    // Schwarzschild anchor label (a*=0, r_ISCO=6.0)
    const x0 = xOf(0.0);
    const y6 = yOfR(6.0);
    ctx.fillStyle = th.textMuted;
    ctx.beginPath();
    ctx.arc(x0, y6, 3.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.font = `10px ${UI_MONO}`;
    ctx.textAlign = 'left';
    ctx.fillText('Schwarzschild: 6.00 rg, 5.72%', x0 + 6, y6 - 6);

    ctx.fillStyle = th.textMuted;
    ctx.font = `600 10px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('Event Horizon r+(a*)', xOf(-0.2), yOfR(0.85));

    // Legend
    const legY = 18;
    ctx.font = `600 10px ${UI_SANS}`;
    ctx.textAlign = 'left';
    let lx = padL;
    const drawLeg = (col: string, txt: string, dashed = false) => {
      ctx.save();
      ctx.strokeStyle = col;
      ctx.lineWidth = 2.2;
      if (dashed) ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(lx, legY - 3);
      ctx.lineTo(lx + 15, legY - 3);
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = th.textSec;
      ctx.fillText(txt, lx + 19, legY);
      lx += ctx.measureText(txt).width + 30;
    };
    drawLeg(th.cyan, 'r(ISCO) [rg]');
    drawLeg(th.emerald, 'Efficiency η [%]');
    drawLeg(th.slate, 'Horizon r+', true);

    // Frame & Ticks
    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, pw, ph);

    ctx.fillStyle = th.textSec;
    ctx.font = `10.5px ${UI_MONO}`;
    ctx.textAlign = 'center';
    for (const a of [-1.0, -0.5, 0.0, 0.5, 1.0]) {
      ctx.fillText(a.toFixed(1), xOf(a), padT + ph + 16);
    }
    ctx.textAlign = 'right';
    ctx.fillStyle = th.cyan;
    for (const r of [0, 2, 4, 6, 8]) {
      ctx.fillText(`${r}`, padL - 7, yOfR(r) + 3.5);
    }
    ctx.textAlign = 'left';
    ctx.fillStyle = th.emerald;
    for (const ep of [0, 10, 20, 30]) {
      ctx.fillText(`${ep}%`, padL + pw + 7, yOfEta(ep) + 3.5);
    }

    ctx.fillStyle = th.text;
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('Dimensionless Kerr Spin a* (Retrograde < 0 < Prograde)', padL + pw / 2, h - 10);

    ctx.save();
    ctx.fillStyle = th.cyan;
    ctx.translate(15, padT + ph / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText('ISCO & Horizon Radius (r / rg)', 0, 0);
    ctx.restore();

    ctx.save();
    ctx.fillStyle = th.emerald;
    ctx.translate(w - 13, padT + ph / 2);
    ctx.rotate(Math.PI / 2);
    ctx.fillText('Novikov-Thorne Efficiency η (%)', 0, 0);
    ctx.restore();
  }

  // -------------------------------------------------------------------------
  // Tab 2A: Broadband X-Ray SED (0.5 - 200 keV)
  // -------------------------------------------------------------------------

  private drawSedPlot(): void {
    const d = this.data;
    if (!d || !this.sedCanvas || !Array.isArray(d.sed)) return;
    const sedPts = d.sed.filter((p) => isRecord(p) && isFiniteNum(p.energy_kev) && p.energy_kev > 0);
    if (sedPts.length === 0) return;
    const setup = setupHiDpiCanvas(this.sedCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    const padL = 62;
    const padR = 20;
    const padT = 38;
    const padB = 46;
    const pw = Math.max(80, w - padL - padR);
    const ph = Math.max(80, h - padT - padB);

    const logEmin = Math.log10(0.5);
    const logEmax = Math.log10(200.0);

    let maxLogF = -20;
    for (const p of sedPts) {
      const unabs = isFiniteNum(p.ef_e_total_unabs) ? p.ef_e_total_unabs : 0;
      const abs = isFiniteNum(p.ef_e_total_abs) ? p.ef_e_total_abs : 0;
      const top = Math.max(unabs, abs, 1e-22);
      if (Number.isFinite(top) && top > 0) {
        maxLogF = Math.max(maxLogF, Math.log10(top));
      }
    }
    if (!Number.isFinite(maxLogF)) maxLogF = -10;
    const yTop = Math.ceil(maxLogF + 0.35);
    const yBot = yTop - 3.6;

    const xOf = (e: number) => padL + ((Math.log10(e) - logEmin) / (logEmax - logEmin)) * pw;
    const yOf = (logF: number) => padT + ph - ((logF - yBot) / (yTop - yBot)) * ph;

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(padL, padT, pw, ph);

    // Observatory passband ribbons
    if (this.showPassbands) {
      const drawBand = (e0: number, e1: number, label: string, color: string, row: number) => {
        const x0 = xOf(e0);
        const x1 = xOf(e1);
        const by = padT + 4 + row * 15;
        ctx.fillStyle = color;
        ctx.fillRect(x0, by, x1 - x0, 12);
        ctx.fillStyle = th.text;
        ctx.font = `600 9px ${UI_MONO}`;
        ctx.textAlign = 'center';
        ctx.fillText(label, (x0 + x1) / 2, by + 9);
      };
      drawBand(0.5, 12.0, 'NICER / XRISM (0.5-12 keV)', th.isLight ? 'rgba(3,105,161,0.14)' : 'rgba(56,189,248,0.16)', 0);
      drawBand(3.0, 79.0, 'NuSTAR (3-79 keV)', th.isLight ? 'rgba(109,40,217,0.14)' : 'rgba(167,139,250,0.18)', 1);
    }

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (const e of [0.5, 1, 2, 5, 10, 20, 50, 100, 200]) {
      const x = xOf(e);
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + ph);
      ctx.stroke();
    }
    for (let lf = Math.ceil(yBot); lf <= yTop; lf += 1) {
      const y = yOf(lf);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + pw, y);
      ctx.stroke();
    }

    // Clip to plot area
    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, pw, ph);
    ctx.clip();

    const drawCurve = (
      getter: (p: BroadbandSedPoint) => number,
      color: string,
      width: number,
      dashed = false,
    ) => {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      if (dashed) ctx.setLineDash([5, 4]);
      ctx.beginPath();
      let started = false;
      for (const p of sedPts) {
        const val = getter(p);
        if (!isFiniteNum(val) || val <= 1e-25) {
          started = false;
          continue;
        }
        const lf = Math.log10(val);
        if (!Number.isFinite(lf)) {
          started = false;
          continue;
        }
        const x = xOf(p.energy_kev);
        const y = yOf(Math.max(yBot - 0.5, lf));
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
      ctx.restore();
    };

    drawCurve((p) => p.ef_e_disk, th.cyan, 1.9);
    drawCurve((p) => p.ef_e_corona, th.orange, 1.9);
    drawCurve((p) => p.ef_e_reflection, th.violet, 1.9);
    if (this.showIsmAbs) {
      drawCurve((p) => p.ef_e_total_unabs, th.slate, 1.4, true);
      drawCurve((p) => p.ef_e_total_abs, th.accent, 2.5);
    } else {
      drawCurve((p) => p.ef_e_total_unabs, th.accent, 2.5);
    }

    // Annotate Compton hump (25-35 keV)
    const xHump = xOf(28.0);
    ctx.fillStyle = th.violet;
    ctx.font = `600 9.5px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('Compton Hump', xHump, padT + ph - 10);

    ctx.restore();

    // Legend
    const legY = 18;
    ctx.font = `600 9.8px ${UI_SANS}`;
    ctx.textAlign = 'left';
    let lx = padL;
    const drawLeg = (col: string, txt: string) => {
      ctx.strokeStyle = col;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(lx, legY - 3);
      ctx.lineTo(lx + 13, legY - 3);
      ctx.stroke();
      ctx.fillStyle = th.textSec;
      ctx.fillText(txt, lx + 17, legY);
      lx += ctx.measureText(txt).width + 24;
    };
    drawLeg(th.accent, this.showIsmAbs ? 'Total (Abs)' : 'Total');
    drawLeg(th.cyan, 'Diskbb');
    drawLeg(th.orange, 'Corona');
    drawLeg(th.violet, 'Reflection + Fe Kα');

    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, pw, ph);

    ctx.fillStyle = th.textSec;
    ctx.font = `10.5px ${UI_MONO}`;
    ctx.textAlign = 'center';
    for (const e of [0.5, 1, 2, 5, 10, 20, 50, 100, 200]) {
      ctx.fillText(String(e), xOf(e), padT + ph + 16);
    }
    ctx.textAlign = 'right';
    for (let lf = Math.ceil(yBot); lf <= yTop; lf += 1) {
      ctx.fillText(`1e${lf}`, padL - 6, yOf(lf) + 3.5);
    }

    ctx.fillStyle = th.text;
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('Photon Energy E (keV)', padL + pw / 2, h - 10);

    ctx.save();
    ctx.translate(15, padT + ph / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'E F(E) [erg s^{-1} cm^{-2}]', 0, 0, {
      align: 'center',
      color: th.text,
      size: 11,
      weight: 600,
    });
    ctx.restore();
  }

  // -------------------------------------------------------------------------
  // Tab 2B: Radial Disk Temperature kT(r) & Emissivity epsilon(r)
  // -------------------------------------------------------------------------

  private drawRadialPlot(): void {
    const d = this.data;
    if (!d || !this.radialCanvas || !Array.isArray(d.disk_radial_profile)) return;
    const radialPts = d.disk_radial_profile.filter(
      (p) => isRecord(p) && isFiniteNum(p.r_rg) && p.r_rg > 0,
    );
    if (radialPts.length === 0) return;
    const setup = setupHiDpiCanvas(this.radialCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    const padL = 56;
    const padR = 54;
    const padT = 38;
    const padB = 46;
    const pw = Math.max(80, w - padL - padR);
    const ph = Math.max(80, h - padT - padB);

    let rMin = Infinity;
    let rMax = -Infinity;
    let maxKt = 0.2;
    for (const p of radialPts) {
      if (p.r_rg < rMin) rMin = p.r_rg;
      if (p.r_rg > rMax) rMax = p.r_rg;
      if (isFiniteNum(p.kt_col_kev) && p.kt_col_kev > maxKt) maxKt = p.kt_col_kev;
    }
    const logRmin = Math.log10(Math.max(1.0, rMin * 0.9));
    const logRmaxRaw = Math.log10(Math.max(rMax, rMin * 1.1));
    const logRmax = logRmaxRaw > logRmin ? logRmaxRaw : logRmin + 1.0;
    const ktTop = Math.max(0.5, Math.ceil(maxKt * 1.2 * 5) / 5);

    const xOf = (r: number) => padL + ((Math.log10(Math.max(1e-3, r)) - logRmin) / (logRmax - logRmin)) * pw;
    const yOfT = (kt: number) => padT + ph - (kt / ktTop) * ph;
    const yOfLogEm = (logEm: number) => padT + ph - ((logEm + 6.0) / 6.2) * ph;

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(padL, padT, pw, ph);

    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (const r of [2, 5, 10, 20, 50, 100, 200]) {
      if (r >= Math.pow(10, logRmin) && r <= rMax) {
        const x = xOf(r);
        ctx.beginPath();
        ctx.moveTo(x, padT);
        ctx.lineTo(x, padT + ph);
        ctx.stroke();
      }
    }
    for (let i = 1; i <= 4; i++) {
      const y = padT + (ph * i) / 5;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + pw, y);
      ctx.stroke();
    }

    // Clip curves
    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, pw, ph);
    ctx.clip();

    // Emissivity curve (log10)
    ctx.strokeStyle = th.violet;
    ctx.lineWidth = 2.0;
    ctx.setLineDash([5, 3]);
    ctx.beginPath();
    let started = false;
    for (const p of radialPts) {
      if (!isFiniteNum(p.emissivity_norm)) {
        started = false;
        continue;
      }
      const x = xOf(p.r_rg);
      const y = yOfLogEm(Math.max(-6.0, Math.log10(Math.max(1e-8, p.emissivity_norm))));
      if (!started) {
        ctx.moveTo(x, y);
        started = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();
    ctx.setLineDash([]);

    // Effective temperature kT_eff
    ctx.strokeStyle = th.teal;
    ctx.lineWidth = 1.7;
    ctx.beginPath();
    started = false;
    for (const p of radialPts) {
      if (!isFiniteNum(p.kt_eff_kev)) {
        started = false;
        continue;
      }
      const x = xOf(p.r_rg);
      const y = yOfT(p.kt_eff_kev);
      if (!started) {
        ctx.moveTo(x, y);
        started = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();

    // Color-corrected temperature kT_col
    ctx.strokeStyle = th.cyan;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    started = false;
    for (const p of radialPts) {
      if (!isFiniteNum(p.kt_col_kev)) {
        started = false;
        continue;
      }
      const x = xOf(p.r_rg);
      const y = yOfT(p.kt_col_kev);
      if (!started) {
        ctx.moveTo(x, y);
        started = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();

    // Inner edge vertical marker
    if (isFiniteNum(d.r_in_rg) && d.r_in_rg > 0) {
      const xIn = xOf(d.r_in_rg);
      ctx.strokeStyle = th.accent;
      ctx.setLineDash([3, 3]);
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.moveTo(xIn, padT);
      ctx.lineTo(xIn, padT + ph);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = th.accent;
      ctx.font = `600 9.5px ${UI_MONO}`;
      ctx.textAlign = 'left';
      ctx.fillText(`r(in) = ${d.r_in_rg.toFixed(2)} rg`, xIn + 5, padT + 15);
    }

    ctx.restore();

    // Legend
    const legY = 18;
    ctx.font = `600 9.8px ${UI_SANS}`;
    ctx.textAlign = 'left';
    let lx = padL;
    const drawLeg = (col: string, txt: string, dashed = false) => {
      ctx.save();
      ctx.strokeStyle = col;
      ctx.lineWidth = 2.2;
      if (dashed) ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(lx, legY - 3);
      ctx.lineTo(lx + 14, legY - 3);
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = th.textSec;
      ctx.fillText(txt, lx + 18, legY);
      lx += ctx.measureText(txt).width + 26;
    };
    drawLeg(th.cyan, 'kT col (f=1.7)');
    drawLeg(th.teal, 'kT eff');
    drawLeg(th.violet, 'log ε(r)', true);

    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, pw, ph);

    ctx.fillStyle = th.textSec;
    ctx.font = `10.5px ${UI_MONO}`;
    ctx.textAlign = 'center';
    for (const r of [2, 5, 10, 20, 50, 100, 200]) {
      if (r >= Math.pow(10, logRmin) && r <= rMax) {
        ctx.fillText(`${r}`, xOf(r), padT + ph + 16);
      }
    }
    ctx.textAlign = 'right';
    ctx.fillStyle = th.cyan;
    for (let i = 0; i <= 4; i++) {
      const v = (ktTop * i) / 4;
      ctx.fillText(v.toFixed(2), padL - 7, yOfT(v) + 3.5);
    }
    ctx.textAlign = 'left';
    ctx.fillStyle = th.violet;
    for (const le of [-6, -4, -2, 0]) {
      ctx.fillText(`1e${le}`, padL + pw + 6, yOfLogEm(le) + 3.5);
    }

    ctx.fillStyle = th.text;
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('Accretion Disk Radius r / rg', padL + pw / 2, h - 10);

    ctx.save();
    ctx.fillStyle = th.cyan;
    ctx.translate(14, padT + ph / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText('Disk Temperature kT (keV)', 0, 0);
    ctx.restore();

    ctx.save();
    ctx.fillStyle = th.violet;
    ctx.translate(w - 13, padT + ph / 2);
    ctx.rotate(Math.PI / 2);
    ctx.fillText('Normalized Emissivity ε(r)', 0, 0);
    ctx.restore();
  }

  // -------------------------------------------------------------------------
  // Tab 3A: Hardness-Intensity Q-Diagram (HID "Turtle-Head")
  // -------------------------------------------------------------------------

  private drawHidPlot(): void {
    const d = this.data;
    if (!d || !this.hidCanvas || !Array.isArray(d.hid_track)) return;
    const track = d.hid_track.filter(
      (pt) => isRecord(pt) && isFiniteNum(pt.hardness_ratio) && isFiniteNum(pt.edd_2_10),
    );
    if (track.length === 0) return;
    const setup = setupHiDpiCanvas(this.hidCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    const padL = 62;
    const padR = 22;
    const padT = 36;
    const padB = 46;
    const pw = Math.max(80, w - padL - padR);
    const ph = Math.max(80, h - padT - padB);

    const logHrMin = Math.log10(0.04);
    const logHrMax = Math.log10(1.65);

    const eddMin = -3.7;
    const eddMax = -0.15;

    const xOf = (hr: number) =>
      padL + ((Math.log10(Math.max(0.04, hr)) - logHrMin) / (logHrMax - logHrMin)) * pw;
    const yOfEdd = (logEdd: number) =>
      padT + ph - ((logEdd - eddMin) / (eddMax - eddMin)) * ph;

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(padL, padT, pw, ph);

    // Jet Line shading (HR = 0.42 default)
    const jetHr =
      isFiniteNum(this.benchmarks?.hid_jet_line_hr) && this.benchmarks!.hid_jet_line_hr > 0
        ? this.benchmarks!.hid_jet_line_hr
        : 0.42;
    const xJet = xOf(jetHr);
    ctx.fillStyle = th.isLight ? 'rgba(194, 65, 12, 0.06)' : 'rgba(251, 146, 60, 0.08)';
    ctx.fillRect(xJet, padT, padL + pw - xJet, ph);
    ctx.fillStyle = th.isLight ? 'rgba(3, 105, 161, 0.05)' : 'rgba(56, 189, 248, 0.06)';
    ctx.fillRect(padL, padT, xJet - padL, ph);

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (const hr of [0.05, 0.1, 0.2, 0.4, 0.8, 1.2]) {
      const x = xOf(hr);
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + ph);
      ctx.stroke();
    }
    for (const le of [-3.5, -3.0, -2.5, -2.0, -1.5, -1.0, -0.5]) {
      const y = yOfEdd(le);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + pw, y);
      ctx.stroke();
    }

    // Jet Line dashed rule
    ctx.save();
    ctx.strokeStyle = th.rose;
    ctx.lineWidth = 1.8;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.moveTo(xJet, padT);
    ctx.lineTo(xJet, padT + ph);
    ctx.stroke();
    ctx.restore();

    ctx.fillStyle = th.rose;
    ctx.font = `700 10px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText(`JET LINE (HR = ${jetHr.toFixed(2)})`, xJet, padT + 14);

    ctx.fillStyle = th.cyan;
    ctx.font = `600 9.5px ${UI_SANS}`;
    ctx.textAlign = 'left';
    ctx.fillText('Jet Quenched (Thermal Disk)', padL + 8, padT + 28);

    ctx.fillStyle = th.orange;
    ctx.textAlign = 'right';
    ctx.fillText('Steady Compact Radio Jet', padL + pw - 8, padT + 28);

    // Canonical counter-clockwise Q-loop
    ctx.strokeStyle = th.textSec;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    track.forEach((pt, idx) => {
      const x = xOf(pt.hardness_ratio);
      const y = yOfEdd(Math.log10(Math.max(1e-5, pt.edd_2_10)));
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Directional arrowheads along counter-clockwise Q-track
    const arrowIndices = [10, 26, 44, 62];
    for (const idx of arrowIndices) {
      if (idx + 1 >= track.length) continue;
      const p0 = track[idx];
      const p1 = track[idx + 1];
      const x0 = xOf(p0.hardness_ratio);
      const y0 = yOfEdd(Math.log10(Math.max(1e-5, p0.edd_2_10)));
      const x1 = xOf(p1.hardness_ratio);
      const y1 = yOfEdd(Math.log10(Math.max(1e-5, p1.edd_2_10)));
      if (!Number.isFinite(x0) || !Number.isFinite(y0) || !Number.isFinite(x1) || !Number.isFinite(y1)) continue;
      const ang = Math.atan2(y1 - y0, x1 - x0);
      ctx.fillStyle = th.textSec;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x1 - 8 * Math.cos(ang - 0.45), y1 - 8 * Math.sin(ang - 0.45));
      ctx.lineTo(x1 - 8 * Math.cos(ang + 0.45), y1 - 8 * Math.sin(ang + 0.45));
      ctx.closePath();
      ctx.fill();
    }

    // State branch annotations
    ctx.fillStyle = th.textMuted;
    ctx.font = `600 9.5px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('High/Soft', xOf(0.11), yOfEdd(-1.05));
    ctx.fillText('Low/Hard', xOf(1.10), yOfEdd(-1.60));
    ctx.fillText('HIMS / SIMS', xOf(0.35), yOfEdd(-0.48));
    ctx.fillText('Hysteresis Return', xOf(0.36), yOfEdd(-2.06));
    ctx.fillText('Quiescent', xOf(0.95), yOfEdd(-3.55));

    // Active source state marker
    if (isFiniteNum(d.log10_lx_2_10) && isFiniteNum(d.l_edd_erg_s) && d.l_edd_erg_s > 0 && isFiniteNum(d.hardness_ratio)) {
      const lEddRatio = Math.max(1e-4, Math.pow(10, d.log10_lx_2_10) / d.l_edd_erg_s);
      if (Number.isFinite(lEddRatio) && lEddRatio > 0) {
        const xAct = xOf(Math.min(1.55, Math.max(0.045, d.hardness_ratio)));
        const yAct = yOfEdd(Math.min(eddMax - 0.08, Math.max(eddMin + 0.08, Math.log10(lEddRatio))));

        ctx.fillStyle = th.isLight ? 'rgba(154, 101, 8, 0.22)' : 'rgba(234, 179, 8, 0.28)';
        ctx.beginPath();
        ctx.arc(xAct, yAct, 12, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = th.accent;
        ctx.beginPath();
        ctx.arc(xAct, yAct, 6, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = th.bg;
        ctx.lineWidth = 1.8;
        ctx.stroke();

        ctx.fillStyle = th.text;
        ctx.font = `700 10px ${UI_SANS}`;
        ctx.textAlign = xAct > padL + pw * 0.65 ? 'right' : 'left';
        const lblX = xAct > padL + pw * 0.65 ? xAct - 12 : xAct + 12;
        const shortName = String(d.preset_name ?? '').split(' (')[0] || 'Active';
        ctx.fillText(`${shortName} (${String(d.spectral_state ?? '—')})`, lblX, yAct - 4);
      }
    }

    // Frame & Ticks
    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, pw, ph);

    ctx.fillStyle = th.textSec;
    ctx.font = `10.5px ${UI_MONO}`;
    ctx.textAlign = 'center';
    for (const hr of [0.05, 0.1, 0.2, 0.4, 0.8, 1.4]) {
      ctx.fillText(String(hr), xOf(hr), padT + ph + 16);
    }
    ctx.textAlign = 'right';
    for (const le of [-3.5, -3.0, -2.5, -2.0, -1.5, -1.0, -0.5]) {
      drawMathText(ctx, `10^{${le.toFixed(1)}}`, padL - 6, yOfEdd(le) + 3.5, {
        align: 'right',
        color: th.textSec,
        size: 10.5,
        family: UI_MONO,
      });
    }

    ctx.fillStyle = th.text;
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('X-Ray Hardness Ratio F(6-10 keV) / F(2-6 keV)', padL + pw / 2, h - 10);

    ctx.save();
    ctx.translate(14, padT + ph / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText('2-10 keV Eddington Fraction L(2-10) / L(Edd)', 0, 0);
    ctx.restore();
  }

  // -------------------------------------------------------------------------
  // Tab 3B: Merloni+03 / Plotkin+12 Radio/X-Ray Fundamental Plane
  // -------------------------------------------------------------------------

  private drawFundamentalPlanePlot(): void {
    const d = this.data;
    if (!d || !this.fpCanvas) return;
    const setup = setupHiDpiCanvas(this.fpCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();
    const anchors = Array.isArray(d.fundamental_plane_anchors)
      ? d.fundamental_plane_anchors.filter(
          (a) => isRecord(a) && isFiniteNum(a.fp_x_combo) && isFiniteNum(a.log10_lr_erg_s),
        )
      : [];

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    const padL = 56;
    const padR = 22;
    const padT = 36;
    const padB = 46;
    const pw = Math.max(80, w - padL - padR);
    const ph = Math.max(80, h - padT - padB);

    const vMin = 25.5;
    const vMax = 41.5;

    const xOf = (v: number) => padL + ((v - vMin) / (vMax - vMin)) * pw;
    const yOf = (v: number) => padT + ph - ((v - vMin) / (vMax - vMin)) * ph;

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(padL, padT, pw, ph);

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (let v = 26; v <= 41; v += 3) {
      const x = xOf(v);
      const y = yOf(v);
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + ph);
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + pw, y);
      ctx.stroke();
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, pw, ph);
    ctx.clip();

    // +/- 0.88 dex Merloni+03 scatter band around 1:1 line
    const scatter = 0.88;
    ctx.fillStyle = th.isLight ? 'rgba(3, 105, 161, 0.10)' : 'rgba(56, 189, 248, 0.12)';
    ctx.beginPath();
    ctx.moveTo(xOf(vMin), yOf(vMin + scatter));
    ctx.lineTo(xOf(vMax), yOf(vMax + scatter));
    ctx.lineTo(xOf(vMax), yOf(vMax - scatter));
    ctx.lineTo(xOf(vMin), yOf(vMin - scatter));
    ctx.closePath();
    ctx.fill();

    // Exact 1:1 Fundamental Plane relation
    ctx.strokeStyle = th.cyan;
    ctx.lineWidth = 2.0;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.moveTo(xOf(vMin), yOf(vMin));
    ctx.lineTo(xOf(vMax), yOf(vMax));
    ctx.stroke();
    ctx.setLineDash([]);

    // Observational anchors
    const classColor = (cls: string): string => {
      if (cls === 'BHXRB') return th.orange;
      if (cls === 'IMBH') return th.emerald;
      return th.violet;
    };

    for (const a of anchors) {
      const x = xOf(a.fp_x_combo);
      const y = yOf(a.log10_lr_erg_s);
      ctx.fillStyle = classColor(String(a.class_name ?? ''));
      ctx.beginPath();
      ctx.arc(x, y, 4.3, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = th.bg;
      ctx.lineWidth = 1.2;
      ctx.stroke();

      // Clean non-overlapping label subset for iconic anchors
      if (['cyg_x1', 'v404_cyg', 'hlx1', 'sgr_a', 'm87', 'cen_a'].includes(String(a.id ?? ''))) {
        ctx.fillStyle = th.textSec;
        ctx.font = `600 9.5px ${UI_SANS}`;
        const alignRight = a.id === 'm87' || a.id === 'cen_a';
        ctx.textAlign = alignRight ? 'right' : 'left';
        const dx = alignRight ? -7 : 8;
        const dy = a.id === 'sgr_a' ? -6 : a.id === 'cyg_x1' ? 11 : 3;
        ctx.fillText(String(a.name ?? ''), x + dx, y + dy);
      }
    }

    // Active BHXRB point (and quenched arrow if in soft state)
    if (isFiniteNum(d.fp_x_combo) && isFiniteNum(d.log10_lr_state_5ghz)) {
      const xAct = xOf(d.fp_x_combo);
      const yState = yOf(d.log10_lr_state_5ghz);

      if (isFiniteNum(d.log10_lr_fp_5ghz) && Math.abs(d.log10_lr_state_5ghz - d.log10_lr_fp_5ghz) > 0.3) {
        const yFp = yOf(d.log10_lr_fp_5ghz);
        ctx.strokeStyle = th.accent;
        ctx.lineWidth = 1.6;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(xAct, yFp);
        ctx.lineTo(xAct, yState);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      ctx.fillStyle = th.accent;
      ctx.beginPath();
      ctx.arc(xAct, yState, 6.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = th.bg;
      ctx.lineWidth = 1.8;
      ctx.stroke();

      ctx.fillStyle = th.accent;
      ctx.font = `700 10px ${UI_SANS}`;
      ctx.textAlign = 'right';
      ctx.fillText(
        `Active (${safeFixed(d.m_bh_msun, 1)} M☉)`,
        xAct - 10,
        yState - 6,
      );
    }

    ctx.restore();

    // Legend
    const legY = 18;
    ctx.font = `600 9.8px ${UI_SANS}`;
    ctx.textAlign = 'left';
    let lx = padL;
    const drawDotLeg = (col: string, txt: string) => {
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(lx + 4, legY - 3, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = th.textSec;
      ctx.fillText(txt, lx + 12, legY);
      lx += ctx.measureText(txt).width + 22;
    };
    drawDotLeg(th.accent, 'Active BHXRB');
    drawDotLeg(th.orange, 'BHXRBs (10 M☉)');
    drawDotLeg(th.emerald, 'IMBH');
    drawDotLeg(th.violet, 'LLAGN / SMBHs');

    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, pw, ph);

    ctx.fillStyle = th.textSec;
    ctx.font = `10.5px ${UI_MONO}`;
    ctx.textAlign = 'center';
    for (let v = 26; v <= 41; v += 3) {
      ctx.fillText(String(v), xOf(v), padT + ph + 16);
    }
    ctx.textAlign = 'right';
    for (let v = 26; v <= 41; v += 3) {
      ctx.fillText(String(v), padL - 7, yOf(v) + 3.5);
    }

    ctx.fillStyle = th.text;
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('0.60 log Lx + 0.78 log(M / M☉) + 7.33 (Merloni+03)', padL + pw / 2, h - 10);

    ctx.save();
    ctx.translate(14, padT + ph / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'log_{10} L(5 GHz Radio) [erg s^{-1}]', 0, 0, {
      align: 'center',
      color: th.text,
      size: 11,
      weight: 600,
    });
    ctx.restore();
  }

}
