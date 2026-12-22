import '../styles/gw-smbh-modal.css';
import { API_BASE } from '../api/client';
import { store } from '../state/store';
import { uisfx } from '../utils/uisfx';
import { drawMathText, escapeHtml, formatMathHtml } from '../utils/mathFormat';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { setupHiDpiCanvas } from '../utils/canvasHiDpi';
import { downloadTextFile } from '../lib/exportUtils';
import { UI_SANS } from '../utils/typography';
import { getPlotTheme } from '../utils/plotTheme';
import { fmtSci, safeFixed } from '../utils/safeFormat';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
export type GwSmbhTabId = 'strain' | 'hardening' | 'sgwb' | 'recoil';
export type GwPresetId = 'lisa_golden' | 'nanograv_pta' | 'jwst_seed' | 'tng50_merger' | 'gw150914';

interface GwSmbhPresetSpec {
  id: GwPresetId;
  label: string;
  band_tag: string;
  log10_m1_msun: number;
  mass_ratio_q: number;
  redshift: number;
  eccentricity: number;
  spin_a1: number;
  spin_a2: number;
  spin_tilt_deg: number;
  host_sigma_kms: number;
  host_log10_mstar: number;
  host_f_gas: number;
  description: string;
  citation: string;
}

interface StrainSpectrumPoint {
  freq_hz: number;
  h_c_binary: number;
  h_n_lisa: number | null;
  h_n_pta: number | null;
  h_n_lvk: number | null;
  h_c_sgwb: number | null;
}

interface HardeningTrackPoint {
  time_gyr: number;
  separation_pc: number;
  freq_gw_hz: number;
  regime: string;
  t_df_gyr: number;
  t_lc_gyr: number;
  t_gas_gyr: number;
  t_gw_gyr: number;
}

interface EmLightcurvePoint {
  time_yr: number;
  log10_l_xray_erg_s: number;
  log10_l_uv_erg_s: number;
  log10_l_radio_erg_s: number;
}

interface HardeningSummary {
  r_infl_pc: number;
  a_hard_pc: number;
  a_gw_pc: number;
  r_isco_pc: number;
  t_df_gyr: number;
  t_lc_gyr: number;
  t_gas_gyr: number;
  t_gw_at_agw_gyr: number;
  t_gw_circular_ref_yr: number;
  t_gw_eccentric_ref_yr: number;
  eccentric_speedup_factor: number;
  t_total_gyr: number;
  merges_within_hubble: boolean;
  final_parsec_status: string;
  bottleneck_regime: string;
}

interface RecoilCounterpartSummary {
  v_mass_kms: number;
  v_spin_plane_kms: number;
  v_superkick_kms: number;
  v_kick_kms: number;
  v_kick_wet_aligned_kms: number;
  v_kick_max_superkick_kms: number;
  v_esc_kms: number;
  kick_to_esc_ratio: number;
  recoil_outcome: string;
  max_offset_kpc: number;
  cgm_shock_mach: number;
  eddington_lum_erg_s: number;
  flare_peak_xray_erg_s: number;
  flare_delay_days: number;
  radio_afterglow_erg_s: number;
  radiated_energy_frac: number;
  final_spin_af: number;
}

interface GwSmbhAnalysisResult {
  preset_id: string;
  preset_label: string;
  m1_msun: number;
  m2_msun: number;
  m_tot_msun: number;
  mass_ratio_q: number;
  eta: number;
  chirp_mass_msun: number;
  chirp_mass_z_msun: number;
  redshift: number;
  luminosity_distance_mpc: number;
  comoving_distance_mpc: number;
  lookback_time_gyr: number;
  eccentricity: number;
  spin_a1: number;
  spin_a2: number;
  spin_tilt_deg: number;
  host_sigma_kms: number;
  host_log10_mstar: number;
  host_f_gas: number;
  f_isco_hz: number;
  f_merg_hz: number;
  f_ring_hz: number;
  f_cut_hz: number;
  f_lisa_4yr_start_hz: number;
  peak_h_c: number;
  snr_lisa: number;
  snr_lvk: number;
  pta_cw_strain_ratio: number;
  pta_cw_freq_hz: number;
  primary_detector: string;
  sgwb_a_yr: number;
  hardening: HardeningSummary;
  recoil: RecoilCounterpartSummary;
  strain_curve: StrainSpectrumPoint[];
  hardening_track: HardeningTrackPoint[];
  em_lightcurve: EmLightcurvePoint[];
  elapsed_ms: number;
}

interface PtaSgwbBenchmarkPoint {
  survey: string;
  label: string;
  a_yr_1e15: number;
  a_yr_err_lo_1e15: number;
  a_yr_err_hi_1e15: number;
  gamma_spectral: number;
  bayes_evidence_sigma: number;
  reference: string;
}

interface NanogravFreeSpectrumBin {
  freq_nhz: number;
  h_c_median: number;
  h_c_lo: number;
  h_c_hi: number;
}

interface HorizonMapGrid {
  log10_mtot_grid: number[];
  redshift_grid: number[];
  snr_grid: number[];
}

interface GwBenchmarksBundle {
  presets: GwSmbhPresetSpec[];
  pta_sgwb_benchmarks: PtaSgwbBenchmarkPoint[];
  nanograv15_free_spectrum: NanogravFreeSpectrumBin[];
  lisa_horizon_map: HorizonMapGrid;
}

export interface GwSmbhModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}

const PRESET_DEFAULTS: Record<
  GwPresetId,
  {
    logM1: number;
    q: number;
    z: number;
    e0: number;
    spin: number;
    tilt: number;
    fGas: number;
    label: string;
  }
> = {
  lisa_golden: {
    logM1: 6.0,
    q: 1.0,
    z: 1.0,
    e0: 0.05,
    spin: 0.7,
    tilt: 22,
    fGas: 0.22,
    label: 'LISA Golden 10⁶ M☉ (z = 1)',
  },
  nanograv_pta: {
    logM1: 9.0,
    q: 0.35,
    z: 0.306,
    e0: 0.65,
    spin: 0.55,
    tilt: 48,
    fGas: 0.035,
    label: 'NANOGrav PTA 10⁹ M☉ (OJ 287-like)',
  },
  jwst_seed: {
    logM1: 5.0,
    q: 0.5,
    z: 7.0,
    e0: 0.15,
    spin: 0.85,
    tilt: 35,
    fGas: 0.48,
    label: 'High-z JWST Seed (10⁵ M☉, z = 7)',
  },
  tng50_merger: {
    logM1: 7.4,
    q: 0.6,
    z: 0.5,
    e0: 0.2,
    spin: 0.65,
    tilt: 40,
    fGas: 0.14,
    label: 'TNG50-1 Major Merger Host Pair',
  },
  gw150914: {
    logM1: 1.56,
    q: 0.81,
    z: 0.09,
    e0: 0.0,
    spin: 0.32,
    tilt: 18,
    fGas: 0.12,
    label: 'GW150914 Stellar BBH Anchor (36 + 29 M☉)',
  },
};

function fmtFreq(hz: number): string {
  if (!Number.isFinite(hz) || hz <= 0) return '--';
  if (hz < 1e-6) return `${(hz * 1e9).toFixed(2)} nHz`;
  if (hz < 1e-3) return `${(hz * 1e6).toFixed(2)} uHz`;
  if (hz < 1.0) return `${(hz * 1e3).toFixed(2)} mHz`;
  return `${hz.toFixed(1)} Hz`;
}

function fmtSnr(snr: number): string {
  if (!Number.isFinite(snr) || snr < 0.05) return '< 0.1';
  if (snr >= 1000) return `${(snr / 1000).toFixed(2)}k`;
  if (snr >= 100) return snr.toFixed(0);
  return snr.toFixed(1);
}

function fmtGyr(gyr: number): string {
  if (!Number.isFinite(gyr)) return '--';
  if (gyr <= 0) return '< 0.1 Myr';
  if (gyr < 1e-3) return `${(gyr * 1e6).toFixed(1)} kyr`;
  if (gyr < 1.0) return `${(gyr * 1e3).toFixed(1)} Myr`;
  return `${gyr.toFixed(2)} Gyr`;
}

function safeRound(value: unknown, fallback = '--'): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return String(Math.round(value));
}

function clampFinite(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function formatErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? 'Unknown error');
  let cleaned = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) cleaned += raw[i];
  }
  const trimmed = cleaned.trim();
  if (!trimmed) return 'Request failed';
  return trimmed.length > 180 ? `${trimmed.slice(0, 177)}...` : trimmed;
}

function isAbortError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as { name?: unknown }).name === 'AbortError'
  );
}

const SLIDER_BOUNDS: Readonly<Record<string, readonly [number, number]>> = {
  logm1: [1.0, 10.0],
  q: [0.02, 1.0],
  z: [0.02, 12.0],
  e0: [0.0, 0.9],
  spin: [0.0, 0.98],
  tilt: [0, 90],
  fgas: [0.005, 0.5],
};

function isGwTabId(value: string | undefined): value is GwSmbhTabId {
  return value === 'strain' || value === 'hardening' || value === 'sgwb' || value === 'recoil';
}

function isGwPresetId(value: string): value is GwPresetId {
  return Object.prototype.hasOwnProperty.call(PRESET_DEFAULTS, value);
}

export class GwSmbhModal {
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
  private activeTab: GwSmbhTabId = 'strain';
  private preset: GwPresetId = 'lisa_golden';

  private logM1 = 6.0;
  private massRatioQ = 1.0;
  private redshift = 1.0;
  private eccentricity = 0.05;
  private spinA = 0.7;
  private spinTiltDeg = 22;
  private hostFGas = 0.22;

  private showSgwbLine = true;
  private showLisa4Yr = true;
  private showFreqMarkers = true;

  private data: GwSmbhAnalysisResult | null = null;
  private benchmarks: GwBenchmarksBundle | null = null;
  private loading = false;
  private fetchTimer: number | null = null;
  private reqSeq = 0;

  private statusEl!: HTMLElement;
  private presetSelect!: HTMLSelectElement;
  private kpiStripEl!: HTMLElement;
  private strainTableBodyEl!: HTMLElement;
  private ptaTableBodyEl!: HTMLElement;
  private recoilSummaryEl!: HTMLElement;

  private strainCanvas!: HTMLCanvasElement;
  private hardeningSepCanvas!: HTMLCanvasElement;
  private hardeningTimeCanvas!: HTMLCanvasElement;
  private sgwbCanvas!: HTMLCanvasElement;
  private horizonCanvas!: HTMLCanvasElement;
  private recoilGaugeCanvas!: HTMLCanvasElement;
  private emLightcurveCanvas!: HTMLCanvasElement;

  private abortCtrl: AbortController | null = null;
  private benchAbortCtrl: AbortController | null = null;
  private exportAbortCtrl: AbortController | null = null;
  private drawRafId: number | null = null;
  private resizeRafId: number | null = null;
  private needsRefresh = false;
  private resizeObserver: ResizeObserver | null = null;
  private unsubStore: (() => void) | null = null;

