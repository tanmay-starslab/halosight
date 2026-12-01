import { API_BASE } from '../api/client';
import { store } from '../state/store';
import { drawMathText, escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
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

const UI_SANS =
  "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', 'Helvetica Neue', system-ui, sans-serif";

interface PlotTheme {
  isLight: boolean;
  bg: string;
  panelBg: string;
  border: string;
  grid: string;
  text: string;
  textSec: string;
  textMuted: string;
  accent: string;
  cyan: string;
  blue: string;
  emerald: string;
  rose: string;
  violet: string;
  orange: string;
  amber: string;
  teal: string;
  slate: string;
}

function getPlotTheme(): PlotTheme {
  const isLight = store.get().theme === 'light';
  if (isLight) {
    return {
      isLight: true,
      bg: '#f8f8f5',
      panelBg: '#ffffff',
      border: 'rgba(17, 19, 24, 0.22)',
      grid: 'rgba(17, 19, 24, 0.10)',
      text: '#111318',
      textSec: '#2c313c',
      textMuted: '#4b515e',
      accent: '#9a6508',
      cyan: '#0369a1',
      blue: '#1d4ed8',
      emerald: '#15803d',
      rose: '#be123c',
      violet: '#6d28d9',
      orange: '#c2410c',
      amber: '#b45309',
      teal: '#0f766e',
      slate: '#475569',
    };
  }
  return {
    isLight: false,
    bg: '#090b10',
    panelBg: '#0d1017',
    border: 'rgba(255, 255, 255, 0.16)',
    grid: 'rgba(255, 255, 255, 0.08)',
    text: '#f4f5f7',
    textSec: '#c4cbd8',
    textMuted: '#8d96a8',
    accent: '#eab308',
    cyan: '#38bdf8',
    blue: '#60a5fa',
    emerald: '#4ade80',
    rose: '#fb7185',
    violet: '#a78bfa',
    orange: '#fb923c',
    amber: '#f59e0b',
    teal: '#2dd4bf',
    slate: '#94a3b8',
  };
}

function setupHiDpiCanvas(canvas: HTMLCanvasElement): {
  ctx: CanvasRenderingContext2D;
  w: number;
  h: number;
} | null {
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(240, Math.floor(rect.width || canvas.clientWidth || 500));
  const h = Math.max(180, Math.floor(rect.height || canvas.clientHeight || 320));
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h };
}

function downloadTextFile(
  filename: string,
  content: string,
  mime = 'text/plain;charset=utf-8',
): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function formatSciHtml(v: number, digits = 1): string {
  if (!Number.isFinite(v) || v === 0) return '0';
  const abs = Math.abs(v);
  if (abs >= 0.1 && abs < 1000) return v.toFixed(digits);
  const exp = Math.floor(Math.log10(abs));
  const mant = v / Math.pow(10, exp);
  const signExp = exp < 0 ? `\u2212${Math.abs(exp)}` : `${exp}`;
  return `${mant.toFixed(digits)} \u00d7 10<sup>${signExp}</sup>`;
}

