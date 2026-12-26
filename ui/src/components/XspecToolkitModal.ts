import { triggerBlobDownload } from '../lib/exportUtils';
import { API_BASE } from '../api/client';
import { copyTextToClipboard } from '../lib/kinematics';
import { escapeHtml } from '../utils/mathFormat';
import { safeExp, safeFixed } from '../utils/safeFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';
import { UI_SANS, UI_MONO } from '../utils/typography';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { consumeEscapeEvent } from '../lib/modalOverlayGuard';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { LabView } from './LabView';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
import {
  TOOLKIT_UPLOAD_ACCEPT,
  exportToolkitCsv,
  exportToolkitJson,
  extractNumericPairs,
  formatEngineProvenance,
  parseUploadedToolkitFile,
  type EngineProvenanceMode,
  type UploadedToolkitDataset,
} from '../lib/toolkitRealTools';

const XSPEC_ENERGY_MIN_KEV = 0.3;
const XSPEC_ENERGY_MAX_KEV = 10.0;
const XSPEC_MIN_BINS = 40;
const XSPEC_MAX_BINS = 300;
export const XSPEC_BINARY_INSTALL_CMD = 'mamba install -c conda-forge heasoft';

/**
 * Rebin/interpolate arbitrary `(energy_kev, rate)` samples onto the canonical
 * logarithmic `0.3–10.0 keV` grid used by `crates/cgs-core/src/xspec_toolkit.rs`.
 * Handles unsorted/descending energies, linear grids, sub-range spectra, and >300-row PHA tables.
 */
export function rebinSpectrumToCanonicalGrid(
  xs: readonly number[],
  ys: readonly number[],
  targetBins?: number,
): number[] | null {
  const n = Math.min(xs.length, ys.length);
  const valid: Array<{ e: number; r: number }> = [];
  for (let i = 0; i < n; i += 1) {
    const e = xs[i];
    const r = ys[i];
    if (Number.isFinite(e) && e > 0 && Number.isFinite(r)) {
      valid.push({ e, r: Math.max(0, r) });
    }
  }
  if (valid.length < 10) return null;

  valid.sort((a, b) => a.e - b.e);
  const dedup: Array<{ e: number; r: number }> = [];
  for (let i = 0; i < valid.length; ) {
    let j = i + 1;
    let sumR = valid[i].r;
    while (j < valid.length && Math.abs(valid[j].e - valid[i].e) <= 1e-12) {
      sumR += valid[j].r;
      j += 1;
    }
    dedup.push({ e: valid[i].e, r: sumR / (j - i) });
    i = j;
  }
  if (dedup.length < 2) return null;

  const minE = dedup[0].e;
  const maxE = dedup[dedup.length - 1].e;
  if (maxE < XSPEC_ENERGY_MIN_KEV || minE > XSPEC_ENERGY_MAX_KEV) {
    return null;
  }

  const inRangeCount = dedup.filter(
    (p) => p.e >= XSPEC_ENERGY_MIN_KEV && p.e <= XSPEC_ENERGY_MAX_KEV,
  ).length;
  if (inRangeCount < 2) return null;

  const numBins = Math.max(
    XSPEC_MIN_BINS,
    Math.min(
      XSPEC_MAX_BINS,
      targetBins ?? (inRangeCount < XSPEC_MIN_BINS ? 80 : inRangeCount),
    ),
  );

  const lnMin = Math.log(XSPEC_ENERGY_MIN_KEV);
  const lnMax = Math.log(XSPEC_ENERGY_MAX_KEV);
  const dLn = (lnMax - lnMin) / numBins;

  const out: number[] = new Array(numBins).fill(0);
  let cursor = 0;
  for (let b = 0; b < numBins; b += 1) {
    const eLo = Math.exp(lnMin + b * dLn);
    const eHi = Math.exp(lnMin + (b + 1) * dLn);
    const eMid = 0.5 * (eLo + eHi);

    while (cursor < dedup.length && dedup[cursor].e < eLo) {
      cursor += 1;
    }
    let sum = 0;
    let count = 0;
    let k = cursor;
    while (k < dedup.length && (b === numBins - 1 ? dedup[k].e <= eHi : dedup[k].e < eHi)) {
      sum += dedup[k].r;
      count += 1;
      k += 1;
    }
    if (count > 0) {
      out[b] = sum / count;
    } else if (eMid >= minE && eMid <= maxE) {
      const hiIdx = Math.min(dedup.length - 1, cursor);
      const loIdx = Math.max(0, hiIdx - 1);
      const p0 = dedup[loIdx];
      const p1 = dedup[hiIdx];
      const span = p1.e - p0.e;
      if (span > 0) {
        const t = Math.max(0, Math.min(1, (eMid - p0.e) / span));
        out[b] = p0.r * (1 - t) + p1.r * t;
      } else {
        out[b] = p0.r;
      }
    } else {
      out[b] = 0;
    }
  }
  return out;
}
export type XspecPresetId = 'seyfert_agn' | 'galaxy_cluster' | 'bh_xrb_soft' | 'obscured_agn';
export type XspecInstrumentId = 'chandra_acis' | 'xmm_epic' | 'xrism_resolve';
export type XspecStatisticId = 'cstat' | 'chi2';
export type XspecScriptTabId = 'xcm' | 'sherpa' | 'bibtex';

interface XspecModelParams {
  nh_1e22: number;
  apec_kt_kev: number;
  apec_z_solar: number;
  apec_norm: number;
  pl_gamma: number;
  pl_norm: number;
  diskbb_tin_kev: number;
  diskbb_norm: number;
}

interface XspecSpectralBin {
  energy_kev: number;
  d_energy_kev: number;
  arf_cm2: number;
  transmission: number;
  observed_rate: number;
  observed_err: number;
  model_rate: number;
  apec_rate: number;
  powerlaw_rate: number;
  diskbb_rate: number;
  ratio: number;
  ratio_err: number;
  delta_chi: number;
}

interface XspecBandFluxes {
  unabsorbed_05_2_cgs: number;
  unabsorbed_2_10_cgs: number;
  unabsorbed_03_10_cgs: number;
  absorbed_05_2_cgs: number;
  absorbed_2_10_cgs: number;
}

interface XspecFitStatistics {
  c_stat: number;
  c_stat_reduced: number;
  chi2: number;
  chi2_reduced: number;
  dof: number;
  n_free_params: number;
  total_counts: number;
  fit_iterations: number;
  converged: boolean;
}

interface XspecBibtexRef {
  key: string;
  citation: string;
  bibtex: string;
}

interface XspecBridgeStatus {
  native_engine: string;
  native_available: boolean;
  xspec_available: boolean;
  sherpa_available: boolean;
  sherpa_version: string | null;
  active_mode: string;
  export_formats: string[];
}

interface XspecToolkitResponse {
  preset: XspecPresetId;
  preset_name: string;
  instrument: XspecInstrumentId;
  instrument_name: string;
  statistic: XspecStatisticId;
  exposure_ks: number;
  energy_min_kev: number;
  energy_max_kev: number;
  input_params: XspecModelParams;
  fitted_params: XspecModelParams;
  fit_stats: XspecFitStatistics;
  fluxes: XspecBandFluxes;
  spectrum: XspecSpectralBin[];
  xspec_xcm: string;
  sherpa_py: string;
  bibtex_refs: XspecBibtexRef[];
  elapsed_ms: number;
}

export interface XspecToolkitModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}

const PRESET_DEFAULTS: Record<XspecPresetId, { label: string; instrument: XspecInstrumentId; params: XspecModelParams }> = {
  seyfert_agn: {
    label: 'Seyfert 1 AGN',
    instrument: 'xmm_epic',
    params: {
      nh_1e22: 0.08,
      apec_kt_kev: 0.85,
      apec_z_solar: 0.6,
      apec_norm: 0.004,
      pl_gamma: 1.85,
      pl_norm: 0.012,
      diskbb_tin_kev: 0.25,
      diskbb_norm: 0.0,
    },
  },
  galaxy_cluster: {
    label: 'Galaxy Cluster ICM',
    instrument: 'xrism_resolve',
    params: {
      nh_1e22: 0.14,
      apec_kt_kev: 5.5,
      apec_z_solar: 0.55,
      apec_norm: 0.045,
      pl_gamma: 1.8,
      pl_norm: 0.0,
      diskbb_tin_kev: 0.5,
      diskbb_norm: 0.0,
    },
  },
  bh_xrb_soft: {
    label: 'BH XRB High/Soft',
    instrument: 'chandra_acis',
    params: {
      nh_1e22: 0.55,
      apec_kt_kev: 1.0,
      apec_z_solar: 1.0,
      apec_norm: 0.0,
      pl_gamma: 2.35,
      pl_norm: 0.015,
      diskbb_tin_kev: 1.15,
      diskbb_norm: 25.0,
    },
  },
  obscured_agn: {
    label: 'Obscured Seyfert 2',
    instrument: 'xmm_epic',
    params: {
      nh_1e22: 3.2,
      apec_kt_kev: 1.2,
      apec_z_solar: 0.8,
      apec_norm: 0.008,
      pl_gamma: 1.72,
      pl_norm: 0.025,
      diskbb_tin_kev: 0.3,
      diskbb_norm: 0.0,
    },
  },
};


