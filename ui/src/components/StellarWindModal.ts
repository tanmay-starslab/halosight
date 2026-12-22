import '../styles/stellar-wind-modal.css';
import { API_BASE } from '../api/client';
import { store } from '../state/store';
import { drawMathText, escapeHtml } from '../utils/mathFormat';
import { safeFixed } from '../utils/safeFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { bindBackdropClickGuard } from '../lib/modalOverlayGuard';
import { setupHiDpiCanvas } from '../utils/canvasHiDpi';
import { downloadTextFile } from '../lib/exportUtils';
import { UI_SANS } from '../utils/typography';
import { getPlotTheme } from '../utils/plotTheme';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
export type StellarWindTabId = 'parker' | 'magnetopause' | 'photoevap' | 'benchmarks';
export type StellarWindPresetId =
  | 'earth_sun_1au'
  | 'trappist1e_m8v'
  | 'proxima_cen_b'
  | 'hd209458b_hj'
  | 'subneptune_valley';

interface ResolvedStellarWindParams {
  m_star_msun: number;
  r_star_rsun: number;
  l_bol_lsun: number;
  t_cor_mk: number;
  n0_cm3: number;
  b_star_gauss: number;
  p_rot_days: number;
  log10_lxuv_lbol_sat: number;
  age_gyr: number;
  a_orb_au: number;
  m_planet_mearth: number;
  r_core_rearth: number;
  f_env_init: number;
  b_planet_gauss: number;
  eps_xuv: number;
}

interface StellarWindSummary {
  c_s_kms: number;
  r_sonic_rstar: number;
  r_sonic_au: number;
  r_alfven_rstar: number;
  r_alfven_au: number;
  m_dot_star_msun_yr: number;
  m_dot_star_g_s: number;
  p_orb_days: number;
  v_orb_kms: number;
  v_wind_orbit_kms: number;
  v_rel_orbit_kms: number;
  v_alfven_orbit_kms: number;
  mach_sonic_orbit: number;
  mach_alfven_orbit: number;
  is_sub_alfvenic: boolean;
  n_wind_orbit_cm3: number;
  b_wind_orbit_nt: number;
  b_wind_orbit_gauss: number;
  parker_angle_deg: number;
  p_ram_orbit_dyn_cm2: number;
  p_ram_orbit_npa: number;
  p_ram_ratio_earth: number;
  p_mag_orbit_dyn_cm2: number;
  p_th_orbit_dyn_cm2: number;
  p_tot_orbit_dyn_cm2: number;
  plasma_beta_orbit: number;
  r_mp_rp: number;
  r_mp_rearth: number;
  magnetosphere_regime: string;
  l_xuv_now_erg_s: number;
  f_xuv_now_cgs: number;
  f_xuv_ratio_earth: number;
  r_hill_rearth: number;
  k_tide: number;
  m_dot_esc_now_g_s: number;
  m_dot_esc_peak_g_s: number;
  r_planet_init_rearth: number;
  r_planet_final_rearth: number;
  f_env_init: number;
  f_env_final: number;
  envelope_retained_pct: number;
  valley_status: string;
  max_parker_residual: number;
  habitability_score: number;
}

interface WindRadialPoint {
  r_rstar: number;
  r_au: number;
  v_wind_kms: number;
  v_alfven_kms: number;
  mach_sonic: number;
  mach_alfven: number;
  n_cm3: number;
  b_tot_gauss: number;
  b_r_gauss: number;
  b_phi_gauss: number;
  parker_angle_deg: number;
  p_ram_dyn_cm2: number;
  p_mag_dyn_cm2: number;
  p_th_dyn_cm2: number;
  parker_residual: number;
}

interface ParkerSpiralArm {
  arm_index: number;
  phi0_deg: number;
  points_au: [number, number][];
}

interface PhotoevapTrackPoint {
  t_gyr: number;
  l_xuv_erg_s: number;
  f_xuv_cgs: number;
  m_dot_esc_g_s: number;
  f_env: number;
  r_planet_rearth: number;
  k_tide: number;
  cumulative_mass_lost_mearth: number;
}

interface FultonPopulationPoint {
  p_orb_days: number;
  r_init_rearth: number;
  r_final_rearth: number;
  m_core_mearth: number;
  f_env_final: number;
  regime: string;
}

interface ValleyCurvePoint {
  p_orb_days: number;
  r_valley_rearth: number;
  r_lower_rearth: number;
  r_upper_rearth: number;
}

interface StellarWindBenchmarkRow {
  id: string;
  name: string;
  short_name: string;
  spectral_type: string;
  a_orb_au: number;
  p_orb_days: number;
  v_wind_kms: number;
  mach_alfven: number;
  is_sub_alfvenic: boolean;
  p_ram_ratio_earth: number;
  r_mp_rp: number;
  f_xuv_ratio_earth: number;
  m_dot_esc_now_g_s: number;
  r_init_rearth: number;
  r_final_rearth: number;
  envelope_retained_pct: number;
  valley_status: string;
  habitability_score: number;
  reference: string;
}

interface StellarWindResult {
  preset_id: string;
  preset_name: string;
  spectral_type: string;
  description: string;
  params: ResolvedStellarWindParams;
  summary: StellarWindSummary;
  radial_profile: WindRadialPoint[];
  spiral_arms: ParkerSpiralArm[];
  photoevap_track: PhotoevapTrackPoint[];
  fulton_population: FultonPopulationPoint[];
  valley_curve: ValleyCurvePoint[];
  benchmarks: StellarWindBenchmarkRow[];
  elapsed_ms: number;
}

export interface StellarWindModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}
function clampFinite(raw: unknown, min: number, max: number): number | null {
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n)) return null;
  return Math.max(min, Math.min(max, n));
}

function isFinitePair(a: unknown, b: unknown): boolean {
  return typeof a === 'number' && Number.isFinite(a) && typeof b === 'number' && Number.isFinite(b);
}

function formatSciHtml(v: number, digits = 1): string {
  if (!Number.isFinite(v)) return '\u2014';
  if (v === 0) return '0';
  const abs = Math.abs(v);
  if (abs >= 0.1 && abs < 1000) return v.toFixed(digits);
  const exp = Math.floor(Math.log10(abs));
  if (!Number.isFinite(exp)) return '\u2014';
  const mant = v / Math.pow(10, exp);
  if (!Number.isFinite(mant)) return '\u2014';
  const signExp = exp < 0 ? `\u2212${Math.abs(exp)}` : `${exp}`;
  return `${mant.toFixed(digits)} \u00d7 10<sup>${signExp}</sup>`;
}

function formatSciPlain(v: number, digits = 1): string {
  if (!Number.isFinite(v)) return '\u2014';
  if (v === 0) return '0';
  const abs = Math.abs(v);
  if (abs >= 0.1 && abs < 1000) return v.toFixed(digits);
  const exp = Math.floor(Math.log10(abs));
  if (!Number.isFinite(exp)) return '\u2014';
  const mant = v / Math.pow(10, exp);
  if (!Number.isFinite(mant)) return '\u2014';
  return `${mant.toFixed(digits)}e${exp}`;
}

const VALID_WIND_TABS: ReadonlySet<StellarWindTabId> = new Set([
  'parker',
  'magnetopause',
  'photoevap',
  'benchmarks',
]);
const VALID_EXPORT_FORMATS: ReadonlySet<string> = new Set(['csv', 'latex', 'bibtex']);

function isWindPresetId(id: string): id is StellarWindPresetId {
  return Object.prototype.hasOwnProperty.call(PRESET_SLIDER_DEFAULTS, id);
}

function isValidStellarWindResult(val: unknown): val is StellarWindResult {
  if (!val || typeof val !== 'object') return false;
  const obj = val as Record<string, unknown>;
  return Boolean(
    obj.params &&
      typeof obj.params === 'object' &&
      obj.summary &&
      typeof obj.summary === 'object' &&
      Array.isArray(obj.radial_profile) &&
      Array.isArray(obj.spiral_arms) &&
      Array.isArray(obj.photoevap_track) &&
      Array.isArray(obj.fulton_population) &&
      Array.isArray(obj.valley_curve) &&
      Array.isArray(obj.benchmarks),
  );
}

interface PresetSliderDefaults {
  mStar: number;
  tCorMk: number;
  logBStar: number;
  pRotDays: number;
  logAOrb: number;
  logMPlanet: number;
  fEnvPct: number;
  bPlanet: number;
  epsXuv: number;
}

const PRESET_SLIDER_DEFAULTS: Record<StellarWindPresetId, PresetSliderDefaults> = {
  earth_sun_1au: {
    mStar: 1.0,
    tCorMk: 0.9,
    logBStar: Math.log10(2.0),
    pRotDays: 25.4,
    logAOrb: Math.log10(1.0),
    logMPlanet: Math.log10(1.0),
    fEnvPct: 0.01,
    bPlanet: 0.31,
    epsXuv: 0.15,
  },
  trappist1e_m8v: {
    mStar: 0.09,
    tCorMk: 1.6,
    logBStar: Math.log10(150.0),
    pRotDays: 3.3,
    logAOrb: Math.log10(0.02925),
    logMPlanet: Math.log10(0.692),
    fEnvPct: 0.2,
    bPlanet: 0.3,
    epsXuv: 0.15,
  },
  proxima_cen_b: {
    mStar: 0.12,
    tCorMk: 1.8,
    logBStar: Math.log10(60.0),
    pRotDays: 83.5,
    logAOrb: Math.log10(0.0485),
    logMPlanet: Math.log10(1.27),
    fEnvPct: 0.4,
    bPlanet: 0.25,
    epsXuv: 0.15,
  },
  hd209458b_hj: {
    mStar: 1.15,
    tCorMk: 1.5,
    logBStar: Math.log10(5.0),
    pRotDays: 14.4,
    logAOrb: Math.log10(0.0475),
    logMPlanet: Math.log10(220.0),
    fEnvPct: 90.0,
    bPlanet: 0.5,
    epsXuv: 0.15,
  },
  subneptune_valley: {
    mStar: 1.0,
    tCorMk: 1.2,
    logBStar: Math.log10(5.0),
    pRotDays: 18.0,
    logAOrb: Math.log10(0.08),
    logMPlanet: Math.log10(4.5),
    fEnvPct: 3.0,
    bPlanet: 0.35,
    epsXuv: 0.15,
  },
};

export class StellarWindModal {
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
  private activeTab: StellarWindTabId = 'parker';

  private preset: StellarWindPresetId = 'subneptune_valley';
  private userModified = false;

  private mStar = 1.0;
  private tCorMk = 1.2;
  private logBStar = Math.log10(5.0);
  private pRotDays = 18.0;
  private logAOrb = Math.log10(0.08);
  private logMPlanet = Math.log10(4.5);
  private fEnvPct = 3.0;
  private bPlanet = 0.35;
  private epsXuv = 0.15;

  private data: StellarWindResult | null = null;
  private fetchTimer: number | null = null;
  private redrawRafId: number | null = null;
  private reqSeq = 0;

  private statusEl: HTMLElement | null = null;
  private mainEl: HTMLElement | null = null;
  private presetSelect: HTMLSelectElement | null = null;
  private kpiStripEl: HTMLElement | null = null;
  private benchTableBodyEl: HTMLElement | null = null;

  private windCanvas: HTMLCanvasElement | null = null;
  private spiralCanvas: HTMLCanvasElement | null = null;
  private pressureCanvas: HTMLCanvasElement | null = null;
  private magCanvas: HTMLCanvasElement | null = null;
  private evoCanvas: HTMLCanvasElement | null = null;
  private fultonCanvas: HTMLCanvasElement | null = null;
  private scoreCanvas: HTMLCanvasElement | null = null;

  private resizeObserver: ResizeObserver | null = null;
  private abortCtrl: AbortController | null = null;
  private exportAbortCtrl: AbortController | null = null;
  private listenerAbort: AbortController | null = null;
  private backdropClickCleanup: (() => void) | null = null;
  private needsRefresh = false;
  private unsubStore: (() => void) | null = null;

  constructor(private opts: StellarWindModalOptions = {}) {
    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop swind-backdrop';
    this.el.setAttribute('aria-hidden', 'true');
    this.renderShell();
    this.bindEvents();

    this.unsubStore = store.subscribe((_state, changed) => {
      if (this.destroyed || !this.openFlag) return;
      if (changed?.has('theme') || changed?.has('colorblindSafe')) {
        this.scheduleRedraw();
      }
    });
  }

  isOpen(): boolean {
    return this.openFlag;
  }

  open(tab?: StellarWindTabId): void {
    if (this.destroyed) return;
    if (tab && VALID_WIND_TABS.has(tab)) this.activeTab = tab;
    this.openFlag = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    (this._focusTrap ??= new ModalFocusTrap(this.el, { onEscape: () => this.close() })).activate();
    uisfx.play('popover-open');
    this.attachResizeObserver();
    this.syncTabButtons();
    if (this.needsRefresh || !this.data) {
      this.needsRefresh = false;
      void this.refreshAll();
    } else {
      this.scheduleRedraw();
    }
    this._bindRovingTablists();
  }