  constructor(private opts: GwSmbhModalOptions = {}) {
    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop gw-backdrop';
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

  open(tab?: GwSmbhTabId): void {
    const wasOpen = this.openFlag;
    if (tab && isGwTabId(tab)) this.activeTab = tab;
    this.openFlag = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    (this._focusTrap ??= new ModalFocusTrap(this.el, { onEscape: () => this.close() })).activate();
    if (!wasOpen) uisfx.play('popover-open');
    this.attachResizeObserver();
    this.syncTabButtons();
    if (!wasOpen && (this.needsRefresh || !this.data || !this.benchmarks)) {
      this.needsRefresh = false;
      void this.refreshAll(!this.benchmarks);
    } else {
      this.scheduleDraw();
    }
    this._bindRovingTablists();
  }

  close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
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

  dispose(): void {
    this._unbindRovingTablists();
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.openFlag = false;
    this.cancelPendingRequests(true);
    this.detachResizeObserver();
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.unsubStore?.();
    this.unsubStore = null;
  }

  destroy(): void {
    this.dispose();
  }

  private scheduleDraw(): void {
    if (this.drawRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.drawRafId);
      this.drawRafId = null;
    }
    if (typeof requestAnimationFrame !== 'function') {
      this.redrawActiveTab();
      return;
    }
    this.drawRafId = requestAnimationFrame(() => {
      this.drawRafId = null;
      this.redrawActiveTab();
    });
  }

