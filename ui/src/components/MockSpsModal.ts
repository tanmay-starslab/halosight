import '../styles/mock-sps-modal.css';
import { API_BASE } from '../api/client';
import { setLabRefusal } from '../lib/labRefusal';
import { store } from '../state/store';
import { uisfx } from '../utils/uisfx';
import { drawMathText, escapeHtml, formatMathHtml } from '../utils/mathFormat';
import { safeFixed } from '../utils/safeFormat';
import { iconSvg } from './IconSprite';

import { bindBackdropClickGuard } from '../lib/modalOverlayGuard';
import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { setupHiDpiCanvas } from '../utils/canvasHiDpi';
import { downloadTextFile } from '../lib/exportUtils';
import { UI_SANS } from '../utils/typography';
import { getPlotTheme } from '../utils/plotTheme';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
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
  /** Absent, like every age of the reply, when the file records no star ages. */
  mass_weighted_age_gyr?: number;
  light_weighted_age_gyr?: number;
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

/** The server draws these stars from a random generator; its own labels name FIRE-2, TNG50 and JWST. */
const SPS_EXAMPLES: Record<string, string> = {
  fire2_spiral: 'Computed example: spiral disk',
  tng50_elliptical: 'Computed example: elliptical',
  jwst_highz_clumpy: 'Computed example: clumpy disk',
  post_starburst_ea: 'Computed example: post-starburst',
};

const exampleNote = (label: string): string => `${label}, not simulation or telescope data`;