function ensureStylesInjected(): void {
  if (typeof document === 'undefined' || document.getElementById('xspec-toolkit-styles')) return;
  const style = document.createElement('style');
  style.id = 'xspec-toolkit-styles';
  style.textContent = `
    .xspec-backdrop {
      position: fixed;
      inset: 0;
      z-index: var(--z-modal, 200);
      background: rgba(6, 10, 18, 0.72);
      backdrop-filter: blur(6px);
      display: none;
      align-items: center;
      justify-content: center;
      padding: 16px;
    }
    .xspec-backdrop.open { display: flex; }
    .xspec-card {
      width: min(1180px, 96vw);
      max-height: calc(var(--vh, 100vh) - 32px);
      background: var(--bg-panel, #111827);
      color: var(--text-primary, #f3f4f6);
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.22));
      border-radius: 12px;
      display: flex;
      flex-direction: column;
      overflow: hidden;
      box-shadow: 0 24px 64px rgba(0, 0, 0, 0.45);
    }
    .xspec-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 12px 16px;
      border-bottom: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
      flex-shrink: 0;
    }
    .xspec-title-wrap {
      display: flex;
      align-items: baseline;
      gap: 10px;
      flex-wrap: wrap;
    }
    .xspec-title {
      margin: 0;
      font-size: 15px;
      font-weight: 600;
      color: var(--text-primary, #f3f4f6);
    }
    .xspec-formula {
      font-size: 12px;
      color: var(--text-secondary, #cbd5e1);
      font-family: ${UI_MONO};
    }
    .xspec-close-btn {
      width: 28px;
      height: 28px;
      border-radius: 6px;
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.25));
      background: transparent;
      color: var(--text-primary, #f3f4f6);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
    }
    .xspec-close-btn:hover { background: var(--bg-hover, rgba(148, 163, 184, 0.14)); }
    .xspec-body {
      display: grid;
      grid-template-columns: 300px 1fr;
      gap: 14px;
      padding: 14px 16px;
      overflow-y: auto;
      min-height: 0;
      flex: 1;
    }
    .xspec-body.xspec-body-lab {
      grid-template-columns: 1fr;
    }
    .xspec-body.xspec-body-lab .xspec-sidebar,
    .xspec-body.xspec-body-lab .xspec-kpi-row {
      display: none;
    }
    @media (max-width: 900px) {
      .xspec-body { grid-template-columns: 1fr; }
    }
    .xspec-sidebar {
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .xspec-panel {
      background: var(--bg-elevated, rgba(15, 23, 42, 0.55));
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.18));
      border-radius: 8px;
      padding: 10px 12px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .xspec-panel-title {
      font-size: 11px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--text-secondary, #cbd5e1);
    }
    .xspec-field {
      display: flex;
      flex-direction: column;
      gap: 3px;
    }
    .xspec-field label {
      display: flex;
      justify-content: space-between;
      font-size: 12px;
      color: var(--text-primary, #e2e8f0);
    }
    .xspec-field select,
    .xspec-field input[type='number'] {
      height: 28px;
      border-radius: 6px;
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.25));
      background: var(--bg-input, rgba(15, 23, 42, 0.8));
      color: var(--text-primary, #f3f4f6);
      padding: 0 8px;
      font-size: 12px;
    }
    .xspec-param-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 8px;
    }
    .xspec-actions {
      display: flex;
      gap: 8px;
      flex-wrap: wrap;
    }
    .xspec-btn {
      min-height: 28px;
      min-width: 24px;
      padding: 4px 10px;
      border-radius: 6px;
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.28));
      background: var(--bg-elevated, rgba(30, 41, 59, 0.7));
      color: var(--text-primary, #f3f4f6);
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
    }
    .xspec-btn:hover { border-color: var(--accent, #38bdf8); }
    .xspec-btn-primary {
      background: var(--accent, #60a5fa);
      border-color: var(--accent, #60a5fa);
      color: #08111c;
    }
    .xspec-btn-primary:hover { filter: brightness(1.08); }
    .xspec-main {
      display: flex;
      flex-direction: column;
      gap: 10px;
      min-width: 0;
    }
    .xspec-kpi-row {
      display: grid;
      grid-template-columns: repeat(5, minmax(0, 1fr));
      gap: 8px;
    }
    @media (max-width: 720px) {
      .xspec-kpi-row { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    }
    .xspec-kpi {
      background: var(--bg-elevated, rgba(15, 23, 42, 0.55));
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.18));
      border-radius: 8px;
      padding: 8px 10px;
    }
    .xspec-kpi-label {
      font-size: 11px;
      color: var(--text-secondary, #cbd5e1);
    }
    .xspec-kpi-val {
      font-size: 13px;
      font-weight: 600;
      font-family: ${UI_MONO};
      color: var(--text-primary, #f8fafc);
      margin-top: 2px;
    }
    .xspec-canvas-wrap {
      background: var(--bg-elevated, rgba(15, 23, 42, 0.55));
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.18));
      border-radius: 8px;
      padding: 8px;
      height: 360px;
      position: relative;
    }
    .xspec-canvas-wrap canvas {
      width: 100%;
      height: 100%;
      display: block;
    }
    .xspec-script-box {
      background: var(--bg-elevated, rgba(15, 23, 42, 0.55));
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.18));
      border-radius: 8px;
      padding: 8px 10px;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .xspec-script-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
    .xspec-tabs {
      display: flex;
      gap: 6px;
    }
    .xspec-tab {
      min-height: 26px;
      min-width: 24px;
      padding: 3px 9px;
      border-radius: 6px;
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.25));
      background: transparent;
      color: var(--text-secondary, #cbd5e1);
      font-size: 12px;
      cursor: pointer;
    }
    .xspec-tab.active {
      background: var(--accent, #60a5fa);
      border-color: var(--accent, #60a5fa);
      color: #08111c;
    }
    .xspec-code {
      margin: 0;
      padding: 8px 10px;
      border-radius: 6px;
      background: var(--bg-code, rgba(2, 6, 23, 0.7));
      color: var(--text-primary, #e2e8f0);
      font-family: ${UI_MONO};
      font-size: 11.5px;
      line-height: 1.45;
      max-height: 160px;
      overflow: auto;
      white-space: pre;
    }
    .xspec-status {
      font-size: 11.5px;
      color: var(--text-secondary, #cbd5e1);
    }
    .xspec-engine-badge {
      font-size: 11px;
      font-family: ${UI_MONO};
      padding: 2px 8px;
      border-radius: 999px;
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.28));
      background: var(--bg-elevated, rgba(30, 41, 59, 0.7));
      color: var(--text-secondary, #cbd5e1);
    }
    .xspec-card :is(button, select, input):focus-visible {
      outline: 2px solid var(--accent, #38bdf8);
      outline-offset: 2px;
    }
    [data-theme='light'] .xspec-engine-badge {
      background: #f1f5f9;
      color: #334155;
      border-color: #94a3b8;
    }
    [data-theme='light'] .xspec-backdrop { background: rgba(15, 23, 42, 0.42); }
    [data-theme='light'] .xspec-card {
      background: #ffffff;
      color: #0f172a;
      border-color: #cbd5e1;
    }
    [data-theme='light'] .xspec-title { color: #0f172a; }
    [data-theme='light'] .xspec-formula,
    [data-theme='light'] .xspec-panel-title,
    [data-theme='light'] .xspec-kpi-label,
    [data-theme='light'] .xspec-status,
    [data-theme='light'] .xspec-tab { color: #334155; }
    [data-theme='light'] .xspec-panel,
    [data-theme='light'] .xspec-kpi,
    [data-theme='light'] .xspec-canvas-wrap,
    [data-theme='light'] .xspec-script-box {
      background: #f8fafc;
      border-color: #cbd5e1;
    }
    [data-theme='light'] .xspec-field label,
    [data-theme='light'] .xspec-kpi-val,
    [data-theme='light'] .xspec-close-btn,
    [data-theme='light'] .xspec-btn { color: #0f172a; }
    [data-theme='light'] .xspec-field select,
    [data-theme='light'] .xspec-field input[type='number'] {
      background: #ffffff;
      color: #0f172a;
      border-color: #94a3b8;
    }
    [data-theme='light'] .xspec-code {
      background: #f1f5f9;
      color: #0f172a;
      border: 1px solid #cbd5e1;
    }
    [data-theme='light'] .xspec-btn-primary,
    [data-theme='light'] .xspec-tab.active {
      background: #0369a1;
      border-color: #0369a1;
      color: #ffffff;
    }
    @media (prefers-reduced-motion: reduce) {
      .xspec-btn,
      .xspec-close-btn,
      .xspec-tab {
        transition: none;
        animation: none;
      }
    }
  `;
  document.head.appendChild(style);
}