  close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!this.openFlag) return;
    this.openFlag = false;
    this.cancelPendingRequests(true);
    this.cancelScheduledRedraw();
    this.detachResizeObserver();
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    if (!opts?.silent) uisfx.play('popover-close');
    this.opts?.onClose?.();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this._unbindRovingTablists();
    this.openFlag = false;
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.cancelPendingRequests(true);
    this.cancelScheduledRedraw();
    this.detachResizeObserver();
    this.backdropClickCleanup?.();
    this.backdropClickCleanup = null;
    this.listenerAbort?.abort();
    this.listenerAbort = null;
    this.unsubStore?.();
    this.unsubStore = null;
    this.el?.classList?.remove('open');
    this.el?.setAttribute?.('aria-hidden', 'true');
  }

  dispose(): void {
    this.destroy();
  }

  private cancelPendingRequests(markDirty = false): void {
    const hadPending =
      (this.fetchTimer !== null && this.fetchTimer !== undefined) || Boolean(this.abortCtrl);
    if (this.fetchTimer !== null && this.fetchTimer !== undefined) {
      if (typeof window !== 'undefined' && typeof window.clearTimeout === 'function') {
        window.clearTimeout(this.fetchTimer);
      } else {
        clearTimeout(this.fetchTimer);
      }
      this.fetchTimer = null;
    }
    this.abortCtrl?.abort();
    this.abortCtrl = null;
    this.exportAbortCtrl?.abort();
    this.exportAbortCtrl = null;
    this.reqSeq = (Number.isFinite(this.reqSeq) ? this.reqSeq : 0) + 1;
    this.mainEl?.setAttribute('aria-busy', 'false');
    if (hadPending && markDirty) {
      this.needsRefresh = true;
    }
  }

  private cancelScheduledRedraw(): void {
    if (this.redrawRafId === null || this.redrawRafId === undefined) return;
    if (typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.redrawRafId);
    }
    this.redrawRafId = null;
  }

  private scheduleRedraw(): void {
    if (this.destroyed || !this.openFlag) return;
    if (typeof requestAnimationFrame !== 'function') {
      this.redrawActiveTab();
      return;
    }
    this.cancelScheduledRedraw();
    this.redrawRafId = requestAnimationFrame(() => {
      this.redrawRafId = null;
      if (this.destroyed || !this.openFlag) return;
      this.redrawActiveTab();
    });
  }

  private attachResizeObserver(): void {
    if (this.resizeObserver || typeof ResizeObserver === 'undefined') return;
    const card = this.el?.querySelector?.('.swind-card');
    if (!card) return;
    this.resizeObserver = new ResizeObserver(() => {
      if (!this.destroyed && this.openFlag && this.data) {
        this.scheduleRedraw();
      }
    });
    this.resizeObserver.observe(card);
  }

  private detachResizeObserver(): void {
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
  }

  private renderShell(): void {
    this.el.innerHTML = `
      <div class="swind-card" role="dialog" aria-modal="true" aria-label="Parker Stellar Winds and Exoplanet Space Weather Lab" tabindex="-1">
        <header class="swind-header">
          <div class="swind-header-left">
            <span class="swind-header-icon" aria-hidden="true">${iconSvg('star', 14)}</span>
            <h2 class="swind-title">Parker Stellar Winds &amp; Exoplanet Space Weather Lab</h2>
            <span class="swind-status mono" data-slot="status" role="status" aria-live="polite">Ready</span>
          </div>
          <div class="swind-header-controls">
            <label class="swind-select-wrap" data-tip-title="Star-Planet Benchmark Preset" data-tip="Switch across 5 calibrated star-planet systems from Earth at 1 AU to TRAPPIST-1e, Proxima b, HD 209458b, and Kepler Fulton-valley progenitors.">
              <span class="swind-ctrl-label">System</span>
              <select class="swind-select" data-slot="preset-select" aria-label="Star-Planet System Preset">
                <option value="earth_sun_1au">Earth at 1 AU (Solar Wind Benchmark)</option>
                <option value="trappist1e_m8v">TRAPPIST-1e (M8V Habitable Zone, 0.029 AU)</option>
                <option value="proxima_cen_b">Proxima Centauri b (0.049 AU)</option>
                <option value="hd209458b_hj">HD 209458b (Evaporating Hot Jupiter)</option>
                <option value="subneptune_valley" selected>Kepler Sub-Neptune Radius-Valley Progenitor</option>
              </select>
            </label>
            <button type="button" class="swind-btn" data-action="export-csv" data-tip-title="Export Radial Profile CSV" data-tip="Download RFC-4180 CSV with exact Parker wind velocity, Alfven speed, magnetic field, and pressure profiles.">CSV</button>
            <button type="button" class="swind-btn" data-action="export-latex" data-tip-title="Export ApJ LaTeX Table" data-tip="Download AASTeX deluxetable* comparing all 5 star-planet space weather and photoevaporation benchmarks.">ApJ TeX</button>
            <button type="button" class="swind-btn" data-action="export-bibtex" data-tip-title="Export ADS BibTeX" data-tip="Download verified ADS BibTeX entries for Parker 1958, Weber &amp; Davis 1967, Lammer+03, Erkaev+07, Owen &amp; Wu 2017, Fulton+17, Garraffo+17, Van Eylen+18, and Vidotto 2021.">BibTeX</button>
            <button type="button" class="swind-close-btn" data-action="close" aria-label="Close Parker Stellar Winds Lab">
              ${iconSvg('close', 14)}
            </button>
          </div>
        </header>

        <nav class="swind-tabs" role="tablist" aria-label="Stellar Wind and Photoevaporation Views">
          <button type="button" id="swind-tab-parker" class="swind-tab-btn active" role="tab" tabindex="0" aria-selected="true" aria-controls="swind-panel-parker" data-tab="parker">
            1. Parker Wind &amp; Alfv&#233;n Surface
          </button>
          <button type="button" id="swind-tab-magnetopause" class="swind-tab-btn" role="tab" tabindex="-1" aria-selected="false" aria-controls="swind-panel-magnetopause" data-tab="magnetopause">
            2. Magnetopause &amp; Ram Pressure
          </button>
          <button type="button" id="swind-tab-photoevap" class="swind-tab-btn" role="tab" tabindex="-1" aria-selected="false" aria-controls="swind-panel-photoevap" data-tab="photoevap">
            3. XUV Photoevaporation &amp; Fulton Valley
          </button>
          <button type="button" id="swind-tab-benchmarks" class="swind-tab-btn" role="tab" tabindex="-1" aria-selected="false" aria-controls="swind-panel-benchmarks" data-tab="benchmarks">
            4. Star-Planet Benchmarks &amp; Escape Budget
          </button>
        </nav>

        <div class="swind-body">
          <aside class="swind-sidebar" aria-label="Stellar Corona and Exoplanet Parameters">
            <div class="swind-section-head">Stellar Corona &amp; Magnetism</div>

            <div class="swind-slider-row">
              <div class="swind-slider-head">
                <span>Coronal Temp <i>T</i><sub>cor</sub> (MK)</span>
                <span class="mono" data-val="tcor">1.20</span>
              </div>
              <input type="range" data-slider="tcor" min="0.80" max="4.00" step="0.05" value="1.20" aria-label="Coronal temperature in megakelvin" />
            </div>

            <div class="swind-slider-row">
              <div class="swind-slider-head">
                <span>Stellar Field <i>B</i><sub>&#9733;</sub> (G)</span>
                <span class="mono" data-val="bstar">5.0</span>
              </div>
              <input type="range" data-slider="bstar" min="0.00" max="2.60" step="0.04" value="0.70" aria-label="Surface stellar dipole magnetic field in Gauss" />
            </div>

            <div class="swind-slider-row">
              <div class="swind-slider-head">
                <span>Rotation Period <i>P</i><sub>rot</sub> (d)</span>
                <span class="mono" data-val="prot">18.0</span>
              </div>
              <input type="range" data-slider="prot" min="1.0" max="90.0" step="0.5" value="18.0" aria-label="Stellar rotation period in days" />
            </div>

            <div class="swind-slider-row">
              <div class="swind-slider-head">
                <span>Stellar Mass <i>M</i><sub>&#9733;</sub> (M<sub>&#8857;</sub>)</span>
                <span class="mono" data-val="mstar">1.00</span>
              </div>
              <input type="range" data-slider="mstar" min="0.08" max="1.50" step="0.02" value="1.00" aria-label="Host star mass in solar masses" />
            </div>

            <div class="swind-section-head">Exoplanet &amp; XUV Escape</div>

            <div class="swind-slider-row">
              <div class="swind-slider-head">
                <span>Orbit Axis <i>a</i><sub>orb</sub> (AU)</span>
                <span class="mono" data-val="aorb">0.080</span>
              </div>
              <input type="range" data-slider="aorb" min="-1.70" max="0.15" step="0.02" value="-1.10" aria-label="Orbital semi-major axis in AU" />
            </div>

            <div class="swind-slider-row">
              <div class="swind-slider-head">
                <span>Planet Mass <i>M</i><sub>p</sub> (M<sub>&#8853;</sub>)</span>
                <span class="mono" data-val="mplanet">4.5</span>
              </div>
              <input type="range" data-slider="mplanet" min="-0.30" max="2.40" step="0.03" value="0.65" aria-label="Planet mass in Earth masses" />
            </div>

            <div class="swind-slider-row">
              <div class="swind-slider-head">
                <span>Initial H/He <i>f</i><sub>env</sub> (%)</span>
                <span class="mono" data-val="fenv">3.0%</span>
              </div>
              <input type="range" data-slider="fenv" min="0.0" max="15.0" step="0.2" value="3.0" aria-label="Initial H/He envelope mass fraction" />
            </div>

            <div class="swind-slider-row">
              <div class="swind-slider-head">
                <span>Planet Dipole <i>B</i><sub>p</sub> (G)</span>
                <span class="mono" data-val="bplanet">0.35</span>
              </div>
              <input type="range" data-slider="bplanet" min="0.00" max="2.00" step="0.05" value="0.35" aria-label="Planetary equatorial dipole magnetic field in Gauss" />
            </div>

            <div class="swind-slider-row">
              <div class="swind-slider-head">
                <span>XUV Efficiency &#949;<sub>XUV</sub></span>
                <span class="mono" data-val="eps">0.15</span>
              </div>
              <input type="range" data-slider="eps" min="0.05" max="0.30" step="0.01" value="0.15" aria-label="Energy-limited XUV photoevaporation efficiency" />
            </div>

            <div class="swind-physics-box">
              <div class="swind-physics-title">Exact Parker &amp; Escape Engine</div>
              <div class="swind-physics-line">Newton-Raphson Parker (1958) Wind</div>
              <div class="swind-physics-line">Weber &amp; Davis (1967) Alfv&#233;n Surface</div>
              <div class="swind-physics-line">Erkaev+07 Roche Enhancement <i>K</i><sub>tide</sub></div>
              <div class="swind-physics-line">Owen &amp; Wu (2017) Fulton Valley</div>
            </div>
          </aside>

          <main class="swind-main">
            <section class="swind-kpi-strip" data-slot="kpi-strip" aria-label="Stellar Wind and Atmospheric Escape Metrics"></section>

            <!-- Tab 1: Parker Wind & Alfven Surface -->
            <section id="swind-panel-parker" class="swind-panel active" role="tabpanel" aria-labelledby="swind-tab-parker" aria-hidden="false" data-panel="parker">
              <div class="swind-grid-2">
                <div class="swind-canvas-card">
                  <div class="swind-card-head">
                    <span class="swind-card-title">Transonic Parker Velocity <i>v</i>(<i>r</i>) &amp; Alfv&#233;n Speed <i>v</i><sub>A</sub>(<i>r</i>)</span>
                    <span class="swind-badge mono" data-slot="badge-wind">Parker 1958</span>
                  </div>
                  <div class="swind-canvas-wrap swind-tall-wrap">
                    <canvas role="img" class="swind-canvas" data-canvas="wind" aria-label="Stellar Wind wind plot"></canvas>
                  </div>
                </div>

                <div class="swind-canvas-card">
                  <div class="swind-card-head">
                    <span class="swind-card-title">Equatorial Parker Spiral &amp; Sub-Alfv&#233;nic Corona</span>
                    <span class="swind-badge mono" data-slot="badge-spiral">Weber-Davis</span>
                  </div>
                  <div class="swind-canvas-wrap swind-tall-wrap">
                    <canvas role="img" class="swind-canvas" data-canvas="spiral" aria-label="Stellar Wind spiral plot"></canvas>
                  </div>
                </div>
              </div>
            </section>

            <!-- Tab 2: Magnetopause & Ram Pressure -->
            <section id="swind-panel-magnetopause" class="swind-panel" role="tabpanel" aria-labelledby="swind-tab-magnetopause" aria-hidden="true" data-panel="magnetopause">
              <div class="swind-grid-2">
                <div class="swind-canvas-card">
                  <div class="swind-card-head">
                    <span class="swind-card-title">Radial Wind Pressures <i>P</i><sub>ram</sub>(<i>r</i>) vs. <i>P</i><sub>B</sub>(<i>r</i>) &amp; <i>P</i><sub>th</sub>(<i>r</i>)</span>
                    <span class="swind-badge mono" data-slot="badge-pressure">CGS Dyn/cm<sup>2</sup></span>
                  </div>
                  <div class="swind-canvas-wrap swind-tall-wrap">
                    <canvas role="img" class="swind-canvas" data-canvas="pressure" aria-label="Stellar Wind pressure plot"></canvas>
                  </div>
                </div>

                <div class="swind-canvas-card">
                  <div class="swind-card-head">
                    <span class="swind-card-title">Dipole Magnetopause Standoff <i>R</i><sub>MP</sub> / <i>R</i><sub>p</sub> vs. Earth Benchmark</span>
                    <span class="swind-badge mono" data-slot="badge-mag">Mead-Beard 1964</span>
                  </div>
                  <div class="swind-canvas-wrap swind-tall-wrap">
                    <canvas role="img" class="swind-canvas" data-canvas="mag" aria-label="Stellar Wind mag plot"></canvas>
                  </div>
                </div>
              </div>
            </section>

            <!-- Tab 3: XUV Photoevaporation & Fulton Valley -->
            <section id="swind-panel-photoevap" class="swind-panel" role="tabpanel" aria-labelledby="swind-tab-photoevap" aria-hidden="true" data-panel="photoevap">
              <div class="swind-grid-2">
                <div class="swind-canvas-card">
                  <div class="swind-card-head">
                    <span class="swind-card-title">5 Gyr XUV Photoevaporation Track <i>R</i><sub>p</sub>(<i>t</i>) &amp; Mass Loss</span>
                    <span class="swind-badge mono" data-slot="badge-evo">10 Myr to 5 Gyr</span>
                  </div>
                  <div class="swind-canvas-wrap swind-tall-wrap">
                    <canvas role="img" class="swind-canvas" data-canvas="evo" aria-label="Stellar Wind evo plot"></canvas>
                  </div>
                </div>

                <div class="swind-canvas-card">
                  <div class="swind-card-head">
                    <span class="swind-card-title">Kepler Fulton (2017) Radius-Period Valley Population</span>
                    <span class="swind-badge mono" data-slot="badge-fulton">Owen &amp; Wu 2017</span>
                  </div>
                  <div class="swind-canvas-wrap swind-tall-wrap">
                    <canvas role="img" class="swind-canvas" data-canvas="fulton" aria-label="Stellar Wind fulton plot"></canvas>
                  </div>
                </div>
              </div>
            </section>

            <!-- Tab 4: Star-Planet Benchmarks & Escape Budget -->
            <section id="swind-panel-benchmarks" class="swind-panel" role="tabpanel" aria-labelledby="swind-tab-benchmarks" aria-hidden="true" data-panel="benchmarks">
              <div class="swind-table-card">
                <div class="swind-card-head">
                  <span class="swind-card-title">Curated Star-Planet Space Weather &amp; Escape Benchmarks (Click Row to Load)</span>
                  <span class="swind-badge mono" data-slot="badge-bench">5 Calibrated Systems</span>
                </div>
                <div class="swind-table-scroll">
                  <table class="swind-table">
                    <thead>
                      <tr>
                        <th>System</th>
                        <th>SpT</th>
                        <th><i>a</i><sub>orb</sub> (AU)</th>
                        <th><i>v</i><sub>w</sub> (km/s)</th>
                        <th><i>M</i><sub>A</sub></th>
                        <th><i>P</i><sub>ram</sub> / &#8853;</th>
                        <th><i>R</i><sub>MP</sub> / <i>R</i><sub>p</sub></th>
                        <th><i>F</i><sub>XUV</sub> / &#8853;</th>
                        <th>Escape (g/s)</th>
                        <th><i>R</i><sub>p</sub> (10 Myr &#8594; 5 Gyr)</th>
                        <th>Outcome</th>
                        <th>Score</th>
                      </tr>
                    </thead>
                    <tbody data-slot="bench-tbody"></tbody>
                  </table>
                </div>
              </div>

              <div class="swind-canvas-card">
                <div class="swind-card-head">
                  <span class="swind-card-title">Atmospheric Retention &amp; Magnetic Shielding Scorecard</span>
                  <span class="swind-badge mono" data-slot="badge-score">Habitability &amp; Shielding</span>
                </div>
                <div class="swind-canvas-wrap swind-score-wrap">
                  <canvas role="img" class="swind-canvas" data-canvas="score" aria-label="Stellar Wind score plot"></canvas>
                </div>
              </div>
            </section>
          </main>
        </div>
      </div>
    `;

    this.statusEl = this.el.querySelector('[data-slot="status"]');
    this.mainEl = this.el.querySelector('.swind-main');
    this.presetSelect = this.el.querySelector('[data-slot="preset-select"]');
    this.kpiStripEl = this.el.querySelector('[data-slot="kpi-strip"]');
    this.benchTableBodyEl = this.el.querySelector('[data-slot="bench-tbody"]');

    this.windCanvas = this.el.querySelector('[data-canvas="wind"]');
    this.spiralCanvas = this.el.querySelector('[data-canvas="spiral"]');
    this.pressureCanvas = this.el.querySelector('[data-canvas="pressure"]');
    this.magCanvas = this.el.querySelector('[data-canvas="mag"]');
    this.evoCanvas = this.el.querySelector('[data-canvas="evo"]');
    this.fultonCanvas = this.el.querySelector('[data-canvas="fulton"]');
    this.scoreCanvas = this.el.querySelector('[data-canvas="score"]');

    this.syncSlidersFromPreset(this.preset);
  }

  private renderColdError(message: string): void {
    const safeMsg = escapeHtml(message);
    if (this.kpiStripEl) {
      this.kpiStripEl.innerHTML = `<div class="swind-kpi" style="grid-column:1/-1;" role="alert"><div class="swind-kpi-label">Stellar Wind Solver Error</div><div class="swind-kpi-sub">${safeMsg}</div></div>`;
    }
    if (this.benchTableBodyEl) {
      this.benchTableBodyEl.innerHTML = `<tr><td colspan="12" style="text-align:center;color:var(--text-muted);padding:12px;">Unable to load star-planet benchmarks: ${safeMsg}</td></tr>`;
    }
  }

  private syncSlidersFromPreset(preset: StellarWindPresetId): void {
    if (!isWindPresetId(preset)) return;
    const d = PRESET_SLIDER_DEFAULTS[preset];
    this.mStar = d.mStar;
    this.tCorMk = d.tCorMk;
    this.logBStar = d.logBStar;
    this.pRotDays = d.pRotDays;
    this.logAOrb = d.logAOrb;
    this.logMPlanet = d.logMPlanet;
    this.fEnvPct = d.fEnvPct;
    this.bPlanet = d.bPlanet;
    this.epsXuv = d.epsXuv;
    this.userModified = false;

    if (this.presetSelect) this.presetSelect.value = preset;
    this.setSlider('tcor', this.tCorMk, safeFixed(this.tCorMk, 2));
    this.setSlider('bstar', this.logBStar, safeFixed(Math.pow(10, this.logBStar), 1));
    this.setSlider('prot', this.pRotDays, safeFixed(this.pRotDays, 1));
    this.setSlider('mstar', this.mStar, safeFixed(this.mStar, 2));
    this.setSlider('aorb', this.logAOrb, safeFixed(Math.pow(10, this.logAOrb), 3));
    this.setSlider('mplanet', this.logMPlanet, safeFixed(Math.pow(10, this.logMPlanet), 1));
    this.setSlider('fenv', Math.min(15.0, this.fEnvPct), `${safeFixed(this.fEnvPct, 1)}%`);
    this.setSlider('bplanet', this.bPlanet, safeFixed(this.bPlanet, 2));
    this.setSlider('eps', this.epsXuv, safeFixed(this.epsXuv, 2));
  }

  private setSlider(key: string, val: number, label: string): void {
    const inp = this.el?.querySelector<HTMLInputElement>(`[data-slider="${key}"]`);
    if (inp && Number.isFinite(val)) inp.value = String(val);
    const out = this.el?.querySelector<HTMLElement>(`[data-val="${key}"]`);
    if (out) out.textContent = label;
  }

  private bindEvents(): void {
    this.listenerAbort?.abort();
    this.listenerAbort = new AbortController();
    const { signal } = this.listenerAbort;

    this.backdropClickCleanup?.();
    this.backdropClickCleanup = bindBackdropClickGuard(this.el, () => {
      if (!this.destroyed) this.close();
    });

    this.el
      .querySelector('[data-action="close"]')
      ?.addEventListener('click', () => this.close(), { signal });
    this.el
      .querySelector('[data-action="export-csv"]')
      ?.addEventListener('click', () => void this.handleExport('csv'), { signal });
    this.el
      .querySelector('[data-action="export-latex"]')
      ?.addEventListener('click', () => void this.handleExport('latex'), { signal });
    this.el
      .querySelector('[data-action="export-bibtex"]')
      ?.addEventListener('click', () => void this.handleExport('bibtex'), { signal });

    this.presetSelect?.addEventListener(
      'change',
      () => {
        if (this.destroyed || !this.presetSelect) return;
        const pid = this.presetSelect.value;
        if (!isWindPresetId(pid)) return;
        this.preset = pid;
        this.syncSlidersFromPreset(pid);
        void this.refreshAll();
      },
      { signal },
    );

    this.el.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      btn.addEventListener(
        'click',
        () => {
          if (this.destroyed) return;
          const tab = btn.dataset.tab as StellarWindTabId | undefined;
          if (!tab || !VALID_WIND_TABS.has(tab) || tab === this.activeTab) return;
          this.activeTab = tab;
          uisfx.play('click');
          this.syncTabButtons();
          this.scheduleRedraw();
        },
        { signal },
      );
    });

    const bindRange = (
      key: string,
      min: number,
      max: number,
      onChange: (v: number) => string,
    ) => {
      const inp = this.el.querySelector<HTMLInputElement>(`[data-slider="${key}"]`);
      const out = this.el.querySelector<HTMLElement>(`[data-val="${key}"]`);
      if (!inp) return;
      inp.addEventListener(
        'input',
        () => {
          if (this.destroyed) return;
          const clamped = clampFinite(inp.value, min, max);
          if (clamped === null) return;
          if (out) out.textContent = onChange(clamped);
          this.userModified = true;
          this.scheduleFetch();
        },
        { signal },
      );
    };

    bindRange('tcor', 0.8, 4.0, (v) => {
      this.tCorMk = v;
      return safeFixed(v, 2);
    });
    bindRange('bstar', 0.0, 2.6, (v) => {
      this.logBStar = v;
      return safeFixed(Math.pow(10, v), 1);
    });
    bindRange('prot', 1.0, 90.0, (v) => {
      this.pRotDays = v;
      return safeFixed(v, 1);
    });
    bindRange('mstar', 0.08, 1.5, (v) => {
      this.mStar = v;
      return safeFixed(v, 2);
    });
    bindRange('aorb', -1.7, 0.15, (v) => {
      this.logAOrb = v;
      return safeFixed(Math.pow(10, v), 3);
    });
    bindRange('mplanet', -0.3, 2.4, (v) => {
      this.logMPlanet = v;
      return safeFixed(Math.pow(10, v), 1);
    });
    bindRange('fenv', 0.0, 15.0, (v) => {
      this.fEnvPct = v;
      return `${safeFixed(v, 1)}%`;
    });
    bindRange('bplanet', 0.0, 2.0, (v) => {
      this.bPlanet = v;
      return safeFixed(v, 2);
    });
    bindRange('eps', 0.05, 0.3, (v) => {
      this.epsXuv = v;
      return safeFixed(v, 2);
    });

    const activateBenchRow = (target: EventTarget | null) => {
      if (this.destroyed) return;
      const tr = (target as HTMLElement | null)?.closest?.<HTMLTableRowElement>(
        'tr[data-bench-preset]',
      );
      if (!tr) return;
      const pid = tr.dataset.benchPreset;
      if (!pid || !isWindPresetId(pid)) return;
      this.preset = pid;
      this.syncSlidersFromPreset(pid);
      uisfx.play('click');
      void this.refreshAll();
    };
    this.benchTableBodyEl?.addEventListener(
      'click',
      (e) => {
        activateBenchRow(e.target);
      },
      { signal },
    );
    this.benchTableBodyEl?.addEventListener(
      'keydown',
      (e: KeyboardEvent) => {
        if (e.key === 'Enter' || e.key === ' ') {
          const tr = (e.target as HTMLElement | null)?.closest?.<HTMLTableRowElement>(
            'tr[data-bench-preset]',
          );
          if (!tr) return;
          e.preventDefault();
          activateBenchRow(tr);
        }
      },
      { signal },
    );
  }

  private syncTabButtons(): void {
    syncRovingTablistState(
      Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-tab]')),
      (btn) => btn.dataset.tab === this.activeTab,
    );
    this.el.querySelectorAll<HTMLElement>('[data-panel]').forEach((panel) => {
      const active = panel.dataset.panel === this.activeTab;
      panel.classList.toggle('active', active);
      panel.setAttribute('aria-hidden', String(!active));
    });
  }

  private buildRequestPayload(): Record<string, unknown> {
    if (!this.userModified) {
      return { preset: this.preset };
    }
    const safePow = (exp: number, fallback: number): number => {
      if (!Number.isFinite(exp)) return fallback;
      const v = Math.pow(10, exp);
      return Number.isFinite(v) ? v : fallback;
    };
    return {
      preset: this.preset,
      m_star_msun: Number.isFinite(this.mStar) ? Math.max(0.08, Math.min(1.5, this.mStar)) : 1.0,
      t_cor_mk: Number.isFinite(this.tCorMk) ? Math.max(0.8, Math.min(4.0, this.tCorMk)) : 1.2,
      b_star_gauss: safePow(Math.max(0.0, Math.min(2.6, this.logBStar)), 5.0),
      p_rot_days: Number.isFinite(this.pRotDays)
        ? Math.max(1.0, Math.min(90.0, this.pRotDays))
        : 18.0,
      a_orb_au: safePow(Math.max(-1.7, Math.min(0.15, this.logAOrb)), 0.08),
      m_planet_mearth: safePow(Math.max(-0.3, Math.min(2.4, this.logMPlanet)), 4.5),
      f_env_init: Number.isFinite(this.fEnvPct)
        ? Math.max(0.0, Math.min(1.0, this.fEnvPct / 100.0))
        : 0.03,
      b_planet_gauss: Number.isFinite(this.bPlanet)
        ? Math.max(0.0, Math.min(2.0, this.bPlanet))
        : 0.35,
      eps_xuv: Number.isFinite(this.epsXuv) ? Math.max(0.05, Math.min(0.3, this.epsXuv)) : 0.15,
    };
  }

  private scheduleFetch(): void {
    if (this.destroyed) return;
    if (this.fetchTimer !== null && this.fetchTimer !== undefined) {
      if (typeof window !== 'undefined' && typeof window.clearTimeout === 'function') {
        window.clearTimeout(this.fetchTimer);
      } else {
        clearTimeout(this.fetchTimer);
      }
      this.fetchTimer = null;
    }
    const schedule =
      typeof window !== 'undefined' && typeof window.setTimeout === 'function'
        ? window.setTimeout.bind(window)
        : setTimeout;
    this.fetchTimer = schedule(() => {
      this.fetchTimer = null;
      if (this.destroyed) return;
      void this.refreshAll();
    }, 90) as unknown as number;
  }

  private async refreshAll(): Promise<void> {
    if (this.destroyed) return;
    this.abortCtrl?.abort();
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;
    const seq = (Number.isFinite(this.reqSeq) ? this.reqSeq : 0) + 1;
    this.reqSeq = seq;
    if (this.statusEl) this.statusEl.textContent = 'Solving...';
    this.mainEl?.setAttribute('aria-busy', 'true');
    try {
      const resp = await fetch(`${API_BASE}/api/stellar-wind/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify(this.buildRequestPayload()),
      });
      if (ctrl.signal.aborted || seq !== this.reqSeq || this.destroyed) return;
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
      const result = await resp.json();
      if (ctrl.signal.aborted || seq !== this.reqSeq || this.destroyed) return;
      if (!isValidStellarWindResult(result)) {
        throw new Error('Invalid stellar wind response payload');
      }
      this.data = result;
      if (this.statusEl) {
        this.statusEl.textContent = `${result.spectral_type ?? ''}, ${safeFixed(result.elapsed_ms, 1)} ms`;
      }
      this.renderKpis();
      this.renderBenchTable();
      this.updateBadges();
      this.scheduleRedraw();
    } catch (err) {
      if (
        ctrl.signal.aborted ||
        (err as { name?: string })?.name === 'AbortError' ||
        seq !== this.reqSeq ||
        this.destroyed
      ) {
        return;
      }
      if (this.statusEl) this.statusEl.textContent = 'Error';
      const msg = err instanceof Error ? err.message : String(err);
      if (!this.data) {
        this.renderColdError(msg);
      }
      this.opts?.onNotify?.('Stellar wind solver failed', msg);
    } finally {
      if (this.abortCtrl === ctrl) {
        this.abortCtrl = null;
        this.mainEl?.setAttribute('aria-busy', 'false');
      }
    }
  }

  private async handleExport(format: 'csv' | 'latex' | 'bibtex'): Promise<void> {
    if (this.destroyed || !VALID_EXPORT_FORMATS.has(format)) return;
    this.exportAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.exportAbortCtrl = ctrl;
    try {
      const resp = await fetch(`${API_BASE}/api/stellar-wind/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({ format, params: this.buildRequestPayload() }),
      });
      if (ctrl.signal.aborted || this.destroyed) return;
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = (await resp.json()) as { filename?: unknown; content?: unknown };
      if (ctrl.signal.aborted || this.destroyed) return;
      if (
        !data ||
        typeof data !== 'object' ||
        typeof data.content !== 'string' ||
        data.content.length === 0 ||
        typeof data.filename !== 'string' ||
        data.filename.length === 0
      ) {
        throw new Error('Invalid export payload');
      }
      const mime = format === 'csv' ? 'text/csv;charset=utf-8' : 'text/plain;charset=utf-8';
      downloadTextFile(data.content, data.filename, mime);
      if (this.openFlag && !this.destroyed) {
        this.opts?.onNotify?.(`Exported ${data.filename}`, 'Parker Stellar Wind & Photoevaporation Lab');
      }
    } catch (err) {
      if (
        ctrl.signal.aborted ||
        (err as { name?: string })?.name === 'AbortError' ||
        this.destroyed ||
        !this.openFlag
      ) {
        return;
      }
      this.opts?.onNotify?.('Export failed', err instanceof Error ? err.message : String(err));
    } finally {
      if (this.exportAbortCtrl === ctrl) {
        this.exportAbortCtrl = null;
      }
    }
  }

  private updateBadges(): void {
    const s = this.data?.summary;
    if (!s) return;
    const setBadge = (slot: string, text: string) => {
      const el = this.el?.querySelector(`[data-slot="${slot}"]`);
      if (el) el.textContent = text;
    };
    setBadge('badge-wind', `res ${formatSciPlain(s.max_parker_residual, 1)}`);
    setBadge(
      'badge-spiral',
      s.is_sub_alfvenic
        ? `Sub-Alfv\u00e9nic (MA ${safeFixed(s.mach_alfven_orbit, 2)})`
        : `Spiral ${safeFixed(s.parker_angle_deg, 0)}\u00b0`,
    );
    setBadge('badge-pressure', `Pram ${safeFixed(s.p_ram_orbit_npa, 1)} nPa`);
    setBadge('badge-mag', `Rmp ${safeFixed(s.r_mp_rp, 1)} Rp`);
    setBadge('badge-evo', `Retained ${safeFixed(s.envelope_retained_pct, 0)}%`);
    setBadge('badge-fulton', typeof s.valley_status === 'string' ? s.valley_status : '\u2014');
  }

  private renderKpis(): void {
    const s = this.data?.summary;
    if (!s || !this.kpiStripEl) return;
    const alfClass = s.is_sub_alfvenic ? 'swind-kpi-warn' : 'swind-kpi-good';
    const mpClass =
      Number.isFinite(s.r_mp_rp) && s.r_mp_rp >= 6.0
        ? 'swind-kpi-good'
        : Number.isFinite(s.r_mp_rp) && s.r_mp_rp >= 2.5
          ? 'swind-kpi-cool'
          : 'swind-kpi-warn';
    const regimeShort =
      typeof s.magnetosphere_regime === 'string'
        ? s.magnetosphere_regime.split(' ').slice(0, 2).join(' ')
        : '\u2014';

    this.kpiStripEl.innerHTML = `
      <div class="swind-kpi swind-kpi-cool">
        <div class="swind-kpi-label">Wind Speed <i>v</i><sub>w</sub>(<i>a</i>)</div>
        <div class="swind-kpi-val mono">${safeFixed(s.v_wind_orbit_kms, 0)} km/s</div>
        <div class="swind-kpi-sub"><i>c</i><sub>s</sub> = ${safeFixed(s.c_s_kms, 0)} km/s, <i>r</i><sub>c</sub> = ${safeFixed(s.r_sonic_rstar, 1)} <i>R</i><sub>&#9733;</sub></div>
      </div>
      <div class="swind-kpi ${alfClass}">
        <div class="swind-kpi-label">Alfv&#233;n Mach <i>M</i><sub>A</sub></div>
        <div class="swind-kpi-val mono">${safeFixed(s.mach_alfven_orbit, 2)}</div>
        <div class="swind-kpi-sub">${s.is_sub_alfvenic ? 'Sub-Alfv&#233;nic' : 'Super-Alfv&#233;nic'}, <i>r</i><sub>A</sub> = ${safeFixed(s.r_alfven_rstar, 1)} <i>R</i><sub>&#9733;</sub></div>
      </div>
      <div class="swind-kpi swind-kpi-accent">
        <div class="swind-kpi-label">Ram Pressure <i>P</i><sub>ram</sub></div>
        <div class="swind-kpi-val mono">${formatSciHtml(s.p_ram_orbit_npa, 1)} nPa</div>
        <div class="swind-kpi-sub">${formatSciHtml(s.p_ram_ratio_earth, 1)}&#215; Earth, <i>B</i> = ${formatSciHtml(s.b_wind_orbit_nt, 1)} nT</div>
      </div>
      <div class="swind-kpi ${mpClass}">
        <div class="swind-kpi-label">Magnetopause <i>R</i><sub>MP</sub></div>
        <div class="swind-kpi-val mono">${safeFixed(s.r_mp_rp, 2)} <i>R</i><sub>p</sub></div>
        <div class="swind-kpi-sub">${escapeHtml(regimeShort)}</div>
      </div>
      <div class="swind-kpi swind-kpi-warm">
        <div class="swind-kpi-label">XUV Escape Rate</div>
        <div class="swind-kpi-val mono">${formatSciHtml(s.m_dot_esc_now_g_s, 1)} g/s</div>
        <div class="swind-kpi-sub"><i>K</i><sub>tide</sub> = ${safeFixed(s.k_tide, 2)}, <i>F</i><sub>XUV</sub> = ${formatSciHtml(s.f_xuv_ratio_earth, 1)}&#215;&#8853;</div>
      </div>
      <div class="swind-kpi swind-kpi-accent">
        <div class="swind-kpi-label">5 Gyr Radius <i>R</i><sub>p</sub></div>
        <div class="swind-kpi-val mono">${safeFixed(s.r_planet_init_rearth, 2)} &#8594; ${safeFixed(s.r_planet_final_rearth, 2)} <i>R</i><sub>&#8853;</sub></div>
        <div class="swind-kpi-sub">Retained ${safeFixed(s.envelope_retained_pct, 0)}%, Score ${safeFixed(s.habitability_score, 0)}</div>
      </div>
    `;
  }

  private renderBenchTable(): void {
    if (!this.data || !this.benchTableBodyEl) return;
    const rows = Array.isArray(this.data.benchmarks) ? this.data.benchmarks : [];
    this.benchTableBodyEl.innerHTML = rows
      .map((row) => {
        const isActive = row.id === this.preset && !this.userModified;
        const maBadge = row.is_sub_alfvenic
          ? `<span class="swind-pill swind-pill-warn">${safeFixed(row.mach_alfven, 2)} (Sub)</span>`
          : `<span class="swind-pill swind-pill-good">${safeFixed(row.mach_alfven, 2)}</span>`;
        return `
          <tr class="swind-bench-click ${isActive ? 'swind-row-highlight' : ''}" data-bench-preset="${escapeHtml(row.id ?? '')}" tabindex="0" role="button" aria-pressed="${isActive}">
            <td><strong>${escapeHtml(row.short_name ?? '')}</strong></td>
            <td class="mono">${escapeHtml(row.spectral_type ?? '')}</td>
            <td class="mono">${safeFixed(row.a_orb_au, 4)}</td>
            <td class="mono">${safeFixed(row.v_wind_kms, 0)}</td>
            <td class="mono">${maBadge}</td>
            <td class="mono">${formatSciHtml(row.p_ram_ratio_earth, 1)}&#215;</td>
            <td class="mono">${safeFixed(row.r_mp_rp, 2)}</td>
            <td class="mono">${formatSciHtml(row.f_xuv_ratio_earth, 1)}&#215;</td>
            <td class="mono">${formatSciHtml(row.m_dot_esc_now_g_s, 1)}</td>
            <td class="mono">${safeFixed(row.r_init_rearth, 2)} &#8594; ${safeFixed(row.r_final_rearth, 2)}</td>
            <td>${escapeHtml(row.valley_status ?? '')}</td>
            <td class="mono"><strong>${safeFixed(row.habitability_score, 0)}</strong>/100</td>
          </tr>
        `;
      })
      .join('');
  }

  private redrawActiveTab(): void {
    if (this.destroyed || !this.data) return;
    if (this.activeTab === 'parker') {
      this.drawParkerWindPlot();
      this.drawParkerSpiralPlot();
    } else if (this.activeTab === 'magnetopause') {
      this.drawPressureProfilePlot();
      this.drawMagnetopauseSchematic();
    } else if (this.activeTab === 'photoevap') {
      this.drawPhotoevapEvolutionPlot();
      this.drawFultonValleyPlot();
    } else if (this.activeTab === 'benchmarks') {
      this.drawScorecardPlot();
    }
  }

  // ============================================================================
  // Tab 1A: Exact Transonic Parker Wind v(r) & Alfven Speed v_A(r)
  // ============================================================================
  private drawParkerWindPlot(): void {
    if (!this.windCanvas || !this.data) return;
    const setup = setupHiDpiCanvas(this.windCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const t = getPlotTheme();
    const prof = (Array.isArray(this.data.radial_profile) ? this.data.radial_profile : []).filter(
      (pt) => pt && isFinitePair(pt.r_rstar, pt.v_wind_kms) && pt.r_rstar > 0,
    );
    const s = this.data.summary;
    const p = this.data.params;
    if (!s || !p || prof.length === 0) return;

    ctx.fillStyle = t.panelBg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 58, r: 22, t: 28, b: 44 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;
    if (pw <= 0 || ph <= 0) return;

    const rMin = prof[0]?.r_rstar ?? 1.0;
    const rMax = prof[prof.length - 1]?.r_rstar ?? 200.0;
    const logRMin = Math.log10(Math.max(1.0, rMin));
    const logRMax = Math.max(logRMin + 0.1, Math.log10(Math.max(10.0, rMax)));

    // Log-y velocity range [10, max(v_wind, v_alfven)] in km/s
    let vMax = 1000.0;
    for (const pt of prof) {
      if (Number.isFinite(pt.v_wind_kms) && pt.v_wind_kms > vMax) vMax = pt.v_wind_kms;
      if (Number.isFinite(pt.v_alfven_kms) && pt.v_alfven_kms < 2e4 && pt.v_alfven_kms > vMax) {
        vMax = pt.v_alfven_kms;
      }
    }
    const logVMin = 1.0; // 10 km/s
    const logVMax = Math.min(4.3, Math.max(3.3, Math.ceil(Math.log10(vMax * 1.35) * 2) / 2));

    const xOf = (rRstar: number) =>
      pad.l + ((Math.log10(Math.max(1e-3, rRstar)) - logRMin) / (logRMax - logRMin)) * pw;
    const yOf = (vKms: number) =>
      pad.t + (1 - (Math.log10(Math.max(1.0, vKms)) - logVMin) / (logVMax - logVMin)) * ph;

    // Shaded sub-Alfvenic region (r < r_A)
    const rAlfSafe = Number.isFinite(s.r_alfven_rstar) && s.r_alfven_rstar > 0 ? s.r_alfven_rstar : 1.0;
    const xAlf = Math.min(pad.l + pw, Math.max(pad.l, xOf(rAlfSafe)));
    ctx.fillStyle = t.isLight ? 'rgba(190, 18, 60, 0.08)' : 'rgba(251, 113, 133, 0.11)';
    ctx.fillRect(pad.l, pad.t, xAlf - pad.l, ph);

    // Gridlines
    ctx.strokeStyle = t.grid;
    ctx.lineWidth = 1;
    for (let dec = Math.ceil(logRMin); dec <= Math.floor(logRMax); dec++) {
      const gx = xOf(Math.pow(10, dec));
      ctx.beginPath();
      ctx.moveTo(gx, pad.t);
      ctx.lineTo(gx, pad.t + ph);
      ctx.stroke();
      drawMathText(ctx, dec === 0 ? '1' : `10^{${dec}}`, gx, pad.t + ph + 15, {
        color: t.textMuted,
        size: 10,
        align: 'center',
      });
    }
    for (let dec = 1; dec <= Math.floor(logVMax); dec++) {
      const gy = yOf(Math.pow(10, dec));
      if (gy < pad.t || gy > pad.t + ph) continue;
      ctx.beginPath();
      ctx.moveTo(pad.l, gy);
      ctx.lineTo(pad.l + pw, gy);
      ctx.stroke();
      drawMathText(ctx, `${Math.round(Math.pow(10, dec))}`, pad.l - 7, gy + 3, {
        color: t.textMuted,
        size: 10,
        align: 'right',
      });
    }

    // Sound speed horizontal reference line
    const yCs = Number.isFinite(s.c_s_kms) ? yOf(s.c_s_kms) : NaN;
    if (Number.isFinite(yCs) && yCs >= pad.t && yCs <= pad.t + ph) {
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = t.amber;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(pad.l, yCs);
      ctx.lineTo(pad.l + pw, yCs);
      ctx.stroke();
      ctx.restore();
      drawMathText(ctx, `c_{s} = ${safeFixed(s.c_s_kms, 0)} km s^{-1}`, pad.l + 8, yCs - 6, {
        color: t.amber,
        size: 10,
        align: 'left',
      });
    }

    // Critical sonic point r_c marker
    const xRc = Number.isFinite(s.r_sonic_rstar) && s.r_sonic_rstar > 0 ? xOf(s.r_sonic_rstar) : NaN;
    if (Number.isFinite(xRc) && xRc >= pad.l && xRc <= pad.l + pw) {
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = t.amber;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(xRc, pad.t);
      ctx.lineTo(xRc, pad.t + ph);
      ctx.stroke();
      ctx.restore();
      drawMathText(ctx, `r_{c} = ${safeFixed(s.r_sonic_rstar, 1)} R_{★}`, xRc + 5, pad.t + 16, {
        color: t.amber,
        size: 10,
        align: 'left',
      });
    }

    // Alfven surface r_A vertical marker
    if (Number.isFinite(s.r_alfven_rstar) && xAlf >= pad.l && xAlf <= pad.l + pw) {
      ctx.save();
      ctx.setLineDash([5, 3]);
      ctx.strokeStyle = t.rose;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(xAlf, pad.t);
      ctx.lineTo(xAlf, pad.t + ph);
      ctx.stroke();
      ctx.restore();
      const placeLeft = xAlf > pad.l + pw - 115;
      drawMathText(
        ctx,
        `r_{A} = ${safeFixed(s.r_alfven_rstar, 1)} R_{★}`,
        placeLeft ? xAlf - 6 : xAlf + 6,
        pad.t + 32,
        { color: t.rose, size: 10, weight: 600, align: placeLeft ? 'right' : 'left' },
      );
    }

    // Planet orbital radius marker
    const aRstar =
      Number.isFinite(p.a_orb_au) && Number.isFinite(p.r_star_rsun) && p.r_star_rsun > 0
        ? (p.a_orb_au * 215.032) / p.r_star_rsun
        : NaN;
    const xOrb = Number.isFinite(aRstar) && aRstar > 0 ? xOf(aRstar) : NaN;
    if (Number.isFinite(xOrb) && xOrb >= pad.l && xOrb <= pad.l + pw) {
      ctx.save();
      ctx.setLineDash([2, 2]);
      ctx.strokeStyle = t.emerald;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(xOrb, pad.t);
      ctx.lineTo(xOrb, pad.t + ph);
      ctx.stroke();
      ctx.restore();
      const alignRight = xOrb > pad.l + pw * 0.52;
      drawMathText(
        ctx,
        `Planet (${s.is_sub_alfvenic ? 'Sub-Alfvénic' : 'Super-Alfvénic'})`,
        alignRight ? xOrb - 6 : xOrb + 6,
        pad.t + ph - 10,
        { color: t.emerald, size: 10, weight: 600, align: alignRight ? 'right' : 'left' },
      );
    }

    // Curve 1: Alfven speed v_A(r)
    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l, pad.t, pw, ph);
    ctx.clip();

    ctx.strokeStyle = t.rose;
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    let alfStarted = false;
    for (const pt of prof) {
      if (!Number.isFinite(pt.v_alfven_kms)) continue;
      const px = xOf(pt.r_rstar);
      const py = yOf(Math.min(Math.pow(10, logVMax), Math.max(10, pt.v_alfven_kms)));
      if (!alfStarted) {
        ctx.moveTo(px, py);
        alfStarted = true;
      } else {
        ctx.lineTo(px, py);
      }
    }
    ctx.stroke();

    // Curve 2: Exact Parker transonic wind v(r)
    ctx.strokeStyle = t.cyan;
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    let windStarted = false;
    for (const pt of prof) {
      const px = xOf(pt.r_rstar);
      const py = yOf(Math.max(10, pt.v_wind_kms));
      if (!windStarted) {
        ctx.moveTo(px, py);
        windStarted = true;
      } else {
        ctx.lineTo(px, py);
      }
    }
    ctx.stroke();

    // Highlight sonic point (r_c, c_s)
    if (Number.isFinite(xRc) && Number.isFinite(yCs)) {
      ctx.fillStyle = t.amber;
      ctx.beginPath();
      ctx.arc(xRc, yCs, 4.5, 0, Math.PI * 2);
      ctx.fill();
    }

    // Highlight planet orbit on v(r)
    if (Number.isFinite(xOrb) && xOrb >= pad.l && xOrb <= pad.l + pw && Number.isFinite(s.v_wind_orbit_kms)) {
      const yOrb = yOf(Math.max(10, s.v_wind_orbit_kms));
      ctx.fillStyle = t.emerald;
      ctx.strokeStyle = t.panelBg;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(xOrb, yOrb, 5.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();

    // Frame border
    ctx.strokeStyle = t.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    // Axis labels
    drawMathText(ctx, 'Astrocentric Radius r / R_{★}', pad.l + pw * 0.5, h - 10, {
      color: t.textSec,
      size: 11,
      align: 'center',
    });
    ctx.save();
    ctx.translate(15, pad.t + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Speed (km s^{-1})', 0, 0, {
      color: t.textSec,
      size: 11,
      align: 'center',
    });
    ctx.restore();

    // Legend (clean bottom-left inside frame, zero overlap with r_c / r_A)
    const lx = pad.l + 14;
    const ly = pad.t + ph - 48;
    ctx.fillStyle = t.isLight ? 'rgba(255,255,255,0.92)' : 'rgba(13,16,23,0.90)';
    ctx.strokeStyle = t.border;
    ctx.fillRect(lx - 8, ly - 10, 146, 44);
    ctx.strokeRect(lx - 8, ly - 10, 146, 44);

    ctx.strokeStyle = t.cyan;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(lx, ly);
    ctx.lineTo(lx + 18, ly);
    ctx.stroke();
    drawMathText(ctx, 'Parker Wind v(r)', lx + 24, ly + 4, {
      color: t.text,
      size: 10.5,
      align: 'left',
    });

    ctx.strokeStyle = t.rose;
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    ctx.moveTo(lx, ly + 19);
    ctx.lineTo(lx + 18, ly + 19);
    ctx.stroke();
    drawMathText(ctx, 'Alfvén Speed v_{A}(r)', lx + 24, ly + 23, {
      color: t.text,
      size: 10.5,
      align: 'left',
    });
  }

  // ============================================================================
  // Tab 1B: Top-Down Equatorial Parker Spiral & Sub-Alfvenic Corona
  // ============================================================================
  private drawParkerSpiralPlot(): void {
    if (!this.spiralCanvas || !this.data?.summary || !this.data?.params) return;
    const setup = setupHiDpiCanvas(this.spiralCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const t = getPlotTheme();
    const s = this.data.summary;
    const p = this.data.params;

    ctx.fillStyle = t.panelBg;
    ctx.fillRect(0, 0, w, h);

    const cx = w * 0.5;
    const cy = h * 0.52;
    const rViewPx = Math.min(w, h) * 0.41;
    if (rViewPx <= 0) return;
    const aOrbSafe = Number.isFinite(p.a_orb_au) && p.a_orb_au > 0 ? p.a_orb_au : 0.05;
    const rAlfSafe = Number.isFinite(s.r_alfven_au) && s.r_alfven_au > 0 ? s.r_alfven_au : 0.01;
    const rMaxAu = Math.max(aOrbSafe * 1.38, rAlfSafe * 1.28, 0.05);
    const scale = rViewPx / rMaxAu;

    // Subtle concentric distance rings
    ctx.strokeStyle = t.grid;
    ctx.lineWidth = 1;
    for (const frac of [0.33, 0.66, 1.0]) {
      ctx.beginPath();
      ctx.arc(cx, cy, rViewPx * frac, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Sub-Alfvenic zone fill
    const rAlfPx = Math.min(rViewPx * 0.98, Math.max(10, rAlfSafe * scale));
    const alfGrad = ctx.createRadialGradient(cx, cy, 4, cx, cy, rAlfPx);
    alfGrad.addColorStop(0, t.isLight ? 'rgba(190, 18, 60, 0.22)' : 'rgba(251, 113, 133, 0.26)');
    alfGrad.addColorStop(1, t.isLight ? 'rgba(190, 18, 60, 0.06)' : 'rgba(251, 113, 133, 0.08)');
    ctx.fillStyle = alfGrad;
    ctx.beginPath();
    ctx.arc(cx, cy, rAlfPx, 0, Math.PI * 2);
    ctx.fill();

    // Alfven surface dashed boundary
    ctx.save();
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = t.rose;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(cx, cy, rAlfPx, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    // Parker Spiral Magnetic Field Lines (8 arms)
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, rViewPx, 0, Math.PI * 2);
    ctx.clip();
    for (const arm of Array.isArray(this.data.spiral_arms) ? this.data.spiral_arms : []) {
      if (!arm || !Array.isArray(arm.points_au)) continue;
      ctx.strokeStyle = arm.arm_index % 2 === 0 ? t.cyan : t.blue;
      ctx.globalAlpha = arm.arm_index % 2 === 0 ? 0.85 : 0.55;
      ctx.lineWidth = arm.arm_index % 2 === 0 ? 1.5 : 1.1;
      ctx.beginPath();
      let started = false;
      for (const pair of arm.points_au) {
        if (!Array.isArray(pair) || !isFinitePair(pair[0], pair[1])) continue;
        const px = cx + pair[0] * scale;
        const py = cy - pair[1] * scale;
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
    ctx.globalAlpha = 1.0;

    // Planet orbit circle
    const rOrbPx = Math.min(rViewPx * 0.96, aOrbSafe * scale);
    ctx.save();
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = t.emerald;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(cx, cy, rOrbPx, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    // Host star glow at center
    const starGrad = ctx.createRadialGradient(cx, cy, 1, cx, cy, 14);
    starGrad.addColorStop(0, '#fff7d6');
    starGrad.addColorStop(0.4, t.amber);
    starGrad.addColorStop(1, 'rgba(245, 158, 11, 0)');
    ctx.fillStyle = starGrad;
    ctx.beginPath();
    ctx.arc(cx, cy, 14, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(cx, cy, 3.8, 0, Math.PI * 2);
    ctx.fill();

    // Planet + local magnetosphere bow / Alfven wings at angle +32 deg
    const thetaP = 0.55;
    const pX = cx + rOrbPx * Math.cos(thetaP);
    const pY = cy - rOrbPx * Math.sin(thetaP);

    if (s.is_sub_alfvenic) {
      // Draw twin Alfven wing current tubes connecting planet back toward the star
      ctx.strokeStyle = t.rose;
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.moveTo(pX, pY);
      ctx.quadraticCurveTo((pX + cx) * 0.5 - 12, (pY + cy) * 0.5 - 10, cx + 6, cy - 4);
      ctx.moveTo(pX, pY);
      ctx.quadraticCurveTo((pX + cx) * 0.5 + 12, (pY + cy) * 0.5 + 10, cx - 4, cy + 6);
      ctx.stroke();
    } else {
      // Magnetopause bow shock arc facing the star
      const angleToStar = Math.atan2(cy - pY, cx - pX);
      const rMpSafe = Number.isFinite(s.r_mp_rp) && s.r_mp_rp >= 0 ? s.r_mp_rp : 1.0;
      const bowR = Math.min(20, Math.max(8, 5 + rMpSafe * 1.1));
      ctx.strokeStyle = t.emerald;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(pX, pY, bowR, angleToStar - 1.15, angleToStar + 1.15);
      ctx.stroke();
    }

    ctx.fillStyle = t.emerald;
    ctx.strokeStyle = t.panelBg;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.arc(pX, pY, 5.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Annotations
    drawMathText(ctx, `a_{orb} = ${safeFixed(p.a_orb_au, 3)} AU`, 14, 20, {
      color: t.emerald,
      size: 10.5,
      weight: 600,
    });
    drawMathText(
      ctx,
      `r_{A} = ${safeFixed(s.r_alfven_au, 3)} AU (${safeFixed(s.r_alfven_rstar, 1)} R_{★})`,
      14,
      36,
      {
        color: t.rose,
        size: 10.5,
      },
    );
    drawMathText(
      ctx,
      `Spiral Angle ψ = ${safeFixed(s.parker_angle_deg, 1)}°`,
      w - 14,
      20,
      { color: t.cyan, size: 10.5, align: 'right' },
    );
    drawMathText(
      ctx,
      s.is_sub_alfvenic ? 'Regime: Sub-Alfvénic (Alfvén Wings)' : 'Regime: Super-Alfvénic Bow Shock',
      w * 0.5,
      h - 12,
      { color: s.is_sub_alfvenic ? t.rose : t.emerald, size: 11, weight: 600, align: 'center' },
    );
  }

  // ============================================================================
  // Tab 2A: Radial Wind Pressures P_ram(r), P_B(r), P_th(r)
  // ============================================================================
  private drawPressureProfilePlot(): void {
    if (!this.pressureCanvas || !this.data?.summary || !this.data?.params) return;
    const setup = setupHiDpiCanvas(this.pressureCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const t = getPlotTheme();
    const prof = (Array.isArray(this.data.radial_profile) ? this.data.radial_profile : []).filter(
      (pt) => pt && typeof pt.r_rstar === 'number' && Number.isFinite(pt.r_rstar) && pt.r_rstar > 0,
    );
    const s = this.data.summary;
    const p = this.data.params;
    if (prof.length === 0) return;

    ctx.fillStyle = t.panelBg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 64, r: 22, t: 28, b: 44 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;
    if (pw <= 0 || ph <= 0) return;

    const logRMin = Math.log10(Math.max(1.0, prof[0]?.r_rstar ?? 1.0));
    const logRMax = Math.max(logRMin + 0.1, Math.log10(Math.max(10.0, prof[prof.length - 1]?.r_rstar ?? 200.0)));

    let logPMin = -10.0;
    let logPMax = 1.0;
    for (const pt of prof) {
      for (const pv of [pt.p_ram_dyn_cm2, pt.p_mag_dyn_cm2, pt.p_th_dyn_cm2]) {
        if (typeof pv === 'number' && Number.isFinite(pv) && pv > 1e-18) {
          const lp = Math.log10(pv);
          if (lp < logPMin) logPMin = lp;
          if (lp > logPMax) logPMax = lp;
        }
      }
    }
    logPMin = Math.max(-12, Math.floor(logPMin) - 0.5);
    logPMax = Math.min(6, Math.max(logPMin + 1, Math.ceil(logPMax) + 0.5));

    const xOf = (rRstar: number) =>
      pad.l + ((Math.log10(Math.max(1e-3, rRstar)) - logRMin) / (logRMax - logRMin)) * pw;
    const yOf = (pDyn: number) =>
      pad.t + (1 - (Math.log10(Math.max(1e-18, pDyn)) - logPMin) / (logPMax - logPMin)) * ph;

    // Grid
    ctx.strokeStyle = t.grid;
    ctx.lineWidth = 1;
    for (let dec = Math.ceil(logRMin); dec <= Math.floor(logRMax); dec++) {
      const gx = xOf(Math.pow(10, dec));
      ctx.beginPath();
      ctx.moveTo(gx, pad.t);
      ctx.lineTo(gx, pad.t + ph);
      ctx.stroke();
      drawMathText(ctx, dec === 0 ? '1' : `10^{${dec}}`, gx, pad.t + ph + 15, {
        color: t.textMuted,
        size: 10,
        align: 'center',
      });
    }
    for (let dec = Math.ceil(logPMin); dec <= Math.floor(logPMax); dec += 2) {
      const gy = yOf(Math.pow(10, dec));
      if (gy < pad.t || gy > pad.t + ph) continue;
      ctx.beginPath();
      ctx.moveTo(pad.l, gy);
      ctx.lineTo(pad.l + pw, gy);
      ctx.stroke();
      drawMathText(ctx, `10^{${dec}}`, pad.l - 7, gy + 3, {
        color: t.textMuted,
        size: 10,
        align: 'right',
      });
    }

    // Earth 1 AU reference ram pressure line (2e-8 dyn/cm^2)
    const yEarth = yOf(2.0e-8);
    if (yEarth >= pad.t && yEarth <= pad.t + ph) {
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = t.slate;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(pad.l, yEarth);
      ctx.lineTo(pad.l + pw, yEarth);
      ctx.stroke();
      ctx.restore();
      drawMathText(ctx, 'Earth 1 AU P_ram (2 nPa)', pad.l + 8, yEarth - 6, {
        color: t.slate,
        size: 9.8,
        align: 'left',
      });
    }

    // Planet orbital radius vertical line
    const aRstar =
      Number.isFinite(p.a_orb_au) && Number.isFinite(p.r_star_rsun) && p.r_star_rsun > 0
        ? (p.a_orb_au * 215.032) / p.r_star_rsun
        : NaN;
    const xOrb = Number.isFinite(aRstar) && aRstar > 0 ? xOf(aRstar) : NaN;
    if (Number.isFinite(xOrb) && xOrb >= pad.l && xOrb <= pad.l + pw) {
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = t.emerald;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(xOrb, pad.t);
      ctx.lineTo(xOrb, pad.t + ph);
      ctx.stroke();
      ctx.restore();
      const alignRight = xOrb > pad.l + pw * 0.55;
      drawMathText(
        ctx,
        `a_{orb} = ${safeFixed(p.a_orb_au, 3)} AU`,
        alignRight ? xOrb - 6 : xOrb + 6,
        pad.t + ph - 12,
        {
          color: t.emerald,
          size: 10,
          weight: 600,
          align: alignRight ? 'right' : 'left',
        },
      );
    }

    // Curves
    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l, pad.t, pw, ph);
    ctx.clip();

    const drawCurve = (getter: (pt: WindRadialPoint) => number, color: string, width: number) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      let started = false;
      for (const pt of prof) {
        const val = getter(pt);
        if (!Number.isFinite(val)) continue;
        const px = xOf(pt.r_rstar);
        const py = yOf(val);
        if (!started) {
          ctx.moveTo(px, py);
          started = true;
        } else {
          ctx.lineTo(px, py);
        }
      }
      ctx.stroke();
    };

    drawCurve((pt) => pt.p_th_dyn_cm2, t.amber, 1.8);
    drawCurve((pt) => pt.p_mag_dyn_cm2, t.rose, 2.2);
    drawCurve((pt) => pt.p_ram_dyn_cm2, t.cyan, 2.5);

    if (Number.isFinite(xOrb) && xOrb >= pad.l && xOrb <= pad.l + pw && Number.isFinite(s.p_tot_orbit_dyn_cm2)) {
      ctx.fillStyle = t.emerald;
      ctx.beginPath();
      ctx.arc(xOrb, yOf(s.p_tot_orbit_dyn_cm2), 5, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    ctx.strokeStyle = t.border;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    drawMathText(ctx, 'Astrocentric Radius r / R_{★}', pad.l + pw * 0.5, h - 10, {
      color: t.textSec,
      size: 11,
      align: 'center',
    });
    ctx.save();
    ctx.translate(15, pad.t + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Pressure (dyn cm^{-2})', 0, 0, {
      color: t.textSec,
      size: 11,
      align: 'center',
    });
    ctx.restore();

    // Legend (clean top-right box with explicit left alignment)
    const lx = pad.l + pw - 134;
    const ly = pad.t + 16;
    ctx.fillStyle = t.isLight ? 'rgba(255,255,255,0.92)' : 'rgba(13,16,23,0.90)';
    ctx.strokeStyle = t.border;
    ctx.fillRect(lx - 8, ly - 10, 134, 62);
    ctx.strokeRect(lx - 8, ly - 10, 134, 62);
    const items: Array<[string, string]> = [
      ['Ram P_ram', t.cyan],
      ['Magnetic P_B', t.rose],
      ['Thermal P_th', t.amber],
    ];
    items.forEach(([lbl, col], i) => {
      const yy = ly + i * 18;
      ctx.strokeStyle = col;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(lx, yy);
      ctx.lineTo(lx + 16, yy);
      ctx.stroke();
      drawMathText(ctx, lbl, lx + 22, yy + 4, { color: t.text, size: 10.5, align: 'left' });
    });
  }

  // ============================================================================
  // Tab 2B: Planetary Dipole Magnetopause Standoff Visual Schematic (Active vs. Earth)
  // ============================================================================
  private drawMagnetopauseSchematic(): void {
    if (!this.magCanvas || !this.data?.summary || !this.data?.params) return;
    const setup = setupHiDpiCanvas(this.magCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const t = getPlotTheme();
    const s = this.data.summary;
    const p = this.data.params;

    ctx.fillStyle = t.panelBg;
    ctx.fillRect(0, 0, w, h);

    const cx = w * 0.62;
    const cy = h * 0.53;
    const rMpSafe = Number.isFinite(s.r_mp_rp) && s.r_mp_rp > 0 ? s.r_mp_rp : 1.0;
    const maxRp = Math.max(12.5, rMpSafe * 1.25);
    const pxPerRp = Math.min(w * 0.52, h * 0.44) / maxRp;
    if (!Number.isFinite(pxPerRp) || pxPerRp <= 0) return;

    // Incoming stellar wind arrows from left -> right
    ctx.strokeStyle = t.isLight ? 'rgba(3, 105, 161, 0.25)' : 'rgba(56, 189, 248, 0.24)';
    ctx.lineWidth = 1.3;
    for (let row = -4; row <= 4; row++) {
      const yy = cy + row * (h * 0.085);
      ctx.beginPath();
      ctx.moveTo(18, yy);
      ctx.lineTo(95, yy);
      ctx.lineTo(88, yy - 3.5);
      ctx.moveTo(95, yy);
      ctx.lineTo(88, yy + 3.5);
      ctx.stroke();
    }
    drawMathText(ctx, 'Stellar Wind', 22, 26, { color: t.cyan, size: 11, weight: 600, align: 'left' });
    drawMathText(ctx, `v_rel = ${safeFixed(s.v_rel_orbit_kms, 0)} km s^{-1}`, 22, 42, {
      color: t.textSec,
      size: 10,
      align: 'left',
    });
    drawMathText(ctx, `P_ram = ${formatSciPlain(s.p_ram_ratio_earth, 1)}x Earth`, 22, 57, {
      color: t.textSec,
      size: 10,
      align: 'left',
    });

    // Helper: Shue (1997) magnetopause curve r(theta) = R_MP * (2 / (1 + cos theta))^0.55
    const drawMagnetopauseCurve = (
      rmpRp: number,
      strokeColor: string,
      fillColor: string | null,
      dashed: boolean,
      lineWidth: number,
    ) => {
      ctx.save();
      if (dashed) ctx.setLineDash([5, 4]);
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = lineWidth;
      ctx.beginPath();
      const nPts = 90;
      for (let i = 0; i <= nPts; i++) {
        const theta = -2.35 + (i / nPts) * 4.70;
        const denom = Math.max(0.18, 1.0 + Math.cos(theta));
        const rRp = rmpRp * Math.pow(2.0 / denom, 0.56);
        const px = cx - rRp * Math.cos(theta) * pxPerRp;
        const py = cy - rRp * Math.sin(theta) * pxPerRp;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      if (fillColor) {
        ctx.fillStyle = fillColor;
        ctx.fill();
      }
      ctx.stroke();
      ctx.restore();
    };

    // Earth 10 R_p reference magnetopause (dashed)
    drawMagnetopauseCurve(
      10.0,
      t.slate,
      null,
      true,
      1.5,
    );

    // Active planet magnetopause (filled + solid)
    const activeColor = s.is_sub_alfvenic ? t.rose : s.r_mp_rp >= 6.0 ? t.emerald : t.amber;
    const activeFill = s.is_sub_alfvenic
      ? t.isLight
        ? 'rgba(190,18,60,0.10)'
        : 'rgba(251,113,133,0.14)'
      : t.isLight
        ? 'rgba(21,128,61,0.10)'
        : 'rgba(74,222,128,0.12)';
    drawMagnetopauseCurve(rMpSafe, activeColor, activeFill, false, 2.6);

    // Bow shock (if super-Alfvenic) or Alfven wing tubes (if sub-Alfvenic)
    if (!s.is_sub_alfvenic) {
      drawMagnetopauseCurve(rMpSafe * 1.26, t.cyan, null, true, 1.4);
    } else {
      ctx.strokeStyle = t.rose;
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.moveTo(cx, cy - pxPerRp);
      ctx.lineTo(cx - w * 0.24, cy - h * 0.36);
      ctx.moveTo(cx, cy + pxPerRp);
      ctx.lineTo(cx - w * 0.24, cy + h * 0.36);
      ctx.stroke();
    }

    // Planetary dipole field loops inside magnetopause
    const lMax = Math.max(1.4, Math.min(rMpSafe * 0.92, 9.0));
    ctx.strokeStyle = activeColor;
    ctx.globalAlpha = 0.55;
    ctx.lineWidth = 1.2;
    for (const frac of [0.42, 0.70, 0.95]) {
      const lShell = Math.max(1.2, lMax * frac);
      for (const side of [-1, 1]) {
        ctx.beginPath();
        for (let i = 0; i <= 40; i++) {
          const lat = -Math.PI * 0.45 + (i / 40) * Math.PI * 0.90;
          const rDip = lShell * Math.cos(lat) * Math.cos(lat);
          if (rDip < 1.0) continue;
          const px = cx + side * rDip * Math.cos(lat) * pxPerRp;
          const py = cy - rDip * Math.sin(lat) * pxPerRp;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1.0;

    // Planet body (1 R_p)
    const pRadPx = Math.max(6, pxPerRp);
    const pGrad = ctx.createRadialGradient(cx - pRadPx * 0.3, cy - pRadPx * 0.3, 1, cx, cy, pRadPx);
    pGrad.addColorStop(0, '#93c5fd');
    pGrad.addColorStop(1, '#1d4ed8');
    ctx.fillStyle = pGrad;
    ctx.beginPath();
    ctx.arc(cx, cy, pRadPx, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = t.text;
    ctx.lineWidth = 1.2;
    ctx.stroke();

    // Dimension callout bar for R_MP
    const xStand = cx - rMpSafe * pxPerRp;
    const yDim = cy + Math.min(h * 0.28, Math.max(44, rMpSafe * pxPerRp * 0.55));
    ctx.strokeStyle = activeColor;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(xStand, yDim);
    ctx.lineTo(cx, yDim);
    ctx.moveTo(xStand, yDim - 5);
    ctx.lineTo(xStand, yDim + 5);
    ctx.moveTo(cx, yDim - 5);
    ctx.lineTo(cx, yDim + 5);
    ctx.stroke();

    const dimLabelX = Math.min(w - 110, Math.max(110, 0.5 * (xStand + cx)));
    ctx.fillStyle = t.isLight ? 'rgba(255,255,255,0.92)' : 'rgba(13,16,23,0.90)';
    ctx.strokeStyle = t.border;
    ctx.fillRect(dimLabelX - 92, yDim + 7, 184, 20);
    ctx.strokeRect(dimLabelX - 92, yDim + 7, 184, 20);
    drawMathText(
      ctx,
      `R_{MP} = ${safeFixed(s.r_mp_rp, 2)} R_{p}  (B_{p} = ${safeFixed(p.b_planet_gauss, 2)} G)`,
      dimLabelX,
      yDim + 21,
      { color: activeColor, size: 10.5, weight: 600, align: 'center' },
    );

    // Earth reference label
    drawMathText(ctx, 'Earth Benchmark (10 R_{p})', cx - 10 * pxPerRp, cy - h * 0.37, {
      color: t.slate,
      size: 10,
      align: 'center',
    });

    // Bottom regime banner
    drawMathText(
      ctx,
      typeof s.magnetosphere_regime === 'string' ? s.magnetosphere_regime : '\u2014',
      w * 0.5,
      h - 14,
      {
        color: activeColor,
        size: 11.5,
        weight: 600,
        align: 'center',
      },
    );
  }

  // ============================================================================
  // Tab 3A: 5 Gyr XUV Photoevaporation Evolution R_p(t) & Mdot_esc(t)
  // ============================================================================
  private drawPhotoevapEvolutionPlot(): void {
    if (!this.evoCanvas || !this.data?.summary || !this.data?.params) return;
    const setup = setupHiDpiCanvas(this.evoCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const t = getPlotTheme();
    const track = (Array.isArray(this.data.photoevap_track) ? this.data.photoevap_track : []).filter(
      (pt) => pt && isFinitePair(pt.t_gyr, pt.r_planet_rearth) && pt.t_gyr > 0,
    );
    const s = this.data.summary;
    const p = this.data.params;
    if (track.length === 0) return;

    ctx.fillStyle = t.panelBg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 56, r: 62, t: 28, b: 44 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;
    if (pw <= 0 || ph <= 0) return;

    const logTMin = Math.log10(0.01); // 10 Myr
    const ageSafe = Number.isFinite(p.age_gyr) && p.age_gyr > 0 ? p.age_gyr : 5.0;
    const logTMax = Math.max(logTMin + 0.1, Math.log10(Math.max(5.0, ageSafe)));

    let rMin = 0.8;
    let rMax = 3.8;
    let logMMin = 4.0;
    let logMMax = 12.0;
    for (const pt of track) {
      if (pt.r_planet_rearth * 1.15 > rMax) rMax = pt.r_planet_rearth * 1.15;
      if (pt.r_planet_rearth * 0.85 < rMin) rMin = Math.max(0.5, pt.r_planet_rearth * 0.85);
      if (Number.isFinite(pt.m_dot_esc_g_s) && pt.m_dot_esc_g_s > 1e3) {
        const lm = Math.log10(pt.m_dot_esc_g_s);
        if (lm + 0.5 > logMMax) logMMax = Math.min(24, Math.ceil(lm + 0.5));
      }
    }
    if (rMax <= rMin) rMax = rMin + 1.0;

    const xOf = (tGyr: number) =>
      pad.l + ((Math.log10(Math.max(0.01, tGyr)) - logTMin) / (logTMax - logTMin)) * pw;
    const yROf = (rRe: number) => pad.t + (1 - (rRe - rMin) / (rMax - rMin)) * ph;
    const yMOf = (mdot: number) =>
      pad.t + (1 - (Math.log10(Math.max(1e4, mdot)) - logMMin) / (logMMax - logMMin)) * ph;

    // Fulton Radius Valley horizontal band (1.5 - 2.0 R_earth) when in range
    if (rMax >= 1.6 && rMin <= 2.1) {
      const yTop = Math.max(pad.t, yROf(2.0));
      const yBot = Math.min(pad.t + ph, yROf(1.5));
      if (yBot > yTop) {
        ctx.fillStyle = t.isLight ? 'rgba(234, 179, 8, 0.14)' : 'rgba(234, 179, 8, 0.13)';
        ctx.fillRect(pad.l, yTop, pw, yBot - yTop);
        drawMathText(ctx, 'Fulton Radius Valley (1.5-2.0 R_{⊕})', pad.l + 8, yTop + 14, {
          color: t.amber,
          size: 9.8,
          weight: 600,
          align: 'left',
        });
      }
    }

    // Gridlines
    ctx.strokeStyle = t.grid;
    ctx.lineWidth = 1;
    const timeTicks = [0.01, 0.03, 0.1, 0.3, 1.0, 5.0];
    for (const tk of timeTicks) {
      if (Math.log10(tk) > logTMax + 0.02) continue;
      const gx = xOf(tk);
      ctx.beginPath();
      ctx.moveTo(gx, pad.t);
      ctx.lineTo(gx, pad.t + ph);
      ctx.stroke();
      ctx.fillStyle = t.textMuted;
      ctx.font = `10px ${UI_SANS}`;
      ctx.textAlign = 'center';
      const lbl = tk < 1.0 ? `${Math.round(tk * 1000)} Myr` : `${tk.toFixed(0)} Gyr`;
      ctx.fillText(lbl, gx, pad.t + ph + 15);
    }

    // Left y-axis ticks (R_p)
    const nYTicks = 5;
    for (let i = 0; i <= nYTicks; i++) {
      const rv = rMin + (i / nYTicks) * (rMax - rMin);
      const gy = yROf(rv);
      ctx.beginPath();
      ctx.moveTo(pad.l, gy);
      ctx.lineTo(pad.l + pw, gy);
      ctx.stroke();
      ctx.fillStyle = t.cyan;
      ctx.font = `10px ${UI_SANS}`;
      ctx.textAlign = 'right';
      ctx.fillText(rv.toFixed(1), pad.l - 7, gy + 3);
    }

    // Right y-axis ticks (log10 Mdot_esc)
    for (let dec = Math.ceil(logMMin); dec <= Math.floor(logMMax); dec += 2) {
      const gy = yMOf(Math.pow(10, dec));
      if (gy < pad.t || gy > pad.t + ph) continue;
      drawMathText(ctx, `10^{${dec}}`, pad.l + pw + 7, gy + 3, {
        color: t.orange,
        size: 10,
        align: 'left',
      });
    }

    // Plot curves
    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l, pad.t, pw, ph);
    ctx.clip();

    // Right axis curve: Mass-loss rate Mdot_esc(t)
    ctx.strokeStyle = t.orange;
    ctx.lineWidth = 2.0;
    ctx.setLineDash([5, 3]);
    ctx.beginPath();
    let startedM = false;
    for (const pt of track) {
      if (!Number.isFinite(pt.m_dot_esc_g_s) || pt.m_dot_esc_g_s <= 1e3) continue;
      const px = xOf(pt.t_gyr);
      const py = yMOf(pt.m_dot_esc_g_s);
      if (!startedM) {
        ctx.moveTo(px, py);
        startedM = true;
      } else {
        ctx.lineTo(px, py);
      }
    }
    ctx.stroke();
    ctx.setLineDash([]);

    // Left axis curve: Planet radius R_p(t)
    ctx.strokeStyle = t.cyan;
    ctx.lineWidth = 2.8;
    ctx.beginPath();
    track.forEach((pt, idx) => {
      const px = xOf(pt.t_gyr);
      const py = yROf(pt.r_planet_rearth);
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();

    // Start & end markers
    const first = track[0];
    const last = track[track.length - 1];
    if (first && last) {
      ctx.fillStyle = t.violet;
      ctx.beginPath();
      ctx.arc(xOf(first.t_gyr), yROf(first.r_planet_rearth), 5, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = t.emerald;
      ctx.beginPath();
      ctx.arc(xOf(last.t_gyr), yROf(last.r_planet_rearth), 5.5, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    ctx.strokeStyle = t.border;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    drawMathText(ctx, 'System Age t (log scale)', pad.l + pw * 0.5, h - 10, {
      color: t.textSec,
      size: 11,
      align: 'center',
    });
    ctx.save();
    ctx.translate(14, pad.t + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Planet Radius R_{p} (R_{⊕})', 0, 0, {
      color: t.cyan,
      size: 11,
      align: 'center',
    });
    ctx.restore();

    ctx.save();
    ctx.translate(w - 12, pad.t + ph * 0.5);
    ctx.rotate(Math.PI / 2);
    drawMathText(ctx, 'Mass-Loss Rate (g s^{-1})', 0, 0, {
      color: t.orange,
      size: 10.5,
      align: 'center',
    });
    ctx.restore();

    // Legend
    const lx = pad.l + pw - 150;
    const ly = pad.t + 16;
    ctx.fillStyle = t.isLight ? 'rgba(255,255,255,0.92)' : 'rgba(13,16,23,0.90)';
    ctx.strokeStyle = t.border;
    ctx.fillRect(lx - 8, ly - 10, 152, 44);
    ctx.strokeRect(lx - 8, ly - 10, 152, 44);
    ctx.strokeStyle = t.cyan;
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.moveTo(lx, ly);
    ctx.lineTo(lx + 18, ly);
    ctx.stroke();
    drawMathText(
      ctx,
      `R_{p}(t): ${safeFixed(s.r_planet_init_rearth, 1)} → ${safeFixed(s.r_planet_final_rearth, 1)}`,
      lx + 24,
      ly + 4,
      {
        color: t.text,
        size: 10,
        align: 'left',
      },
    );
    ctx.save();
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = t.orange;
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    ctx.moveTo(lx, ly + 19);
    ctx.lineTo(lx + 18, ly + 19);
    ctx.stroke();
    ctx.restore();
    drawMathText(ctx, 'Escape Rate (right)', lx + 24, ly + 23, {
      color: t.text,
      size: 10,
      align: 'left',
    });
  }

  // ============================================================================
  // Tab 3B: Kepler Fulton (2017) Radius-Period Valley Population Plane
  // ============================================================================
  private drawFultonValleyPlot(): void {
    if (!this.fultonCanvas || !this.data?.summary) return;
    const setup = setupHiDpiCanvas(this.fultonCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const t = getPlotTheme();
    const pop = (Array.isArray(this.data.fulton_population) ? this.data.fulton_population : []).filter(
      (pt) => pt && isFinitePair(pt.p_orb_days, pt.r_final_rearth),
    );
    const valley = (Array.isArray(this.data.valley_curve) ? this.data.valley_curve : []).filter(
      (pt) =>
        pt &&
        Number.isFinite(pt.p_orb_days) &&
        Number.isFinite(pt.r_upper_rearth) &&
        Number.isFinite(pt.r_lower_rearth) &&
        Number.isFinite(pt.r_valley_rearth),
    );
    const s = this.data.summary;

    ctx.fillStyle = t.panelBg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 56, r: 22, t: 28, b: 44 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;
    if (pw <= 0 || ph <= 0) return;

    const logPMin = 0.0; // 1 day
    const logPMax = 2.05; // ~112 days
    const logRMin = Math.log10(0.85);
    const logRMax = Math.log10(4.8);

    const xOf = (pDays: number) =>
      pad.l + ((Math.log10(Math.max(0.5, pDays)) - logPMin) / (logPMax - logPMin)) * pw;
    const yOf = (rRe: number) =>
      pad.t + (1 - (Math.log10(Math.max(0.5, rRe)) - logRMin) / (logRMax - logRMin)) * ph;

    // Gridlines
    ctx.strokeStyle = t.grid;
    ctx.lineWidth = 1;
    for (const pTick of [1, 3, 10, 30, 100]) {
      const gx = xOf(pTick);
      ctx.beginPath();
      ctx.moveTo(gx, pad.t);
      ctx.lineTo(gx, pad.t + ph);
      ctx.stroke();
      ctx.fillStyle = t.textMuted;
      ctx.font = `10px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.fillText(`${pTick} d`, gx, pad.t + ph + 15);
    }
    for (const rTick of [1.0, 1.5, 2.0, 3.0, 4.0]) {
      const gy = yOf(rTick);
      ctx.beginPath();
      ctx.moveTo(pad.l, gy);
      ctx.lineTo(pad.l + pw, gy);
      ctx.stroke();
      ctx.fillStyle = t.textMuted;
      ctx.font = `10px ${UI_SANS}`;
      ctx.textAlign = 'right';
      ctx.fillText(rTick.toFixed(1), pad.l - 7, gy + 3);
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l, pad.t, pw, ph);
    ctx.clip();

    // Analytical Fulton / Van Eylen+18 Radius Valley shaded ribbon
    if (valley.length > 1) {
      ctx.fillStyle = t.isLight ? 'rgba(234, 179, 8, 0.16)' : 'rgba(234, 179, 8, 0.14)';
      ctx.beginPath();
      valley.forEach((pt, idx) => {
        const px = xOf(pt.p_orb_days);
        const py = yOf(pt.r_upper_rearth);
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      for (let i = valley.length - 1; i >= 0; i--) {
        const pt = valley[i];
        ctx.lineTo(xOf(pt.p_orb_days), yOf(pt.r_lower_rearth));
      }
      ctx.closePath();
      ctx.fill();

      ctx.save();
      ctx.setLineDash([5, 4]);
      ctx.strokeStyle = t.amber;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      valley.forEach((pt, idx) => {
        const px = xOf(pt.p_orb_days);
        const py = yOf(pt.r_valley_rearth);
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
      ctx.restore();
    }

    // Evolved 160-planet Kepler population scatter
    for (const pt of pop) {
      const px = xOf(pt.p_orb_days);
      const py = yOf(pt.r_final_rearth);
      if (pt.regime === 'sub_neptune') {
        ctx.fillStyle = t.isLight ? 'rgba(3, 105, 161, 0.72)' : 'rgba(56, 189, 248, 0.78)';
      } else if (pt.regime === 'super_earth') {
        ctx.fillStyle = t.isLight ? 'rgba(194, 65, 12, 0.72)' : 'rgba(251, 146, 60, 0.78)';
      } else {
        ctx.fillStyle = t.amber;
      }
      ctx.beginPath();
      ctx.arc(px, py, 3.2, 0, Math.PI * 2);
      ctx.fill();
    }

    // Active planet evolutionary arrow (if inside period/radius window, or clamped cleanly)
    if (
      Number.isFinite(s.p_orb_days) &&
      Number.isFinite(s.r_planet_init_rearth) &&
      Number.isFinite(s.r_planet_final_rearth)
    ) {
      const pClamped = Math.min(105, Math.max(1.1, s.p_orb_days));
      const r0Clamped = Math.min(4.6, Math.max(0.88, s.r_planet_init_rearth));
      const r1Clamped = Math.min(4.6, Math.max(0.88, s.r_planet_final_rearth));
      const ax = xOf(pClamped);
      const ay0 = yOf(r0Clamped);
      const ay1 = yOf(r1Clamped);

      // Arrow shaft
      ctx.strokeStyle = t.emerald;
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.moveTo(ax, ay0);
      ctx.lineTo(ax, ay1);
      ctx.stroke();

      // Arrowhead
      if (Math.abs(ay1 - ay0) > 8) {
        const dir = ay1 > ay0 ? 1 : -1;
        ctx.fillStyle = t.emerald;
        ctx.beginPath();
        ctx.moveTo(ax, ay1);
        ctx.lineTo(ax - 5, ay1 - dir * 9);
        ctx.lineTo(ax + 5, ay1 - dir * 9);
        ctx.closePath();
        ctx.fill();
      }

      // Initial (10 Myr) hollow circle & Final (5 Gyr) solid diamond/circle
      ctx.fillStyle = t.panelBg;
      ctx.strokeStyle = t.violet;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.arc(ax, ay0, 5.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = t.emerald;
      ctx.strokeStyle = t.panelBg;
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.arc(ax, ay1, 6.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // Region annotations
    drawMathText(ctx, 'Sub-Neptunes (H/He Envelopes)', pad.l + pw - 10, pad.t + 18, {
      color: t.cyan,
      size: 10.5,
      weight: 600,
      align: 'right',
    });
    drawMathText(ctx, 'Stripped Super-Earths', pad.l + 10, pad.t + ph - 12, {
      color: t.orange,
      size: 10.5,
      weight: 600,
      align: 'left',
    });
    drawMathText(ctx, 'Fulton (2017) Valley', pad.l + pw - 10, yOf(1.72) - 8, {
      color: t.amber,
      size: 10,
      weight: 600,
      align: 'right',
    });
    ctx.restore();

    ctx.strokeStyle = t.border;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    drawMathText(ctx, 'Orbital Period P_{orb} (days)', pad.l + pw * 0.5, h - 10, {
      color: t.textSec,
      size: 11,
      align: 'center',
    });
    ctx.save();
    ctx.translate(15, pad.t + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Planet Radius R_{p} (R_{⊕})', 0, 0, {
      color: t.textSec,
      size: 11,
      align: 'center',
    });
    ctx.restore();
  }

  // ============================================================================
  // Tab 4: Atmospheric Retention & Magnetic Shielding Scorecard Bar Chart
  // ============================================================================
  private drawScorecardPlot(): void {
    if (!this.scoreCanvas || !this.data) return;
    const setup = setupHiDpiCanvas(this.scoreCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const t = getPlotTheme();
    const rows = Array.isArray(this.data.benchmarks) ? this.data.benchmarks : [];
    if (rows.length === 0) return;

    ctx.fillStyle = t.panelBg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 132, r: 128, t: 20, b: 26 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;
    if (pw <= 0 || ph <= 0) return;
    const barSlot = ph / Math.max(1, rows.length);
    const barH = Math.min(20, barSlot * 0.58);

    // Vertical score grid (0, 25, 50, 75, 100)
    ctx.strokeStyle = t.grid;
    ctx.lineWidth = 1;
    for (const sc of [0, 25, 50, 75, 100]) {
      const gx = pad.l + (sc / 100) * pw;
      ctx.beginPath();
      ctx.moveTo(gx, pad.t);
      ctx.lineTo(gx, pad.t + ph);
      ctx.stroke();
      ctx.fillStyle = t.textMuted;
      ctx.font = `10px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.fillText(`${sc}`, gx, pad.t + ph + 14);
    }

    rows.forEach((row, idx) => {
      if (!row) return;
      const yCenter = pad.t + (idx + 0.5) * barSlot;
      const scoreSafe = Number.isFinite(row.habitability_score)
        ? Math.max(0, Math.min(100, row.habitability_score))
        : 0;
      const bw = Math.max(3, (scoreSafe / 100) * pw);
      const col =
        scoreSafe >= 70
          ? t.emerald
          : scoreSafe >= 40
            ? t.cyan
            : row.is_sub_alfvenic
              ? t.rose
              : t.orange;

      ctx.fillStyle = t.isLight ? 'rgba(17,19,24,0.06)' : 'rgba(255,255,255,0.05)';
      ctx.fillRect(pad.l, yCenter - barH * 0.5, pw, barH);

      ctx.fillStyle = col;
      ctx.fillRect(pad.l, yCenter - barH * 0.5, bw, barH);

      ctx.fillStyle = row.id === this.preset ? t.accent : t.text;
      ctx.font = `${row.id === this.preset ? '600' : '500'} 11px ${UI_SANS}`;
      ctx.textAlign = 'right';
      ctx.fillText(row.short_name ?? '', pad.l - 10, yCenter + 4);

      ctx.fillStyle = t.textSec;
      ctx.font = `10.5px ${UI_SANS}`;
      ctx.textAlign = 'left';
      ctx.fillText(
        `${safeFixed(row.habitability_score, 0)}/100 (Rmp ${safeFixed(row.r_mp_rp, 1)})`,
        pad.l + pw + 8,
        yCenter + 4,
      );
    });

    ctx.strokeStyle = t.border;
    ctx.strokeRect(pad.l, pad.t, pw, ph);
  }

}
