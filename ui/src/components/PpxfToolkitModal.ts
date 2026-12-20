import { triggerBlobDownload } from '../lib/exportUtils';
import { API_BASE } from '../api/client';
import { copyTextToClipboard } from '../lib/kinematics';
import {
  handleRovingTablistKeydown,
  syncRovingTablistState,
} from '../lib/rovingTablist';
import { store } from '../state/store';
import { escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';
import { UI_SANS, UI_MONO } from '../utils/typography';

import { getPlotTheme } from '../utils/plotTheme';
import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { consumeEscapeEvent } from '../lib/modalOverlayGuard';
import { bindRovingTablist } from '../lib/rovingTablist';
import { LabView } from './LabView';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
import {
  exportToolkitCsv,
  parseUploadedToolkitFile,
  triggerToolkitEnvInstall,
} from '../lib/toolkitRealTools';
import { openPopoutWindow } from '../lib/popoutWindow';
export type PpxfTabId = 'spectrum' | 'losvd-gas' | 'export' | 'lab';
export type PpxfEngineMode = 'auto' | 'upstream' | 'preview';
export type PpxfPresetId =
  | 'early_type_elliptical'
  | 'star_forming_spiral'
  | 'seyfert_agn'
  | 'post_starburst_ea';

export interface CustomPpxfSpectrum {
  name: string;
  wavelength_a: number[];
  flux: number[];
  flux_err?: number[];
}

/**
 * Parse a 2- or 3-column ASCII/CSV/TSV spectrum (`wavelength_a, flux[, flux_err]`) or JSON
 * payload (`{ wavelength_a, flux, flux_err? }`) for custom pPXF fitting.
 */
export function parseCustomPpxfSpectrumText(
  text: string,
  name = 'custom_spectrum',
): CustomPpxfSpectrum {
  const trimmed = text.trim();
  if (!trimmed) {
    throw new Error('Custom spectrum file is empty');
  }
  if (trimmed.startsWith('{')) {
    const obj = JSON.parse(trimmed) as {
      wavelength_a?: unknown;
      flux?: unknown;
      flux_err?: unknown;
    };
    if (!Array.isArray(obj.wavelength_a) || !Array.isArray(obj.flux)) {
      throw new Error('JSON spectrum requires wavelength_a and flux arrays');
    }
    const wave = obj.wavelength_a.map(Number);
    const flux = obj.flux.map(Number);
    const err = Array.isArray(obj.flux_err) ? obj.flux_err.map(Number) : undefined;
    if (wave.length < 32 || wave.length !== flux.length) {
      throw new Error('Custom spectrum requires at least 32 equal-length wavelength_a and flux points');
    }
    if (err && err.length !== wave.length) {
      throw new Error('flux_err length must match wavelength_a');
    }
    return { name, wavelength_a: wave, flux, flux_err: err };
  }

  const wave: number[] = [];
  const flux: number[] = [];
  const err: number[] = [];
  let hasErr = true;

  for (const rawLine of trimmed.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const cols = line.split(/[\s,;]+/).filter(Boolean);
    if (cols.length < 2) continue;
    const w = Number(cols[0]);
    const f = Number(cols[1]);
    if (!Number.isFinite(w) || !Number.isFinite(f)) {
      // Skip header line if no rows have been parsed yet
      if (wave.length === 0) continue;
      throw new Error(`Non-numeric spectrum row: "${line.slice(0, 48)}"`);
    }
    wave.push(w);
    flux.push(f);
    if (cols.length >= 3) {
      const e = Number(cols[2]);
      if (Number.isFinite(e) && e > 0) {
        err.push(e);
      } else {
        throw new Error('flux_err values must be finite and strictly positive');
      }
    } else {
      hasErr = false;
    }
  }

  if (wave.length < 32) {
    throw new Error(`Custom spectrum requires at least 32 valid rows (found ${wave.length})`);
  }
  return {
    name,
    wavelength_a: wave,
    flux,
    flux_err: hasErr && err.length === wave.length ? err : undefined,
  };
}

/**
 * Compute clean dynamic wavelength axis ticks for any spectral range `[xMin, xMax]`.
 */
export function computeWavelengthTicks(xMin: number, xMax: number, targetCount = 6): number[] {
  if (!Number.isFinite(xMin) || !Number.isFinite(xMax) || xMax <= xMin) {
    return [];
  }
  const span = xMax - xMin;
  const rawStep = span / Math.max(2, targetCount);
  const mag = 10 ** Math.floor(Math.log10(rawStep));
  const norm = rawStep / mag;
  const niceStep = norm <= 1.5 ? mag : norm <= 3.5 ? 2 * mag : norm <= 7.5 ? 5 * mag : 10 * mag;
  const start = Math.ceil(xMin / niceStep) * niceStep;
  const ticks: number[] = [];
  for (let v = start; v <= xMax + niceStep * 1e-6; v += niceStep) {
    if (v >= xMin - niceStep * 1e-6 && v <= xMax + niceStep * 1e-6) {
      ticks.push(Math.round(v * 1e6) / 1e6);
    }
  }
  return ticks;
}

export interface PpxfBridgeStatus {
  native_engine: string;
  external_code: string;
  external_available: boolean;
  external_version: string | null;
  python_bin: string | null;
  env_group?: string | null;
  install_cmd: string;
  citation: string;
}

function fmtFlux(val: number): string {
  if (!Number.isFinite(val)) return '&mdash;';
  const abs = Math.abs(val);
  if (abs > 0 && (abs < 1e-3 || abs >= 1e5)) {
    return val.toExponential(2);
  }
  return val.toFixed(3);
}

function fmtFinite(val: number, digits: number, signed = false): string {
  if (!Number.isFinite(val)) return '&mdash;';
  const prefix = signed && val >= 0 ? '+' : '';
  return `${prefix}${val.toFixed(digits)}`;
}

interface PpxfStellarKinematics {
  v_kms: number;
  v_err_kms: number;
  sigma_kms: number;
  sigma_err_kms: number;
  h3: number;
  h3_err: number;
  h4: number;
  h4_err: number;
}

interface PpxfGasKinematics {
  v_kms: number;
  v_err_kms: number;
  sigma_kms: number;
  sigma_err_kms: number;
  tied_to_stars: boolean;
}

interface PpxfEmissionLineResult {
  id: string;
  label: string;
  rest_wavelength_a: number;
  amplitude: number;
  integrated_flux: number;
  flux_err: number;
  snr: number;
  equivalent_width_a: number;
}

interface PpxfTemplateWeight {
  id: string;
  label: string;
  age_gyr: number;
  metallicity_mh: number;
  weight: number;
  light_fraction: number;
}

interface LosvdSample {
  v_kms: number;
  losvd: number;
  gaussian_ref: number;
}

interface AbsorptionFeatureSpec {
  id: string;
  label: string;
  wavelength_a: number;
}

interface PpxfFitResult {
  engine_mode?: string;
  engine_label?: string;
  upstream_version?: string | null;
  env_group?: string | null;
  preset_id: string;
  preset_label: string;
  velscale_kms: number;
  n_pixels: number;
  degree: number;
  mdegree: number;
  fit_gas: boolean;
  stellar: PpxfStellarKinematics;
  gas: PpxfGasKinematics;
  chi2: number;
  dof: number;
  reduced_chi2: number;
  rms_residual: number;
  iterations: number;
  converged: boolean;
  wavelength_a: number[];
  data_flux: number[];
  flux_err: number[];
  best_fit: number[];
  stellar_component: number[];
  gas_component: number[];
  residual: number[];
  emission_lines: PpxfEmissionLineResult[];
  template_weights: PpxfTemplateWeight[];
  losvd_profile: LosvdSample[];
  features: AbsorptionFeatureSpec[];
  run_ppxf_py: string;
  bibtex: string;
  elapsed_ms: number;
}

interface PresetDefaults {
  id: PpxfPresetId;
  label: string;
  v_kms: number;
  sigma_kms: number;
  h3: number;
  h4: number;
  gas_v_kms: number;
  gas_sigma_kms: number;
}

export const PPXF_PRESETS: readonly PresetDefaults[] = [
  {
    id: 'star_forming_spiral',
    label: 'Star-Forming Spiral',
    v_kms: -85,
    sigma_kms: 115,
    h3: 0.05,
    h4: -0.02,
    gas_v_kms: -85,
    gas_sigma_kms: 75,
  },
  {
    id: 'early_type_elliptical',
    label: 'Early-Type Elliptical (ETG)',
    v_kms: 120,
    sigma_kms: 245,
    h3: -0.04,
    h4: 0.05,
    gas_v_kms: 120,
    gas_sigma_kms: 140,
  },
  {
    id: 'seyfert_agn',
    label: 'Seyfert 2 AGN Host',
    v_kms: 45,
    sigma_kms: 185,
    h3: -0.02,
    h4: 0.03,
    gas_v_kms: -65,
    gas_sigma_kms: 195,
  },
  {
    id: 'post_starburst_ea',
    label: 'Post-Starburst (E+A)',
    v_kms: 190,
    sigma_kms: 155,
    h3: 0.01,
    h4: 0.02,
    gas_v_kms: 190,
    gas_sigma_kms: 90,
  },
];export interface PpxfToolkitModalOptions {
  onNotify?: (msg: string, sub?: string) => void;
}

export class PpxfToolkitModal {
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
  public readonly el: HTMLElement;
  private focusTrap: ModalFocusTrap | null = null;
  private readonly opts: PpxfToolkitModalOptions;
  private openState = false;
  private fullWindowMode = false;
  private activeTab: PpxfTabId = 'spectrum';
  private labView: LabView | null = null;
  private loading = false;
  private errorMsg: string | null = null;
  private result: PpxfFitResult | null = null;
  private bridgeStatus: PpxfBridgeStatus | null = null;
  private installBusy = false;

  // Controls state
  private preset: PpxfPresetId = 'star_forming_spiral';
  private engineMode: PpxfEngineMode = 'auto';
  private trueV = -85;
  private trueSigma = 115;
  private trueH3 = 0.05;
  private trueH4 = -0.02;
  private trueGasV = -85;
  private trueGasSigma = 75;
  private gasScale = 1.0;
  private velscaleKms = 65;
  private snr = 45;
  private degree = 2;
  private mdegree = 2;
  private fitGas = true;
  private tieGas = false;
  private customSpectrum: CustomPpxfSpectrum | null = null;

  // Plot layer visibility
  private showData = true;
  private showBestFit = true;
  private showGas = true;

  private unsubscribeTheme: (() => void) | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private styleInjected = false;
  private fitAbortController: AbortController | null = null;
  private bridgeAbortController: AbortController | null = null;
  private fitRequestGen = 0;
  private previouslyFocused: HTMLElement | null = null;
  private readonly handleKeyDown = (e: KeyboardEvent): void => {
    if (!e.defaultPrevented && this.openState && e.key === 'Escape' && !this.fullWindowMode) {
      consumeEscapeEvent(e);
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      this.close();
    }
  };

  constructor(opts: PpxfToolkitModalOptions = {}) {
    this.opts = opts;
    this.injectStyles();
    this.el = document.createElement('div');
    this.el.className = 'cgs-modal-backdrop ppxf-toolkit-backdrop';
    this.el.setAttribute('role', 'dialog');
    this.el.setAttribute('aria-modal', 'true');
    this.el.setAttribute('aria-hidden', 'true');
    this.el.setAttribute('aria-label', 'pPXF Full-Spectrum Stellar Kinematics & Gas');
    this.el.hidden = true;

    this.el.addEventListener('click', (ev) => {
      if (ev.target === this.el && !this.fullWindowMode) {
        this.close();
      }
    });

    this.renderShell();
    document.body.appendChild(this.el);

    let lastTheme = store.get().theme;
    this.unsubscribeTheme = store.subscribe(() => {
      const nextTheme = store.get().theme;
      if (nextTheme !== lastTheme) {
        lastTheme = nextTheme;
        if (this.openState && this.activeTab !== 'lab') {
          this.drawActiveCanvas();
        }
      }
    });
  }

  public isOpen(): boolean {
    return this.openState;
  }

  public open(options?: { fullWindow?: boolean; preset?: string }): void {
    if (options?.fullWindow) {
      this.fullWindowMode = true;
      this.el.classList.add('ppxf-full-window');
    } else {
      this.fullWindowMode = false;
      this.el.classList.remove('ppxf-full-window');
    }

    if (options?.preset) {
      const found = PPXF_PRESETS.find((p) => p.id === options.preset);
      if (found) {
        this.applyPreset(found.id);
      }
    }

    this.previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.openState = true;
    this.el.hidden = false;
    (this.focusTrap ??= new ModalFocusTrap(this.el)).activate();
    this.el.setAttribute('aria-hidden', 'false');
    document.addEventListener('keydown', this.handleKeyDown);
    const dialog = this.el.querySelector<HTMLElement>('.ppxf-dialog') ?? this.el;
    if (!dialog.hasAttribute('tabindex')) dialog.setAttribute('tabindex', '-1');
    const firstFocusable = dialog.querySelector<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
    (firstFocusable ?? dialog).focus();
    uisfx.play('popover-open');
    if (!this.bridgeStatus) {
      void this.probeBridgeStatus();
    }
    if (!this.result && !this.loading) {
      void this.runFit();
    } else {
      requestAnimationFrame(() => this.drawActiveCanvas());
    }
    // The shell is rendered while hidden, which leaves every tab unselected; re-sync now it is visible.
    syncRovingTablistState(
      Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-ppxf-tab]')),
      (b) => b.dataset.ppxfTab === this.activeTab,
    );
    this._bindRovingTablists();
    if (this.activeTab === 'lab') {
      this.setTab('lab');
    }
  }

  private cancelInFlightFit(): void {
    this.fitRequestGen += 1;
    if (this.fitAbortController) {
      this.fitAbortController.abort();
      this.fitAbortController = null;
    }
    if (this.bridgeAbortController) {
      this.bridgeAbortController.abort();
      this.bridgeAbortController = null;
    }
    this.loading = false;
  }

  public close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    this.disposeLabView();
    this.focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    this.cancelInFlightFit();
    document.removeEventListener('keydown', this.handleKeyDown);
    if (!this.openState) return;
    this.openState = false;
    this.el.hidden = true;
    this.el.setAttribute('aria-hidden', 'true');
    if (this.previouslyFocused && document.contains(this.previouslyFocused)) {
      this.previouslyFocused.focus();
    }
    this.previouslyFocused = null;
    if (!opts?.silent) {
      uisfx.play('popover-close');
    }
  }

  public destroy(): void {
    this._unbindRovingTablists();
    this.disposeLabView();
    this.focusTrap?.destroy();
    this.cancelInFlightFit();
    document.removeEventListener('keydown', this.handleKeyDown);
    this.unsubscribeTheme?.();
    this.resizeObserver?.disconnect();
    this.el.remove();
  }

  private applyPreset(id: PpxfPresetId): void {
    const found = PPXF_PRESETS.find((p) => p.id === id);
    if (!found) return;
    this.preset = found.id;
    this.trueV = found.v_kms;
    this.trueSigma = found.sigma_kms;
    this.trueH3 = found.h3;
    this.trueH4 = found.h4;
    this.trueGasV = found.gas_v_kms;
    this.trueGasSigma = found.gas_sigma_kms;
    this.gasScale = 1.0;
    this.syncControlsFromState();
  }

  private injectStyles(): void {
    if (this.styleInjected || document.getElementById('ppxf-toolkit-styles')) return;
    this.styleInjected = true;
    const style = document.createElement('style');
    style.id = 'ppxf-toolkit-styles';
    style.textContent = `
      .ppxf-toolkit-backdrop {
        position: fixed;
        inset: 0;
        z-index: var(--z-modal, 200);
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 18px;
        background: var(--modal-scrim, rgba(6, 7, 10, 0.68));
        backdrop-filter: blur(8px);
      }
      .ppxf-toolkit-backdrop.ppxf-full-window {
        padding: 0;
        background: var(--bg-canvas, #090a0d);
      }
      .ppxf-dialog {
        width: min(1240px, 96vw);
        max-height: 92vh;
        display: flex;
        flex-direction: column;
        background: var(--bg-surface-solid, #111216);
        color: var(--text-primary, #f4f5f7);
        border: 1px solid var(--border-strong, rgba(255, 255, 255, 0.18));
        border-radius: 12px;
        box-shadow: var(--shadow-modal);
        overflow: hidden;
      }
      .ppxf-full-window .ppxf-dialog {
        width: 100vw;
        height: var(--vh, 100vh);
        max-height: var(--vh, 100vh);
        border-radius: 0;
        border: none;
      }
      .ppxf-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 12px 16px;
        border-bottom: 1px solid var(--border-hairline);
        background: var(--bg-chrome);
      }
      .ppxf-title-group {
        display: flex;
        align-items: baseline;
        gap: 10px;
        flex-wrap: wrap;
      }
      .ppxf-title {
        margin: 0;
        font-size: var(--fs-lg, 15px);
        font-weight: 600;
        color: var(--text-primary);
      }
      .ppxf-ref {
        font-size: var(--fs-xs, 11.5px);
        color: var(--text-muted);
      }
      .ppxf-header-actions {
        display: flex;
        align-items: center;
        gap: 8px;
      }
      .ppxf-btn {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        min-height: 28px;
        min-width: 24px;
        padding: 6px 11px;
        font-size: var(--fs-sm, 12px);
        font-weight: 500;
        color: var(--text-primary);
        background: var(--bg-surface-2);
        border: 1px solid var(--border-strong);
        border-radius: 6px;
        cursor: pointer;
      }
      .ppxf-btn:hover {
        background: var(--bg-hover);
      }
      .ppxf-btn:focus-visible,
      .ppxf-tab:focus-visible,
      .ppxf-field input:focus-visible,
      .ppxf-field select:focus-visible {
        outline: 2px solid var(--gold, #dca843);
        outline-offset: 2px;
      }
      .ppxf-engine-badge {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 2px 8px;
        border-radius: 999px;
        font-size: var(--fs-2xs, 11px);
        color: var(--text-secondary);
        background: var(--bg-surface-2);
        border: 1px solid var(--border-hairline);
      }
      .ppxf-btn-primary {
        background: var(--accent-soft);
        border-color: var(--accent-border);
        color: var(--accent-text);
      }
      .ppxf-controls {
        display: flex;
        flex-wrap: wrap;
        align-items: flex-end;
        gap: 10px 14px;
        padding: 10px 16px;
        border-bottom: 1px solid var(--border-hairline);
        background: var(--bg-surface);
      }
      .ppxf-field {
        display: flex;
        flex-direction: column;
        gap: 3px;
        font-size: var(--fs-2xs, 11px);
        color: var(--text-secondary);
      }
      .ppxf-field input[type="number"],
      .ppxf-field select {
        height: 28px;
        padding: 2px 7px;
        font-size: var(--fs-sm, 12px);
        font-family: var(--font-mono);
        color: var(--text-primary);
        background: var(--bg-surface-solid);
        border: 1px solid var(--border-strong);
        border-radius: 5px;
      }
      .ppxf-field input[type="number"] {
        width: 74px;
      }
      .ppxf-check {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        height: 28px;
        font-size: var(--fs-sm, 12px);
        color: var(--text-secondary);
        cursor: pointer;
      }
      .ppxf-kpis {
        display: grid;
        grid-template-columns: repeat(6, minmax(0, 1fr));
        gap: 8px;
        padding: 10px 16px;
        border-bottom: 1px solid var(--border-hairline);
        background: var(--bg-surface-solid);
      }
      .ppxf-kpis > .cgs-skeleton-stack {
        grid-column: 1 / -1;
      }
      @media (max-width: 900px) {
        .ppxf-kpis {
          grid-template-columns: repeat(3, minmax(0, 1fr));
        }
      }
      .ppxf-kpi {
        padding: 7px 10px;
        border: 1px solid var(--border-hairline);
        border-radius: 7px;
        background: var(--bg-surface);
      }
      .ppxf-kpi-label {
        font-size: var(--fs-2xs, 11px);
        color: var(--text-muted);
      }
      .ppxf-kpi-val {
        margin-top: 2px;
        font-family: var(--font-mono);
        font-size: var(--fs-base, 13.5px);
        font-weight: 600;
        color: var(--text-primary);
      }
      .ppxf-kpi-sub {
        font-family: var(--font-mono);
        font-size: var(--fs-2xs, 11px);
        color: var(--text-secondary);
      }
      .ppxf-tabs {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        padding: 8px 16px 0;
        border-bottom: 1px solid var(--border-hairline);
      }
      .ppxf-tablist {
        display: flex;
        flex-wrap: wrap;
        gap: 4px;
      }
      .ppxf-tab {
        min-height: 28px;
        min-width: 24px;
        padding: 7px 12px;
        font-size: var(--fs-sm, 12px);
        font-weight: 500;
        color: var(--text-secondary);
        background: transparent;
        border: none;
        border-bottom: 2px solid transparent;
        cursor: pointer;
      }
      .ppxf-tab[aria-selected="true"] {
        color: var(--text-primary);
        border-bottom-color: var(--gold, #dca843);
      }
      .ppxf-layer-toggles {
        display: flex;
        align-items: center;
        gap: 10px;
        padding-bottom: 6px;
        font-size: var(--fs-xs, 11.5px);
        color: var(--text-secondary);
      }
      .ppxf-body {
        flex: 1 1 auto;
        min-height: 360px;
        overflow: auto;
        padding: 12px 16px 16px;
      }
      .ppxf-body[hidden] {
        display: none;
      }
      .ppxf-dialog.ppxf-dialog-lab .ppxf-controls,
      .ppxf-dialog.ppxf-dialog-lab .ppxf-kpis,
      .ppxf-dialog.ppxf-dialog-lab .ppxf-engine-badge,
      .ppxf-dialog.ppxf-dialog-lab .ppxf-layer-toggles,
      .ppxf-dialog.ppxf-dialog-lab [data-ppxf-body] {
        display: none;
      }
      .ppxf-canvas-wrap {
        width: 100%;
        height: 410px;
        position: relative;
      }
      .ppxf-full-window .ppxf-canvas-wrap {
        height: calc(var(--vh, 100vh) - 280px);
        min-height: 380px;
      }
      .ppxf-canvas {
        width: 100%;
        height: 100%;
        display: block;
        border-radius: 8px;
        border: 1px solid var(--border-hairline);
      }
      .ppxf-split {
        display: grid;
        grid-template-columns: 1fr 1.15fr;
        gap: 14px;
      }
      @media (max-width: 900px) {
        .ppxf-split {
          grid-template-columns: 1fr;
        }
      }
      .ppxf-table {
        width: 100%;
        border-collapse: collapse;
        font-size: var(--fs-sm, 12px);
      }
      .ppxf-table th,
      .ppxf-table td {
        padding: 6px 8px;
        text-align: right;
        border-bottom: 1px solid var(--border-hairline);
        font-family: var(--font-mono);
      }
      .ppxf-table th:first-child,
      .ppxf-table td:first-child {
        text-align: left;
        font-family: var(--font-sans);
      }
      .ppxf-table th {
        color: var(--text-muted);
        font-weight: 500;
      }
      .ppxf-code-card {
        margin-bottom: 14px;
        border: 1px solid var(--border-hairline);
        border-radius: 8px;
        overflow: hidden;
      }
      .ppxf-code-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 8px 12px;
        background: var(--bg-surface-2);
        border-bottom: 1px solid var(--border-hairline);
        font-size: var(--fs-sm, 12px);
        font-weight: 600;
      }
      .ppxf-code-pre {
        margin: 0;
        padding: 12px;
        max-height: 280px;
        overflow: auto;
        font-family: var(--font-mono);
        font-size: 11.5px;
        line-height: 1.48;
        background: var(--bg-canvas);
        color: var(--text-primary);
      }
      .ppxf-status {
        font-size: var(--fs-xs, 11.5px);
        color: var(--text-muted);
      }
      .ppxf-error {
        padding: 10px 12px;
        margin-bottom: 10px;
        border-radius: 6px;
        border: 1px solid #ef4444;
        color: #fca5a5;
        background: rgba(127, 29, 29, 0.28);
        font-size: var(--fs-sm, 12px);
      }
      [data-theme="light"] .ppxf-error {
        color: #b91c1c;
        border-color: #dc2626;
        background: #fef2f2;
      }
      .ppxf-loading {
        padding: 14px;
        border-radius: 8px;
        border: 1px solid var(--border-hairline);
        background: var(--bg-surface);
      }
      @media (prefers-reduced-motion: reduce) {
        .ppxf-toolkit-backdrop,
        .ppxf-dialog,
        .ppxf-btn,
        .ppxf-tab {
          transition: none !important;
          animation: none !important;
        }
      }
    `;
    document.head.appendChild(style);
  }

  private renderShell(): void {
    const presetOpts = PPXF_PRESETS.map(
      (p) =>
        `<option value="${p.id}"${p.id === this.preset ? ' selected' : ''}>${escapeHtml(p.label)}</option>`,
    ).join('');

    this.el.innerHTML = `
      <div class="ppxf-dialog">
        <div class="ppxf-header">
          <div class="ppxf-title-group">
            <h2 class="ppxf-title">pPXF Full-Spectrum Kinematics</h2>
            <span class="ppxf-ref">Cappellari (2017, 2023)</span>
            <span class="ppxf-engine-badge" data-ppxf-bridge>Analytical Preview (Rust VarPro-LM)</span>
            <span class="ppxf-status" data-ppxf-status></span>
          </div>
          <div class="ppxf-header-actions">
            <button type="button" class="ppxf-btn" data-ppxf-install data-cursor="pointer" style="display:none;" data-tooltip="Install managed Python uv environment 'ppxf' for real upstream pPXF fitting">Install Managed Env (ppxf)</button>
            <button type="button" class="ppxf-btn" data-ppxf-popout data-cursor="pointer" data-tooltip="Open full-window toolkit">
              ${iconSvg('fullscreen', 14)}
              <span>Pop out</span>
            </button>
            <button type="button" class="ppxf-btn ppxf-btn-primary" data-ppxf-run data-cursor="pointer">
              ${iconSvg('refresh', 14)}
              <span>Fit Spectrum</span>
            </button>
            <button type="button" class="ppxf-btn" data-ppxf-close data-cursor="pointer" aria-label="Close">
              ${iconSvg('close', 14)}
            </button>
          </div>
        </div>

        <div class="ppxf-controls">
          <label class="ppxf-field">
            <span>Engine</span>
            <select data-ppxf-engine-mode data-cursor="pointer">
              <option value="auto" selected>Auto (Upstream if installed)</option>
              <option value="upstream">Upstream pPXF (Python)</option>
              <option value="preview">Analytical Preview (Rust)</option>
            </select>
          </label>
          <label class="ppxf-field">
            <span>Galaxy Preset</span>
            <select data-ppxf-preset data-cursor="pointer">${presetOpts}</select>
          </label>
          <label class="ppxf-field">
            <span>Custom Spectrum</span>
            <div style="display:flex;align-items:center;gap:6px;">
              <input type="file" accept=".fits,.fit,.csv,.tsv,.txt,.dat,.ascii,.json" data-ppxf-upload data-cursor="pointer" style="max-width:155px;" />
              <button type="button" class="ppxf-btn" data-ppxf-clear-custom data-cursor="pointer" hidden>Clear</button>
            </div>
            <span class="ppxf-status" data-ppxf-custom-label></span>
          </label>
          <label class="ppxf-field">
            <span><i>V</i> (km s<sup>&minus;1</sup>)</span>
            <input type="number" step="5" min="-600" max="600" value="${this.trueV}" data-ppxf-v />
          </label>
          <label class="ppxf-field">
            <span><i>&sigma;</i> (km s<sup>&minus;1</sup>)</span>
            <input type="number" step="5" min="30" max="450" value="${this.trueSigma}" data-ppxf-sigma />
          </label>
          <label class="ppxf-field">
            <span><i>h</i><sub>3</sub></span>
            <input type="number" step="0.01" min="-0.25" max="0.25" value="${this.trueH3}" data-ppxf-h3 />
          </label>
          <label class="ppxf-field">
            <span><i>h</i><sub>4</sub></span>
            <input type="number" step="0.01" min="-0.25" max="0.25" value="${this.trueH4}" data-ppxf-h4 />
          </label>
          <label class="ppxf-field">
            <span>Gas <i>V</i> (km s<sup>&minus;1</sup>)</span>
            <input type="number" step="5" min="-600" max="600" value="${this.trueGasV}" data-ppxf-gas-v />
          </label>
          <label class="ppxf-field">
            <span>Gas <i>&sigma;</i> (km s<sup>&minus;1</sup>)</span>
            <input type="number" step="5" min="25" max="400" value="${this.trueGasSigma}" data-ppxf-gas-sigma />
          </label>
          <label class="ppxf-field">
            <span>Gas scale</span>
            <input type="number" step="0.1" min="0" max="10" value="${this.gasScale}" data-ppxf-gas-scale />
          </label>
          <label class="ppxf-field">
            <span>&Delta;<i>v</i> (km s<sup>&minus;1</sup>)</span>
            <input type="number" step="5" min="25" max="150" value="${this.velscaleKms}" data-ppxf-velscale />
          </label>
          <label class="ppxf-field">
            <span>S/N</span>
            <input type="number" step="5" min="0" max="500" value="${this.snr}" data-ppxf-snr />
          </label>
          <label class="ppxf-field">
            <span>Add deg</span>
            <input type="number" step="1" min="-1" max="6" value="${this.degree}" data-ppxf-deg />
          </label>
          <label class="ppxf-field">
            <span>Mult deg</span>
            <input type="number" step="1" min="0" max="6" value="${this.mdegree}" data-ppxf-mdeg />
          </label>
          <label class="ppxf-check" data-cursor="pointer">
            <input type="checkbox" ${this.fitGas ? 'checked' : ''} data-ppxf-fit-gas data-cursor="pointer" />
            <span>Fit Gas</span>
          </label>
          <label class="ppxf-check" data-cursor="pointer">
            <input type="checkbox" ${this.tieGas ? 'checked' : ''} data-ppxf-tie-gas data-cursor="pointer" />
            <span>Tie Gas</span>
          </label>
        </div>

        <div class="ppxf-kpis" data-ppxf-kpis></div>

        <div class="ppxf-tabs">
          <div class="ppxf-tablist" role="tablist" aria-label="pPXF analysis views">
            <button type="button" id="ppxf-tab-spectrum" class="ppxf-tab" role="tab" tabindex="0" data-ppxf-tab="spectrum" data-cursor="pointer" aria-controls="ppxf-tabpanel" aria-selected="true">Spectrum &amp; Residuals</button>
            <button type="button" id="ppxf-tab-losvd-gas" class="ppxf-tab" role="tab" tabindex="-1" data-ppxf-tab="losvd-gas" data-cursor="pointer" aria-controls="ppxf-tabpanel" aria-selected="false">LOSVD &amp; Gas Lines</button>
            <button type="button" id="ppxf-tab-export" class="ppxf-tab" role="tab" tabindex="-1" data-ppxf-tab="export" data-cursor="pointer" aria-controls="ppxf-tabpanel" aria-selected="false">run_ppxf.py &amp; BibTeX</button>
            <button type="button" id="ppxf-tab-lab" class="ppxf-tab" role="tab" tabindex="-1" data-ppxf-tab="lab" data-cursor="pointer" aria-controls="ppxf-tabpanel-lab" aria-selected="false" data-tooltip="Runs pPXF on your 1D galaxy spectrum or kinematics parameters">Your data</button>
          </div>
          <div class="ppxf-layer-toggles" data-ppxf-layers>
            <label class="ppxf-check" data-cursor="pointer"><input type="checkbox" checked data-layer="data" data-cursor="pointer" /><span>Data</span></label>
            <label class="ppxf-check" data-cursor="pointer"><input type="checkbox" checked data-layer="bestfit" data-cursor="pointer" /><span>Best-Fit</span></label>
            <label class="ppxf-check" data-cursor="pointer"><input type="checkbox" checked data-layer="gas" data-cursor="pointer" /><span>Gas-Only</span></label>
          </div>
        </div>

        <div id="ppxf-tabpanel" class="ppxf-body" data-ppxf-body role="tabpanel" aria-labelledby="ppxf-tab-spectrum"></div>
        <div id="ppxf-tabpanel-lab" class="ppxf-body" data-ppxf-lab-body role="tabpanel" aria-labelledby="ppxf-tab-lab" hidden></div>
      </div>
    `;

    this.bindEvents();
    this.renderKpis();
    this.renderTabBody();
  }

  private bindEvents(): void {
    this.el.querySelector('[data-ppxf-close]')?.addEventListener('click', () => this.close());
    this.el.querySelector('[data-ppxf-install]')?.addEventListener('click', () => {
      void this.installManagedEnv();
    });
    this.el.querySelector('[data-ppxf-run]')?.addEventListener('click', () => {
      this.readControlsToState();
      void this.runFit();
    });
    this.el.querySelector('[data-ppxf-popout]')?.addEventListener('click', () => {
      const url = new URL(window.location.href);
      url.searchParams.set('toolkit', 'ppxf');
      url.searchParams.set('preset', this.preset);
      openPopoutWindow(url.toString());
    });

    this.el.querySelector('[data-ppxf-preset]')?.addEventListener('change', (ev) => {
      const val = (ev.target as HTMLSelectElement).value as PpxfPresetId;
      this.applyPreset(val);
      void this.runFit();
    });

    this.el.querySelector('[data-ppxf-engine-mode]')?.addEventListener('change', (ev) => {
      this.engineMode = (ev.target as HTMLSelectElement).value as PpxfEngineMode;
      void this.runFit();
    });

    const uploadInput = this.el.querySelector<HTMLInputElement>('[data-ppxf-upload]');
    const clearBtn = this.el.querySelector<HTMLButtonElement>('[data-ppxf-clear-custom]');
    const customLbl = this.el.querySelector<HTMLElement>('[data-ppxf-custom-label]');
    uploadInput?.addEventListener('change', () => {
      const file = uploadInput.files?.[0];
      if (!file) return;
      const lowerName = file.name.toLowerCase();
      const applyParsed = (parsed: CustomPpxfSpectrum): void => {
        this.customSpectrum = parsed;
        if (clearBtn) clearBtn.hidden = false;
        if (customLbl) {
          const w0 = parsed.wavelength_a[0].toFixed(0);
          const w1 = parsed.wavelength_a[parsed.wavelength_a.length - 1].toFixed(0);
          customLbl.textContent = `${parsed.name} (${parsed.wavelength_a.length} px, ${w0}-${w1} A)`;
        }
        this.errorMsg = null;
        this.readControlsToState();
        void this.runFit();
      };
      if (lowerName.endsWith('.fits') || lowerName.endsWith('.fit')) {
        void parseUploadedToolkitFile(file).then(
          (ds) => {
            try {
              const cols = ds.columns.map((c) => c.toLowerCase());
              const waveColIdx = cols.findIndex((c) => /(wave|lam)/.test(c));
              const fluxColIdx = cols.findIndex((c) => /(flux|flam|spec|f_nu|fnu)/.test(c) && !/(err|sig|ivar)/.test(c));
              const errColIdx = cols.findIndex((c) => /(err|sigma|unc)/.test(c));
              const wKey = waveColIdx >= 0 ? ds.columns[waveColIdx] : ds.columns[0];
              const fKey = fluxColIdx >= 0 ? ds.columns[fluxColIdx] : ds.columns[1];
              const eKey = errColIdx >= 0 ? ds.columns[errColIdx] : null;
              if (!wKey || !fKey) {
                throw new Error('FITS table must contain wavelength and flux columns');
              }
              const wave: number[] = [];
              const flux: number[] = [];
              const err: number[] = [];
              for (const row of ds.rows) {
                const w = Number(row[wKey]);
                const f = Number(row[fKey]);
                if (!Number.isFinite(w) || !Number.isFinite(f) || w <= 0) continue;
                wave.push(w);
                flux.push(f);
                if (eKey) {
                  const ev = Number(row[eKey]);
                  if (Number.isFinite(ev) && ev > 0) err.push(ev);
                }
              }
              if (wave.length < 32) {
                throw new Error(`FITS spectrum requires at least 32 valid points (found ${wave.length})`);
              }
              // Convert micron wavelengths to Angstroms if values look like microns (< 50)
              const maxW = Math.max(...wave);
              const waveA = maxW < 50 ? wave.map((w) => w * 1e4) : wave;
              applyParsed({
                name: file.name,
                wavelength_a: waveA,
                flux,
                flux_err: err.length === wave.length ? err : undefined,
              });
            } catch (err) {
              this.errorMsg = err instanceof Error ? err.message : String(err);
              this.renderTabBody();
            }
          },
          (err) => {
            this.errorMsg = err instanceof Error ? err.message : String(err);
            this.renderTabBody();
          },
        );
        return;
      }
      void file.text().then(
        (text) => {
          try {
            applyParsed(parseCustomPpxfSpectrumText(text, file.name));
          } catch (err) {
            this.errorMsg = err instanceof Error ? err.message : String(err);
            this.renderTabBody();
          }
        },
        (err) => {
          this.errorMsg = err instanceof Error ? err.message : String(err);
          this.renderTabBody();
        },
      );
    });
    clearBtn?.addEventListener('click', () => {
      this.customSpectrum = null;
      if (uploadInput) uploadInput.value = '';
      if (clearBtn) clearBtn.hidden = true;
      if (customLbl) customLbl.textContent = '';
      this.readControlsToState();
      void this.runFit();
    });

    const tabButtons = Array.from(
      this.el.querySelectorAll<HTMLButtonElement>('[data-ppxf-tab]'),
    );
    syncRovingTablistState(tabButtons, (b) => b.dataset.ppxfTab === this.activeTab);

    const tablist = this.el.querySelector<HTMLElement>('[role="tablist"]');
    tablist?.addEventListener('keydown', (ev) => {
      const currentTab =
        (ev.target instanceof HTMLElement
          ? ev.target.closest<HTMLButtonElement>('[data-ppxf-tab]')
          : null) ?? tabButtons.find((b) => b.dataset.ppxfTab === this.activeTab) ?? null;
      handleRovingTablistKeydown(tabButtons, currentTab, ev);
    });

    tabButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.ppxfTab as PpxfTabId;
        if (!next || next === this.activeTab) return;
        this.setTab(next);
      });
    });

    this.el.querySelectorAll<HTMLInputElement>('[data-layer]').forEach((chk) => {
      chk.addEventListener('change', () => {
        const key = chk.dataset.layer;
        if (key === 'data') this.showData = chk.checked;
        if (key === 'bestfit') this.showBestFit = chk.checked;
        if (key === 'gas') this.showGas = chk.checked;
        this.drawActiveCanvas();
      });
    });
  }

  private syncControlsFromState(): void {
    const setVal = (sel: string, v: string | number) => {
      const el = this.el.querySelector<HTMLInputElement | HTMLSelectElement>(sel);
      if (el) el.value = String(v);
    };
    setVal('[data-ppxf-engine-mode]', this.engineMode);
    setVal('[data-ppxf-preset]', this.preset);
    setVal('[data-ppxf-v]', this.trueV);
    setVal('[data-ppxf-sigma]', this.trueSigma);
    setVal('[data-ppxf-h3]', this.trueH3);
    setVal('[data-ppxf-h4]', this.trueH4);
    setVal('[data-ppxf-gas-v]', this.trueGasV);
    setVal('[data-ppxf-gas-sigma]', this.trueGasSigma);
    setVal('[data-ppxf-gas-scale]', this.gasScale);
    setVal('[data-ppxf-velscale]', this.velscaleKms);
    setVal('[data-ppxf-snr]', this.snr);
    setVal('[data-ppxf-deg]', this.degree);
    setVal('[data-ppxf-mdeg]', this.mdegree);
  }

  private readControlsToState(): void {
    const num = (sel: string, fallback: number): number => {
      const el = this.el.querySelector<HTMLInputElement>(sel);
      const parsed = el ? Number(el.value) : NaN;
      return Number.isFinite(parsed) ? parsed : fallback;
    };
    const engEl = this.el.querySelector<HTMLSelectElement>('[data-ppxf-engine-mode]');
    if (engEl) this.engineMode = engEl.value as PpxfEngineMode;
    const presetEl = this.el.querySelector<HTMLSelectElement>('[data-ppxf-preset]');
    if (presetEl) this.preset = presetEl.value as PpxfPresetId;
    this.trueV = num('[data-ppxf-v]', this.trueV);
    this.trueSigma = num('[data-ppxf-sigma]', this.trueSigma);
    this.trueH3 = num('[data-ppxf-h3]', this.trueH3);
    this.trueH4 = num('[data-ppxf-h4]', this.trueH4);
    this.trueGasV = num('[data-ppxf-gas-v]', this.trueGasV);
    this.trueGasSigma = num('[data-ppxf-gas-sigma]', this.trueGasSigma);
    this.gasScale = num('[data-ppxf-gas-scale]', this.gasScale);
    this.velscaleKms = num('[data-ppxf-velscale]', this.velscaleKms);
    this.snr = num('[data-ppxf-snr]', this.snr);
    this.degree = Math.round(num('[data-ppxf-deg]', this.degree));
    this.mdegree = Math.max(0, Math.round(num('[data-ppxf-mdeg]', this.mdegree)));
    const gasEl = this.el.querySelector<HTMLInputElement>('[data-ppxf-fit-gas]');
    if (gasEl) this.fitGas = gasEl.checked;
    const tieEl = this.el.querySelector<HTMLInputElement>('[data-ppxf-tie-gas]');
    if (tieEl) this.tieGas = tieEl.checked;
  }

  private updateEngineBadge(): void {
    const installBtn = this.el.querySelector<HTMLButtonElement>('[data-ppxf-install]');
    if (installBtn) {
      const showInstall = this.bridgeStatus !== null && !this.bridgeStatus.external_available;
      installBtn.style.display = showInstall ? 'inline-flex' : 'none';
      installBtn.disabled = this.installBusy;
      installBtn.textContent = this.installBusy ? 'Installing ppxf...' : 'Install Managed Env (ppxf)';
    }
    const badge = this.el.querySelector<HTMLElement>('[data-ppxf-bridge]');
    if (!badge) return;
    if (this.result?.engine_mode === 'upstream') {
      badge.textContent =
        this.result.engine_label ||
        `Upstream pPXF ${this.result.upstream_version ?? ''}`.trim();
      badge.setAttribute('data-tooltip', 'Executed via real upstream Python ppxf');
      return;
    }
    if (this.result?.engine_mode === 'analytical_preview') {
      badge.textContent = 'Analytical Preview (Rust VarPro-LM)';
      badge.setAttribute('data-tooltip', 'Built-in Rust fallback kernel (not upstream Python ppxf)');
      return;
    }
    if (this.bridgeStatus?.external_available) {
      badge.textContent = `Upstream pPXF ${this.bridgeStatus.external_version ?? ''} ready`.trim();
      badge.setAttribute('data-tooltip', 'Local Python ppxf detected and ready for upstream execution');
    } else {
      badge.textContent = 'Analytical Preview (Rust VarPro-LM)';
      badge.setAttribute('data-tooltip', 'Install managed env (ppxf) to run upstream Python pPXF');
    }
  }

  private async installManagedEnv(): Promise<void> {
    if (this.installBusy) return;
    this.installBusy = true;
    this.updateEngineBadge();
    const res = await triggerToolkitEnvInstall({
      envGroup: 'ppxf',
      backendId: 'ppxf',
      onProgress: (txt) => {
        this.updateStatus(`Installing ppxf env: ${txt.slice(0, 64)}`);
      },
    });
    this.installBusy = false;
    if (res.ok) {
      this.opts.onNotify?.('Managed env installed', 'ppxf ready in managed uv environment');
      await this.probeBridgeStatus();
      void this.runFit();
    } else {
      this.updateStatus(`Install failed: ${res.error ?? 'Unknown error'}`);
      this.updateEngineBadge();
    }
  }

  private async probeBridgeStatus(): Promise<void> {
    this.bridgeAbortController?.abort();
    const controller = new AbortController();
    this.bridgeAbortController = controller;
    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/ppxf/status`, {
        signal: controller.signal,
      });
      if (!resp.ok || controller.signal.aborted || !this.openState) return;
      const status = (await resp.json()) as PpxfBridgeStatus;
      if (controller.signal.aborted || !this.openState) return;
      this.bridgeStatus = status;
      this.updateEngineBadge();
      if (this.activeTab === 'export') {
        this.renderTabBody();
      }
    } catch {
      // Non-fatal: built-in Analytical Preview remains available
    } finally {
      if (this.bridgeAbortController === controller) {
        this.bridgeAbortController = null;
      }
    }
  }

  private async runFit(): Promise<void> {
    this.fitAbortController?.abort();
    const controller = new AbortController();
    this.fitAbortController = controller;
    const reqGen = ++this.fitRequestGen;

    this.loading = true;
    this.errorMsg = null;
    this.updateStatus('Fitting...');
    if (!this.result) {
      this.renderKpis();
      this.renderTabBody();
    }

    try {
      const bodyPayload: Record<string, unknown> = {
        preset: this.preset,
        engine_mode: this.engineMode,
        velscale_kms: this.velscaleKms,
        degree: this.degree,
        mdegree: this.mdegree,
        fit_gas: this.fitGas,
        tie_gas_kinematics: this.tieGas,
        fit_moments_4: true,
      };
      if (this.customSpectrum) {
        bodyPayload.wavelength_a = this.customSpectrum.wavelength_a;
        bodyPayload.flux = this.customSpectrum.flux;
        if (this.customSpectrum.flux_err) {
          bodyPayload.flux_err = this.customSpectrum.flux_err;
        }
      } else {
        bodyPayload.true_v_kms = this.trueV;
        bodyPayload.true_sigma_kms = this.trueSigma;
        bodyPayload.true_h3 = this.trueH3;
        bodyPayload.true_h4 = this.trueH4;
        bodyPayload.true_gas_v_kms = this.trueGasV;
        bodyPayload.true_gas_sigma_kms = this.trueGasSigma;
        bodyPayload.gas_scale = this.gasScale;
        bodyPayload.snr = this.snr;
      }

      const resp = await fetch(`${API_BASE}/api/toolkits/ppxf/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify(bodyPayload),
      });
      const payload = await resp.json();
      if (reqGen !== this.fitRequestGen || controller.signal.aborted) {
        return;
      }
      if (!resp.ok) {
        throw new Error(payload?.error || `HTTP ${resp.status}`);
      }
      this.result = payload as PpxfFitResult;
      this.loading = false;
      this.updateEngineBadge();
      this.updateStatus(
        `${this.result.n_pixels} px, ${this.result.iterations} iter (${this.result.elapsed_ms.toFixed(1)} ms)`,
      );
      this.renderKpis();
      this.renderTabBody();
    } catch (err) {
      if (
        reqGen !== this.fitRequestGen ||
        controller.signal.aborted ||
        (err instanceof DOMException && err.name === 'AbortError')
      ) {
        return;
      }
      this.loading = false;
      this.errorMsg = err instanceof Error ? err.message : String(err);
      this.updateStatus('Fit failed');
      this.renderKpis();
      this.renderTabBody();
    } finally {
      if (reqGen === this.fitRequestGen) {
        if (this.fitAbortController === controller) {
          this.fitAbortController = null;
        }
        this.loading = false;
      }
    }
  }

  private updateStatus(text: string): void {
    const el = this.el.querySelector<HTMLElement>('[data-ppxf-status]');
    if (el) el.textContent = text;
  }

  private renderKpis(): void {
    const container = this.el.querySelector<HTMLElement>('[data-ppxf-kpis]');
    if (!container) return;
    const r = this.result;
    if (!r) {
      if (this.loading) {
        container.innerHTML = renderSkeletonLines({
          label: 'Loading pPXF stellar and gas kinematics metrics',
          widths: [52, 84, 66],
        });
        return;
      }
      container.innerHTML = `
        <div class="ppxf-kpi"><div class="ppxf-kpi-label"><i>V</i></div><div class="ppxf-kpi-val">&mdash;</div></div>
        <div class="ppxf-kpi"><div class="ppxf-kpi-label"><i>&sigma;</i></div><div class="ppxf-kpi-val">&mdash;</div></div>
        <div class="ppxf-kpi"><div class="ppxf-kpi-label"><i>h</i><sub>3</sub></div><div class="ppxf-kpi-val">&mdash;</div></div>
        <div class="ppxf-kpi"><div class="ppxf-kpi-label"><i>h</i><sub>4</sub></div><div class="ppxf-kpi-val">&mdash;</div></div>
        <div class="ppxf-kpi"><div class="ppxf-kpi-label"><i>&chi;</i><sup>2</sup><sub>&nu;</sub></div><div class="ppxf-kpi-val">&mdash;</div></div>
        <div class="ppxf-kpi"><div class="ppxf-kpi-label">Gas <i>V</i> / <i>&sigma;</i></div><div class="ppxf-kpi-val">&mdash;</div></div>
      `;
      return;
    }

    const s = r.stellar;
    const g = r.gas;
    container.innerHTML = `
      <div class="ppxf-kpi">
        <div class="ppxf-kpi-label">Stellar <i>V</i> (km s<sup>&minus;1</sup>)</div>
        <div class="ppxf-kpi-val">${fmtFinite(s.v_kms, 1)}</div>
        <div class="ppxf-kpi-sub">&plusmn; ${fmtFinite(s.v_err_kms, 2)}</div>
      </div>
      <div class="ppxf-kpi">
        <div class="ppxf-kpi-label">Dispersion <i>&sigma;</i> (km s<sup>&minus;1</sup>)</div>
        <div class="ppxf-kpi-val">${fmtFinite(s.sigma_kms, 1)}</div>
        <div class="ppxf-kpi-sub">&plusmn; ${fmtFinite(s.sigma_err_kms, 2)}</div>
      </div>
      <div class="ppxf-kpi">
        <div class="ppxf-kpi-label">Skewness <i>h</i><sub>3</sub></div>
        <div class="ppxf-kpi-val">${fmtFinite(s.h3, 4, true)}</div>
        <div class="ppxf-kpi-sub">&plusmn; ${fmtFinite(s.h3_err, 4)}</div>
      </div>
      <div class="ppxf-kpi">
        <div class="ppxf-kpi-label">Kurtosis <i>h</i><sub>4</sub></div>
        <div class="ppxf-kpi-val">${fmtFinite(s.h4, 4, true)}</div>
        <div class="ppxf-kpi-sub">&plusmn; ${fmtFinite(s.h4_err, 4)}</div>
      </div>
      <div class="ppxf-kpi">
        <div class="ppxf-kpi-label">Reduced <i>&chi;</i><sup>2</sup><sub>&nu;</sub></div>
        <div class="ppxf-kpi-val">${fmtFinite(r.reduced_chi2, 3)}</div>
        <div class="ppxf-kpi-sub">RMS ${fmtFlux(r.rms_residual)}</div>
      </div>
      <div class="ppxf-kpi">
        <div class="ppxf-kpi-label">Gas <i>V</i> / <i>&sigma;</i> (km s<sup>&minus;1</sup>)</div>
        <div class="ppxf-kpi-val">${r.fit_gas ? `${fmtFinite(g.v_kms, 1)} / ${fmtFinite(g.sigma_kms, 1)}` : 'Off'}</div>
        <div class="ppxf-kpi-sub">${r.fit_gas ? (g.tied_to_stars ? 'Tied to stars' : 'Free kinematics') : 'Stellar only'}</div>
      </div>
    `;
  }

  private ensureLabViewMounted(): void {
    const host = this.el.querySelector<HTMLElement>('#ppxf-tabpanel-lab');
    if (!host) return;
    if (!this.labView) {
      this.labView = new LabView('ppxf', {
        onNotify: this.opts.onNotify,
        onOpenBuiltin: () => this.setTab('spectrum'),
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

  private setTab(next: PpxfTabId): void {
    this.activeTab = next;
    const isLab = next === 'lab';
    const tabButtons = Array.from(
      this.el.querySelectorAll<HTMLButtonElement>('[data-ppxf-tab]'),
    );
    syncRovingTablistState(tabButtons, (b) => b.dataset.ppxfTab === next);
    this.el.querySelector('.ppxf-dialog')?.classList.toggle('ppxf-dialog-lab', isLab);
    const layers = this.el.querySelector<HTMLElement>('[data-ppxf-layers]');
    if (layers) layers.hidden = next !== 'spectrum';
    const mainBody = this.el.querySelector<HTMLElement>('#ppxf-tabpanel');
    const labBody = this.el.querySelector<HTMLElement>('#ppxf-tabpanel-lab');
    if (mainBody) {
      mainBody.hidden = isLab;
      if (!isLab) mainBody.setAttribute('aria-labelledby', `ppxf-tab-${next}`);
    }
    if (labBody) labBody.hidden = !isLab;
    if (isLab) {
      this.ensureLabViewMounted();
      return;
    }
    this.renderTabBody();
  }

  private renderTabBody(): void {
    if (this.activeTab === 'lab') return;
    const body = this.el.querySelector<HTMLElement>('[data-ppxf-body]');
    if (!body) return;

    this.resizeObserver?.disconnect();
    this.resizeObserver = null;

    const errBanner = this.errorMsg
      ? `<div class="ppxf-error" role="alert" aria-live="polite">${escapeHtml(this.errorMsg)}</div>`
      : '';

    if (this.activeTab === 'spectrum') {
      if (!this.result && this.loading) {
        body.innerHTML = `
          ${errBanner}
          <div class="ppxf-loading" data-ppxf-loading>
            ${renderSkeletonCardStack({
              label: 'Running pPXF full-spectrum stellar kinematics fit',
              cards: [
                { titleWidth: 46, lineWidths: [92, 84, 72] },
                { titleWidth: 38, lineWidths: [80, 64], compact: true },
              ],
            })}
          </div>
        `;
        return;
      }
      body.innerHTML = `
        ${errBanner}
        <div class="ppxf-canvas-wrap">
          <canvas role="img" class="ppxf-canvas" data-ppxf-spec-canvas data-cursor="crosshair" aria-label="Ppxf diagnostic plot"></canvas>
        </div>
      `;
      const canvas = body.querySelector<HTMLCanvasElement>('[data-ppxf-spec-canvas]');
      if (canvas) {
        this.observeCanvas(canvas);
        this.drawSpectrumCanvas(canvas);
      }
      return;
    }

    if (this.activeTab === 'losvd-gas') {
      if (!this.result && this.loading) {
        body.innerHTML = `
          ${errBanner}
          <div class="ppxf-loading" data-ppxf-loading>
            ${renderSkeletonCardStack({
              label: 'Computing pPXF LOSVD and emission-line fluxes',
              cards: [
                { titleWidth: 44, lineWidths: [88, 76, 64] },
                { titleWidth: 36, lineWidths: [74, 58], compact: true },
              ],
            })}
          </div>
        `;
        return;
      }
      const r = this.result;
      const gasRows = r
        ? r.emission_lines
            .map(
              (line) => `
          <tr>
            <td>${escapeHtml(line.label)}</td>
            <td>${line.rest_wavelength_a.toFixed(1)}</td>
            <td>${fmtFlux(line.integrated_flux)}</td>
            <td>&plusmn; ${fmtFlux(line.flux_err)}</td>
            <td>${line.snr.toFixed(1)}</td>
            <td>${line.equivalent_width_a.toFixed(2)}</td>
          </tr>
        `,
            )
            .join('')
        : '';

      const tmplRows = r
        ? r.template_weights
            .map(
              (tw) => `
          <tr>
            <td>${escapeHtml(tw.label)}</td>
            <td>${tw.age_gyr.toFixed(1)}</td>
            <td>${tw.metallicity_mh >= 0 ? '+' : ''}${tw.metallicity_mh.toFixed(1)}</td>
            <td>${(tw.light_fraction * 100).toFixed(1)}%</td>
          </tr>
        `,
            )
            .join('')
        : '';

      body.innerHTML = `
        ${errBanner}
        <div class="ppxf-split">
          <div class="ppxf-canvas-wrap" style="height:340px;">
            <canvas role="img" class="ppxf-canvas" data-ppxf-losvd-canvas data-cursor="crosshair" aria-label="Ppxf diagnostic plot"></canvas>
          </div>
          <div>
            <table class="ppxf-table">
              <thead>
                <tr>
                  <th>Emission Line</th>
                  <th>&lambda;<sub>0</sub> (&Aring;)</th>
                  <th>Flux</th>
                  <th>1&sigma;</th>
                  <th>S/N</th>
                  <th>EW (&Aring;)</th>
                </tr>
              </thead>
              <tbody>${gasRows}</tbody>
            </table>
            <table class="ppxf-table" style="margin-top:14px;">
              <thead>
                <tr>
                  <th>SSP Template</th>
                  <th>Age (Gyr)</th>
                  <th>[M/H]</th>
                  <th>Light Frac</th>
                </tr>
              </thead>
              <tbody>${tmplRows}</tbody>
            </table>
          </div>
        </div>
      `;
      const canvas = body.querySelector<HTMLCanvasElement>('[data-ppxf-losvd-canvas]');
      if (canvas) {
        this.observeCanvas(canvas);
        this.drawLosvdCanvas(canvas);
      }
      return;
    }

    // Export tab: Dual-Engine status + run_ppxf.py + BibTeX
    const pyCode = this.result?.run_ppxf_py ?? '# Run a fit to generate run_ppxf.py';
    const bibCode = this.result?.bibtex ?? '';
    const bridgeInfo = this.bridgeStatus
      ? this.bridgeStatus.external_available
        ? `Local Python ppxf detected (${escapeHtml(this.bridgeStatus.external_version ?? 'installed')} via ${escapeHtml(this.bridgeStatus.python_bin ?? 'python3')}).`
        : `Local Python ppxf not detected. Install with: ${escapeHtml(this.bridgeStatus.install_cmd)}`
      : 'Checking local Python ppxf availability...';
    body.innerHTML = `
      ${errBanner}
      <div class="ppxf-code-card">
        <div class="ppxf-code-head">
          <span>Dual-Engine Bridge Status</span>
          <span class="ppxf-status">${bridgeInfo}</span>
        </div>
      </div>
      <div class="ppxf-code-card">
        <div class="ppxf-code-head">
          <span>run_ppxf.py</span>
          <div style="display:flex;gap:8px;">
            <button type="button" class="ppxf-btn" data-dl-csv data-cursor="pointer">Export CSV</button>
            <button type="button" class="ppxf-btn" data-dl-json data-cursor="pointer">Export JSON</button>
            <button type="button" class="ppxf-btn" data-copy-py data-cursor="pointer">Copy</button>
            <button type="button" class="ppxf-btn ppxf-btn-primary" data-dl-py data-cursor="pointer">
              ${iconSvg('download', 13)}
              <span>Download .py</span>
            </button>
          </div>
        </div>
        <pre class="ppxf-code-pre">${escapeHtml(pyCode)}</pre>
      </div>
      <div class="ppxf-code-card">
        <div class="ppxf-code-head">
          <span>ADS BibTeX (Cappellari 2023, 2017)</span>
          <button type="button" class="ppxf-btn" data-copy-bib data-cursor="pointer">Copy BibTeX</button>
        </div>
        <pre class="ppxf-code-pre">${escapeHtml(bibCode)}</pre>
      </div>
    `;

    body.querySelector('[data-dl-csv]')?.addEventListener('click', () => {
      if (!this.result) return;
      const r = this.result;
      const rows = r.wavelength_a.map((w, i) => [
        w,
        r.data_flux[i] ?? 0,
        r.flux_err[i] ?? 0,
        r.best_fit[i] ?? 0,
        r.stellar_component[i] ?? 0,
        r.gas_component[i] ?? 0,
        r.residual[i] ?? 0,
      ]);
      exportToolkitCsv(
        `ppxf_spectrum_${this.preset}_${r.engine_mode ?? 'analytical_preview'}.csv`,
        ['wavelength_a', 'data_flux', 'flux_err', 'best_fit', 'stellar_component', 'gas_component', 'residual'],
        rows,
      );
      this.opts.onNotify?.('Exported pPXF spectrum CSV', `${rows.length} channels`);
    });
    body.querySelector('[data-dl-json]')?.addEventListener('click', () => {
      if (!this.result) return;
      const blob = new Blob([JSON.stringify(this.result, null, 2)], {
        type: 'application/json;charset=utf-8',
      });
      triggerBlobDownload(blob, `ppxf_result_${this.preset}.json`);
      this.opts.onNotify?.('Exported pPXF result JSON');
    });
    body.querySelector('[data-copy-py]')?.addEventListener('click', () => {
      void copyTextToClipboard(pyCode).then((ok) => {
        this.opts.onNotify?.(
          ok ? 'Copied run_ppxf.py' : 'Copy unavailable',
          ok ? 'Ready to paste into Python' : 'Clipboard access denied',
        );
      });
    });
    body.querySelector('[data-dl-py]')?.addEventListener('click', () => {
      const blob = new Blob([pyCode], { type: 'text/x-python;charset=utf-8' });
      triggerBlobDownload(blob, `run_ppxf_${this.preset}.py`);
      this.opts.onNotify?.('Downloaded run_ppxf.py');
    });
    body.querySelector('[data-copy-bib]')?.addEventListener('click', () => {
      void copyTextToClipboard(bibCode).then((ok) => {
        this.opts.onNotify?.(
          ok ? 'Copied BibTeX' : 'Copy unavailable',
          ok ? 'Cappellari2023MNRAS.526.3273C' : 'Clipboard access denied',
        );
      });
    });
  }

  private observeCanvas(canvas: HTMLCanvasElement): void {
    if (typeof ResizeObserver === 'undefined') return;
    this.resizeObserver = new ResizeObserver(() => {
      this.drawActiveCanvas();
    });
    this.resizeObserver.observe(canvas);
  }

  private drawActiveCanvas(): void {
    if (this.activeTab === 'lab') return;
    const specCanvas = this.el.querySelector<HTMLCanvasElement>('[data-ppxf-spec-canvas]');
    if (specCanvas) {
      this.drawSpectrumCanvas(specCanvas);
      return;
    }
    const losvdCanvas = this.el.querySelector<HTMLCanvasElement>('[data-ppxf-losvd-canvas]');
    if (losvdCanvas) {
      this.drawLosvdCanvas(losvdCanvas);
    }
  }

  private drawSpectrumCanvas(canvas: HTMLCanvasElement): void {
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(320, Math.floor(rect.width));
    const h = Math.max(240, Math.floor(rect.height));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = w * dpr;
    canvas.height = h * dpr;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const t = getPlotTheme();
    ctx.fillStyle = t.panelBg;
    ctx.fillRect(0, 0, w, h);

    const r = this.result;
    if (!r || r.wavelength_a.length < 2) {
      ctx.fillStyle = t.textMuted;
      ctx.font = `13px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.fillText('No spectrum loaded', w / 2, h / 2);
      return;
    }

    const padL = 56;
    const padR = 18;
    const padT = 26;
    const padB = 34;
    const gap = 14;
    const plotW = w - padL - padR;
    const availH = h - padT - padB - gap;
    const topH = Math.floor(availH * 0.68);
    const botY = padT + topH + gap;
    const botH = availH - topH;

    const wave = r.wavelength_a;
    const xMin = wave[0];
    const xMax = wave[wave.length - 1];
    const xToPx = (lam: number) => padL + ((lam - xMin) / (xMax - xMin)) * plotW;

    // Top y-range
    let yMin = Infinity;
    let yMax = -Infinity;
    for (let i = 0; i < wave.length; i++) {
      const vals = [r.data_flux[i], r.best_fit[i], r.gas_component[i]];
      for (const v of vals) {
        if (v < yMin) yMin = v;
        if (v > yMax) yMax = v;
      }
    }
    const yPad = (yMax - yMin) * 0.08 || 0.2;
    yMin -= yPad;
    yMax += yPad;
    const yTopToPx = (val: number) => padT + topH - ((val - yMin) / (yMax - yMin)) * topH;

    // Bottom residual y-range (scale-invariant for normalized and physical cgs spectra)
    let resMax = 0;
    for (let i = 0; i < r.residual.length; i++) {
      resMax = Math.max(resMax, Math.abs(r.residual[i]), 2.5 * r.flux_err[i]);
    }
    resMax = resMax > 0 ? resMax * 1.15 : 1e-6;
    const yBotToPx = (val: number) => botY + botH * 0.5 - (val / resMax) * (botH * 0.48);

    // Panel frames & dynamic wavelength grid ticks
    const waveTicks = computeWavelengthTicks(xMin, xMax, 6);
    ctx.strokeStyle = t.grid;
    ctx.lineWidth = 1;
    for (const lam of waveTicks) {
      const px = xToPx(lam);
      ctx.beginPath();
      ctx.moveTo(px, padT);
      ctx.lineTo(px, padT + topH);
      ctx.moveTo(px, botY);
      ctx.lineTo(px, botY + botH);
      ctx.stroke();
    }

    ctx.strokeStyle = t.border;
    ctx.strokeRect(padL, padT, plotW, topH);
    ctx.strokeRect(padL, botY, plotW, botH);

    // Stellar absorption feature markers
    ctx.save();
    ctx.font = `10.5px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = t.feature;
    ctx.fillStyle = t.textMuted;
    for (const feat of r.features) {
      if (feat.wavelength_a < xMin || feat.wavelength_a > xMax) continue;
      const px = xToPx(feat.wavelength_a);
      ctx.beginPath();
      ctx.moveTo(px, padT + 14);
      ctx.lineTo(px, padT + topH);
      ctx.stroke();
      ctx.fillText(feat.label, px, padT + 11);
    }
    ctx.restore();

    const drawSeries = (arr: number[], color: string, width: number, yFn: (v: number) => number) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      for (let i = 0; i < wave.length; i++) {
        const px = xToPx(wave[i]);
        const py = yFn(arr[i]);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
    };

    if (this.showData) {
      drawSeries(r.data_flux, t.data, 1.1, yTopToPx);
    }
    if (this.showGas && r.fit_gas) {
      drawSeries(r.gas_component, t.gas, 1.35, yTopToPx);
    }
    if (this.showBestFit) {
      drawSeries(r.best_fit, t.bestFit, 1.6, yTopToPx);
    }

    // Residual +/- 1-sigma band
    const meanErr = r.flux_err.reduce((a, b) => a + b, 0) / Math.max(1, r.flux_err.length);
    const bandTop = yBotToPx(meanErr);
    const bandBot = yBotToPx(-meanErr);
    ctx.fillStyle = t.band;
    ctx.fillRect(padL, bandTop, plotW, bandBot - bandTop);

    // Zero line in residuals
    ctx.strokeStyle = t.border;
    ctx.beginPath();
    ctx.moveTo(padL, yBotToPx(0));
    ctx.lineTo(padL + plotW, yBotToPx(0));
    ctx.stroke();

    drawSeries(r.residual, t.residual, 1.0, yBotToPx);

    // Axes labels
    ctx.fillStyle = t.textSec;
    ctx.font = `11px ${UI_MONO}`;
    ctx.textAlign = 'center';
    for (const lam of waveTicks) {
      ctx.fillText(`${lam}`, xToPx(lam), h - 14);
    }
    ctx.font = `11.5px ${UI_SANS}`;
    ctx.fillText('Rest Wavelength (Å)', padL + plotW / 2, h - 2);

    ctx.save();
    ctx.translate(14, padT + topH / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.fillText('Flux', 0, 0);
    ctx.restore();

    ctx.save();
    ctx.translate(14, botY + botH / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.fillText('Residual', 0, 0);
    ctx.restore();

    // Legend in top-right
    const legendItems: Array<{ label: string; color: string }> = [
      { label: 'Data', color: t.data },
      { label: 'Best-Fit', color: t.bestFit },
      { label: 'Gas-Only', color: t.gas },
      { label: 'Residual', color: t.residual },
    ];
    let lx = padL + plotW - 10;
    ctx.font = `11px ${UI_SANS}`;
    ctx.textAlign = 'right';
    for (let i = legendItems.length - 1; i >= 0; i--) {
      const item = legendItems[i];
      ctx.fillStyle = t.textSec;
      ctx.fillText(item.label, lx, padT - 8);
      const tw = ctx.measureText(item.label).width;
      ctx.fillStyle = item.color;
      ctx.fillRect(lx - tw - 14, padT - 15, 10, 4);
      lx -= tw + 26;
    }
  }

  private drawLosvdCanvas(canvas: HTMLCanvasElement): void {
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(280, Math.floor(rect.width));
    const h = Math.max(220, Math.floor(rect.height));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = w * dpr;
    canvas.height = h * dpr;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const t = getPlotTheme();
    ctx.fillStyle = t.panelBg;
    ctx.fillRect(0, 0, w, h);

    const r = this.result;
    if (!r || r.losvd_profile.length < 2) return;

    const padL = 52;
    const padR = 16;
    const padT = 28;
    const padB = 36;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;

    const pts = r.losvd_profile;
    const vMin = pts[0].v_kms;
    const vMax = pts[pts.length - 1].v_kms;
    let yMax = 0;
    for (const p of pts) {
      yMax = Math.max(yMax, p.losvd, p.gaussian_ref);
    }
    yMax = Math.max(yMax * 1.15, 1e-6);

    const xToPx = (v: number) => padL + ((v - vMin) / (vMax - vMin)) * plotW;
    const yToPx = (val: number) => padT + plotH - (Math.max(0, val) / yMax) * plotH;

    ctx.strokeStyle = t.border;
    ctx.strokeRect(padL, padT, plotW, plotH);

    // Gaussian reference (dashed)
    ctx.save();
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = t.gaussRef;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    pts.forEach((p, idx) => {
      const px = xToPx(p.v_kms);
      const py = yToPx(p.gaussian_ref);
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();
    ctx.restore();

    // Gauss-Hermite LOSVD (solid)
    ctx.strokeStyle = t.losvd;
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    pts.forEach((p, idx) => {
      const px = xToPx(p.v_kms);
      const py = yToPx(p.losvd);
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();

    // Title & axes
    ctx.fillStyle = t.text;
    ctx.font = `12px ${UI_SANS}`;
    ctx.textAlign = 'left';
    ctx.fillText('Gauss-Hermite LOSVD L(v)', padL, padT - 10);

    ctx.fillStyle = t.textSec;
    ctx.font = `11px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('Velocity v (km s⁻¹)', padL + plotW / 2, h - 6);

    ctx.font = `10.5px ${UI_MONO}`;
    for (let k = 0; k <= 4; k++) {
      const v = vMin + (k / 4) * (vMax - vMin);
      ctx.fillText(`${v.toFixed(0)}`, xToPx(v), padT + plotH + 14);
    }
  }
}