  private attachResizeObserver(): void {
    if (this.resizeObserver || typeof ResizeObserver === 'undefined') return;
    const mainEl = this.el.querySelector('.gw-main');
    if (!mainEl) return;
    let lastW = 0;
    this.resizeObserver = new ResizeObserver((entries) => {
      const wNow = Math.round(entries[0]?.contentRect.width ?? 0);
      if (!this.openFlag || wNow === lastW) return;
      lastW = wNow;
      if (this.resizeRafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this.resizeRafId);
      }
      this.resizeRafId = requestAnimationFrame(() => {
        this.resizeRafId = null;
        this.redrawActiveTab();
      });
    });
    this.resizeObserver.observe(mainEl);
  }

  private detachResizeObserver(): void {
    if (this.resizeRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.resizeRafId);
      this.resizeRafId = null;
    }
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
  }

  private cancelPendingRequests(markDirty = false): void {
    const hadPending = this.fetchTimer !== null || this.abortCtrl !== null || this.benchAbortCtrl !== null;
    if (this.fetchTimer !== null) {
      window.clearTimeout(this.fetchTimer);
      this.fetchTimer = null;
    }
    if (this.drawRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.drawRafId);
      this.drawRafId = null;
    }
    this.abortCtrl?.abort();
    this.abortCtrl = null;
    this.benchAbortCtrl?.abort();
    this.benchAbortCtrl = null;
    this.exportAbortCtrl?.abort();
    this.exportAbortCtrl = null;
    this.reqSeq += 1;
    if (hadPending) {
      this.loading = false;
      if (markDirty) this.needsRefresh = true;
    }
  }

  private renderShell(): void {
    this.el.innerHTML = `
      <div class="gw-card" role="dialog" aria-modal="true" aria-label="Gravitational-Wave SMBH Binary Merger and Multi-Messenger Host-Galaxy" tabindex="-1">
        <header class="gw-header">
          <div class="gw-header-left">
            <span class="gw-header-icon" aria-hidden="true">${iconSvg('shockwave', 14)}</span>
            <h2 class="gw-title">${formatMathHtml('GW SMBH Binary Merger & Multi-Messenger Host-Galaxy')}</h2>
            <span class="gw-status mono" data-slot="status" role="status" aria-live="polite">Ready</span>
          </div>
          <div class="gw-header-controls">
            <label class="gw-preset-wrap" data-tip-title="Landmark Binary Presets" data-tip="Switch between LISA golden SMBH, NANOGrav PTA nanohertz binary, JWST z = 7 seed, TNG50-1 major merger, and GW150914 LVK anchor.">
              <span class="gw-ctrl-label">Binary</span>
              <select class="gw-select" data-slot="preset-select" aria-label="GW Binary Preset">
                <option value="lisa_golden">LISA Golden 10⁶ M☉ (z = 1)</option>
                <option value="nanograv_pta">NANOGrav PTA 10⁹ M☉ (OJ 287-like)</option>
                <option value="jwst_seed">High-z JWST Seed (10⁵ M☉, z = 7)</option>
                <option value="tng50_merger">TNG50-1 Major Merger Host Pair</option>
                <option value="gw150914">GW150914 Stellar BBH Anchor</option>
              </select>
            </label>
            <button type="button" class="gw-btn" data-action="export-csv" data-tip-title="Export Strain CSV" data-tip="Download multi-decade h_c(f), LISA, PTA, LVK, and SGWB strain table as CSV.">CSV</button>
            <button type="button" class="gw-btn" data-action="export-latex" data-tip-title="Export ApJ LaTeX Table" data-tip="Download AASTeX deluxetable* summary of binary parameters, SNR, hardening, and recoil.">ApJ TeX</button>
            <button type="button" class="gw-btn" data-action="export-bibtex" data-tip-title="Export ADS BibTeX" data-tip="Download ADS BibTeX citations (Peters 1964, Robson+19, Agazie+23, Campanelli+07, Lousto+12).">BibTeX</button>
            <button type="button" class="gw-close-btn" data-action="close" aria-label="Close GW SMBH">
              ${iconSvg('close', 14)}
            </button>
          </div>
        </header>

        <nav class="gw-tabs" role="tablist" aria-label="Gravitational-Wave Analysis Views">
          <button type="button" id="gw-tab-strain" class="gw-tab-btn active" role="tab" tabindex="0" aria-selected="true" aria-controls="gw-panel-strain" data-tab="strain"
            data-tip-title="Characteristic Strain Spectrum"
            data-tip="Multi-decade log-log hc(f) from 10⁻⁹ to 10³ Hz across NANOGrav PTA, LISA Robson+19, and LVK O4.">
            ${formatMathHtml('1. Strain $h_c(f)$ vs LISA / PTA / LVK')}
          </button>
          <button type="button" id="gw-tab-hardening" class="gw-tab-btn" role="tab" tabindex="-1" aria-selected="false" aria-controls="gw-panel-hardening" data-tab="hardening"
            data-tip-title="Final-Parsec Hardening Pipeline"
            data-tip="Track binary separation a(t) from Dynamical Friction through Stellar Loss-Cone, Gas Disk migration, and Peters (1964) GW Inspiral.">
            ${formatMathHtml('2. Inspiral & Final-Parsec Hardening')}
          </button>
          <button type="button" id="gw-tab-sgwb" class="gw-tab-btn" role="tab" tabindex="-1" aria-selected="false" aria-controls="gw-panel-sgwb" data-tab="sgwb"
            data-tip-title="PTA Stochastic Background & LISA Horizon"
            data-tip="Compare SGWB hc(f) = Ayr (f / yr⁻¹)⁻²/³ against NANOGrav 15-yr, EPTA, PPTA, and inspect the LISA mass-redshift SNR horizon.">
            ${formatMathHtml('3. NANOGrav 15-yr SGWB & Merger Population')}
          </button>
          <button type="button" id="gw-tab-recoil" class="gw-tab-btn" role="tab" tabindex="-1" aria-selected="false" aria-controls="gw-panel-recoil" data-tab="recoil"
            data-tip-title="GW Recoil Kick & EM/CGM Counterpart"
            data-tip="Compare Campanelli+07 / Lousto+12 numerical-relativity recoil velocity against host v(esc) and predict X-ray/UV/Radio flare cadence.">
            ${formatMathHtml('4. GW Recoil Kick & EM/CGM Counterpart')}
          </button>
        </nav>

        <div class="gw-body">
          <aside class="gw-sidebar" aria-label="Binary and Host Parameters">
            <div class="gw-section-head">Binary Parameters</div>

            <div class="gw-slider-row" data-tip-title="Primary Black Hole Mass" data-tip="Primary SMBH or BBH mass log₁₀(M₁ / M☉). Sets ISCO frequency and detector band.">
              <div class="gw-slider-head">
                <span>${formatMathHtml('$\\log_{10}(M_1 / M_\\odot)$')}</span>
                <span class="mono" data-val="logm1">6.00</span>
              </div>
              <input type="range" data-slider="logm1" min="1.0" max="10.0" step="0.05" value="6.0" aria-label="Primary BH log mass" />
            </div>

            <div class="gw-slider-row" data-tip-title="Mass Ratio q = M_2 / M_1" data-tip="Secondary-to-primary mass ratio q in (0, 1]. Maximizes chirp mass and symmetric mass ratio eta at q = 1.">
              <div class="gw-slider-head">
                <span>${formatMathHtml('Mass Ratio $q = M_2/M_1$')}</span>
                <span class="mono" data-val="q">1.00</span>
              </div>
              <input type="range" data-slider="q" min="0.02" max="1.00" step="0.01" value="1.00" aria-label="Mass ratio q" />
            </div>

            <div class="gw-slider-row" data-tip-title="Cosmological Redshift z" data-tip="Planck18 redshift z. Redshifts frequencies by 1/(1+z) and scales strain inversely with D_L(z).">
              <div class="gw-slider-head">
                <span>${formatMathHtml('Redshift $z$')}</span>
                <span class="mono" data-val="z">1.00</span>
              </div>
              <input type="range" data-slider="z" min="0.02" max="12.0" step="0.02" value="1.00" aria-label="Redshift z" />
            </div>

            <div class="gw-slider-row" data-tip-title="Initial Orbital Eccentricity e_0" data-tip="Peters (1964) eccentricity dramatically accelerates GW coalescence time t_GW and redistributes low-frequency strain harmonics.">
              <div class="gw-slider-head">
                <span>${formatMathHtml('Eccentricity $e_0$')}</span>
                <span class="mono" data-val="e0">0.05</span>
              </div>
              <input type="range" data-slider="e0" min="0.00" max="0.90" step="0.01" value="0.05" aria-label="Eccentricity e0" />
            </div>

            <div class="gw-slider-row" data-tip-title="Dimensionless BH Spin a_*" data-tip="Primary Kerr spin parameter a_* = c J / (G M^2). Shifts Kerr ringdown frequency and drives GW recoil superkicks.">
              <div class="gw-slider-head">
                <span>${formatMathHtml('Kerr Spin $a_\\star$')}</span>
                <span class="mono" data-val="spin">0.70</span>
              </div>
              <input type="range" data-slider="spin" min="0.00" max="0.98" step="0.01" value="0.70" aria-label="Dimensionless spin" />
            </div>

            <div class="gw-section-head">Host Galaxy &amp; Spin Geometry</div>

            <div class="gw-slider-row" data-tip-title="Spin Misalignment Angle" data-tip="Tilt between BH spin and orbital angular momentum. Wet gas disks align spins (~10 deg); dry mergers produce misaligned superkicks.">
              <div class="gw-slider-head">
                <span>${formatMathHtml('Spin Tilt $\\theta_{\\rm spin}$')}</span>
                <span class="mono" data-val="tilt">22 deg</span>
              </div>
              <input type="range" data-slider="tilt" min="0" max="90" step="1" value="22" aria-label="Spin tilt angle" />
            </div>

            <div class="gw-slider-row" data-tip-title="Nuclear Gas Fraction" data-tip="Circumbinary gas fraction driving viscous Type-II migration to overcome the Final Parsec Problem and powering post-merger X-ray flares.">
              <div class="gw-slider-head">
                <span>${formatMathHtml('Host Gas Fraction $f_{\\rm gas}$')}</span>
                <span class="mono" data-val="fgas">0.22</span>
              </div>
              <input type="range" data-slider="fgas" min="0.005" max="0.50" step="0.005" value="0.22" aria-label="Host nuclear gas fraction" />
            </div>

            <div class="gw-section-head">Overlay Controls</div>
            <div class="gw-toggles">
              <label class="gw-check">
                <input type="checkbox" data-toggle="sgwb" checked />
                <span>${formatMathHtml('NANOGrav 15-yr SGWB $f^{-2/3}$')}</span>
              </label>
              <label class="gw-check">
                <input type="checkbox" data-toggle="lisa4yr" checked />
                <span>Highlight 4-yr LISA Track</span>
              </label>
              <label class="gw-check">
                <input type="checkbox" data-toggle="markers" checked />
                <span>${formatMathHtml('$f_{\\rm ISCO}$, $f_{\\rm merg}$, $f_{\\rm ring}$ Markers')}</span>
              </label>
            </div>

            <div class="gw-physics-box">
              <div class="gw-physics-title">Cosmology &amp; Waveforms</div>
              <div class="gw-physics-line">${formatMathHtml('Planck18: $H_0 = 67.4$, $\\Omega_m = 0.315$')}</div>
              <div class="gw-physics-line">${formatMathHtml('PhenomA IMR + Peters (1964) $t_{\\rm GW}(a_0,e_0)$')}</div>
              <div class="gw-physics-line">${formatMathHtml('LISA Robson+19\u2003NANOGrav 15-yr\u2003LVK O4')}</div>
            </div>
          </aside>

          <section class="gw-main">
            <div class="gw-kpi-strip" data-slot="kpi-strip"></div>

            <!-- Tab 1: Characteristic Strain h_c(f) -->
            <div id="gw-panel-strain" class="gw-panel active" role="tabpanel" aria-labelledby="gw-tab-strain" data-panel="strain">
              <div class="gw-canvas-card gw-strain-card">
                <div class="gw-card-head">
                  <span class="gw-card-title">${formatMathHtml('Multi-Decade Characteristic Strain $h_c(f)$ vs. PTA, LISA (Robson+19) & LVK O4')}</span>
                  <span class="gw-badge mono" data-slot="snr-badge">SNR --</span>
                </div>
                <div class="gw-canvas-wrap gw-strain-wrap">
                  <canvas role="img" class="gw-canvas" data-canvas="strain" aria-label="Gw Smbh strain plot"></canvas>
                </div>
              </div>
              <div class="gw-table-wrap">
                <table class="gw-table">
                  <thead>
                    <tr>
                      <th>Quantity</th>
                      <th>Source Frame</th>
                      <th>Observer Frame (Redshifted)</th>
                      <th>Detector Regime / Note</th>
                    </tr>
                  </thead>
                  <tbody data-slot="strain-table-body"></tbody>
                </table>
              </div>
            </div>

            <!-- Tab 2: Inspiral & Final-Parsec Hardening -->
            <div id="gw-panel-hardening" class="gw-panel" role="tabpanel" aria-labelledby="gw-tab-hardening" data-panel="hardening">
              <div class="gw-grid-2 gw-grid-tall">
                <div class="gw-canvas-card">
                  <div class="gw-card-head">
                    <span class="gw-card-title">${formatMathHtml('Binary Separation $a(t)$ Across Hardening Regimes')}</span>
                    <span class="gw-badge mono" data-slot="fps-badge">Checking</span>
                  </div>
                  <div class="gw-canvas-wrap gw-tall-wrap">
                    <canvas role="img" class="gw-canvas" data-canvas="hardening-sep" aria-label="Gw Smbh hardening sep plot"></canvas>
                  </div>
                </div>
                <div class="gw-canvas-card">
                  <div class="gw-card-head">
                    <span class="gw-card-title">${formatMathHtml('Local Hardening Timescales $t_{\\rm DF}, t_{\\rm LC}, t_{\\rm gas}, t_{\\rm GW}(a)$')}</span>
                    <span class="gw-badge mono" data-slot="ecc-badge">e = 0.05</span>
                  </div>
                  <div class="gw-canvas-wrap gw-tall-wrap">
                    <canvas role="img" class="gw-canvas" data-canvas="hardening-time" aria-label="Gw Smbh hardening time plot"></canvas>
                  </div>
                </div>
              </div>
            </div>

            <!-- Tab 3: NANOGrav 15-yr SGWB & LISA Horizon Map -->
            <div id="gw-panel-sgwb" class="gw-panel" role="tabpanel" aria-labelledby="gw-tab-sgwb" data-panel="sgwb">
              <div class="gw-grid-2">
                <div class="gw-canvas-card">
                  <div class="gw-card-head">
                    <span class="gw-card-title">${formatMathHtml('NANOGrav 15-yr / EPTA / PPTA Stochastic Background $h_c(f)$')}</span>
                    <span class="gw-badge mono" data-slot="sgwb-badge">A_yr = 2.4e-15</span>
                  </div>
                  <div class="gw-canvas-wrap gw-mid-wrap">
                    <canvas role="img" class="gw-canvas" data-canvas="sgwb" aria-label="Gw Smbh sgwb plot"></canvas>
                  </div>
                </div>
                <div class="gw-canvas-card">
                  <div class="gw-card-head">
                    <span class="gw-card-title">${formatMathHtml('LISA 4-yr Mass–Redshift SNR Horizon ($q = 1$)')}</span>
                    <span class="gw-badge mono">SNR 10\u2003100\u20031000</span>
                  </div>
                  <div class="gw-canvas-wrap gw-mid-wrap">
                    <canvas role="img" class="gw-canvas" data-canvas="horizon" aria-label="Gw Smbh horizon plot"></canvas>
                  </div>
                </div>
              </div>
              <div class="gw-table-wrap">
                <table class="gw-table">
                  <thead>
                    <tr>
                      <th>PTA Consortium</th>
                      <th>${formatMathHtml('$A_{\\rm yr}\\ [10^{-15}]$')}</th>
                      <th>${formatMathHtml('Fixed $\\gamma$')}</th>
                      <th>HD Evidence</th>
                      <th>Reference</th>
                    </tr>
                  </thead>
                  <tbody data-slot="pta-table-body"></tbody>
                </table>
              </div>
            </div>

            <!-- Tab 4: GW Recoil Kick & EM/CGM Counterpart -->
            <div id="gw-panel-recoil" class="gw-panel" role="tabpanel" aria-labelledby="gw-tab-recoil" data-panel="recoil">
              <div class="gw-grid-2">
                <div class="gw-canvas-card">
                  <div class="gw-card-head">
                    <span class="gw-card-title">${formatMathHtml('NR Recoil Kick $v_{\\rm kick}(q, a_1, a_2)$ vs. Host Escape $v_{\\rm esc}$')}</span>
                    <span class="gw-badge mono" data-slot="recoil-badge">--</span>
                  </div>
                  <div class="gw-canvas-wrap gw-mid-wrap">
                    <canvas role="img" class="gw-canvas" data-canvas="recoil-gauge" aria-label="Gw Smbh recoil gauge plot"></canvas>
                  </div>
                </div>
                <div class="gw-canvas-card">
                  <div class="gw-card-head">
                    <span class="gw-card-title">${formatMathHtml('Post-Merger Multi-Band EM / CGM Shock Lightcurve')}</span>
                    <span class="gw-badge mono" data-slot="flare-badge">--</span>
                  </div>
                  <div class="gw-canvas-wrap gw-mid-wrap">
                    <canvas role="img" class="gw-canvas" data-canvas="em-lightcurve" aria-label="Gw Smbh em lightcurve plot"></canvas>
                  </div>
                </div>
              </div>
              <div class="gw-recoil-footer" data-slot="recoil-summary"></div>
            </div>
          </section>
        </div>
      </div>
    `;

    this.statusEl = this.el.querySelector('[data-slot="status"]')!;
    this.presetSelect = this.el.querySelector('[data-slot="preset-select"]')!;
    this.kpiStripEl = this.el.querySelector('[data-slot="kpi-strip"]')!;
    this.strainTableBodyEl = this.el.querySelector('[data-slot="strain-table-body"]')!;
    this.ptaTableBodyEl = this.el.querySelector('[data-slot="pta-table-body"]')!;
    this.recoilSummaryEl = this.el.querySelector('[data-slot="recoil-summary"]')!;

    this.strainCanvas = this.el.querySelector('[data-canvas="strain"]')!;
    this.hardeningSepCanvas = this.el.querySelector('[data-canvas="hardening-sep"]')!;
    this.hardeningTimeCanvas = this.el.querySelector('[data-canvas="hardening-time"]')!;
    this.sgwbCanvas = this.el.querySelector('[data-canvas="sgwb"]')!;
    this.horizonCanvas = this.el.querySelector('[data-canvas="horizon"]')!;
    this.recoilGaugeCanvas = this.el.querySelector('[data-canvas="recoil-gauge"]')!;
    this.emLightcurveCanvas = this.el.querySelector('[data-canvas="em-lightcurve"]')!;
  }

  private bindEvents(): void {
    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) this.close();
    });

    this.el.querySelector('[data-action="close"]')?.addEventListener('click', () => this.close());
    this.el.querySelector('[data-action="export-csv"]')?.addEventListener('click', () => {
      void this.triggerExport('csv');
    });
    this.el.querySelector('[data-action="export-latex"]')?.addEventListener('click', () => {
      void this.triggerExport('latex');
    });
    this.el.querySelector('[data-action="export-bibtex"]')?.addEventListener('click', () => {
      void this.triggerExport('bibtex');
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.tab;
        if (isGwTabId(tab) && tab !== this.activeTab) {
          this.activeTab = tab;
          uisfx.play('select');
          this.syncTabButtons();
          this.scheduleDraw();
        }
      });
    });

    this.presetSelect?.addEventListener('change', () => {
      const pid = this.presetSelect.value;
      if (isGwPresetId(pid)) {
        this.preset = pid;
        const p = PRESET_DEFAULTS[pid];
        this.logM1 = p.logM1;
        this.massRatioQ = p.q;
        this.redshift = p.z;
        this.eccentricity = p.e0;
        this.spinA = p.spin;
        this.spinTiltDeg = p.tilt;
        this.hostFGas = p.fGas;
        this.syncSlidersFromState();
        uisfx.play('select');
        void this.fetchAnalysis();
      }
    });

    const bindSlider = (key: string, setter: (v: number) => void, fmt: (v: number) => string) => {
      const input = this.el.querySelector<HTMLInputElement>(`[data-slider="${key}"]`);
      const valEl = this.el.querySelector<HTMLElement>(`[data-val="${key}"]`);
      if (!input) return;
      const bounds = SLIDER_BOUNDS[key];
      input.addEventListener('input', () => {
        const raw = Number(input.value);
        if (!Number.isFinite(raw)) return;
        const val = bounds ? clampFinite(raw, bounds[0], bounds[1], bounds[0]) : raw;
        if (val !== raw) input.value = String(val);
        setter(val);
        if (valEl) valEl.textContent = fmt(val);
        this.scheduleAnalyze();
      });
    };

    bindSlider('logm1', (v) => (this.logM1 = v), (v) => v.toFixed(2));
    bindSlider('q', (v) => (this.massRatioQ = v), (v) => v.toFixed(2));
    bindSlider('z', (v) => (this.redshift = v), (v) => v.toFixed(2));
    bindSlider('e0', (v) => (this.eccentricity = v), (v) => v.toFixed(2));
    bindSlider('spin', (v) => (this.spinA = v), (v) => v.toFixed(2));
    bindSlider('tilt', (v) => (this.spinTiltDeg = v), (v) => `${Math.round(v)} deg`);
    bindSlider('fgas', (v) => (this.hostFGas = v), (v) => v.toFixed(3));

    const bindToggle = (key: string, setter: (checked: boolean) => void) => {
      const cb = this.el.querySelector<HTMLInputElement>(`[data-toggle="${key}"]`);
      if (!cb) return;
      cb.addEventListener('change', () => {
        setter(cb.checked);
        uisfx.play('click');
        this.redrawActiveTab();
      });
    };

    bindToggle('sgwb', (c) => (this.showSgwbLine = c));
    bindToggle('lisa4yr', (c) => (this.showLisa4Yr = c));
    bindToggle('markers', (c) => (this.showFreqMarkers = c));
  }

  private syncSlidersFromState(): void {
    const set = (key: string, val: number, text: string) => {
      const input = this.el.querySelector<HTMLInputElement>(`[data-slider="${key}"]`);
      const valEl = this.el.querySelector<HTMLElement>(`[data-val="${key}"]`);
      if (input) input.value = String(val);
      if (valEl) valEl.textContent = text;
    };
    set('logm1', this.logM1, this.logM1.toFixed(2));
    set('q', this.massRatioQ, this.massRatioQ.toFixed(2));
    set('z', this.redshift, this.redshift.toFixed(2));
    set('e0', this.eccentricity, this.eccentricity.toFixed(2));
    set('spin', this.spinA, this.spinA.toFixed(2));
    set('tilt', this.spinTiltDeg, `${Math.round(this.spinTiltDeg)} deg`);
    set('fgas', this.hostFGas, this.hostFGas.toFixed(3));
  }

  private syncTabButtons(): void {
    syncRovingTablistState(Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-tab]')), (btn) => btn.dataset.tab === this.activeTab);
    this.el.querySelectorAll<HTMLElement>('[data-panel]').forEach((panel) => {
      panel.classList.toggle('active', panel.dataset.panel === this.activeTab);
    });
  }

  private scheduleAnalyze(): void {
    if (this.fetchTimer !== null) window.clearTimeout(this.fetchTimer);
    this.fetchTimer = window.setTimeout(() => {
      this.fetchTimer = null;
      void this.fetchAnalysis();
    }, 90);
  }

  private buildRequestPayload(): Record<string, unknown> {
    const spinA1 = clampFinite(this.spinA, 0.0, 0.98, 0.7);
    return {
      preset: isGwPresetId(this.preset) ? this.preset : 'lisa_golden',
      log10_m1_msun: clampFinite(this.logM1, 1.0, 10.0, 6.0),
      mass_ratio_q: clampFinite(this.massRatioQ, 0.02, 1.0, 1.0),
      redshift: clampFinite(this.redshift, 0.02, 12.0, 1.0),
      eccentricity: clampFinite(this.eccentricity, 0.0, 0.9, 0.05),
      spin_a1: spinA1,
      spin_a2: Math.max(0, Math.min(0.98, spinA1 * 0.85)),
      spin_tilt_deg: clampFinite(this.spinTiltDeg, 0, 90, 22),
      host_f_gas: clampFinite(this.hostFGas, 0.005, 0.5, 0.22),
      n_freq: 240,
    };
  }

  private async refreshAll(fetchBench: boolean): Promise<void> {
    this.setStatus('Computing...');
    try {
      const jobs: Promise<void>[] = [this.fetchAnalysis()];
      if (fetchBench || !this.benchmarks) {
        jobs.push(this.fetchBenchmarks());
      }
      const results = await Promise.allSettled(jobs);
      const benchResult = results[1];
      if (benchResult && benchResult.status === 'rejected' && !isAbortError(benchResult.reason)) {
        if (!this.data && !this.loading) this.setStatus('Error');
        this.opts.onNotify?.('GW Benchmarks Unavailable', formatErrorMessage(benchResult.reason));
      }
    } catch (err) {
      if (isAbortError(err)) return;
      this.setStatus('Error');
      this.opts.onNotify?.('GW SMBH Analysis Error', formatErrorMessage(err));
    }
  }

  private async fetchBenchmarks(): Promise<void> {
    this.benchAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.benchAbortCtrl = ctrl;
    try {
      const resp = await fetch(`${API_BASE}/api/gw/benchmarks`, { signal: ctrl.signal });
      if (ctrl.signal.aborted) return;
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const bench = (await resp.json()) as GwBenchmarksBundle;
      if (ctrl.signal.aborted) return;
      if (!bench || typeof bench !== 'object') {
        throw new Error('Invalid benchmarks payload');
      }
      this.benchmarks = bench;
      this.renderPtaBenchmarksTable();
      if (this.openFlag && this.activeTab === 'sgwb') {
        this.scheduleDraw();
      }
    } catch (err) {
      if (ctrl.signal.aborted || isAbortError(err)) return;
      throw err;
    } finally {
      if (this.benchAbortCtrl === ctrl) this.benchAbortCtrl = null;
    }
  }

  private async fetchAnalysis(): Promise<void> {
    this.abortCtrl?.abort();
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;
    this.needsRefresh = false;
    const seq = ++this.reqSeq;
    this.loading = true;
    this.setStatus('Computing...');
    try {
      const resp = await fetch(`${API_BASE}/api/gw/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify(this.buildRequestPayload()),
      });
      if (ctrl.signal.aborted || seq !== this.reqSeq) return;
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const json = (await resp.json()) as GwSmbhAnalysisResult;
      if (ctrl.signal.aborted || seq !== this.reqSeq) return;
      if (!json || typeof json !== 'object') {
        throw new Error('Invalid analysis payload');
      }
      this.data = json;
      this.loading = false;
      this.setStatus(`${safeFixed(json.elapsed_ms, 1, '--')} ms`);
      this.renderKpis();
      this.renderStrainTable();
      this.renderRecoilSummary();
      this.syncBadges();
      this.scheduleDraw();
    } catch (err) {
      if (ctrl.signal.aborted || isAbortError(err) || seq !== this.reqSeq) return;
      this.loading = false;
      this.setStatus('Offline');
      this.opts.onNotify?.('GW SMBH API Unavailable', formatErrorMessage(err));
    } finally {
      if (this.abortCtrl === ctrl) this.abortCtrl = null;
    }
  }

  private async triggerExport(format: 'csv' | 'latex' | 'bibtex'): Promise<void> {
    this.exportAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.exportAbortCtrl = ctrl;
    try {
      const resp = await fetch(`${API_BASE}/api/gw/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({
          format,
          params: this.buildRequestPayload(),
        }),
      });
      if (ctrl.signal.aborted) return;
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const json = (await resp.json()) as { filename?: unknown; content?: unknown };
      if (ctrl.signal.aborted) return;
      if (
        !json ||
        typeof json.content !== 'string' ||
        typeof json.filename !== 'string' ||
        !json.filename.trim()
      ) {
        throw new Error('Invalid export payload');
      }
      downloadTextFile(json.content, json.filename);
      uisfx.play('select');
      this.opts.onNotify?.(`Exported ${format.toUpperCase()}`, json.filename);
    } catch (err) {
      if (ctrl.signal.aborted || isAbortError(err)) return;
      this.opts.onNotify?.('Export Failed', formatErrorMessage(err));
    } finally {
      if (this.exportAbortCtrl === ctrl) this.exportAbortCtrl = null;
    }
  }

  private setStatus(text: string): void {
    if (this.statusEl) this.statusEl.textContent = text;
  }

  private syncBadges(): void {
    const d = this.data;
    if (!d) return;
    const h = d.hardening;
    const r = d.recoil;
    const snrBadge = this.el.querySelector('[data-slot="snr-badge"]');
    if (snrBadge) {
      snrBadge.textContent = `LISA SNR ${fmtSnr(d.snr_lisa)}\u2003LVK SNR ${fmtSnr(d.snr_lvk)}\u2003PTA CW ${safeFixed(d.pta_cw_strain_ratio, 2, '--')}x`;
    }
    const fpsBadge = this.el.querySelector('[data-slot="fps-badge"]');
    if (fpsBadge) {
      fpsBadge.textContent = typeof h?.final_parsec_status === 'string' ? h.final_parsec_status : '--';
      const merges = Boolean(h?.merges_within_hubble);
      fpsBadge.classList.toggle('is-warn', Boolean(h) && !merges);
      fpsBadge.classList.toggle('is-ok', Boolean(h) && merges);
    }
    const eccBadge = this.el.querySelector('[data-slot="ecc-badge"]');
    if (eccBadge) {
      eccBadge.innerHTML = formatMathHtml(`$e_0 = ${safeFixed(d.eccentricity, 2, '--')}$\u2003${safeFixed(h?.eccentric_speedup_factor, 1, '--')}× Peters speedup`);
    }
    const recoilBadge = this.el.querySelector('[data-slot="recoil-badge"]');
    if (recoilBadge) {
      const ratio = r?.kick_to_esc_ratio;
      recoilBadge.innerHTML = formatMathHtml(`$v_{\\rm kick} / v_{\\rm esc} = ${safeFixed(ratio, 2, '--')}$`);
      recoilBadge.classList.toggle('is-warn', typeof ratio === 'number' && Number.isFinite(ratio) && ratio >= 1.0);
      recoilBadge.classList.toggle('is-ok', typeof ratio === 'number' && Number.isFinite(ratio) && ratio < 0.4);
    }
    const flareBadge = this.el.querySelector('[data-slot="flare-badge"]');
    if (flareBadge) {
      flareBadge.innerHTML = formatMathHtml(`Peak Delay ${safeFixed(r?.flare_delay_days, 1, '--')} d\u2003$M_{\\rm shock} = ${safeFixed(r?.cgm_shock_mach, 1, '--')}$`);
    }
  }

  private renderKpis(): void {
    const d = this.data;
    if (!d || !this.kpiStripEl) return;
    const h = d.hardening;
    const r = d.recoil;
    const snrHighlight =
      Number.isFinite(d.snr_lvk) && Number.isFinite(d.snr_lisa) && d.snr_lvk > d.snr_lisa && d.snr_lvk >= 5
        ? { label: 'LVK O4 SNR', val: fmtSnr(d.snr_lvk), sub: `LISA ${fmtSnr(d.snr_lisa)}` }
        : { label: 'LISA 4-yr SNR', val: fmtSnr(d.snr_lisa), sub: `LVK ${fmtSnr(d.snr_lvk)}` };

    this.kpiStripEl.innerHTML = `
      <div class="gw-kpi">
        <span class="gw-kpi-label">${formatMathHtml('Chirp Mass $M_c$')}</span>
        <span class="gw-kpi-val mono">${escapeHtml(fmtSci(d.chirp_mass_msun, 2))} M<sub>&#9737;</sub></span>
        <span class="gw-kpi-sub mono">${formatMathHtml('$M_{c,z}$')} = ${escapeHtml(fmtSci(d.chirp_mass_z_msun, 2))}</span>
      </div>
      <div class="gw-kpi">
        <span class="gw-kpi-label">${escapeHtml(snrHighlight.label)}</span>
        <span class="gw-kpi-val mono gw-kpi-accent">${escapeHtml(snrHighlight.val)}</span>
        <span class="gw-kpi-sub">${escapeHtml(typeof d.primary_detector === 'string' ? d.primary_detector : '--')}</span>
      </div>
      <div class="gw-kpi">
        <span class="gw-kpi-label">${formatMathHtml('ISCO / Ringdown $f$')}</span>
        <span class="gw-kpi-val mono">${escapeHtml(fmtFreq(d.f_isco_hz))}</span>
        <span class="gw-kpi-sub mono">ring ${escapeHtml(fmtFreq(d.f_ring_hz))}</span>
      </div>
      <div class="gw-kpi">
        <span class="gw-kpi-label">${formatMathHtml('Total Hardening $t_{\\rm tot}$')}</span>
        <span class="gw-kpi-val mono">${escapeHtml(fmtGyr(h?.t_total_gyr ?? NaN))}</span>
        <span class="gw-kpi-sub">${formatMathHtml(h?.merges_within_hubble ? 'Merges $< t_H$' : 'Stalled $> t_H$')}</span>
      </div>
      <div class="gw-kpi">
        <span class="gw-kpi-label">${formatMathHtml('GW Recoil $v_{\\rm kick}$')}</span>
        <span class="gw-kpi-val mono">${escapeHtml(safeRound(r?.v_kick_kms))} km/s</span>
        <span class="gw-kpi-sub mono">${formatMathHtml('$v_{\\rm esc}$')} ${escapeHtml(safeRound(r?.v_esc_kms))} km s<sup>−1</sup></span>
      </div>
      <div class="gw-kpi">
        <span class="gw-kpi-label">${formatMathHtml('Distance $D_L(z)$')}</span>
        <span class="gw-kpi-val mono">${escapeHtml(fmtSci(d.luminosity_distance_mpc, 1))} Mpc</span>
        <span class="gw-kpi-sub mono">${formatMathHtml('$t_{\\rm LB}$')} ${escapeHtml(safeFixed(d.lookback_time_gyr, 2, '--'))} Gyr</span>
      </div>
    `;
  }

  private renderStrainTable(): void {
    const d = this.data;
    if (!d || !this.strainTableBodyEl) return;
    const h = d.hardening;
    const r = d.recoil;
    const radPct =
      typeof r?.radiated_energy_frac === 'number' && Number.isFinite(r.radiated_energy_frac)
        ? (r.radiated_energy_frac * 100).toFixed(2)
        : '--';
    const fIscoSrc =
      Number.isFinite(d.f_isco_hz) && Number.isFinite(d.redshift)
        ? d.f_isco_hz * (1 + d.redshift)
        : NaN;
    this.strainTableBodyEl.innerHTML = `
      <tr>
        <td><strong>${formatMathHtml('Component Masses $M_1, M_2$')}</strong></td>
        <td class="mono">${escapeHtml(fmtSci(d.m1_msun, 2))} + ${escapeHtml(fmtSci(d.m2_msun, 2))} M<sub>&#9737;</sub></td>
        <td class="mono">${formatMathHtml('$q$')} = ${escapeHtml(safeFixed(d.mass_ratio_q, 3, '--'))}\u2003${formatMathHtml('$\\eta$')} = ${escapeHtml(safeFixed(d.eta, 4, '--'))}</td>
        <td>${formatMathHtml('$E_{\\rm rad}/M c^2$')} = ${escapeHtml(radPct)}%</td>
      </tr>
      <tr>
        <td><strong>${formatMathHtml('Transition Frequencies')}</strong></td>
        <td class="mono">${formatMathHtml('$f_{\\rm ISCO,src}$')} = ${escapeHtml(fmtFreq(fIscoSrc))}</td>
        <td class="mono">${formatMathHtml('$f_{\\rm merg}$')} = ${escapeHtml(fmtFreq(d.f_merg_hz))}\u2003${formatMathHtml('$f_{\\rm ring}$')} = ${escapeHtml(fmtFreq(d.f_ring_hz))}</td>
        <td>${formatMathHtml('$f_{\\rm cut}$')} = ${escapeHtml(fmtFreq(d.f_cut_hz))} (final spin ${escapeHtml(safeFixed(r?.final_spin_af, 3, '--'))})</td>
      </tr>
      <tr>
        <td><strong>${formatMathHtml('Matched-Filter Detections')}</strong></td>
        <td class="mono">LISA 4-yr ${formatMathHtml('$\\rho$')} = ${escapeHtml(fmtSnr(d.snr_lisa))}</td>
        <td class="mono">LVK O4 ${formatMathHtml('$\\rho$')} = ${escapeHtml(fmtSnr(d.snr_lvk))}</td>
        <td>PTA CW ${formatMathHtml('$h_c/h_n$')} = ${escapeHtml(safeFixed(d.pta_cw_strain_ratio, 3, '--'))} at ${escapeHtml(fmtFreq(d.pta_cw_freq_hz))}</td>
      </tr>
      <tr>
        <td><strong>${formatMathHtml('Peters (1964) Coalescence')}</strong></td>
        <td class="mono">${formatMathHtml('$a_{\\rm GW}$')} = ${escapeHtml(fmtSci(h?.a_gw_pc ?? NaN, 2))} pc</td>
        <td class="mono">${formatMathHtml('$t_{\\rm GW}(e_0)$')} = ${escapeHtml(fmtSci(h?.t_gw_eccentric_ref_yr ?? NaN, 2))} yr</td>
        <td>Eccentric speedup ${escapeHtml(safeFixed(h?.eccentric_speedup_factor, 2, '--'))}x vs circular</td>
      </tr>
    `;
  }

  private renderPtaBenchmarksTable(): void {
    const bm = this.benchmarks;
    if (!this.ptaTableBodyEl) return;
    if (!bm || !Array.isArray(bm.pta_sgwb_benchmarks)) {
      this.ptaTableBodyEl.innerHTML = '';
      return;
    }
    this.ptaTableBodyEl.innerHTML = bm.pta_sgwb_benchmarks
      .map(
        (b) => `
        <tr>
          <td><strong>${escapeHtml(typeof b?.label === 'string' ? b.label : '--')}</strong></td>
          <td class="mono">${escapeHtml(safeFixed(b?.a_yr_1e15, 2, '--'))} (+${escapeHtml(safeFixed(b?.a_yr_err_hi_1e15, 2, '--'))} / -${escapeHtml(safeFixed(b?.a_yr_err_lo_1e15, 2, '--'))})</td>
          <td class="mono">${escapeHtml(safeFixed(b?.gamma_spectral, 2, '--'))} (13/3)</td>
          <td class="mono">${escapeHtml(safeFixed(b?.bayes_evidence_sigma, 1, '--'))} sigma</td>
          <td>${escapeHtml(typeof b?.reference === 'string' ? b.reference : '--')}</td>
        </tr>
      `,
      )
      .join('');
  }

  private renderRecoilSummary(): void {
    const d = this.data;
    if (!d || !this.recoilSummaryEl) return;
    const r = d.recoil;
    if (!r) {
      this.recoilSummaryEl.innerHTML = '';
      return;
    }
    this.recoilSummaryEl.innerHTML = `
      <div class="gw-recoil-card">
        <div class="gw-recoil-card-title">Dynamical Outcome &amp; CGM Shock</div>
        <div class="gw-recoil-card-val">${escapeHtml(typeof r.recoil_outcome === 'string' ? r.recoil_outcome : '--')}</div>
        <div class="gw-recoil-card-meta mono">
          Max Offset: ${escapeHtml(safeFixed(r.max_offset_kpc, 2, '--'))} kpc\u2003CGM Bow-Shock Mach: ${escapeHtml(safeFixed(r.cgm_shock_mach, 2, '--'))}\u2003Remnant Spin a_f: ${escapeHtml(safeFixed(r.final_spin_af, 3, '--'))}
        </div>
      </div>
      <div class="gw-recoil-card">
        <div class="gw-recoil-card-title">EM Counterpart Cadence (X-Ray / UV / Radio)</div>
        <div class="gw-recoil-card-val mono">
          ${formatMathHtml('$L_{\\rm X,peak}$')} = ${escapeHtml(fmtSci(r.flare_peak_xray_erg_s, 2))} erg/s (Delay ${escapeHtml(safeFixed(r.flare_delay_days, 1, '--'))} days)
        </div>
        <div class="gw-recoil-card-meta mono">
          ${formatMathHtml('$L_{\\rm Edd}$')} = ${escapeHtml(fmtSci(r.eddington_lum_erg_s, 2))} erg/s\u2003Radio Afterglow: ${escapeHtml(fmtSci(r.radio_afterglow_erg_s, 2))} erg/s
        </div>
      </div>
      <div class="gw-recoil-actions">
        <button type="button" class="gw-btn" data-sub-export="csv">Download CSV</button>
        <button type="button" class="gw-btn" data-sub-export="latex">Download ApJ LaTeX</button>
        <button type="button" class="gw-btn" data-sub-export="bibtex">Download ADS BibTeX</button>
      </div>
    `;
    this.recoilSummaryEl.querySelectorAll<HTMLButtonElement>('[data-sub-export]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const fmt = btn.dataset.subExport;
        if (fmt === 'csv' || fmt === 'latex' || fmt === 'bibtex') {
          void this.triggerExport(fmt);
        }
      });
    });
  }

  private redrawActiveTab(): void {
    if (!this.openFlag) return;
    if (this.activeTab === 'strain') {
      this.drawStrainCanvas();
    } else if (this.activeTab === 'hardening') {
      this.drawHardeningSepCanvas();
      this.drawHardeningTimeCanvas();
    } else if (this.activeTab === 'sgwb') {
      this.drawSgwbCanvas();
      this.drawHorizonCanvas();
    } else if (this.activeTab === 'recoil') {
      this.drawRecoilGaugeCanvas();
      this.drawEmLightcurveCanvas();
    }
  }

  // =========================================================================
  // Tab 1: Multi-Decade Characteristic Strain h_c(f) vs PTA / LISA / LVK
  // =========================================================================
  private drawStrainCanvas(): void {
    const setup = setupHiDpiCanvas(this.strainCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    const d = this.data;
    if (!d || !Array.isArray(d.strain_curve) || d.strain_curve.length === 0) {
      drawMathText(ctx, this.loading ? 'Computing PhenomA strain spectrum...' : 'No strain data', w / 2, h / 2, {
        size: 12,
        color: th.textMuted,
        align: 'center',
      });
      return;
    }

    const padL = 66;
    const padR = 22;
    const padT = 26;
    const padB = 42;
    const plotW = Math.max(140, w - padL - padR);
    const plotH = Math.max(120, h - padT - padB);

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(padL, padT, plotW, plotH);

    const xMin = -9.0;
    const xMax = 3.4;
    const yMin = -24.0;
    const yMax = -12.5;
    const toX = (f: number) => padL + ((Math.log10(Math.max(1e-12, f)) - xMin) / (xMax - xMin)) * plotW;
    const toY = (hc: number) => padT + plotH - ((Math.log10(Math.max(1e-30, hc)) - yMin) / (yMax - yMin)) * plotH;

    // Detector regime subtle vertical shading
    const shadeBand = (fLo: number, fHi: number, color: string, label: string) => {
      const x1 = Math.max(padL, toX(fLo));
      const x2 = Math.min(padL + plotW, toX(fHi));
      if (x2 <= x1) return;
      ctx.save();
      ctx.fillStyle = color;
      ctx.globalAlpha = th.isLight ? 0.06 : 0.08;
      ctx.fillRect(x1, padT, x2 - x1, plotH);
      ctx.globalAlpha = 1;
      ctx.fillStyle = color;
      ctx.font = `600 10px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.fillText(label, 0.5 * (x1 + x2), padT + 14);
      ctx.restore();
    };
    shadeBand(2e-9, 3e-7, th.violet, 'PTA (nHz)');
    shadeBand(1e-4, 1e-1, th.cyan, 'LISA (mHz)');
    shadeBand(10, 2000, th.emerald, 'LVK O4 (Hz)');

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (let lx = -9; lx <= 3; lx += 2) {
      const x = padL + ((lx - xMin) / (xMax - xMin)) * plotW;
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + plotH);
      ctx.stroke();
    }
    for (let ly = -24; ly <= -13; ly += 2) {
      const y = padT + plotH - ((ly - yMin) / (yMax - yMin)) * plotH;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, plotW, plotH);
    ctx.clip();

    const drawSeries = (
      getter: (p: StrainSpectrumPoint) => number | null,
      color: string,
      width: number,
      dash: number[] = [],
    ) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.setLineDash(dash);
      ctx.beginPath();
      let started = false;
      for (const pt of d.strain_curve) {
        if (!pt || !Number.isFinite(pt.freq_hz) || pt.freq_hz <= 0) {
          started = false;
          continue;
        }
        const v = getter(pt);
        if (v === null || !Number.isFinite(v) || v <= 0) {
          started = false;
          continue;
        }
        const x = toX(pt.freq_hz);
        const y = toY(v);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
      ctx.setLineDash([]);
    };

    // Detector noise curves
    drawSeries((p) => p.h_n_pta, th.violet, 2.0);
    drawSeries((p) => p.h_n_lisa, th.cyan, 2.1);
    drawSeries((p) => p.h_n_lvk, th.emerald, 2.0);

    // SGWB power-law line
    if (this.showSgwbLine) {
      drawSeries((p) => p.h_c_sgwb, th.rose, 1.8, [5, 4]);
    }

    // Binary PhenomA IMR track
    drawSeries((p) => (p.h_c_binary > 1e-28 ? p.h_c_binary : null), th.accent, 2.6);

    // Highlight 4-yr LISA observation segment if active
    if (this.showLisa4Yr && Number.isFinite(d.f_lisa_4yr_start_hz) && Number.isFinite(d.f_cut_hz)) {
      drawSeries(
        (p) =>
          p.h_c_binary > 1e-28 && p.freq_hz >= d.f_lisa_4yr_start_hz && p.freq_hz <= d.f_cut_hz
            ? p.h_c_binary
            : null,
        th.orange,
        4.0,
      );
    }

    // Frequency transition markers
    if (this.showFreqMarkers) {
      const drawMarker = (f: number, label: string, color: string, yOff: number) => {
        if (!Number.isFinite(f) || f <= 0) return;
        const x = toX(f);
        if (x < padL + 4 || x > padL + plotW - 4) return;
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.1;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(x, padT + 20);
        ctx.lineTo(x, padT + plotH);
        ctx.stroke();
        ctx.setLineDash([]);
        drawMathText(ctx, label, x + 4, padT + yOff, {
          size: 9.5,
          weight: 600,
          color,
          align: 'left',
        });
      };
      drawMarker(d.f_isco_hz, 'f_ISCO', th.textSec, 34);
      drawMarker(d.f_ring_hz, 'f_ring', th.rose, 48);
    }

    ctx.restore();

    // Border & ticks
    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, plotW, plotH);

    ctx.fillStyle = th.textMuted;
    ctx.font = `10px ${UI_SANS}`;
    ctx.textAlign = 'center';
    for (let lx = -9; lx <= 3; lx += 2) {
      const x = padL + ((lx - xMin) / (xMax - xMin)) * plotW;
      drawMathText(ctx, `10^{${lx}}`, x, padT + plotH + 15, { align: 'center', size: 10, color: th.textMuted });
    }
    ctx.textAlign = 'right';
    for (let ly = -24; ly <= -13; ly += 2) {
      const y = padT + plotH - ((ly - yMin) / (yMax - yMin)) * plotH;
      drawMathText(ctx, `10^{${ly}}`, padL - 7, y + 3, { align: 'right', size: 10, color: th.textMuted });
    }

    drawMathText(ctx, 'Observed GW Frequency f [Hz]', padL + plotW / 2, padT + plotH + 33, {
      size: 10.8,
      color: th.textSec,
      align: 'center',
    });
    ctx.save();
    ctx.translate(15, padT + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Characteristic Strain h_c(f), h_n(f)', 0, 0, {
      size: 10.8,
      color: th.textSec,
      align: 'center',
    });
    ctx.restore();

    // Compact legend (bottom-left inside plot, clear of PTA / LISA / LVK curves)
    const legItems: Array<{ label: string; color: string }> = [
      { label: 'Binary PhenomA h_c(f)', color: th.accent },
      { label: 'LISA Robson+19 (with WD)', color: th.cyan },
      { label: 'NANOGrav 15-yr PTA', color: th.violet },
      { label: 'LVK O4 / A+ Design', color: th.emerald },
    ];
    if (this.showSgwbLine) {
      legItems.push({ label: 'SGWB A_yr f^{-2/3}', color: th.rose });
    }
    const legBoxW = 176;
    const legBoxH = legItems.length * 15 + 12;
    const lx0 = padL + 16;
    const ly0 = padT + plotH - legBoxH + 10;
    ctx.fillStyle = th.isLight ? 'rgba(255,255,255,0.92)' : 'rgba(13,16,23,0.90)';
    ctx.strokeStyle = th.border;
    ctx.fillRect(lx0 - 8, ly0 - 12, legBoxW, legBoxH);
    ctx.strokeRect(lx0 - 8, ly0 - 12, legBoxW, legBoxH);
    legItems.forEach((it, idx) => {
      const y = ly0 + idx * 15;
      ctx.strokeStyle = it.color;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(lx0, y - 3);
      ctx.lineTo(lx0 + 16, y - 3);
      ctx.stroke();
      drawMathText(ctx, it.label, lx0 + 22, y, { size: 9.8, color: th.text, align: 'left' });
    });
  }

  // =========================================================================
  // Tab 2: Separation a(t) & Local Hardening Timescales
  // =========================================================================
  private drawHardeningSepCanvas(): void {
    const setup = setupHiDpiCanvas(this.hardeningSepCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    const d = this.data;
    if (!d || !Array.isArray(d.hardening_track) || d.hardening_track.length < 2) return;

    const padL = 62;
    const padR = 18;
    const padT = 24;
    const padB = 40;
    const plotW = Math.max(120, w - padL - padR);
    const plotH = Math.max(120, h - padT - padB);

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(padL, padT, plotW, plotH);

    const track = d.hardening_track.filter(
      (p) =>
        p &&
        Number.isFinite(p.time_gyr) &&
        Number.isFinite(p.separation_pc) &&
        p.separation_pc > 0,
    );
    if (track.length < 2) return;
    const totalGyr = Number.isFinite(d.hardening?.t_total_gyr) ? d.hardening.t_total_gyr : 13.8;
    const maxT = Math.max(16.0, Math.min(120.0, totalGyr * 1.15));
    const logTMin = -4.0;
    const logTMax = Math.max(logTMin + 1, Math.log10(maxT));
    let aMax = -Infinity;
    let aMin = Infinity;
    for (const p of track) {
      if (p.separation_pc > aMax) aMax = p.separation_pc;
      if (p.separation_pc < aMin) aMin = p.separation_pc;
    }
    if (!Number.isFinite(aMax) || !Number.isFinite(aMin) || aMax <= 0) return;
    aMin = Math.max(1e-9, aMin);
    const logAMin = Math.floor(Math.log10(aMin));
    const logAMax = Math.ceil(Math.log10(aMax));

    const toX = (tGyr: number) =>
      padL + ((Math.log10(Math.max(1e-4, tGyr)) - logTMin) / (logTMax - logTMin)) * plotW;
    const toY = (aPc: number) =>
      padT + plotH - ((Math.log10(Math.max(1e-12, aPc)) - logAMin) / Math.max(1, logAMax - logAMin)) * plotH;

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (let lt = -4; lt <= Math.ceil(logTMax); lt++) {
      const x = toX(Math.pow(10, lt));
      if (x >= padL && x <= padL + plotW) {
        ctx.beginPath();
        ctx.moveTo(x, padT);
        ctx.lineTo(x, padT + plotH);
        ctx.stroke();
      }
    }
    for (let la = logAMin; la <= logAMax; la += 2) {
      const y = toY(Math.pow(10, la));
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
    }

    // Hubble time cutoff line (13.8 Gyr)
    const xHubble = toX(13.8);
    if (xHubble > padL && xHubble < padL + plotW) {
      ctx.fillStyle = th.rose;
      ctx.globalAlpha = th.isLight ? 0.08 : 0.11;
      ctx.fillRect(xHubble, padT, padL + plotW - xHubble, plotH);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = th.rose;
      ctx.lineWidth = 1.4;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(xHubble, padT);
      ctx.lineTo(xHubble, padT + plotH);
      ctx.stroke();
      ctx.setLineDash([]);
      drawMathText(ctx, 't_H = 13.8 Gyr', xHubble - 5, padT + 15, {
        size: 9.8,
        weight: 600,
        color: th.rose,
        align: 'right',
      });
    }

    const regimeColor = (reg: string): string => {
      if (reg === 'Dynamical Friction') return th.violet;
      if (reg === 'Stellar Loss-Cone') return th.orange;
      if (reg === 'Gas Disk') return th.cyan;
      return th.emerald;
    };

    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, plotW, plotH);
    ctx.clip();
    for (let i = 1; i < track.length; i++) {
      const p0 = track[i - 1];
      const p1 = track[i];
      ctx.strokeStyle = regimeColor(p1.regime);
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.moveTo(toX(Math.max(1e-4, p0.time_gyr)), toY(p0.separation_pc));
      ctx.lineTo(toX(Math.max(1e-4, p1.time_gyr)), toY(p1.separation_pc));
      ctx.stroke();
    }
    ctx.restore();

    ctx.strokeStyle = th.border;
    ctx.strokeRect(padL, padT, plotW, plotH);

    ctx.fillStyle = th.textMuted;
    ctx.font = `10px ${UI_SANS}`;
    ctx.textAlign = 'center';
    for (let lt = -4; lt <= Math.floor(logTMax); lt++) {
      const x = toX(Math.pow(10, lt));
      if (x >= padL && x <= padL + plotW) {
        drawMathText(ctx, `10^{${lt}}`, x, padT + plotH + 14, { align: 'center', size: 10, color: th.textMuted });
      }
    }
    ctx.textAlign = 'right';
    for (let la = logAMin; la <= logAMax; la += 2) {
      drawMathText(ctx, `10^{${la}}`, padL - 6, toY(Math.pow(10, la)) + 3, { align: 'right', size: 10, color: th.textMuted });
    }

    drawMathText(ctx, 'Elapsed Merger Time t [Gyr]', padL + plotW / 2, padT + plotH + 32, {
      size: 10.5,
      color: th.textSec,
      align: 'center',
    });
    ctx.save();
    ctx.translate(15, padT + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Binary Separation a [pc]', 0, 0, {
      size: 10.5,
      color: th.textSec,
      align: 'center',
    });
    ctx.restore();

    // Regime Legend (bottom-left)
    const regs = [
      { label: 'Dynamical Friction', color: th.violet },
      { label: 'Stellar Loss-Cone', color: th.orange },
      { label: 'Gas Disk Migration', color: th.cyan },
      { label: 'GW Inspiral (Peters)', color: th.emerald },
    ];
    regs.forEach((r, idx) => {
      const y = padT + plotH - 58 + idx * 14;
      ctx.strokeStyle = r.color;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(padL + 10, y - 3);
      ctx.lineTo(padL + 24, y - 3);
      ctx.stroke();
      drawMathText(ctx, r.label, padL + 29, y, { size: 9.6, color: th.text, align: 'left' });
    });
  }

  private drawHardeningTimeCanvas(): void {
    const setup = setupHiDpiCanvas(this.hardeningTimeCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    const d = this.data;
    if (!d || !Array.isArray(d.hardening_track) || d.hardening_track.length < 2) return;

    const padL = 62;
    const padR = 18;
    const padT = 24;
    const padB = 40;
    const plotW = Math.max(120, w - padL - padR);
    const plotH = Math.max(120, h - padT - padB);

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(padL, padT, plotW, plotH);

    const track = d.hardening_track.filter(
      (p) => p && Number.isFinite(p.separation_pc) && p.separation_pc > 0,
    );
    if (track.length < 2) return;
    let aMax = -Infinity;
    let aMin = Infinity;
    for (const p of track) {
      if (p.separation_pc > aMax) aMax = p.separation_pc;
      if (p.separation_pc < aMin) aMin = p.separation_pc;
    }
    if (!Number.isFinite(aMax) || !Number.isFinite(aMin) || aMax <= 0) return;
    aMin = Math.max(1e-9, aMin);
    const logAMin = Math.floor(Math.log10(aMin));
    const logAMax = Math.ceil(Math.log10(aMax));
    const logTMin = -6.0;
    const logTMax = 4.0;

    const toX = (aPc: number) =>
      padL + ((Math.log10(Math.max(1e-12, aPc)) - logAMin) / Math.max(1, logAMax - logAMin)) * plotW;
    const toY = (tGyr: number) =>
      padT + plotH - ((Math.log10(Math.max(1e-9, tGyr)) - logTMin) / (logTMax - logTMin)) * plotH;

    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (let la = logAMin; la <= logAMax; la += 2) {
      const x = toX(Math.pow(10, la));
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + plotH);
      ctx.stroke();
    }
    for (let lt = -6; lt <= 4; lt += 2) {
      const y = toY(Math.pow(10, lt));
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
    }

    // Hubble time line
    const yH = toY(13.8);
    ctx.strokeStyle = th.rose;
    ctx.lineWidth = 1.3;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(padL, yH);
    ctx.lineTo(padL + plotW, yH);
    ctx.stroke();
    ctx.setLineDash([]);
    drawMathText(ctx, 't_H = 13.8 Gyr', padL + 8, yH - 5, { size: 9.6, weight: 600, color: th.rose });

    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, plotW, plotH);
    ctx.clip();

    const drawCurve = (getter: (p: HardeningTrackPoint) => number, color: string, width: number) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      let started = false;
      for (const pt of track) {
        const val = getter(pt);
        if (!Number.isFinite(val) || val <= 0) {
          started = false;
          continue;
        }
        const x = toX(pt.separation_pc);
        const y = toY(val);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
    };

    drawCurve((p) => p.t_df_gyr, th.violet, 1.9);
    drawCurve((p) => p.t_lc_gyr, th.orange, 1.9);
    drawCurve((p) => p.t_gas_gyr, th.cyan, 1.9);
    drawCurve((p) => p.t_gw_gyr, th.emerald, 2.3);

    // Mark a_GW transition
    const aGw = d.hardening?.a_gw_pc;
    if (typeof aGw === 'number' && Number.isFinite(aGw) && aGw > 0) {
      const xAgw = toX(aGw);
      if (xAgw > padL + 4 && xAgw < padL + plotW - 4) {
        ctx.strokeStyle = th.accent;
        ctx.lineWidth = 1.2;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(xAgw, padT);
        ctx.lineTo(xAgw, padT + plotH);
        ctx.stroke();
        ctx.setLineDash([]);
        drawMathText(ctx, 'a_GW', xAgw + 4, padT + 16, { size: 9.8, weight: 600, color: th.accent });
      }
    }
    ctx.restore();

    ctx.strokeStyle = th.border;
    ctx.strokeRect(padL, padT, plotW, plotH);

    ctx.fillStyle = th.textMuted;
    ctx.font = `10px ${UI_SANS}`;
    ctx.textAlign = 'center';
    for (let la = logAMin; la <= logAMax; la += 2) {
      drawMathText(ctx, `10^{${la}}`, toX(Math.pow(10, la)), padT + plotH + 14, { align: 'center', size: 10, color: th.textMuted });
    }
    ctx.textAlign = 'right';
    for (let lt = -6; lt <= 4; lt += 2) {
      drawMathText(ctx, `10^{${lt}}`, padL - 6, toY(Math.pow(10, lt)) + 3, { align: 'right', size: 10, color: th.textMuted });
    }

    drawMathText(ctx, 'Binary Separation a [pc]', padL + plotW / 2, padT + plotH + 32, {
      size: 10.5,
      color: th.textSec,
      align: 'center',
    });
    ctx.save();
    ctx.translate(15, padT + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Hardening Timescale a / |da/dt| [Gyr]', 0, 0, {
      size: 10.5,
      color: th.textSec,
      align: 'center',
    });
    ctx.restore();
  }

  // =========================================================================
  // Tab 3: NANOGrav 15-yr SGWB & LISA Mass-Redshift Horizon Map
  // =========================================================================
  private drawSgwbCanvas(): void {
    const setup = setupHiDpiCanvas(this.sgwbCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    const bm = this.benchmarks;
    const d = this.data;
    if (!bm) return;

    const padL = 74;
    const padR = 16;
    const padT = 22;
    const padB = 38;
    const plotW = Math.max(120, w - padL - padR);
    const plotH = Math.max(110, h - padT - padB);

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(padL, padT, plotW, plotH);

    // X: log10(f [nHz]) in [0.15, 1.85] (~1.4 to 70 nHz)
    // Y: log10(h_c) in [-15.8, -13.3]
    const xMin = 0.15;
    const xMax = 1.85;
    const yMin = -15.8;
    const yMax = -13.3;
    const toX = (fNhz: number) => padL + ((Math.log10(Math.max(0.5, fNhz)) - xMin) / (xMax - xMin)) * plotW;
    const toY = (hc: number) => padT + plotH - ((Math.log10(Math.max(1e-18, hc)) - yMin) / (yMax - yMin)) * plotH;

    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (const xt of [2, 5, 10, 20, 50]) {
      const x = toX(xt);
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + plotH);
      ctx.stroke();
    }
    for (const ly of [-15.5, -15.0, -14.5, -14.0, -13.5]) {
      const y = padT + plotH - ((ly - yMin) / (yMax - yMin)) * plotH;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
    }

    const fYrNhz = 31.688;
    const sgwbAt = (fNhz: number, amp: number) => amp * Math.pow(fNhz / fYrNhz, -2 / 3);

    // NANOGrav 15-yr 1-sigma uncertainty band
    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, plotW, plotH);
    ctx.clip();

    ctx.beginPath();
    for (let i = 0; i <= 40; i++) {
      const fNhz = Math.pow(10, xMin + ((xMax - xMin) * i) / 40);
      const x = toX(fNhz);
      const y = toY(sgwbAt(fNhz, 3.1e-15));
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    for (let i = 40; i >= 0; i--) {
      const fNhz = Math.pow(10, xMin + ((xMax - xMin) * i) / 40);
      ctx.lineTo(toX(fNhz), toY(sgwbAt(fNhz, 1.8e-15)));
    }
    ctx.closePath();
    ctx.fillStyle = th.violet;
    ctx.globalAlpha = th.isLight ? 0.14 : 0.2;
    ctx.fill();
    ctx.globalAlpha = 1;

    // Power-law lines: NANOGrav 15-yr (2.4e-15) & PPTA DR3 (2.04e-15)
    const drawPl = (amp: number, color: string, dash: number[] = []) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.0;
      ctx.setLineDash(dash);
      ctx.beginPath();
      for (let i = 0; i <= 40; i++) {
        const fNhz = Math.pow(10, xMin + ((xMax - xMin) * i) / 40);
        const x = toX(fNhz);
        const y = toY(sgwbAt(fNhz, amp));
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.setLineDash([]);
    };
    drawPl(2.4e-15, th.violet);
    drawPl(2.04e-15, th.cyan, [4, 4]);

    // Active binary overlay if it reaches PTA band
    if (d && Array.isArray(d.strain_curve)) {
      ctx.strokeStyle = th.accent;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      let started = false;
      for (const pt of d.strain_curve) {
        if (
          !pt ||
          !Number.isFinite(pt.freq_hz) ||
          pt.freq_hz <= 0 ||
          !Number.isFinite(pt.h_c_binary)
        ) {
          started = false;
          continue;
        }
        const fNhz = pt.freq_hz * 1e9;
        if (fNhz < 1.2 || fNhz > 80 || pt.h_c_binary <= 1e-18) continue;
        const x = toX(fNhz);
        const y = toY(pt.h_c_binary);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
    }

    // Free-spectrum errorbar points
    if (Array.isArray(bm.nanograv15_free_spectrum)) {
      for (const bin of bm.nanograv15_free_spectrum) {
        if (
          !bin ||
          !Number.isFinite(bin.freq_nhz) ||
          bin.freq_nhz <= 0 ||
          !Number.isFinite(bin.h_c_median) ||
          bin.h_c_median <= 0 ||
          !Number.isFinite(bin.h_c_lo) ||
          bin.h_c_lo <= 0 ||
          !Number.isFinite(bin.h_c_hi) ||
          bin.h_c_hi <= 0
        ) {
          continue;
        }
        const x = toX(bin.freq_nhz);
        const ym = toY(bin.h_c_median);
        const ylo = toY(bin.h_c_lo);
        const yhi = toY(bin.h_c_hi);
        ctx.strokeStyle = th.rose;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(x, ylo);
        ctx.lineTo(x, yhi);
        ctx.stroke();
        ctx.fillStyle = th.rose;
        ctx.beginPath();
        ctx.arc(x, ym, 3.6, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.restore();

    ctx.strokeStyle = th.border;
    ctx.strokeRect(padL, padT, plotW, plotH);

    ctx.fillStyle = th.textMuted;
    ctx.font = `10px ${UI_SANS}`;
    ctx.textAlign = 'center';
    for (const xt of [2, 5, 10, 20, 50]) {
      ctx.fillText(String(xt), toX(xt), padT + plotH + 14);
    }
    ctx.textAlign = 'right';
    for (const ly of [-15.5, -15.0, -14.5, -14.0, -13.5]) {
      const y = padT + plotH - ((ly - yMin) / (yMax - yMin)) * plotH;
      drawMathText(ctx, `10^{${ly.toFixed(1)}}`, padL - 6, y + 3, { align: 'right', size: 10, color: th.textMuted });
    }

    drawMathText(ctx, 'GW Frequency f [nHz]', padL + plotW / 2, padT + plotH + 31, {
      size: 10.5,
      color: th.textSec,
      align: 'center',
    });
    ctx.save();
    ctx.translate(14, padT + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'SGWB Characteristic Strain h_c(f)', 0, 0, {
      size: 10.5,
      color: th.textSec,
      align: 'center',
    });
    ctx.restore();

    drawMathText(ctx, 'NANOGrav 15-yr (A_yr = 2.4e-15)\u2003PPTA\u2003Active Binary', padL + 8, padT + 14, {
      size: 9.6,
      color: th.textSec,
      align: 'left',
    });
  }

  private drawHorizonCanvas(): void {
    const setup = setupHiDpiCanvas(this.horizonCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    const bm = this.benchmarks;
    const d = this.data;
    if (!bm) return;

    const padL = 54;
    const padR = 16;
    const padT = 22;
    const padB = 38;
    const plotW = Math.max(120, w - padL - padR);
    const plotH = Math.max(110, h - padT - padB);

    const grid = bm.lisa_horizon_map;
    if (
      !grid ||
      !Array.isArray(grid.log10_mtot_grid) ||
      !Array.isArray(grid.redshift_grid) ||
      !Array.isArray(grid.snr_grid)
    ) {
      return;
    }
    const nM = grid.log10_mtot_grid.length;
    const nZ = grid.redshift_grid.length;
    if (nM < 2 || nZ < 2) return;

    const mMin = grid.log10_mtot_grid[0];
    const mMax = grid.log10_mtot_grid[nM - 1];
    const zMinRaw = grid.redshift_grid[0];
    const zMaxRaw = grid.redshift_grid[nZ - 1];
    if (
      !Number.isFinite(mMin) ||
      !Number.isFinite(mMax) ||
      mMax <= mMin ||
      !Number.isFinite(zMinRaw) ||
      !Number.isFinite(zMaxRaw) ||
      zMinRaw <= 0 ||
      zMaxRaw <= zMinRaw
    ) {
      return;
    }
    const lzMin = Math.log10(zMinRaw);
    const lzMax = Math.log10(zMaxRaw);

    const toX = (lm: number) => padL + ((lm - mMin) / (mMax - mMin)) * plotW;
    const toY = (z: number) =>
      padT + plotH - ((Math.log10(Math.max(0.05, z)) - lzMin) / (lzMax - lzMin)) * plotH;

    // Render discrete SNR cells colored by log10(SNR)
    const cellW = plotW / (nM - 1);
    const cellH = plotH / (nZ - 1);
    for (let j = 0; j < nZ - 1; j++) {
      for (let i = 0; i < nM - 1; i++) {
        const snr = grid.snr_grid[j * nM + i];
        if (!Number.isFinite(snr)) continue;
        const lsnr = Math.log10(Math.max(1.0, snr));
        const t = Math.max(0, Math.min(1, lsnr / 3.5)); // SNR 1 to ~3000
        let r: number;
        let g: number;
        let b: number;
        if (snr < 10) {
          r = th.isLight ? 241 : 16;
          g = th.isLight ? 243 : 20;
          b = th.isLight ? 246 : 30;
        } else {
          // Teal -> Cyan -> Gold SNR ramp
          r = Math.round(14 + t * 228);
          g = Math.round(92 + t * 115 - Math.abs(t - 0.5) * 30);
          b = Math.round(168 - t * 140);
        }
        ctx.fillStyle = `rgb(${r},${g},${b})`;
        const x = padL + i * cellW;
        const y = padT + plotH - (j + 1) * cellH;
        ctx.fillRect(x, y, cellW + 0.8, cellH + 0.8);
      }
    }

    // Active binary star marker if within horizon bounds
    if (d && Number.isFinite(d.m_tot_msun) && d.m_tot_msun > 0 && Number.isFinite(d.redshift)) {
      const lmTot = Math.log10(Math.max(1, d.m_tot_msun));
      if (lmTot >= mMin && lmTot <= mMax && d.redshift >= 0.05 && d.redshift <= 16) {
        const sx = toX(lmTot);
        const sy = toY(d.redshift);
        drawStar(ctx, sx, sy, 8.5, th.accent, th.isLight ? '#111318' : '#090b10');
        drawMathText(ctx, `Active (SNR ${fmtSnr(d.snr_lisa)})`, Math.min(padL + plotW - 10, sx + 11), sy + 4, {
          size: 9.8,
          weight: 700,
          color: th.isLight ? '#111318' : '#ffffff',
          align: sx > padL + plotW * 0.65 ? 'right' : 'left',
        });
      }
    }

    ctx.strokeStyle = th.border;
    ctx.strokeRect(padL, padT, plotW, plotH);

    ctx.fillStyle = th.textMuted;
    ctx.font = `10px ${UI_SANS}`;
    ctx.textAlign = 'center';
    for (const lm of [4, 5, 6, 7, 8, 9]) {
      drawMathText(ctx, `10^{${lm}}`, toX(lm), padT + plotH + 14, { align: 'center', size: 10, color: th.textMuted });
    }
    ctx.textAlign = 'right';
    for (const zt of [0.1, 0.5, 1, 3, 10]) {
      ctx.fillText(String(zt), padL - 6, toY(zt) + 3);
    }

    drawMathText(ctx, 'Total Binary Mass M_tot [M_sun]', padL + plotW / 2, padT + plotH + 31, {
      size: 10.5,
      color: th.textSec,
      align: 'center',
    });
    ctx.save();
    ctx.translate(14, padT + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Redshift z', 0, 0, {
      size: 10.5,
      color: th.textSec,
      align: 'center',
    });
    ctx.restore();
  }

  // =========================================================================
  // Tab 4: GW Recoil Kick Gauge & Multi-Band EM/CGM Counterpart Lightcurve
  // =========================================================================
  private drawRecoilGaugeCanvas(): void {
    const setup = setupHiDpiCanvas(this.recoilGaugeCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    const d = this.data;
    if (!d || !d.recoil) return;
    const r = d.recoil;
    const finPos = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, v) : 0);

    const padL = 128;
    const padR = 26;
    const padT = 26;
    const padB = 38;
    const plotW = Math.max(120, w - padL - padR);
    const plotH = Math.max(110, h - padT - padB);

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(padL, padT, plotW, plotH);

    const bars: Array<{ label: string; val: number; color: string }> = [
      { label: 'Mass Asymmetry v_m', val: finPos(r.v_mass_kms), color: th.slate },
      { label: 'In-Plane Spin v_perp', val: finPos(r.v_spin_plane_kms), color: th.cyan },
      { label: 'Out-of-Plane v_par', val: finPos(r.v_superkick_kms), color: th.violet },
      { label: 'Wet-Disk Aligned', val: finPos(r.v_kick_wet_aligned_kms), color: th.emerald },
      { label: 'Active Binary v_kick', val: finPos(r.v_kick_kms), color: r.kick_to_esc_ratio >= 1 ? th.rose : th.accent },
      { label: 'Max Superkick', val: finPos(r.v_kick_max_superkick_kms), color: th.orange },
    ];

    const vEsc = finPos(r.v_esc_kms);
    const vMaxKick = finPos(r.v_kick_max_superkick_kms);
    const vMax = Math.max(vEsc * 1.25, vMaxKick * 1.28, 600);
    const toX = (v: number) => padL + (Math.min(v, vMax) / vMax) * plotW;

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (let i = 1; i <= 4; i++) {
      const x = padL + (plotW * i) / 4;
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + plotH);
      ctx.stroke();
    }

    // Bars
    const rowH = plotH / bars.length;
    bars.forEach((b, idx) => {
      const cy = padT + (idx + 0.5) * rowH;
      const bh = Math.min(20, rowH * 0.58);
      const bw = Math.max(2, toX(b.val) - padL);
      ctx.fillStyle = b.color;
      ctx.fillRect(padL, cy - bh / 2, bw, bh);

      drawMathText(ctx, b.label, padL - 8, cy + 4, {
        size: 10,
        weight: idx === 4 ? 700 : 500,
        color: idx === 4 ? th.text : th.textSec,
        align: 'right',
      });
      ctx.fillStyle = th.text;
      ctx.font = `600 10px ${UI_SANS}`;
      ctx.textAlign = 'left';
      ctx.fillText(`${Math.round(b.val)} km/s`, Math.min(padL + plotW - 56, padL + bw + 6), cy + 3);
    });

    // Host escape velocity threshold line
    if (Number.isFinite(r.v_esc_kms) && r.v_esc_kms > 0) {
      const xEsc = toX(vEsc);
      ctx.strokeStyle = th.rose;
      ctx.lineWidth = 1.8;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(xEsc, padT);
      ctx.lineTo(xEsc, padT + plotH);
      ctx.stroke();
      ctx.setLineDash([]);
      drawMathText(ctx, `Host v_esc = ${Math.round(vEsc)} km/s`, Math.min(padL + plotW - 6, xEsc + 5), padT + 13, {
        size: 9.8,
        weight: 700,
        color: th.rose,
        align: xEsc > padL + plotW * 0.62 ? 'right' : 'left',
      });
    }

    ctx.strokeStyle = th.border;
    ctx.strokeRect(padL, padT, plotW, plotH);

    ctx.fillStyle = th.textMuted;
    ctx.font = `10px ${UI_SANS}`;
    ctx.textAlign = 'center';
    for (let i = 0; i <= 4; i++) {
      const val = (vMax * i) / 4;
      ctx.fillText(String(Math.round(val)), padL + (plotW * i) / 4, padT + plotH + 14);
    }
    drawMathText(ctx, 'Recoil Velocity [km/s] (Campanelli+07 / Lousto+12)', padL + plotW / 2, padT + plotH + 31, {
      size: 10.5,
      color: th.textSec,
      align: 'center',
    });
  }

  private drawEmLightcurveCanvas(): void {
    const setup = setupHiDpiCanvas(this.emLightcurveCanvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const th = getPlotTheme();

    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, w, h);

    const d = this.data;
    if (!d || !Array.isArray(d.em_lightcurve) || d.em_lightcurve.length < 2) return;
    const lc = d.em_lightcurve.filter((p) => p && Number.isFinite(p.time_yr) && p.time_yr > 0);
    if (lc.length < 2) return;

    const padL = 58;
    const padR = 16;
    const padT = 24;
    const padB = 38;
    const plotW = Math.max(120, w - padL - padR);
    const plotH = Math.max(110, h - padT - padB);

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(padL, padT, plotW, plotH);

    const logTMin = Math.log10(lc[0].time_yr);
    const logTMax = Math.log10(lc[lc.length - 1].time_yr);
    let minL = Infinity;
    let maxL = -Infinity;
    for (const p of lc) {
      for (const lv of [p.log10_l_xray_erg_s, p.log10_l_uv_erg_s, p.log10_l_radio_erg_s]) {
        if (Number.isFinite(lv)) {
          if (lv < minL) minL = lv;
          if (lv > maxL) maxL = lv;
        }
      }
    }
    if (!Number.isFinite(minL) || !Number.isFinite(maxL)) return;
    const yMin = Math.floor(minL - 0.3);
    const yMax = Math.ceil(maxL + 0.5);

    const toX = (tYr: number) => padL + ((Math.log10(Math.max(1e-7, tYr)) - logTMin) / Math.max(0.5, logTMax - logTMin)) * plotW;
    const toY = (logL: number) => padT + plotH - ((logL - yMin) / Math.max(1, yMax - yMin)) * plotH;

    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (let ly = Math.ceil(yMin); ly <= Math.floor(yMax); ly++) {
      const y = toY(ly);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
    }

    const drawBand = (getter: (p: EmLightcurvePoint) => number, color: string) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      let started = false;
      for (const pt of lc) {
        const val = getter(pt);
        if (!Number.isFinite(val)) {
          started = false;
          continue;
        }
        const x = toX(pt.time_yr);
        const y = toY(val);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
    };

    drawBand((p) => p.log10_l_uv_erg_s, th.violet);
    drawBand((p) => p.log10_l_xray_erg_s, th.cyan);
    drawBand((p) => p.log10_l_radio_erg_s, th.orange);

    ctx.strokeStyle = th.border;
    ctx.strokeRect(padL, padT, plotW, plotH);

    ctx.fillStyle = th.textMuted;
    ctx.font = `10px ${UI_SANS}`;
    ctx.textAlign = 'center';
    for (let i = 0; i <= 4; i++) {
      const lt = logTMin + ((logTMax - logTMin) * i) / 4;
      const tYr = Math.pow(10, lt);
      const lbl = tYr < 0.1 ? `${(tYr * 365.25).toFixed(0)} d` : `${tYr.toFixed(1)} yr`;
      ctx.fillText(lbl, padL + (plotW * i) / 4, padT + plotH + 14);
    }
    ctx.textAlign = 'right';
    for (let ly = Math.ceil(yMin); ly <= Math.floor(yMax); ly += 1) {
      ctx.fillText(String(ly), padL - 6, toY(ly) + 3);
    }

    drawMathText(ctx, 'Time Since Merger t - t_merg', padL + plotW / 2, padT + plotH + 31, {
      size: 10.5,
      color: th.textSec,
      align: 'center',
    });
    ctx.save();
    ctx.translate(15, padT + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'log_10(L [erg/s])', 0, 0, {
      size: 10.5,
      color: th.textSec,
      align: 'center',
    });
    ctx.restore();

    drawMathText(ctx, 'UV/Optical Disk', padL + 10, padT + 15, { size: 9.8, weight: 600, color: th.violet, align: 'left' });
    drawMathText(ctx, 'X-Ray (2-10 keV)', padL + 112, padT + 15, { size: 9.8, weight: 600, color: th.cyan, align: 'left' });
    drawMathText(ctx, 'Radio Afterglow', padL + 220, padT + 15, { size: 9.8, weight: 600, color: th.orange, align: 'left' });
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
