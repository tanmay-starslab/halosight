import '../styles/exoplanet-spec-modal.css';
import { API_BASE } from '../api/client';
import { store } from '../state/store';
import { drawMathText, escapeHtml, formatMathHtml } from '../utils/mathFormat';
import { safeFixed, safePrecision, safeRoundLocale } from '../utils/safeFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { setupHiDpiCanvas } from '../utils/canvasHiDpi';
import { downloadTextFile } from '../lib/exportUtils';
import { UI_SANS } from '../utils/typography';
import { getPlotTheme, type PlotTheme } from '../utils/plotTheme';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
export type ExoplanetTabId = 'transmission' | 'opacity' | 'tp-eclipse' | 'benchmarks';
export type ExoplanetPresetId = 'wasp39b' | 'k2_18b' | 'trappist1e' | 'hd209458b' | 'wasp96b';
export type JwstInstrumentId = 'nirspec_prism' | 'nirspec_g395h' | 'miri_lrs';
export type BackgroundGasId = 'h2_he' | 'n2' | 'co2';

interface TpLayerPoint {
  pressure_bar: number;
  temperature_k: number;
  altitude_km: number;
  radius_rjup: number;
  scale_height_km: number;
  tau_ir: number;
}

interface SpectralPoint {
  wavelength_um: number;
  transit_depth_ppm: number;
  continuum_depth_ppm: number;
  eclipse_depth_ppm: number;
  brightness_temp_k: number;
  photosphere_p_bar: number;
  r_eff_rjup: number;
}

interface SpeciesBreakdownCurve {
  species_id: string;
  label: string;
  formula_unicode: string;
  log10_vmr: number;
  flagship_band_um: number;
  peak_feature_ppm: number;
  detection_sigma: number;
  detection_sigma_1tr: number;
  transits_for_5sigma: number;
  role_note: string;
  isolated_depth_ppm: number[];
  excess_ppm: number[];
}

interface MockJwstDataPoint {
  wavelength_um: number;
  half_width_um: number;
  model_depth_ppm: number;
  observed_depth_ppm: number;
  error_ppm: number;
  residual_ppm: number;
  residual_sigma: number;
  model_eclipse_ppm: number;
  observed_eclipse_ppm: number;
  eclipse_error_ppm: number;
}

interface TransitSnPoint {
  n_transits: number;
  sigma_h2o: number;
  sigma_co2: number;
  sigma_ch4: number;
  sigma_so2: number;
  sigma_o3: number;
  sigma_co: number;
  sigma_nh3: number;
}

interface ExoplanetSpecResult {
  preset_id: string;
  preset_name: string;
  planet_class: string;
  program: string;
  instrument_id: string;
  instrument_label: string;
  instrument_min_um: number;
  instrument_max_um: number;
  r_p_rjup: number;
  r_p_rearth: number;
  m_p_mjup: number;
  m_p_mearth: number;
  r_star_rsun: number;
  t_star_k: number;
  t_eq_k: number;
  t_int_k: number;
  gamma_guillot: number;
  has_thermal_inversion: boolean;
  background_gas_id: string;
  background_gas_label: string;
  surface_gravity_ms2: number;
  mean_mol_weight_amu: number;
  scale_height_km: number;
  scale_height_signal_ppm: number;
  baseline_transit_ppm: number;
  transit_amplitude_ppm: number;
  mean_eclipse_ppm: number;
  peak_eclipse_ppm: number;
  mean_brightness_temp_k: number;
  p_cloud_bar: number;
  haze_factor: number;
  n_transits: number;
  chi2_reduced: number;
  tp_profile: TpLayerPoint[];
  spectrum: SpectralPoint[];
  species_breakdown: SpeciesBreakdownCurve[];
  jwst_mock_points: MockJwstDataPoint[];
  transit_sn_curves: TransitSnPoint[];
  elapsed_ms: number;
}

interface ExoplanetObsBenchmark {
  planet_name: string;
  preset_id: string;
  instrument: string;
  r_p_label: string;
  t_eq_k: number;
  scale_height_km: number;
  key_detections: string;
  flagship_sigma: string;
  citation: string;
}

interface ExoplanetBenchmarksBundle {
  presets: Array<{ id: string; name: string }>;
  benchmarks: ExoplanetObsBenchmark[];
}

export interface ExoplanetSpecModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}
function speciesColor(speciesId: string, t: PlotTheme): string {
  switch (speciesId) {
    case 'h2o':
      return t.cyan;
    case 'co2':
      return t.rose;
    case 'ch4':
      return t.emerald;
    case 'co':
      return t.amber;
    case 'so2':
      return t.violet;
    case 'nh3':
      return t.teal;
    case 'o3':
      return t.indigo;
    case 'na':
      return t.orange;
    case 'k':
      return t.slate;
    default:
      return t.accent;
  }
}

function speciesHtml(speciesId: string): string {
  switch (speciesId) {
    case 'h2o':
      return 'H<sub>2</sub>O';
    case 'co2':
      return 'CO<sub>2</sub>';
    case 'ch4':
      return 'CH<sub>4</sub>';
    case 'co':
      return 'CO';
    case 'so2':
      return 'SO<sub>2</sub>';
    case 'nh3':
      return 'NH<sub>3</sub>';
    case 'o3':
      return 'O<sub>3</sub>';
    case 'na':
      return 'Na';
    case 'k':
      return 'K';
    default:
      return escapeHtml(speciesId);
  }
}

function formatRadiusLabelHtml(raw: string): string {
  return escapeHtml(raw)
    .replace(/R_Jup/g, '<i>R</i><sub>Jup</sub>')
    .replace(/R_Earth/g, '<i>R</i><sub>⊕</sub>');
}

function formatDetectionsHtml(raw: string): string {
  return escapeHtml(raw)
    .replace(/H2O/g, 'H<sub>2</sub>O')
    .replace(/CO2/g, 'CO<sub>2</sub>')
    .replace(/SO2/g, 'SO<sub>2</sub>')
    .replace(/CH4/g, 'CH<sub>4</sub>')
    .replace(/NH3/g, 'NH<sub>3</sub>')
    .replace(/O3/g, 'O<sub>3</sub>')
    .replace(/N2/g, 'N<sub>2</sub>')
    .replace(/high-mu/gi, 'high-μ')
    .replace(/ um/g, ' μm')
    .replace(/ sigma/g, 'σ');
}

const VALID_EXO_TABS = new Set<ExoplanetTabId>([
  'transmission',
  'opacity',
  'tp-eclipse',
  'benchmarks',
]);
const VALID_JWST_INSTRUMENTS = new Set<JwstInstrumentId>([
  'nirspec_prism',
  'nirspec_g395h',
  'miri_lrs',
]);
const VALID_BG_GASES = new Set<BackgroundGasId>(['h2_he', 'n2', 'co2']);

function clampFinite(val: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(val)) return fallback;
  return Math.min(max, Math.max(min, val));
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isRecordArray(v: unknown): v is Record<string, unknown>[] {
  return Array.isArray(v) && v.every(isRecord);
}

function resolveInstrumentBandpass(d: ExoplanetSpecResult): [number, number] {
  const rawMin = d.instrument_min_um;
  const rawMax = d.instrument_max_um;
  if (
    typeof rawMin === 'number' &&
    typeof rawMax === 'number' &&
    Number.isFinite(rawMin) &&
    Number.isFinite(rawMax) &&
    rawMin > 0 &&
    rawMax > rawMin
  ) {
    return [rawMin, rawMax];
  }
  return [0.6, 5.3];
}

function isAbortError(err: unknown): boolean {
  return (
    (typeof DOMException !== 'undefined' && err instanceof DOMException && err.name === 'AbortError') ||
    (err instanceof Error && err.name === 'AbortError')
  );
}

function isValidAnalyzeResult(v: unknown): v is ExoplanetSpecResult {
  return (
    isRecord(v) &&
    isRecordArray(v.spectrum) &&
    isRecordArray(v.species_breakdown) &&
    isRecordArray(v.jwst_mock_points) &&
    isRecordArray(v.tp_profile) &&
    isRecordArray(v.transit_sn_curves)
  );
}

function isValidBenchmarksBundle(v: unknown): v is ExoplanetBenchmarksBundle {
  return isRecord(v) && isRecordArray(v.benchmarks);
}

function finiteMax(values: readonly number[], fallback: number): number {
  let out = -Infinity;
  for (const v of values) {
    if (Number.isFinite(v) && v > out) out = v;
  }
  return Number.isFinite(out) ? out : fallback;
}

interface LocalPresetDefaults {
  instrument: JwstInstrumentId;
  bg: BackgroundGasId;
  tEq: number;
  gammaG: number;
  logPCloud: number;
  haze: number;
  nTransits: number;
  logH2o: number;
  logCo2: number;
  logCh4: number;
  logCo: number;
  logSo2: number;
  logO3: number;
}

const PRESET_DEFAULTS: Record<ExoplanetPresetId, LocalPresetDefaults> = {
  wasp39b: {
    instrument: 'nirspec_prism',
    bg: 'h2_he',
    tEq: 1116,
    gammaG: 0.35,
    logPCloud: -0.82,
    haze: 2.0,
    nTransits: 1,
    logH2o: -2.3,
    logCo2: -3.85,
    logCh4: -7.0,
    logCo: -2.5,
    logSo2: -4.85,
    logO3: -12.0,
  },
  k2_18b: {
    instrument: 'nirspec_prism',
    bg: 'h2_he',
    tEq: 255,
    gammaG: 0.25,
    logPCloud: -0.3,
    haze: 1.5,
    nTransits: 2,
    logH2o: -4.5,
    logCo2: -2.0,
    logCh4: -2.0,
    logCo: -5.5,
    logSo2: -10.0,
    logO3: -12.0,
  },
  trappist1e: {
    instrument: 'nirspec_prism',
    bg: 'n2',
    tEq: 251,
    gammaG: 0.2,
    logPCloud: -0.4,
    haze: 1.0,
    nTransits: 25,
    logH2o: -2.5,
    logCo2: -1.8,
    logCh4: -3.2,
    logCo: -6.0,
    logSo2: -8.0,
    logO3: -5.2,
  },
  hd209458b: {
    instrument: 'nirspec_prism',
    bg: 'h2_he',
    tEq: 1450,
    gammaG: 0.45,
    logPCloud: -0.6,
    haze: 3.0,
    nTransits: 1,
    logH2o: -3.3,
    logCo2: -5.8,
    logCh4: -6.8,
    logCo: -3.2,
    logSo2: -8.0,
    logO3: -12.0,
  },
  wasp96b: {
    instrument: 'nirspec_prism',
    bg: 'h2_he',
    tEq: 1285,
    gammaG: 0.35,
    logPCloud: 0.5,
    haze: 1.2,
    nTransits: 1,
    logH2o: -2.8,
    logCo2: -4.8,
    logCh4: -6.5,
    logCo: -3.1,
    logSo2: -7.5,
    logO3: -12.0,
  },
};

export class ExoplanetSpecModal {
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
  private activeTab: ExoplanetTabId = 'transmission';

  private preset: ExoplanetPresetId = 'wasp39b';
  private instrument: JwstInstrumentId = 'nirspec_prism';
  private bgGas: BackgroundGasId = 'h2_he';
  private tEq = 1116;
  private gammaG = 0.35;
  private logPCloud = -0.82;
  private hazeFactor = 2.0;
  private nTransits = 1;
  private logH2o = -2.3;
  private logCo2 = -3.85;
  private logCh4 = -7.0;
  private logCo = -2.5;
  private logSo2 = -4.85;
  private logO3 = -12.0;

  private showErrorBars = true;
  private showCallouts = true;
  private zoomToBandpass = true;
  private isolatedSpecies = new Set<string>(['h2o', 'co2', 'ch4', 'co', 'so2', 'nh3', 'o3', 'na', 'k']);

  private data: ExoplanetSpecResult | null = null;
  private benchmarks: ExoplanetBenchmarksBundle | null = null;
  private fetchTimer: number | null = null;
  private reqSeq = 0;

  private statusEl!: HTMLElement;
  private presetSelect!: HTMLSelectElement;
  private instSelect!: HTMLSelectElement;
  private bgSelect!: HTMLSelectElement;
  private kpiStripEl!: HTMLElement;
  private speciesTableBodyEl!: HTMLElement;
  private benchTableBodyEl!: HTMLElement;
  private speciesChipBarEl!: HTMLElement;

  private transCanvas!: HTMLCanvasElement;
  private residSigmaCanvas!: HTMLCanvasElement;
  private opOverlayCanvas!: HTMLCanvasElement;
  private opExcessCanvas!: HTMLCanvasElement;
  private tpCanvas!: HTMLCanvasElement;
  private eclipseCanvas!: HTMLCanvasElement;
  private snCanvas!: HTMLCanvasElement;

  private abortCtrl: AbortController | null = null;
  private exportAbortCtrl: AbortController | null = null;
  private redrawRafId: number | null = null;
  private destroyed = false;
  private needsRefresh = false;
  private resizeObserver: ResizeObserver | null = null;
  private unsubStore: (() => void) | null = null;

  constructor(private opts: ExoplanetSpecModalOptions = {}) {
    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop exospec-backdrop';
    this.el.setAttribute('aria-hidden', 'true');
    this.renderShell();
    this.bindEvents();

    this.unsubStore = store.subscribe((_state, changed) => {
      if (!this.destroyed && this.openFlag && (changed.has('theme') || changed.has('colorblindSafe'))) {
        this.redrawActiveTab();
      }
    });
  }

  isOpen(): boolean {
    return this.openFlag;
  }

