/**
 * Wave 48A — Lyman-alpha Resonant-Line Monte Carlo Radiative Transfer (MCRT)
 * & Extended Fluorescent CGM Halo Studio (`LyaMcrtModal`).
 *
 * 4 high-DPI `<canvas>` tabs with publication math (`formatMathHtml` / `drawMathText`),
 * universal tooltips (`data-tip-*`), and WCAG AAA Dark Obsidian & Light Alabaster contrast:
 *   1. Emergent Lya Profile (B/R & Delta v_peak)
 *   2. LyC Leakage Plane (Verhamme+15 / Izotov+18 & LzLCS)
 *   3. Extended Lya SB Halo (VLT/MUSE Leclercq+17, Wisotzki+18 & Keck/KCWI)
 *   4. Photon Scattering Diagnostics (N_scat histogram, trajectories, dust budget & CSV/LaTeX/BibTeX)
 */

import { API_BASE } from '../api/client';
import { readApiErrorMessage } from '../api/coreClient';
import { setLabRefusal } from '../lib/labRefusal';
import { copyTextToClipboard } from '../lib/kinematics';
import { store } from '../state/store';
import { setupHiDpiCanvas } from '../utils/canvasHiDpi';
import { drawMathText, escapeHtml, formatMathHtml } from '../utils/mathFormat';
import { safeExp, safeFixed, safeRoundLocale, safeScaledFixed } from '../utils/safeFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { bindBackdropClickGuard } from '../lib/modalOverlayGuard';
import { downloadTextFile as triggerDownload, sanitizeExportFilename } from '../lib/exportUtils';
import { UI_SANS, UI_MONO } from '../utils/typography';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
export type LyaMcrtTabId = 'profile' | 'lyc' | 'halo' | 'diagnostics';
export type LyaPresetId =
  | 'outflow_starburst'
  | 'infall_cold_stream'
  | 'static_neufeld'
  | 'lyc_leaker'
  | 'active_snapshot';

const LYA_TAB_IDS = new Set<LyaMcrtTabId>(['profile', 'lyc', 'halo', 'diagnostics']);
const LYA_PRESET_IDS = new Set<LyaPresetId>([
  'outflow_starburst',
  'infall_cold_stream',
  'static_neufeld',
  'lyc_leaker',
  'active_snapshot',
]);

function finiteOr(raw: unknown, fallback = 0): number {
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : fallback;
}

function clampFinite(raw: unknown, min: number, max: number, fallback: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  return Math.max(min, Math.min(max, raw));
}

export interface LyaMcrtModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}

interface LyaSurfaceBrightnessBin {
  r_in_kpc: number;
  r_mid_kpc: number;
  r_out_kpc: number;
  sb_1e18_cgs: number;
  log10_sb_cgs: number;
  log10_sb_fit: number;
  photon_count: number;
}

interface ScatteringHistBin {
  log_n_min: number;
  log_n_mid: number;
  log_n_max: number;
  count: number;
  fraction: number;
}

interface PhotonTrajectorySummary {
  photon_id: number;
  outcome: string;
  n_scatterings: number;
  v_initial_kms: number;
  v_final_kms: number;
  r_escape_kpc: number;
  v_history_kms: number[];
}

interface LyaMcrtResult {
  mode: string;
  source_label: string;
  log_nhi: number;
  temp_k: number;
  v_exp_kms: number;
  tau_dust: number;
  dust_albedo: number;
  sigma_i_kms: number;
  clump_covering_factor: number;
  r_halo_kpc: number;
  redshift: number;
  tau0_line_center: number;
  voigt_a: number;
  a_tau0: number;
  x_crit: number;
  n_photons: number;
  n_escaped: number;
  n_absorbed_dust: number;
  f_esc_lya: number;
  mean_n_scat: number;
  median_n_scat: number;
  max_n_scat: number;
  velocity_kms: number[];
  flux_norm: number[];
  intrinsic_flux_norm: number[];
  v_blue_kms: number;
  v_red_kms: number;
  delta_v_peak_kms: number;
  neufeld_delta_v_kms: number;
  blue_to_red_ratio: number;
  fwhm_kms: number;
  f_esc_lyc_proxy: number;
  lyc_regime: string;
  sb_profile: LyaSurfaceBrightnessBin[];
  halo_scale_length_kpc: number;
  scattering_histogram: ScatteringHistBin[];
  sample_trajectories: PhotonTrajectorySummary[];
  elapsed_ms: number;
}

interface LycLeakerPoint {
  name: string;
  survey: string;
  redshift: number;
  delta_v_peak_kms: number;
  f_esc_lyc: number;
  f_esc_lya: number;
}

interface MuseHaloBenchmarkPoint {
  r_kpc: number;
  log10_sb_median: number;
  log10_sb_lo: number;
  log10_sb_hi: number;
}

interface LyaBenchmarksBundle {
  lyc_leakers: LycLeakerPoint[];
  izotov18_curve_dv_kms: number[];
  izotov18_curve_fesc_lyc: number[];
  muse_leclercq17: MuseHaloBenchmarkPoint[];
  muse_wisotzki18: MuseHaloBenchmarkPoint[];
  kcwi_nebula_median: MuseHaloBenchmarkPoint[];
  muse_typical_rh_kpc: number;
  kcwi_typical_rh_kpc: number;
  bibtex: string;
}

interface ShellParams {
  preset: LyaPresetId;
  log_nhi: number;
  temp_k: number;
  v_exp_kms: number;
  tau_dust: number;
  clump_covering_factor: number;
  sigma_i_kms: number;
  n_photons: number;
}

const PRESET_CONFIGS: Record<Exclude<LyaPresetId, 'active_snapshot'>, Omit<ShellParams, 'preset'>> = {
  outflow_starburst: {
    log_nhi: 19.5,
    temp_k: 10000,
    v_exp_kms: 150,
    tau_dust: 0.25,
    clump_covering_factor: 1.0,
    sigma_i_kms: 45,
    n_photons: 4000,
  },
  infall_cold_stream: {
    log_nhi: 19.4,
    temp_k: 12000,
    v_exp_kms: -150,
    tau_dust: 0.12,
    clump_covering_factor: 1.0,
    sigma_i_kms: 40,
    n_photons: 4000,
  },
  static_neufeld: {
    log_nhi: 19.6,
    temp_k: 10000,
    v_exp_kms: 0,
    tau_dust: 0.0,
    clump_covering_factor: 1.0,
    sigma_i_kms: 20,
    n_photons: 4000,
  },
  lyc_leaker: {
    log_nhi: 18.2,
    temp_k: 15000,
    v_exp_kms: 65,
    tau_dust: 0.05,
    clump_covering_factor: 0.72,
    sigma_i_kms: 35,
    n_photons: 4000,
  },
};

const STYLE_ID = 'cgs-lya-mcrt-modal-styles';

function getCanvasPalette(): {
  bg: string;
  plotBg: string;
  grid: string;
  axis: string;
  text: string;
  muted: string;
  blue: string;
  red: string;
  gold: string;
  emerald: string;
  violet: string;
  cyan: string;
  leakerZone: string;
} {
  const isLight =
    typeof document !== 'undefined' &&
    document.documentElement.getAttribute('data-theme') === 'light';
  if (isLight) {
    return {
      bg: '#f8fafc',
      plotBg: '#ffffff',
      grid: 'rgba(15, 23, 42, 0.10)',
      axis: 'rgba(15, 23, 42, 0.55)',
      text: '#0f172a',
      muted: '#475569',
      blue: '#1d4ed8',
      red: '#b91c1c',
      gold: '#b45309',
      emerald: '#047857',
      violet: '#6d28d9',
      cyan: '#0e7490',
      leakerZone: 'rgba(4, 120, 87, 0.09)',
    };
  }
  return {
    bg: '#0c1018',
    plotBg: '#101622',
    grid: 'rgba(148, 163, 184, 0.14)',
    axis: 'rgba(203, 213, 225, 0.52)',
    text: '#f1f5f9',
    muted: '#94a3b8',
    blue: '#60a5fa',
    red: '#f87171',
    gold: '#fbbf24',
    emerald: '#34d399',
    violet: '#a78bfa',
    cyan: '#22d3ee',
    leakerZone: 'rgba(52, 211, 153, 0.10)',
  };
}

function ensureLyaMcrtStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    .lya-backdrop {
      z-index: var(--z-modal, 200);
      padding: 16px;
    }
    .lya-card {
      width: min(1240px, 96vw);
      height: min(88vh, 840px);
      display: flex;
      flex-direction: column;
      border-radius: 14px;
      background: var(--bg-surface-solid);
      border: 1px solid var(--border-strong);
      box-shadow: var(--shadow-modal);
      color: var(--text-primary);
      overflow: hidden;
    }
    .lya-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 12px 16px;
      background: var(--bg-chrome);
      border-bottom: 1px solid var(--border-hairline);
      flex-wrap: wrap;
    }
    .lya-title-wrap {
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
    }
    .lya-title-row {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .lya-title {
      font-size: 14.5px;
      font-weight: 660;
      margin: 0;
      color: var(--text-primary);
    }
    .lya-badge {
      font-family: var(--font-mono);
      font-size: 10.5px;
      font-weight: 620;
      padding: 2px 8px;
      border-radius: 999px;
      background: var(--accent-soft);
      border: 1px solid var(--accent-border);
      color: var(--accent-text);
    }
    .lya-subtitle {
      font-size: 11.5px;
      color: var(--text-secondary);
    }
    .lya-header-right {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .lya-tabs {
      display: inline-flex;
      padding: 3px;
      border-radius: 8px;
      background: var(--bg-surface-2);
      border: 1px solid var(--border-hairline);
      gap: 2px;
      flex-wrap: wrap;
    }
    .lya-tab-btn {
      appearance: none;
      border: 1px solid transparent;
      background: transparent;
      color: var(--text-secondary);
      font-size: 11.5px;
      font-weight: 580;
      padding: 5px 10px;
      border-radius: 6px;
      cursor: pointer;
      white-space: nowrap;
      transition: background 140ms ease, color 140ms ease, border-color 140ms ease;
    }
    .lya-tab-btn:hover {
      background: var(--bg-hover);
      color: var(--text-primary);
    }
    .lya-tab-btn.active {
      background: var(--accent-soft);
      border-color: var(--accent-border);
      color: var(--accent-text);
    }
    .lya-body {
      flex: 1 1 auto;
      min-height: 0;
      display: grid;
      grid-template-columns: 310px minmax(0, 1fr);
      overflow: hidden;
    }
    @media (max-width: 920px) {
      .lya-body {
        grid-template-columns: 1fr;
        overflow-y: auto;
      }
    }
    .lya-controls {
      border-right: 1px solid var(--border-hairline);
      background: var(--bg-surface);
      padding: 10px 12px;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 7px;
    }
    .lya-ctrl-head {
      font-size: 10.5px;
      font-weight: 680;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--text-secondary);
    }
    .lya-select {
      width: 100%;
      box-sizing: border-box;
      padding: 6px 9px;
      border-radius: 7px;
      border: 1px solid var(--border-strong);
      background: var(--bg-surface-solid);
      color: var(--text-primary);
      font-size: 11.5px;
      font-weight: 560;
    }
    .lya-slider-group {
      display: flex;
      flex-direction: column;
      gap: 2px;
      padding: 6px 9px;
      border-radius: 8px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-surface-2);
    }
    .lya-slider-top {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 8px;
      font-size: 11.5px;
      color: var(--text-primary);
    }
    .lya-slider-val {
      font-family: var(--font-mono);
      font-size: 11.5px;
      font-weight: 640;
      color: var(--accent-text);
    }
    .lya-range {
      width: 100%;
      accent-color: var(--gold, #d97706);
      cursor: pointer;
    }
    .lya-slider-hint {
      font-size: 10.5px;
      color: var(--text-muted);
    }
    .lya-btn {
      appearance: none;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 5px;
      padding: 6px 11px;
      border-radius: 7px;
      border: 1px solid var(--border-strong);
      background: var(--bg-surface-solid);
      color: var(--text-primary);
      font-size: 11.5px;
      font-weight: 600;
      cursor: pointer;
      white-space: nowrap;
      transition: background 130ms ease, border-color 130ms ease;
    }
    .lya-btn:hover:not(:disabled) {
      background: var(--bg-hover);
      border-color: var(--accent-border);
    }
    .lya-btn-primary {
      background: var(--accent-soft);
      border-color: var(--accent-border);
      color: var(--accent-text);
    }
    .lya-main {
      display: flex;
      flex-direction: column;
      min-height: 0;
      background: var(--bg-surface-solid);
      overflow-y: auto;
      padding: 13px 16px;
      gap: 12px;
    }
    .lya-kpi-grid {
      display: grid;
      grid-template-columns: repeat(5, minmax(0, 1fr));
      gap: 8px;
    }
    @media (max-width: 1080px) {
      .lya-kpi-grid {
        grid-template-columns: repeat(3, minmax(0, 1fr));
      }
    }
    .lya-kpi-card {
      padding: 8px 10px;
      border-radius: 8px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-surface-2);
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .lya-kpi-label {
      font-size: 10.5px;
      color: var(--text-secondary);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .lya-kpi-val {
      font-family: var(--font-mono);
      font-size: 14px;
      font-weight: 680;
      color: var(--text-primary);
    }
    .lya-kpi-sub {
      font-size: 10px;
      color: var(--text-muted);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .lya-canvas-card {
      border-radius: 10px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-surface-2);
      padding: 10px 12px;
      display: flex;
      flex-direction: column;
      gap: 8px;
      flex: 1 1 auto;
      min-height: 330px;
    }
    .lya-canvas-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      font-size: 12px;
      font-weight: 620;
      color: var(--text-primary);
    }
    .lya-canvas-meta {
      font-family: var(--font-mono);
      font-size: 11px;
      color: var(--text-secondary);
    }
    .lya-canvas {
      width: 100%;
      height: 360px;
      display: block;
      border-radius: 7px;
      border: 1px solid var(--border-hairline);
    }
    .lya-diag-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 10px;
    }
    @media (max-width: 960px) {
      .lya-diag-grid {
        grid-template-columns: 1fr;
      }
    }
    .lya-diag-canvas {
      width: 100%;
      height: 245px;
      display: block;
      border-radius: 7px;
      border: 1px solid var(--border-hairline);
    }
    .lya-budget-bar {
      height: 12px;
      border-radius: 999px;
      overflow: hidden;
      display: flex;
      background: var(--bg-surface-solid);
      border: 1px solid var(--border-hairline);
    }
    .lya-budget-esc {
      background: #10b981;
      height: 100%;
    }
    .lya-budget-dust {
      background: #ef4444;
      height: 100%;
    }
    .lya-footer {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 9px 16px;
      border-top: 1px solid var(--border-hairline);
      background: var(--bg-chrome);
      flex-wrap: wrap;
    }
    .lya-footer-group {
      display: flex;
      align-items: center;
      gap: 7px;
      flex-wrap: wrap;
    }
    .lya-status {
      font-family: var(--font-mono);
      font-size: 11px;
      color: var(--text-secondary);
    }
  
    @media (prefers-reduced-motion: reduce) {
      .lya-tab-btn,
      .lya-btn {
        animation: none !important;
        transition: none !important;
      }
    }