function formatSciPlain(v: number, digits = 1): string {
  if (!Number.isFinite(v) || v === 0) return '0';
  const abs = Math.abs(v);
  if (abs >= 0.1 && abs < 1000) return v.toFixed(digits);
  const exp = Math.floor(Math.log10(abs));
  const mant = v / Math.pow(10, exp);
  return `${mant.toFixed(digits)}e${exp}`;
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
  private _focusTrap: ModalFocusTrap | null = null;
  readonly el: HTMLElement;
  private openFlag = false;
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
  private reqSeq = 0;

  private statusEl!: HTMLElement;
  private presetSelect!: HTMLSelectElement;
  private kpiStripEl!: HTMLElement;
  private benchTableBodyEl!: HTMLElement;

  private windCanvas!: HTMLCanvasElement;
  private spiralCanvas!: HTMLCanvasElement;
  private pressureCanvas!: HTMLCanvasElement;
  private magCanvas!: HTMLCanvasElement;
  private evoCanvas!: HTMLCanvasElement;
  private fultonCanvas!: HTMLCanvasElement;
  private scoreCanvas!: HTMLCanvasElement;

  private resizeObserver: ResizeObserver | null = null;
  private abortCtrl: AbortController | null = null;
  private needsRefresh = false;
  private unsubStore: (() => void) | null = null;

  constructor(private opts: StellarWindModalOptions = {}) {
    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop swind-backdrop';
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

  open(tab?: StellarWindTabId): void {
    (this._focusTrap ??= new ModalFocusTrap(this.el)).activate();
    if (tab) this.activeTab = tab;
    this.openFlag = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    uisfx.play('popover-open');
    this.attachResizeObserver();
    this.syncTabButtons();
    if (this.needsRefresh || !this.data) {
      this.needsRefresh = false;
      void this.refreshAll();
    } else {
      requestAnimationFrame(() => this.redrawActiveTab());
    }
  }

  close(opts?: { silent?: boolean }): void {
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

  destroy(): void {
    this.openFlag = false;
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.cancelPendingRequests(true);
    this.detachResizeObserver();
    this.unsubStore?.();
    this.unsubStore = null;
  }

  dispose(): void {
    this.destroy();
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

  private attachResizeObserver(): void {
    if (this.resizeObserver || typeof ResizeObserver === 'undefined') return;
    const card = this.el.querySelector('.swind-card');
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

  private renderShell(): void {
    this.el.innerHTML = `
      <div class="swind-card" role="dialog" aria-modal="true" aria-label="Parker Stellar Winds and Exoplanet Space Weather Lab" tabindex="-1">
        <header class="swind-header">
          <div class="swind-header-left">
            <span class="swind-header-icon" aria-hidden="true">${iconSvg('star', 14)}</span>
            <h2 class="swind-title">Parker Stellar Winds &amp; Exoplanet Space Weather Lab</h2>
            <span class="swind-status mono" data-slot="status">Ready</span>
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
          <button type="button" class="swind-tab-btn active" role="tab" aria-selected="true" data-tab="parker">
            1. Parker Wind &amp; Alfv&#233;n Surface
          </button>
          <button type="button" class="swind-tab-btn" role="tab" aria-selected="false" data-tab="magnetopause">
            2. Magnetopause &amp; Ram Pressure
          </button>
          <button type="button" class="swind-tab-btn" role="tab" aria-selected="false" data-tab="photoevap">
            3. XUV Photoevaporation &amp; Fulton Valley
          </button>
          <button type="button" class="swind-tab-btn" role="tab" aria-selected="false" data-tab="benchmarks">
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
            <section class="swind-panel active" data-panel="parker">
              <div class="swind-grid-2">
                <div class="swind-canvas-card">
                  <div class="swind-card-head">
                    <span class="swind-card-title">Transonic Parker Velocity <i>v</i>(<i>r</i>) &amp; Alfv&#233;n Speed <i>v</i><sub>A</sub>(<i>r</i>)</span>
                    <span class="swind-badge mono" data-slot="badge-wind">Parker 1958</span>
                  </div>
                  <div class="swind-canvas-wrap swind-tall-wrap">
                    <canvas class="swind-canvas" data-canvas="wind"></canvas>
                  </div>
                </div>

                <div class="swind-canvas-card">
                  <div class="swind-card-head">
                    <span class="swind-card-title">Equatorial Parker Spiral &amp; Sub-Alfv&#233;nic Corona</span>
                    <span class="swind-badge mono" data-slot="badge-spiral">Weber-Davis</span>
                  </div>
                  <div class="swind-canvas-wrap swind-tall-wrap">
                    <canvas class="swind-canvas" data-canvas="spiral"></canvas>
                  </div>
                </div>
              </div>
            </section>

            <!-- Tab 2: Magnetopause & Ram Pressure -->
            <section class="swind-panel" data-panel="magnetopause">
              <div class="swind-grid-2">
                <div class="swind-canvas-card">
                  <div class="swind-card-head">
                    <span class="swind-card-title">Radial Wind Pressures <i>P</i><sub>ram</sub>(<i>r</i>) vs. <i>P</i><sub>B</sub>(<i>r</i>) &amp; <i>P</i><sub>th</sub>(<i>r</i>)</span>
                    <span class="swind-badge mono" data-slot="badge-pressure">CGS Dyn/cm<sup>2</sup></span>
                  </div>
                  <div class="swind-canvas-wrap swind-tall-wrap">
                    <canvas class="swind-canvas" data-canvas="pressure"></canvas>
                  </div>
                </div>

                <div class="swind-canvas-card">
                  <div class="swind-card-head">
                    <span class="swind-card-title">Dipole Magnetopause Standoff <i>R</i><sub>MP</sub> / <i>R</i><sub>p</sub> vs. Earth Benchmark</span>
                    <span class="swind-badge mono" data-slot="badge-mag">Mead-Beard 1964</span>
                  </div>
                  <div class="swind-canvas-wrap swind-tall-wrap">
                    <canvas class="swind-canvas" data-canvas="mag"></canvas>
                  </div>
                </div>
              </div>
            </section>

            <!-- Tab 3: XUV Photoevaporation & Fulton Valley -->
            <section class="swind-panel" data-panel="photoevap">
              <div class="swind-grid-2">
                <div class="swind-canvas-card">
                  <div class="swind-card-head">
                    <span class="swind-card-title">5 Gyr XUV Photoevaporation Track <i>R</i><sub>p</sub>(<i>t</i>) &amp; Mass Loss</span>
                    <span class="swind-badge mono" data-slot="badge-evo">10 Myr to 5 Gyr</span>
                  </div>
                  <div class="swind-canvas-wrap swind-tall-wrap">
                    <canvas class="swind-canvas" data-canvas="evo"></canvas>
                  </div>
                </div>

                <div class="swind-canvas-card">
                  <div class="swind-card-head">
                    <span class="swind-card-title">Kepler Fulton (2017) Radius-Period Valley Population</span>
                    <span class="swind-badge mono" data-slot="badge-fulton">Owen &amp; Wu 2017</span>
                  </div>
                  <div class="swind-canvas-wrap swind-tall-wrap">
                    <canvas class="swind-canvas" data-canvas="fulton"></canvas>
                  </div>
                </div>
              </div>
            </section>

            <!-- Tab 4: Star-Planet Benchmarks & Escape Budget -->
            <section class="swind-panel" data-panel="benchmarks">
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
                  <canvas class="swind-canvas" data-canvas="score"></canvas>
                </div>
              </div>
            </section>
          </main>
        </div>
      </div>
    `;

    this.statusEl = this.el.querySelector('[data-slot="status"]')!;
    this.presetSelect = this.el.querySelector('[data-slot="preset-select"]')!;
    this.kpiStripEl = this.el.querySelector('[data-slot="kpi-strip"]')!;
    this.benchTableBodyEl = this.el.querySelector('[data-slot="bench-tbody"]')!;

    this.windCanvas = this.el.querySelector('[data-canvas="wind"]')!;
    this.spiralCanvas = this.el.querySelector('[data-canvas="spiral"]')!;
    this.pressureCanvas = this.el.querySelector('[data-canvas="pressure"]')!;
    this.magCanvas = this.el.querySelector('[data-canvas="mag"]')!;
    this.evoCanvas = this.el.querySelector('[data-canvas="evo"]')!;
    this.fultonCanvas = this.el.querySelector('[data-canvas="fulton"]')!;
    this.scoreCanvas = this.el.querySelector('[data-canvas="score"]')!;

    this.syncSlidersFromPreset(this.preset);
  }

  private syncSlidersFromPreset(preset: StellarWindPresetId): void {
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

    this.presetSelect.value = preset;
    this.setSlider('tcor', this.tCorMk, this.tCorMk.toFixed(2));
    this.setSlider('bstar', this.logBStar, Math.pow(10, this.logBStar).toFixed(1));
    this.setSlider('prot', this.pRotDays, this.pRotDays.toFixed(1));
    this.setSlider('mstar', this.mStar, this.mStar.toFixed(2));
    this.setSlider('aorb', this.logAOrb, Math.pow(10, this.logAOrb).toFixed(3));
    this.setSlider('mplanet', this.logMPlanet, Math.pow(10, this.logMPlanet).toFixed(1));
    this.setSlider('fenv', Math.min(15.0, this.fEnvPct), `${this.fEnvPct.toFixed(1)}%`);
    this.setSlider('bplanet', this.bPlanet, this.bPlanet.toFixed(2));
    this.setSlider('eps', this.epsXuv, this.epsXuv.toFixed(2));
  }

  private setSlider(key: string, val: number, label: string): void {
    const inp = this.el.querySelector<HTMLInputElement>(`[data-slider="${key}"]`);
    if (inp) inp.value = String(val);
    const out = this.el.querySelector<HTMLElement>(`[data-val="${key}"]`);
    if (out) out.textContent = label;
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
    this.el.querySelector('[data-action="export-bibtex"]')?.addEventListener('click', () => {
      void this.handleExport('bibtex');
    });

    this.presetSelect.addEventListener('change', () => {
      this.preset = this.presetSelect.value as StellarWindPresetId;
      this.syncSlidersFromPreset(this.preset);
      void this.refreshAll();
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.tab as StellarWindTabId;
        if (!tab || tab === this.activeTab) return;
        this.activeTab = tab;
        uisfx.play('click');
        this.syncTabButtons();
        requestAnimationFrame(() => this.redrawActiveTab());
      });
    });

    const bindRange = (key: string, onChange: (v: number) => string) => {
      const inp = this.el.querySelector<HTMLInputElement>(`[data-slider="${key}"]`);
      const out = this.el.querySelector<HTMLElement>(`[data-val="${key}"]`);
      if (!inp) return;
      inp.addEventListener('input', () => {
        const v = Number(inp.value);
        if (out) out.textContent = onChange(v);
        this.userModified = true;
        this.scheduleFetch();
      });
    };

    bindRange('tcor', (v) => {
      this.tCorMk = v;
      return v.toFixed(2);
    });
    bindRange('bstar', (v) => {
      this.logBStar = v;
      return Math.pow(10, v).toFixed(1);
    });
    bindRange('prot', (v) => {
      this.pRotDays = v;
      return v.toFixed(1);
    });
    bindRange('mstar', (v) => {
      this.mStar = v;
      return v.toFixed(2);
    });
    bindRange('aorb', (v) => {
      this.logAOrb = v;
      return Math.pow(10, v).toFixed(3);
    });
    bindRange('mplanet', (v) => {
      this.logMPlanet = v;
      return Math.pow(10, v).toFixed(1);
    });
    bindRange('fenv', (v) => {
      this.fEnvPct = v;
      return `${v.toFixed(1)}%`;
    });
    bindRange('bplanet', (v) => {
      this.bPlanet = v;
      return v.toFixed(2);
    });
    bindRange('eps', (v) => {
      this.epsXuv = v;
      return v.toFixed(2);
    });
  }

  private syncTabButtons(): void {
    this.el.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      const active = btn.dataset.tab === this.activeTab;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    this.el.querySelectorAll<HTMLElement>('[data-panel]').forEach((panel) => {
      panel.classList.toggle('active', panel.dataset.panel === this.activeTab);
    });
  }

  private buildRequestPayload(): Record<string, unknown> {
    if (!this.userModified) {
      return { preset: this.preset };
    }
    return {
      preset: this.preset,
      m_star_msun: this.mStar,
      t_cor_mk: this.tCorMk,
      b_star_gauss: Math.pow(10, this.logBStar),
      p_rot_days: this.pRotDays,
      a_orb_au: Math.pow(10, this.logAOrb),
      m_planet_mearth: Math.pow(10, this.logMPlanet),
      f_env_init: this.fEnvPct / 100.0,
      b_planet_gauss: this.bPlanet,
      eps_xuv: this.epsXuv,
    };
  }

  private scheduleFetch(): void {
    if (this.fetchTimer !== null) window.clearTimeout(this.fetchTimer);
    this.fetchTimer = window.setTimeout(() => {
      this.fetchTimer = null;
      void this.refreshAll();
    }, 90);
  }

  private async refreshAll(): Promise<void> {
    this.abortCtrl?.abort();
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;
    const seq = ++this.reqSeq;
    this.statusEl.textContent = 'Solving...';
    try {
      const resp = await fetch(`${API_BASE}/api/stellar-wind/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify(this.buildRequestPayload()),
      });
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
      const result = (await resp.json()) as StellarWindResult;
      if (ctrl.signal.aborted || seq !== this.reqSeq) return;
      this.data = result;
      this.statusEl.textContent = `${result.spectral_type} | ${result.elapsed_ms.toFixed(1)} ms`;
      this.renderKpis();
      this.renderBenchTable();
      this.updateBadges();
      requestAnimationFrame(() => this.redrawActiveTab());
    } catch (err) {
      if (ctrl.signal.aborted || (err as { name?: string })?.name === 'AbortError' || seq !== this.reqSeq) return;
      this.statusEl.textContent = 'Error';
      this.opts.onNotify?.('Stellar wind solver failed', String(err));
    } finally {
      if (this.abortCtrl === ctrl) this.abortCtrl = null;
    }
  }

  private async handleExport(format: 'csv' | 'latex' | 'bibtex'): Promise<void> {
    try {
      const resp = await fetch(`${API_BASE}/api/stellar-wind/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ format, params: this.buildRequestPayload() }),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = (await resp.json()) as { filename: string; content: string };
      const mime = format === 'csv' ? 'text/csv;charset=utf-8' : 'text/plain;charset=utf-8';
      downloadTextFile(data.filename, data.content, mime);
      this.opts.onNotify?.(`Exported ${data.filename}`, 'Parker Stellar Wind & Photoevaporation Lab');
    } catch (err) {
      this.opts.onNotify?.('Export failed', String(err));
    }
  }

  private updateBadges(): void {
    if (!this.data) return;
    const s = this.data.summary;
    const setBadge = (slot: string, text: string) => {
      const el = this.el.querySelector(`[data-slot="${slot}"]`);
      if (el) el.textContent = text;
    };
    setBadge('badge-wind', `res ${formatSciPlain(s.max_parker_residual, 1)}`);
    setBadge(
      'badge-spiral',
      s.is_sub_alfvenic
        ? `Sub-Alfv\u00e9nic (MA ${s.mach_alfven_orbit.toFixed(2)})`
        : `Spiral ${s.parker_angle_deg.toFixed(0)}\u00b0`,
    );
    setBadge('badge-pressure', `Pram ${s.p_ram_orbit_npa.toFixed(1)} nPa`);
    setBadge('badge-mag', `Rmp ${s.r_mp_rp.toFixed(1)} Rp`);
    setBadge('badge-evo', `Retained ${s.envelope_retained_pct.toFixed(0)}%`);
    setBadge('badge-fulton', s.valley_status);
  }

  private renderKpis(): void {
    if (!this.data) return;
    const s = this.data.summary;
    const alfClass = s.is_sub_alfvenic ? 'swind-kpi-warn' : 'swind-kpi-good';
    const mpClass = s.r_mp_rp >= 6.0 ? 'swind-kpi-good' : s.r_mp_rp >= 2.5 ? 'swind-kpi-cool' : 'swind-kpi-warn';

    this.kpiStripEl.innerHTML = `
      <div class="swind-kpi swind-kpi-cool">
        <div class="swind-kpi-label">Wind Speed <i>v</i><sub>w</sub>(<i>a</i>)</div>
        <div class="swind-kpi-val mono">${s.v_wind_orbit_kms.toFixed(0)} km/s</div>
        <div class="swind-kpi-sub"><i>c</i><sub>s</sub> = ${s.c_s_kms.toFixed(0)} km/s | <i>r</i><sub>c</sub> = ${s.r_sonic_rstar.toFixed(1)} <i>R</i><sub>&#9733;</sub></div>
      </div>
      <div class="swind-kpi ${alfClass}">
        <div class="swind-kpi-label">Alfv&#233;n Mach <i>M</i><sub>A</sub></div>
        <div class="swind-kpi-val mono">${s.mach_alfven_orbit.toFixed(2)}</div>
        <div class="swind-kpi-sub">${s.is_sub_alfvenic ? 'Sub-Alfv&#233;nic' : 'Super-Alfv&#233;nic'} | <i>r</i><sub>A</sub> = ${s.r_alfven_rstar.toFixed(1)} <i>R</i><sub>&#9733;</sub></div>
      </div>
      <div class="swind-kpi swind-kpi-accent">
        <div class="swind-kpi-label">Ram Pressure <i>P</i><sub>ram</sub></div>
        <div class="swind-kpi-val mono">${formatSciHtml(s.p_ram_orbit_npa, 1)} nPa</div>
        <div class="swind-kpi-sub">${formatSciHtml(s.p_ram_ratio_earth, 1)}&#215; Earth | <i>B</i> = ${formatSciHtml(s.b_wind_orbit_nt, 1)} nT</div>
      </div>
      <div class="swind-kpi ${mpClass}">
        <div class="swind-kpi-label">Magnetopause <i>R</i><sub>MP</sub></div>
        <div class="swind-kpi-val mono">${s.r_mp_rp.toFixed(2)} <i>R</i><sub>p</sub></div>
        <div class="swind-kpi-sub">${escapeHtml(s.magnetosphere_regime.split(' ').slice(0, 2).join(' '))}</div>
      </div>
      <div class="swind-kpi swind-kpi-warm">
        <div class="swind-kpi-label">XUV Escape Rate</div>
        <div class="swind-kpi-val mono">${formatSciHtml(s.m_dot_esc_now_g_s, 1)} g/s</div>
        <div class="swind-kpi-sub"><i>K</i><sub>tide</sub> = ${s.k_tide.toFixed(2)} | <i>F</i><sub>XUV</sub> = ${formatSciHtml(s.f_xuv_ratio_earth, 1)}&#215;&#8853;</div>
      </div>
      <div class="swind-kpi swind-kpi-accent">
        <div class="swind-kpi-label">5 Gyr Radius <i>R</i><sub>p</sub></div>
        <div class="swind-kpi-val mono">${s.r_planet_init_rearth.toFixed(2)} &#8594; ${s.r_planet_final_rearth.toFixed(2)} <i>R</i><sub>&#8853;</sub></div>
        <div class="swind-kpi-sub">Retained ${s.envelope_retained_pct.toFixed(0)}% | Score ${s.habitability_score.toFixed(0)}</div>
      </div>
    `;
  }

  private renderBenchTable(): void {
    if (!this.data) return;
    const rows = this.data.benchmarks;
    this.benchTableBodyEl.innerHTML = rows
      .map((row) => {
        const isActive = row.id === this.preset && !this.userModified;
        const maBadge = row.is_sub_alfvenic
          ? `<span class="swind-pill swind-pill-warn">${row.mach_alfven.toFixed(2)} (Sub)</span>`
          : `<span class="swind-pill swind-pill-good">${row.mach_alfven.toFixed(2)}</span>`;
        return `
          <tr class="swind-bench-click ${isActive ? 'swind-row-highlight' : ''}" data-bench-preset="${escapeHtml(row.id)}">
            <td><strong>${escapeHtml(row.short_name)}</strong></td>
            <td class="mono">${escapeHtml(row.spectral_type)}</td>
            <td class="mono">${row.a_orb_au.toFixed(4)}</td>
            <td class="mono">${row.v_wind_kms.toFixed(0)}</td>
            <td class="mono">${maBadge}</td>
            <td class="mono">${formatSciHtml(row.p_ram_ratio_earth, 1)}&#215;</td>
            <td class="mono">${row.r_mp_rp.toFixed(2)}</td>
            <td class="mono">${formatSciHtml(row.f_xuv_ratio_earth, 1)}&#215;</td>
            <td class="mono">${formatSciHtml(row.m_dot_esc_now_g_s, 1)}</td>
            <td class="mono">${row.r_init_rearth.toFixed(2)} &#8594; ${row.r_final_rearth.toFixed(2)}</td>
            <td>${escapeHtml(row.valley_status)}</td>
            <td class="mono"><strong>${row.habitability_score.toFixed(0)}</strong>/100</td>
          </tr>
        `;
      })
      .join('');

    this.benchTableBodyEl.querySelectorAll<HTMLTableRowElement>('[data-bench-preset]').forEach((tr) => {
      tr.addEventListener('click', () => {
        const pid = tr.dataset.benchPreset as StellarWindPresetId;
        if (!pid) return;
        this.preset = pid;
        this.syncSlidersFromPreset(pid);
        uisfx.play('click');
        void this.refreshAll();
      });
    });
  }

  private redrawActiveTab(): void {
    if (!this.data) return;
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
    const setup = setupHiDpiCanvas(this.windCanvas);
    if (!setup || !this.data) return;
    const { ctx, w, h } = setup;
    const t = getPlotTheme();
    const prof = this.data.radial_profile;
    const s = this.data.summary;
    const p = this.data.params;

    ctx.fillStyle = t.panelBg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 58, r: 22, t: 28, b: 44 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    const rMin = prof[0]?.r_rstar ?? 1.0;
    const rMax = prof[prof.length - 1]?.r_rstar ?? 200.0;
    const logRMin = Math.log10(Math.max(1.0, rMin));
    const logRMax = Math.log10(Math.max(10.0, rMax));

    // Log-y velocity range [10, max(v_wind, v_alfven)] in km/s
    let vMax = 1000.0;
    for (const pt of prof) {
      if (pt.v_wind_kms > vMax) vMax = pt.v_wind_kms;
      if (pt.v_alfven_kms < 2e4 && pt.v_alfven_kms > vMax) vMax = pt.v_alfven_kms;
    }
    const logVMin = 1.0; // 10 km/s
    const logVMax = Math.min(4.3, Math.max(3.3, Math.ceil(Math.log10(vMax * 1.35) * 2) / 2));

    const xOf = (rRstar: number) =>
      pad.l + ((Math.log10(Math.max(1e-3, rRstar)) - logRMin) / (logRMax - logRMin)) * pw;
    const yOf = (vKms: number) =>
      pad.t + (1 - (Math.log10(Math.max(1.0, vKms)) - logVMin) / (logVMax - logVMin)) * ph;

    // Shaded sub-Alfvenic region (r < r_A)
    const xAlf = Math.min(pad.l + pw, Math.max(pad.l, xOf(s.r_alfven_rstar)));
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
    const yCs = yOf(s.c_s_kms);
    if (yCs >= pad.t && yCs <= pad.t + ph) {
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = t.amber;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(pad.l, yCs);
      ctx.lineTo(pad.l + pw, yCs);
      ctx.stroke();
      ctx.restore();
      drawMathText(ctx, `c_{s} = ${s.c_s_kms.toFixed(0)} km s^{-1}`, pad.l + 8, yCs - 6, {
        color: t.amber,
        size: 10,
        align: 'left',
      });
    }

    // Critical sonic point r_c marker
    const xRc = xOf(s.r_sonic_rstar);
    if (xRc >= pad.l && xRc <= pad.l + pw) {
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = t.amber;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(xRc, pad.t);
      ctx.lineTo(xRc, pad.t + ph);
      ctx.stroke();
      ctx.restore();
      drawMathText(ctx, `r_{c} = ${s.r_sonic_rstar.toFixed(1)} R_{★}`, xRc + 5, pad.t + 16, {
        color: t.amber,
        size: 10,
        align: 'left',
      });
    }

    // Alfven surface r_A vertical marker
    if (xAlf >= pad.l && xAlf <= pad.l + pw) {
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
        `r_{A} = ${s.r_alfven_rstar.toFixed(1)} R_{★}`,
        placeLeft ? xAlf - 6 : xAlf + 6,
        pad.t + 32,
        { color: t.rose, size: 10, weight: 600, align: placeLeft ? 'right' : 'left' },
      );
    }

    // Planet orbital radius marker
    const aRstar = (p.a_orb_au * 215.032) / p.r_star_rsun;
    const xOrb = xOf(aRstar);
    if (xOrb >= pad.l && xOrb <= pad.l + pw) {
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
    prof.forEach((pt, idx) => {
      const px = xOf(pt.r_rstar);
      const py = yOf(Math.min(Math.pow(10, logVMax), Math.max(10, pt.v_alfven_kms)));
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();

    // Curve 2: Exact Parker transonic wind v(r)
    ctx.strokeStyle = t.cyan;
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    prof.forEach((pt, idx) => {
      const px = xOf(pt.r_rstar);
      const py = yOf(Math.max(10, pt.v_wind_kms));
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();

    // Highlight sonic point (r_c, c_s)
    ctx.fillStyle = t.amber;
    ctx.beginPath();
    ctx.arc(xRc, yCs, 4.5, 0, Math.PI * 2);
    ctx.fill();

    // Highlight planet orbit on v(r)
    if (xOrb >= pad.l && xOrb <= pad.l + pw) {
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
    const setup = setupHiDpiCanvas(this.spiralCanvas);
    if (!setup || !this.data) return;
    const { ctx, w, h } = setup;
    const t = getPlotTheme();
    const s = this.data.summary;
    const p = this.data.params;

    ctx.fillStyle = t.panelBg;
    ctx.fillRect(0, 0, w, h);

    const cx = w * 0.5;
    const cy = h * 0.52;
    const rViewPx = Math.min(w, h) * 0.41;
    const rMaxAu = Math.max(p.a_orb_au * 1.38, s.r_alfven_au * 1.28, 0.05);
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
    const rAlfPx = Math.min(rViewPx * 0.98, Math.max(10, s.r_alfven_au * scale));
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
    for (const arm of this.data.spiral_arms) {
      ctx.strokeStyle = arm.arm_index % 2 === 0 ? t.cyan : t.blue;
      ctx.globalAlpha = arm.arm_index % 2 === 0 ? 0.85 : 0.55;
      ctx.lineWidth = arm.arm_index % 2 === 0 ? 1.5 : 1.1;
      ctx.beginPath();
      arm.points_au.forEach(([xAu, yAu], idx) => {
        const px = cx + xAu * scale;
        const py = cy - yAu * scale;
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
    }
    ctx.restore();
    ctx.globalAlpha = 1.0;

    // Planet orbit circle
    const rOrbPx = Math.min(rViewPx * 0.96, p.a_orb_au * scale);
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
      const bowR = Math.min(20, Math.max(8, 5 + s.r_mp_rp * 1.1));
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
    drawMathText(ctx, `a_{orb} = ${p.a_orb_au.toFixed(3)} AU`, 14, 20, {
      color: t.emerald,
      size: 10.5,
      weight: 600,
    });
    drawMathText(ctx, `r_{A} = ${s.r_alfven_au.toFixed(3)} AU (${s.r_alfven_rstar.toFixed(1)} R_{★})`, 14, 36, {
      color: t.rose,
      size: 10.5,
    });
    drawMathText(
      ctx,
      `Spiral Angle ψ = ${s.parker_angle_deg.toFixed(1)}°`,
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
    const setup = setupHiDpiCanvas(this.pressureCanvas);
    if (!setup || !this.data) return;
    const { ctx, w, h } = setup;
    const t = getPlotTheme();
    const prof = this.data.radial_profile;
    const s = this.data.summary;
    const p = this.data.params;

    ctx.fillStyle = t.panelBg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 64, r: 22, t: 28, b: 44 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    const logRMin = Math.log10(Math.max(1.0, prof[0]?.r_rstar ?? 1.0));
    const logRMax = Math.log10(Math.max(10.0, prof[prof.length - 1]?.r_rstar ?? 200.0));

    let logPMin = -10.0;
    let logPMax = 1.0;
    for (const pt of prof) {
      for (const pv of [pt.p_ram_dyn_cm2, pt.p_mag_dyn_cm2, pt.p_th_dyn_cm2]) {
        if (pv > 1e-18) {
          const lp = Math.log10(pv);
          if (lp < logPMin) logPMin = lp;
          if (lp > logPMax) logPMax = lp;
        }
      }
    }
    logPMin = Math.max(-12, Math.floor(logPMin) - 0.5);
    logPMax = Math.min(6, Math.ceil(logPMax) + 0.5);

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
    const aRstar = (p.a_orb_au * 215.032) / p.r_star_rsun;
    const xOrb = xOf(aRstar);
    if (xOrb >= pad.l && xOrb <= pad.l + pw) {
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
        `a_{orb} = ${p.a_orb_au.toFixed(3)} AU`,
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
      prof.forEach((pt, idx) => {
        const px = xOf(pt.r_rstar);
        const py = yOf(getter(pt));
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
    };

    drawCurve((pt) => pt.p_th_dyn_cm2, t.amber, 1.8);
    drawCurve((pt) => pt.p_mag_dyn_cm2, t.rose, 2.2);
    drawCurve((pt) => pt.p_ram_dyn_cm2, t.cyan, 2.5);

    if (xOrb >= pad.l && xOrb <= pad.l + pw) {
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
    const setup = setupHiDpiCanvas(this.magCanvas);
    if (!setup || !this.data) return;
    const { ctx, w, h } = setup;
    const t = getPlotTheme();
    const s = this.data.summary;
    const p = this.data.params;

    ctx.fillStyle = t.panelBg;
    ctx.fillRect(0, 0, w, h);

    const cx = w * 0.62;
    const cy = h * 0.53;
    const maxRp = Math.max(12.5, s.r_mp_rp * 1.25);
    const pxPerRp = Math.min(w * 0.52, h * 0.44) / maxRp;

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
    drawMathText(ctx, `v_rel = ${s.v_rel_orbit_kms.toFixed(0)} km s^{-1}`, 22, 42, {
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
    drawMagnetopauseCurve(s.r_mp_rp, activeColor, activeFill, false, 2.6);

    // Bow shock (if super-Alfvenic) or Alfven wing tubes (if sub-Alfvenic)
    if (!s.is_sub_alfvenic) {
      drawMagnetopauseCurve(s.r_mp_rp * 1.26, t.cyan, null, true, 1.4);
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
    const lMax = Math.max(1.4, Math.min(s.r_mp_rp * 0.92, 9.0));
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
    const xStand = cx - s.r_mp_rp * pxPerRp;
    const yDim = cy + Math.min(h * 0.28, Math.max(44, s.r_mp_rp * pxPerRp * 0.55));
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
      `R_{MP} = ${s.r_mp_rp.toFixed(2)} R_{p}  (B_{p} = ${p.b_planet_gauss.toFixed(2)} G)`,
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
    drawMathText(ctx, s.magnetosphere_regime, w * 0.5, h - 14, {
      color: activeColor,
      size: 11.5,
      weight: 600,
      align: 'center',
    });
  }

  // ============================================================================
  // Tab 3A: 5 Gyr XUV Photoevaporation Evolution R_p(t) & Mdot_esc(t)
  // ============================================================================
  private drawPhotoevapEvolutionPlot(): void {
    const setup = setupHiDpiCanvas(this.evoCanvas);
    if (!setup || !this.data) return;
    const { ctx, w, h } = setup;
    const t = getPlotTheme();
    const track = this.data.photoevap_track;
    const s = this.data.summary;
    const p = this.data.params;

    ctx.fillStyle = t.panelBg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 56, r: 62, t: 28, b: 44 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    const logTMin = Math.log10(0.01); // 10 Myr
    const logTMax = Math.log10(Math.max(5.0, p.age_gyr));

    let rMin = 0.8;
    let rMax = 3.8;
    let logMMin = 4.0;
    let logMMax = 12.0;
    for (const pt of track) {
      if (pt.r_planet_rearth * 1.15 > rMax) rMax = pt.r_planet_rearth * 1.15;
      if (pt.r_planet_rearth * 0.85 < rMin) rMin = Math.max(0.5, pt.r_planet_rearth * 0.85);
      if (pt.m_dot_esc_g_s > 1e3) {
        const lm = Math.log10(pt.m_dot_esc_g_s);
        if (lm + 0.5 > logMMax) logMMax = Math.ceil(lm + 0.5);
      }
    }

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
      if (pt.m_dot_esc_g_s <= 1e3) continue;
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
      `R_{p}(t): ${s.r_planet_init_rearth.toFixed(1)} → ${s.r_planet_final_rearth.toFixed(1)}`,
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
    const setup = setupHiDpiCanvas(this.fultonCanvas);
    if (!setup || !this.data) return;
    const { ctx, w, h } = setup;
    const t = getPlotTheme();
    const pop = this.data.fulton_population;
    const valley = this.data.valley_curve;
    const s = this.data.summary;

    ctx.fillStyle = t.panelBg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 56, r: 22, t: 28, b: 44 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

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
    const setup = setupHiDpiCanvas(this.scoreCanvas);
    if (!setup || !this.data) return;
    const { ctx, w, h } = setup;
    const t = getPlotTheme();
    const rows = this.data.benchmarks;

    ctx.fillStyle = t.panelBg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 132, r: 128, t: 20, b: 26 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;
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
      const yCenter = pad.t + (idx + 0.5) * barSlot;
      const bw = Math.max(3, (row.habitability_score / 100) * pw);
      const col =
        row.habitability_score >= 70
          ? t.emerald
          : row.habitability_score >= 40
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
      ctx.fillText(row.short_name, pad.l - 10, yCenter + 4);

      ctx.fillStyle = t.textSec;
      ctx.font = `10.5px ${UI_SANS}`;
      ctx.textAlign = 'left';
      ctx.fillText(
        `${row.habitability_score.toFixed(0)}/100 (Rmp ${row.r_mp_rp.toFixed(1)})`,
        pad.l + pw + 8,
        yCenter + 4,
      );
    });

    ctx.strokeStyle = t.border;
    ctx.strokeRect(pad.l, pad.t, pw, ph);
  }

}