  private scheduleRedraw(): void {
    if (this.redrawRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.redrawRafId);
      this.redrawRafId = null;
    }
    if (this.destroyed || !this.openFlag) return;
    if (typeof requestAnimationFrame === 'function') {
      this.redrawRafId = requestAnimationFrame(() => {
        this.redrawRafId = null;
        if (!this.destroyed && this.openFlag) this.redrawActiveTab();
      });
    } else {
      this.redrawActiveTab();
    }
  }

  open(tab?: ExoplanetTabId): void {
    if (this.destroyed) return;
    if (tab && VALID_EXO_TABS.has(tab)) this.activeTab = tab;
    this.openFlag = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    if (this.resizeObserver && this._roTargetEl) this.resizeObserver.observe(this._roTargetEl);
    (this._focusTrap ??= new ModalFocusTrap(this.el, { onEscape: () => this.close() })).activate();
    uisfx.play('popover-open');
    this.syncTabButtons();
    if (this.needsRefresh || !this.data || !this.benchmarks) {
      this.needsRefresh = false;
      void this.refreshAll(!this.benchmarks);
    } else {
      this.scheduleRedraw();
    }
    this._bindRovingTablists();
  }

  close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    if (this.redrawRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.redrawRafId);
      this.redrawRafId = null;
    }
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
    this.destroyed = true;
    this._unbindRovingTablists();
    this.close({ silent: true });
    this.cancelPendingRequests(true);
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.unsubStore?.();
    this.unsubStore = null;
    this.el.remove();
  }

  private cancelPendingRequests(markDirty = false): void {
    const hadPending = this.fetchTimer !== null || this.abortCtrl !== null;
    if (this.fetchTimer !== null) {
      window.clearTimeout(this.fetchTimer);
      this.fetchTimer = null;
    }
    this.abortCtrl?.abort();
    this.abortCtrl = null;
    this.exportAbortCtrl?.abort();
    this.exportAbortCtrl = null;
    this.reqSeq += 1;
    if (hadPending && markDirty) {
      this.needsRefresh = true;
    }
  }

  private renderShell(): void {
    this.el.innerHTML = `
      <div class="exospec-card" role="dialog" aria-modal="true" aria-label="Exoplanet Spectroscopy and JWST Biosignatures" tabindex="-1">
        <header class="exospec-header">
          <div class="exospec-header-left">
            <span class="exospec-header-icon" aria-hidden="true">${iconSvg('jwst-prism', 14)}</span>
            <h2 class="exospec-title">Exoplanet Spectroscopy &amp; JWST Biosignatures</h2>
            <span class="exospec-status mono" data-slot="status" role="status" aria-live="polite">Ready</span>
          </div>
          <div class="exospec-header-controls">
            <label class="exospec-select-wrap" data-tip-title="JWST Benchmark Exoplanet" data-tip="Switch between 5 curated JWST benchmark atmospheres spanning hot Jupiters, warm Saturns, Hycean sub-Neptunes, and rocky terrestrial worlds.">
              <span class="exospec-ctrl-label">Planet</span>
              <select class="exospec-select" data-cursor="pointer" data-slot="preset-select" aria-label="Exoplanet Preset">
                <option value="wasp39b">WASP-39b (ERS CO2 + SO2)</option>
                <option value="k2_18b">K2-18b (Hycean CH4 + CO2)</option>
                <option value="trappist1e">TRAPPIST-1e (Rocky N2 + O3)</option>
                <option value="hd209458b">HD 209458b (Hot Jupiter)</option>
                <option value="wasp96b">WASP-96b (Clear Hot Saturn)</option>
              </select>
            </label>
            <label class="exospec-select-wrap" data-tip-title="JWST Spectroscopic Mode" data-tip="Simulate NIRSpec PRISM (0.6-5.3 um), NIRSpec G395H (2.87-5.14 um), or MIRI LRS (5.0-12.0 um) photon noise and resolving power.">
              <span class="exospec-ctrl-label">JWST</span>
              <select class="exospec-select" data-cursor="pointer" data-slot="inst-select" aria-label="JWST Instrument">
                <option value="nirspec_prism">NIRSpec PRISM (0.6–5.3 μm)</option>
                <option value="nirspec_g395h">NIRSpec G395H (2.87–5.14 μm)</option>
                <option value="miri_lrs">MIRI LRS (5.0–12.0 μm)</option>
              </select>
            </label>
            <button type="button" class="exospec-btn" data-cursor="pointer" data-action="export-csv" data-tip-title="Export Spectrum CSV" data-tip="Download RFC-4180 CSV of 0.5-12 um transmission depth, secondary eclipse depth, brightness temperature, and photosphere pressure.">CSV</button>
            <button type="button" class="exospec-btn" data-cursor="pointer" data-action="export-latex" data-tip-title="Export ApJ LaTeX Table" data-tip="Download AASTeX deluxetable* of per-species mixing ratios, feature amplitudes, and JWST detection significance.">ApJ TeX</button>
            <button type="button" class="exospec-btn" data-cursor="pointer" data-action="export-bibtex" data-tip-title="Export ADS BibTeX" data-tip="Download verified ADS BibTeX references (Guillot 2010, Seager & Sasselov 2000, JWST ERS Team 2023, Rustamkulov+23, Alderson+23, Madhusudhan+23).">BibTeX</button>
            <button type="button" class="exospec-close-btn" data-cursor="pointer" data-action="close" aria-label="Close Exoplanet Spectroscopy">
              ${iconSvg('close', 14)}
            </button>
          </div>
        </header>

        <nav class="exospec-tabs" role="tablist" aria-label="Exoplanet Spectroscopy Views">
          <button type="button" id="exospec-tab-transmission" class="exospec-tab-btn active" role="tab" tabindex="0" aria-selected="true" aria-controls="exospec-panel-transmission" data-cursor="pointer" data-tab="transmission">
            1. JWST Transmission Spectrum
          </button>
          <button type="button" id="exospec-tab-opacity" class="exospec-tab-btn" role="tab" tabindex="-1" aria-selected="false" aria-controls="exospec-panel-opacity" data-cursor="pointer" data-tab="opacity">
            2. Molecular Opacity Breakdown
          </button>
          <button type="button" id="exospec-tab-tp-eclipse" class="exospec-tab-btn" role="tab" tabindex="-1" aria-selected="false" aria-controls="exospec-panel-tp-eclipse" data-cursor="pointer" data-tab="tp-eclipse">
            ${formatMathHtml('3. $T(P)$ Profile & Secondary Eclipse')}
          </button>
          <button type="button" id="exospec-tab-benchmarks" class="exospec-tab-btn" role="tab" tabindex="-1" aria-selected="false" aria-controls="exospec-panel-benchmarks" data-cursor="pointer" data-tab="benchmarks">
            4. Multi-Transit S/N &amp; JWST Benchmarks
          </button>
        </nav>

        <div class="exospec-body">
          <aside class="exospec-sidebar" aria-label="Atmospheric Composition and Radiative Transfer Controls">
            <div class="exospec-section-head">Atmosphere &amp; Clouds</div>

            <label class="exospec-bg-wrap">
              <span class="exospec-bg-label">Bulk Gas (Mean Mol. Weight μ)</span>
              <select class="exospec-select exospec-select-full" data-cursor="pointer" data-slot="bg-select" aria-label="Bulk Background Gas">
                <option value="h2_he">H2/He Primordial (μ ~ 2.3 amu)</option>
                <option value="n2">N2 Terrestrial (μ ~ 28.0 amu)</option>
                <option value="co2">CO2 Venusian (μ ~ 44.0 amu)</option>
              </select>
            </label>

            <div class="exospec-slider-row">
              <div class="exospec-slider-head">
                <span>${formatMathHtml('Equilibrium $T_{\\rm eq}$')}</span>
                <span class="mono" data-val="teq">1116 K</span>
              </div>
              <input type="range" data-cursor="pointer" data-slider="teq" min="200" max="2800" step="10" value="1116" aria-label="Equilibrium temperature in Kelvin" />
            </div>

            <div class="exospec-slider-row">
              <div class="exospec-slider-head">
                <span>${formatMathHtml('Guillot $\\gamma_G$ (Vis/IR)')}</span>
                <span class="mono" data-val="gammag">0.35</span>
              </div>
              <input type="range" data-cursor="pointer" data-slider="gammag" min="0.10" max="4.00" step="0.05" value="0.35" aria-label="Guillot visible to IR opacity ratio" />
            </div>

            <div class="exospec-slider-row">
              <div class="exospec-slider-head">
                <span>${formatMathHtml('Cloud Deck $\\log_{10} P_{\\rm cloud}$')}</span>
                <span class="mono" data-val="pcloud">0.15 bar</span>
              </div>
              <input type="range" data-cursor="pointer" data-slider="pcloud" min="-5.00" max="1.00" step="0.05" value="-0.82" aria-label="Cloud deck pressure in log10 bar" />
            </div>

            <div class="exospec-slider-row">
              <div class="exospec-slider-head">
                <span>Rayleigh Haze Factor</span>
                <span class="mono" data-val="haze">2.0×</span>
              </div>
              <input type="range" data-cursor="pointer" data-slider="haze" min="0.5" max="50.0" step="0.5" value="2.0" aria-label="Rayleigh haze enhancement factor" />
            </div>

            <div class="exospec-slider-row">
              <div class="exospec-slider-head">
                <span>${formatMathHtml('JWST Transits $N_{\\rm tr}$')}</span>
                <span class="mono" data-val="ntr">1</span>
              </div>
              <input type="range" data-cursor="pointer" data-slider="ntr" min="1" max="50" step="1" value="1" aria-label="Number of stacked JWST transits" />
            </div>

            <div class="exospec-section-head">Molecular Mixing Ratios (${formatMathHtml('$\\log_{10} X_i$')})</div>

            <div class="exospec-slider-row">
              <div class="exospec-slider-head">
                <span>H<sub>2</sub>O (1.4 / 1.9 / 2.7 / 6.2 μm)</span>
                <span class="mono" data-val="h2o">-2.30</span>
              </div>
              <input type="range" data-cursor="pointer" data-slider="h2o" min="-9.0" max="-1.0" step="0.1" value="-2.3" aria-label="Log10 H2O volume mixing ratio" />
            </div>

            <div class="exospec-slider-row">
              <div class="exospec-slider-head">
                <span>CO<sub>2</sub> (4.3 μm)</span>
                <span class="mono" data-val="co2">-3.85</span>
              </div>
              <input type="range" data-cursor="pointer" data-slider="co2" min="-9.0" max="-1.0" step="0.05" value="-3.85" aria-label="Log10 CO2 volume mixing ratio" />
            </div>

            <div class="exospec-slider-row">
              <div class="exospec-slider-head">
                <span>CH<sub>4</sub> (3.3 / 7.7 μm)</span>
                <span class="mono" data-val="ch4">-7.00</span>
              </div>
              <input type="range" data-cursor="pointer" data-slider="ch4" min="-9.0" max="-1.0" step="0.1" value="-7.0" aria-label="Log10 CH4 volume mixing ratio" />
            </div>

            <div class="exospec-slider-row">
              <div class="exospec-slider-head">
                <span>SO<sub>2</sub> (4.05 μm Photochem)</span>
                <span class="mono" data-val="so2">-4.85</span>
              </div>
              <input type="range" data-cursor="pointer" data-slider="so2" min="-10.0" max="-3.0" step="0.05" value="-4.85" aria-label="Log10 SO2 volume mixing ratio" />
            </div>

            <div class="exospec-slider-row">
              <div class="exospec-slider-head">
                <span>O<sub>3</sub> (9.6 μm Biosignature)</span>
                <span class="mono" data-val="o3">-12.0</span>
              </div>
              <input type="range" data-cursor="pointer" data-slider="o3" min="-12.0" max="-3.5" step="0.1" value="-12.0" aria-label="Log10 O3 volume mixing ratio" />
            </div>

            <div class="exospec-slider-row">
              <div class="exospec-slider-head">
                <span>CO (2.35 / 4.67 μm)</span>
                <span class="mono" data-val="co">-2.50</span>
              </div>
              <input type="range" data-cursor="pointer" data-slider="co" min="-9.0" max="-1.0" step="0.1" value="-2.5" aria-label="Log10 CO volume mixing ratio" />
            </div>

            <div class="exospec-section-head">Plot Overlays</div>
            <div class="exospec-toggles">
              <label class="exospec-check" data-cursor="pointer">
                <input type="checkbox" data-cursor="pointer" data-toggle="errbars" checked />
                <span>Mock JWST Photon Error Bars</span>
              </label>
              <label class="exospec-check" data-cursor="pointer">
                <input type="checkbox" data-cursor="pointer" data-toggle="callouts" checked />
                <span>Molecular Band Callout Labels</span>
              </label>
              <label class="exospec-check" data-cursor="pointer">
                <input type="checkbox" data-cursor="pointer" data-toggle="zoom-inst" checked />
                <span>Zoom Tab 1 to JWST Bandpass</span>
              </label>
            </div>

            <div class="exospec-physics-box">
              <div class="exospec-physics-title">Radiative Transfer Physics</div>
              <div class="exospec-physics-line">${formatMathHtml('Scale Height: $H = k_B T / (\\mu m_p g)$')}</div>
              <div class="exospec-physics-line">${formatMathHtml('Chord Depth: $\\tau(\\lambda, b) = 2$')} ∫ ${formatMathHtml('$\\kappa\\,ds$')}</div>
              <div class="exospec-physics-line">${formatMathHtml('Eclipse: $F_p/F_\\star = (R_p/R_\\star)^2 B_\\lambda(T_B)/B_\\lambda(T_\\star)$')}</div>
            </div>
          </aside>

          <main class="exospec-main">
            <div class="exospec-kpi-strip" data-slot="kpi-strip"></div>

            <!-- Tab 1: JWST Transmission Spectrum -->
            <section id="exospec-panel-transmission" class="exospec-panel active" role="tabpanel" aria-labelledby="exospec-tab-transmission" data-panel="transmission">
              <div class="exospec-split-grid">
                <div class="exospec-canvas-card exospec-canvas-tall">
                  <div class="exospec-card-head">
                    <span class="exospec-card-title">${formatMathHtml('Transmission Spectrum $(R_p/R_\\star)^2$ (ppm) & Mock JWST Data')}</span>
                    <span class="exospec-card-meta mono" data-slot="trans-badge">NIRSpec PRISM</span>
                  </div>
                  <div class="exospec-canvas-wrap">
                    <canvas role="img" data-cursor="crosshair" data-canvas="transmission" aria-label="Exoplanet Spec transmission plot"></canvas>
                  </div>
                </div>
                <div class="exospec-canvas-card exospec-canvas-tall">
                  <div class="exospec-card-head">
                    <span class="exospec-card-title">${formatMathHtml('Fit Residuals & Per-Molecule Detection Significance ($N_\\sigma$)')}</span>
                    <span class="exospec-card-meta mono" data-slot="resid-badge">Leave-One-Out</span>
                  </div>
                  <div class="exospec-canvas-wrap">
                    <canvas role="img" data-cursor="crosshair" data-canvas="resid-sigma" aria-label="Exoplanet Spec residuals sigma plot"></canvas>
                  </div>
                </div>
              </div>

              <div class="exospec-table-card">
                <div class="exospec-card-head">
                  <span class="exospec-card-title">Per-Species Spectral Feature Amplitudes &amp; JWST Detection Budget</span>
                  <span class="exospec-card-meta mono" data-slot="species-meta">9 Active Species</span>
                </div>
                <div class="exospec-table-scroll">
                  <table class="exospec-table" aria-label="Per-species spectral feature amplitudes and JWST detection budget">
                    <thead>
                      <tr>
                        <th>Species</th>
                        <th>${formatMathHtml('$\\log_{10} X_i$')}</th>
                        <th>Key Band</th>
                        <th>${formatMathHtml('Peak $\\Delta D$ (ppm)')}</th>
                        <th>${formatMathHtml('Current $N_\\sigma$')}</th>
                        <th>${formatMathHtml('1-Transit $N_\\sigma$')}</th>
                        <th>${formatMathHtml('$N_{\\rm tr}$ for $5\\sigma$')}</th>
                        <th>Astrophysical Diagnostic Role</th>
                      </tr>
                    </thead>
                    <tbody data-slot="species-table-body"></tbody>
                  </table>
                </div>
              </div>
            </section>

            <!-- Tab 2: Molecular Opacity Breakdown -->
            <section id="exospec-panel-opacity" class="exospec-panel" role="tabpanel" aria-labelledby="exospec-tab-opacity" data-panel="opacity" hidden>
              <div class="exospec-chip-bar" data-slot="species-chip-bar"></div>
              <div class="exospec-dual-grid">
                <div class="exospec-canvas-card exospec-canvas-xl">
                  <div class="exospec-card-head">
                    <span class="exospec-card-title">${formatMathHtml('Full 0.5–12 μm Individual Species Transit Contributions')}</span>
                    <span class="exospec-card-meta mono">Isolated Species + Cloud/Rayleigh</span>
                  </div>
                  <div class="exospec-canvas-wrap">
                    <canvas role="img" data-cursor="crosshair" data-canvas="opacity-overlay" aria-label="Exoplanet Spec opacity overlay plot"></canvas>
                  </div>
                </div>
                <div class="exospec-canvas-card exospec-canvas-xl">
                  <div class="exospec-card-head">
                    <span class="exospec-card-title">${formatMathHtml('Feature Excess Above Cloud/CIA Continuum $\\Delta D_i(\\lambda)$')}</span>
                    <span class="exospec-card-meta mono">ppm Above Baseline</span>
                  </div>
                  <div class="exospec-canvas-wrap">
                    <canvas role="img" data-cursor="crosshair" data-canvas="opacity-excess" aria-label="Exoplanet Spec opacity excess plot"></canvas>
                  </div>
                </div>
              </div>
            </section>

            <!-- Tab 3: T(P) Profile & Secondary Eclipse -->
            <section id="exospec-panel-tp-eclipse" class="exospec-panel" role="tabpanel" aria-labelledby="exospec-tab-tp-eclipse" data-panel="tp-eclipse" hidden>
              <div class="exospec-dual-grid">
                <div class="exospec-canvas-card exospec-canvas-xl">
                  <div class="exospec-card-head">
                    <span class="exospec-card-title">${formatMathHtml('Guillot (2010) 2-Stream $T(P)$ Profile & Cloud Deck $P_{\\rm cloud}$')}</span>
                    <span class="exospec-card-meta mono" data-slot="tp-badge">60 Layers</span>
                  </div>
                  <div class="exospec-canvas-wrap">
                    <canvas role="img" data-cursor="crosshair" data-canvas="tp-profile" aria-label="Exoplanet Spec tp profile plot"></canvas>
                  </div>
                </div>
                <div class="exospec-canvas-card exospec-canvas-xl">
                  <div class="exospec-card-head">
                    <span class="exospec-card-title">${formatMathHtml('Secondary Eclipse $F_p/F_\\star$ (ppm) & Brightness Temp $T_B(\\lambda)$')}</span>
                    <span class="exospec-card-meta mono" data-slot="eclipse-badge">Thermal Emission</span>
                  </div>
                  <div class="exospec-canvas-wrap">
                    <canvas role="img" data-cursor="crosshair" data-canvas="eclipse-emission" aria-label="Exoplanet Spec eclipse emission plot"></canvas>
                  </div>
                </div>
              </div>
            </section>

            <!-- Tab 4: Multi-Transit S/N & JWST Benchmarks -->
            <section id="exospec-panel-benchmarks" class="exospec-panel" role="tabpanel" aria-labelledby="exospec-tab-benchmarks" data-panel="benchmarks" hidden>
              <div class="exospec-dual-grid">
                <div class="exospec-canvas-card exospec-canvas-xl">
                  <div class="exospec-card-head">
                    <span class="exospec-card-title">${formatMathHtml('Detection Significance $N_\\sigma$ vs. Stacked Transits $N_{\\rm tr}$')}</span>
                    <span class="exospec-card-meta mono" data-slot="sn-badge">3σ\u20035σ Thresholds</span>
                  </div>
                  <div class="exospec-canvas-wrap">
                    <canvas role="img" data-cursor="crosshair" data-canvas="transit-sn" aria-label="Exoplanet Spec transit sn plot"></canvas>
                  </div>
                </div>
                <div class="exospec-table-card exospec-bench-card">
                  <div class="exospec-card-head">
                    <span class="exospec-card-title">Curated JWST Exoplanet Benchmarks (Click Row to Load)</span>
                    <span class="exospec-card-meta mono">ERS\u2003ERO\u2003GO</span>
                  </div>
                  <div class="exospec-table-scroll">
                    <table class="exospec-table" aria-label="Curated JWST exoplanet benchmarks">
                      <thead>
                        <tr>
                          <th>Planet</th>
                          <th>${formatMathHtml('$R_p$')}</th>
                          <th>${formatMathHtml('$T_{\\rm eq}$')}</th>
                          <th>${formatMathHtml('$H$ (km)')}</th>
                          <th>JWST Mode &amp; Detections</th>
                          <th>Reference</th>
                        </tr>
                      </thead>
                      <tbody data-slot="bench-table-body"></tbody>
                    </table>
                  </div>
                </div>
              </div>
            </section>
          </main>
        </div>
      </div>
    `;

    this.statusEl = this.el.querySelector('[data-slot="status"]')!;
    this.presetSelect = this.el.querySelector('[data-slot="preset-select"]')!;
    this.instSelect = this.el.querySelector('[data-slot="inst-select"]')!;
    this.bgSelect = this.el.querySelector('[data-slot="bg-select"]')!;
    this.kpiStripEl = this.el.querySelector('[data-slot="kpi-strip"]')!;
    this.speciesTableBodyEl = this.el.querySelector('[data-slot="species-table-body"]')!;
    this.benchTableBodyEl = this.el.querySelector('[data-slot="bench-table-body"]')!;
    this.speciesChipBarEl = this.el.querySelector('[data-slot="species-chip-bar"]')!;

    this.transCanvas = this.el.querySelector('[data-canvas="transmission"]')!;
    this.residSigmaCanvas = this.el.querySelector('[data-canvas="resid-sigma"]')!;
    this.opOverlayCanvas = this.el.querySelector('[data-canvas="opacity-overlay"]')!;
    this.opExcessCanvas = this.el.querySelector('[data-canvas="opacity-excess"]')!;
    this.tpCanvas = this.el.querySelector('[data-canvas="tp-profile"]')!;
    this.eclipseCanvas = this.el.querySelector('[data-canvas="eclipse-emission"]')!;
    this.snCanvas = this.el.querySelector('[data-canvas="transit-sn"]')!;
    this.renderColdSkeletons();
  }

  private renderColdSkeletons(): void {
    this.kpiStripEl.innerHTML = `<div style="grid-column: 1 / -1;">${renderSkeletonCardStack({
      label: 'Loading JWST exoplanet spectroscopy KPIs',
      cards: [{ titleWidth: 44, lineWidths: [82, 62], compact: true }],
    })}</div>`;
    this.speciesTableBodyEl.innerHTML = `<tr><td colspan="8">${renderSkeletonLines({
      label: 'Loading molecular species detection budget',
      widths: [60, 86, 70],
      includeTitle: true,
      compact: true,
    })}</td></tr>`;
    this.speciesChipBarEl.innerHTML = renderSkeletonLines({
      label: 'Loading molecular opacity toggles',
      widths: [84],
      compact: true,
    });
    if (!this.benchmarks) {
      this.benchTableBodyEl.innerHTML = `<tr><td colspan="6">${renderSkeletonLines({
        label: 'Loading JWST exoplanet benchmarks',
        widths: [58, 84, 68],
        includeTitle: true,
        compact: true,
      })}</td></tr>`;
    }
  }

  private bindEvents(): void {
    this.el.addEventListener('click', (e) => {
      if (this.destroyed) return;
      if (e.target === this.el) this.close();
    });
    this.el.querySelector('[data-action="close"]')?.addEventListener('click', () => {
      if (!this.destroyed) this.close();
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (this.destroyed) return;
        const next = btn.dataset.tab as ExoplanetTabId | undefined;
        if (!next || !VALID_EXO_TABS.has(next) || next === this.activeTab) return;
        this.activeTab = next;
        uisfx.play('select');
        this.syncTabButtons();
        this.scheduleRedraw();
      });
    });

    this.presetSelect?.addEventListener('change', () => {
      if (this.destroyed) return;
      const next = this.presetSelect.value as ExoplanetPresetId;
      if (!Object.prototype.hasOwnProperty.call(PRESET_DEFAULTS, next)) {
        this.presetSelect.value = this.preset;
        return;
      }
      this.applyPreset(next);
    });

    this.instSelect?.addEventListener('change', () => {
      if (this.destroyed) return;
      const next = this.instSelect.value as JwstInstrumentId;
      if (!VALID_JWST_INSTRUMENTS.has(next)) {
        this.instSelect.value = this.instrument;
        return;
      }
      this.instrument = next;
      uisfx.play('select');
      this.scheduleFetch();
    });

    this.bgSelect?.addEventListener('change', () => {
      if (this.destroyed) return;
      const next = this.bgSelect.value as BackgroundGasId;
      if (!VALID_BG_GASES.has(next)) {
        this.bgSelect.value = this.bgGas;
        return;
      }
      this.bgGas = next;
      uisfx.play('select');
      this.scheduleFetch();
    });

    const bindSlider = (name: string, min: number, max: number, onChange: (val: number) => void) => {
      const input = this.el.querySelector<HTMLInputElement>(`[data-slider="${name}"]`);
      if (!input) return;
      input.addEventListener('input', () => {
        if (this.destroyed) return;
        const parsed = Number(input.value);
        if (!Number.isFinite(parsed)) return;
        onChange(clampFinite(parsed, min, max, min));
        this.syncSliderLabels();
        this.scheduleFetch();
      });
    };

    bindSlider('teq', 200, 2800, (v) => { this.tEq = v; });
    bindSlider('gammag', 0.1, 4.0, (v) => { this.gammaG = v; });
    bindSlider('pcloud', -5.0, 1.0, (v) => { this.logPCloud = v; });
    bindSlider('haze', 0.5, 50.0, (v) => { this.hazeFactor = v; });
    bindSlider('ntr', 1, 50, (v) => { this.nTransits = Math.max(1, Math.min(50, Math.round(v))); });
    bindSlider('h2o', -9.0, -1.0, (v) => { this.logH2o = v; });
    bindSlider('co2', -9.0, -1.0, (v) => { this.logCo2 = v; });
    bindSlider('ch4', -9.0, -1.0, (v) => { this.logCh4 = v; });
    bindSlider('so2', -10.0, -3.0, (v) => { this.logSo2 = v; });
    bindSlider('o3', -12.0, -3.5, (v) => { this.logO3 = v; });
    bindSlider('co', -9.0, -1.0, (v) => { this.logCo = v; });

    this.el.querySelector<HTMLInputElement>('[data-toggle="errbars"]')?.addEventListener('change', (e) => {
      if (this.destroyed) return;
      this.showErrorBars = (e.target as HTMLInputElement).checked;
      this.redrawActiveTab();
    });
    this.el.querySelector<HTMLInputElement>('[data-toggle="callouts"]')?.addEventListener('change', (e) => {
      if (this.destroyed) return;
      this.showCallouts = (e.target as HTMLInputElement).checked;
      this.redrawActiveTab();
    });
    this.el.querySelector<HTMLInputElement>('[data-toggle="zoom-inst"]')?.addEventListener('change', (e) => {
      if (this.destroyed) return;
      this.zoomToBandpass = (e.target as HTMLInputElement).checked;
      this.redrawActiveTab();
    });

    this.el.querySelector('[data-action="export-csv"]')?.addEventListener('click', () => {
      if (!this.destroyed) void this.triggerExport('csv');
    });
    this.el.querySelector('[data-action="export-latex"]')?.addEventListener('click', () => {
      if (!this.destroyed) void this.triggerExport('latex');
    });
    this.el.querySelector('[data-action="export-bibtex"]')?.addEventListener('click', () => {
      if (!this.destroyed) void this.triggerExport('bibtex');
    });

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        if (!this.destroyed && this.openFlag) this.redrawActiveTab();
      });
      const mainEl = this.el.querySelector('.exospec-main');
      if (mainEl) this._roTargetEl = mainEl;
    }

    this.syncSliderInputs();
    this.syncSliderLabels();
  }

  private applyPreset(id: ExoplanetPresetId): void {
    if (!Object.prototype.hasOwnProperty.call(PRESET_DEFAULTS, id)) return;
    const def = PRESET_DEFAULTS[id];
    this.preset = id;
    if (this.presetSelect) this.presetSelect.value = id;
    this.instrument = def.instrument;
    if (this.instSelect) this.instSelect.value = def.instrument;
    this.bgGas = def.bg;
    if (this.bgSelect) this.bgSelect.value = def.bg;
    this.tEq = def.tEq;
    this.gammaG = def.gammaG;
    this.logPCloud = def.logPCloud;
    this.hazeFactor = def.haze;
    this.nTransits = def.nTransits;
    this.logH2o = def.logH2o;
    this.logCo2 = def.logCo2;
    this.logCh4 = def.logCh4;
    this.logCo = def.logCo;
    this.logSo2 = def.logSo2;
    this.logO3 = def.logO3;
    this.syncSliderInputs();
    this.syncSliderLabels();
    uisfx.play('select');
    this.scheduleFetch();
  }

  private syncSliderInputs(): void {
    const set = (name: string, val: number) => {
      const el = this.el.querySelector<HTMLInputElement>(`[data-slider="${name}"]`);
      if (el) el.value = String(val);
    };
    set('teq', this.tEq);
    set('gammag', this.gammaG);
    set('pcloud', this.logPCloud);
    set('haze', this.hazeFactor);
    set('ntr', this.nTransits);
    set('h2o', this.logH2o);
    set('co2', this.logCo2);
    set('ch4', this.logCh4);
    set('so2', this.logSo2);
    set('o3', this.logO3);
    set('co', this.logCo);
    if (this.bgSelect) this.bgSelect.value = this.bgGas;
  }

  private syncSliderLabels(): void {
    const set = (key: string, txt: string) => {
      const el = this.el.querySelector(`[data-val="${key}"]`);
      if (el) el.textContent = txt;
    };
    const pBar = Number.isFinite(this.logPCloud) ? Math.pow(10, clampFinite(this.logPCloud, -5, 1, -0.82)) : NaN;
    const pStr = !Number.isFinite(pBar)
      ? '\u2014'
      : pBar >= 0.1
        ? `${pBar.toFixed(2)} bar`
        : `${(pBar * 1000).toFixed(pBar >= 0.001 ? 1 : 2)} mbar`;
    set('teq', Number.isFinite(this.tEq) ? `${Math.round(this.tEq)} K` : '\u2014');
    set('gammag', `${safeFixed(this.gammaG, 2)}${Number.isFinite(this.gammaG) && this.gammaG > 1.73 ? ' (Inv)' : ''}`);
    set('pcloud', pStr);
    set('haze', `${safeFixed(this.hazeFactor, 1)}×`);
    set('ntr', Number.isFinite(this.nTransits) ? `${this.nTransits}` : '\u2014');
    set('h2o', safeFixed(this.logH2o, 2));
    set('co2', safeFixed(this.logCo2, 2));
    set('ch4', safeFixed(this.logCh4, 2));
    set('so2', safeFixed(this.logSo2, 2));
    set('o3', safeFixed(this.logO3, 2));
    set('co', safeFixed(this.logCo, 2));
  }

  private syncTabButtons(): void {
    syncRovingTablistState(Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-tab]')), (btn) => btn.dataset.tab === this.activeTab);
    this.el.querySelectorAll<HTMLElement>('[data-panel]').forEach((panel) => {
      const active = panel.dataset.panel === this.activeTab;
      panel.classList.toggle('active', active);
      panel.hidden = !active;
    });
  }

  private buildRequestPayload(): Record<string, unknown> {
    return {
      preset: Object.prototype.hasOwnProperty.call(PRESET_DEFAULTS, this.preset) ? this.preset : 'wasp39b',
      instrument: VALID_JWST_INSTRUMENTS.has(this.instrument) ? this.instrument : 'nirspec_prism',
      background_gas: VALID_BG_GASES.has(this.bgGas) ? this.bgGas : 'h2_he',
      t_eq_k: clampFinite(this.tEq, 200, 2800, 1116),
      gamma_guillot: clampFinite(this.gammaG, 0.1, 4.0, 0.35),
      p_cloud_bar: Math.pow(10, clampFinite(this.logPCloud, -5.0, 1.0, -0.82)),
      haze_factor: clampFinite(this.hazeFactor, 0.5, 50.0, 2.0),
      n_transits: Math.max(1, Math.min(50, Math.round(clampFinite(this.nTransits, 1, 50, 1)))),
      log10_h2o: clampFinite(this.logH2o, -9.0, -1.0, -2.3),
      log10_co2: clampFinite(this.logCo2, -9.0, -1.0, -3.85),
      log10_ch4: clampFinite(this.logCh4, -9.0, -1.0, -7.0),
      log10_co: clampFinite(this.logCo, -9.0, -1.0, -2.5),
      log10_so2: clampFinite(this.logSo2, -10.0, -3.0, -4.85),
      log10_o3: clampFinite(this.logO3, -12.0, -3.5, -12.0),
    };
  }

  private scheduleFetch(): void {
    if (this.destroyed) return;
    if (this.fetchTimer !== null) window.clearTimeout(this.fetchTimer);
    this.fetchTimer = window.setTimeout(() => {
      this.fetchTimer = null;
      if (!this.destroyed) void this.refreshAll(false);
    }, 60);
  }

  private async refreshAll(loadBenchmarks: boolean): Promise<void> {
    if (this.destroyed) return;
    this.abortCtrl?.abort();
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;
    this.needsRefresh = false;
    const seq = ++this.reqSeq;
    if (this.statusEl) this.statusEl.textContent = 'Running RT…';
    if (!this.data) {
      this.renderColdSkeletons();
    }
    try {
      const needBenchmarks = loadBenchmarks || !this.benchmarks;
      const analyzePromise = fetch(`${API_BASE}/api/exoplanet/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify(this.buildRequestPayload()),
      }).then(async (r) => {
        if (this.destroyed || ctrl.signal.aborted || seq !== this.reqSeq) return null;
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const parsed: unknown = await r.json();
        if (!isValidAnalyzeResult(parsed)) {
          throw new Error('Invalid exoplanet analysis response payload');
        }
        return parsed;
      });

      const benchPromise = needBenchmarks
        ? fetch(`${API_BASE}/api/exoplanet/benchmarks`, { signal: ctrl.signal }).then(async (r) => {
            if (this.destroyed || ctrl.signal.aborted || seq !== this.reqSeq) return null;
            if (!r.ok) throw new Error(`HTTP ${r.status}`);
            const parsed: unknown = await r.json();
            if (!isValidBenchmarksBundle(parsed)) {
              throw new Error('Invalid JWST benchmarks response payload');
            }
            return parsed;
          })
        : Promise.resolve(this.benchmarks);

      const [analyzeRes, benchRes] = await Promise.allSettled([analyzePromise, benchPromise]);
      if (this.destroyed || ctrl.signal.aborted || seq !== this.reqSeq) return;

      if (benchRes.status === 'fulfilled' && benchRes.value) {
        this.benchmarks = benchRes.value;
        this.renderBenchmarksTable();
      } else if (benchRes.status === 'rejected' && !this.benchmarks && this.benchTableBodyEl) {
        this.benchTableBodyEl.innerHTML = `<tr><td colspan="6">JWST benchmarks unavailable.</td></tr>`;
      }

      if (analyzeRes.status === 'fulfilled' && analyzeRes.value) {
        this.data = analyzeRes.value;
        const shortName =
          typeof this.data.preset_name === 'string' && this.data.preset_name.length > 0
            ? this.data.preset_name.split('(')[0].trim()
            : this.preset;
        if (this.statusEl) {
          this.statusEl.textContent = `${shortName}\u2003${safeFixed(this.data.elapsed_ms, 1)} ms`;
        }
        this.renderKpis(this.data);
        this.renderSpeciesTable(this.data);
        this.renderSpeciesChipBar(this.data);
        if (this.benchmarks) this.renderBenchmarksTable();
        this.redrawActiveTab();
      } else if (analyzeRes.status === 'rejected') {
        const err = analyzeRes.reason;
        if (isAbortError(err)) return;
        const msg = err instanceof Error ? err.message : String(err);
        if (this.statusEl) this.statusEl.textContent = `Error: ${msg}`;
        if (!this.data) {
          if (this.kpiStripEl) this.kpiStripEl.innerHTML = '';
          if (this.speciesTableBodyEl) {
            this.speciesTableBodyEl.innerHTML = `<tr><td colspan="8">Radiative transfer spectrum unavailable.</td></tr>`;
          }
          if (this.speciesChipBarEl) this.speciesChipBarEl.innerHTML = '';
        }
      }
    } finally {
      if (this.abortCtrl === ctrl) this.abortCtrl = null;
    }
  }

  private async triggerExport(format: 'csv' | 'latex' | 'bibtex'): Promise<void> {
    if (this.destroyed) return;
    this.exportAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.exportAbortCtrl = ctrl;
    try {
      const resp = await fetch(`${API_BASE}/api/exoplanet/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({
          format,
          params: this.buildRequestPayload(),
        }),
      });
      if (this.destroyed || ctrl.signal.aborted) return;
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const payload: unknown = await resp.json();
      if (this.destroyed || ctrl.signal.aborted) return;
      if (
        !isRecord(payload) ||
        typeof payload.filename !== 'string' ||
        payload.filename.trim().length === 0 ||
        typeof payload.content !== 'string'
      ) {
        throw new Error('Invalid export response payload');
      }
      const mime = format === 'csv' ? 'text/csv;charset=utf-8' : 'text/plain;charset=utf-8';
      downloadTextFile(payload.content, payload.filename, mime);
      this.opts.onNotify?.(`Exported ${payload.filename}`, 'Exoplanet Spectroscopy');
    } catch (err) {
      if (this.destroyed || ctrl.signal.aborted || isAbortError(err)) return;
      const msg = err instanceof Error ? err.message : String(err);
      this.opts.onNotify?.(`Export failed: ${msg}`, 'Exoplanet Spectroscopy');
    } finally {
      if (this.exportAbortCtrl === ctrl) this.exportAbortCtrl = null;
    }
  }

  private renderKpis(d: ExoplanetSpecResult): void {
    if (!this.kpiStripEl) return;
    const species = Array.isArray(d.species_breakdown) ? d.species_breakdown : [];
    const topDet = [...species].sort(
      (a, b) =>
        (Number.isFinite(b.detection_sigma) ? b.detection_sigma : -Infinity) -
        (Number.isFinite(a.detection_sigma) ? a.detection_sigma : -Infinity),
    )[0];
    const radiusStr =
      Number.isFinite(d.r_p_rjup) && d.r_p_rjup >= 0.45
        ? `${safeFixed(d.r_p_rjup, 2)} <i>R</i><sub>Jup</sub>`
        : `${safeFixed(d.r_p_rearth, 2)} <i>R</i><sub>⊕</sub>`;
    const pCloudStr =
      !Number.isFinite(d.p_cloud_bar) || d.p_cloud_bar < 0
        ? '—'
        : d.p_cloud_bar >= 0.1
          ? `${d.p_cloud_bar.toFixed(2)} bar`
          : `${(d.p_cloud_bar * 1000).toFixed(d.p_cloud_bar >= 0.001 ? 1 : 2)} mbar`;
    const nTrDisplay = Number.isFinite(d.n_transits) ? d.n_transits : '—';

    this.kpiStripEl.innerHTML = `
      <div class="exospec-kpi">
        <span class="exospec-kpi-label">${formatMathHtml('Scale Height $H$ & $\\mu$')}</span>
        <span class="exospec-kpi-val mono">${safeFixed(d.scale_height_km, 1)} km</span>
        <span class="exospec-kpi-sub">μ = ${safeFixed(d.mean_mol_weight_amu, 2)} amu\u2003g = ${safeFixed(d.surface_gravity_ms2, 1)} m/s<sup>2</sup></span>
      </div>
      <div class="exospec-kpi">
        <span class="exospec-kpi-label">${formatMathHtml('Baseline $(R_p/R_\\star)^2$')}</span>
        <span class="exospec-kpi-val mono">${safeRoundLocale(d.baseline_transit_ppm)} ppm</span>
        <span class="exospec-kpi-sub">${radiusStr}\u20031<i>H</i> = ${safeFixed(d.scale_height_signal_ppm, 1)} ppm</span>
      </div>
      <div class="exospec-kpi">
        <span class="exospec-kpi-label">Bandpass Amplitude</span>
        <span class="exospec-kpi-val mono">${safeFixed(d.transit_amplitude_ppm, 0)} ppm</span>
        <span class="exospec-kpi-sub"><i>P</i><sub>cloud</sub> = ${pCloudStr}\u2003Haze ${safeFixed(d.haze_factor, 1)}×</span>
      </div>
      <div class="exospec-kpi">
        <span class="exospec-kpi-label">Strongest Detection</span>
        <span class="exospec-kpi-val mono">${topDet ? `${speciesHtml(topDet.species_id)} ${safeFixed(topDet.detection_sigma, 1)}σ` : '—'}</span>
        <span class="exospec-kpi-sub">${nTrDisplay} transit${d.n_transits === 1 ? '' : 's'}\u2003χ<sup>2</sup><sub>ν</sub> = ${safeFixed(d.chi2_reduced, 2)}</span>
      </div>
      <div class="exospec-kpi">
        <span class="exospec-kpi-label">${formatMathHtml('Secondary Eclipse $F_p/F_\\star$')}</span>
        <span class="exospec-kpi-val mono">${safeFixed(d.peak_eclipse_ppm, 0)} ppm</span>
        <span class="exospec-kpi-sub">Peak\u2003Mean ${safeFixed(d.mean_eclipse_ppm, 0)} ppm</span>
      </div>
      <div class="exospec-kpi">
        <span class="exospec-kpi-label">${formatMathHtml('Brightness Temp $T_B$')}</span>
        <span class="exospec-kpi-val mono">${Number.isFinite(d.mean_brightness_temp_k) ? Math.round(d.mean_brightness_temp_k) : '—'} K</span>
        <span class="exospec-kpi-sub">${d.has_thermal_inversion ? 'Stratospheric Inversion' : 'Non-Inverted Guillot'}</span>
      </div>
    `;
  }

  private renderSpeciesTable(d: ExoplanetSpecResult): void {
    if (!this.speciesTableBodyEl) return;
    const t = getPlotTheme();
    const species = Array.isArray(d.species_breakdown) ? d.species_breakdown : [];
    const sorted = [...species].sort(
      (a, b) =>
        (Number.isFinite(b.detection_sigma) ? b.detection_sigma : -Infinity) -
        (Number.isFinite(a.detection_sigma) ? a.detection_sigma : -Infinity),
    );
    const metaEl = this.el.querySelector('[data-slot="species-meta"]');
    if (metaEl) {
      const det5 = sorted.filter((s) => Number.isFinite(s.detection_sigma) && s.detection_sigma >= 5.0).length;
      const nTrDisplay = Number.isFinite(d.n_transits) ? d.n_transits : '—';
      metaEl.textContent = `${det5} species >= 5σ (${nTrDisplay} transit${d.n_transits === 1 ? '' : 's'})`;
    }

    this.speciesTableBodyEl.innerHTML = sorted
      .map((sp) => {
        const col = speciesColor(sp.species_id, t);
        const tr5 = !Number.isFinite(sp.transits_for_5sigma)
          ? '—'
          : sp.transits_for_5sigma >= 999
            ? '> 999'
            : sp.transits_for_5sigma.toFixed(1);
        const sigVal = Number.isFinite(sp.detection_sigma) ? sp.detection_sigma : -Infinity;
        const sigClass = sigVal >= 5.0 ? 'exospec-sig-strong' : sigVal >= 3.0 ? 'exospec-sig-mid' : '';
        return `
          <tr>
            <td><span class="exospec-swatch" style="background:${col}"></span><strong>${speciesHtml(sp.species_id)}</strong></td>
            <td class="mono">${safeFixed(sp.log10_vmr, 2)}</td>
            <td class="mono">${safeFixed(sp.flagship_band_um, 2)} μm</td>
            <td class="mono">${safeFixed(sp.peak_feature_ppm, 1)}</td>
            <td class="mono ${sigClass}"><strong>${safeFixed(sp.detection_sigma, 1)}σ</strong></td>
            <td class="mono">${safeFixed(sp.detection_sigma_1tr, 1)}σ</td>
            <td class="mono">${tr5}</td>
            <td>${formatDetectionsHtml(sp.role_note)}</td>
          </tr>
        `;
      })
      .join('');
  }

  private renderSpeciesChipBar(d: ExoplanetSpecResult): void {
    if (!this.speciesChipBarEl) return;
    const t = getPlotTheme();
    const species = Array.isArray(d.species_breakdown) ? d.species_breakdown : [];
    this.speciesChipBarEl.innerHTML = species
      .map((sp) => {
        const active = this.isolatedSpecies.has(sp.species_id);
        const col = speciesColor(sp.species_id, t);
        return `
          <button type="button" class="exospec-chip ${active ? 'active' : ''}" data-cursor="pointer" aria-pressed="${active}" data-species-chip="${escapeHtml(sp.species_id)}">
            <span class="exospec-swatch" style="background:${col}"></span>
            <span>${speciesHtml(sp.species_id)}</span>
            <span class="mono exospec-chip-ppm">${safeFixed(sp.peak_feature_ppm, 0)} ppm</span>
          </button>
        `;
      })
      .join('');

    this.speciesChipBarEl.querySelectorAll<HTMLButtonElement>('[data-species-chip]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (this.destroyed) return;
        const sid = btn.dataset.speciesChip;
        if (!sid) return;
        if (this.isolatedSpecies.has(sid)) {
          if (this.isolatedSpecies.size > 1) this.isolatedSpecies.delete(sid);
        } else {
          this.isolatedSpecies.add(sid);
        }
        uisfx.play('select');
        if (this.data) {
          this.renderSpeciesChipBar(this.data);
          this.redrawActiveTab();
        }
      });
    });
  }

  private renderBenchmarksTable(): void {
    if (!this.benchmarks || !this.benchTableBodyEl || !Array.isArray(this.benchmarks.benchmarks)) return;
    this.benchTableBodyEl.innerHTML = this.benchmarks.benchmarks
      .map((b) => {
        const active = b.preset_id === this.preset;
        const tEqLabel = Number.isFinite(b.t_eq_k) ? `${Math.round(b.t_eq_k)} K` : '—';
        return `
          <tr class="exospec-bench-click ${active ? 'exospec-row-highlight' : ''}" data-cursor="pointer" data-load-preset="${escapeHtml(b.preset_id)}" tabindex="0" role="button" aria-pressed="${active}">
            <td><strong>${escapeHtml(b.planet_name)}</strong></td>
            <td class="mono">${formatRadiusLabelHtml(b.r_p_label)}</td>
            <td class="mono">${tEqLabel}</td>
            <td class="mono">${safeFixed(b.scale_height_km, 1)}</td>
            <td>${escapeHtml(b.instrument)}\u2003${formatDetectionsHtml(b.key_detections)}</td>
            <td>${escapeHtml(b.citation)}</td>
          </tr>
        `;
      })
      .join('');

    this.benchTableBodyEl.querySelectorAll<HTMLElement>('[data-load-preset]').forEach((row) => {
      const activate = () => {
        if (this.destroyed) return;
        const pid = row.dataset.loadPreset as ExoplanetPresetId | undefined;
        if (pid && Object.prototype.hasOwnProperty.call(PRESET_DEFAULTS, pid)) {
          this.applyPreset(pid);
        }
      };
      row.addEventListener('click', activate);
      row.addEventListener('keydown', (e: KeyboardEvent) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          activate();
        }
      });
    });
  }

  private redrawActiveTab(): void {
    if (this.destroyed || !this.data) return;
    const transBadge = this.el.querySelector('[data-slot="trans-badge"]');
    if (transBadge) {
      const shortInst =
        this.instrument === 'nirspec_g395h'
          ? 'NIRSpec G395H'
          : this.instrument === 'miri_lrs'
            ? 'MIRI LRS'
            : 'NIRSpec PRISM';
      transBadge.textContent = `${shortInst}\u2003${Number.isFinite(this.data.n_transits) ? this.data.n_transits : '—'} tr`;
    }
    const residBadge = this.el.querySelector('[data-slot="resid-badge"]');
    if (residBadge) {
      residBadge.textContent = `χ²/ν = ${safeFixed(this.data.chi2_reduced, 2)}\u2003Δχ² LOO`;
    }
    const tpBadge = this.el.querySelector('[data-slot="tp-badge"]');
    if (tpBadge) {
      tpBadge.textContent = this.data.has_thermal_inversion
        ? `Inversion (γ = ${safeFixed(this.data.gamma_guillot, 2)})`
        : `Non-Inverted (γ = ${safeFixed(this.data.gamma_guillot, 2)})`;
    }
    const eclBadge = this.el.querySelector('[data-slot="eclipse-badge"]');
    if (eclBadge) {
      const tbStr = Number.isFinite(this.data.mean_brightness_temp_k)
        ? Math.round(this.data.mean_brightness_temp_k)
        : '—';
      eclBadge.textContent = `Peak ${safeFixed(this.data.peak_eclipse_ppm, 0)} ppm\u2003Mean ${tbStr} K`;
    }

    if (this.activeTab === 'transmission') {
      this.drawTransmissionSpectrum(this.data);
      this.drawResidualsAndSigma(this.data);
    } else if (this.activeTab === 'opacity') {
      this.drawOpacityOverlay(this.data);
      this.drawOpacityExcess(this.data);
    } else if (this.activeTab === 'tp-eclipse') {
      this.drawTpProfile(this.data);
      this.drawSecondaryEclipse(this.data);
    } else if (this.activeTab === 'benchmarks') {
      this.drawMultiTransitSn(this.data);
    }
  }

  // ─── Tab 1 Left: JWST Transmission Spectrum ────────────────────────────────

  private drawTransmissionSpectrum(d: ExoplanetSpecResult): void {
    const setup = setupHiDpiCanvas(this.transCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const t = getPlotTheme();

    ctx.fillStyle = t.panelBg;
    ctx.fillRect(0, 0, w, h);

    const padL = 64;
    const padR = 18;
    const padT = 26;
    const padB = 42;
    const pw = Math.max(80, w - padL - padR);
    const ph = Math.max(80, h - padT - padB);

    const [instMin, instMax] = resolveInstrumentBandpass(d);
    const xMin = this.zoomToBandpass ? instMin * 0.96 : 0.5;
    const xMax = this.zoomToBandpass ? instMax * 1.03 : 12.0;
    const useLogX = !this.zoomToBandpass;

    const toX = (lam: number): number => {
      if (useLogX) {
        const f = (Math.log(Math.max(0.45, lam)) - Math.log(xMin)) / Math.max(1e-6, Math.log(xMax) - Math.log(xMin));
        return padL + f * pw;
      }
      return padL + ((lam - xMin) / Math.max(1e-6, xMax - xMin)) * pw;
    };

    const fullSpec = Array.isArray(d.spectrum)
      ? d.spectrum.filter(
          (p) =>
            Number.isFinite(p.wavelength_um) &&
            p.wavelength_um > 0 &&
            Number.isFinite(p.continuum_depth_ppm) &&
            Number.isFinite(p.transit_depth_ppm),
        )
      : [];
    if (fullSpec.length === 0) return;

    const visSpec = fullSpec.filter((p) => p.wavelength_um >= xMin && p.wavelength_um <= xMax);
    const activeSpec = visSpec.length > 2 ? visSpec : fullSpec;

    let yMin = Infinity;
    let yMax = -Infinity;
    for (const p of activeSpec) {
      if (p.continuum_depth_ppm < yMin) yMin = p.continuum_depth_ppm;
      if (p.transit_depth_ppm < yMin) yMin = p.transit_depth_ppm;
      if (p.transit_depth_ppm > yMax) yMax = p.transit_depth_ppm;
    }
    const mockPoints = Array.isArray(d.jwst_mock_points) ? d.jwst_mock_points : [];
    if (this.showErrorBars) {
      for (const pt of mockPoints) {
        if (
          !Number.isFinite(pt.wavelength_um) ||
          !Number.isFinite(pt.observed_depth_ppm) ||
          !Number.isFinite(pt.error_ppm)
        ) {
          continue;
        }
        if (pt.wavelength_um < xMin || pt.wavelength_um > xMax) continue;
        if (pt.observed_depth_ppm - pt.error_ppm < yMin) yMin = pt.observed_depth_ppm - pt.error_ppm;
        if (pt.observed_depth_ppm + pt.error_ppm > yMax) yMax = pt.observed_depth_ppm + pt.error_ppm;
      }
    }
    if (!Number.isFinite(yMin) || !Number.isFinite(yMax)) {
      yMin = 0;
      yMax = 100;
    }
    const span = Math.max(40, yMax - yMin);
    yMin -= span * 0.14;
    yMax += span * 0.24;

    const toY = (ppm: number): number => padT + ph * (1 - (ppm - yMin) / (yMax - yMin));

    // Shaded active JWST bandpass when unzoomed
    if (!this.zoomToBandpass) {
      const bx0 = toX(instMin);
      const bx1 = toX(instMax);
      ctx.fillStyle = t.isLight ? 'rgba(3, 105, 161, 0.07)' : 'rgba(56, 189, 248, 0.08)';
      ctx.fillRect(bx0, padT, Math.max(2, bx1 - bx0), ph);
    }

    // Grid & axes
    ctx.strokeStyle = t.grid;
    ctx.lineWidth = 1;
    const xTicks = useLogX
      ? [0.6, 1.0, 1.5, 2.0, 3.0, 4.0, 5.0, 7.0, 10.0, 12.0]
      : this.instrument === 'nirspec_g395h'
        ? [3.0, 3.3, 3.6, 3.9, 4.2, 4.5, 4.8, 5.1]
        : this.instrument === 'miri_lrs'
          ? [5.0, 6.0, 7.0, 8.0, 9.0, 10.0, 11.0, 12.0]
          : [0.6, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0, 4.5, 5.0];

    ctx.font = `500 10.5px ${UI_SANS}`;
    ctx.fillStyle = t.textMuted;
    ctx.textAlign = 'center';
    for (const xt of xTicks) {
      if (xt < xMin || xt > xMax) continue;
      const x = toX(xt);
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + ph);
      ctx.stroke();
      ctx.fillText(xt >= 10 ? xt.toFixed(0) : xt.toFixed(1), x, padT + ph + 15);
    }

    const nYTicks = 5;
    ctx.textAlign = 'right';
    for (let i = 0; i <= nYTicks; i++) {
      const val = yMin + (i / nYTicks) * (yMax - yMin);
      const y = toY(val);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + pw, y);
      ctx.stroke();
      ctx.fillText(Math.round(val).toLocaleString(), padL - 7, y + 3.5);
    }

    // Clip plot region
    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, pw, ph);
    ctx.clip();

    // Continuum (Cloud + Rayleigh + CIA) dashed curve
    ctx.strokeStyle = t.slate;
    ctx.lineWidth = 1.25;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    activeSpec.forEach((p, idx) => {
      const x = toX(p.wavelength_um);
      const y = toY(p.continuum_depth_ppm);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.setLineDash([]);

    // Shaded absorption area above continuum
    ctx.fillStyle = t.isLight ? 'rgba(3, 105, 161, 0.11)' : 'rgba(56, 189, 248, 0.14)';
    ctx.beginPath();
    activeSpec.forEach((p, idx) => {
      const x = toX(p.wavelength_um);
      const y = toY(p.transit_depth_ppm);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    for (let i = activeSpec.length - 1; i >= 0; i--) {
      const p = activeSpec[i];
      ctx.lineTo(toX(p.wavelength_um), toY(p.continuum_depth_ppm));
    }
    ctx.closePath();
    ctx.fill();

    // Full transmission model curve
    ctx.strokeStyle = t.cyan;
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    activeSpec.forEach((p, idx) => {
      const x = toX(p.wavelength_um);
      const y = toY(p.transit_depth_ppm);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Mock JWST data points with error bars
    if (this.showErrorBars) {
      ctx.strokeStyle = t.isLight ? 'rgba(17, 19, 24, 0.58)' : 'rgba(244, 245, 247, 0.65)';
      ctx.fillStyle = t.isLight ? '#111318' : '#f8fafc';
      ctx.lineWidth = 1.1;
      for (const pt of mockPoints) {
        if (
          !Number.isFinite(pt.wavelength_um) ||
          !Number.isFinite(pt.observed_depth_ppm) ||
          !Number.isFinite(pt.error_ppm)
        ) {
          continue;
        }
        if (pt.wavelength_um < xMin || pt.wavelength_um > xMax) continue;
        const cx = toX(pt.wavelength_um);
        const cy = toY(pt.observed_depth_ppm);
        const yTop = toY(pt.observed_depth_ppm + pt.error_ppm);
        const yBot = toY(pt.observed_depth_ppm - pt.error_ppm);
        ctx.beginPath();
        ctx.moveTo(cx, yTop);
        ctx.lineTo(cx, yBot);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(cx, cy, 2.3, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Molecular band callouts (smart non-overlapping placement)
    if (this.showCallouts) {
      const featureDefs: Array<{ lam: number; id: string; label: string; minSigma: number }> = [
        { lam: 0.59, id: 'na', label: 'Na 0.59', minSigma: 1.5 },
        { lam: 0.77, id: 'k', label: 'K 0.77', minSigma: 1.5 },
        { lam: 1.40, id: 'h2o', label: 'H2O 1.4', minSigma: 2.0 },
        { lam: 1.90, id: 'h2o', label: 'H2O 1.9', minSigma: 2.5 },
        { lam: 2.72, id: 'h2o', label: 'H2O 2.7', minSigma: 2.0 },
        { lam: 3.31, id: 'ch4', label: 'CH4 3.3', minSigma: 1.5 },
        { lam: 4.05, id: 'so2', label: 'SO2 4.05', minSigma: 1.8 },
        { lam: 4.30, id: 'co2', label: 'CO2 4.3', minSigma: 1.5 },
        { lam: 4.67, id: 'co', label: 'CO 4.67', minSigma: 1.8 },
        { lam: 6.25, id: 'h2o', label: 'H2O 6.2', minSigma: 1.5 },
        { lam: 7.35, id: 'so2', label: 'SO2 7.3', minSigma: 1.5 },
        { lam: 7.66, id: 'ch4', label: 'CH4 7.7', minSigma: 1.5 },
        { lam: 9.60, id: 'o3', label: 'O3 9.6', minSigma: 1.2 },
        { lam: 10.50, id: 'nh3', label: 'NH3 10.5', minSigma: 1.5 },
      ];
      const spMap = new Map(d.species_breakdown.map((s) => [s.species_id, s]));
      const placedBoxes: Array<{ x0: number; x1: number; y0: number; y1: number }> = [];

      ctx.font = `600 10px ${UI_SANS}`;
      for (const f of featureDefs) {
        if (f.lam < xMin + 0.04 || f.lam > xMax - 0.04) continue;
        const sp = spMap.get(f.id);
        if (!sp || (sp.detection_sigma < f.minSigma && sp.peak_feature_ppm < 35)) continue;
        // Find model depth near f.lam
        let bestP = activeSpec[0];
        let bestDist = Infinity;
        for (const p of activeSpec) {
          const dist = Math.abs(p.wavelength_um - f.lam);
          if (dist < bestDist) {
            bestDist = dist;
            bestP = p;
          }
        }
        const fx = toX(f.lam);
        const fy = toY(bestP.transit_depth_ppm);
        const col = speciesColor(f.id, t);
        const pillText = f.label
          .replace('H2O', 'H₂O')
          .replace('CO2', 'CO₂')
          .replace('SO2', 'SO₂')
          .replace('CH4', 'CH₄')
          .replace('NH3', 'NH₃')
          .replace('O3', 'O₃');
        const tw = ctx.measureText(pillText).width + 10;
        const th = 16;

        let lx = Math.max(padL + 4, Math.min(padL + pw - tw - 4, fx - tw / 2));
        let ly = Math.max(padT + 4, fy - th - 12);

        // Bump upward or sideways if overlapping existing pill
        for (let attempt = 0; attempt < 4; attempt++) {
          const overlaps = placedBoxes.some(
            (b) => !(lx + tw + 2 < b.x0 || lx - 2 > b.x1 || ly + th + 2 < b.y0 || ly - 2 > b.y1),
          );
          if (!overlaps) break;
          ly = Math.max(padT + 4, ly - (th + 4));
          if (attempt === 2) lx = Math.min(padL + pw - tw - 4, lx + tw * 0.65);
        }
        const stillOverlaps = placedBoxes.some(
          (b) => !(lx + tw < b.x0 || lx > b.x1 || ly + th < b.y0 || ly > b.y1),
        );
        if (stillOverlaps) continue;

        placedBoxes.push({ x0: lx, x1: lx + tw, y0: ly, y1: ly + th });

        ctx.strokeStyle = col;
        ctx.lineWidth = 1;
        ctx.setLineDash([2, 2]);
        ctx.beginPath();
        ctx.moveTo(fx, fy - 2);
        ctx.lineTo(lx + tw / 2, ly + th);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.fillStyle = t.isLight ? 'rgba(255, 255, 255, 0.92)' : 'rgba(13, 16, 23, 0.92)';
        ctx.fillRect(lx, ly, tw, th);
        ctx.strokeStyle = col;
        ctx.strokeRect(lx, ly, tw, th);
        ctx.fillStyle = col;
        ctx.textAlign = 'center';
        ctx.fillText(pillText, lx + tw / 2, ly + 11.5);
      }
    }

    ctx.restore();

    // Frame border
    ctx.strokeStyle = t.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, pw, ph);

    // Axis labels
    drawMathText(ctx, 'Wavelength λ (μm)', padL + pw / 2, h - 10, {
      align: 'center',
      color: t.textSec,
      size: 11,
      weight: '600',
    });
    ctx.save();
    ctx.translate(15, padT + ph / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Transit Depth (R_p / R_★)^2 (ppm)', 0, 0, {
      align: 'center',
      color: t.textSec,
      size: 11,
      weight: '600',
    });
    ctx.restore();

    // Compact top-right legend
    ctx.font = `500 10px ${UI_SANS}`;
    ctx.textAlign = 'right';
    ctx.fillStyle = t.cyan;
    ctx.fillText('— Full RT Model', padL + pw - 6, padT - 9);
    ctx.fillStyle = t.slate;
    ctx.fillText('--- Cloud/Rayleigh', padL + pw - 105, padT - 9);
  }

  // ─── Tab 1 Right: Fit Residuals + Per-Molecule Detection Significance ───────

  private drawResidualsAndSigma(d: ExoplanetSpecResult): void {
    const setup = setupHiDpiCanvas(this.residSigmaCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const t = getPlotTheme();

    ctx.fillStyle = t.panelBg;
    ctx.fillRect(0, 0, w, h);

    // Top 40%: Normalized residuals (Obs - Model) / sigma
    const padL = 52;
    const padR = 20;
    const topT = 20;
    const topH = Math.max(70, Math.floor(h * 0.34));
    const pw = Math.max(80, w - padL - padR);

    const [xMin, xMax] = resolveInstrumentBandpass(d);
    const toX = (lam: number) => padL + ((lam - xMin) / Math.max(1e-6, xMax - xMin)) * pw;
    const toYRes = (sig: number) => topT + topH * (0.5 - Math.max(-3.5, Math.min(3.5, sig)) / 7.2);

    // +/- 1 sigma shaded band
    ctx.fillStyle = t.isLight ? 'rgba(21, 128, 61, 0.09)' : 'rgba(74, 222, 128, 0.10)';
    ctx.fillRect(padL, toYRes(1), pw, toYRes(-1) - toYRes(1));

    ctx.strokeStyle = t.grid;
    ctx.lineWidth = 1;
    for (const sVal of [-2, 0, 2]) {
      const y = toYRes(sVal);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + pw, y);
      ctx.stroke();
    }

    ctx.font = `500 9.5px ${UI_SANS}`;
    ctx.fillStyle = t.textMuted;
    ctx.textAlign = 'right';
    ctx.fillText('+2σ', padL - 5, toYRes(2) + 3);
    ctx.fillText('0', padL - 5, toYRes(0) + 3);
    ctx.fillText('−2σ', padL - 5, toYRes(-2) + 3);

    // Residual points
    const mockPts = Array.isArray(d.jwst_mock_points) ? d.jwst_mock_points : [];
    for (const pt of mockPts) {
      if (!Number.isFinite(pt.wavelength_um) || !Number.isFinite(pt.residual_sigma)) continue;
      const x = toX(pt.wavelength_um);
      const y = toYRes(pt.residual_sigma);
      const y0 = toYRes(0);
      ctx.strokeStyle = Math.abs(pt.residual_sigma) > 2.0 ? t.rose : t.cyan;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(x, y0);
      ctx.lineTo(x, y);
      ctx.stroke();
      ctx.fillStyle = Math.abs(pt.residual_sigma) > 2.0 ? t.rose : t.cyan;
      ctx.beginPath();
      ctx.arc(x, y, 2.1, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.strokeStyle = t.border;
    ctx.strokeRect(padL, topT, pw, topH);
    ctx.font = `600 10px ${UI_SANS}`;
    ctx.fillStyle = t.textSec;
    ctx.textAlign = 'left';
    ctx.fillText('Mock JWST Residuals (Obs − Model) / σ', padL + 4, topT - 6);

    // Bottom 56%: Per-molecule detection significance horizontal bar chart
    const botT = topT + topH + 34;
    const botB = 26;
    const botH = Math.max(90, h - botT - botB);

    const species = Array.isArray(d.species_breakdown) ? d.species_breakdown : [];
    const ranked = [...species]
      .filter((s) => Number.isFinite(s.detection_sigma))
      .sort((a, b) => b.detection_sigma - a.detection_sigma)
      .slice(0, 7);
    const maxSig = Math.max(8.0, finiteMax(ranked.map((s) => s.detection_sigma), 8.0)) * 1.15;

    const nTrDisplay = Number.isFinite(d.n_transits) ? d.n_transits : '—';
    ctx.font = `600 10px ${UI_SANS}`;
    ctx.fillStyle = t.textSec;
    ctx.textAlign = 'left';
    ctx.fillText(
      `Per-Molecule Detection Significance (${nTrDisplay} transit${d.n_transits === 1 ? '' : 's'})`,
      padL + 4,
      botT - 8,
    );

    const toBarX = (sig: number) => padL + (Math.min(maxSig, sig) / maxSig) * pw;

    // 3 sigma & 5 sigma reference lines (suppress 3 sigma label if too close to 5 sigma)
    const x3 = toBarX(3);
    const x5 = toBarX(5);
    const show3Label = x5 - x3 >= 22;
    for (const thresh of [3, 5]) {
      if (thresh < maxSig) {
        const tx = toBarX(thresh);
        ctx.strokeStyle = thresh === 5 ? t.emerald : t.amber;
        ctx.lineWidth = 1.1;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(tx, botT);
        ctx.lineTo(tx, botT + botH);
        ctx.stroke();
        ctx.setLineDash([]);
        if (thresh === 5 || show3Label) {
          ctx.font = `600 9.5px ${UI_SANS}`;
          ctx.fillStyle = thresh === 5 ? t.emerald : t.amber;
          ctx.textAlign = 'center';
          ctx.fillText(`${thresh}σ`, Math.max(padL + 10, tx), botT + botH + 13);
        }
      }
    }

    const rowH = botH / Math.max(1, ranked.length);
    ranked.forEach((sp, idx) => {
      const y = botT + idx * rowH + 3;
      const bh = Math.max(9, rowH - 6);
      const bw = Math.max(2, toBarX(sp.detection_sigma) - padL);
      const col = speciesColor(sp.species_id, t);

      ctx.fillStyle = t.isLight ? 'rgba(17, 19, 24, 0.05)' : 'rgba(255, 255, 255, 0.04)';
      ctx.fillRect(padL, y, pw, bh);

      ctx.fillStyle = col;
      ctx.fillRect(padL, y, bw, bh);

      ctx.font = `600 10.5px ${UI_SANS}`;
      ctx.fillStyle = t.text;
      ctx.textAlign = 'right';
      ctx.fillText(sp.formula_unicode, padL - 6, y + bh * 0.72);

      const labelTxt = `${sp.detection_sigma.toFixed(1)}σ`;
      ctx.font = `600 10px ${UI_SANS}`;
      if (bw > 44) {
        ctx.fillStyle = t.isLight ? '#ffffff' : '#090b10';
        ctx.textAlign = 'right';
        ctx.fillText(labelTxt, padL + bw - 5, y + bh * 0.72);
      } else {
        ctx.fillStyle = t.textSec;
        ctx.textAlign = 'left';
        ctx.fillText(labelTxt, padL + bw + 5, y + bh * 0.72);
      }
    });

    ctx.strokeStyle = t.border;
    ctx.strokeRect(padL, botT, pw, botH);
  }

  // ─── Tab 2 Left: Individual Species Transit Overlay ────────────────────────

  private drawOpacityOverlay(d: ExoplanetSpecResult): void {
    const setup = setupHiDpiCanvas(this.opOverlayCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const t = getPlotTheme();

    ctx.fillStyle = t.panelBg;
    ctx.fillRect(0, 0, w, h);

    const padL = 64;
    const padR = 16;
    const padT = 22;
    const padB = 42;
    const pw = Math.max(80, w - padL - padR);
    const ph = Math.max(80, h - padT - padB);

    const spec = Array.isArray(d.spectrum)
      ? d.spectrum.filter(
          (p) =>
            Number.isFinite(p.wavelength_um) &&
            p.wavelength_um > 0 &&
            Number.isFinite(p.continuum_depth_ppm) &&
            Number.isFinite(p.transit_depth_ppm),
        )
      : [];
    if (spec.length === 0) return;

    const xMin = 0.5;
    const xMax = 12.0;
    const toX = (lam: number) =>
      padL + ((Math.log(lam) - Math.log(xMin)) / (Math.log(xMax) - Math.log(xMin))) * pw;

    let yMin = Infinity;
    let yMax = -Infinity;
    for (const p of spec) {
      if (p.continuum_depth_ppm < yMin) yMin = p.continuum_depth_ppm;
      if (p.transit_depth_ppm > yMax) yMax = p.transit_depth_ppm;
    }
    if (!Number.isFinite(yMin) || !Number.isFinite(yMax)) {
      yMin = 0;
      yMax = 100;
    }
    const span = Math.max(30, yMax - yMin);
    yMin -= span * 0.1;
    yMax += span * 0.15;
    const toY = (ppm: number) => padT + ph * (1 - (ppm - yMin) / (yMax - yMin));

    // Grid
    ctx.strokeStyle = t.grid;
    ctx.lineWidth = 1;
    ctx.font = `500 10.5px ${UI_SANS}`;
    ctx.fillStyle = t.textMuted;
    ctx.textAlign = 'center';
    for (const xt of [0.6, 1.0, 1.5, 2.0, 3.0, 4.0, 5.0, 7.0, 10.0, 12.0]) {
      const x = toX(xt);
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + ph);
      ctx.stroke();
      ctx.fillText(xt >= 10 ? xt.toFixed(0) : xt.toFixed(1), x, padT + ph + 15);
    }
    ctx.textAlign = 'right';
    for (let i = 0; i <= 5; i++) {
      const val = yMin + (i / 5) * (yMax - yMin);
      const y = toY(val);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + pw, y);
      ctx.stroke();
      ctx.fillText(Math.round(val).toLocaleString(), padL - 7, y + 3.5);
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, pw, ph);
    ctx.clip();

    // Continuum baseline
    ctx.strokeStyle = t.slate;
    ctx.lineWidth = 1.25;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    spec.forEach((p, idx) => {
      const x = toX(p.wavelength_um);
      const y = toY(p.continuum_depth_ppm);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.setLineDash([]);

    // Individual active species isolated curves
    const species = Array.isArray(d.species_breakdown) ? d.species_breakdown : [];
    for (const sp of species) {
      if (
        !this.isolatedSpecies.has(sp.species_id) ||
        !Number.isFinite(sp.peak_feature_ppm) ||
        sp.peak_feature_ppm < 1.0 ||
        !Array.isArray(sp.isolated_depth_ppm)
      ) {
        continue;
      }
      const col = speciesColor(sp.species_id, t);
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      let started = false;
      d.spectrum.forEach((p, idx) => {
        const val = sp.isolated_depth_ppm[idx];
        if (!Number.isFinite(p.wavelength_um) || p.wavelength_um <= 0 || !Number.isFinite(val)) return;
        const x = toX(p.wavelength_um);
        const y = toY(val);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      });
      ctx.stroke();
    }

    // Full combined spectrum envelope (subtle crisp line on top)
    ctx.strokeStyle = t.isLight ? 'rgba(17, 19, 24, 0.72)' : 'rgba(255, 255, 255, 0.75)';
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    spec.forEach((p, idx) => {
      const x = toX(p.wavelength_um);
      const y = toY(p.transit_depth_ppm);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    ctx.restore();
    ctx.strokeStyle = t.border;
    ctx.strokeRect(padL, padT, pw, ph);

    drawMathText(ctx, 'Wavelength λ (μm, log scale)', padL + pw / 2, h - 10, {
      align: 'center',
      color: t.textSec,
      size: 11,
      weight: '600',
    });
    ctx.save();
    ctx.translate(15, padT + ph / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Isolated Transit Depth (ppm)', 0, 0, {
      align: 'center',
      color: t.textSec,
      size: 11,
      weight: '600',
    });
    ctx.restore();
  }

  // ─── Tab 2 Right: Feature Excess Above Continuum ───────────────────────────

  private drawOpacityExcess(d: ExoplanetSpecResult): void {
    const setup = setupHiDpiCanvas(this.opExcessCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const t = getPlotTheme();

    ctx.fillStyle = t.panelBg;
    ctx.fillRect(0, 0, w, h);

    const padL = 58;
    const padR = 16;
    const padT = 22;
    const padB = 42;
    const pw = Math.max(80, w - padL - padR);
    const ph = Math.max(80, h - padT - padB);

    if (!Array.isArray(d.spectrum) || d.spectrum.length === 0) return;

    const xMin = 0.5;
    const xMax = 12.0;
    const toX = (lam: number) =>
      padL + ((Math.log(lam) - Math.log(xMin)) / (Math.log(xMax) - Math.log(xMin))) * pw;

    const species = Array.isArray(d.species_breakdown) ? d.species_breakdown : [];
    const activeSp = species.filter(
      (sp) =>
        this.isolatedSpecies.has(sp.species_id) &&
        Number.isFinite(sp.peak_feature_ppm) &&
        sp.peak_feature_ppm >= 1.0 &&
        Array.isArray(sp.excess_ppm),
    );
    const yMax = Math.max(30, finiteMax(activeSp.map((s) => s.peak_feature_ppm), 30)) * 1.15;
    const toY = (ppm: number) => padT + ph * (1 - ppm / yMax);

    ctx.strokeStyle = t.grid;
    ctx.lineWidth = 1;
    ctx.font = `500 10.5px ${UI_SANS}`;
    ctx.fillStyle = t.textMuted;
    ctx.textAlign = 'center';
    for (const xt of [0.6, 1.0, 1.5, 2.0, 3.0, 4.0, 5.0, 7.0, 10.0, 12.0]) {
      const x = toX(xt);
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + ph);
      ctx.stroke();
      ctx.fillText(xt >= 10 ? xt.toFixed(0) : xt.toFixed(1), x, padT + ph + 15);
    }
    ctx.textAlign = 'right';
    for (let i = 0; i <= 5; i++) {
      const val = (i / 5) * yMax;
      const y = toY(val);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + pw, y);
      ctx.stroke();
      ctx.fillText(Math.round(val).toString(), padL - 7, y + 3.5);
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, pw, ph);
    ctx.clip();

    for (const sp of activeSp) {
      const col = speciesColor(sp.species_id, t);
      const pts: Array<{ x: number; y: number }> = [];
      d.spectrum.forEach((p, idx) => {
        const val = sp.excess_ppm[idx];
        if (!Number.isFinite(p.wavelength_um) || p.wavelength_um <= 0 || !Number.isFinite(val)) return;
        pts.push({ x: toX(p.wavelength_um), y: toY(val) });
      });
      if (pts.length === 0) continue;

      ctx.fillStyle = col;
      ctx.globalAlpha = t.isLight ? 0.14 : 0.18;
      ctx.beginPath();
      ctx.moveTo(pts[0].x, toY(0));
      for (const pt of pts) {
        ctx.lineTo(pt.x, pt.y);
      }
      ctx.lineTo(pts[pts.length - 1].x, toY(0));
      ctx.closePath();
      ctx.fill();

      ctx.globalAlpha = 1.0;
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      pts.forEach((pt, idx) => {
        if (idx === 0) ctx.moveTo(pt.x, pt.y);
        else ctx.lineTo(pt.x, pt.y);
      });
      ctx.stroke();
    }

    ctx.restore();
    ctx.strokeStyle = t.border;
    ctx.strokeRect(padL, padT, pw, ph);

    drawMathText(ctx, 'Wavelength λ (μm, log scale)', padL + pw / 2, h - 10, {
      align: 'center',
      color: t.textSec,
      size: 11,
      weight: '600',
    });
    ctx.save();
    ctx.translate(15, padT + ph / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Feature Excess ΔD (ppm)', 0, 0, {
      align: 'center',
      color: t.textSec,
      size: 11,
      weight: '600',
    });
    ctx.restore();
  }

  // ─── Tab 3 Left: Guillot (2010) T(P) Profile ───────────────────────────────

  private drawTpProfile(d: ExoplanetSpecResult): void {
    const setup = setupHiDpiCanvas(this.tpCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const t = getPlotTheme();

    ctx.fillStyle = t.panelBg;
    ctx.fillRect(0, 0, w, h);

    const padL = 64;
    const padR = 20;
    const padT = 22;
    const padB = 42;
    const pw = Math.max(80, w - padL - padR);
    const ph = Math.max(80, h - padT - padB);

    const tpPoints = Array.isArray(d.tp_profile)
      ? d.tp_profile.filter((pt) => Number.isFinite(pt.temperature_k) && Number.isFinite(pt.pressure_bar) && pt.pressure_bar > 0)
      : [];
    if (tpPoints.length === 0) return;

    let tMin = Infinity;
    let tMax = -Infinity;
    for (const pt of tpPoints) {
      if (pt.temperature_k < tMin) tMin = pt.temperature_k;
      if (pt.temperature_k > tMax) tMax = pt.temperature_k;
    }
    if (!Number.isFinite(tMin) || !Number.isFinite(tMax)) {
      tMin = 200;
      tMax = 1500;
    }
    const tSpan = Math.max(150, tMax - tMin);
    tMin = Math.max(0, tMin - tSpan * 0.14);
    tMax = tMax + tSpan * 0.14;

    const logPMin = -7.0; // top of atmosphere (y = padT)
    const logPMax = 2.0;  // deep interior (y = padT + ph)
    const toX = (tk: number) => padL + ((tk - tMin) / (tMax - tMin)) * pw;
    const toY = (pBar: number) => padT + ((Math.log10(Math.max(1e-8, pBar)) - logPMin) / (logPMax - logPMin)) * ph;

    // Shaded opaque grey cloud deck region (P >= P_cloud)
    const hasValidCloud = Number.isFinite(d.p_cloud_bar) && d.p_cloud_bar > 0;
    const yCloud = hasValidCloud ? toY(d.p_cloud_bar) : padT + ph + 1;
    if (hasValidCloud && yCloud < padT + ph) {
      ctx.fillStyle = t.isLight ? 'rgba(71, 85, 105, 0.14)' : 'rgba(148, 163, 184, 0.14)';
      ctx.fillRect(padL, Math.max(padT, yCloud), pw, padT + ph - Math.max(padT, yCloud));
    }

    // Grid
    ctx.strokeStyle = t.grid;
    ctx.lineWidth = 1;
    ctx.font = `500 10.5px ${UI_SANS}`;
    ctx.fillStyle = t.textMuted;
    ctx.textAlign = 'center';
    for (let i = 0; i <= 5; i++) {
      const tv = tMin + (i / 5) * (tMax - tMin);
      const x = toX(tv);
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + ph);
      ctx.stroke();
      ctx.fillText(Math.round(tv).toString(), x, padT + ph + 15);
    }

    const supDigits: Record<number, string> = {
      [-7]: '10⁻⁷',
      [-5]: '10⁻⁵',
      [-3]: '10⁻³',
      [-1]: '10⁻¹',
      0: '1',
      2: '10²',
    };
    ctx.textAlign = 'right';
    for (const lp of [-7, -5, -3, -1, 0, 2]) {
      const y = padT + ((lp - logPMin) / (logPMax - logPMin)) * ph;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + pw, y);
      ctx.stroke();
      ctx.fillText(supDigits[lp] ?? `10^${lp}`, padL - 7, y + 3.5);
    }

    // T_eq vertical reference line
    if (Number.isFinite(d.t_eq_k)) {
      const xTeq = toX(d.t_eq_k);
      if (xTeq >= padL && xTeq <= padL + pw) {
        ctx.strokeStyle = t.amber;
        ctx.lineWidth = 1.2;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(xTeq, padT);
        ctx.lineTo(xTeq, padT + ph);
        ctx.stroke();
        ctx.setLineDash([]);
        drawMathText(ctx, `T_eq = ${Math.round(d.t_eq_k)} K`, Math.min(xTeq + 5, padL + pw - 82), padT + 14, {
          align: 'left',
          color: t.amber,
          size: 10,
          weight: '600',
        });
      }
    }

    // Cloud deck top boundary
    if (hasValidCloud && yCloud >= padT && yCloud <= padT + ph) {
      ctx.strokeStyle = t.slate;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 3]);
      ctx.beginPath();
      ctx.moveTo(padL, yCloud);
      ctx.lineTo(padL + pw, yCloud);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.font = `600 10px ${UI_SANS}`;
      ctx.fillStyle = t.textSec;
      ctx.textAlign = 'right';
      ctx.fillText(`Cloud Top (${safePrecision(d.p_cloud_bar, 2)} bar)`, padL + pw - 6, Math.max(padT + 14, yCloud - 5));
    }

    // Photosphere marker (median P_phot in bandpass)
    const [instMin, instMax] = resolveInstrumentBandpass(d);
    const phots = (Array.isArray(d.spectrum) ? d.spectrum : [])
      .filter(
        (p) =>
          Number.isFinite(p.wavelength_um) &&
          p.wavelength_um >= instMin &&
          p.wavelength_um <= instMax &&
          Number.isFinite(p.photosphere_p_bar) &&
          p.photosphere_p_bar > 0,
      )
      .map((p) => p.photosphere_p_bar)
      .sort((a, b) => a - b);
    if (phots.length > 0) {
      const medPhot = phots[Math.floor(phots.length / 2)];
      const yPhot = toY(medPhot);
      if (yPhot >= padT && yPhot <= padT + ph) {
        ctx.strokeStyle = t.emerald;
        ctx.lineWidth = 1.2;
        ctx.setLineDash([2, 3]);
        ctx.beginPath();
        ctx.moveTo(padL, yPhot);
        ctx.lineTo(padL + pw, yPhot);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.font = `600 10px ${UI_SANS}`;
        ctx.fillStyle = t.emerald;
        ctx.textAlign = 'left';
        ctx.fillText(`IR Photosphere (τ=2/3)`, padL + 6, Math.max(padT + 26, yPhot - 5));
      }
    }

    // T(P) curve
    ctx.strokeStyle = d.has_thermal_inversion ? t.rose : t.cyan;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    tpPoints.forEach((pt, idx) => {
      const x = toX(pt.temperature_k);
      const y = toY(pt.pressure_bar);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    ctx.strokeStyle = t.border;
    ctx.strokeRect(padL, padT, pw, ph);

    drawMathText(ctx, 'Temperature T (K)', padL + pw / 2, h - 10, {
      align: 'center',
      color: t.textSec,
      size: 11,
      weight: '600',
    });
    ctx.save();
    ctx.translate(15, padT + ph / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Pressure P (bar)', 0, 0, {
      align: 'center',
      color: t.textSec,
      size: 11,
      weight: '600',
    });
    ctx.restore();
  }

  // ─── Tab 3 Right: Secondary Eclipse F_p/F_star & Brightness Temp T_B ──────

  private drawSecondaryEclipse(d: ExoplanetSpecResult): void {
    const setup = setupHiDpiCanvas(this.eclipseCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const t = getPlotTheme();

    ctx.fillStyle = t.panelBg;
    ctx.fillRect(0, 0, w, h);

    const padL = 60;
    const padR = 54;
    const padT = 24;
    const padB = 42;
    const pw = Math.max(80, w - padL - padR);
    const ph = Math.max(80, h - padT - padB);

    // Show 1.5 - 12.0 um where thermal emission is physically significant
    const xMin = 1.5;
    const xMax = 12.0;
    const vis = (Array.isArray(d.spectrum) ? d.spectrum : []).filter(
      (p) =>
        Number.isFinite(p.wavelength_um) &&
        p.wavelength_um >= xMin &&
        p.wavelength_um <= xMax &&
        Number.isFinite(p.eclipse_depth_ppm) &&
        Number.isFinite(p.brightness_temp_k),
    );
    if (vis.length === 0) return;

    const toX = (lam: number) =>
      padL + ((Math.log(lam) - Math.log(xMin)) / (Math.log(xMax) - Math.log(xMin))) * pw;

    const eclMax = Math.max(20, finiteMax(vis.map((p) => p.eclipse_depth_ppm), 20)) * 1.18;
    const toYEcl = (ppm: number) => padT + ph * (1 - ppm / eclMax);

    let tbMin = Infinity;
    let tbMax = -Infinity;
    for (const p of vis) {
      if (p.brightness_temp_k < tbMin) tbMin = p.brightness_temp_k;
      if (p.brightness_temp_k > tbMax) tbMax = p.brightness_temp_k;
    }
    const tbSpan = Math.max(120, tbMax - tbMin);
    tbMin = Math.max(0, tbMin - tbSpan * 0.18);
    tbMax = tbMax + tbSpan * 0.18;
    const toYTb = (tk: number) => padT + ph * (1 - (tk - tbMin) / (tbMax - tbMin));

    // Grid & ticks
    ctx.strokeStyle = t.grid;
    ctx.lineWidth = 1;
    ctx.font = `500 10.5px ${UI_SANS}`;
    ctx.fillStyle = t.textMuted;
    ctx.textAlign = 'center';
    for (const xt of [1.5, 2.0, 3.0, 4.0, 5.0, 7.0, 10.0, 12.0]) {
      const x = toX(xt);
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + ph);
      ctx.stroke();
      ctx.fillText(xt >= 10 ? xt.toFixed(0) : xt.toFixed(1), x, padT + ph + 15);
    }

    for (let i = 0; i <= 5; i++) {
      const y = padT + (i / 5) * ph;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + pw, y);
      ctx.stroke();

      const eclVal = (1 - i / 5) * eclMax;
      ctx.fillStyle = t.orange;
      ctx.textAlign = 'right';
      ctx.fillText(Math.round(eclVal).toLocaleString(), padL - 7, y + 3.5);

      const tbVal = tbMax - (i / 5) * (tbMax - tbMin);
      ctx.fillStyle = t.violet;
      ctx.textAlign = 'left';
      ctx.fillText(`${Math.round(tbVal)}`, padL + pw + 6, y + 3.5);
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, pw, ph);
    ctx.clip();

    // Shaded eclipse emission area
    ctx.fillStyle = t.isLight ? 'rgba(194, 65, 12, 0.10)' : 'rgba(251, 146, 60, 0.14)';
    ctx.beginPath();
    ctx.moveTo(toX(vis[0].wavelength_um), toYEcl(0));
    vis.forEach((p) => ctx.lineTo(toX(p.wavelength_um), toYEcl(p.eclipse_depth_ppm)));
    ctx.lineTo(toX(vis[vis.length - 1].wavelength_um), toYEcl(0));
    ctx.closePath();
    ctx.fill();

    // Eclipse depth curve
    ctx.strokeStyle = t.orange;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    vis.forEach((p, idx) => {
      const x = toX(p.wavelength_um);
      const y = toYEcl(p.eclipse_depth_ppm);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Mock JWST eclipse data points
    if (this.showErrorBars && Array.isArray(d.jwst_mock_points)) {
      ctx.strokeStyle = t.isLight ? 'rgba(194, 65, 12, 0.55)' : 'rgba(251, 146, 60, 0.65)';
      ctx.fillStyle = t.orange;
      ctx.lineWidth = 1.0;
      for (const pt of d.jwst_mock_points) {
        if (
          !Number.isFinite(pt.wavelength_um) ||
          !Number.isFinite(pt.observed_eclipse_ppm) ||
          !Number.isFinite(pt.eclipse_error_ppm)
        ) {
          continue;
        }
        if (pt.wavelength_um < xMin || pt.wavelength_um > xMax) continue;
        const cx = toX(pt.wavelength_um);
        const cy = toYEcl(pt.observed_eclipse_ppm);
        ctx.beginPath();
        ctx.moveTo(cx, toYEcl(pt.observed_eclipse_ppm + pt.eclipse_error_ppm));
        ctx.lineTo(cx, toYEcl(Math.max(0, pt.observed_eclipse_ppm - pt.eclipse_error_ppm)));
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(cx, cy, 2.0, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Brightness temperature T_B(lambda) dashed violet curve
    ctx.strokeStyle = t.violet;
    ctx.lineWidth = 1.8;
    ctx.setLineDash([5, 3]);
    ctx.beginPath();
    vis.forEach((p, idx) => {
      const x = toX(p.wavelength_um);
      const y = toYTb(p.brightness_temp_k);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.restore();
    ctx.strokeStyle = t.border;
    ctx.strokeRect(padL, padT, pw, ph);

    drawMathText(ctx, 'Wavelength λ (μm)', padL + pw / 2, h - 10, {
      align: 'center',
      color: t.textSec,
      size: 11,
      weight: '600',
    });
    ctx.save();
    ctx.translate(14, padT + ph / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Eclipse Depth F_p / F_★ (ppm)', 0, 0, {
      align: 'center',
      color: t.orange,
      size: 11,
      weight: '600',
    });
    ctx.restore();

    ctx.save();
    ctx.translate(w - 11, padT + ph / 2);
    ctx.rotate(Math.PI / 2);
    drawMathText(ctx, 'Brightness Temp T_B (K)', 0, 0, {
      align: 'center',
      color: t.violet,
      size: 11,
      weight: '600',
    });
    ctx.restore();

    ctx.font = `600 10px ${UI_SANS}`;
    ctx.textAlign = 'left';
    ctx.fillStyle = t.orange;
    ctx.fillText('— Eclipse Depth (ppm)', padL + 4, padT - 8);
    ctx.fillStyle = t.violet;
    ctx.fillText('--- Brightness T (K)', padL + 135, padT - 8);
  }

  // ─── Tab 4 Left: Multi-Transit S/N Scaling ─────────────────────────────────

  private drawMultiTransitSn(d: ExoplanetSpecResult): void {
    const setup = setupHiDpiCanvas(this.snCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const t = getPlotTheme();

    ctx.fillStyle = t.panelBg;
    ctx.fillRect(0, 0, w, h);

    const padL = 56;
    const padR = 18;
    const padT = 26;
    const padB = 42;
    const pw = Math.max(80, w - padL - padR);
    const ph = Math.max(80, h - padT - padB);

    const curves: Array<{ id: string; label: string; getVal: (p: TransitSnPoint) => number }> = [
      { id: 'co2', label: 'CO₂', getVal: (p) => p.sigma_co2 },
      { id: 'h2o', label: 'H₂O', getVal: (p) => p.sigma_h2o },
      { id: 'ch4', label: 'CH₄', getVal: (p) => p.sigma_ch4 },
      { id: 'so2', label: 'SO₂', getVal: (p) => p.sigma_so2 },
      { id: 'o3', label: 'O₃', getVal: (p) => p.sigma_o3 },
      { id: 'co', label: 'CO', getVal: (p) => p.sigma_co },
    ];

    const snPts = Array.isArray(d.transit_sn_curves)
      ? d.transit_sn_curves.filter((pt) => Number.isFinite(pt.n_transits))
      : [];
    if (snPts.length === 0) return;

    let maxVal = 15.0;
    for (const pt of snPts) {
      for (const c of curves) {
        const v = c.getVal(pt);
        if (Number.isFinite(v)) maxVal = Math.max(maxVal, v);
      }
    }
    const logYMin = Math.log10(0.5);
    const logYMax = Math.log10(Math.min(500, Math.max(30, maxVal * 1.4)));

    const toX = (ntr: number) => padL + ((ntr - 1) / 49) * pw;
    const toY = (sig: number) => {
      const safeSig = Number.isFinite(sig) ? sig : 0.5;
      const ly = Math.log10(Math.max(0.5, safeSig));
      return padT + ph * (1 - (ly - logYMin) / (logYMax - logYMin));
    };

    ctx.strokeStyle = t.grid;
    ctx.lineWidth = 1;
    ctx.font = `500 10.5px ${UI_SANS}`;
    ctx.fillStyle = t.textMuted;
    ctx.textAlign = 'center';
    for (const xt of [1, 5, 10, 20, 30, 40, 50]) {
      const x = toX(xt);
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + ph);
      ctx.stroke();
      ctx.fillText(String(xt), x, padT + ph + 15);
    }

    ctx.textAlign = 'right';
    for (const yt of [0.5, 1, 3, 5, 10, 30, 100, 300]) {
      if (Math.log10(yt) > logYMax) continue;
      const y = toY(yt);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + pw, y);
      ctx.stroke();
      ctx.fillText(yt < 1 ? `${yt.toFixed(1)}σ` : `${yt}σ`, padL - 7, y + 3.5);
    }

    // 3 sigma & 5 sigma horizontal threshold lines
    for (const thresh of [3, 5]) {
      const y = toY(thresh);
      ctx.strokeStyle = thresh === 5 ? t.emerald : t.amber;
      ctx.lineWidth = 1.2;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + pw, y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.font = `600 9.5px ${UI_SANS}`;
      ctx.fillStyle = thresh === 5 ? t.emerald : t.amber;
      ctx.textAlign = 'right';
      ctx.fillText(thresh === 5 ? '5σ Discovery' : '3σ Tentative', padL + pw - 5, y - 4);
    }

    // Current N_transits vertical marker
    const curNtr = Number.isFinite(d.n_transits) ? Math.max(1, Math.min(50, d.n_transits)) : 1;
    const curX = toX(curNtr);
    ctx.strokeStyle = t.accent;
    ctx.lineWidth = 1.4;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(curX, padT);
    ctx.lineTo(curX, padT + ph);
    ctx.stroke();
    ctx.setLineDash([]);

    // Draw species S/N curves
    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, pw, ph);
    ctx.clip();

    for (const c of curves) {
      const lastVal = c.getVal(snPts[snPts.length - 1]);
      if (!Number.isFinite(lastVal) || lastVal < 0.25) continue;
      const col = speciesColor(c.id, t);
      ctx.strokeStyle = col;
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      let started = false;
      snPts.forEach((pt) => {
        const val = c.getVal(pt);
        if (!Number.isFinite(val)) return;
        const x = toX(pt.n_transits);
        const y = toY(val);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      });
      ctx.stroke();
    }
    ctx.restore();

    // Top legend strip
    let legX = padL + 4;
    ctx.font = `600 10px ${UI_SANS}`;
    ctx.textAlign = 'left';
    for (const c of curves) {
      const col = speciesColor(c.id, t);
      ctx.fillStyle = col;
      ctx.fillRect(legX, padT - 15, 9, 3);
      ctx.fillText(c.label, legX + 12, padT - 10);
      legX += 46;
    }

    ctx.strokeStyle = t.border;
    ctx.strokeRect(padL, padT, pw, ph);

    drawMathText(ctx, 'Stacked JWST Transits N_tr', padL + pw / 2, h - 10, {
      align: 'center',
      color: t.textSec,
      size: 11,
      weight: '600',
    });
    ctx.save();
    ctx.translate(15, padT + ph / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Detection Significance N_σ', 0, 0, {
      align: 'center',
      color: t.textSec,
      size: 11,
      weight: '600',
    });
    ctx.restore();
  }

  destroy(): void {
    this.dispose();
  }
}