`;
  document.head.appendChild(style);
}

export class LyaMcrtModal {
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
  private _unbindBackdropGuard: (() => void) | null = null;
  private destroyed = false;
  private themeRafId: number | null = null;
  readonly el: HTMLElement;
  private openState = false;
  private activeTab: LyaMcrtTabId = 'profile';
  private params: ShellParams = {
    preset: 'outflow_starburst',
    ...PRESET_CONFIGS.outflow_starburst,
  };
  private result: LyaMcrtResult | null = null;
  private benchmarks: LyaBenchmarksBundle | null = null;
  private runSeq = 0;
  private debounceTimer: number | null = null;
  private runAbort: AbortController | null = null;
  private benchmarksAbort: AbortController | null = null;
  private exportAbort: AbortController | null = null;

  private presetSelect!: HTMLSelectElement;
  private kpiGridEl!: HTMLElement;
  private tabStageEl!: HTMLElement;
  private statusEl!: HTMLElement;
  private runtimeBadgeEl!: HTMLElement;

  constructor(private readonly opts: LyaMcrtModalOptions = {}) {
    ensureLyaMcrtStyles();
    this.el = document.createElement('div');
    this.el.setAttribute('aria-hidden', 'true');
    this.el.className = 'modal-backdrop lya-backdrop';
    this.el.setAttribute('data-modal', 'lya-mcrt');
    this.renderShell();

    this._unsubStore = store.subscribe((_st, changed) => {
      if (this.destroyed || !this.openState || !changed?.has('theme')) return;
      if (this.themeRafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this.themeRafId);
      }
      if (typeof requestAnimationFrame === 'function') {
        this.themeRafId = requestAnimationFrame(() => {
          this.themeRafId = null;
          if (!this.destroyed && this.openState) this.renderActiveTab();
        });
      } else {
        this.renderActiveTab();
      }
    });
  }

  isOpen(): boolean {
    return this.openState;
  }

  open(tab?: LyaMcrtTabId): void {
    if (this.destroyed) return;
    this.el.setAttribute('aria-hidden', 'false');
    (this._focusTrap ??= new ModalFocusTrap(this.el, { onEscape: () => this.close() })).activate();
    if (tab && LYA_TAB_IDS.has(tab)) this.activeTab = tab;
    this.openState = true;
    this.el.classList.add('open');
    this.syncTabs();
    uisfx.play('popover-open');
    void this.ensureBenchmarksAndRun();
    this._bindRovingTablists();
  }

  close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    if (this.debounceTimer !== null) {
      window.clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.themeRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.themeRafId);
      this.themeRafId = null;
    }
    this.runSeq += 1;
    this.runAbort?.abort();
    this.runAbort = null;
    this.benchmarksAbort?.abort();
    this.benchmarksAbort = null;
    this.exportAbort?.abort();
    this.exportAbort = null;
    this.el.setAttribute('aria-hidden', 'true');
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!this.openState) return;
    this.openState = false;
    this.el.classList.remove('open');
    if (!opts?.silent) uisfx.play('popover-close');
    this.opts.onClose?.();
  }

  private renderShell(): void {
    this.el.innerHTML = `
      <div class="lya-card" role="dialog" aria-modal="true" aria-labelledby="cgs-lya-mcrt-title" tabindex="-1">
        <div class="lya-header">
          <div class="lya-title-wrap">
            <div class="lya-title-row">
              <h2 id="cgs-lya-mcrt-title" class="lya-title">${formatMathHtml('Lyα Resonant-Line MCRT & Fluorescent CGM Halo')}</h2>
              <span class="lya-badge">RASCAS / COLT / TLAC</span>
              <span class="lya-badge" data-slot="runtime-badge">Ready</span>
            </div>
            <div class="lya-subtitle">${formatMathHtml('Exact Voigt H(a, x) + Core-Skipping, Verhamme+15 & Izotov+18 LyC, VLT/MUSE & Keck/KCWI Halos')}</div>
          </div>
          <div class="lya-header-right">
            <div class="lya-tabs" role="tablist" aria-label="Ly-alpha MCRT views">
              <button type="button" id="lya-tab-profile" class="lya-tab-btn active" role="tab" tabindex="0" data-tab="profile" aria-selected="true" aria-controls="lya-panel-stage">${formatMathHtml('1. Emergent Lyα Profile')}</button>
              <button type="button" id="lya-tab-lyc" class="lya-tab-btn" role="tab" tabindex="-1" data-tab="lyc" aria-selected="false" aria-controls="lya-panel-stage">2. LyC Leakage Plane</button>
              <button type="button" id="lya-tab-halo" class="lya-tab-btn" role="tab" tabindex="-1" data-tab="halo" aria-selected="false" aria-controls="lya-panel-stage">${formatMathHtml('3. Extended Lyα SB Halo')}</button>
              <button type="button" id="lya-tab-diagnostics" class="lya-tab-btn" role="tab" tabindex="-1" data-tab="diagnostics" aria-selected="false" aria-controls="lya-panel-stage">4. Scattering Diagnostics</button>
            </div>
            <button type="button" class="icon-btn" data-action="close" aria-label="Close Ly-alpha MCRT" data-tip-title="Close" data-tip="Close Ly-alpha MCRT (Esc).">
              ${iconSvg('close', 14)}
            </button>
          </div>
        </div>

        <div class="lya-body">
          <aside class="lya-controls" aria-label="Monte Carlo Radiative Transfer Controls">
            <div class="lya-ctrl-head">Astrophysical Preset / Mode</div>
            <select class="lya-select" data-slot="preset-select" aria-label="Ly-alpha MCRT Preset">
              <option value="outflow_starburst">Outflowing Starburst (v_exp = +150 km/s)</option>
              <option value="infall_cold_stream">Infalling Cold Stream (v_exp = -150 km/s)</option>
              <option value="static_neufeld">Static Slab / Neufeld (1990) Benchmark</option>
              <option value="lyc_leaker">Compact LyC Leaker (Izotov+18)</option>
              <option value="active_snapshot">Active Snapshot CGM (3D Radial Profile)</option>
            </select>

            <div class="lya-slider-group" data-tip-title="Neutral Hydrogen Column Density" data-tip="Controls optical depth tau_0 and Neufeld (a tau_0)^(1/3) peak separation.">
              <div class="lya-slider-top">
                <label for="lya-log-nhi">log<sub>10</sub>(<i>N</i><sub>HI</sub> / cm<sup>&minus;2</sup>)</label>
                <span class="lya-slider-val" data-val="log_nhi">19.50</span>
              </div>
              <input id="lya-log-nhi" type="range" class="lya-range" data-param="log_nhi" min="17.0" max="21.5" step="0.1" value="19.5" aria-label="Neutral hydrogen column density log10 N_HI" />
              <span class="lya-slider-hint">17.0 (LyC-thin) to 21.5 (DLA)</span>
            </div>

            <div class="lya-slider-group" data-tip-title="Bulk Shell Velocity" data-tip="Positive v_exp drives red-peak dominance (outflow); negative drives blue-peak dominance (inflow).">
              <div class="lya-slider-top">
                <label for="lya-v-exp">Bulk Velocity <i>v</i><sub>exp</sub> [km s<sup>&minus;1</sup>]</label>
                <span class="lya-slider-val" data-val="v_exp_kms">+150</span>
              </div>
              <input id="lya-v-exp" type="range" class="lya-range" data-param="v_exp_kms" min="-300" max="400" step="10" value="150" aria-label="Bulk shell velocity v_exp in km/s" />
              <span class="lya-slider-hint">&minus;300 Inflow, 0 Static, +400 Outflow</span>
            </div>

            <div class="lya-slider-group" data-tip-title="Gas Kinetic Temperature" data-tip="Sets thermal Doppler speed v_th and Voigt damping wing parameter a_V.">
              <div class="lya-slider-top">
                <label for="lya-log-temp">Temperature log<sub>10</sub>(<i>T</i> / K)</label>
                <span class="lya-slider-val" data-val="temp_k">10,000 K</span>
              </div>
              <input id="lya-log-temp" type="range" class="lya-range" data-param="log_temp" min="3.0" max="5.0" step="0.05" value="4.0" aria-label="Gas kinetic temperature log10 T" />
              <span class="lya-slider-hint">10<sup>3</sup> K (cold) to 10<sup>5</sup> K (warm CGM)</span>
            </div>

            <div class="lya-slider-group" data-tip-title="Dust Optical Depth" data-tip="Dust absorption + Henyey-Greenstein scattering (albedo A = 0.32). τ_dust = 0 enforces f(esc) = 1.0.">
              <div class="lya-slider-top">
                <label for="lya-tau-dust">Dust Optical Depth &tau;<sub>dust</sub></label>
                <span class="lya-slider-val" data-val="tau_dust">0.25</span>
              </div>
              <input id="lya-tau-dust" type="range" class="lya-range" data-param="tau_dust" min="0.0" max="2.0" step="0.05" value="0.25" aria-label="Dust optical depth tau_dust" />
              <span class="lya-slider-hint">0.00 (dust-free) to 2.00 (dusty)</span>
            </div>

            <div class="lya-slider-group" data-tip-title="Clumpy Covering Factor" data-tip="Gronke+16 multiphase clumping factor fc; fc < 1 opens optically thin interclump LyC channels.">
              <div class="lya-slider-top">
                <label for="lya-clump-fc">Covering Factor <i>f</i><sub>c</sub></label>
                <span class="lya-slider-val" data-val="clump_covering_factor">1.00</span>
              </div>
              <input id="lya-clump-fc" type="range" class="lya-range" data-param="clump_covering_factor" min="0.25" max="1.0" step="0.05" value="1.0" aria-label="Clumpy covering factor f_c" />
              <span class="lya-slider-hint">0.25 (porous) to 1.00 (uniform shell)</span>
            </div>

            <div class="lya-slider-group" data-tip-title="Photon Packet Count" data-tip="More photon packets improve Monte Carlo SNR; parallelized across all CPU cores via rayon.">
              <div class="lya-slider-top">
                <label for="lya-n-photons">Photon Packets <i>N</i><sub>ph</sub></label>
                <span class="lya-slider-val" data-val="n_photons">4,000</span>
              </div>
              <input id="lya-n-photons" type="range" class="lya-range" data-param="n_photons" min="1000" max="12000" step="1000" value="4000" aria-label="Photon packet count N_ph" />
              <span class="lya-slider-hint">1,000 (fast) to 12,000 (high-SNR)</span>
            </div>

            <button
              type="button"
              class="lya-btn lya-btn-primary"
              data-action="rerun"
              data-tip-title="Run MCRT Simulation"
              data-tip="Execute the pure-Rust rayon-parallelized Monte Carlo resonant transfer immediately."
            >Run Ly&alpha; MCRT</button>
          </aside>

          <section class="lya-main" aria-label="Ly-alpha MCRT Results and Visualizations">
            <div class="lya-kpi-grid" data-slot="kpi-grid"></div>
            <div id="lya-panel-stage" role="tabpanel" aria-labelledby="lya-tab-profile" data-slot="tab-stage" style="display:flex;flex-direction:column;gap:12px;flex:1 1 auto;"></div>
          </section>
        </div>

        <div class="lya-footer">
          <div class="lya-footer-group">
            <button type="button" class="lya-btn" data-action="export-csv" data-tip-title="Download Spectrum CSV" data-tip="Export emergent and intrinsic Ly-alpha line profiles as CSV.">Export CSV</button>
            <button type="button" class="lya-btn" data-action="copy-latex" data-tip-title="Copy ApJ LaTeX Table" data-tip="Copy publication-ready deluxetable summary for AAS / ApJ manuscripts.">Copy ApJ LaTeX</button>
            <button type="button" class="lya-btn" data-action="copy-bibtex" data-tip-title="Copy ADS BibTeX" data-tip="Copy verified BibTeX citations (Neufeld+90, Verhamme+06/15, Gronke+16, Leclercq+17, Wisotzki+18, Izotov+18, RASCAS).">Copy BibTeX</button>
          </div>
          <span class="lya-status" data-slot="status" role="status" aria-live="polite">Ready</span>
        </div>
      </div>
    `;

    this.presetSelect = this.el.querySelector('[data-slot="preset-select"]')!;
    this.kpiGridEl = this.el.querySelector('[data-slot="kpi-grid"]')!;
    this.tabStageEl = this.el.querySelector('[data-slot="tab-stage"]')!;
    this.statusEl = this.el.querySelector('[data-slot="status"]')!;
    this.runtimeBadgeEl = this.el.querySelector('[data-slot="runtime-badge"]')!;

    this._unbindBackdropGuard = bindBackdropClickGuard(this.el, () => this.close());
    this.el.querySelector('[data-action="close"]')?.addEventListener('click', () => this.close());

    this.el.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (this.destroyed) return;
        const nextTab = btn.dataset.tab as LyaMcrtTabId;
        if (!LYA_TAB_IDS.has(nextTab) || nextTab === this.activeTab) return;
        this.activeTab = nextTab;
        uisfx.play('select');
        this.syncTabs();
        this.renderActiveTab();
      });
    });

    this.presetSelect.addEventListener('change', () => {
      if (this.destroyed) return;
      const preset = this.presetSelect.value as LyaPresetId;
      if (!LYA_PRESET_IDS.has(preset)) {
        this.presetSelect.value = this.params.preset;
        return;
      }
      this.params.preset = preset;
      if (preset !== 'active_snapshot') {
        Object.assign(this.params, PRESET_CONFIGS[preset]);
        this.syncControlInputs();
      }
      uisfx.play('select');
      void this.runSimulation();
    });

    this.el.querySelectorAll<HTMLInputElement>('[data-param]').forEach((inp) => {
      inp.addEventListener('input', () => {
        if (this.destroyed) return;
        const key = inp.dataset.param!;
        const rawStr = inp.value.trim();
        const v = Number(rawStr);
        if (!rawStr || !Number.isFinite(v)) return;
        if (key === 'log_nhi') {
          this.params.log_nhi = clampFinite(v, 17.0, 21.5, this.params.log_nhi);
          if (v !== this.params.log_nhi) inp.value = String(this.params.log_nhi);
        } else if (key === 'v_exp_kms') {
          this.params.v_exp_kms = clampFinite(v, -300, 400, this.params.v_exp_kms);
          if (v !== this.params.v_exp_kms) inp.value = String(this.params.v_exp_kms);
        } else if (key === 'log_temp') {
          const lt = clampFinite(v, 3.0, 5.0, Math.log10(Math.max(1000, this.params.temp_k)));
          this.params.temp_k = Math.round(Math.pow(10, lt));
          if (v !== lt) inp.value = String(lt);
        } else if (key === 'tau_dust') {
          this.params.tau_dust = clampFinite(v, 0.0, 2.0, this.params.tau_dust);
          if (v !== this.params.tau_dust) inp.value = String(this.params.tau_dust);
        } else if (key === 'clump_covering_factor') {
          this.params.clump_covering_factor = clampFinite(v, 0.25, 1.0, this.params.clump_covering_factor);
          if (v !== this.params.clump_covering_factor) inp.value = String(this.params.clump_covering_factor);
        } else if (key === 'n_photons') {
          this.params.n_photons = Math.round(clampFinite(v, 1000, 12000, this.params.n_photons));
          if (v !== this.params.n_photons) inp.value = String(this.params.n_photons);
        } else {
          return;
        }
        if (this.params.preset === 'active_snapshot' && key !== 'n_photons') {
          this.params.preset = 'outflow_starburst';
          this.presetSelect.value = 'outflow_starburst';
        }
        this.syncControlLabels();
        this.scheduleRun();
      });
    });

    this.el.querySelector('[data-action="rerun"]')?.addEventListener('click', () => {
      uisfx.play('click');
      void this.runSimulation();
    });

    this.el.querySelector('[data-action="export-csv"]')?.addEventListener('click', () => {
      void this.exportArtifact('csv');
    });
    this.el.querySelector('[data-action="copy-latex"]')?.addEventListener('click', () => {
      void this.exportArtifact('latex');
    });
    this.el.querySelector('[data-action="copy-bibtex"]')?.addEventListener('click', () => {
      void this.exportArtifact('bibtex');
    });

    this.syncControlInputs();
  }

  private syncTabs(): void {
    syncRovingTablistState(Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-tab]')), (btn) => btn.dataset.tab === this.activeTab);
    this.tabStageEl.setAttribute('aria-labelledby', `lya-tab-${this.activeTab}`);
  }

  private syncControlInputs(): void {
    const setInp = (param: string, val: number) => {
      const el = this.el.querySelector<HTMLInputElement>(`[data-param="${param}"]`);
      if (el) el.value = String(val);
    };
    setInp('log_nhi', this.params.log_nhi);
    setInp('v_exp_kms', this.params.v_exp_kms);
    setInp('log_temp', Number(Math.log10(Math.max(1000, this.params.temp_k)).toFixed(2)));
    setInp('tau_dust', this.params.tau_dust);
    setInp('clump_covering_factor', this.params.clump_covering_factor);
    setInp('n_photons', this.params.n_photons);
    this.syncControlLabels();
  }

  private syncControlLabels(): void {
    const setLbl = (key: string, txt: string) => {
      const el = this.el.querySelector(`[data-val="${key}"]`);
      if (el) el.textContent = txt;
    };
    setLbl('log_nhi', this.params.log_nhi.toFixed(2));
    setLbl('v_exp_kms', `${this.params.v_exp_kms >= 0 ? '+' : ''}${Math.round(this.params.v_exp_kms)}`);
    setLbl('temp_k', `${Math.round(this.params.temp_k).toLocaleString()} K`);
    setLbl('tau_dust', this.params.tau_dust.toFixed(2));
    setLbl('clump_covering_factor', this.params.clump_covering_factor.toFixed(2));
    setLbl('n_photons', this.params.n_photons.toLocaleString());
  }

  private scheduleRun(): void {
    if (this.debounceTimer !== null) window.clearTimeout(this.debounceTimer);
    this.debounceTimer = window.setTimeout(() => {
      this.debounceTimer = null;
      if (this.destroyed || !this.openState) return;
      void this.runSimulation();
    }, 110);
  }

  private async ensureBenchmarksAndRun(): Promise<void> {
    if (this.destroyed) return;
    let benchPromise: Promise<void> = Promise.resolve();
    if (!this.benchmarks) {
      this.benchmarksAbort?.abort();
      const ctrl = new AbortController();
      this.benchmarksAbort = ctrl;
      benchPromise = fetch(`${API_BASE}/api/lya-mcrt/benchmarks`, { signal: ctrl.signal })
        .then(async (res) => {
          if (this.destroyed || ctrl.signal.aborted || !this.openState) return;
          if (res.ok) {
            const bundle = (await res.json()) as LyaBenchmarksBundle;
            if (this.destroyed || ctrl.signal.aborted || !this.openState) return;
            if (bundle && typeof bundle === 'object') {
              this.benchmarks = bundle;
            }
          }
        })
        .catch(() => {
          // tolerate offline start / close abort
        })
        .finally(() => {
          if (this.benchmarksAbort === ctrl) this.benchmarksAbort = null;
        });
    }
    await Promise.all([benchPromise, this.runSimulation()]);
    if (!this.destroyed && this.openState && this.result) {
      this.renderActiveTab();
    }
  }

  private async runSimulation(): Promise<void> {
    if (this.destroyed) return;
    this.runAbort?.abort();
    const ctrl = new AbortController();
    this.runAbort = ctrl;
    const seq = ++this.runSeq;
    this.statusEl.removeAttribute?.('data-state');
    this.statusEl.textContent = 'Running rayon-parallelized Ly-alpha MCRT...';

    try {
      let resp: Response;
      if (this.params.preset === 'active_snapshot') {
        const active = store.get()?.activeObject;
        if (!active || !active.id) {
          if (seq === this.runSeq && !this.destroyed && this.openState) {
            this.result = null;
            setLabRefusal(this.el, '.lya-main', 'No active snapshot selected for CGM radial profile');
            this.statusEl.textContent = 'No active snapshot selected for CGM radial profile';
          }
          return;
        }
        resp = await fetch(`${API_BASE}/api/lya-mcrt/run-snapshot`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: ctrl.signal,
          body: JSON.stringify({
            // an opened file is the server's own snapshot, not an object it can look up
            ...(active.hdf5Path || active.id.startsWith('native-') ? {} : { object_id: active.id }),
            scale: active.scale,
            suite: active.suite,
            n_shells: 14,
            n_photons: Math.round(clampFinite(this.params.n_photons, 1000, 12000, 4000)),
            seed: 48001,
          }),
        });
      } else {
        resp = await fetch(`${API_BASE}/api/lya-mcrt/run-shell`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: ctrl.signal,
          body: JSON.stringify({
            preset: this.params.preset,
            log_nhi: clampFinite(this.params.log_nhi, 17.0, 21.5, 19.5),
            temp_k: clampFinite(this.params.temp_k, 1000, 100000, 10000),
            v_exp_kms: clampFinite(this.params.v_exp_kms, -300, 400, 150),
            tau_dust: clampFinite(this.params.tau_dust, 0.0, 2.0, 0.25),
            clump_covering_factor: clampFinite(this.params.clump_covering_factor, 0.25, 1.0, 1.0),
            sigma_i_kms: finiteOr(this.params.sigma_i_kms, 45),
            n_photons: Math.round(clampFinite(this.params.n_photons, 1000, 12000, 4000)),
            seed: 48001,
          }),
        });
      }

      if (seq !== this.runSeq || this.destroyed || !this.openState || ctrl.signal.aborted) return;
      if (!resp.ok) {
        throw new Error(await readApiErrorMessage(resp));
      }
      const data = (await resp.json()) as LyaMcrtResult;
      if (seq !== this.runSeq || this.destroyed || !this.openState || ctrl.signal.aborted) return;
      if (!data || typeof data !== 'object') {
        throw new Error('Invalid MCRT response');
      }
      this.result = data;
      setLabRefusal(this.el, '.lya-main', null);
      this.runtimeBadgeEl.textContent = `${safeRoundLocale(data.n_photons)} ph, ${safeFixed(data.elapsed_ms, 1)} ms`;
      this.statusEl.textContent = `${typeof data.source_label === 'string' ? data.source_label : 'Model'}, tau_0 = ${safeExp(data.tau0_line_center, 2)}, x_crit = ${safeFixed(data.x_crit, 2)}`;
      this.renderKpis();
      this.renderActiveTab();
    } catch (err) {
      if (ctrl.signal.aborted || (err as Error)?.name === 'AbortError') return;
      if (seq !== this.runSeq || this.destroyed || !this.openState) return;
      const msg = err instanceof Error ? err.message : String(err);
      this.result = null;
      setLabRefusal(this.el, '.lya-main', msg);
      this.statusEl.setAttribute?.('data-state', 'error');
      this.statusEl.textContent = `MCRT error: ${msg}`;
    } finally {
      if (this.runAbort === ctrl) this.runAbort = null;
    }
  }

  private renderKpis(): void {
    const r = this.result;
    if (!r) return;
    const brClass = !Number.isFinite(r.blue_to_red_ratio)
      ? '—'
      : r.blue_to_red_ratio < 0.75
        ? 'Outflow (Red Peak)'
        : r.blue_to_red_ratio > 1.25
          ? 'Inflow (Blue Peak)'
          : 'Symmetric Static';
    const lycSub = typeof r.lyc_regime === 'string' ? r.lyc_regime.split('(')[0].trim() : '—';
    this.kpiGridEl.innerHTML = `
      <div class="lya-kpi-card" data-tip-title="Peak Separation" data-tip="Velocity separation between blue and red Ly-alpha peaks; Delta v_peak < 300 km/s signals LyC escape.">
        <span class="lya-kpi-label">&Delta;<i>v</i><sub>peak</sub> [km s<sup>&minus;1</sup>]</span>
        <span class="lya-kpi-val">${safeFixed(r.delta_v_peak_kms, 0)}</span>
        <span class="lya-kpi-sub">Neufeld ref ${safeFixed(r.neufeld_delta_v_kms, 0)} km s<sup>&minus;1</sup></span>
      </div>
      <div class="lya-kpi-card" data-tip-title="Blue-to-Red Flux Ratio" data-tip="B/R < 1 traces outflowing gas; B/R > 1 traces infalling cold streams.">
        <span class="lya-kpi-label">Blue / Red (<i>B</i>/<i>R</i>)</span>
        <span class="lya-kpi-val">${safeFixed(r.blue_to_red_ratio, 2)}</span>
        <span class="lya-kpi-sub">${escapeHtml(brClass)}</span>
      </div>
      <div class="lya-kpi-card" data-tip-title="Ly-alpha Escape Fraction" data-tip="Fraction of emitted Ly-alpha photon packets escaping without dust absorption.">
        <span class="lya-kpi-label"><i>f</i><sub>esc</sub>(Ly&alpha;)</span>
        <span class="lya-kpi-val">${safeScaledFixed(r.f_esc_lya, 100, 1)}%</span>
        <span class="lya-kpi-sub">${safeRoundLocale(r.n_escaped)} / ${safeRoundLocale(r.n_photons)} escaped</span>
      </div>
      <div class="lya-kpi-card" data-tip-title="LyC Escape Proxy" data-tip="Empirical Izotov+18 / Verhamme+15 Lyman-continuum escape fraction from peak separation and porous channels.">
        <span class="lya-kpi-label"><i>f</i><sub>esc</sub>(LyC) Proxy</span>
        <span class="lya-kpi-val">${safeScaledFixed(r.f_esc_lyc_proxy, 100, 1)}%</span>
        <span class="lya-kpi-sub">${escapeHtml(lycSub)}</span>
      </div>
      <div class="lya-kpi-card" data-tip-title="Extended Halo Scale Length" data-tip="Exponential surface brightness scale length r_h compared to VLT/MUSE Leclercq+17 median (5.4 kpc).">
        <span class="lya-kpi-label">Halo Scale <i>r</i><sub>h</sub></span>
        <span class="lya-kpi-val">${safeFixed(r.halo_scale_length_kpc, 1)} kpc</span>
        <span class="lya-kpi-sub">mean <i>N</i><sub>scat</sub> = ${safeRoundLocale(r.mean_n_scat)}</span>
      </div>
    `;
  }

  private renderActiveTab(): void {
    const r = this.result;
    if (!r || this.destroyed) return;

    if (this.activeTab === 'profile') {
      const redSign = Number.isFinite(r.v_red_kms) && r.v_red_kms >= 0 ? '+' : '';
      this.tabStageEl.innerHTML = `
        <div class="lya-canvas-card">
          <div class="lya-canvas-head">
            <span>${formatMathHtml('Emergent Double-Peaked Lyα Line Profile F(v)')}</span>
            <span class="lya-canvas-meta">v_blue = ${safeFixed(r.v_blue_kms, 0)} km/s, v_red = ${redSign}${safeFixed(r.v_red_kms, 0)} km/s, FWHM = ${safeFixed(r.fwhm_kms, 0)} km/s</span>
          </div>
          <canvas role="img" class="lya-canvas" data-canvas="profile" aria-label="Lya Mcrt profile plot"></canvas>
        </div>
      `;
      const canvas = this.tabStageEl.querySelector<HTMLCanvasElement>('[data-canvas="profile"]');
      if (canvas) this.drawProfileCanvas(canvas, r);
      return;
    }

    if (this.activeTab === 'lyc') {
      this.tabStageEl.innerHTML = `
        <div class="lya-canvas-card">
          <div class="lya-canvas-head">
            <span>${formatMathHtml('LyC Leakage Diagnostic Plane: f_esc(LyC) vs. Δv_peak (Verhamme+15 / Izotov+18 / LzLCS)')}</span>
            <span class="lya-canvas-meta">${escapeHtml(typeof r.lyc_regime === 'string' ? r.lyc_regime : '—')}</span>
          </div>
          <canvas role="img" class="lya-canvas" data-canvas="lyc" aria-label="Lya Mcrt lyc plot"></canvas>
        </div>
      `;
      const canvas = this.tabStageEl.querySelector<HTMLCanvasElement>('[data-canvas="lyc"]');
      if (canvas) this.drawLycPlaneCanvas(canvas, r);
      return;
    }

    if (this.activeTab === 'halo') {
      this.tabStageEl.innerHTML = `
        <div class="lya-canvas-card">
          <div class="lya-canvas-head">
            <span>${formatMathHtml('Extended Fluorescent Lyα Surface Brightness Halo SB_Lyα(r) vs. VLT/MUSE & Keck/KCWI')}</span>
            <span class="lya-canvas-meta">Fitted r_h = ${safeFixed(r.halo_scale_length_kpc, 2)} kpc, MUSE Leclercq+17 median = 5.4 kpc, KCWI = 11.2 kpc</span>
          </div>
          <canvas role="img" class="lya-canvas" data-canvas="halo" aria-label="Lya Mcrt halo plot"></canvas>
        </div>
      `;
      const canvas = this.tabStageEl.querySelector<HTMLCanvasElement>('[data-canvas="halo"]');
      if (canvas) this.drawHaloSbCanvas(canvas, r);
      return;
    }

    // Tab 4: Photon Scattering Diagnostics
    const hasEsc = Number.isFinite(r.f_esc_lya);
    const escPct = hasEsc ? Math.max(0, Math.min(100, r.f_esc_lya * 100)) : 0;
    const dustPct = hasEsc ? Math.max(0, 100 - escPct) : 0;
    this.tabStageEl.innerHTML = `
      <div class="lya-canvas-card" style="min-height:auto;flex:0 0 auto;">
        <div class="lya-canvas-head">
          <span>Dust Destruction &amp; Photon Survival Budget</span>
          <span class="lya-canvas-meta">Escaped: ${hasEsc ? escPct.toFixed(1) : '—'}% (${safeRoundLocale(r.n_escaped)}), Dust-Absorbed: ${hasEsc ? dustPct.toFixed(1) : '—'}% (${safeRoundLocale(r.n_absorbed_dust)}), Albedo A = ${safeFixed(r.dust_albedo, 2)}</span>
        </div>
        <div class="lya-budget-bar" role="img" aria-label="Photon escape vs dust absorption budget">
          <div class="lya-budget-esc" style="width:${escPct.toFixed(2)}%"></div>
          <div class="lya-budget-dust" style="width:${dustPct.toFixed(2)}%"></div>
        </div>
      </div>
      <div class="lya-diag-grid">
        <div class="lya-canvas-card" style="min-height:290px;">
          <div class="lya-canvas-head">
            <span>${formatMathHtml('Resonant Scattering Histogram log_10(1 + N_scat)')}</span>
            <span class="lya-canvas-meta">median = ${safeRoundLocale(r.median_n_scat)}</span>
          </div>
          <canvas role="img" class="lya-diag-canvas" data-canvas="hist" aria-label="Lya Mcrt histogram plot"></canvas>
        </div>
        <div class="lya-canvas-card" style="min-height:290px;">
          <div class="lya-canvas-head">
            <span>Frequency-Redistribution Photon Random Walks</span>
            <span class="lya-canvas-meta">x_crit = ${safeFixed(r.x_crit, 2)}, a_V = ${safeExp(r.voigt_a, 2)}</span>
          </div>
          <canvas role="img" class="lya-diag-canvas" data-canvas="traj" aria-label="Lya Mcrt traj plot"></canvas>
        </div>
      </div>
    `;
    const histCanvas = this.tabStageEl.querySelector<HTMLCanvasElement>('[data-canvas="hist"]');
    const trajCanvas = this.tabStageEl.querySelector<HTMLCanvasElement>('[data-canvas="traj"]');
    if (histCanvas) this.drawScatHistCanvas(histCanvas, r);
    if (trajCanvas) this.drawTrajectoriesCanvas(trajCanvas, r);
  }

  private drawProfileCanvas(canvas: HTMLCanvasElement, r: LyaMcrtResult): void {
    const setup = setupHiDpiCanvas(canvas, 820, 360, 320, 220);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const pal = getCanvasPalette();
    const pad = { l: 58, r: 22, t: 22, b: 44 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = pal.plotBg;
    ctx.fillRect(pad.l, pad.t, pw, ph);

    const vMin = -900;
    const vMax = 900;
    const toX = (v: number) => pad.l + ((v - vMin) / (vMax - vMin)) * pw;
    const toY = (f: number) => pad.t + ph * (1 - Math.max(0, Math.min(1.12, f)) / 1.12);

    // Grid
    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 1;
    for (let v = -800; v <= 800; v += 200) {
      const x = toX(v);
      ctx.beginPath();
      ctx.moveTo(x, pad.t);
      ctx.lineTo(x, pad.t + ph);
      ctx.stroke();
    }
    for (let f = 0.2; f <= 1.0; f += 0.2) {
      const y = toY(f);
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(pad.l + pw, y);
      ctx.stroke();
    }

    // Zero velocity line
    ctx.strokeStyle = pal.axis;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(toX(0), pad.t);
    ctx.lineTo(toX(0), pad.t + ph);
    ctx.stroke();
    ctx.setLineDash([]);

    const vel = Array.isArray(r.velocity_kms) ? r.velocity_kms : [];
    const flux = Array.isArray(r.flux_norm) ? r.flux_norm : [];
    const intr = Array.isArray(r.intrinsic_flux_norm) ? r.intrinsic_flux_norm : [];
    const nIntr = Math.min(vel.length, intr.length);
    const nFlux = Math.min(vel.length, flux.length);

    // Intrinsic Gaussian dashed curve
    ctx.strokeStyle = pal.muted;
    ctx.lineWidth = 1.4;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    let intrStarted = false;
    for (let i = 0; i < nIntr; i += 1) {
      const v = vel[i];
      const f = intr[i];
      if (!Number.isFinite(v) || !Number.isFinite(f) || v < vMin || v > vMax) {
        intrStarted = false;
        continue;
      }
      const x = toX(v);
      const y = toY(f);
      if (!intrStarted) {
        ctx.moveTo(x, y);
        intrStarted = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();
    ctx.setLineDash([]);

    // Shaded blue (v < 0) and red (v >= 0) emergent profile halves
    const drawHalfFill = (isRed: boolean, fill: string) => {
      ctx.fillStyle = fill;
      ctx.beginPath();
      let started = false;
      let lastX = toX(0);
      for (let i = 0; i < nFlux; i += 1) {
        const v = vel[i];
        const f = flux[i];
        if (!Number.isFinite(v) || !Number.isFinite(f) || v < vMin || v > vMax) continue;
        if (isRed ? v < 0 : v > 0) continue;
        const x = toX(v);
        const y = toY(f);
        if (!started) {
          ctx.moveTo(x, toY(0));
          ctx.lineTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
        lastX = x;
      }
      if (started) {
        ctx.lineTo(lastX, toY(0));
        ctx.closePath();
        ctx.fill();
      }
    };
    drawHalfFill(false, 'rgba(96, 165, 250, 0.22)');
    drawHalfFill(true, 'rgba(248, 113, 113, 0.22)');

    // Main emergent spectrum curve
    ctx.strokeStyle = pal.gold;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    let mainStarted = false;
    for (let i = 0; i < nFlux; i += 1) {
      const v = vel[i];
      const f = flux[i];
      if (!Number.isFinite(v) || !Number.isFinite(f) || v < vMin || v > vMax) {
        mainStarted = false;
        continue;
      }
      const x = toX(v);
      const y = toY(f);
      if (!mainStarted) {
        ctx.moveTo(x, y);
        mainStarted = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();

    // Blue & Red peak vertical markers
    const drawPeakMarker = (vPeak: number, color: string, label: string) => {
      if (!Number.isFinite(vPeak) || vPeak < vMin || vPeak > vMax) return;
      const x = toX(vPeak);
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(x, pad.t);
      ctx.lineTo(x, pad.t + ph);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = color;
      ctx.font = `600 11px ${UI_MONO}`;
      ctx.textAlign = vPeak < 0 ? 'right' : 'left';
      ctx.fillText(label, x + (vPeak < 0 ? -6 : 6), pad.t + 16);
    };
    drawPeakMarker(r.v_blue_kms, pal.blue, `Blue ${safeFixed(r.v_blue_kms, 0)} km/s`);
    drawPeakMarker(r.v_red_kms, pal.red, `Red +${safeFixed(r.v_red_kms, 0)} km/s`);

    // Frame & ticks
    ctx.strokeStyle = pal.axis;
    ctx.lineWidth = 1;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    ctx.fillStyle = pal.muted;
    ctx.font = `500 11px ${UI_MONO}`;
    ctx.textAlign = 'center';
    for (let v = -800; v <= 800; v += 200) {
      ctx.fillText(String(v), toX(v), pad.t + ph + 16);
    }
    ctx.textAlign = 'right';
    for (let f = 0.0; f <= 1.01; f += 0.25) {
      ctx.fillText(f.toFixed(2), pad.l - 7, toY(f) + 4);
    }

    ctx.fillStyle = pal.text;
    ctx.font = `600 11.5px ${UI_SANS}`;
    drawMathText(ctx, 'Velocity Offset v [km/s]  (v = 0 is Lyα 1215.67 Å)', pad.l + pw * 0.5, h - 8, {
      align: 'center',
    });
    ctx.save();
    ctx.translate(15, pad.t + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.fillText('Normalized Flux F(v)', 0, 0);
    ctx.restore();

    // Legend
    ctx.textAlign = 'left';
    ctx.font = `500 11px ${UI_SANS}`;
    const lx = pad.l + 12;
    const ly = pad.t + 14;
    ctx.fillStyle = pal.gold;
    ctx.fillRect(lx, ly - 5, 14, 3);
    ctx.fillStyle = pal.text;
    ctx.fillText('MCRT Emergent Profile', lx + 20, ly);
    ctx.strokeStyle = pal.muted;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(lx, ly + 13);
    ctx.lineTo(lx + 14, ly + 13);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = pal.muted;
    ctx.fillText('Intrinsic Gaussian', lx + 20, ly + 16);
  }

  private drawLycPlaneCanvas(canvas: HTMLCanvasElement, r: LyaMcrtResult): void {
    const setup = setupHiDpiCanvas(canvas, 820, 360, 320, 220);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const pal = getCanvasPalette();
    const pad = { l: 64, r: 24, t: 22, b: 44 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = pal.plotBg;
    ctx.fillRect(pad.l, pad.t, pw, ph);

    const dvMin = 80;
    const dvMax = 650;
    const logFMin = -2.6;
    const logFMax = 0.05;
    const toX = (dv: number) => pad.l + ((Math.max(dvMin, Math.min(dvMax, dv)) - dvMin) / (dvMax - dvMin)) * pw;
    const toY = (f: number) => {
      const lf = Math.log10(Math.max(0.0025, Math.min(1.0, f)));
      return pad.t + ph * (1 - (lf - logFMin) / (logFMax - logFMin));
    };

    // Shaded LyC leaker zone (Delta v_peak < 300 km/s, Verhamme+15)
    ctx.fillStyle = pal.leakerZone;
    ctx.fillRect(pad.l, pad.t, toX(300) - pad.l, ph);
    ctx.strokeStyle = pal.emerald;
    ctx.setLineDash([5, 4]);
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.moveTo(toX(300), pad.t);
    ctx.lineTo(toX(300), pad.t + ph);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = pal.emerald;
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.textAlign = 'left';
    ctx.fillText('Verhamme+15 LyC Leaker Zone (< 300 km/s)', pad.l + 10, pad.t + 16);

    // Grid
    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 1;
    for (let dv = 100; dv <= 600; dv += 100) {
      const x = toX(dv);
      ctx.beginPath();
      ctx.moveTo(x, pad.t);
      ctx.lineTo(x, pad.t + ph);
      ctx.stroke();
    }
    for (const fTick of [0.005, 0.01, 0.05, 0.1, 0.3, 1.0]) {
      const y = toY(fTick);
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(pad.l + pw, y);
      ctx.stroke();
    }

    // Izotov+18 empirical relation curve
    if (this.benchmarks) {
      const dvs = Array.isArray(this.benchmarks.izotov18_curve_dv_kms)
        ? this.benchmarks.izotov18_curve_dv_kms
        : [];
      const fescs = Array.isArray(this.benchmarks.izotov18_curve_fesc_lyc)
        ? this.benchmarks.izotov18_curve_fesc_lyc
        : [];
      const nCurve = Math.min(dvs.length, fescs.length);
      ctx.strokeStyle = pal.cyan;
      ctx.lineWidth = 2;
      ctx.beginPath();
      let curveStarted = false;
      for (let i = 0; i < nCurve; i += 1) {
        if (!Number.isFinite(dvs[i]) || !Number.isFinite(fescs[i])) continue;
        const x = toX(dvs[i]);
        const y = toY(fescs[i]);
        if (!curveStarted) {
          ctx.moveTo(x, y);
          curveStarted = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();

      // Observed Izotov+16/18 & Flury+22 LzLCS points
      const leakers = Array.isArray(this.benchmarks.lyc_leakers) ? this.benchmarks.lyc_leakers : [];
      for (const pt of leakers) {
        if (!pt || !Number.isFinite(pt.delta_v_peak_kms) || !Number.isFinite(pt.f_esc_lyc)) continue;
        const x = toX(pt.delta_v_peak_kms);
        const y = toY(pt.f_esc_lyc);
        const isLz = String(pt.survey ?? '').includes('LzLCS');
        ctx.fillStyle = isLz ? pal.violet : pal.blue;
        ctx.beginPath();
        ctx.arc(x, y, 4.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = pal.plotBg;
        ctx.lineWidth = 1.2;
        ctx.stroke();
      }
    }

    // Active MCRT model crosshair
    if (Number.isFinite(r.delta_v_peak_kms) && Number.isFinite(r.f_esc_lyc_proxy)) {
      const mx = toX(r.delta_v_peak_kms);
      const my = toY(r.f_esc_lyc_proxy);
      ctx.strokeStyle = pal.gold;
      ctx.lineWidth = 1.4;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(mx, pad.t);
      ctx.lineTo(mx, pad.t + ph);
      ctx.moveTo(pad.l, my);
      ctx.lineTo(pad.l + pw, my);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.fillStyle = pal.gold;
      ctx.beginPath();
      ctx.arc(mx, my, 7.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = pal.text;
      ctx.lineWidth = 1.6;
      ctx.stroke();

      ctx.fillStyle = pal.text;
      ctx.font = `600 11px ${UI_MONO}`;
      ctx.textAlign = mx > pad.l + pw * 0.68 ? 'right' : 'left';
      ctx.fillText(
        `Model (${safeFixed(r.delta_v_peak_kms, 0)} km/s, ${safeScaledFixed(r.f_esc_lyc_proxy, 100, 1)}%)`,
        mx + (mx > pad.l + pw * 0.68 ? -12 : 12),
        Math.max(pad.t + 26, my - 8),
      );
    }

    // Frame & labels
    ctx.strokeStyle = pal.axis;
    ctx.lineWidth = 1;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    ctx.fillStyle = pal.muted;
    ctx.font = `500 11px ${UI_MONO}`;
    ctx.textAlign = 'center';
    for (let dv = 100; dv <= 600; dv += 100) {
      ctx.fillText(String(dv), toX(dv), pad.t + ph + 16);
    }
    ctx.textAlign = 'right';
    for (const fTick of [0.005, 0.01, 0.05, 0.1, 0.3, 1.0]) {
      ctx.fillText(`${(fTick * 100).toFixed(fTick < 0.01 ? 1 : 0)}%`, pad.l - 7, toY(fTick) + 4);
    }

    ctx.fillStyle = pal.text;
    ctx.font = `600 11.5px ${UI_SANS}`;
    drawMathText(ctx, 'Lyα Peak Separation Δv_peak [km/s]', pad.l + pw * 0.5, h - 8, { align: 'center' });
    ctx.save();
    ctx.translate(16, pad.t + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'LyC Escape Fraction f_{esc}(LyC)', 0, 0, {
      align: 'center',
      color: pal.text,
      size: 11.5,
      weight: 600,
    });
    ctx.restore();
  }

  private drawHaloSbCanvas(canvas: HTMLCanvasElement, r: LyaMcrtResult): void {
    const setup = setupHiDpiCanvas(canvas, 820, 360, 320, 220);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const pal = getCanvasPalette();
    const pad = { l: 64, r: 22, t: 22, b: 44 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = pal.plotBg;
    ctx.fillRect(pad.l, pad.t, pw, ph);

    const rMin = 0;
    const rMax = Math.max(42, finiteOr(r.r_halo_kpc, 42));
    const sbMin = -20.6;
    const sbMax = -16.0;
    const toX = (rk: number) => pad.l + ((rk - rMin) / (rMax - rMin)) * pw;
    const toY = (lsb: number) => pad.t + ph * (1 - (Math.max(sbMin, Math.min(sbMax, lsb)) - sbMin) / (sbMax - sbMin));

    // Grid
    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 1;
    for (let rk = 5; rk < rMax; rk += 10) {
      ctx.beginPath();
      ctx.moveTo(toX(rk), pad.t);
      ctx.lineTo(toX(rk), pad.t + ph);
      ctx.stroke();
    }
    for (let lsb = -20; lsb <= -16; lsb += 1) {
      ctx.beginPath();
      ctx.moveTo(pad.l, toY(lsb));
      ctx.lineTo(pad.l + pw, toY(lsb));
      ctx.stroke();
    }

    // MUSE Leclercq+17 & Wisotzki+18 envelopes + KCWI median
    const drawBand = (rawPts: MuseHaloBenchmarkPoint[] | undefined, fill: string, stroke: string) => {
      const pts = Array.isArray(rawPts)
        ? rawPts.filter(
            (p) =>
              p &&
              Number.isFinite(p.r_kpc) &&
              Number.isFinite(p.log10_sb_hi) &&
              Number.isFinite(p.log10_sb_lo) &&
              Number.isFinite(p.log10_sb_median),
          )
        : [];
      if (pts.length < 2) return;
      ctx.fillStyle = fill;
      ctx.beginPath();
      pts.forEach((p, idx) => {
        const x = toX(p.r_kpc);
        const y = toY(p.log10_sb_hi);
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      for (let i = pts.length - 1; i >= 0; i -= 1) {
        ctx.lineTo(toX(pts[i].r_kpc), toY(pts[i].log10_sb_lo));
      }
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      pts.forEach((p, idx) => {
        const x = toX(p.r_kpc);
        const y = toY(p.log10_sb_median);
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    };

    if (this.benchmarks) {
      drawBand(this.benchmarks.muse_leclercq17, 'rgba(96, 165, 250, 0.16)', pal.blue);
      drawBand(this.benchmarks.muse_wisotzki18, 'rgba(167, 139, 250, 0.14)', pal.violet);
      drawBand(this.benchmarks.kcwi_nebula_median, 'rgba(34, 211, 238, 0.12)', pal.cyan);
    }

    const sbProfile = Array.isArray(r.sb_profile) ? r.sb_profile : [];

    // Exponential halo fit dashed line
    ctx.strokeStyle = pal.emerald;
    ctx.lineWidth = 1.6;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    let fitStarted = false;
    for (const b of sbProfile) {
      if (!b || !Number.isFinite(b.r_mid_kpc) || !Number.isFinite(b.log10_sb_fit)) continue;
      const x = toX(b.r_mid_kpc);
      const y = toY(b.log10_sb_fit);
      if (!fitStarted) {
        ctx.moveTo(x, y);
        fitStarted = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();
    ctx.setLineDash([]);

    // MCRT surface brightness profile
    ctx.strokeStyle = pal.gold;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    let sbStarted = false;
    for (const b of sbProfile) {
      if (!b || !Number.isFinite(b.r_mid_kpc) || !Number.isFinite(b.log10_sb_cgs)) continue;
      const x = toX(b.r_mid_kpc);
      const y = toY(b.log10_sb_cgs);
      if (!sbStarted) {
        ctx.moveTo(x, y);
        sbStarted = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();

    for (const b of sbProfile) {
      if (!b || !Number.isFinite(b.r_mid_kpc) || !Number.isFinite(b.log10_sb_cgs)) continue;
      ctx.fillStyle = pal.gold;
      ctx.beginPath();
      ctx.arc(toX(b.r_mid_kpc), toY(b.log10_sb_cgs), 3.2, 0, Math.PI * 2);
      ctx.fill();
    }

    // Frame & labels
    ctx.strokeStyle = pal.axis;
    ctx.lineWidth = 1;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    ctx.fillStyle = pal.muted;
    ctx.font = `500 11px ${UI_MONO}`;
    ctx.textAlign = 'center';
    for (let rk = 0; rk <= rMax; rk += 10) {
      ctx.fillText(String(rk), toX(rk), pad.t + ph + 16);
    }
    for (let lsb = -20; lsb <= -16; lsb += 1) {
      drawMathText(ctx, `10^{${lsb}}`, pad.l - 7, toY(lsb) + 4, {
        align: 'right',
        color: pal.muted,
        size: 11,
        weight: 500,
        family: UI_MONO,
      });
    }

    // Legend (top-right)
    const lx = pad.l + pw - 215;
    let ly = pad.t + 16;
    const legendItems: Array<[string, string]> = [
      [pal.gold, 'MCRT Extended Halo SB(r)'],
      [pal.emerald, `Exp Fit (r_h = ${safeFixed(r.halo_scale_length_kpc, 1)} kpc)`],
      [pal.blue, 'VLT/MUSE (Leclercq+17)'],
      [pal.violet, 'VLT/MUSE Stack (Wisotzki+18)'],
      [pal.cyan, 'Keck/KCWI Nebulae'],
    ];
    ctx.font = `500 10.5px ${UI_SANS}`;
    ctx.textAlign = 'left';
    for (const [col, text] of legendItems) {
      ctx.fillStyle = col;
      ctx.fillRect(lx, ly - 5, 12, 3);
      ctx.fillStyle = pal.text;
      ctx.fillText(text, lx + 18, ly);
      ly += 15;
    }

    ctx.fillStyle = pal.text;
    ctx.font = `600 11.5px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('Projected CGM Radius r [kpc]', pad.l + pw * 0.5, h - 8);
    ctx.save();
    ctx.translate(15, pad.t + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'SB_{Lyα} [erg s^{-1} cm^{-2} arcsec^{-2}]', 0, 0, {
      align: 'center',
      color: pal.text,
      size: 11.5,
      weight: 600,
    });
    ctx.restore();
  }

  private drawScatHistCanvas(canvas: HTMLCanvasElement, r: LyaMcrtResult): void {
    const setup = setupHiDpiCanvas(canvas, 400, 245, 320, 220);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const pal = getCanvasPalette();
    const pad = { l: 46, r: 14, t: 16, b: 36 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = pal.plotBg;
    ctx.fillRect(pad.l, pad.t, pw, ph);

    const bins = Array.isArray(r.scattering_histogram) ? r.scattering_histogram : [];
    if (bins.length === 0) return;
    let rawMaxFrac = 0.05;
    for (const b of bins) {
      if (b && Number.isFinite(b.fraction) && b.fraction > rawMaxFrac) {
        rawMaxFrac = b.fraction;
      }
    }
    const maxFrac = rawMaxFrac * 1.15;
    const barW = pw / bins.length;

    bins.forEach((b, i) => {
      const frac = b && Number.isFinite(b.fraction) ? Math.max(0, b.fraction) : 0;
      const bh = (frac / maxFrac) * ph;
      const x = pad.l + i * barW + 1.5;
      const y = pad.t + ph - bh;
      ctx.fillStyle = pal.blue;
      ctx.fillRect(x, y, Math.max(2, barW - 3), bh);
    });

    ctx.strokeStyle = pal.axis;
    ctx.lineWidth = 1;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    const lastBin = bins[bins.length - 1];
    const logMax = lastBin && Number.isFinite(lastBin.log_n_max) && lastBin.log_n_max > 0 ? lastBin.log_n_max : 1;
    ctx.fillStyle = pal.muted;
    ctx.font = `500 10.5px ${UI_MONO}`;
    ctx.textAlign = 'center';
    for (let lv = 0; lv <= Math.floor(logMax); lv += 1) {
      const x = pad.l + (lv / logMax) * pw;
      ctx.fillText(String(lv), x, pad.t + ph + 14);
    }
    ctx.textAlign = 'right';
    ctx.fillText(`${(maxFrac * 100).toFixed(0)}%`, pad.l - 5, pad.t + 10);
    ctx.fillText('0%', pad.l - 5, pad.t + ph);

    drawMathText(ctx, 'log_{10}(1 + N_{scat})', pad.l + pw * 0.5, h - 6, {
      align: 'center',
      color: pal.text,
      size: 11,
      weight: 600,
    });
  }

  private drawTrajectoriesCanvas(canvas: HTMLCanvasElement, r: LyaMcrtResult): void {
    const setup = setupHiDpiCanvas(canvas, 400, 245, 320, 220);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const pal = getCanvasPalette();
    const pad = { l: 50, r: 14, t: 16, b: 36 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = pal.plotBg;
    ctx.fillRect(pad.l, pad.t, pw, ph);

    const trajs = Array.isArray(r.sample_trajectories)
      ? r.sample_trajectories.filter((t) => t && Array.isArray(t.v_history_kms))
      : [];
    let maxLen = 4;
    let vAbs = 350;
    for (const t of trajs) {
      if (t.v_history_kms.length > maxLen) maxLen = t.v_history_kms.length;
      for (const v of t.v_history_kms) {
        if (Number.isFinite(v)) {
          const av = Math.abs(v);
          if (av > vAbs) vAbs = av;
        }
      }
    }
    const vLim = Math.min(1100, Math.ceil(vAbs / 100) * 100);
    const toX = (step: number) => pad.l + (step / Math.max(1, maxLen - 1)) * pw;
    const toY = (v: number) => pad.t + ph * (1 - (Math.max(-vLim, Math.min(vLim, v)) + vLim) / (2 * vLim));

    ctx.strokeStyle = pal.grid;
    ctx.beginPath();
    ctx.moveTo(pad.l, toY(0));
    ctx.lineTo(pad.l + pw, toY(0));
    ctx.stroke();

    const colors = [pal.gold, pal.blue, pal.emerald, pal.violet, pal.cyan, pal.red];
    trajs.slice(0, 6).forEach((t, ti) => {
      ctx.strokeStyle = colors[ti % colors.length];
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      let started = false;
      t.v_history_kms.forEach((v, si) => {
        if (!Number.isFinite(v)) {
          started = false;
          return;
        }
        const x = toX(si);
        const y = toY(v);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      });
      ctx.stroke();
    });

    ctx.strokeStyle = pal.axis;
    ctx.lineWidth = 1;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    ctx.fillStyle = pal.muted;
    ctx.font = `500 10.5px ${UI_MONO}`;
    ctx.textAlign = 'right';
    ctx.fillText(`+${vLim}`, pad.l - 5, pad.t + 10);
    ctx.fillText('0', pad.l - 5, toY(0) + 4);
    ctx.fillText(`-${vLim}`, pad.l - 5, pad.t + ph);

    ctx.fillStyle = pal.text;
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('MC Scattering Step (Velocity Walk [km/s])', pad.l + pw * 0.5, h - 6);
  }

  private async exportArtifact(kind: 'csv' | 'latex' | 'bibtex'): Promise<void> {
    if (!this.result || this.destroyed || !this.openState) return;
    if (kind !== 'csv' && kind !== 'latex' && kind !== 'bibtex') return;
    this.exportAbort?.abort();
    const ctrl = new AbortController();
    this.exportAbort = ctrl;
    try {
      const resp = await fetch(`${API_BASE}/api/lya-mcrt/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({ format: 'json', result: this.result }),
      });
      if (this.destroyed || !this.openState || ctrl.signal.aborted) return;
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const bundle = (await resp.json()) as {
        csv?: string;
        latex?: string;
        bibtex?: string;
        filename_csv?: string;
      };
      if (this.destroyed || !this.openState || ctrl.signal.aborted) return;
      if (!bundle || typeof bundle !== 'object') throw new Error('Invalid export payload');
      if (kind === 'csv') {
        if (typeof bundle.csv !== 'string' || bundle.csv.length === 0) {
          throw new Error('Empty CSV payload');
        }
        const safeName = sanitizeExportFilename(bundle.filename_csv, 'lya_mcrt_spectrum.csv');
        triggerDownload(bundle.csv, safeName, 'text/csv');
        uisfx.play('select');
        this.opts.onNotify?.('Downloaded Ly-alpha MCRT CSV', safeName);
      } else if (kind === 'latex') {
        if (typeof bundle.latex !== 'string' || bundle.latex.length === 0) {
          throw new Error('Empty LaTeX payload');
        }
        const ok = await copyTextToClipboard(bundle.latex);
        if (this.destroyed || !this.openState || ctrl.signal.aborted) return;
        if (ok) {
          uisfx.play('select');
          this.opts.onNotify?.('Copied ApJ LaTeX table', 'deluxetable ready for manuscript');
        } else {
          this.opts.onNotify?.('Copy failed', 'Clipboard unavailable');
        }
      } else {
        if (typeof bundle.bibtex !== 'string' || bundle.bibtex.length === 0) {
          throw new Error('Empty BibTeX payload');
        }
        const ok = await copyTextToClipboard(bundle.bibtex);
        if (this.destroyed || !this.openState || ctrl.signal.aborted) return;
        if (ok) {
          uisfx.play('select');
          this.opts.onNotify?.('Copied Ly-alpha MCRT BibTeX', '8 verified ADS citations');
        } else {
          this.opts.onNotify?.('Copy failed', 'Clipboard unavailable');
        }
      }
    } catch (err) {
      if (this.destroyed || !this.openState || ctrl.signal.aborted || (err as Error)?.name === 'AbortError') return;
      this.opts.onNotify?.('Export failed', err instanceof Error ? err.message : String(err));
    } finally {
      if (this.exportAbort === ctrl) this.exportAbort = null;
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this._unbindRovingTablists();
    this._unbindBackdropGuard?.();
    this._unbindBackdropGuard = null;
    this.close({ silent: true });
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this._unsubStore?.();
    this._unsubStore = null;
    this.el.remove();
  }
}