export class XspecToolkitModal {
  public readonly el: HTMLDivElement;
  private focusTrap: ModalFocusTrap | null = null;
  private readonly backdrop: HTMLDivElement;
  private readonly options: XspecToolkitModalOptions;
  private readonly resizeObserver: ResizeObserver | null;
  private readonly onKeyDown: (e: KeyboardEvent) => void;
  private readonly onResize: () => void;

  private preset: XspecPresetId = 'seyfert_agn';
  private instrument: XspecInstrumentId = 'xmm_epic';
  private statistic: XspecStatisticId = 'cstat';
  private exposureKs = 50;
  private runFit = true;
  private mainTab: 'spectrum' | 'lab' = 'spectrum';
  private scriptTab: XspecScriptTabId = 'xcm';
  private labView: LabView | null = null;
  private unbindMainTablist: (() => void) | null = null;
  private params: XspecModelParams = { ...PRESET_DEFAULTS.seyfert_agn.params };
  private lastResult: XspecToolkitResponse | null = null;
  private bridgeStatus: XspecBridgeStatus | null = null;
  private activeEngineMode: EngineProvenanceMode = 'analytical_preview';
  private upstreamResult: Record<string, unknown> | null = null;
  private uploadedDataset: UploadedToolkitDataset | null = null;
  private observedCountsPerSKev: number[] | null = null;
  /** Why the last upload is not in the plot. */
  private uploadProblem: string | null = null;
  /** Whether the data points of `lastResult` are synthetic. */
  private syntheticData = true;
  private bridgeChecked = false;
  private openState = false;
  private runAbortController: AbortController | null = null;
  private bridgeAbortController: AbortController | null = null;
  private requestGen = 0;
  private previouslyFocused: HTMLElement | null = null;

  constructor(options: XspecToolkitModalOptions = {}) {
    this.options = options;
    ensureStylesInjected();

    this.backdrop = document.createElement('div');
    this.el = this.backdrop;
    this.backdrop.className = 'xspec-backdrop modal-backdrop';
    this.backdrop.setAttribute('aria-hidden', 'true');
    this.backdrop.innerHTML = this.renderShellHtml();
    document.body.appendChild(this.backdrop);
    this.renderColdSkeletons();

    this.bindEvents();

    this.onKeyDown = (e: KeyboardEvent) => {
      if (!e.defaultPrevented && this.openState && e.key === 'Escape') {
        consumeEscapeEvent(e);
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        this.close();
      }
    };
    this.onResize = () => {
      if (this.openState && this.mainTab !== 'lab') this.drawPlot();
    };
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('resize', this.onResize);

    const wrap = this.backdrop.querySelector<HTMLDivElement>('.xspec-canvas-wrap');
    if (typeof ResizeObserver !== 'undefined' && wrap) {
      this.resizeObserver = new ResizeObserver(() => {
        if (this.openState && this.mainTab !== 'lab') this.drawPlot();
      });
      this.resizeObserver.observe(wrap);
    } else {
      this.resizeObserver = null;
    }
  }

  public isOpen(): boolean {
    return this.openState;
  }

  public open(): void {
    const active = document.activeElement;
    this.previouslyFocused =
      active instanceof HTMLElement &&
      active !== document.body &&
      active !== document.documentElement
        ? active
        : null;
    this.openState = true;
    this.backdrop.classList.add('open');
    this.backdrop.setAttribute('aria-hidden', 'false');
    (this.focusTrap ??= new ModalFocusTrap(this.el)).activate({ focusFirst: false });
    const dialog = this.backdrop.querySelector<HTMLElement>('[role="dialog"], .xspec-modal, .xspec-card') ?? this.backdrop;
    if (!dialog.hasAttribute('tabindex')) dialog.setAttribute('tabindex', '-1');
    const firstFocusable = dialog.querySelector<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
    (firstFocusable ?? dialog).focus();
    uisfx.play('popover-open');
    if (!this.bridgeChecked) {
      void this.fetchBridgeStatus();
    }
    if (!this.lastResult) {
      void this.runModel(true);
    } else {
      this.drawPlot();
    }
    this._bindMainTablist();
    if (this.mainTab === 'lab') {
      this.setMainTab('lab');
    }
  }

  public close(opts?: { silent?: boolean }): void {
    this.unbindMainTablist?.();
    this.unbindMainTablist = null;
    this.disposeLabView();
    if (!this.openState) return;
    this.openState = false;
    this.requestGen += 1;
    this.runAbortController?.abort();
    this.runAbortController = null;
    this.bridgeAbortController?.abort();
    this.bridgeAbortController = null;
    this.backdrop.classList.remove('open');
    this.backdrop.setAttribute('aria-hidden', 'true');
    this.focusTrap?.deactivate({ restoreFocus: false });
    const opener = this.previouslyFocused;
    this.previouslyFocused = null;
    if (
      !opts?.silent &&
      opener &&
      opener !== document.body &&
      opener !== document.documentElement &&
      document.contains(opener) &&
      !opener.hidden
    ) {
      opener.focus({ preventScroll: true });
    }
    if (!opts?.silent) uisfx.play('popover-close');
    this.options.onClose?.();
  }

  public destroy(): void {
    this.unbindMainTablist?.();
    this.unbindMainTablist = null;
    this.disposeLabView();
    this.focusTrap?.destroy();
    this.openState = false;
    this.requestGen += 1;
    this.runAbortController?.abort();
    this.runAbortController = null;
    this.bridgeAbortController?.abort();
    this.bridgeAbortController = null;
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('resize', this.onResize);
    this.resizeObserver?.disconnect();
    this.backdrop.remove();
  }

