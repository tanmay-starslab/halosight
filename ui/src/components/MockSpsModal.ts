import { API_BASE } from '../api/client';
import { store } from '../state/store';
import { uisfx } from '../utils/uisfx';
import { drawMathText, escapeHtml, formatMathHtml } from '../utils/mathFormat';
import { safeFixed } from '../utils/safeFormat';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
export type MockSpsTabId = 'imaging' | 'spectrum' | 'kauffmann' | 'gradients';
export type SpsPresetId =
  | 'fire2_spiral'
  | 'tng50_elliptical'
  | 'jwst_highz_clumpy'
  | 'post_starburst_ea'
  | 'active';
export type SpsTelescopeId = 'jwst_nircam' | 'hst_wfc3' | 'rubin_lsst' | 'roman_wfi';

interface FilterBandSpec {
  name: string;
  lambda_eff_um: number;
  width_um: number;
  channel: string;
}

interface TelescopeSpec {
  id: SpsTelescopeId;
  name: string;
  aperture_m: number;
  psf_fwhm_arcsec: number;
  pixel_scale_arcsec: number;
  sky_sb_mag_arcsec2: number;
  default_mu_lim: number;
  default_exposure_s: number;
  filters: [FilterBandSpec, FilterBandSpec, FilterBandSpec];
  citation: string;
}

interface SpsPresetSpec {
  id: SpsPresetId;
  label: string;
  default_redshift: number;
  default_telescope: SpsTelescopeId;
  default_tau_v_ism: number;
  default_tau_v_bc: number;
  log10_mstar_msun: number;
  half_extent_kpc: number;
  description: string;
}

interface LickIndices {
  dn4000: number;
  hdelta_a: number;
  hbeta: number;
  mg_b: number;
  fe5270: number;
  fe5335: number;
  fe_mean: number;
  mg_fe_prime: number;
  spectral_class: string;
}

interface SpsPhotometrySummary {
  band_names: [string, string, string];
  lambda_eff_um: [number, number, number];
  ab_mag_observed: [number, number, number];
  ab_mag_intrinsic: [number, number, number];
  dust_attenuation_mag: [number, number, number];
  color_bg_obs: number;
  color_gr_obs: number;
  re_kpc: number;
  re_arcsec: number;
  mu_e_mag_arcsec2: number;
  peak_snr: number;
  psf_fwhm_arcsec: number;
  psf_fwhm_px: number;
  fov_kpc: number;
  fov_arcsec: number;
  pixel_scale_arcsec: number;
}

interface SpsSpectrumPoint {
  wavelength_a: number;
  f_lambda_intrinsic: number;
  f_lambda_attenuated: number;
  transmission: number;
}

interface SpsRadialBin {
  r_kpc: number;
  r_over_re: number;
  mass_weighted_age_gyr: number;
  light_weighted_age_gyr: number;
  fe_h: number;
  dn4000: number;
  hdelta_a: number;
  mg_b: number;
  mg_fe_prime: number;
  av_mag: number;
  mu_mid_mag_arcsec2: number;
  star_count: number;
}

interface SpsSpaxelSample {
  r_over_re: number;
  dn4000: number;
  hdelta_a: number;
  hbeta: number;
  mg_fe_prime: number;
  age_gyr: number;
  fe_h: number;
}

interface SpsSfhBin {
  lookback_gyr: number;
  dt_gyr: number;
  sfr_msun_yr: number;
  mass_fraction: number;
  cumulative_mass_frac: number;
}

interface MockSpsResult {
  preset_id: string;
  preset_label: string;
  used_active_snapshot: boolean;
  telescope: TelescopeSpec;
  redshift: number;
  luminosity_distance_mpc: number;
  kpc_per_arcsec: number;
  tau_v_ism: number;
  tau_v_bc: number;
  cf00_power_n: number;
  exposure_s: number;
  mu_lim: number;
  apply_psf: boolean;
  apply_noise: boolean;
  image_size: number;
  rgb_observed: number[];
  rgb_intrinsic: number[];
  total_mstar_msun: number;
  log10_mstar_msun: number;
  sfr_100myr_msun_yr: number;
  mass_weighted_age_gyr: number;
  light_weighted_age_gyr: number;
  mean_fe_h: number;
  t50_gyr: number;
  t90_gyr: number;
  grad_log_age_per_re: number;
  grad_feh_per_re: number;
  grad_dn4000_per_re: number;
  photometry: SpsPhotometrySummary;
  indices_attenuated: LickIndices;
  indices_intrinsic: LickIndices;
  spectrum: SpsSpectrumPoint[];
  radial_bins: SpsRadialBin[];
  spaxels: SpsSpaxelSample[];
  sfh_bins: SpsSfhBin[];
  elapsed_ms: number;
}

interface SpsIndicesResult {
  age_gyr: number;
  fe_h: number;
  tau_v_ism: number;
  tau_v_bc: number;
  mass_to_light_v: number;
  indices_attenuated: LickIndices;
  indices_intrinsic: LickIndices;
  spectrum: SpsSpectrumPoint[];
  elapsed_ms: number;
}

interface KauffmannLocusPoint {
  dn4000: number;
  hdelta_a: number;
  hdelta_lo: number;
  hdelta_hi: number;
  age_label: string;
}

interface SurveyGradientBenchmark {
  survey: string;
  population: string;
  grad_log_age_per_re: number;
  grad_log_age_err: number;
  grad_feh_per_re: number;
  grad_feh_err: number;
  dn4000_re0: number;
  dn4000_re1: number;
  citation: string;
}

interface SpsBenchmarksBundle {
  telescopes: TelescopeSpec[];
  presets: SpsPresetSpec[];
  kauffmann03_continuous: KauffmannLocusPoint[];
  kauffmann03_burst: KauffmannLocusPoint[];
  manga_califa_gradients: SurveyGradientBenchmark[];
}

export interface MockSpsModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}

const UI_SANS =
  "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', 'Helvetica Neue', system-ui, sans-serif";

const PRESET_DEFAULTS: Record<
  SpsPresetId,
  {
    z: number;
    telescope: SpsTelescopeId;
    tauIsm: number;
    tauBc: number;
  }
> = {
  fire2_spiral: { z: 0.05, telescope: 'jwst_nircam', tauIsm: 0.45, tauBc: 0.90 },
  tng50_elliptical: { z: 0.10, telescope: 'hst_wfc3', tauIsm: 0.12, tauBc: 0.20 },
  jwst_highz_clumpy: { z: 2.50, telescope: 'jwst_nircam', tauIsm: 0.65, tauBc: 1.35 },
  post_starburst_ea: { z: 0.30, telescope: 'roman_wfi', tauIsm: 0.28, tauBc: 0.45 },
  active: { z: 0.05, telescope: 'jwst_nircam', tauIsm: 0.40, tauBc: 0.80 },
};

const TELESCOPE_DEFAULTS: Record<SpsTelescopeId, { exposureS: number; muLim: number }> = {
  jwst_nircam: { exposureS: 3600, muLim: 28.5 },
  hst_wfc3: { exposureS: 2400, muLim: 27.2 },
  rubin_lsst: { exposureS: 1200, muLim: 27.5 },
  roman_wfi: { exposureS: 2000, muLim: 27.8 },
};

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
  emerald: string;
  rose: string;
  violet: string;
  orange: string;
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
      emerald: '#15803d',
      rose: '#be123c',
      violet: '#6d28d9',
      orange: '#c2410c',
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
    emerald: '#4ade80',
    rose: '#fb7185',
    violet: '#a78bfa',
    orange: '#fb923c',
    slate: '#94a3b8',
  };
}