/** A server export with the example named as such in the file name and the text. */
export function nameSpsExampleExport(
  presetId: string,
  format: 'csv' | 'latex' | 'bibtex',
  filename: string,
  content: string,
): { filename: string; content: string } {
  const label = SPS_EXAMPLES[presetId];
  if (!label) return { filename, content };
  const note = exampleNote(label);
  const named = filename.replace(new RegExp(`${presetId}|active`), label.toLowerCase().replace(/\W+/g, '_'));
  if (format === 'csv') return { filename: named, content: `# ${note}\n${content}` };
  const text = content.replace(/(\\tablecomments\{)Model: .*?(, \$z=)/, (_m, a: string, b: string) => a + note + b);
  return { filename: named, content: format === 'latex' ? `% ${note}\n${text}` : content };
}

interface MockSpsResult {
  preset_id: string;
  preset_label: string;
  /** The server's sentence when the file records no star ages. */
  star_ages_note?: string;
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
  /** Absent, like every age of the reply, when the file records no star ages. */
  mass_weighted_age_gyr?: number;
  light_weighted_age_gyr?: number;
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

const VALID_TABS: ReadonlySet<MockSpsTabId> = new Set([
  'imaging',
  'spectrum',
  'kauffmann',
  'gradients',
]);
const VALID_PRESETS: ReadonlySet<SpsPresetId> = new Set([
  'fire2_spiral',
  'tng50_elliptical',
  'jwst_highz_clumpy',
  'post_starburst_ea',
  'active',
]);
const VALID_TELESCOPES: ReadonlySet<SpsTelescopeId> = new Set([
  'jwst_nircam',
  'hst_wfc3',
  'rubin_lsst',
  'roman_wfi',
]);
const MAX_IMAGE_SIZE = 4096;
const MAX_ERROR_LEN = 200;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function isSafeImageSize(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= MAX_IMAGE_SIZE;
}

function clampFinite(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function clampByte(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(255, Math.round(value)));
}

function isAbortError(err: unknown): boolean {
  return Boolean(err) && typeof err === 'object' && (err as { name?: unknown }).name === 'AbortError';
}

function fmtErrorMessage(err: unknown): string {
  let raw = '';
  if (err instanceof Error) {
    raw = err.message;
  } else if (typeof err === 'string') {
    raw = err;
  } else if (err && typeof err === 'object' && typeof (err as { message?: unknown }).message === 'string') {
    raw = (err as { message: string }).message;
  } else {
    raw = String(err ?? 'Unknown error');
  }
  const clean = raw.replace(/[\r\n\t]+/g, ' ').trim();
  if (!clean) return 'Unknown error';
  return clean.length > MAX_ERROR_LEN ? `${clean.slice(0, MAX_ERROR_LEN)}...` : clean;
}

function fmtAge(gyr: number | undefined): string {
  if (typeof gyr !== 'number' || !Number.isFinite(gyr) || gyr < 0) return '--';
  if (gyr < 0.1) return `${(gyr * 1000).toFixed(0)} Myr`;
  return `${gyr.toFixed(2)} Gyr`;
}

function fmtSigned(v: number, digits = 2): string {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '--';
  const normalized = Math.abs(v) < 1e-12 ? 0 : v;
  return `${normalized >= 0 ? '+' : ''}${normalized.toFixed(digits)}`;
}

export class MockSpsModal {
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
  private _unsubStore: (() => void) | null = null;
  private _roTargetEl: Element | null = null;
  private _unbindBackdropClick: (() => void) | null = null;
  private _eventCleanups: Array<() => void> = [];
  private destroyed = false;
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
  private benchmarksReqSeq = 0;
  private mockAbortCtrl: AbortController | null = null;
  private sspAbortCtrl: AbortController | null = null;
  private benchmarksAbortCtrl: AbortController | null = null;
  private exportAbortCtrl: AbortController | null = null;
  private redrawRafId: number | null = null;
  private spectrumRafId: number | null = null;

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

  private cancelRedrawRaf(): void {
    const cancel = typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame : null;
    if (this.redrawRafId != null) {
      cancel?.(this.redrawRafId);
      this.redrawRafId = null;
    }
    if (this.spectrumRafId != null) {
      cancel?.(this.spectrumRafId);
      this.spectrumRafId = null;
    }
  }

  private scheduleRedraw(): void {
    if (this.destroyed || !this.openFlag) return;
    if (typeof requestAnimationFrame !== 'function') {
      this.redrawActiveTab();
      return;
    }
    if (this.redrawRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.redrawRafId);
    }
    this.redrawRafId = requestAnimationFrame(() => {
      this.redrawRafId = null;
      if (this.destroyed || !this.openFlag) return;
      this.redrawActiveTab();
    });
  }

  private scheduleSpectrumRedraw(): void {
    if (this.destroyed || !this.openFlag || this.activeTab !== 'spectrum') return;
    if (typeof requestAnimationFrame !== 'function') {
      this.drawSpectrumCanvas();
      return;
    }
    if (this.spectrumRafId != null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.spectrumRafId);
    }
    this.spectrumRafId = requestAnimationFrame(() => {
      this.spectrumRafId = null;
      if (this.destroyed || !this.openFlag || this.activeTab !== 'spectrum') return;
      this.drawSpectrumCanvas();
    });
  }

  private clearFetchTimers(): void {
    const clear =
      typeof window !== 'undefined' && typeof window.clearTimeout === 'function'
        ? window.clearTimeout.bind(window)
        : clearTimeout;
    if (this.fetchTimer !== null) {
      clear(this.fetchTimer);
      this.fetchTimer = null;
      this.pendingMockRefresh = true;
    }
    if (this.sspTimer !== null) {
      clear(this.sspTimer);
      this.sspTimer = null;
      this.pendingSspRefresh = true;
    }
  }

  open(tab?: MockSpsTabId): void {
    if (this.destroyed) return;
    if (this.resizeObserver && this._roTargetEl) this.resizeObserver.observe(this._roTargetEl);
    (this._focusTrap ??= new ModalFocusTrap(this.el, { onEscape: () => this.close() })).activate();
    if (tab && VALID_TABS.has(tab)) this.activeTab = tab;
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
      this.scheduleRedraw();
    }
    this._bindRovingTablists();
  }

  close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    this.cancelRedrawRaf();
    if (this.mockAbortCtrl) {
      this.mockAbortCtrl.abort();
      this.mockAbortCtrl = null;
      this.pendingMockRefresh = true;
    }
    this.reqSeq++;
    if (this.sspAbortCtrl) {
      this.sspAbortCtrl.abort();
      this.sspAbortCtrl = null;
      this.pendingSspRefresh = true;
    }
    this.sspReqSeq++;
    if (this.benchmarksAbortCtrl) {
      this.benchmarksAbortCtrl.abort();
      this.benchmarksAbortCtrl = null;
    }
    this.benchmarksReqSeq++;
    if (this.exportAbortCtrl) {
      this.exportAbortCtrl.abort();
      this.exportAbortCtrl = null;
    }
    this.clearFetchTimers();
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
      <div class="sps-card" role="dialog" aria-modal="true" aria-labelledby="sps-modal-title" tabindex="-1">
        <header class="sps-header">
          <div class="sps-header-left">
            <span class="sps-header-icon" aria-hidden="true">${iconSvg('jwst-prism', 14)}</span>
            <h2 id="sps-modal-title" class="sps-title">${formatMathHtml('SPS, Lick Indices & Mock JWST / HST / Rubin / Roman')}</h2>
            <span class="sps-status mono" data-slot="status" role="status" aria-live="polite">Ready</span>
          </div>
          <div class="sps-header-controls">
            <label class="sps-select-wrap" data-tip-title="Galaxy Model / Snapshot" data-tip="Computed example galaxies, not simulation output, or the PartType4 star particles of the active snapshot.">
              <span class="sps-ctrl-label">Galaxy</span>
              <select class="sps-select" data-slot="preset-select" aria-label="Galaxy Preset">
                <option value="fire2_spiral">${SPS_EXAMPLES.fire2_spiral}</option>
                <option value="tng50_elliptical">${SPS_EXAMPLES.tng50_elliptical}</option>
                <option value="jwst_highz_clumpy">${SPS_EXAMPLES.jwst_highz_clumpy}</option>
                <option value="post_starburst_ea">${SPS_EXAMPLES.post_starburst_ea}</option>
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
            <button type="button" class="sps-close-btn" data-action="close" aria-label="Close Mock SPS">
              ${iconSvg('close', 14)}
            </button>
          </div>
        </header>

        <nav class="sps-tabs" role="tablist" aria-label="SPS and Mock Imaging Views">
          <button type="button" id="sps-tab-imaging" aria-controls="sps-panel-imaging" class="sps-tab-btn active" role="tab" tabindex="0" aria-selected="true" data-tab="imaging">
            ${formatMathHtml('1. Mock RGB Image (JWST / HST / Rubin / Roman)')}
          </button>
          <button type="button" id="sps-tab-spectrum" aria-controls="sps-panel-spectrum" class="sps-tab-btn" role="tab" tabindex="-1" aria-selected="false" data-tab="spectrum">
            ${formatMathHtml('2. Optical SSP Spectrum & Lick Bandpasses')}
          </button>
          <button type="button" id="sps-tab-kauffmann" aria-controls="sps-panel-kauffmann" class="sps-tab-btn" role="tab" tabindex="-1" aria-selected="false" data-tab="kauffmann">
            ${formatMathHtml('3. $D_n(4000)$–$\\mathrm{H}\\delta_A$ Plane (MaNGA / CALIFA)')}
          </button>
          <button type="button" id="sps-tab-gradients" aria-controls="sps-panel-gradients" class="sps-tab-btn" role="tab" tabindex="-1" aria-selected="false" data-tab="gradients">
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
              <div class="sps-physics-line">Lupton+04 Asinh RGB, Flux-Conserving PSF</div>
            </div>
          </aside>

          <main class="sps-main">
            <div class="sps-kpi-strip" data-slot="kpi-strip" role="region" aria-label="SPS Summary Metrics"></div>

            <!-- Tab 1: Mock Telescope RGB Imaging -->
            <section id="sps-panel-imaging" role="tabpanel" aria-labelledby="sps-tab-imaging" aria-hidden="false" class="sps-panel active" data-panel="imaging">
              <div class="sps-dual-img-grid">
                <div class="sps-canvas-card">
                  <div class="sps-card-head">
                    <span class="sps-card-title">Intrinsic Unconvolved RGB (Dust-Free)</span>
                    <span class="sps-card-meta mono" data-slot="intr-badge">Lupton+04 Asinh</span>
                  </div>
                  <div class="sps-canvas-wrap sps-canvas-square">
                    <canvas role="img" data-canvas="intrinsic" aria-label="Mock Sps intrinsic plot"></canvas>
                  </div>
                </div>
                <div class="sps-canvas-card">
                  <div class="sps-card-head">
                    <span class="sps-card-title">Mock Telescope RGB (Dust + PSF + Noise)</span>
                    <span class="sps-card-meta mono" data-slot="obs-badge">PSF + Noise</span>
                  </div>
                  <div class="sps-canvas-wrap sps-canvas-square">
                    <canvas role="img" data-canvas="observed" aria-label="Mock Sps observed plot"></canvas>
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
                        <th scope="col">Filter Band</th>
                        <th scope="col">${formatMathHtml('$\\lambda_{\\rm eff}$ ($\\mu$m)')}</th>
                        <th scope="col">Intrinsic (AB)</th>
                        <th scope="col">With Dust (AB)</th>
                        <th scope="col">${formatMathHtml('Dust $\\Delta m$ (mag)')}</th>
                        <th scope="col">Notes</th>
                      </tr>
                    </thead>
                    <tbody data-slot="phot-table-body"></tbody>
                  </table>
                </div>
              </div>
            </section>

            <!-- Tab 2: Optical SSP Spectrum & Lick Indices -->
            <section id="sps-panel-spectrum" role="tabpanel" aria-labelledby="sps-tab-spectrum" aria-hidden="true" hidden class="sps-panel" data-panel="spectrum">
              <div class="sps-canvas-card sps-canvas-tall">
                <div class="sps-card-head">
                  <span class="sps-card-title">${formatMathHtml('Rest-Frame Optical/NIR Spectrum ($3200\\text{–}9600\\,\\text{Å}$) & Lick Bandpasses')}</span>
                  <span class="sps-card-meta mono" data-slot="spec-badge">Balogh+99, Worthey+97</span>
                </div>
                <div class="sps-canvas-wrap">
                  <canvas role="img" data-canvas="spectrum" aria-label="Mock Sps spectrum plot"></canvas>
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
                        <th scope="col">Index</th>
                        <th scope="col">Passband (Å)</th>
                        <th scope="col">Galaxy (With Dust)</th>
                        <th scope="col">Galaxy (Intrinsic)</th>
                        <th scope="col">Single-SSP Comp.</th>
                        <th scope="col">Diagnostic Role</th>
                      </tr>
                    </thead>
                    <tbody data-slot="lick-table-body"></tbody>
                  </table>
                </div>
              </div>
            </section>

            <!-- Tab 3: Kauffmann+03 Dn(4000)-Hdelta_A Plane -->
            <section id="sps-panel-kauffmann" role="tabpanel" aria-labelledby="sps-tab-kauffmann" aria-hidden="true" hidden class="sps-panel" data-panel="kauffmann">
              <div class="sps-dual-grid">
                <div class="sps-canvas-card sps-canvas-tall">
                  <div class="sps-card-head">
                    <span class="sps-card-title">${formatMathHtml('Kauffmann+03 $D_n(4000)$–$\\mathrm{H}\\delta_A$ Star-Formation Plane')}</span>
                    <span class="sps-card-meta mono">SDSS / MaNGA / CALIFA</span>
                  </div>
                  <div class="sps-canvas-wrap">
                    <canvas role="img" data-canvas="kauffmann" aria-label="Mock Sps kauffmann plot"></canvas>
                  </div>
                </div>
                <div class="sps-canvas-card sps-canvas-tall">
                  <div class="sps-card-head">
                    <span class="sps-card-title">${formatMathHtml('Thomas+03 $[\\mathrm{MgFe}]\'$ vs $\\mathrm{H}\\beta$ Age–Metallicity Plane')}</span>
                    <span class="sps-card-meta mono">Spaxels by R/Re</span>
                  </div>
                  <div class="sps-canvas-wrap">
                    <canvas role="img" data-canvas="mgfe" aria-label="Mock Sps mgfe plot"></canvas>
                  </div>
                </div>
              </div>
            </section>

            <!-- Tab 4: Radial Age, [Fe/H] & SFH Reconstruction -->
            <section id="sps-panel-gradients" role="tabpanel" aria-labelledby="sps-tab-gradients" aria-hidden="true" hidden class="sps-panel" data-panel="gradients">
              <div class="sps-dual-grid">
                <div class="sps-canvas-card sps-canvas-tall">
                  <div class="sps-card-head">
                    <span class="sps-card-title">${formatMathHtml('Radial Profiles: Age, $[\\mathrm{Fe}/\\mathrm{H}]$ & $D_n(4000)$ vs $R/R_e$')}</span>
                    <span class="sps-card-meta mono" data-slot="grad-badge">MaNGA / CALIFA</span>
                  </div>
                  <div class="sps-canvas-wrap">
                    <canvas role="img" data-canvas="radial" aria-label="Mock Sps radial profile plot"></canvas>
                  </div>
                </div>
                <div class="sps-canvas-card sps-canvas-tall">
                  <div class="sps-card-head">
                    <span class="sps-card-title">${formatMathHtml('Reconstructed Non-Parametric SFH & Cumulative $M_\\star(<t)$')}</span>
                    <span class="sps-card-meta mono" data-slot="sfh-badge">t50 / t90</span>
                  </div>
                  <div class="sps-canvas-wrap">
                    <canvas role="img" data-canvas="sfh" aria-label="Mock Sps star formation history plot"></canvas>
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
                        <th scope="col">Survey</th>
                        <th scope="col">Galaxy Population</th>
                        <th scope="col">${formatMathHtml('$\\nabla \\log(\\mathrm{Age})$ / $R_e$')}</th>
                        <th scope="col">${formatMathHtml('$\\nabla [\\mathrm{Fe}/\\mathrm{H}]$ / $R_e$')}</th>
                        <th scope="col">${formatMathHtml('$D_n(4000)$ ($0 \\to 1 R_e$)')}</th>
                        <th scope="col">Reference</th>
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
    const listen = (target: EventTarget | null, type: string, handler: EventListener) => {
      if (!target) return;
      target.addEventListener(type, handler);
      this._eventCleanups.push(() => target.removeEventListener(type, handler));
    };

    this._unbindBackdropClick = bindBackdropClickGuard(this.el, () => this.close());
    listen(this.el.querySelector('[data-action="close"]'), 'click', () => this.close());

    this.el.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      listen(btn, 'click', () => {
        const next = btn.dataset.tab as MockSpsTabId;
        if (!next || !VALID_TABS.has(next) || next === this.activeTab) return;
        this.activeTab = next;
        uisfx.play('select');
        this.syncTabButtons();
        this.scheduleRedraw();
      });
    });

    listen(this.presetSelect, 'change', () => {
      const next = this.presetSelect.value as SpsPresetId;
      if (!VALID_PRESETS.has(next)) return;
      this.preset = next;
      const d = Object.prototype.hasOwnProperty.call(PRESET_DEFAULTS, this.preset)
        ? PRESET_DEFAULTS[this.preset]
        : null;
      if (d) {
        this.redshift = d.z;
        this.telescope = d.telescope;
        this.tauVIsm = d.tauIsm;
        this.tauVBc = d.tauBc;
        const td = Object.prototype.hasOwnProperty.call(TELESCOPE_DEFAULTS, this.telescope)
          ? TELESCOPE_DEFAULTS[this.telescope]
          : null;
        if (td) {
          this.exposureS = td.exposureS;
          this.muLim = td.muLim;
        }
        this.syncControls();
      }
      uisfx.play('select');
      void this.refreshMockImage();
    });

    listen(this.telescopeSelect, 'change', () => {
      const next = this.telescopeSelect.value as SpsTelescopeId;
      if (!VALID_TELESCOPES.has(next)) return;
      this.telescope = next;
      const td = Object.prototype.hasOwnProperty.call(TELESCOPE_DEFAULTS, this.telescope)
        ? TELESCOPE_DEFAULTS[this.telescope]
        : null;
      if (td) {
        this.exposureS = td.exposureS;
        this.muLim = td.muLim;
        this.syncControls();
      }
      uisfx.play('select');
      void this.refreshMockImage();
    });

    const bindSlider = (
      key: string,
      min: number,
      max: number,
      onChange: (v: number) => void,
      isSsp = false,
    ) => {
      const input = this.el.querySelector<HTMLInputElement>(`[data-slider="${key}"]`);
      if (!input) return;
      listen(input, 'input', () => {
        const raw = parseFloat(input.value);
        if (!Number.isFinite(raw)) return;
        const val = Math.max(min, Math.min(max, raw));
        if (String(val) !== input.value && (raw < min || raw > max)) {
          input.value = String(val);
        }
        onChange(val);
        this.syncSliderReadouts();
        if (isSsp) {
          this.scheduleSspFetch();
        } else {
          this.scheduleMockFetch();
        }
      });
    };

    bindSlider('z', 0.01, 4.5, (v) => (this.redshift = v));
    bindSlider('tau-ism', 0.0, 2.5, (v) => (this.tauVIsm = v));
    bindSlider('tau-bc', 0.0, 3.5, (v) => (this.tauVBc = v));
    bindSlider('exp', 60, 14400, (v) => (this.exposureS = v));
    bindSlider('mulim', 24.0, 31.0, (v) => (this.muLim = v));
    bindSlider(
      'ssp-age',
      -2.7,
      1.12,
      (v) => (this.sspAgeGyr = clampFinite(Math.pow(10, v), 0.001, 13.8, 0.45)),
      true,
    );
    bindSlider('ssp-feh', -2.0, 0.4, (v) => (this.sspFeH = v), true);

    const bindToggle = (key: string, onChange: (checked: boolean) => void, refetch: boolean) => {
      const input = this.el.querySelector<HTMLInputElement>(`[data-toggle="${key}"]`);
      if (!input) return;
      listen(input, 'change', () => {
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

    listen(this.el.querySelector('[data-action="export-csv"]'), 'click', () => {
      void this.exportData('csv');
    });
    listen(this.el.querySelector('[data-action="export-latex"]'), 'click', () => {
      void this.exportData('latex');
    });
    listen(this.el.querySelector('[data-action="export-bibtex"]'), 'click', () => {
      void this.exportData('bibtex');
    });

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        if (!this.destroyed && this.openFlag) this.redrawActiveTab();
      });
      const mainEl = this.el.querySelector('.sps-main');
      if (mainEl) this._roTargetEl = mainEl;
    }
  }

  private syncControls(): void {
    if (this.presetSelect) this.presetSelect.value = this.preset;
    if (this.telescopeSelect) this.telescopeSelect.value = this.telescope;
    const setSlider = (k: string, v: number) => {
      const el = this.el.querySelector<HTMLInputElement>(`[data-slider="${k}"]`);
      if (el && Number.isFinite(v)) el.value = String(v);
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
    setText('z', safeFixed(this.redshift, 2, '--'));
    setText('tau-ism', safeFixed(this.tauVIsm, 2, '--'));
    setText('tau-bc', safeFixed(this.tauVBc, 2, '--'));
    setText('exp', Number.isFinite(this.exposureS) ? `${Math.round(this.exposureS)} s` : '--');
    setText('mulim', Number.isFinite(this.muLim) ? `${this.muLim.toFixed(1)} mag/arcsec²` : '--');
    setText('ssp-age', fmtAge(this.sspAgeGyr));
    setText('ssp-feh', Number.isFinite(this.sspFeH) ? `${fmtSigned(this.sspFeH, 2)} dex` : '--');
  }

  private syncTabButtons(): void {
    syncRovingTablistState(
      Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-tab]')),
      (btn) => btn.dataset.tab === this.activeTab,
    );
    this.el.querySelectorAll<HTMLElement>('[data-panel]').forEach((panel) => {
      const isActive = panel.dataset.panel === this.activeTab;
      panel.classList.toggle('active', isActive);
      panel.setAttribute('aria-hidden', String(!isActive));
      panel.hidden = !isActive;
    });
  }

  private scheduleMockFetch(): void {
    if (this.destroyed) return;
    const set =
      typeof window !== 'undefined' && typeof window.setTimeout === 'function'
        ? window.setTimeout.bind(window)
        : setTimeout;
    const clear =
      typeof window !== 'undefined' && typeof window.clearTimeout === 'function'
        ? window.clearTimeout.bind(window)
        : clearTimeout;
    if (this.fetchTimer !== null) clear(this.fetchTimer);
    this.fetchTimer = set(() => {
      this.fetchTimer = null;
      if (this.destroyed || !this.openFlag) return;
      void this.refreshMockImage();
    }, 110) as unknown as number;
  }

  private scheduleSspFetch(): void {
    if (this.destroyed) return;
    const set =
      typeof window !== 'undefined' && typeof window.setTimeout === 'function'
        ? window.setTimeout.bind(window)
        : setTimeout;
    const clear =
      typeof window !== 'undefined' && typeof window.clearTimeout === 'function'
        ? window.clearTimeout.bind(window)
        : clearTimeout;
    if (this.sspTimer !== null) clear(this.sspTimer);
    this.sspTimer = set(() => {
      this.sspTimer = null;
      if (this.destroyed || !this.openFlag) return;
      void this.refreshSspComparator();
    }, 90) as unknown as number;
  }

  private currentMockPayload(): Record<string, unknown> {
    return {
      preset: VALID_PRESETS.has(this.preset) ? this.preset : 'fire2_spiral',
      telescope: VALID_TELESCOPES.has(this.telescope) ? this.telescope : 'jwst_nircam',
      redshift: clampFinite(this.redshift, 0.01, 4.5, 0.05),
      tau_v_ism: clampFinite(this.tauVIsm, 0.0, 2.5, 0.45),
      tau_v_bc: clampFinite(this.tauVBc, 0.0, 3.5, 0.9),
      exposure_s: clampFinite(this.exposureS, 60, 14400, 3600),
      mu_lim: clampFinite(this.muLim, 24.0, 31.0, 28.5),
      apply_psf: Boolean(this.applyPsf),
      apply_noise: Boolean(this.applyNoise),
      include_nebular: Boolean(this.includeNebular),
      image_size: 96,
      n_radial_bins: 10,
    };
  }

  private async refreshAll(fetchBenchmarks = false): Promise<void> {
    if (this.destroyed) return;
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
    if (this.destroyed) return;
    this.benchmarksAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.benchmarksAbortCtrl = ctrl;
    const seq = ++this.benchmarksReqSeq;
    const isCurrent = () => !this.destroyed && seq === this.benchmarksReqSeq && !ctrl.signal.aborted;
    try {
      const resp = await fetch(`${API_BASE}/api/sps/benchmarks`, { signal: ctrl.signal });
      if (!isCurrent() || !resp.ok) return;
      const payload = (await resp.json()) as unknown;
      if (!isCurrent() || !isPlainObject(payload)) return;
      this.benchmarks = payload as unknown as SpsBenchmarksBundle;
      this.renderSurveyTable();
      if (this.openFlag) this.redrawActiveTab();
    } catch {
      // Non-fatal; benchmarks retry on next open
    } finally {
      if (this.benchmarksAbortCtrl === ctrl) this.benchmarksAbortCtrl = null;
    }
  }

  private async refreshMockImage(): Promise<void> {
    if (this.destroyed) return;
    this.pendingMockRefresh = false;
    this.mockAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.mockAbortCtrl = ctrl;
    const seq = ++this.reqSeq;
    const isCurrent = () => !this.destroyed && seq === this.reqSeq && !ctrl.signal.aborted;
    if (this.statusEl) this.statusEl.textContent = 'Synthesizing SPS...';
    try {
      const resp = await fetch(`${API_BASE}/api/sps/mock-image`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(this.currentMockPayload()),
        signal: ctrl.signal,
      });
      if (!isCurrent()) return;
      if (!resp.ok) {
        const errBody = (await resp.json().catch(() => null)) as { error?: unknown } | null;
        if (!isCurrent()) return;
        const msg =
          isPlainObject(errBody) && typeof errBody.error === 'string' && errBody.error.trim()
            ? errBody.error
            : `HTTP ${resp.status}`;
        throw new Error(msg);
      }
      const raw = (await resp.json()) as unknown;
      if (!isCurrent()) return;
      if (!isPlainObject(raw)) {
        throw new Error('Invalid SPS response payload');
      }
      const result = raw as unknown as MockSpsResult;
      // An opened demo has no stars, and the server then draws the spiral example.
      if (result.preset_id === 'active' && result.used_active_snapshot === false) result.preset_id = 'fire2_spiral';
      result.preset_label = SPS_EXAMPLES[result.preset_id] ?? result.preset_label;
      this.data = result;
      setLabRefusal(this.el, '.sps-main', null);
      if (this.statusEl) {
        const telName = typeof result.telescope?.name === 'string' ? result.telescope.name : 'SPS';
        this.statusEl.textContent = `${telName}, ${safeFixed(result.elapsed_ms, 1, '--')} ms`;
      }
      this.renderKpis();
      this.renderPhotometryTable();
      this.renderLickTable();
      this.renderSurveyTable();
      this.scheduleRedraw();
    } catch (err) {
      if (!isCurrent() || isAbortError(err)) return;
      this.data = null;
      setLabRefusal(this.el, '.sps-main', fmtErrorMessage(err));
      if (this.statusEl) {
        this.statusEl.textContent = `Error: ${fmtErrorMessage(err)}`;
      }
    } finally {
      if (this.mockAbortCtrl === ctrl) this.mockAbortCtrl = null;
    }
  }

  private async refreshSspComparator(): Promise<void> {
    if (this.destroyed) return;
    this.pendingSspRefresh = false;
    this.sspAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.sspAbortCtrl = ctrl;
    const seq = ++this.sspReqSeq;
    const isCurrent = () => !this.destroyed && seq === this.sspReqSeq && !ctrl.signal.aborted;

    try {
      const resp = await fetch(`${API_BASE}/api/sps/indices`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          age_gyr: clampFinite(this.sspAgeGyr, 0.001, 13.8, 0.45),
          fe_h: clampFinite(this.sspFeH, -2.0, 0.4, -0.1),
          tau_v_ism: clampFinite(this.tauVIsm, 0.0, 2.5, 0.45),
          tau_v_bc: clampFinite(this.tauVBc, 0.0, 3.5, 0.9),
          include_nebular: Boolean(this.includeNebular),
          n_wave: 420,
        }),
        signal: ctrl.signal,
      });
      if (!isCurrent()) return;
      if (!resp.ok) {
        const errBody = (await resp.json().catch(() => null)) as { error?: unknown } | null;
        if (!isCurrent()) return;
        const msg =
          isPlainObject(errBody) && typeof errBody.error === 'string' && errBody.error.trim()
            ? errBody.error
            : `HTTP ${resp.status}`;
        throw new Error(msg);
      }
      const raw = (await resp.json()) as unknown;
      if (!isCurrent()) return;
      if (!isPlainObject(raw)) {
        throw new Error('Invalid SSP comparator payload');
      }
      this.sspData = raw as unknown as SpsIndicesResult;
      this.renderLickTable();
      if (this.openFlag && this.activeTab === 'spectrum') {
        if (typeof this.scheduleSpectrumRedraw === 'function') {
          this.scheduleSpectrumRedraw();
        } else if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(() => this.drawSpectrumCanvas());
        }
      }
    } catch (err) {
      if (!isCurrent() || isAbortError(err)) return;
      if (this.statusEl) {
        this.statusEl.textContent = `SSP comparator error: ${fmtErrorMessage(err)}`;
      }
    } finally {
      if (this.sspAbortCtrl === ctrl) this.sspAbortCtrl = null;
    }
  }

  private async exportData(format: 'csv' | 'latex' | 'bibtex'): Promise<void> {
    if (this.destroyed) return;
    this.exportAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.exportAbortCtrl = ctrl;
    const params = this.currentMockPayload();
    const shownId = this.data?.preset_id;
    try {
      const resp = await fetch(`${API_BASE}/api/sps/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ format, params }),
        signal: ctrl.signal,
      });
      if (this.destroyed || ctrl.signal.aborted) return;
      if (!resp.ok) {
        const errBody = (await resp.json().catch(() => null)) as { error?: unknown } | null;
        if (this.destroyed || ctrl.signal.aborted) return;
        const msg =
          isPlainObject(errBody) && typeof errBody.error === 'string' && errBody.error.trim()
            ? errBody.error
            : `HTTP ${resp.status}`;
        throw new Error(msg);
      }
      const payload = (await resp.json()) as unknown;
      if (this.destroyed || ctrl.signal.aborted) return;
      if (
        !isPlainObject(payload) ||
        typeof payload.filename !== 'string' ||
        typeof payload.content !== 'string'
      ) {
        throw new Error('Invalid export response payload');
      }
      const mime =
        format === 'csv' ? 'text/csv;charset=utf-8' : 'text/plain;charset=utf-8';
      const file = nameSpsExampleExport(String(params.preset === 'active' ? shownId : params.preset), format, payload.filename, payload.content);
      downloadTextFile(file.content, file.filename, mime);
      uisfx.play('select');
      this.opts.onNotify?.(`Exported ${file.filename}`, `Wave 56C Mock SPS (${format.toUpperCase()})`);
    } catch (err) {
      if (this.destroyed || ctrl.signal.aborted || isAbortError(err)) return;
      this.opts.onNotify?.('SPS Export Failed', fmtErrorMessage(err));
    } finally {
      if (this.exportAbortCtrl === ctrl) this.exportAbortCtrl = null;
    }
  }

  private renderKpis(): void {
    const d = this.data;
    if (!d || this.destroyed || !this.kpiStripEl) return;
    const bandNames = Array.isArray(d.photometry?.band_names) ? d.photometry.band_names : [];
    const abObs = Array.isArray(d.photometry?.ab_mag_observed) ? d.photometry.ab_mag_observed : [];
    const midBandName = String(bandNames[1] ?? bandNames[0] ?? 'Band');
    const midBandMag = abObs.length > 1 ? abObs[1] : abObs[0];
    const hasColorBands = bandNames.length >= 3;
    const colorDiff =
      hasColorBands && Number.isFinite(abObs[0]) && Number.isFinite(abObs[2])
        ? safeFixed(abObs[0] - abObs[2], 2)
        : '\u2014';
    const colorSub = hasColorBands
      ? `${escapeHtml(String(bandNames[0] ?? '\u2014'))}-${escapeHtml(String(bandNames[2] ?? '\u2014'))} = ${colorDiff}`
      : '\u2014';
    const peakSnr = d.photometry?.peak_snr;
    const peakSnrStr =
      typeof peakSnr === 'number' && Number.isFinite(peakSnr)
        ? peakSnr >= 100
          ? peakSnr.toFixed(0)
          : peakSnr.toFixed(1)
        : '\u2014';

    const example = SPS_EXAMPLES[d.preset_id];
    const note = d.star_ages_note ?? (example && exampleNote(example));
    const cards = [
      {
        label: formatMathHtml('$D_n(4000)$ / $\\mathrm{H}\\delta_A$'),
        value: `${safeFixed(d.indices_attenuated?.dn4000, 2)}, ${safeFixed(d.indices_attenuated?.hdelta_a, 1)} Å`,
        sub: escapeHtml(String(d.indices_attenuated?.spectral_class ?? '\u2014')),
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
        value: `${safeFixed(d.indices_attenuated?.mg_fe_prime, 2)}, ${safeFixed(d.indices_attenuated?.mg_b, 2)} Å`,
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
      .join('') + (note ? `<div class="sps-ages-note">${escapeHtml(note)}</div>` : '');

    const intrBadge = this.el.querySelector('[data-slot="intr-badge"]');
    const obsBadge = this.el.querySelector('[data-slot="obs-badge"]');
    const photMeta = this.el.querySelector('[data-slot="phot-meta"]');
    const lickClass = this.el.querySelector('[data-slot="lick-class"]');
    const gradBadge = this.el.querySelector('[data-slot="grad-badge"]');
    const sfhBadge = this.el.querySelector('[data-slot="sfh-badge"]');

    if (intrBadge) {
      const bandLabel = bandNames.length > 0 ? bandNames.map((b) => String(b ?? '\u2014')).join(' / ') : '\u2014';
      intrBadge.textContent = `${bandLabel}, ${safeFixed(d.photometry?.fov_kpc, 1)} kpc`;
    }
    if (obsBadge) {
      obsBadge.textContent = `PSF ${d.apply_psf ? `${safeFixed(d.photometry?.psf_fwhm_arcsec, 3)}"` : 'Off'}, z = ${safeFixed(d.redshift, 2)}`;
    }
    if (photMeta) {
      photMeta.textContent = `D_L = ${safeFixed(d.luminosity_distance_mpc, 1)} Mpc, ${safeFixed(d.kpc_per_arcsec, 2)} kpc/"`;
    }
    if (lickClass) {
      lickClass.textContent = String(d.indices_attenuated?.spectral_class ?? '\u2014');
    }
    if (gradBadge) {
      gradBadge.textContent = `d[Fe/H]/d(R/Re) = ${fmtSigned(d.grad_feh_per_re, 2)} dex`;
    }
    if (sfhBadge) {
      sfhBadge.textContent = `t50 = ${safeFixed(d.t50_gyr, 1)} Gyr, t90 = ${safeFixed(d.t90_gyr, 1)} Gyr`;
    }
  }

  private renderPhotometryTable(): void {
    const d = this.data;
    if (!d || this.destroyed || !this.photTableBodyEl) return;
    const channels = ['Blue RGB Channel', 'Green RGB Channel', 'Red RGB Channel'];
    const p = d.photometry;
    const bandNames = Array.isArray(p?.band_names) ? p.band_names : [];
    const nBands = Math.min(3, bandNames.length);
    const indices = Array.from({ length: nBands }, (_, i) => i);
    this.photTableBodyEl.innerHTML = indices
      .map((i) => {
        const dustVal = Array.isArray(p?.dust_attenuation_mag) ? p.dust_attenuation_mag[i] : undefined;
        const dustStr = typeof dustVal === 'number' && Number.isFinite(dustVal) ? `+${dustVal.toFixed(2)}` : '\u2014';
        return `
      <tr>
        <td class="mono"><strong>${escapeHtml(String(bandNames[i] ?? '\u2014'))}</strong></td>
        <td class="mono">${safeFixed(Array.isArray(p?.lambda_eff_um) ? p.lambda_eff_um[i] : undefined, 3)}</td>
        <td class="mono">${safeFixed(Array.isArray(p?.ab_mag_intrinsic) ? p.ab_mag_intrinsic[i] : undefined, 2)}</td>
        <td class="mono">${safeFixed(Array.isArray(p?.ab_mag_observed) ? p.ab_mag_observed[i] : undefined, 2)}</td>
        <td class="mono">${dustStr}</td>
        <td>${channels[i]}</td>
      </tr>`;
      })
      .join('');
  }

  private renderLickTable(): void {
    const d = this.data;
    if (!d || this.destroyed || !this.lickTableBodyEl) return;
    const obs = d.indices_attenuated;
    const intr = d.indices_intrinsic;
    const ssp = this.sspData?.indices_attenuated;
    const fmtAng = (v: unknown) =>
      typeof v === 'number' && Number.isFinite(v) ? `${v.toFixed(2)} Å` : '\u2014';
    const rows = [
      {
        name: formatMathHtml('$D_n(4000)$'),
        band: '3850–3950 / 4000–4100',
        vObs: safeFixed(obs?.dn4000, 3),
        vIntr: safeFixed(intr?.dn4000, 3),
        vSsp: ssp ? safeFixed(ssp.dn4000, 3) : '--',
        role: '4000 Å Balmer/metal break (mean stellar age)',
      },
      {
        name: formatMathHtml('$\\mathrm{H}\\delta_A$'),
        band: '4083.5–4122.3',
        vObs: fmtAng(obs?.hdelta_a),
        vIntr: fmtAng(intr?.hdelta_a),
        vSsp: ssp ? fmtAng(ssp.hdelta_a) : '--',
        role: 'A-star post-starburst burst indicator (0.1–1 Gyr)',
      },
      {
        name: formatMathHtml('$\\mathrm{H}\\beta$'),
        band: '4847.9–4876.6',
        vObs: fmtAng(obs?.hbeta),
        vIntr: fmtAng(intr?.hbeta),
        vSsp: ssp ? fmtAng(ssp.hbeta) : '--',
        role: 'Luminosity-weighted age (breaks age–Z degeneracy)',
      },
      {
        name: formatMathHtml('$\\mathrm{Mg}\\,b$'),
        band: '5160.1–5192.6',
        vObs: fmtAng(obs?.mg_b),
        vIntr: fmtAng(intr?.mg_b),
        vSsp: ssp ? fmtAng(ssp.mg_b) : '--',
        role: 'Alpha-element abundance & stellar metallicity',
      },
      {
        name: formatMathHtml('$\\langle\\mathrm{Fe}\\rangle$'),
        band: '5245.7–5285.7 / 5312–5352',
        vObs: fmtAng(obs?.fe_mean),
        vIntr: fmtAng(intr?.fe_mean),
        vSsp: ssp ? fmtAng(ssp.fe_mean) : '--',
        role: 'Mean Fe5270 + Fe5335 iron-peak absorption',
      },
      {
        name: formatMathHtml('$[\\mathrm{MgFe}]\'$'),
        band: 'Thomas+03 Composite',
        vObs: fmtAng(obs?.mg_fe_prime),
        vIntr: fmtAng(intr?.mg_fe_prime),
        vSsp: ssp ? fmtAng(ssp.mg_fe_prime) : '--',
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
    if (!b || this.destroyed || !this.surveyTableBodyEl) return;
    const rows: string[] = [];
    if (d) {
      const bins = Array.isArray(d.radial_bins) ? d.radial_bins : [];
      const dn0 = bins.length > 0 ? safeFixed(bins[0]?.dn4000, 2, '--') : '--';
      const dn1 =
        bins.length > 0 ? safeFixed(bins[Math.min(4, bins.length - 1)]?.dn4000, 2, '--') : '--';
      rows.push(`
        <tr class="sps-row-highlight">
          <td><strong>Active Model</strong></td>
          <td>${escapeHtml(String(d.preset_label ?? '\u2014'))}</td>
          <td class="mono">${fmtSigned(d.grad_log_age_per_re, 2)}</td>
          <td class="mono">${fmtSigned(d.grad_feh_per_re, 2)}</td>
          <td class="mono">${dn0} to ${dn1}</td>
          <td>Forward-Modeled SPS</td>
        </tr>`);
    }
    const gradients = Array.isArray(b.manga_califa_gradients) ? b.manga_califa_gradients : [];
    for (const s of gradients) {
      if (!s) continue;
      rows.push(`
        <tr>
          <td><strong>${escapeHtml(String(s.survey ?? '\u2014'))}</strong></td>
          <td>${escapeHtml(String(s.population ?? '\u2014'))}</td>
          <td class="mono">${fmtSigned(s.grad_log_age_per_re, 2)} ± ${safeFixed(s.grad_log_age_err, 2)}</td>
          <td class="mono">${fmtSigned(s.grad_feh_per_re, 2)} ± ${safeFixed(s.grad_feh_err, 2)}</td>
          <td class="mono">${safeFixed(s.dn4000_re0, 2)} to ${safeFixed(s.dn4000_re1, 2)}</td>
          <td>${escapeHtml(String(s.citation ?? '\u2014'))}</td>
        </tr>`);
    }
    this.surveyTableBodyEl.innerHTML = rows.join('');
  }

  private redrawActiveTab(): void {
    if (!this.data || this.destroyed) return;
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
    if (!canvas) return;
    const setup = setupHiDpiCanvas(canvas);
    const d = this.data;
    if (!setup || !d) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();

    ctx.fillStyle = '#05070c';
    ctx.fillRect(0, 0, w, h);

    const imgSize = d.image_size;
    if (!isSafeImageSize(imgSize) || !Array.isArray(rgb) || rgb.length < imgSize * imgSize * 3) return;

    // Offscreen ImageData -> crisp upscaled render inside square frame
    const off = document.createElement('canvas');
    off.width = imgSize;
    off.height = imgSize;
    const octx = off.getContext('2d');
    if (!octx) return;
    const imgData = octx.createImageData(imgSize, imgSize);
    for (let i = 0; i < imgSize * imgSize; i++) {
      imgData.data[4 * i] = clampByte(rgb[3 * i]);
      imgData.data[4 * i + 1] = clampByte(rgb[3 * i + 1]);
      imgData.data[4 * i + 2] = clampByte(rgb[3 * i + 2]);
      imgData.data[4 * i + 3] = 255;
    }
    octx.putImageData(imgData, 0, 0);

    const pad = 12;
    const side = Math.min(w - pad * 2, h - pad * 2);
    if (!Number.isFinite(side) || side <= 0) return;
    const ox = Math.floor((w - side) / 2);
    const oy = Math.floor((h - side) / 2);

    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(off, ox, oy, side, side);

    // Subtle crisp frame border
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.lineWidth = 1;
    ctx.strokeRect(ox + 0.5, oy + 0.5, side - 1, side - 1);

    const phot = d.photometry;
    const fovKpc = typeof phot?.fov_kpc === 'number' && Number.isFinite(phot.fov_kpc) && phot.fov_kpc > 0 ? phot.fov_kpc : null;
    const reKpc = typeof phot?.re_kpc === 'number' && Number.isFinite(phot.re_kpc) && phot.re_kpc >= 0 ? phot.re_kpc : null;

    // Half-light radius R_e dashed circle & PSF FWHM inset
    if (this.showReOverlay && fovKpc !== null && reKpc !== null) {
      const rePx = (reKpc / fovKpc) * side;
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
        `R_e = ${reKpc.toFixed(1)} kpc`,
        ox + side / 2 + Math.min(side * 0.36, rePx + 6),
        oy + side / 2 - Math.min(side * 0.36, rePx * 0.45),
        { color: '#fde047', font: `600 10.5px ${UI_SANS}` },
      );

      // PSF beam inset in bottom-left of Observed image
      if (isObserved && d.apply_psf && Number.isFinite(phot?.psf_fwhm_px) && Number.isFinite(phot?.psf_fwhm_arcsec)) {
        const psfRad = Math.max(
          2.5,
          Math.min(side * 0.14, 0.5 * (phot.psf_fwhm_px / imgSize) * side),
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
          `PSF ${phot.psf_fwhm_arcsec.toFixed(3)}"`,
          bx + psfRad + 6,
          by + 3.5,
        );
      }
    }

    // Top-left filter triad badge (B / G / R)
    const bands = Array.isArray(phot?.band_names) ? phot.band_names : [];
    const badgeX = ox + 10;
    const badgeY = oy + 10;
    ctx.fillStyle = 'rgba(8, 11, 18, 0.78)';
    ctx.fillRect(badgeX, badgeY, 176, 22);
    ctx.strokeStyle = 'rgba(255,255,255,0.18)';
    ctx.strokeRect(badgeX + 0.5, badgeY + 0.5, 175, 21);
    ctx.font = `600 10.5px ${UI_SANS}`;
    ctx.fillStyle = '#60a5fa';
    ctx.fillText(`B:${String(bands[0] ?? '--')}`, badgeX + 7, badgeY + 14.5);
    ctx.fillStyle = '#4ade80';
    ctx.fillText(`G:${String(bands[1] ?? '--')}`, badgeX + 64, badgeY + 14.5);
    ctx.fillStyle = '#f87171';
    ctx.fillText(`R:${String(bands[2] ?? '--')}`, badgeX + 121, badgeY + 14.5);

    const note = d.star_ages_note ?? SPS_EXAMPLES[d.preset_id];
    if (note) {
      ctx.fillStyle = '#f8fafc';
      ctx.fillText(note, badgeX, badgeY + 37, side - 20);
    }

    // Bottom-right astronomical scalebar (25% of FOV)
    if (fovKpc !== null) {
      const barFrac = 0.25;
      const barPx = side * barFrac;
      const barKpc = fovKpc * barFrac;
      const barArcsec =
        typeof phot?.fov_arcsec === 'number' && Number.isFinite(phot.fov_arcsec)
          ? phot.fov_arcsec * barFrac
          : null;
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
      const arcLabel = barArcsec !== null ? ` (${barArcsec.toFixed(1)}")` : '';
      ctx.fillText(`${barKpc.toFixed(1)} kpc${arcLabel}`, ox + side - 14, sy - 6);
      ctx.textAlign = 'left';
    }

    // Keep unused theme lint happy
    void th;
  }

  private drawSpectrumCanvas(): void {
    if (!this.spectrumCanvas) return;
    const setup = setupHiDpiCanvas(this.spectrumCanvas);
    const d = this.data;
    if (!setup || !d || !Array.isArray(d.spectrum) || d.spectrum.length === 0) return;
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
      if (!pt || !Number.isFinite(pt.wavelength_a)) continue;
      if (pt.wavelength_a >= xMin && pt.wavelength_a <= xMax) {
        if (Number.isFinite(pt.f_lambda_intrinsic)) yMax = Math.max(yMax, pt.f_lambda_intrinsic);
        if (Number.isFinite(pt.f_lambda_attenuated)) yMax = Math.max(yMax, pt.f_lambda_attenuated);
      }
    }
    if (this.showSspOverlay && Array.isArray(this.sspData?.spectrum)) {
      for (const pt of this.sspData.spectrum) {
        if (!pt || !Number.isFinite(pt.wavelength_a)) continue;
        if (pt.wavelength_a >= xMin && pt.wavelength_a <= xMax && Number.isFinite(pt.f_lambda_attenuated)) {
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
        if (!p || !Number.isFinite(p.wavelength_a)) continue;
        if (p.wavelength_a < xMin || p.wavelength_a > xMax) continue;
        const yVal = getY(p);
        if (!Number.isFinite(yVal)) {
          started = false;
          continue;
        }
        const px = toX(p.wavelength_a);
        const py = toY(Math.min(yMax, Math.max(yMin, yVal)));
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
    if (this.showSspOverlay && Array.isArray(this.sspData?.spectrum)) {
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
    drawLegItem(0, th.accent, 'Galaxy With Dust (CF00)', false);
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
    if (!this.kauffmannCanvas) return;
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
    const contRaw = Array.isArray(bm?.kauffmann03_continuous) ? bm.kauffmann03_continuous : [];
    const cont = contRaw.filter(
      (p) =>
        p &&
        Number.isFinite(p.dn4000) &&
        Number.isFinite(p.hdelta_a) &&
        Number.isFinite(p.hdelta_lo) &&
        Number.isFinite(p.hdelta_hi),
    );
    if (cont.length > 1) {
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
      const burstRaw = Array.isArray(bm?.kauffmann03_burst) ? bm.kauffmann03_burst : [];
      const burst = burstRaw.filter(
        (p) => p && Number.isFinite(p.dn4000) && Number.isFinite(p.hdelta_a),
      );
      if (burst.length > 1) {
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
    }

    // Spatially resolved IFU spaxels colored by R/Re (inner warm gold -> outer cool blue)
    const spaxels = Array.isArray(d.spaxels) ? d.spaxels : [];
    for (const sp of spaxels) {
      if (!sp || !Number.isFinite(sp.dn4000) || !Number.isFinite(sp.hdelta_a)) continue;
      const px = toX(sp.dn4000);
      const py = toY(sp.hdelta_a);
      if (px < pad.l || px > pad.l + pw || py < pad.t || py > pad.t + ph) continue;
      const rOverRe = Number.isFinite(sp.r_over_re) ? sp.r_over_re : 0;
      const frac = Math.max(0, Math.min(1, rOverRe / 2.2));
      const r = Math.round(245 * (1 - frac) + 56 * frac);
      const g = Math.round(158 * (1 - frac) + 189 * frac);
      const b = Math.round(11 * (1 - frac) + 248 * frac);
      ctx.fillStyle = `rgba(${r},${g},${b},0.78)`;
      ctx.beginPath();
      ctx.arc(px, py, 3.6, 0, Math.PI * 2);
      ctx.fill();
    }

    // Integrated galaxy star marker
    if (
      Number.isFinite(d.indices_attenuated?.dn4000) &&
      Number.isFinite(d.indices_attenuated?.hdelta_a)
    ) {
      const gx = toX(d.indices_attenuated.dn4000);
      const gy = toY(d.indices_attenuated.hdelta_a);
      ctx.fillStyle = th.accent;
      ctx.strokeStyle = th.isLight ? '#111318' : '#ffffff';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(gx, gy, 6.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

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
    if (!this.mgfeCanvas) return;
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

    // Spaxels colored by R/Re
    const spaxels = Array.isArray(d.spaxels) ? d.spaxels : [];
    for (const sp of spaxels) {
      if (!sp || !Number.isFinite(sp.mg_fe_prime) || !Number.isFinite(sp.hbeta)) continue;
      const px = toX(sp.mg_fe_prime);
      const py = toY(sp.hbeta);
      if (px < pad.l || px > pad.l + pw || py < pad.t || py > pad.t + ph) continue;
      const rOverRe = Number.isFinite(sp.r_over_re) ? sp.r_over_re : 0;
      const frac = Math.max(0, Math.min(1, rOverRe / 2.2));
      const r = Math.round(245 * (1 - frac) + 56 * frac);
      const g = Math.round(158 * (1 - frac) + 189 * frac);
      const b = Math.round(11 * (1 - frac) + 248 * frac);
      ctx.fillStyle = `rgba(${r},${g},${b},0.78)`;
      ctx.beginPath();
      ctx.arc(px, py, 3.6, 0, Math.PI * 2);
      ctx.fill();
    }

    // Integrated galaxy marker
    if (
      Number.isFinite(d.indices_attenuated?.mg_fe_prime) &&
      Number.isFinite(d.indices_attenuated?.hbeta)
    ) {
      const gx = toX(d.indices_attenuated.mg_fe_prime);
      const gy = toY(d.indices_attenuated.hbeta);
      ctx.fillStyle = th.emerald;
      ctx.strokeStyle = th.isLight ? '#111318' : '#ffffff';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(gx, gy, 6.0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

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
    if (!this.radialCanvas) return;
    const setup = setupHiDpiCanvas(this.radialCanvas);
    const d = this.data;
    if (!setup || !d || !Array.isArray(d.radial_bins) || d.radial_bins.length === 0) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 54, r: 52, t: 22, b: 42 };
    const pw = Math.max(80, w - pad.l - pad.r);
    const ph = Math.max(80, h - pad.t - pad.b);

    const xMin = 0.0;
    let xMax = 2.2;
    let ageMax = 2.0;
    for (const b of d.radial_bins) {
      if (!b) continue;
      if (Number.isFinite(b.r_over_re)) xMax = Math.max(xMax, b.r_over_re * 1.05);
      for (const age of [b.mass_weighted_age_gyr, b.light_weighted_age_gyr]) {
        if (typeof age === 'number' && Number.isFinite(age)) ageMax = Math.max(ageMax, age * 1.15);
      }
    }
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
      getVal: (b: SpsRadialBin) => number | undefined,
      toY: (v: number) => number,
      color: string,
      dash: number[] = [],
    ) => {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.1;
      ctx.setLineDash(dash);
      ctx.beginPath();
      let started = false;
      const pts: Array<[number, number]> = [];
      for (const b of d.radial_bins) {
        if (!b || !Number.isFinite(b.r_over_re)) {
          started = false;
          continue;
        }
        const rawY = getVal(b);
        if (typeof rawY !== 'number' || !Number.isFinite(rawY)) {
          started = false;
          continue;
        }
        const px = toX(b.r_over_re);
        const py = toY(rawY);
        if (!started) {
          ctx.moveTo(px, py);
          started = true;
        } else {
          ctx.lineTo(px, py);
        }
        pts.push([px, py]);
      }
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = color;
      for (const [px, py] of pts) {
        ctx.beginPath();
        ctx.arc(px, py, 3.1, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    };

    drawSeries((b) => b.mass_weighted_age_gyr, toYAge, th.accent, [5, 3]);
    drawSeries((b) => b.light_weighted_age_gyr, toYAge, th.cyan);
    drawSeries((b) => b.fe_h, toYFeh, th.emerald);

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
    for (let i = 0; i <= 4 && !d.star_ages_note; i++) {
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
    if (!d.star_ages_note) drawMathText(ctx, 'Stellar Age (Gyr)', 0, 0, {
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
    const boxW = d.star_ages_note ? 260 : 166;
    ctx.fillRect(lx, ly, boxW, 54);
    ctx.strokeStyle = th.border;
    ctx.strokeRect(lx, ly, boxW, 54);
    ctx.font = `500 10px ${UI_SANS}`;
    if (d.star_ages_note) {
      ctx.fillStyle = th.text;
      ctx.fillText(d.star_ages_note, lx + 7, ly + 23, boxW - 14);
    } else {
      ctx.fillStyle = th.cyan;
      ctx.fillText('— Light-Weighted Age', lx + 7, ly + 15);
      ctx.fillStyle = th.accent;
      ctx.fillText('-- Mass-Weighted Age', lx + 7, ly + 31);
    }
    ctx.fillStyle = th.emerald;
    ctx.fillText('— [Fe/H] (right axis)', lx + 7, ly + 47);
  }

  private drawSfhCanvas(): void {
    if (!this.sfhCanvas) return;
    const setup = setupHiDpiCanvas(this.sfhCanvas);
    const d = this.data;
    if (!setup || !d || !Array.isArray(d.sfh_bins) || d.sfh_bins.length === 0) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(0, 0, w, h);

    const pad = { l: 54, r: 46, t: 22, b: 42 };
    const pw = Math.max(80, w - pad.l - pad.r);
    const ph = Math.max(80, h - pad.t - pad.b);

    const tMax = 13.5;
    let rawMaxSfr = 0.2;
    for (const b of d.sfh_bins) {
      if (b && Number.isFinite(b.sfr_msun_yr)) rawMaxSfr = Math.max(rawMaxSfr, b.sfr_msun_yr);
    }
    const maxSfr = rawMaxSfr * 1.18;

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
      if (
        !bin ||
        !Number.isFinite(bin.lookback_gyr) ||
        !Number.isFinite(bin.dt_gyr) ||
        !Number.isFinite(bin.sfr_msun_yr)
      ) {
        continue;
      }
      const dt = Math.max(0, bin.dt_gyr);
      const x0 = toX(Math.max(0, bin.lookback_gyr - 0.5 * dt));
      const x1 = toX(Math.min(tMax, bin.lookback_gyr + 0.5 * dt));
      const y0 = toYSfr(Math.max(0, bin.sfr_msun_yr));
      const bh = Math.max(0, pad.t + ph - y0);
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
    let startedCum = false;
    for (const b of d.sfh_bins) {
      if (!b || !Number.isFinite(b.lookback_gyr) || !Number.isFinite(b.cumulative_mass_frac)) {
        startedCum = false;
        continue;
      }
      const px = toX(b.lookback_gyr);
      const py = toYCum(Math.max(0, Math.min(1, b.cumulative_mass_frac)));
      if (!startedCum) {
        ctx.moveTo(px, py);
        startedCum = true;
      } else {
        ctx.lineTo(px, py);
      }
    }
    ctx.stroke();

    // t50 & t90 vertical guides
    const drawEpochLine = (tGyr: number, label: string, color: string) => {
      if (!Number.isFinite(tGyr)) return;
      const lx = toX(Math.max(0, Math.min(tMax, tGyr)));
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
    if (Number.isFinite(d.t50_gyr)) drawEpochLine(d.t50_gyr, `t50=${d.t50_gyr.toFixed(1)}`, th.accent);
    if (Number.isFinite(d.t90_gyr)) drawEpochLine(d.t90_gyr, `t90=${d.t90_gyr.toFixed(1)}`, th.rose);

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
    this.destroyed = true;
    this._unbindRovingTablists();
    this.close({ silent: true });
    this._unbindBackdropClick?.();
    this._unbindBackdropClick = null;
    for (const fn of this._eventCleanups) fn();
    this._eventCleanups = [];
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this._roTargetEl = null;
    this._unsubStore?.();
    this._unsubStore = null;
    this.el.remove();
  }
}