  private renderShellHtml(): string {
    return `
      <div class="xspec-card" role="dialog" aria-modal="true" aria-labelledby="xspec-modal-title">
        <div class="xspec-header">
          <div class="xspec-title-wrap">
            <h2 id="xspec-modal-title" class="xspec-title">XSPEC / Sherpa X-Ray Spectral Fitting</h2>
            <span class="xspec-formula">phabs(N<sub>H</sub>) &times; (apec + powerlaw + diskbb) [0.3&ndash;10 keV]</span>
            <span class="xspec-engine-badge" data-xspec-engine>Analytical Preview</span>
            <button type="button" class="xspec-btn" data-cursor="pointer" data-xspec-install style="display:none;" data-tooltip="Copy HEASoft XSPEC binary install command">Install XSPEC</button>
            <button type="button" class="xspec-btn" data-cursor="pointer" data-xspec-upstream style="display:none;" disabled data-tooltip="No server-side XSPEC/Sherpa worker is available yet; export xspec_fit.xcm or run_sherpa.py to run locally">Run Upstream</button>
          </div>
          <button type="button" class="xspec-close-btn" data-cursor="pointer" data-xspec-close aria-label="Close XSPEC Spectral Fitting">
            ${iconSvg('close', 14)}
          </button>
        </div>
        <div class="xspec-body">
          <aside class="xspec-sidebar">
            <div class="xspec-panel">
              <div class="xspec-panel-title">Observatory &amp; Preset</div>
              <div class="xspec-field">
                <label for="xspec-preset">Source Preset</label>
                <select id="xspec-preset" data-cursor="pointer">
                  <option value="seyfert_agn">Seyfert 1 AGN</option>
                  <option value="galaxy_cluster">Galaxy Cluster ICM</option>
                  <option value="bh_xrb_soft">BH XRB High/Soft</option>
                  <option value="obscured_agn">Obscured Seyfert 2</option>
                </select>
              </div>
              <div class="xspec-field">
                <label for="xspec-instrument">Response Matrix (ARF / RMF)</label>
                <select id="xspec-instrument" data-cursor="pointer">
                  <option value="xmm_epic">XMM-Newton EPIC-pn</option>
                  <option value="chandra_acis">Chandra ACIS-S</option>
                  <option value="xrism_resolve">XRISM Resolve (5 eV)</option>
                </select>
              </div>
              <div class="xspec-param-grid">
                <div class="xspec-field">
                  <label for="xspec-stat">Statistic</label>
                  <select id="xspec-stat" data-cursor="pointer">
                    <option value="cstat">C-stat (Cash)</option>
                    <option value="chi2">&chi;&sup2;</option>
                  </select>
                </div>
                <div class="xspec-field">
                  <label for="xspec-exp">Exposure (ks)</label>
                  <input id="xspec-exp" type="number" min="1" max="2000" step="1" value="50" />
                </div>
              </div>
            </div>

            <div class="xspec-panel">
              <div class="xspec-panel-title">Model Parameters</div>
              <div class="xspec-param-grid">
                <div class="xspec-field">
                  <label for="xspec-nh">N<sub>H</sub> (10<sup>22</sup> cm<sup>&minus;2</sup>)</label>
                  <input id="xspec-nh" type="number" min="0" max="50" step="any" value="0.08" />
                </div>
                <div class="xspec-field">
                  <label for="xspec-gamma">&Gamma; (PL index)</label>
                  <input id="xspec-gamma" type="number" min="0.5" max="4.5" step="any" value="1.85" />
                </div>
                <div class="xspec-field">
                  <label for="xspec-plnorm">PL norm</label>
                  <input id="xspec-plnorm" type="number" min="0" max="10" step="any" value="0.012" />
                </div>
                <div class="xspec-field">
                  <label for="xspec-kt">kT (keV)</label>
                  <input id="xspec-kt" type="number" min="0.1" max="20" step="any" value="0.85" />
                </div>
                <div class="xspec-field">
                  <label for="xspec-z">Z (Z<sub>&odot;</sub>)</label>
                  <input id="xspec-z" type="number" min="0" max="5" step="any" value="0.6" />
                </div>
                <div class="xspec-field">
                  <label for="xspec-apecnorm">APEC norm</label>
                  <input id="xspec-apecnorm" type="number" min="0" max="10" step="any" value="0.004" />
                </div>
                <div class="xspec-field">
                  <label for="xspec-tin">T<sub>in</sub> (keV)</label>
                  <input id="xspec-tin" type="number" min="0.08" max="5" step="any" value="0.25" />
                </div>
                <div class="xspec-field">
                  <label for="xspec-disknorm">diskbb norm</label>
                  <input id="xspec-disknorm" type="number" min="0" max="100000" step="any" value="0" />
                </div>
              </div>
              <div class="xspec-actions">
                <button type="button" class="xspec-btn xspec-btn-primary" data-cursor="pointer" data-xspec-fit>Run</button>
                <button type="button" class="xspec-btn" data-cursor="pointer" data-xspec-eval>Evaluate</button>
              </div>
              <div class="xspec-status" data-xspec-status aria-live="polite">Ready</div>
            </div>

            <div class="xspec-panel">
              <div class="xspec-panel-title">User X-Ray Spectrum</div>
              <input id="xspec-upload-input" type="file" accept="${TOOLKIT_UPLOAD_ACCEPT}" data-xspec-file style="display:none;" aria-label="Upload observed X-ray spectrum file" />
              <div class="xspec-actions">
                <button type="button" class="xspec-btn" data-cursor="pointer" data-xspec-upload data-tooltip="Upload X-ray spectrum (CSV, TSV, JSON, FITS, HDF5)">Upload Data</button>
                <button type="button" class="xspec-btn" data-cursor="pointer" data-xspec-clear-upload style="display:none;">Clear</button>
              </div>
              <div class="xspec-status" data-xspec-upload-status aria-live="polite">No user spectrum loaded</div>
            </div>
          </aside>

          <section class="xspec-main">
            <div class="xspec-kpi-row" data-xspec-kpis>
              <div class="xspec-kpi"><div class="xspec-kpi-label">C-stat / dof</div><div class="xspec-kpi-val">&mdash;</div></div>
              <div class="xspec-kpi"><div class="xspec-kpi-label">&chi;&sup2; / dof</div><div class="xspec-kpi-val">&mdash;</div></div>
              <div class="xspec-kpi"><div class="xspec-kpi-label">F<sub>0.5&ndash;2</sub> unabs</div><div class="xspec-kpi-val">&mdash;</div></div>
              <div class="xspec-kpi"><div class="xspec-kpi-label">F<sub>2&ndash;10</sub> unabs</div><div class="xspec-kpi-val">&mdash;</div></div>
              <div class="xspec-kpi"><div class="xspec-kpi-label">Fitted &Gamma; / N<sub>H</sub></div><div class="xspec-kpi-val">&mdash;</div></div>
            </div>

            <div class="xspec-tabs" role="tablist" aria-label="XSPEC views" data-xspec-main-tablist>
              <button type="button" id="xspec-main-tab-spectrum" role="tab" tabindex="0" aria-selected="true" aria-controls="xspec-main-pane-spectrum" class="xspec-tab active" data-cursor="pointer" data-xspec-main-tab="spectrum">Spectrum &amp; Fit</button>
              <button type="button" id="xspec-main-tab-lab" role="tab" tabindex="-1" aria-selected="false" aria-controls="xspec-main-pane-lab" class="xspec-tab" data-cursor="pointer" data-xspec-main-tab="lab" data-tooltip="Runs XSPEC or pyxspec itself on your X-ray PHA spectrum">Your data</button>
            </div>

            <div id="xspec-main-pane-spectrum" role="tabpanel" aria-labelledby="xspec-main-tab-spectrum" style="display:flex;flex-direction:column;gap:10px;">
            <div class="xspec-status" data-xspec-data-note role="status" hidden></div>
            <div class="xspec-canvas-wrap">
              <canvas role="img" data-cursor="crosshair" data-xspec-canvas aria-label="Folded X-ray spectrum and Data/Model residual ratio"></canvas>
            </div>

            <div class="xspec-script-box">
              <div class="xspec-script-bar">
                <div class="xspec-tabs" role="tablist" aria-label="Script exports">
                  <button type="button" id="xspec-tab-xcm" role="tab" tabindex="0" aria-selected="true" aria-controls="xspec-script-panel" class="xspec-tab active" data-cursor="pointer" data-xspec-tab="xcm">xspec_fit.xcm</button>
                  <button type="button" id="xspec-tab-sherpa" role="tab" tabindex="-1" aria-selected="false" aria-controls="xspec-script-panel" class="xspec-tab" data-cursor="pointer" data-xspec-tab="sherpa">run_sherpa.py</button>
                  <button type="button" id="xspec-tab-bibtex" role="tab" tabindex="-1" aria-selected="false" aria-controls="xspec-script-panel" class="xspec-tab" data-cursor="pointer" data-xspec-tab="bibtex">BibTeX</button>
                </div>
                <div class="xspec-actions">
                  <button type="button" class="xspec-btn" data-cursor="pointer" data-xspec-export-csv data-tooltip="Download folded spectrum and residuals as CSV">Export CSV</button>
                  <button type="button" class="xspec-btn" data-cursor="pointer" data-xspec-export-json data-tooltip="Download full X-ray fit payload with provenance as JSON">Export JSON</button>
                  <button type="button" class="xspec-btn" data-cursor="pointer" data-xspec-copy>Copy</button>
                  <button type="button" class="xspec-btn" data-cursor="pointer" data-xspec-download>Download</button>
                </div>
              </div>
              <pre id="xspec-script-panel" class="xspec-code" role="tabpanel" aria-labelledby="xspec-tab-xcm" tabindex="0" data-xspec-code></pre>
            </div>
            </div>

            <div id="xspec-main-pane-lab" role="tabpanel" aria-labelledby="xspec-main-tab-lab" hidden></div>
          </section>
        </div>
      </div>
    `;
  }