function setupHiDpiCanvas(canvas: HTMLCanvasElement): {
  ctx: CanvasRenderingContext2D;
  w: number;
  h: number;
} | null {
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(220, Math.floor(rect.width || canvas.clientWidth || 520));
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

function downloadTextFile(filename: string, content: string, mime = 'text/plain;charset=utf-8'): void {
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

function fmtAge(gyr: number): string {
  if (!Number.isFinite(gyr)) return '--';
  if (gyr < 0.1) return `${(gyr * 1000).toFixed(0)} Myr`;
  return `${gyr.toFixed(2)} Gyr`;
}

function fmtSigned(v: number, digits = 2): string {
  if (!Number.isFinite(v)) return '--';
  return `${v >= 0 ? '+' : ''}${v.toFixed(digits)}`;
}

export class MockSpsModal {
  private _focusTrap: ModalFocusTrap | null = null;
  private _unsubStore: (() => void) | null = null;
  private _roTargetEl: Element | null = null;
  readonly el: HTMLElement;
  private openFlag = false;
  private activeTab: MockSpsTabId = 'imaging';

  private preset: SpsPresetId = 'fire2_spiral';
  private telescope: SpsTelescopeId = 'jwst_nircam';
  private redshift = 0.05;
  private tauVIsm = 0.45;
  private tauVBc = 0.90;
  private exposureS = 3600;
  private muLim = 28.5;
  private applyPsf = true;
  private applyNoise = true;
  private showReOverlay = true;
  private includeNebular = true;

  // Single-SSP Comparator state (Tab 2)
  private sspAgeGyr = 0.45;
  private sspFeH = -0.10;
  private showSspOverlay = true;

  private data: MockSpsResult | null = null;
  private sspData: SpsIndicesResult | null = null;
  private benchmarks: SpsBenchmarksBundle | null = null;
  private fetchTimer: number | null = null;
  private sspTimer: number | null = null;
  private pendingMockRefresh = false;
  private pendingSspRefresh = false;
  private reqSeq = 0;
  private sspReqSeq = 0;
  private sspAbortCtrl: AbortController | null = null;

  private statusEl!: HTMLElement;
  private presetSelect!: HTMLSelectElement;
  private telescopeSelect!: HTMLSelectElement;
  private kpiStripEl!: HTMLElement;
  private photTableBodyEl!: HTMLElement;
  private lickTableBodyEl!: HTMLElement;
  private surveyTableBodyEl!: HTMLElement;

  private intrinsicCanvas!: HTMLCanvasElement;
  private observedCanvas!: HTMLCanvasElement;
  private spectrumCanvas!: HTMLCanvasElement;
  private kauffmannCanvas!: HTMLCanvasElement;
  private mgfeCanvas!: HTMLCanvasElement;
  private radialCanvas!: HTMLCanvasElement;
  private sfhCanvas!: HTMLCanvasElement;

  private resizeObserver: ResizeObserver | null = null;

  constructor(private opts: MockSpsModalOptions = {}) {
    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop sps-backdrop';
    this.el.setAttribute('aria-hidden', 'true');
    this.renderShell();
    this.bindEvents();

    this._unsubStore = store.subscribe((_state, changed) => {
      if (this.openFlag && (changed.has('theme') || changed.has('colorblindSafe'))) {
        this.redrawActiveTab();
      }
    });
  }

  isOpen(): boolean {
    return this.openFlag;
  }

  open(tab?: MockSpsTabId): void {
    if (this.resizeObserver && this._roTargetEl) this.resizeObserver.observe(this._roTargetEl);
    (this._focusTrap ??= new ModalFocusTrap(this.el)).activate();
    if (tab) this.activeTab = tab;
    this.openFlag = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    uisfx.play('popover-open');
    this.syncTabButtons();
    if (!this.data || !this.benchmarks) {
      this.pendingMockRefresh = false;
      this.pendingSspRefresh = false;
      void this.refreshAll(true);
    } else {
      if (this.pendingMockRefresh) {
        this.pendingMockRefresh = false;
        void this.refreshMockImage();
      }
      if (this.pendingSspRefresh) {
        this.pendingSspRefresh = false;
        void this.refreshSspComparator();
      }
      requestAnimationFrame(() => this.redrawActiveTab());
    }
  }

  close(opts?: { silent?: boolean }): void {
    if (this.sspAbortCtrl) {
      this.sspAbortCtrl.abort();
      this.sspAbortCtrl = null;
      this.pendingSspRefresh = true;
    }
    this.sspReqSeq++;
    if (this.fetchTimer !== null) {
      window.clearTimeout(this.fetchTimer);
      this.fetchTimer = null;
      this.pendingMockRefresh = true;
    }
    if (this.sspTimer !== null) {
      window.clearTimeout(this.sspTimer);
      this.sspTimer = null;
      this.pendingSspRefresh = true;
    }
    this.resizeObserver?.disconnect();
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!this.openFlag) return;
    this.openFlag = false;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    if (!opts?.silent) uisfx.play('popover-close');
    this.opts.onClose?.();
  }

  private renderShell(): void {
    this.el.innerHTML = `
      <div class="sps-card" role="dialog" aria-modal="true" aria-label="Spatially Resolved SPS, Lick Indices and Mock JWST HST Rubin Roman Imaging Studio" tabindex="-1">
        <header class="sps-header">
          <div class="sps-header-left">
            <span class="sps-header-icon" aria-hidden="true">${iconSvg('jwst-prism', 14)}</span>
            <h2 class="sps-title">${formatMathHtml('SPS, Lick Indices & Mock JWST / HST / Rubin / Roman Studio')}</h2>
            <span class="sps-status mono" data-slot="status">Ready</span>
          </div>
          <div class="sps-header-controls">
            <label class="sps-select-wrap" data-tip-title="Galaxy Model / Snapshot" data-tip="Switch between 4 calibrated galaxy models or active simulation PartType4 star particles.">
              <span class="sps-ctrl-label">Galaxy</span>
              <select class="sps-select" data-slot="preset-select" aria-label="Galaxy Preset">
                <option value="fire2_spiral">FIRE-2 Spiral (z = 0.05)</option>
                <option value="tng50_elliptical">TNG50 Elliptical (z = 0.10)</option>
                <option value="jwst_highz_clumpy">JWST Clumpy Disk (z = 2.50)</option>
                <option value="post_starburst_ea">Post-Starburst E+A (z = 0.30)</option>
                <option value="active">Active Snapshot PartType4</option>
              </select>
            </label>
            <label class="sps-select-wrap" data-tip-title="Observatory Filter Triad" data-tip="Project stellar light through real JWST NIRCam, HST WFC3/ACS, Rubin LSST, or Roman WFI filters and PSF.">
              <span class="sps-ctrl-label">Telescope</span>
              <select class="sps-select" data-slot="telescope-select" aria-label="Telescope Observatory">
                <option value="jwst_nircam">JWST NIRCam (F090W/F200W/F444W)</option>
                <option value="hst_wfc3">HST WFC3/ACS (F435W/F814W/F160W)</option>
                <option value="rubin_lsst">Rubin LSST (g/r/i)</option>
                <option value="roman_wfi">Roman WFI (F106/F158/F213)</option>
              </select>
            </label>
            <button type="button" class="sps-btn" data-action="export-csv" data-tip-title="Export Radial SPS CSV" data-tip="Download RFC-4180 CSV table of radial age, [Fe/H], Dn(4000), H-delta_A, Mg b, and [MgFe]'.">CSV</button>
            <button type="button" class="sps-btn" data-action="export-latex" data-tip-title="Export ApJ LaTeX Table" data-tip="Download AASTeX deluxetable* summary of Lick indices and mock AB photometry.">ApJ TeX</button>
            <button type="button" class="sps-btn" data-action="export-bibtex" data-tip-title="Export ADS BibTeX" data-tip="Download ADS BibTeX references (Charlot & Fall 2000, BC03, Balogh+99, Worthey+97, Kauffmann+03, Lupton+04).">BibTeX</button>
            <button type="button" class="sps-close-btn" data-action="close" aria-label="Close Mock SPS Studio">
              ${iconSvg('close', 14)}
            </button>
          </div>
        </header>

        <nav class="sps-tabs" role="tablist" aria-label="SPS and Mock Imaging Views">
          <button type="button" class="sps-tab-btn active" role="tab" aria-selected="true" data-tab="imaging">
            ${formatMathHtml('1. Mock RGB Image (JWST / HST / Rubin / Roman)')}
          </button>
          <button type="button" class="sps-tab-btn" role="tab" aria-selected="false" data-tab="spectrum">
            ${formatMathHtml('2. Optical SSP Spectrum & Lick Bandpasses')}
          </button>
          <button type="button" class="sps-tab-btn" role="tab" aria-selected="false" data-tab="kauffmann">
            ${formatMathHtml('3. $D_n(4000)$–$\\mathrm{H}\\delta_A$ Plane (MaNGA / CALIFA)')}
          </button>
          <button type="button" class="sps-tab-btn" role="tab" aria-selected="false" data-tab="gradients">
            ${formatMathHtml('4. Radial Age, $[\\mathrm{Fe}/\\mathrm{H}]$ & SFH Reconstruction')}
          </button>
        </nav>

        <div class="sps-body">
          <aside class="sps-sidebar" aria-label="SPS and Observatory Parameters">
            <div class="sps-section-head">Observatory &amp; Dust Screen</div>

            <div class="sps-slider-row">
              <div class="sps-slider-head">
                <span>${formatMathHtml('Redshift $z$')}</span>
                <span class="mono" data-val="z">0.05</span>
              </div>
              <input type="range" data-slider="z" min="0.01" max="4.50" step="0.01" value="0.05" aria-label="Galaxy redshift" />
            </div>

            <div class="sps-slider-row">
              <div class="sps-slider-head">
                <span>${formatMathHtml('Diffuse ISM Dust $\\tau_V^{\\rm ISM}$')}</span>
                <span class="mono" data-val="tau-ism">0.45</span>
              </div>
              <input type="range" data-slider="tau-ism" min="0.00" max="2.50" step="0.05" value="0.45" aria-label="Diffuse ISM dust optical depth" />
            </div>

            <div class="sps-slider-row">
              <div class="sps-slider-head">
                <span>${formatMathHtml('Birth-Cloud Dust $\\tau_V^{\\rm BC}$')}</span>
                <span class="mono" data-val="tau-bc">0.90</span>
              </div>
              <input type="range" data-slider="tau-bc" min="0.00" max="3.50" step="0.05" value="0.90" aria-label="Birth cloud dust optical depth" />
            </div>

            <div class="sps-slider-row">
              <div class="sps-slider-head">
                <span>${formatMathHtml('Exposure $t_{\\rm exp}$')}</span>
                <span class="mono" data-val="exp">3600 s</span>
              </div>
              <input type="range" data-slider="exp" min="60" max="14400" step="60" value="3600" aria-label="Exposure time seconds" />
            </div>

            <div class="sps-slider-row">
              <div class="sps-slider-head">
                <span>${formatMathHtml('SB Depth $\\mu_{\\rm lim}$')}</span>
                <span class="mono" data-val="mulim">28.5 mag/arcsec²</span>
              </div>
              <input type="range" data-slider="mulim" min="24.0" max="31.0" step="0.1" value="28.5" aria-label="Limiting surface brightness" />
            </div>

            <div class="sps-section-head">Imaging &amp; Nebular Toggles</div>
            <div class="sps-toggles">
              <label class="sps-check">
                <input type="checkbox" data-toggle="psf" checked />
                <span>Telescope PSF Convolution</span>
              </label>
              <label class="sps-check">
                <input type="checkbox" data-toggle="noise" checked />
                <span>Sky Background &amp; Shot Noise</span>
              </label>
              <label class="sps-check">
                <input type="checkbox" data-toggle="re-circle" checked />
                <span>${formatMathHtml('Half-Light $R_e$ & PSF Beam Overlay')}</span>
              </label>
              <label class="sps-check">
                <input type="checkbox" data-toggle="nebular" checked />
                <span>${formatMathHtml('Young-Star Nebular Lines ($t < 15$ Myr)')}</span>
              </label>
            </div>

            <div class="sps-section-head">Single-SSP Comparator (Tab 2)</div>
            <div class="sps-slider-row">
              <div class="sps-slider-head">
                <span>${formatMathHtml('SSP Age $t_{\\rm SSP}$')}</span>
                <span class="mono" data-val="ssp-age">0.45 Gyr</span>
              </div>
              <input type="range" data-slider="ssp-age" min="-2.7" max="1.12" step="0.03" value="-0.35" aria-label="Single SSP log age" />
            </div>
            <div class="sps-slider-row">
              <div class="sps-slider-head">
                <span>${formatMathHtml('SSP $[\\mathrm{Fe}/\\mathrm{H}]$')}</span>
                <span class="mono" data-val="ssp-feh">-0.10 dex</span>
              </div>
              <input type="range" data-slider="ssp-feh" min="-2.0" max="0.4" step="0.05" value="-0.10" aria-label="Single SSP metallicity" />
            </div>
            <label class="sps-check">
              <input type="checkbox" data-toggle="ssp-overlay" checked />
              <span>Overlay Single-SSP Curve</span>
            </label>

            <div class="sps-physics-box">
              <div class="sps-physics-title">Forward-Modeling Physics</div>
              <div class="sps-physics-line">${formatMathHtml('CF00 Dust: $\\tau(\\lambda) = (\\tau_V^{\\rm ISM} + \\tau_V^{\\rm BC})(\\lambda/5500\\,\\text{Å})^{-0.7}$')}</div>
              <div class="sps-physics-line">${formatMathHtml('Balogh+99: $D_n(4000) = \\bar{F}_\\nu(4000\\text{–}4100)/\\bar{F}_\\nu(3850\\text{–}3950)$')}</div>
              <div class="sps-physics-line">Lupton+04 Asinh RGB | Flux-Conserving PSF</div>
            </div>
          </aside>

          <main class="sps-main">
            <div class="sps-kpi-strip" data-slot="kpi-strip"></div>

            <!-- Tab 1: Mock Telescope RGB Imaging -->
            <section class="sps-panel active" data-panel="imaging">
              <div class="sps-dual-img-grid">
                <div class="sps-canvas-card">
                  <div class="sps-card-head">
                    <span class="sps-card-title">Intrinsic Unconvolved RGB (Dust-Free)</span>
                    <span class="sps-card-meta mono" data-slot="intr-badge">Lupton+04 Asinh</span>
                  </div>
                  <div class="sps-canvas-wrap sps-canvas-square">
                    <canvas data-canvas="intrinsic"></canvas>
                  </div>
                </div>
                <div class="sps-canvas-card">
                  <div class="sps-card-head">
                    <span class="sps-card-title">Observed Telescope RGB (Dust + PSF + Noise)</span>
                    <span class="sps-card-meta mono" data-slot="obs-badge">PSF + Noise</span>
                  </div>
                  <div class="sps-canvas-wrap sps-canvas-square">
                    <canvas data-canvas="observed"></canvas>
                  </div>
                </div>
              </div>

              <div class="sps-table-card">
                <div class="sps-card-head">
                  <span class="sps-card-title">Integrated Broadband AB Photometry &amp; Dust Attenuation</span>
                  <span class="sps-card-meta mono" data-slot="phot-meta">AB mag</span>
                </div>
                <div class="sps-table-scroll">
                  <table class="sps-table">
                    <thead>
                      <tr>
                        <th>Filter Band</th>
                        <th>${formatMathHtml('$\\lambda_{\\rm eff}$ ($\\mu$m)')}</th>
                        <th>Intrinsic (AB)</th>
                        <th>Observed (AB)</th>
                        <th>${formatMathHtml('Dust $\\Delta m$ (mag)')}</th>
                        <th>Notes</th>
                      </tr>
                    </thead>
                    <tbody data-slot="phot-table-body"></tbody>
                  </table>
                </div>
              </div>
            </section>

            <!-- Tab 2: Optical SSP Spectrum & Lick Indices -->
            <section class="sps-panel" data-panel="spectrum">
              <div class="sps-canvas-card sps-canvas-tall">
                <div class="sps-card-head">
                  <span class="sps-card-title">${formatMathHtml('Rest-Frame Optical/NIR Spectrum ($3200\\text{–}9600\\,\\text{Å}$) & Lick Bandpasses')}</span>
                  <span class="sps-card-meta mono" data-slot="spec-badge">Balogh+99 | Worthey+97</span>
                </div>
                <div class="sps-canvas-wrap">
                  <canvas data-canvas="spectrum"></canvas>
                </div>
              </div>

              <div class="sps-table-card">
                <div class="sps-card-head">
                  <span class="sps-card-title">Spectral Break &amp; Lick Index Measurements (Galaxy vs Single-SSP Comparator)</span>
                  <span class="sps-card-meta mono" data-slot="lick-class">--</span>
                </div>
                <div class="sps-table-scroll">
                  <table class="sps-table">
                    <thead>
                      <tr>
                        <th>Index</th>
                        <th>Passband (Å)</th>
                        <th>Galaxy (Observed)</th>
                        <th>Galaxy (Intrinsic)</th>
                        <th>Single-SSP Comp.</th>
                        <th>Diagnostic Role</th>
                      </tr>
                    </thead>
                    <tbody data-slot="lick-table-body"></tbody>
                  </table>
                </div>
              </div>
            </section>

            <!-- Tab 3: Kauffmann+03 Dn(4000)-Hdelta_A Plane -->
            <section class="sps-panel" data-panel="kauffmann">
              <div class="sps-dual-grid">
                <div class="sps-canvas-card sps-canvas-tall">
                  <div class="sps-card-head">
                    <span class="sps-card-title">${formatMathHtml('Kauffmann+03 $D_n(4000)$–$\\mathrm{H}\\delta_A$ Star-Formation Plane')}</span>
                    <span class="sps-card-meta mono">SDSS / MaNGA / CALIFA</span>
                  </div>
                  <div class="sps-canvas-wrap">
                    <canvas data-canvas="kauffmann"></canvas>
                  </div>
                </div>
                <div class="sps-canvas-card sps-canvas-tall">
                  <div class="sps-card-head">
                    <span class="sps-card-title">${formatMathHtml('Thomas+03 $[\\mathrm{MgFe}]\'$ vs $\\mathrm{H}\\beta$ Age–Metallicity Plane')}</span>
                    <span class="sps-card-meta mono">Spaxels by R/Re</span>
                  </div>
                  <div class="sps-canvas-wrap">
                    <canvas data-canvas="mgfe"></canvas>
                  </div>
                </div>
              </div>
            </section>

            <!-- Tab 4: Radial Age, [Fe/H] & SFH Reconstruction -->
            <section class="sps-panel" data-panel="gradients">
              <div class="sps-dual-grid">
                <div class="sps-canvas-card sps-canvas-tall">
                  <div class="sps-card-head">
                    <span class="sps-card-title">${formatMathHtml('Radial Profiles: Age, $[\\mathrm{Fe}/\\mathrm{H}]$ & $D_n(4000)$ vs $R/R_e$')}</span>
                    <span class="sps-card-meta mono" data-slot="grad-badge">MaNGA / CALIFA</span>
                  </div>
                  <div class="sps-canvas-wrap">
                    <canvas data-canvas="radial"></canvas>
                  </div>
                </div>
                <div class="sps-canvas-card sps-canvas-tall">
                  <div class="sps-card-head">
                    <span class="sps-card-title">${formatMathHtml('Reconstructed Non-Parametric SFH & Cumulative $M_\\star(<t)$')}</span>
                    <span class="sps-card-meta mono" data-slot="sfh-badge">t50 / t90</span>
                  </div>
                  <div class="sps-canvas-wrap">
                    <canvas data-canvas="sfh"></canvas>
                  </div>
                </div>
              </div>

              <div class="sps-table-card">
                <div class="sps-card-head">
                  <span class="sps-card-title">MaNGA / CALIFA / SAMI Observational Radial Gradient Benchmarks</span>
                  <span class="sps-card-meta mono">dex / Re</span>
                </div>
                <div class="sps-table-scroll">
                  <table class="sps-table">
                    <thead>
                      <tr>
                        <th>Survey</th>
                        <th>Galaxy Population</th>
                        <th>${formatMathHtml('$\\nabla \\log(\\mathrm{Age})$ / $R_e$')}</th>
                        <th>${formatMathHtml('$\\nabla [\\mathrm{Fe}/\\mathrm{H}]$ / $R_e$')}</th>
                        <th>${formatMathHtml('$D_n(4000)$ ($0 \\to 1 R_e$)')}</th>
                        <th>Reference</th>
                      </tr>
                    </thead>
                    <tbody data-slot="survey-table-body"></tbody>
                  </table>
                </div>
              </div>
            </section>
          </main>
        </div>
      </div>
    `;

    this.statusEl = this.el.querySelector('[data-slot="status"]')!;
    this.presetSelect = this.el.querySelector('[data-slot="preset-select"]')!;
    this.telescopeSelect = this.el.querySelector('[data-slot="telescope-select"]')!;
    this.kpiStripEl = this.el.querySelector('[data-slot="kpi-strip"]')!;
    this.photTableBodyEl = this.el.querySelector('[data-slot="phot-table-body"]')!;
    this.lickTableBodyEl = this.el.querySelector('[data-slot="lick-table-body"]')!;
    this.surveyTableBodyEl = this.el.querySelector('[data-slot="survey-table-body"]')!;

    this.intrinsicCanvas = this.el.querySelector('[data-canvas="intrinsic"]')!;
    this.observedCanvas = this.el.querySelector('[data-canvas="observed"]')!;
    this.spectrumCanvas = this.el.querySelector('[data-canvas="spectrum"]')!;
    this.kauffmannCanvas = this.el.querySelector('[data-canvas="kauffmann"]')!;
    this.mgfeCanvas = this.el.querySelector('[data-canvas="mgfe"]')!;
    this.radialCanvas = this.el.querySelector('[data-canvas="radial"]')!;
    this.sfhCanvas = this.el.querySelector('[data-canvas="sfh"]')!;
  }

  private bindEvents(): void {
    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) this.close();
    });

    this.el.querySelector('[data-action="close"]')?.addEventListener('click', () => this.close());

    this.el.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.tab as MockSpsTabId;
        if (!next || next === this.activeTab) return;
        this.activeTab = next;
        uisfx.play('select');
        this.syncTabButtons();
        requestAnimationFrame(() => this.redrawActiveTab());
      });
    });

    this.presetSelect.addEventListener('change', () => {
      this.preset = this.presetSelect.value as SpsPresetId;
      const d = PRESET_DEFAULTS[this.preset];
      if (d) {
        this.redshift = d.z;
        this.telescope = d.telescope;
        this.tauVIsm = d.tauIsm;
        this.tauVBc = d.tauBc;
        const td = TELESCOPE_DEFAULTS[this.telescope];
        this.exposureS = td.exposureS;
        this.muLim = td.muLim;
        this.syncControls();
      }
      uisfx.play('select');
      void this.refreshMockImage();
    });

    this.telescopeSelect.addEventListener('change', () => {
      this.telescope = this.telescopeSelect.value as SpsTelescopeId;
      const td = TELESCOPE_DEFAULTS[this.telescope];
      if (td) {
        this.exposureS = td.exposureS;
        this.muLim = td.muLim;
        this.syncControls();
      }
      uisfx.play('select');
      void this.refreshMockImage();
    });

    const bindSlider = (key: string, onChange: (v: number) => void, isSsp = false) => {
      const input = this.el.querySelector<HTMLInputElement>(`[data-slider="${key}"]`);
      if (!input) return;
      input.addEventListener('input', () => {
        const val = parseFloat(input.value);
        if (!Number.isFinite(val)) return;
        onChange(val);
        this.syncSliderReadouts();
        if (isSsp) {
          this.scheduleSspFetch();
        } else {
          this.scheduleMockFetch();
        }
      });
    };

    bindSlider('z', (v) => (this.redshift = v));
    bindSlider('tau-ism', (v) => (this.tauVIsm = v));
    bindSlider('tau-bc', (v) => (this.tauVBc = v));
    bindSlider('exp', (v) => (this.exposureS = v));
    bindSlider('mulim', (v) => (this.muLim = v));
    bindSlider('ssp-age', (v) => (this.sspAgeGyr = Math.pow(10, v)), true);
    bindSlider('ssp-feh', (v) => (this.sspFeH = v), true);

    const bindToggle = (key: string, onChange: (checked: boolean) => void, refetch: boolean) => {
      const input = this.el.querySelector<HTMLInputElement>(`[data-toggle="${key}"]`);
      if (!input) return;
      input.addEventListener('change', () => {
        onChange(input.checked);
        uisfx.play(input.checked ? 'toggle-on' : 'toggle-off');
        if (refetch) {
          void this.refreshMockImage();
        } else {
          this.redrawActiveTab();
        }
      });
    };

    bindToggle('psf', (c) => (this.applyPsf = c), true);
    bindToggle('noise', (c) => (this.applyNoise = c), true);
    bindToggle('re-circle', (c) => (this.showReOverlay = c), false);
    bindToggle('nebular', (c) => (this.includeNebular = c), true);
    bindToggle('ssp-overlay', (c) => (this.showSspOverlay = c), false);

    this.el.querySelector('[data-action="export-csv"]')?.addEventListener('click', () => {
      void this.exportData('csv');
    });
    this.el.querySelector('[data-action="export-latex"]')?.addEventListener('click', () => {
      void this.exportData('latex');
    });
    this.el.querySelector('[data-action="export-bibtex"]')?.addEventListener('click', () => {
      void this.exportData('bibtex');
    });

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        if (this.openFlag) this.redrawActiveTab();
      });
      const mainEl = this.el.querySelector('.sps-main');
      if (mainEl) this._roTargetEl = mainEl;
    }
  }

  private syncControls(): void {
    this.presetSelect.value = this.preset;
    this.telescopeSelect.value = this.telescope;
    const setSlider = (k: string, v: number) => {
      const el = this.el.querySelector<HTMLInputElement>(`[data-slider="${k}"]`);
      if (el) el.value = String(v);
    };
    setSlider('z', this.redshift);
    setSlider('tau-ism', this.tauVIsm);
    setSlider('tau-bc', this.tauVBc);
    setSlider('exp', this.exposureS);
    setSlider('mulim', this.muLim);
    this.syncSliderReadouts();
  }

  private syncSliderReadouts(): void {
    const setText = (k: string, txt: string) => {
      const el = this.el.querySelector(`[data-val="${k}"]`);
      if (el) el.textContent = txt;
    };
    setText('z', this.redshift.toFixed(2));
    setText('tau-ism', this.tauVIsm.toFixed(2));
    setText('tau-bc', this.tauVBc.toFixed(2));
    setText('exp', `${Math.round(this.exposureS)} s`);
    setText('mulim', `${this.muLim.toFixed(1)} mag/arcsec²`);
    setText('ssp-age', fmtAge(this.sspAgeGyr));
    setText('ssp-feh', `${fmtSigned(this.sspFeH, 2)} dex`);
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

  private scheduleMockFetch(): void {
    if (this.fetchTimer !== null) window.clearTimeout(this.fetchTimer);
    this.fetchTimer = window.setTimeout(() => {
      this.fetchTimer = null;
      void this.refreshMockImage();
    }, 110);
  }

  private scheduleSspFetch(): void {
    if (this.sspTimer !== null) window.clearTimeout(this.sspTimer);
    this.sspTimer = window.setTimeout(() => {
      this.sspTimer = null;
      void this.refreshSspComparator();
    }, 90);
  }

  private currentMockPayload(): Record<string, unknown> {
    return {
      preset: this.preset,
      telescope: this.telescope,
      redshift: this.redshift,
      tau_v_ism: this.tauVIsm,
      tau_v_bc: this.tauVBc,
      exposure_s: this.exposureS,
      mu_lim: this.muLim,
      apply_psf: this.applyPsf,
      apply_noise: this.applyNoise,
      include_nebular: this.includeNebular,
      image_size: 96,
      n_radial_bins: 10,
    };
  }

  private async refreshAll(fetchBenchmarks = false): Promise<void> {
    const tasks: Array<Promise<void>> = [
      this.refreshMockImage(),
      this.refreshSspComparator(),
    ];
    if (fetchBenchmarks || !this.benchmarks) {
      tasks.push(this.fetchBenchmarks());
    }
    await Promise.all(tasks);
  }

  private async fetchBenchmarks(): Promise<void> {
    try {
      const resp = await fetch(`${API_BASE}/api/sps/benchmarks`);
      if (!resp.ok) return;
      this.benchmarks = (await resp.json()) as SpsBenchmarksBundle;
      this.renderSurveyTable();
      if (this.openFlag) this.redrawActiveTab();
    } catch {
      // Non-fatal; benchmarks retry on next open
    }
  }

  private async refreshMockImage(): Promise<void> {
    this.pendingMockRefresh = false;
    const seq = ++this.reqSeq;
    this.statusEl.textContent = 'Synthesizing SPS...';
    try {
      const resp = await fetch(`${API_BASE}/api/sps/mock-image`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(this.currentMockPayload()),
      });
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
      const result = (await resp.json()) as MockSpsResult;
      if (seq !== this.reqSeq) return;
      this.data = result;
      this.statusEl.textContent = `${result.telescope.name} | ${result.elapsed_ms.toFixed(1)} ms`;
      this.renderKpis();
      this.renderPhotometryTable();
      this.renderLickTable();
      this.renderSurveyTable();
      if (this.openFlag) requestAnimationFrame(() => this.redrawActiveTab());
    } catch (err) {
      if (seq !== this.reqSeq) return;
      this.statusEl.textContent = `Error: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  private async refreshSspComparator(): Promise<void> {
    this.pendingSspRefresh = false;
    this.sspAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.sspAbortCtrl = ctrl;
    const seq = ++this.sspReqSeq;
    const isCurrent = () => seq === this.sspReqSeq && !ctrl.signal.aborted;

    try {
      const resp = await fetch(`${API_BASE}/api/sps/indices`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          age_gyr: this.sspAgeGyr,
          fe_h: this.sspFeH,
          tau_v_ism: this.tauVIsm,
          tau_v_bc: this.tauVBc,
          include_nebular: this.includeNebular,
          n_wave: 420,
        }),
        signal: ctrl.signal,
      });
      if (!isCurrent()) return;
      if (!resp.ok) {
        const errBody = (await resp.json().catch(() => null)) as { error?: string } | null;
        if (!isCurrent()) return;
        throw new Error(errBody?.error ?? `HTTP ${resp.status}`);
      }
      const result = (await resp.json()) as SpsIndicesResult;
      if (!isCurrent()) return;
      this.sspData = result;
      this.renderLickTable();
      if (this.openFlag && this.activeTab === 'spectrum') {
        requestAnimationFrame(() => this.drawSpectrumCanvas());
      }
    } catch (err) {
      if (!isCurrent()) return;
      this.statusEl.textContent = `SSP comparator error: ${err instanceof Error ? err.message : String(err)}`;
    } finally {
      if (this.sspAbortCtrl === ctrl) this.sspAbortCtrl = null;
    }
  }

  private async exportData(format: 'csv' | 'latex' | 'bibtex'): Promise<void> {
    try {
      const resp = await fetch(`${API_BASE}/api/sps/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ format, params: this.currentMockPayload() }),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const payload = (await resp.json()) as {
        filename: string;
        content: string;
      };
      const mime =
        format === 'csv' ? 'text/csv;charset=utf-8' : 'text/plain;charset=utf-8';
      downloadTextFile(payload.filename, payload.content, mime);
      uisfx.play('select');
      this.opts.onNotify?.(`Exported ${payload.filename}`, `Wave 56C Mock SPS (${format.toUpperCase()})`);
    } catch (err) {
      this.opts.onNotify?.(
        'SPS Export Failed',
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  private renderKpis(): void {
    const d = this.data;
    if (!d) return;
    const bandNames = Array.isArray(d.photometry?.band_names) ? d.photometry.band_names : [];
    const abObs = Array.isArray(d.photometry?.ab_mag_observed) ? d.photometry.ab_mag_observed : [];
    const midBandName = bandNames[1] ?? bandNames[0] ?? 'Band';
    const midBandMag = abObs.length > 1 ? abObs[1] : abObs[0];
    const hasColorBands = bandNames.length >= 3;
    const colorDiff =
      hasColorBands && Number.isFinite(abObs[0]) && Number.isFinite(abObs[2])
        ? safeFixed(abObs[0] - abObs[2], 2)
        : '\u2014';
    const colorSub = hasColorBands
      ? `${escapeHtml(bandNames[0])}-${escapeHtml(bandNames[2])} = ${colorDiff}`
      : '\u2014';
    const peakSnr = d.photometry?.peak_snr;
    const peakSnrStr =
      typeof peakSnr === 'number' && Number.isFinite(peakSnr)
        ? peakSnr >= 100
          ? peakSnr.toFixed(0)
          : peakSnr.toFixed(1)
        : '\u2014';

    const cards = [
      {
        label: formatMathHtml('$D_n(4000)$ / $\\mathrm{H}\\delta_A$'),
        value: `${safeFixed(d.indices_attenuated?.dn4000, 2)} | ${safeFixed(d.indices_attenuated?.hdelta_a, 1)} Å`,
        sub: escapeHtml(d.indices_attenuated?.spectral_class ?? '\u2014'),
      },
      {
        label: formatMathHtml('Half-Light $R_e$'),
        value: `${safeFixed(d.photometry?.re_kpc, 2)} kpc`,
        sub: `${safeFixed(d.photometry?.re_arcsec, 2)}" (PSF ${safeFixed(d.photometry?.psf_fwhm_arcsec, 3)}")`,
      },
      {
        label: formatMathHtml(`Integrated AB (${midBandName})`),
        value: `${safeFixed(midBandMag, 2)} mag`,
        sub: colorSub,
      },
      {
        label: formatMathHtml('Age$_{\\rm LW}$ / Age$_{\\rm MW}$'),
        value: `${fmtAge(d.light_weighted_age_gyr)} / ${fmtAge(d.mass_weighted_age_gyr)}`,
        sub: formatMathHtml(`$[\\mathrm{Fe}/\\mathrm{H}] = ${fmtSigned(d.mean_fe_h, 2)}$ dex`),
      },
      {
        label: formatMathHtml('$[\\mathrm{MgFe}]\'$ / $\\mathrm{Mg}\\,b$'),
        value: `${safeFixed(d.indices_attenuated?.mg_fe_prime, 2)} | ${safeFixed(d.indices_attenuated?.mg_b, 2)} Å`,
        sub: formatMathHtml(`$\\mathrm{H}\\beta = ${safeFixed(d.indices_attenuated?.hbeta, 2)}$ Å`),
      },
      {
        label: formatMathHtml('Peak SNR / $\\mu_e$'),
        value: `SNR ${peakSnrStr}`,
        sub: `${safeFixed(d.photometry?.mu_e_mag_arcsec2, 1)} mag/arcsec²`,
      },
    ];
    this.kpiStripEl.innerHTML = cards
      .map(
        (c) => `
      <div class="sps-kpi">
        <div class="sps-kpi-label">${c.label}</div>
        <div class="sps-kpi-val mono">${c.value}</div>
        <div class="sps-kpi-sub">${c.sub}</div>
      </div>`,
      )
      .join('');

    const intrBadge = this.el.querySelector('[data-slot="intr-badge"]');
    const obsBadge = this.el.querySelector('[data-slot="obs-badge"]');
    const photMeta = this.el.querySelector('[data-slot="phot-meta"]');
    const lickClass = this.el.querySelector('[data-slot="lick-class"]');
    const gradBadge = this.el.querySelector('[data-slot="grad-badge"]');
    const sfhBadge = this.el.querySelector('[data-slot="sfh-badge"]');

    if (intrBadge) {
      intrBadge.textContent = `${bandNames.join(' / ')} | ${safeFixed(d.photometry?.fov_kpc, 1)} kpc`;
    }
    if (obsBadge) {
      obsBadge.textContent = `PSF ${d.apply_psf ? `${safeFixed(d.photometry?.psf_fwhm_arcsec, 3)}"` : 'Off'} | z = ${safeFixed(d.redshift, 2)}`;
    }
    if (photMeta) {
      photMeta.textContent = `D_L = ${safeFixed(d.luminosity_distance_mpc, 1)} Mpc | ${safeFixed(d.kpc_per_arcsec, 2)} kpc/"`;
    }
    if (lickClass) {
      lickClass.textContent = d.indices_attenuated?.spectral_class ?? '\u2014';
    }
    if (gradBadge) {
      gradBadge.textContent = `d[Fe/H]/d(R/Re) = ${fmtSigned(d.grad_feh_per_re, 2)} dex`;
    }
    if (sfhBadge) {
      sfhBadge.textContent = `t50 = ${safeFixed(d.t50_gyr, 1)} Gyr | t90 = ${safeFixed(d.t90_gyr, 1)} Gyr`;
    }
  }

  private renderPhotometryTable(): void {
    const d = this.data;
    if (!d) return;
    const channels = ['Blue RGB Channel', 'Green RGB Channel', 'Red RGB Channel'];
    const p = d.photometry;
    const bandNames = Array.isArray(p?.band_names) ? p.band_names : [];
    const nBands = Math.min(3, bandNames.length);
    const indices = Array.from({ length: nBands }, (_, i) => i);
    this.photTableBodyEl.innerHTML = indices
      .map((i) => {
        const dustVal = p.dust_attenuation_mag?.[i];
        const dustStr = typeof dustVal === 'number' && Number.isFinite(dustVal) ? `+${dustVal.toFixed(2)}` : '\u2014';
        return `
      <tr>
        <td class="mono"><strong>${escapeHtml(bandNames[i])}</strong></td>
        <td class="mono">${safeFixed(p.lambda_eff_um?.[i], 3)}</td>
        <td class="mono">${safeFixed(p.ab_mag_intrinsic?.[i], 2)}</td>
        <td class="mono">${safeFixed(p.ab_mag_observed?.[i], 2)}</td>
        <td class="mono">${dustStr}</td>
        <td>${channels[i]}</td>
      </tr>`;
      })
      .join('');
  }

  private renderLickTable(): void {
    const d = this.data;
    if (!d) return;
    const obs = d.indices_attenuated;
    const intr = d.indices_intrinsic;
    const ssp = this.sspData?.indices_attenuated;
    const rows = [
      {
        name: formatMathHtml('$D_n(4000)$'),
        band: '3850–3950 / 4000–4100',
        vObs: obs.dn4000.toFixed(3),
        vIntr: intr.dn4000.toFixed(3),
        vSsp: ssp ? ssp.dn4000.toFixed(3) : '--',
        role: '4000 Å Balmer/metal break (mean stellar age)',
      },
      {
        name: formatMathHtml('$\\mathrm{H}\\delta_A$'),
        band: '4083.5–4122.3',
        vObs: `${obs.hdelta_a.toFixed(2)} Å`,
        vIntr: `${intr.hdelta_a.toFixed(2)} Å`,
        vSsp: ssp ? `${ssp.hdelta_a.toFixed(2)} Å` : '--',
        role: 'A-star post-starburst burst indicator (0.1–1 Gyr)',
      },
      {
        name: formatMathHtml('$\\mathrm{H}\\beta$'),
        band: '4847.9–4876.6',
        vObs: `${obs.hbeta.toFixed(2)} Å`,
        vIntr: `${intr.hbeta.toFixed(2)} Å`,
        vSsp: ssp ? `${ssp.hbeta.toFixed(2)} Å` : '--',
        role: 'Luminosity-weighted age (breaks age–Z degeneracy)',
      },
      {
        name: formatMathHtml('$\\mathrm{Mg}\\,b$'),
        band: '5160.1–5192.6',
        vObs: `${obs.mg_b.toFixed(2)} Å`,
        vIntr: `${intr.mg_b.toFixed(2)} Å`,
        vSsp: ssp ? `${ssp.mg_b.toFixed(2)} Å` : '--',
        role: 'Alpha-element abundance & stellar metallicity',
      },
      {
        name: formatMathHtml('$\\langle\\mathrm{Fe}\\rangle$'),
        band: '5245.7–5285.7 / 5312–5352',
        vObs: `${obs.fe_mean.toFixed(2)} Å`,
        vIntr: `${intr.fe_mean.toFixed(2)} Å`,
        vSsp: ssp ? `${ssp.fe_mean.toFixed(2)} Å` : '--',
        role: 'Mean Fe5270 + Fe5335 iron-peak absorption',
      },
      {
        name: formatMathHtml('$[\\mathrm{MgFe}]\'$'),
        band: 'Thomas+03 Composite',
        vObs: `${obs.mg_fe_prime.toFixed(2)} Å`,
        vIntr: `${intr.mg_fe_prime.toFixed(2)} Å`,
        vSsp: ssp ? `${ssp.mg_fe_prime.toFixed(2)} Å` : '--',
        role: 'Alpha-insensitive total metallicity tracer',
      },
    ];
    this.lickTableBodyEl.innerHTML = rows
      .map(
        (r) => `
      <tr>
        <td><strong>${r.name}</strong></td>
        <td class="mono">${r.band}</td>
        <td class="mono">${r.vObs}</td>
        <td class="mono">${r.vIntr}</td>
        <td class="mono">${r.vSsp}</td>
        <td>${escapeHtml(r.role)}</td>
      </tr>`,
      )
      .join('');
  }

  private renderSurveyTable(): void {
    const b = this.benchmarks;
    const d = this.data;
    if (!b) return;
    const rows: string[] = [];
    if (d) {
      rows.push(`
        <tr class="sps-row-highlight">
          <td><strong>Active Model</strong></td>
          <td>${escapeHtml(d.preset_label)}</td>
          <td class="mono">${fmtSigned(d.grad_log_age_per_re, 2)}</td>
          <td class="mono">${fmtSigned(d.grad_feh_per_re, 2)}</td>
          <td class="mono">${d.radial_bins[0]?.dn4000.toFixed(2) ?? '--'} to ${d.radial_bins[Math.min(4, d.radial_bins.length - 1)]?.dn4000.toFixed(2) ?? '--'}</td>
          <td>Forward-Modeled SPS</td>
        </tr>`);
    }
    for (const s of b.manga_califa_gradients) {
      rows.push(`
        <tr>
          <td><strong>${escapeHtml(s.survey)}</strong></td>
          <td>${escapeHtml(s.population)}</td>
          <td class="mono">${fmtSigned(s.grad_log_age_per_re, 2)} ± ${s.grad_log_age_err.toFixed(2)}</td>
          <td class="mono">${fmtSigned(s.grad_feh_per_re, 2)} ± ${s.grad_feh_err.toFixed(2)}</td>
          <td class="mono">${s.dn4000_re0.toFixed(2)} to ${s.dn4000_re1.toFixed(2)}</td>
          <td>${escapeHtml(s.citation)}</td>
        </tr>`);
    }
    this.surveyTableBodyEl.innerHTML = rows.join('');
  }

  private redrawActiveTab(): void {
    if (!this.data) return;
    if (this.activeTab === 'imaging') {
      this.drawMockImageCanvas(this.intrinsicCanvas, this.data.rgb_intrinsic, false);
      this.drawMockImageCanvas(this.observedCanvas, this.data.rgb_observed, true);
    } else if (this.activeTab === 'spectrum') {
      this.drawSpectrumCanvas();
    } else if (this.activeTab === 'kauffmann') {
      this.drawKauffmannCanvas();
      this.drawMgFeCanvas();
    } else if (this.activeTab === 'gradients') {
      this.drawRadialGradientsCanvas();
      this.drawSfhCanvas();
    }
  }

  private drawMockImageCanvas(
    canvas: HTMLCanvasElement,
    rgb: number[],
    isObserved: boolean,
  ): void {
    const setup = setupHiDpiCanvas(canvas);
    const d = this.data;
    if (!setup || !d) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();

    ctx.fillStyle = '#05070c';
    ctx.fillRect(0, 0, w, h);

    const imgSize = d.image_size;
    if (rgb.length < imgSize * imgSize * 3) return;

    // Offscreen ImageData -> crisp upscaled render inside square frame
    const off = document.createElement('canvas');
    off.width = imgSize;
    off.height = imgSize;
    const octx = off.getContext('2d');
    if (!octx) return;
    const imgData = octx.createImageData(imgSize, imgSize);
    for (let i = 0; i < imgSize * imgSize; i++) {
      imgData.data[4 * i] = rgb[3 * i];
      imgData.data[4 * i + 1] = rgb[3 * i + 1];
      imgData.data[4 * i + 2] = rgb[3 * i + 2];
      imgData.data[4 * i + 3] = 255;
    }
    octx.putImageData(imgData, 0, 0);

    const pad = 12;
    const side = Math.min(w - pad * 2, h - pad * 2);
    const ox = Math.floor((w - side) / 2);
    const oy = Math.floor((h - side) / 2);

    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(off, ox, oy, side, side);

    // Subtle crisp frame border
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.lineWidth = 1;
    ctx.strokeRect(ox + 0.5, oy + 0.5, side - 1, side - 1);

    // Half-light radius R_e dashed circle & PSF FWHM inset
    if (this.showReOverlay) {
      const rePx = (d.photometry.re_kpc / d.photometry.fov_kpc) * side;
      ctx.save();
      ctx.setLineDash([5, 4]);
      ctx.strokeStyle = 'rgba(250, 204, 21, 0.85)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(ox + side / 2, oy + side / 2, Math.max(4, rePx), 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();

      // Label R_e
      ctx.font = `600 10.5px ${UI_SANS}`;
      drawMathText(
        ctx,
        `R_e = ${d.photometry.re_kpc.toFixed(1)} kpc`,
        ox + side / 2 + Math.min(side * 0.36, rePx + 6),
        oy + side / 2 - Math.min(side * 0.36, rePx * 0.45),
        { color: '#fde047', font: `600 10.5px ${UI_SANS}` },
      );

      // PSF beam inset in bottom-left of Observed image
      if (isObserved && d.apply_psf) {
        const psfRad = Math.max(
          2.5,
          Math.min(side * 0.14, 0.5 * (d.photometry.psf_fwhm_px / imgSize) * side),
        );
        const bx = ox + 18 + psfRad;
        const by = oy + side - 18 - psfRad;
        ctx.fillStyle = 'rgba(56, 189, 248, 0.25)';
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.arc(bx, by, psfRad, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#e2e8f0';
        ctx.font = `600 10px ${UI_SANS}`;
        ctx.fillText(
          `PSF ${d.photometry.psf_fwhm_arcsec.toFixed(3)}"`,
          bx + psfRad + 6,
          by + 3.5,
        );
      }
    }

    // Top-left filter triad badge (B / G / R)
    const bands = d.photometry.band_names;
    const badgeX = ox + 10;
    const badgeY = oy + 10;
    ctx.fillStyle = 'rgba(8, 11, 18, 0.78)';
    ctx.fillRect(badgeX, badgeY, 176, 22);
    ctx.strokeStyle = 'rgba(255,255,255,0.18)';
    ctx.strokeRect(badgeX + 0.5, badgeY + 0.5, 175, 21);
    ctx.font = `600 10.5px ${UI_SANS}`;
    ctx.fillStyle = '#60a5fa';
    ctx.fillText(`B:${bands[0]}`, badgeX + 7, badgeY + 14.5);
    ctx.fillStyle = '#4ade80';
    ctx.fillText(`G:${bands[1]}`, badgeX + 64, badgeY + 14.5);
    ctx.fillStyle = '#f87171';
    ctx.fillText(`R:${bands[2]}`, badgeX + 121, badgeY + 14.5);

    // Bottom-right astronomical scalebar (25% of FOV)
    const barFrac = 0.25;
    const barPx = side * barFrac;
    const barKpc = d.photometry.fov_kpc * barFrac;
    const barArcsec = d.photometry.fov_arcsec * barFrac;
    const sx = ox + side - barPx - 14;
    const sy = oy + side - 16;
    ctx.strokeStyle = '#f8fafc';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.lineTo(sx + barPx, sy);
    ctx.stroke();
    ctx.fillStyle = '#f8fafc';
    ctx.font = `600 10px ${UI_SANS}`;
    ctx.textAlign = 'right';
    ctx.fillText(
      `${barKpc.toFixed(1)} kpc (${barArcsec.toFixed(1)}")`,
      ox + side - 14,
      sy - 6,
    );
    ctx.textAlign = 'left';

    // Keep unused theme lint happy
    void th;
  }

  private drawSpectrumCanvas(): void {
    const setup = setupHiDpiCanvas(this.spectrumCanvas);
    const d = this.data;
    if (!setup || !d || d.spectrum.length === 0) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 58, r: 22, t: 28, b: 42 };
    const pw = Math.max(80, w - pad.l - pad.r);
    const ph = Math.max(80, h - pad.t - pad.b);

    const xMin = 3200;
    const xMax = 9600;
    let yMax = 1.6;
    for (const pt of d.spectrum) {
      if (pt.wavelength_a >= xMin && pt.wavelength_a <= xMax) {
        yMax = Math.max(yMax, pt.f_lambda_intrinsic, pt.f_lambda_attenuated);
      }
    }
    if (this.showSspOverlay && this.sspData) {
      for (const pt of this.sspData.spectrum) {
        if (pt.wavelength_a >= xMin && pt.wavelength_a <= xMax) {
          yMax = Math.max(yMax, pt.f_lambda_attenuated);
        }
      }
    }
    yMax = Math.min(5.5, yMax * 1.12);
    const yMin = 0.0;

    const toX = (lam: number) => pad.l + ((lam - xMin) / (xMax - xMin)) * pw;
    const toY = (f: number) => pad.t + (1 - (f - yMin) / (yMax - yMin)) * ph;

    // Shaded Lick & Dn(4000) bandpasses
    const bands: Array<{ lo: number; hi: number; color: string; label: string }> = [
      { lo: 3850, hi: 3950, color: 'rgba(56, 189, 248, 0.16)', label: 'Dn(B)' },
      { lo: 4000, hi: 4100, color: 'rgba(251, 146, 60, 0.16)', label: 'Dn(R)' },
      { lo: 4083.5, hi: 4122.3, color: 'rgba(167, 139, 250, 0.22)', label: 'Hδ_A' },
      { lo: 4847.9, hi: 4876.6, color: 'rgba(52, 211, 153, 0.20)', label: 'Hβ' },
      { lo: 5160.1, hi: 5192.6, color: 'rgba(234, 179, 8, 0.22)', label: 'Mg b' },
      { lo: 5245.7, hi: 5352.1, color: 'rgba(244, 114, 182, 0.16)', label: 'Fe5270/5335' },
    ];
    for (const b of bands) {
      const bx0 = toX(b.lo);
      const bx1 = toX(b.hi);
      ctx.fillStyle = b.color;
      ctx.fillRect(bx0, pad.t, Math.max(2, bx1 - bx0), ph);
    }

    // Grid lines
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (let lam = 3500; lam <= 9500; lam += 1000) {
      const gx = toX(lam);
      ctx.beginPath();
      ctx.moveTo(gx, pad.t);
      ctx.lineTo(gx, pad.t + ph);
      ctx.stroke();
    }
    const yTicks = 5;
    for (let i = 0; i <= yTicks; i++) {
      const fv = (yMax * i) / yTicks;
      const gy = toY(fv);
      ctx.beginPath();
      ctx.moveTo(pad.l, gy);
      ctx.lineTo(pad.l + pw, gy);
      ctx.stroke();
    }

    // Key spectral feature guide markers
    const lines: Array<{ lam: number; label: string }> = [
      { lam: 3934, label: 'Ca K' },
      { lam: 4102, label: 'Hδ' },
      { lam: 4861, label: 'Hβ' },
      { lam: 5007, label: '[O III]' },
      { lam: 5175, label: 'Mg b' },
      { lam: 5893, label: 'Na D' },
      { lam: 6563, label: 'Hα' },
      { lam: 8542, label: 'CaT' },
    ];
    ctx.save();
    ctx.setLineDash([2, 3]);
    ctx.strokeStyle = th.border;
    ctx.font = `600 9.5px ${UI_SANS}`;
    for (const ln of lines) {
      const lx = toX(ln.lam);
      ctx.beginPath();
      ctx.moveTo(lx, pad.t);
      ctx.lineTo(lx, pad.t + ph);
      ctx.stroke();
      ctx.fillStyle = th.textMuted;
      ctx.textAlign = 'center';
      ctx.fillText(ln.label, lx, pad.t - 6);
    }
    ctx.restore();
    ctx.textAlign = 'left';

    // Draw curves
    const strokeCurve = (
      pts: SpsSpectrumPoint[],
      getY: (p: SpsSpectrumPoint) => number,
      color: string,
      width: number,
      dash: number[] = [],
    ) => {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.setLineDash(dash);
      ctx.beginPath();
      let started = false;
      for (const p of pts) {
        if (p.wavelength_a < xMin || p.wavelength_a > xMax) continue;
        const px = toX(p.wavelength_a);
        const py = toY(Math.min(yMax, Math.max(yMin, getY(p))));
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

    // Intrinsic (dashed cyan)
    strokeCurve(d.spectrum, (p) => p.f_lambda_intrinsic, th.cyan, 1.4, [5, 3]);
    // Dust-attenuated observed galaxy (solid gold/accent)
    strokeCurve(d.spectrum, (p) => p.f_lambda_attenuated, th.accent, 2.2);
    // Optional Single-SSP comparator (solid violet)
    if (this.showSspOverlay && this.sspData) {
      strokeCurve(this.sspData.spectrum, (p) => p.f_lambda_attenuated, th.violet, 1.7, [2, 2]);
    }

    // Axes frame
    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    // Tick labels
    ctx.fillStyle = th.textSec;
    ctx.font = `500 10.5px ${UI_SANS}`;
    ctx.textAlign = 'center';
    for (let lam = 3500; lam <= 9500; lam += 1000) {
      ctx.fillText(`${lam}`, toX(lam), pad.t + ph + 15);
    }
    ctx.textAlign = 'right';
    for (let i = 0; i <= yTicks; i++) {
      const fv = (yMax * i) / yTicks;
      ctx.fillText(fv.toFixed(1), pad.l - 7, toY(fv) + 3.5);
    }
    ctx.textAlign = 'left';

    // Axis titles
    drawMathText(ctx, 'Rest Wavelength λ_{rest} (Å)', pad.l + pw * 0.36, h - 8, {
      color: th.text,
      font: `600 11.5px ${UI_SANS}`,
    });
    ctx.save();
    ctx.translate(15, pad.t + ph * 0.65);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Normalized F_λ / F_{5500}', 0, 0, {
      color: th.text,
      font: `600 11.5px ${UI_SANS}`,
    });
    ctx.restore();

    // Legend top-right
    const lx = pad.l + pw - 230;
    const ly = pad.t + 10;
    ctx.fillStyle = th.isLight ? 'rgba(255,255,255,0.92)' : 'rgba(13,16,23,0.88)';
    ctx.fillRect(lx, ly, 222, this.showSspOverlay ? 58 : 42);
    ctx.strokeStyle = th.border;
    ctx.strokeRect(lx, ly, 222, this.showSspOverlay ? 58 : 42);

    const drawLegItem = (row: number, color: string, label: string, dashed = false) => {
      const ry = ly + 13 + row * 16;
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      if (dashed) ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(lx + 8, ry - 3);
      ctx.lineTo(lx + 26, ry - 3);
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = th.text;
      ctx.font = `500 10.5px ${UI_SANS}`;
      ctx.fillText(label, lx + 32, ry);
    };
    drawLegItem(0, th.accent, 'Galaxy Observed (CF00 Dust)', false);
    drawLegItem(1, th.cyan, 'Galaxy Intrinsic (Dust-Free)', true);
    if (this.showSspOverlay) {
      drawLegItem(
        2,
        th.violet,
        `SSP (${fmtAge(this.sspAgeGyr)}, [Fe/H]=${fmtSigned(this.sspFeH, 1)})`,
        true,
      );
    }
  }

  private drawKauffmannCanvas(): void {
    const setup = setupHiDpiCanvas(this.kauffmannCanvas);
    const d = this.data;
    if (!setup || !d) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 54, r: 18, t: 22, b: 42 };
    const pw = Math.max(80, w - pad.l - pad.r);
    const ph = Math.max(80, h - pad.t - pad.b);

    const xMin = 0.95;
    const xMax = 2.25;
    const yMin = -3.0;
    const yMax = 11.0;

    const toX = (dn: number) => pad.l + ((dn - xMin) / (xMax - xMin)) * pw;
    const toY = (hd: number) => pad.t + (1 - (hd - yMin) / (yMax - yMin)) * ph;

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (let dn = 1.0; dn <= 2.21; dn += 0.2) {
      const gx = toX(dn);
      ctx.beginPath();
      ctx.moveTo(gx, pad.t);
      ctx.lineTo(gx, pad.t + ph);
      ctx.stroke();
    }
    for (let hd = -2; hd <= 10; hd += 2) {
      const gy = toY(hd);
      ctx.beginPath();
      ctx.moveTo(pad.l, gy);
      ctx.lineTo(pad.l + pw, gy);
      ctx.stroke();
    }

    // Post-Starburst E+A box
    const psbX0 = toX(1.22);
    const psbX1 = toX(1.68);
    const psbY0 = toY(10.5);
    const psbY1 = toY(4.2);
    ctx.fillStyle = 'rgba(167, 139, 250, 0.13)';
    ctx.fillRect(psbX0, psbY0, psbX1 - psbX0, psbY1 - psbY0);
    ctx.strokeStyle = 'rgba(167, 139, 250, 0.55)';
    ctx.setLineDash([4, 3]);
    ctx.strokeRect(psbX0, psbY0, psbX1 - psbX0, psbY1 - psbY0);
    ctx.setLineDash([]);
    ctx.fillStyle = th.violet;
    ctx.font = `600 10px ${UI_SANS}`;
    ctx.fillText('Post-Starburst (E+A)', psbX0 + 6, psbY0 + 13);

    // Kauffmann+03 Continuous SFH shaded locus + Instantaneous Burst track
    const bm = this.benchmarks;
    if (bm && bm.kauffmann03_continuous.length > 1) {
      const cont = bm.kauffmann03_continuous;
      ctx.fillStyle = 'rgba(56, 189, 248, 0.16)';
      ctx.beginPath();
      cont.forEach((p, i) => {
        const px = toX(p.dn4000);
        const py = toY(p.hdelta_hi);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      for (let i = cont.length - 1; i >= 0; i--) {
        ctx.lineTo(toX(cont[i].dn4000), toY(cont[i].hdelta_lo));
      }
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = th.cyan;
      ctx.lineWidth = 2;
      ctx.beginPath();
      cont.forEach((p, i) => {
        const px = toX(p.dn4000);
        const py = toY(p.hdelta_a);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();

      // Instantaneous Burst track (dashed rose)
      const burst = bm.kauffmann03_burst;
      ctx.save();
      ctx.strokeStyle = th.rose;
      ctx.lineWidth = 1.8;
      ctx.setLineDash([5, 3]);
      ctx.beginPath();
      burst.forEach((p, i) => {
        const px = toX(p.dn4000);
        const py = toY(p.hdelta_a);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
      ctx.restore();
    }

    // Spatially resolved IFU spaxels colored by R/Re (inner warm gold -> outer cool blue)
    for (const sp of d.spaxels) {
      const px = toX(sp.dn4000);
      const py = toY(sp.hdelta_a);
      if (px < pad.l || px > pad.l + pw || py < pad.t || py > pad.t + ph) continue;
      const frac = Math.min(1, sp.r_over_re / 2.2);
      const r = Math.round(245 * (1 - frac) + 56 * frac);
      const g = Math.round(158 * (1 - frac) + 189 * frac);
      const b = Math.round(11 * (1 - frac) + 248 * frac);
      ctx.fillStyle = `rgba(${r},${g},${b},0.78)`;
      ctx.beginPath();
      ctx.arc(px, py, 3.6, 0, Math.PI * 2);
      ctx.fill();
    }

    // Integrated galaxy star marker
    const gx = toX(d.indices_attenuated.dn4000);
    const gy = toY(d.indices_attenuated.hdelta_a);
    ctx.fillStyle = th.accent;
    ctx.strokeStyle = th.isLight ? '#111318' : '#ffffff';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(gx, gy, 6.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Frame & labels
    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    ctx.fillStyle = th.textSec;
    ctx.font = `500 10px ${UI_SANS}`;
    ctx.textAlign = 'center';
    for (let dn = 1.0; dn <= 2.21; dn += 0.2) {
      ctx.fillText(dn.toFixed(1), toX(dn), pad.t + ph + 14);
    }
    ctx.textAlign = 'right';
    for (let hd = -2; hd <= 10; hd += 2) {
      ctx.fillText(`${hd}`, pad.l - 7, toY(hd) + 3.5);
    }
    ctx.textAlign = 'left';

    drawMathText(ctx, 'Balogh+99 D_n(4000)', pad.l + pw * 0.36, h - 8, {
      color: th.text,
      font: `600 11.5px ${UI_SANS}`,
    });
    ctx.save();
    ctx.translate(15, pad.t + ph * 0.65);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Worthey+97 Hδ_A (Å)', 0, 0, {
      color: th.text,
      font: `600 11.5px ${UI_SANS}`,
    });
    ctx.restore();

    // Compact legend
    const lx = pad.l + pw - 168;
    const ly = pad.t + 8;
    ctx.fillStyle = th.isLight ? 'rgba(255,255,255,0.92)' : 'rgba(13,16,23,0.88)';
    ctx.fillRect(lx, ly, 160, 56);
    ctx.strokeStyle = th.border;
    ctx.strokeRect(lx, ly, 160, 56);
    ctx.font = `500 10px ${UI_SANS}`;
    ctx.fillStyle = th.cyan;
    ctx.fillText('— Continuous SFH (K+03)', lx + 7, ly + 15);
    ctx.fillStyle = th.rose;
    ctx.fillText('-- Burst Track (K+03)', lx + 7, ly + 31);
    ctx.fillStyle = th.accent;
    ctx.fillText('● Integrated + Spaxels', lx + 7, ly + 47);
  }

  private drawMgFeCanvas(): void {
    const setup = setupHiDpiCanvas(this.mgfeCanvas);
    const d = this.data;
    if (!setup || !d) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 54, r: 18, t: 22, b: 42 };
    const pw = Math.max(80, w - pad.l - pad.r);
    const ph = Math.max(80, h - pad.t - pad.b);

    const xMin = 0.0;
    const xMax = 4.6;
    const yMin = -1.0;
    const yMax = 6.5;

    const toX = (m: number) => pad.l + ((m - xMin) / (xMax - xMin)) * pw;
    const toY = (hb: number) => pad.t + (1 - (hb - yMin) / (yMax - yMin)) * ph;

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (let m = 0.5; m <= 4.5; m += 1.0) {
      const gx = toX(m);
      ctx.beginPath();
      ctx.moveTo(gx, pad.t);
      ctx.lineTo(gx, pad.t + ph);
      ctx.stroke();
    }
    for (let hb = 0; hb <= 6; hb += 1) {
      const gy = toY(hb);
      ctx.beginPath();
      ctx.moveTo(pad.l, gy);
      ctx.lineTo(pad.l + pw, gy);
      ctx.stroke();
    }

    // Approximate iso-metallicity & iso-age schematic Thomas+03 grid lines
    ctx.save();
    ctx.strokeStyle = th.isLight ? 'rgba(71,85,105,0.28)' : 'rgba(148,163,184,0.24)';
    ctx.lineWidth = 1;
    const isoFeH = [
      { label: '[Fe/H]=-1.0', pts: [[0.55, 5.1], [1.10, 3.6], [1.55, 2.1], [1.85, 1.3]] },
      { label: '[Fe/H]=0.0', pts: [[1.15, 4.9], [1.95, 3.4], [2.75, 1.9], [3.25, 1.1]] },
      { label: '[Fe/H]=+0.3', pts: [[1.55, 4.6], [2.45, 3.1], [3.45, 1.7], [4.05, 0.9]] },
    ];
    for (const track of isoFeH) {
      ctx.beginPath();
      track.pts.forEach(([mx, hy], i) => {
        if (i === 0) ctx.moveTo(toX(mx), toY(hy));
        else ctx.lineTo(toX(mx), toY(hy));
      });
      ctx.stroke();
      const last = track.pts[track.pts.length - 1];
      ctx.fillStyle = th.textMuted;
      ctx.font = `500 9.5px ${UI_SANS}`;
      ctx.fillText(track.label, toX(last[0]) - 22, toY(last[1]) + 13);
    }
    ctx.restore();

    // Spaxels colored by R/Re
    for (const sp of d.spaxels) {
      const px = toX(sp.mg_fe_prime);
      const py = toY(sp.hbeta);
      if (px < pad.l || px > pad.l + pw || py < pad.t || py > pad.t + ph) continue;
      const frac = Math.min(1, sp.r_over_re / 2.2);
      const r = Math.round(245 * (1 - frac) + 56 * frac);
      const g = Math.round(158 * (1 - frac) + 189 * frac);
      const b = Math.round(11 * (1 - frac) + 248 * frac);
      ctx.fillStyle = `rgba(${r},${g},${b},0.78)`;
      ctx.beginPath();
      ctx.arc(px, py, 3.6, 0, Math.PI * 2);
      ctx.fill();
    }

    // Integrated galaxy marker
    const gx = toX(d.indices_attenuated.mg_fe_prime);
    const gy = toY(d.indices_attenuated.hbeta);
    ctx.fillStyle = th.emerald;
    ctx.strokeStyle = th.isLight ? '#111318' : '#ffffff';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(gx, gy, 6.0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Frame & labels
    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    ctx.fillStyle = th.textSec;
    ctx.font = `500 10px ${UI_SANS}`;
    ctx.textAlign = 'center';
    for (let m = 0.5; m <= 4.5; m += 1.0) {
      ctx.fillText(m.toFixed(1), toX(m), pad.t + ph + 14);
    }
    ctx.textAlign = 'right';
    for (let hb = 0; hb <= 6; hb += 1) {
      ctx.fillText(`${hb}`, pad.l - 7, toY(hb) + 3.5);
    }
    ctx.textAlign = 'left';

    drawMathText(ctx, "Thomas+03 [MgFe]' (Å)", pad.l + pw * 0.30, h - 8, {
      color: th.text,
      font: `600 11.5px ${UI_SANS}`,
    });
    ctx.save();
    ctx.translate(15, pad.t + ph * 0.62);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Lick Hβ (Å)', 0, 0, {
      color: th.text,
      font: `600 11.5px ${UI_SANS}`,
    });
    ctx.restore();
  }

  private drawRadialGradientsCanvas(): void {
    const setup = setupHiDpiCanvas(this.radialCanvas);
    const d = this.data;
    if (!setup || !d || d.radial_bins.length === 0) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 54, r: 52, t: 22, b: 42 };
    const pw = Math.max(80, w - pad.l - pad.r);
    const ph = Math.max(80, h - pad.t - pad.b);

    const xMin = 0.0;
    const xMax = Math.max(2.2, ...d.radial_bins.map((b) => b.r_over_re * 1.05));
    const ageMax = Math.max(2.0, ...d.radial_bins.map((b) => Math.max(b.mass_weighted_age_gyr, b.light_weighted_age_gyr) * 1.15));
    const fehMin = -1.6;
    const fehMax = 0.5;

    const toX = (r: number) => pad.l + ((r - xMin) / (xMax - xMin)) * pw;
    const toYAge = (a: number) => pad.t + (1 - a / ageMax) * ph;
    const toYFeh = (z: number) => pad.t + (1 - (z - fehMin) / (fehMax - fehMin)) * ph;

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (let r = 0.5; r <= xMax; r += 0.5) {
      const gx = toX(r);
      ctx.beginPath();
      ctx.moveTo(gx, pad.t);
      ctx.lineTo(gx, pad.t + ph);
      ctx.stroke();
    }
    for (let i = 0; i <= 4; i++) {
      const gy = pad.t + (ph * i) / 4;
      ctx.beginPath();
      ctx.moveTo(pad.l, gy);
      ctx.lineTo(pad.l + pw, gy);
      ctx.stroke();
    }

    const drawSeries = (
      getY: (b: SpsRadialBin) => number,
      color: string,
      dash: number[] = [],
    ) => {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.1;
      ctx.setLineDash(dash);
      ctx.beginPath();
      d.radial_bins.forEach((b, i) => {
        const px = toX(b.r_over_re);
        const py = getY(b);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = color;
      for (const b of d.radial_bins) {
        ctx.beginPath();
        ctx.arc(toX(b.r_over_re), getY(b), 3.1, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    };

    drawSeries((b) => toYAge(b.mass_weighted_age_gyr), th.accent, [5, 3]);
    drawSeries((b) => toYAge(b.light_weighted_age_gyr), th.cyan);
    drawSeries((b) => toYFeh(b.fe_h), th.emerald);

    // Axes frame
    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    // Tick labels
    ctx.fillStyle = th.textSec;
    ctx.font = `500 10px ${UI_SANS}`;
    ctx.textAlign = 'center';
    for (let r = 0; r <= xMax + 0.01; r += 0.5) {
      ctx.fillText(r.toFixed(1), toX(r), pad.t + ph + 14);
    }
    ctx.textAlign = 'right';
    for (let i = 0; i <= 4; i++) {
      const aVal = ageMax * (1 - i / 4);
      ctx.fillStyle = th.cyan;
      ctx.fillText(aVal.toFixed(1), pad.l - 7, pad.t + (ph * i) / 4 + 3.5);
    }
    ctx.textAlign = 'left';
    for (let i = 0; i <= 4; i++) {
      const zVal = fehMax - ((fehMax - fehMin) * i) / 4;
      ctx.fillStyle = th.emerald;
      ctx.fillText(fmtSigned(zVal, 1), pad.l + pw + 6, pad.t + (ph * i) / 4 + 3.5);
    }

    drawMathText(ctx, 'Normalized Radius R / R_e', pad.l + pw * 0.34, h - 8, {
      color: th.text,
      font: `600 11.5px ${UI_SANS}`,
    });
    ctx.save();
    ctx.translate(14, pad.t + ph * 0.65);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Stellar Age (Gyr)', 0, 0, {
      color: th.cyan,
      font: `600 11px ${UI_SANS}`,
    });
    ctx.restore();
    ctx.save();
    ctx.translate(w - 10, pad.t + ph * 0.64);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, '[Fe/H] (dex)', 0, 0, {
      color: th.emerald,
      font: `600 11px ${UI_SANS}`,
    });
    ctx.restore();

    // Legend
    const lx = pad.l + 8;
    const ly = pad.t + 8;
    ctx.fillStyle = th.isLight ? 'rgba(255,255,255,0.92)' : 'rgba(13,16,23,0.88)';
    ctx.fillRect(lx, ly, 166, 54);
    ctx.strokeStyle = th.border;
    ctx.strokeRect(lx, ly, 166, 54);
    ctx.font = `500 10px ${UI_SANS}`;
    ctx.fillStyle = th.cyan;
    ctx.fillText('— Light-Weighted Age', lx + 7, ly + 15);
    ctx.fillStyle = th.accent;
    ctx.fillText('-- Mass-Weighted Age', lx + 7, ly + 31);
    ctx.fillStyle = th.emerald;
    ctx.fillText('— [Fe/H] (right axis)', lx + 7, ly + 47);
  }

  private drawSfhCanvas(): void {
    const setup = setupHiDpiCanvas(this.sfhCanvas);
    const d = this.data;
    if (!setup || !d || d.sfh_bins.length === 0) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 54, r: 46, t: 22, b: 42 };
    const pw = Math.max(80, w - pad.l - pad.r);
    const ph = Math.max(80, h - pad.t - pad.b);

    const tMax = 13.5;
    const maxSfr = Math.max(0.2, ...d.sfh_bins.map((b) => b.sfr_msun_yr)) * 1.18;

    const toX = (t: number) => pad.l + (t / tMax) * pw;
    const toYSfr = (s: number) => pad.t + (1 - s / maxSfr) * ph;
    const toYCum = (c: number) => pad.t + (1 - c) * ph;

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (let t = 2; t <= 12; t += 2) {
      const gx = toX(t);
      ctx.beginPath();
      ctx.moveTo(gx, pad.t);
      ctx.lineTo(gx, pad.t + ph);
      ctx.stroke();
    }
    for (let i = 0; i <= 4; i++) {
      const gy = pad.t + (ph * i) / 4;
      ctx.beginPath();
      ctx.moveTo(pad.l, gy);
      ctx.lineTo(pad.l + pw, gy);
      ctx.stroke();
    }

    // SFR bars
    for (const bin of d.sfh_bins) {
      const x0 = toX(Math.max(0, bin.lookback_gyr - 0.5 * bin.dt_gyr));
      const x1 = toX(Math.min(tMax, bin.lookback_gyr + 0.5 * bin.dt_gyr));
      const y0 = toYSfr(bin.sfr_msun_yr);
      const bh = pad.t + ph - y0;
      ctx.fillStyle = th.isLight ? 'rgba(3, 105, 161, 0.30)' : 'rgba(56, 189, 248, 0.32)';
      ctx.strokeStyle = th.cyan;
      ctx.lineWidth = 1.2;
      ctx.fillRect(x0 + 1, y0, Math.max(2, x1 - x0 - 2), bh);
      ctx.strokeRect(x0 + 1, y0, Math.max(2, x1 - x0 - 2), bh);
    }

    // Cumulative mass assembly fraction curve
    ctx.strokeStyle = th.orange;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    d.sfh_bins.forEach((b, i) => {
      const px = toX(b.lookback_gyr);
      const py = toYCum(b.cumulative_mass_frac);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();

    // t50 & t90 vertical guides
    const drawEpochLine = (tGyr: number, label: string, color: string) => {
      const lx = toX(tGyr);
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.3;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(lx, pad.t);
      ctx.lineTo(lx, pad.t + ph);
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = color;
      ctx.font = `600 10px ${UI_SANS}`;
      ctx.fillText(label, Math.min(pad.l + pw - 42, lx + 4), pad.t + 14);
    };
    drawEpochLine(d.t50_gyr, `t50=${d.t50_gyr.toFixed(1)}`, th.accent);
    drawEpochLine(d.t90_gyr, `t90=${d.t90_gyr.toFixed(1)}`, th.rose);

    // Frame & labels
    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    ctx.fillStyle = th.textSec;
    ctx.font = `500 10px ${UI_SANS}`;
    ctx.textAlign = 'center';
    for (let t = 0; t <= 12; t += 2) {
      ctx.fillText(`${t}`, toX(t), pad.t + ph + 14);
    }
    ctx.textAlign = 'right';
    for (let i = 0; i <= 4; i++) {
      const sv = maxSfr * (1 - i / 4);
      ctx.fillStyle = th.cyan;
      ctx.fillText(sv >= 10 ? sv.toFixed(0) : sv.toFixed(1), pad.l - 7, pad.t + (ph * i) / 4 + 3.5);
    }
    ctx.textAlign = 'left';
    for (let i = 0; i <= 4; i++) {
      const cv = 1 - i / 4;
      ctx.fillStyle = th.orange;
      ctx.fillText(`${Math.round(cv * 100)}%`, pad.l + pw + 6, pad.t + (ph * i) / 4 + 3.5);
    }

    drawMathText(ctx, 'Lookback Time t_{lookback} (Gyr)', pad.l + pw * 0.28, h - 8, {
      color: th.text,
      font: `600 11.5px ${UI_SANS}`,
    });
    ctx.save();
    ctx.translate(14, pad.t + ph * 0.68);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'SFR (M_⊙ yr^{-1})', 0, 0, {
      color: th.cyan,
      font: `600 11px ${UI_SANS}`,
    });
    ctx.restore();
    ctx.save();
    ctx.translate(w - 9, pad.t + ph * 0.66);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Cumulative M_★', 0, 0, {
      color: th.orange,
      font: `600 11px ${UI_SANS}`,
    });
    ctx.restore();
  }

  destroy(): void {
    this.close({ silent: true });
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this._unsubStore?.();
    this._unsubStore = null;
    this.el.remove();
  }
}