  private bindEvents(): void {
    this.backdrop.addEventListener('click', (e) => {
      if (e.target === this.backdrop) this.close();
    });
    this.backdrop.querySelector('[data-xspec-close]')?.addEventListener('click', () => this.close());

    const presetSel = this.backdrop.querySelector<HTMLSelectElement>('#xspec-preset');
    presetSel?.addEventListener('change', () => {
      const next = presetSel.value as XspecPresetId;
      if (!PRESET_DEFAULTS[next]) return;
      this.preset = next;
      this.instrument = PRESET_DEFAULTS[next].instrument;
      this.params = { ...PRESET_DEFAULTS[next].params };
      this.clearUpstreamState();
      this.syncInputsFromState();
      void this.runModel(true);
    });

    const instSel = this.backdrop.querySelector<HTMLSelectElement>('#xspec-instrument');
    instSel?.addEventListener('change', () => {
      this.readInputsIntoState();
      this.instrument = instSel.value as XspecInstrumentId;
      this.clearUpstreamState();
      void this.runModel(this.runFit);
    });

    const statSel = this.backdrop.querySelector<HTMLSelectElement>('#xspec-stat');
    statSel?.addEventListener('change', () => {
      this.readInputsIntoState();
      this.statistic = statSel.value as XspecStatisticId;
      this.clearUpstreamState();
      void this.runModel(this.runFit);
    });

    this.backdrop.querySelector('[data-xspec-fit]')?.addEventListener('click', () => {
      this.clearUpstreamState();
      this.readInputsIntoState();
      void this.runModel(true);
    });
    this.backdrop.querySelector('[data-xspec-eval]')?.addEventListener('click', () => {
      this.clearUpstreamState();
      this.readInputsIntoState();
      void this.runModel(false);
    });
    this.backdrop.querySelector('[data-xspec-install]')?.addEventListener('click', () => {
      void this.showBinaryInstallGuide();
    });
    this.backdrop.querySelector('[data-xspec-upstream]')?.addEventListener('click', () => {
      this.notifyUpstreamExportOnly();
    });
    this.backdrop.querySelector('[data-xspec-upload]')?.addEventListener('click', () => {
      const inp = this.backdrop.querySelector<HTMLInputElement>('[data-xspec-file]');
      if (inp) {
        inp.value = '';
        inp.click();
      }
    });
    this.backdrop.querySelector<HTMLInputElement>('[data-xspec-file]')?.addEventListener('change', (ev) => {
      const file = (ev.target as HTMLInputElement).files?.[0];
      if (file) void this.handleUploadedSpectrum(file);
    });
    this.backdrop.querySelector('[data-xspec-clear-upload]')?.addEventListener('click', () => {
      this.uploadedDataset = null;
      this.observedCountsPerSKev = null;
      this.uploadProblem = null;
      this.syncUploadUi();
      void this.runModel(true);
    });
    this.backdrop.querySelector('[data-xspec-export-csv]')?.addEventListener('click', () => {
      this.exportCsv();
    });
    this.backdrop.querySelector('[data-xspec-export-json]')?.addEventListener('click', () => {
      this.exportJson();
    });

    this.backdrop.querySelectorAll<HTMLButtonElement>('[data-xspec-main-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.xspecMainTab as 'spectrum' | 'lab' | undefined;
        if (tab) this.setMainTab(tab);
      });
    });

    const tabButtons = Array.from(this.backdrop.querySelectorAll<HTMLButtonElement>('[data-xspec-tab]'));
    const codePanel = this.backdrop.querySelector<HTMLPreElement>('[data-xspec-code]');
    const activateTab = (tab: XspecScriptTabId, focusBtn?: HTMLButtonElement) => {
      if (this.mainTab !== 'spectrum') {
        this.setMainTab('spectrum');
      }
      this.scriptTab = tab;
      let activeId = 'xspec-tab-xcm';
      tabButtons.forEach((b) => {
        const active = b.dataset.xspecTab === tab;
        b.classList.toggle('active', active);
        b.setAttribute('aria-selected', String(active));
        b.tabIndex = active ? 0 : -1;
        if (active && b.id) activeId = b.id;
      });
      if (codePanel) {
        codePanel.setAttribute('aria-labelledby', activeId);
      }
      focusBtn?.focus();
      this.renderScriptPreview();
    };
    tabButtons.forEach((btn, idx) => {
      btn.tabIndex = btn.classList.contains('active') ? 0 : -1;
      btn.addEventListener('click', () => {
        activateTab(btn.dataset.xspecTab as XspecScriptTabId);
      });
      btn.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
          e.preventDefault();
          const nextIdx = (idx + (e.key === 'ArrowRight' ? 1 : -1) + tabButtons.length) % tabButtons.length;
          const nextBtn = tabButtons[nextIdx];
          activateTab(nextBtn.dataset.xspecTab as XspecScriptTabId, nextBtn);
        }
      });
    });

    this.backdrop.querySelector('[data-xspec-copy]')?.addEventListener('click', () => {
      const text = this.activeScriptText();
      if (!text) return;
      const filename = this.activeScriptFilename();
      void copyTextToClipboard(text).then((ok) => {
        this.options.onNotify?.(
          ok ? 'Copied script to clipboard' : 'Copy unavailable',
          ok ? filename : 'Clipboard access denied',
        );
      });
    });

    this.backdrop.querySelector('[data-xspec-download]')?.addEventListener('click', () => {
      const text = this.activeScriptText();
      if (!text) return;
      const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
      triggerBlobDownload(blob, this.activeScriptFilename());
      this.options.onNotify?.('Exported X-ray script', this.activeScriptFilename());
    });
  }

  private syncInputsFromState(): void {
    const setVal = (sel: string, val: string | number) => {
      const el = this.backdrop.querySelector<HTMLInputElement | HTMLSelectElement>(sel);
      if (el) el.value = String(val);
    };
    setVal('#xspec-preset', this.preset);
    setVal('#xspec-instrument', this.instrument);
    setVal('#xspec-stat', this.statistic);
    setVal('#xspec-exp', this.exposureKs);
    setVal('#xspec-nh', this.params.nh_1e22);
    setVal('#xspec-gamma', this.params.pl_gamma);
    setVal('#xspec-plnorm', this.params.pl_norm);
    setVal('#xspec-kt', this.params.apec_kt_kev);
    setVal('#xspec-z', this.params.apec_z_solar);
    setVal('#xspec-apecnorm', this.params.apec_norm);
    setVal('#xspec-tin', this.params.diskbb_tin_kev);
    setVal('#xspec-disknorm', this.params.diskbb_norm);
  }

  private readInputsIntoState(): void {
    const num = (sel: string, fallback: number): number => {
      const el = this.backdrop.querySelector<HTMLInputElement>(sel);
      const parsed = el ? Number.parseFloat(el.value) : NaN;
      return Number.isFinite(parsed) ? parsed : fallback;
    };
    this.exposureKs = num('#xspec-exp', this.exposureKs);
    this.params = {
      nh_1e22: num('#xspec-nh', this.params.nh_1e22),
      pl_gamma: num('#xspec-gamma', this.params.pl_gamma),
      pl_norm: num('#xspec-plnorm', this.params.pl_norm),
      apec_kt_kev: num('#xspec-kt', this.params.apec_kt_kev),
      apec_z_solar: num('#xspec-z', this.params.apec_z_solar),
      apec_norm: num('#xspec-apecnorm', this.params.apec_norm),
      diskbb_tin_kev: num('#xspec-tin', this.params.diskbb_tin_kev),
      diskbb_norm: num('#xspec-disknorm', this.params.diskbb_norm),
    };
  }

  private currentProvenance() {
    const installed = Boolean(this.bridgeStatus?.xspec_available || this.bridgeStatus?.sherpa_available);
    const pkgLabel = this.bridgeStatus?.xspec_available && this.bridgeStatus?.sherpa_available
      ? 'XSPEC, Sherpa'
      : this.bridgeStatus?.sherpa_available
        ? 'Sherpa'
        : 'XSPEC';
    return formatEngineProvenance({
      toolkitName: 'XSPEC / Sherpa',
      packageLabel: pkgLabel,
      envGroup: null,
      activeMode: this.activeEngineMode,
      upstreamInstalled: installed,
      upstreamVersion: this.bridgeStatus?.sherpa_version ?? null,
      upstreamPrefix: 'Real Upstream',
    });
  }

  private clearUpstreamState(): void {
    this.upstreamResult = null;
    this.activeEngineMode = 'analytical_preview';
    this.renderEngineBadge();
  }

  private renderEngineBadge(): void {
    const prov = this.currentProvenance();
    const badge = this.backdrop.querySelector<HTMLElement>('[data-xspec-engine]');
    if (badge) {
      badge.textContent = prov.badgeText;
      badge.dataset.tooltip = prov.upstreamInstalled
        ? `${prov.tooltip} Export xspec_fit.xcm or run_sherpa.py to execute in your local installation.`
        : prov.tooltip;
    }
    const installBtn = this.backdrop.querySelector<HTMLButtonElement>('[data-xspec-install]');
    if (installBtn) {
      installBtn.style.display = prov.installVisible ? 'inline-block' : 'none';
      installBtn.textContent = 'Install XSPEC';
      installBtn.dataset.tooltip = `Binary install: ${XSPEC_BINARY_INSTALL_CMD}`;
    }
    // No server-side XSPEC/Sherpa upstream worker exists in UPSTREAM_EXEC_BACKENDS;
    // keep the upstream execution button hidden rather than issuing a 422 request.
    const upstreamBtn = this.backdrop.querySelector<HTMLButtonElement>('[data-xspec-upstream]');
    if (upstreamBtn) {
      upstreamBtn.style.display = 'none';
      upstreamBtn.disabled = true;
    }
  }

  private syncUploadUi(): void {
    const st = this.backdrop.querySelector<HTMLElement>('[data-xspec-upload-status]');
    const clr = this.backdrop.querySelector<HTMLButtonElement>('[data-xspec-clear-upload]');
    if (st) st.textContent = this.uploadedDataset ? this.uploadedDataset.summary : 'No user spectrum loaded';
    if (clr) clr.style.display = this.uploadedDataset ? 'inline-block' : 'none';
  }

  private async handleUploadedSpectrum(file: File): Promise<void> {
    const statusEl = this.backdrop.querySelector<HTMLElement>('[data-xspec-status]');
    const uploadStatusEl = this.backdrop.querySelector<HTMLElement>('[data-xspec-upload-status]');
    try {
      const ds = await parseUploadedToolkitFile(file);
      const pairs = extractNumericPairs(
        ds,
        ['energy_kev', 'energy', 'e_kev', 'keV', 'channel'],
        ['observed_rate', 'rate', 'counts_per_s_kev', 'counts', 'flux'],
      );
      const rebinned = pairs ? rebinSpectrumToCanonicalGrid(pairs.xs, pairs.ys) : null;
      if (!rebinned) {
        this.uploadedDataset = null;
        this.observedCountsPerSKev = null;
        this.clearUpstreamState();
        this.syncUploadUi();
        const msg = `No usable (energy, rate) spectrum in ${file.name}; using synthetic spectrum`;
        this.uploadProblem = `No usable (energy, rate) spectrum in ${file.name}`;
        if (uploadStatusEl) uploadStatusEl.textContent = msg;
        if (statusEl) statusEl.textContent = msg;
        this.options.onNotify?.('Spectrum upload ignored', msg);
        await this.runModel(true);
        return;
      }
      this.uploadedDataset = ds;
      this.observedCountsPerSKev = rebinned;
      this.uploadProblem = null;
      this.clearUpstreamState();
      this.syncUploadUi();
      this.options.onNotify?.('Loaded X-ray spectrum', `${ds.summary} (rebinned to ${rebinned.length} log bins)`);
      await this.runModel(true);
    } catch (err) {
      this.uploadedDataset = null;
      this.observedCountsPerSKev = null;
      this.syncUploadUi();
      const msg = err instanceof Error ? err.message : String(err);
      this.uploadProblem = `Upload failed: ${msg}`;
      if (statusEl) statusEl.textContent = this.uploadProblem;
      await this.runModel(true);
    }
  }

  private async showBinaryInstallGuide(): Promise<void> {
    const statusEl = this.backdrop.querySelector<HTMLElement>('[data-xspec-status]');
    const uploadStatusEl = this.backdrop.querySelector<HTMLElement>('[data-xspec-upload-status]');
    const copied = await copyTextToClipboard(XSPEC_BINARY_INSTALL_CMD).catch(() => false);
    const msg = copied
      ? `XSPEC is a binary package (copied): ${XSPEC_BINARY_INSTALL_CMD}`
      : `XSPEC is a binary package; install with: ${XSPEC_BINARY_INSTALL_CMD}`;
    if (statusEl) statusEl.textContent = msg;
    if (uploadStatusEl && !this.uploadedDataset) uploadStatusEl.textContent = msg;
    this.options.onNotify?.('XSPEC binary install command', XSPEC_BINARY_INSTALL_CMD);
  }

  private notifyUpstreamExportOnly(): void {
    const statusEl = this.backdrop.querySelector<HTMLElement>('[data-xspec-status]');
    this.clearUpstreamState();
    const msg = 'No server-side XSPEC/Sherpa worker yet; export xspec_fit.xcm or run_sherpa.py to run locally';
    if (statusEl) statusEl.textContent = msg;
    this.options.onNotify?.('Export script for local XSPEC/Sherpa', 'xspec_fit.xcm / run_sherpa.py');
  }

  private exportCsv(): void {
    if (!this.lastResult) return;
    const kind = this.syntheticData ? 'synthetic' : 'observed';
    exportToolkitCsv(
      `xspec_${this.lastResult.preset}_${this.lastResult.instrument}${this.syntheticData ? '_synthetic' : ''}.csv`,
      [
        'energy_kev',
        'd_energy_kev',
        'arf_cm2',
        'transmission',
        `${kind}_rate`,
        `${kind}_err`,
        'model_rate',
        'apec_rate',
        'powerlaw_rate',
        'diskbb_rate',
        'ratio',
        'ratio_err',
        'delta_chi',
      ],
      this.lastResult.spectrum.map((b) => [
        b.energy_kev,
        b.d_energy_kev,
        b.arf_cm2,
        b.transmission,
        b.observed_rate,
        b.observed_err,
        b.model_rate,
        b.apec_rate,
        b.powerlaw_rate,
        b.diskbb_rate,
        b.ratio,
        b.ratio_err,
        b.delta_chi,
      ]),
    );
    this.options.onNotify?.('Exported XSPEC CSV', `${this.lastResult.preset}.csv`);
  }

  private exportJson(): void {
    if (!this.lastResult) return;
    const prov = this.currentProvenance();
    exportToolkitJson(
      `xspec_${this.lastResult.preset}_${this.lastResult.instrument}${this.syntheticData ? '_synthetic' : ''}.json`,
      {
        toolkit: 'xspec',
        engine_mode: prov.mode,
        engine_label: prov.badgeText,
        env_group: null,
        upstream_version: this.bridgeStatus?.sherpa_version ?? null,
        uploaded_file: this.uploadedDataset?.filename ?? null,
        uploaded_rows: this.uploadedDataset?.rowCount ?? 0,
      },
      {
        preset: this.preset,
        instrument: this.instrument,
        statistic: this.statistic,
        exposure_ks: this.exposureKs,
        params: this.params,
      },
      {
        data_source: this.syntheticData ? 'Synthetic spectrum, not observed' : 'Uploaded spectrum',
        analytical_preview: this.lastResult,
        upstream: this.upstreamResult,
      },
    );
    this.options.onNotify?.('Exported XSPEC JSON', `${this.lastResult.preset}.json`);
  }

  private async fetchBridgeStatus(): Promise<void> {
    const badge = this.backdrop.querySelector<HTMLElement>('[data-xspec-engine]');
    if (!badge) return;
    this.bridgeAbortController?.abort();
    const controller = new AbortController();
    this.bridgeAbortController = controller;
    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/xspec/status`, {
        signal: controller.signal,
      });
      if (controller.signal.aborted || !this.openState) return;
      if (!resp.ok) return;
      const status = (await resp.json()) as XspecBridgeStatus;
      if (controller.signal.aborted || !this.openState) return;
      this.bridgeChecked = true;
      this.bridgeStatus = status;
      this.renderEngineBadge();
    } catch {
      this.renderEngineBadge();
    } finally {
      if (this.bridgeAbortController === controller) {
        this.bridgeAbortController = null;
      }
    }
  }

  private renderColdSkeletons(): void {
    const kpiRow = this.backdrop.querySelector<HTMLElement>('[data-xspec-kpis]');
    if (kpiRow) {
      kpiRow.innerHTML = `<div style="grid-column: 1 / -1;">${renderSkeletonCardStack({
        label: 'Loading XSPEC X-ray spectral fit statistics and fluxes',
        cards: [
          { titleWidth: 44, lineWidths: [82, 64], compact: true },
          { titleWidth: 38, lineWidths: [74, 58], compact: true },
        ],
      })}</div>`;
    }
    const codePre = this.backdrop.querySelector<HTMLElement>('[data-xspec-code]');
    if (codePre) {
      codePre.innerHTML = renderSkeletonLines({
        label: 'Loading XSPEC and Sherpa spectral fitting script',
        widths: [58, 86, 72, 64],
        includeTitle: true,
        compact: true,
      });
    }
  }

  private clearColdSkeletons(): void {
    const kpiRow = this.backdrop.querySelector<HTMLElement>('[data-xspec-kpis]');
    if (kpiRow) {
      kpiRow.innerHTML = `
        <div class="xspec-kpi"><div class="xspec-kpi-label">C-stat / dof</div><div class="xspec-kpi-val">&mdash;</div></div>
        <div class="xspec-kpi"><div class="xspec-kpi-label">&chi;&sup2; / dof</div><div class="xspec-kpi-val">&mdash;</div></div>
        <div class="xspec-kpi"><div class="xspec-kpi-label">F<sub>0.5&ndash;2</sub> unabs</div><div class="xspec-kpi-val">&mdash;</div></div>
        <div class="xspec-kpi"><div class="xspec-kpi-label">F<sub>2&ndash;10</sub> unabs</div><div class="xspec-kpi-val">&mdash;</div></div>
        <div class="xspec-kpi"><div class="xspec-kpi-label">Fitted &Gamma; / N<sub>H</sub></div><div class="xspec-kpi-val">&mdash;</div></div>
      `;
    }
    const codePre = this.backdrop.querySelector<HTMLElement>('[data-xspec-code]');
    if (codePre) {
      codePre.textContent = 'XSPEC / Sherpa script unavailable.';
    }
  }

  private async runModel(runFit: boolean): Promise<void> {
    this.upstreamResult = null;
    this.activeEngineMode = 'analytical_preview';
    this.renderEngineBadge();
    this.runAbortController?.abort();
    const controller = new AbortController();
    this.runAbortController = controller;
    const gen = ++this.requestGen;
    const synthetic = !this.observedCountsPerSKev;
    this.runFit = runFit;
    const statusEl = this.backdrop.querySelector<HTMLElement>('[data-xspec-status]');
    if (statusEl) statusEl.textContent = runFit ? 'Fitting spectrum...' : 'Evaluating model...';
    if (!this.lastResult) {
      this.renderColdSkeletons();
    }

    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/xspec/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          preset: this.preset,
          instrument: this.instrument,
          statistic: this.statistic,
          exposure_ks: this.exposureKs,
          num_bins: this.observedCountsPerSKev ? this.observedCountsPerSKev.length : 140,
          noise_seed: 42,
          run_fit: runFit,
          params: this.params,
          ...(this.observedCountsPerSKev
            ? { observed_counts_per_s_kev: this.observedCountsPerSKev }
            : {}),
        }),
      });
      if (gen !== this.requestGen || controller.signal.aborted || !this.openState) return;
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
      const data = (await resp.json()) as XspecToolkitResponse;
      if (gen !== this.requestGen || controller.signal.aborted || !this.openState) return;
      this.lastResult = data;
      this.syntheticData = synthetic;
      const note = this.backdrop.querySelector<HTMLElement>('[data-xspec-data-note]');
      if (note) {
        note.hidden = !synthetic;
        note.textContent = synthetic
          ? `${this.uploadProblem ? `${this.uploadProblem}. ` : ''}Synthetic spectrum, not observed.`
          : '';
      }
      this.renderKpis(data);
      this.renderScriptPreview();
      this.drawPlot();
      if (statusEl) {
        statusEl.textContent = `${data.instrument_name} (${safeFixed(data.elapsed_ms, 1)} ms, ${data.fit_stats.fit_iterations} iters)`;
      }
    } catch (err) {
      if (
        gen !== this.requestGen ||
        controller.signal.aborted ||
        (err instanceof DOMException && err.name === 'AbortError')
      ) {
        return;
      }
      const msg = err instanceof Error ? err.message : 'Request failed';
      if (statusEl) statusEl.textContent = `Error: ${msg}`;
      if (!this.lastResult) {
        this.clearColdSkeletons();
      }
    } finally {
      if (this.runAbortController === controller) {
        this.runAbortController = null;
      }
    }
  }

  private renderKpis(res: XspecToolkitResponse): void {
    const row = this.backdrop.querySelector<HTMLElement>('[data-xspec-kpis]');
    if (!row) return;
    const s = res.fit_stats;
    const f = res.fluxes;
    const p = res.fitted_params;
    const primaryParamLabel = p.apec_norm > 0 && p.pl_norm <= 0 && p.diskbb_norm <= 0
      ? 'Fitted kT / N<sub>H</sub> (keV / 10<sup>22</sup>)'
      : p.diskbb_norm > 0 && p.apec_norm <= 0
        ? 'Fitted T<sub>in</sub> / N<sub>H</sub> (keV / 10<sup>22</sup>)'
        : 'Fitted &Gamma; / N<sub>H</sub> (10<sup>22</sup> cm<sup>&minus;2</sup>)';
    const primaryParamVal = p.apec_norm > 0 && p.pl_norm <= 0 && p.diskbb_norm <= 0
      ? `${escapeHtml(safeFixed(p.apec_kt_kev, 2))} / ${escapeHtml(safeFixed(p.nh_1e22, 2))}`
      : p.diskbb_norm > 0 && p.apec_norm <= 0
        ? `${escapeHtml(safeFixed(p.diskbb_tin_kev, 2))} / ${escapeHtml(safeFixed(p.nh_1e22, 2))}`
        : `${escapeHtml(safeFixed(p.pl_gamma, 2))} / ${escapeHtml(safeFixed(p.nh_1e22, 2))}`;
    row.innerHTML = `
      <div class="xspec-kpi">
        <div class="xspec-kpi-label">C-stat / dof</div>
        <div class="xspec-kpi-val">${escapeHtml(safeFixed(s.c_stat, 1))} / ${s.dof} (${escapeHtml(safeFixed(s.c_stat_reduced, 2))})</div>
      </div>
      <div class="xspec-kpi">
        <div class="xspec-kpi-label">&chi;&sup2; / dof</div>
        <div class="xspec-kpi-val">${escapeHtml(safeFixed(s.chi2, 1))} / ${s.dof} (${escapeHtml(safeFixed(s.chi2_reduced, 2))})</div>
      </div>
      <div class="xspec-kpi">
        <div class="xspec-kpi-label">F<sub>0.5&ndash;2</sub> unabs (erg cm<sup>&minus;2</sup> s<sup>&minus;1</sup>)</div>
        <div class="xspec-kpi-val">${escapeHtml(safeExp(f.unabsorbed_05_2_cgs, 2))}</div>
      </div>
      <div class="xspec-kpi">
        <div class="xspec-kpi-label">F<sub>2&ndash;10</sub> unabs (erg cm<sup>&minus;2</sup> s<sup>&minus;1</sup>)</div>
        <div class="xspec-kpi-val">${escapeHtml(safeExp(f.unabsorbed_2_10_cgs, 2))}</div>
      </div>
      <div class="xspec-kpi">
        <div class="xspec-kpi-label">${primaryParamLabel}</div>
        <div class="xspec-kpi-val">${primaryParamVal}</div>
      </div>
    `;
  }

  private activeScriptText(): string {
    if (!this.lastResult) return '';
    if (this.scriptTab === 'xcm') return this.lastResult.xspec_xcm;
    if (this.scriptTab === 'sherpa') return this.lastResult.sherpa_py;
    return this.lastResult.bibtex_refs.map((r) => r.bibtex).join('\n\n');
  }

  private activeScriptFilename(): string {
    if (this.scriptTab === 'xcm') return 'xspec_fit.xcm';
    if (this.scriptTab === 'sherpa') return 'run_sherpa.py';
    return 'xspec_sherpa_refs.bib';
  }

  private renderScriptPreview(): void {
    const pre = this.backdrop.querySelector<HTMLPreElement>('[data-xspec-code]');
    if (!pre) return;
    pre.textContent = this.activeScriptText();
  }

  private _bindMainTablist(): void {
    this.unbindMainTablist?.();
    const tl = this.backdrop.querySelector<HTMLElement>('[data-xspec-main-tablist]');
    if (!tl) return;
    const tabs = Array.from(tl.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    syncRovingTablistState(tabs, (b) => b.dataset.xspecMainTab === this.mainTab);
    this.unbindMainTablist = bindRovingTablist(tl);
  }

  private ensureLabViewMounted(): void {
    const host = this.backdrop.querySelector<HTMLElement>('#xspec-main-pane-lab');
    if (!host) return;
    if (!this.labView) {
      this.labView = new LabView('xspec', {
        onNotify: this.options.onNotify,
        onOpenBuiltin: () => this.setMainTab('spectrum'),
      });
      void this.labView.load();
    }
    if (this.labView.el.parentElement !== host) {
      host.replaceChildren(this.labView.el);
    }
  }

  private disposeLabView(): void {
    this.labView?.destroy();
    this.labView = null;
  }

  private setMainTab(tab: 'spectrum' | 'lab'): void {
    this.mainTab = tab;
    const tabs = Array.from(this.backdrop.querySelectorAll<HTMLButtonElement>('[data-xspec-main-tab]'));
    tabs.forEach((b) => b.classList.toggle('active', b.dataset.xspecMainTab === tab));
    syncRovingTablistState(tabs, (b) => b.dataset.xspecMainTab === tab);
    const isLab = tab === 'lab';
    this.backdrop.querySelector('.xspec-body')?.classList.toggle('xspec-body-lab', isLab);
    const badge = this.backdrop.querySelector<HTMLElement>('[data-xspec-engine]');
    if (badge) badge.hidden = isLab;
    const specPane = this.backdrop.querySelector<HTMLElement>('#xspec-main-pane-spectrum');
    const labPane = this.backdrop.querySelector<HTMLElement>('#xspec-main-pane-lab');
    if (specPane) specPane.style.display = isLab ? 'none' : 'flex';
    if (labPane) labPane.hidden = !isLab;
    if (isLab) {
      this.ensureLabViewMounted();
      return;
    }
    if (this.lastResult) this.drawPlot();
  }

  private drawPlot(): void {
    if (this.mainTab === 'lab') return;
    const canvas = this.backdrop.querySelector<HTMLCanvasElement>('[data-xspec-canvas]');
    if (!canvas || !this.lastResult) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 40 || rect.height < 40) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    const colors = isLight
      ? {
          bg: '#ffffff',
          grid: 'rgba(15, 23, 42, 0.10)',
          axis: '#334155',
          text: '#0f172a',
          data: '#334155',
          model: '#0369a1',
          apec: '#15803d',
          pl: '#b45309',
          disk: '#7c3aed',
          ref: '#64748b',
        }
      : {
          bg: '#0b1220',
          grid: 'rgba(148, 163, 184, 0.14)',
          axis: '#94a3b8',
          text: '#e2e8f0',
          data: '#cbd5e1',
          model: '#38bdf8',
          apec: '#4ade80',
          pl: '#fbbf24',
          disk: '#c084fc',
          ref: '#64748b',
        };

    const w = rect.width;
    const h = rect.height;
    ctx.fillStyle = colors.bg;
    ctx.fillRect(0, 0, w, h);

    const padL = 62;
    const padR = 16;
    const padT = 18;
    const padB = 34;
    const gap = 12;
    const plotW = w - padL - padR;
    const topH = (h - padT - padB - gap) * 0.7;
    const botY = padT + topH + gap;
    const botH = (h - padT - padB - gap) * 0.3;

    const bins = this.lastResult.spectrum;
    if (bins.length === 0) return;

    const lnEmin = Math.log10(0.3);
    const lnEmax = Math.log10(10.0);
    const xOf = (e: number) => padL + ((Math.log10(Math.max(e, 0.3)) - lnEmin) / (lnEmax - lnEmin)) * plotW;

    let maxRate = 1e-4;
    let minRate = 1e9;
    for (const b of bins) {
      if (b.model_rate > maxRate) maxRate = b.model_rate;
      if (b.observed_rate > maxRate) maxRate = b.observed_rate;
      if (b.model_rate > 1e-6 && b.model_rate < minRate) minRate = b.model_rate;
    }
    const logYmax = Math.ceil(Math.log10(maxRate * 1.8));
    const logYmin = Math.max(logYmax - 4.5, Math.floor(Math.log10(Math.max(minRate * 0.5, 1e-5))));
    const yTopOf = (r: number) => {
      const lr = Math.log10(Math.max(r, Math.pow(10, logYmin)));
      const t = (lr - logYmin) / Math.max(logYmax - logYmin, 1);
      return padT + topH * (1 - Math.max(0, Math.min(1, t)));
    };

    const ratioMin = 0.5;
    const ratioMax = 1.5;
    const yBotOf = (ratio: number) => {
      const clamped = Math.max(ratioMin, Math.min(ratioMax, ratio));
      return botY + botH * (1 - (clamped - ratioMin) / (ratioMax - ratioMin));
    };

    // Gridlines
    ctx.strokeStyle = colors.grid;
    ctx.lineWidth = 1;
    for (const tickE of [0.3, 0.5, 1, 2, 3, 5, 10]) {
      const x = xOf(tickE);
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + topH);
      ctx.moveTo(x, botY);
      ctx.lineTo(x, botY + botH);
      ctx.stroke();
    }
    for (let p = Math.ceil(logYmin); p <= logYmax; p += 1) {
      const y = yTopOf(Math.pow(10, p));
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
    }

    // Panel borders
    ctx.strokeStyle = colors.axis;
    ctx.strokeRect(padL, padT, plotW, topH);
    ctx.strokeRect(padL, botY, plotW, botH);

    // Ratio = 1 reference line
    ctx.strokeStyle = colors.ref;
    ctx.setLineDash([4, 4]);
    const y1 = yBotOf(1.0);
    ctx.beginPath();
    ctx.moveTo(padL, y1);
    ctx.lineTo(padL + plotW, y1);
    ctx.stroke();
    ctx.setLineDash([]);

    // Observed data + error bars (top panel)
    ctx.strokeStyle = colors.data;
    ctx.fillStyle = colors.data;
    ctx.lineWidth = 1;
    for (const b of bins) {
      if (b.observed_rate <= 0) continue;
      const x = xOf(b.energy_kev);
      const y = yTopOf(b.observed_rate);
      const yHi = yTopOf(b.observed_rate + b.observed_err);
      const yLo = yTopOf(Math.max(b.observed_rate - b.observed_err, Math.pow(10, logYmin)));
      ctx.beginPath();
      ctx.moveTo(x, yHi);
      ctx.lineTo(x, yLo);
      ctx.stroke();
      ctx.fillRect(x - 1.5, y - 1.5, 3, 3);
    }

    // Component curves (dashed)
    const drawCurve = (getter: (b: XspecSpectralBin) => number, color: string, width: number, dash: number[]) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.setLineDash(dash);
      ctx.beginPath();
      let started = false;
      for (const b of bins) {
        const val = getter(b);
        if (val <= Math.pow(10, logYmin)) {
          started = false;
          continue;
        }
        const x = xOf(b.energy_kev);
        const y = yTopOf(val);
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

    drawCurve((b) => b.apec_rate, colors.apec, 1.3, [5, 3]);
    drawCurve((b) => b.powerlaw_rate, colors.pl, 1.3, [5, 3]);
    drawCurve((b) => b.diskbb_rate, colors.disk, 1.3, [3, 3]);
    drawCurve((b) => b.model_rate, colors.model, 2.1, []);

    // Residual ratio points (bottom panel) with out-of-range triangle markers
    ctx.strokeStyle = colors.model;
    ctx.fillStyle = colors.model;
    ctx.lineWidth = 1;
    for (const b of bins) {
      if (b.observed_rate <= 0) continue;
      const x = xOf(b.energy_kev);
      const y = yBotOf(b.ratio);
      const yHi = yBotOf(b.ratio + b.ratio_err);
      const yLo = yBotOf(b.ratio - b.ratio_err);
      ctx.beginPath();
      ctx.moveTo(x, yHi);
      ctx.lineTo(x, yLo);
      ctx.stroke();
      if (b.ratio > ratioMax) {
        // Out-of-range high marker (upward triangle at top border)
        ctx.beginPath();
        ctx.moveTo(x, botY + 2);
        ctx.lineTo(x - 3, botY + 7);
        ctx.lineTo(x + 3, botY + 7);
        ctx.closePath();
        ctx.fill();
      } else if (b.ratio < ratioMin) {
        // Out-of-range low marker (downward triangle at bottom border)
        ctx.beginPath();
        ctx.moveTo(x, botY + botH - 2);
        ctx.lineTo(x - 3, botY + botH - 7);
        ctx.lineTo(x + 3, botY + botH - 7);
        ctx.closePath();
        ctx.fill();
      } else {
        ctx.fillRect(x - 1.5, y - 1.5, 3, 3);
      }
    }

    // Axes & labels (Unicode math, zero raw LaTeX)
    ctx.fillStyle = colors.text;
    ctx.font = `11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    for (const tickE of [0.3, 0.5, 1, 2, 3, 5, 10]) {
      ctx.fillText(String(tickE), xOf(tickE), botY + botH + 14);
    }
    ctx.fillText('Energy (keV)', padL + plotW / 2, h - 4);

    const toSup = (n: number): string => {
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
      return String(n)
        .split('')
        .map((ch) => map[ch] ?? ch)
        .join('');
    };
    ctx.textAlign = 'right';
    for (let p = Math.ceil(logYmin); p <= logYmax; p += 1) {
      ctx.fillText(`10${toSup(p)}`, padL - 6, yTopOf(Math.pow(10, p)) + 4);
    }
    ctx.fillText('1.5', padL - 6, yBotOf(1.5) + 4);
    ctx.fillText('1.0', padL - 6, yBotOf(1.0) + 4);
    ctx.fillText('0.5', padL - 6, yBotOf(0.5) + 4);

    // Rotated Y-axis titles
    ctx.save();
    ctx.translate(14, padT + topH / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.fillText('counts s\u207b\u00b9 keV\u207b\u00b9', 0, 0);
    ctx.restore();

    ctx.save();
    ctx.translate(14, botY + botH / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.fillText('Data / Model', 0, 0);
    ctx.restore();

    // Compact legend (clamped & wrapped strictly inside [padL + 6, padL + plotW - 6])
    const fp = this.lastResult.fitted_params;
    const legendItems: Array<[string, string]> = [
      [this.syntheticData ? 'Synthetic data' : 'Observed', colors.data],
      ['Total', colors.model],
    ];
    if (fp.apec_norm > 0) legendItems.push(['apec', colors.apec]);
    if (fp.pl_norm > 0) legendItems.push(['powerlaw', colors.pl]);
    if (fp.diskbb_norm > 0) legendItems.push(['diskbb', colors.disk]);

    ctx.font = `11px ${UI_SANS}`;
    ctx.textAlign = 'left';
    const itemWidths = legendItems.map(([label]) => {
      const tw = typeof ctx.measureText === 'function' ? ctx.measureText(label).width : label.length * 6.5;
      return Math.ceil(14 + tw + 10);
    });
    const totalW = itemWidths.reduce((a, b) => a + b, 0);
    const minX = padL + 6;
    const maxX = padL + plotW - 6;
    let lx = Math.max(minX, maxX - totalW);
    let ly = padT + 14;
    for (let i = 0; i < legendItems.length; i += 1) {
      const [label, col] = legendItems[i];
      const iw = itemWidths[i];
      if (lx > minX && lx + iw > maxX) {
        lx = minX;
        ly += 14;
      }
      ctx.fillStyle = col;
      ctx.fillRect(lx, ly - 7, 10, 3);
      ctx.fillStyle = colors.text;
      ctx.fillText(label, lx + 14, ly);
      lx += iw;
    }
  }
}
