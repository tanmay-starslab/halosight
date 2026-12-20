import { triggerBlobDownload } from '../lib/exportUtils';
import { API_BASE } from '../api/client';
import { copyTextToClipboard } from '../lib/kinematics';
import { store } from '../state/store';
import { escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { UI_SANS, UI_MONO } from '../utils/typography';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { consumeEscapeEvent } from '../lib/modalOverlayGuard';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { LabView } from './LabView';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
import { fetchEnvs } from '../lib/managedEnvs';
import {
  TOOLKIT_UPLOAD_ACCEPT,
  exportToolkitCsv,
  exportToolkitJson,
  extractNumericTriplets,
  formatEngineProvenance,
  parseUploadedToolkitFile,
  triggerToolkitEnvInstall,
  type EngineProvenanceMode,
  type UploadedToolkitDataset,
} from '../lib/toolkitRealTools';
import { openPopoutWindow } from '../lib/popoutWindow';
export interface VpfitToolkitModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
  onPopOut?: () => void;
}

interface VpfitTieGroup {
  group_id: string;
  v_kms: number;
  temp_k: number;
  b_turb_kms: number;
}

interface VpfitComponentInput {
  id: string;
  ion: string;
  log10_n_cm2: number;
  v_kms: number;
  b_kms: number;
  tie_z_group: string | null;
  tie_b_group: string | null;
  fixed_z: boolean;
  fixed_b: boolean;
  fixed_n: boolean;
}

interface VpfitResolvedComponent {
  id: string;
  ion: string;
  display_name: string;
  atomic_mass_amu: number;
  log10_n_cm2: number;
  v_kms: number;
  z_abs: number;
  b_total_kms: number;
  b_thermal_kms: number;
  b_turb_kms: number;
  temp_k: number | null;
  tie_z_group: string | null;
  tie_b_group: string | null;
  fixed_z: boolean;
  fixed_b: boolean;
  fixed_n: boolean;
}

interface VpfitIonSpectrumResult {
  ion: string;
  display_name: string;
  line_id: string;
  label: string;
  lambda_rest_a: number;
  atomic_mass_amu: number;
  vel_kms: number[];
  flux_obs: number[];
  flux_err: number[];
  flux_model: number[];
  residuals_sigma: number[];
  chi2: number;
  chi2_red: number;
  rms_sigma: number;
  n_pixels: number;
  ew_rest_ma: number;
}

interface VpfitPresetSpec {
  id: string;
  label: string;
  z_sys: number;
  resolving_power: number;
  snr: number;
  ions: string[];
  tie_groups: VpfitTieGroup[];
  components: VpfitComponentInput[];
}

interface VpfitApiResult {
  preset: string;
  z_sys: number;
  resolving_power: number;
  lsf_fwhm_kms: number;
  snr: number;
  n_data: number;
  n_free_params: number;
  dof: number;
  chi2: number;
  chi2_red: number;
  rms_sigma: number;
  aic: number;
  bic: number;
  tie_groups: VpfitTieGroup[];
  resolved_components: VpfitResolvedComponent[];
  ion_spectra: VpfitIonSpectrumResult[];
  vpfit_f26: string;
  voigtfit_py: string;
  bibtex: string;
  presets: VpfitPresetSpec[];
}

interface VpfitExternalToolStatus {
  name: string;
  available: boolean;
  executable_path: string | null;
  install_hint: string;
  invocation_example: string;
}

interface VpfitBridgeStatus {
  native_engine: string;
  native_available: boolean;
  vpfit: VpfitExternalToolStatus;
  voigtfit: VpfitExternalToolStatus;
  recommended_mode: string;
  workflow_note: string;
}

type ExportTabId = 'f26' | 'voigtfit' | 'bibtex';
type MainTabId = 'fit' | 'lab';

const SUPPORTED_IONS: readonly { id: string; label: string; mass: number }[] = [
  { id: 'HI', label: 'H I', mass: 1.00794 },
  { id: 'CIV', label: 'C IV', mass: 12.0107 },
  { id: 'SiIV', label: 'Si IV', mass: 28.0855 },
  { id: 'MgII', label: 'Mg II', mass: 24.305 },
  { id: 'OVI', label: 'O VI', mass: 15.9994 },
];

const VPFIT_STYLE_ID = 'cgs-vpfit-toolkit-styles';

export function ensureVpfitStyles(): void {
  if (document.getElementById(VPFIT_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = VPFIT_STYLE_ID;
  style.textContent = `
.vpfit-backdrop {
  position: fixed;
  inset: 0;
  z-index: var(--z-modal, 200);
  display: none;
  align-items: center;
  justify-content: center;
  background: var(--modal-scrim);
  backdrop-filter: blur(10px);
  padding: 18px;
}
.vpfit-backdrop.open {
  display: flex;
}
.vpfit-backdrop.vpfit-popout {
  padding: 0;
  background: var(--bg-canvas);
}
.vpfit-dialog {
  width: min(1380px, 96vw);
  height: min(900px, 94vh);
  display: flex;
  flex-direction: column;
  background: var(--bg-surface-solid);
  color: var(--text-primary);
  border: 1px solid var(--border-strong);
  border-radius: 12px;
  box-shadow: var(--shadow-modal);
  overflow: hidden;
  user-select: text;
}
.vpfit-backdrop.vpfit-popout .vpfit-dialog {
  width: 100vw;
  height: var(--vh, 100vh);
  border-radius: 0;
  border: none;
  box-shadow: none;
}
.vpfit-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 14px;
  background: var(--bg-chrome);
  border-bottom: 1px solid var(--border-hairline);
  flex-wrap: wrap;
}
.vpfit-title-group {
  display: flex;
  align-items: baseline;
  gap: 10px;
}
.vpfit-title {
  margin: 0;
  font-size: var(--fs-lg);
  font-weight: 600;
  color: var(--text-primary);
}
.vpfit-cite-tag {
  font-size: var(--fs-xs);
  color: var(--text-muted);
}
.vpfit-provenance-badge {
  font-size: 11px;
  font-weight: 600;
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid rgba(56, 189, 248, 0.45);
  background: rgba(14, 116, 144, 0.28);
  color: #e0f2fe;
  white-space: nowrap;
}
[data-theme="light"] .vpfit-provenance-badge {
  background: #e0f2fe;
  border-color: #0284c7;
  color: #0c4a6e;
}
.vpfit-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.vpfit-field {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: var(--fs-xs);
  color: var(--text-secondary);
}
.vpfit-input,
.vpfit-select {
  min-height: 24px;
  background: var(--bg-surface-2);
  color: var(--text-primary);
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  padding: 4px 7px;
  font-size: var(--fs-xs);
  font-family: var(--font-mono);
}
.vpfit-input-num {
  width: 72px;
}
.vpfit-btn {
  min-height: 24px;
  min-width: 24px;
  background: var(--bg-surface-2);
  color: var(--text-primary);
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  padding: 5px 10px;
  font-size: var(--fs-xs);
  font-weight: 500;
  cursor: pointer;
}
.vpfit-btn:hover {
  background: var(--bg-hover);
}
.vpfit-btn-primary {
  background: var(--accent-soft);
  border-color: var(--accent-border);
  color: var(--accent-text);
}
.vpfit-metrics {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 7px 14px;
  background: var(--bg-surface);
  border-bottom: 1px solid var(--border-hairline);
  font-size: var(--fs-xs);
  flex-wrap: wrap;
}
.vpfit-metric {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
}
.vpfit-metric-label {
  color: var(--text-muted);
}
.vpfit-metric-val {
  font-family: var(--font-mono);
  font-weight: 600;
  color: var(--text-primary);
}
.vpfit-body {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(430px, 46%) minmax(0, 1fr);
  overflow: hidden;
}
.vpfit-body.vpfit-body-lab {
  grid-template-columns: 1fr;
}
.vpfit-body.vpfit-body-lab .vpfit-left {
  display: none;
}
@media (max-width: 980px) {
  .vpfit-body {
    grid-template-columns: 1fr;
    overflow-y: auto;
  }
}
.vpfit-left {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  border-right: 1px solid var(--border-hairline);
  overflow-y: auto;
  min-width: 0;
  min-height: 0;
}
.vpfit-right {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  overflow-y: auto;
  min-width: 0;
  min-height: 0;
}
.vpfit-section {
  background: var(--bg-surface);
  border: 1px solid var(--border-hairline);
  border-radius: 8px;
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}
.vpfit-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.vpfit-section-title {
  margin: 0;
  font-size: var(--fs-sm);
  font-weight: 600;
  color: var(--text-primary);
}
.vpfit-formula {
  font-size: var(--fs-xs);
  color: var(--text-secondary);
  font-family: var(--font-math-serif);
}
.vpfit-table-wrap {
  overflow-x: auto;
}
.vpfit-table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--fs-xs);
}
.vpfit-table th {
  text-align: left;
  font-weight: 600;
  color: var(--text-secondary);
  padding: 5px 4px;
  border-bottom: 1px solid var(--border-strong);
  white-space: nowrap;
}
.vpfit-table td {
  padding: 4px 3px;
  border-bottom: 1px solid var(--border-hairline);
  vertical-align: middle;
}
.vpfit-cell-input {
  width: 64px;
  background: var(--bg-surface-2);
  color: var(--text-primary);
  border: 1px solid var(--border-hairline);
  border-radius: 4px;
  padding: 3px 5px;
  font-size: var(--fs-xs);
  font-family: var(--font-mono);
}
.vpfit-cell-input:disabled {
  opacity: 0.72;
  border-style: dashed;
}
.vpfit-cell-select {
  background: var(--bg-surface-2);
  color: var(--text-primary);
  border: 1px solid var(--border-hairline);
  border-radius: 4px;
  padding: 3px 4px;
  font-size: var(--fs-xs);
}
.vpfit-fix-group {
  display: inline-flex;
  gap: 3px;
}
.vpfit-fix-btn {
  min-height: 24px;
  min-width: 24px;
  padding: 2px 5px;
  border-radius: 4px;
  border: 1px solid var(--border-hairline);
  background: var(--bg-surface-2);
  color: var(--text-muted);
  font-size: 10.5px;
  font-family: var(--font-mono);
  cursor: pointer;
}
.vpfit-fix-btn.active {
  background: var(--accent-soft);
  border-color: var(--accent-border);
  color: var(--accent-text);
  font-weight: 600;
}
.vpfit-del-btn {
  min-height: 24px;
  min-width: 24px;
  background: transparent;
  border: 1px solid var(--border-hairline);
  color: var(--text-muted);
  border-radius: 4px;
  padding: 2px 6px;
  cursor: pointer;
}
.vpfit-del-btn:hover {
  color: var(--text-primary);
  border-color: var(--border-strong);
}
.vpfit-canvas-wrap {
  position: relative;
  width: 100%;
  background: var(--canvas-bg);
  border: 1px solid var(--border-hairline);
  border-radius: 8px;
  overflow: hidden;
}
.vpfit-canvas {
  display: block;
  width: 100%;
  height: 440px;
}
.vpfit-skeleton-layer {
  position: absolute;
  inset: 0;
  z-index: 2;
  padding: 16px;
  display: flex;
  flex-direction: column;
  justify-content: center;
  background: var(--canvas-bg);
}
.vpfit-skeleton-layer[hidden] {
  display: none;
}
.vpfit-tabs {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.vpfit-tab-list {
  display: inline-flex;
  gap: 4px;
}
.vpfit-tab {
  min-height: 24px;
  min-width: 24px;
  padding: 4px 10px;
  border-radius: 6px;
  border: 1px solid var(--border-hairline);
  background: var(--bg-surface-2);
  color: var(--text-secondary);
  font-size: var(--fs-xs);
  cursor: pointer;
}
.vpfit-tab.active {
  background: var(--accent-soft);
  border-color: var(--accent-border);
  color: var(--accent-text);
  font-weight: 600;
}
.vpfit-export-pre {
  margin: 0;
  padding: 10px;
  background: var(--canvas-bg);
  color: var(--text-primary);
  border: 1px solid var(--border-hairline);
  border-radius: 6px;
  font-family: var(--font-mono);
  font-size: 11.5px;
  line-height: 1.45;
  max-height: 220px;
  overflow: auto;
  white-space: pre;
}
.vpfit-status-err {
  color: #f87171;
  font-size: var(--fs-xs);
}
[data-theme='light'] .vpfit-status-err {
  color: #b91c1c;
}
@media (prefers-reduced-motion: reduce) {
  .vpfit-btn,
  .vpfit-tab,
  .vpfit-fix-btn,
  .vpfit-del-btn {
    transition: none;
    animation: none;
  }
}
`;
  document.head.appendChild(style);
}

export class VpfitToolkitModal {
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
  readonly el: HTMLElement;
  private focusTrap: ModalFocusTrap | null = null;
  private readonly opts: VpfitToolkitModalOptions;
  private openState = false;
  private presetId = 'cos_halos_cgm';
  private zSys = 0.225;
  private resolvingPower = 20000;
  private snr = 32;
  private tieGroups: VpfitTieGroup[] = [];
  private components: VpfitComponentInput[] = [];
  private presets: VpfitPresetSpec[] = [];
  private lastResult: VpfitApiResult | null = null;
  private bridgeStatus: VpfitBridgeStatus | null = null;
  private cgmEnvReady = false;
  private activeEngineMode: EngineProvenanceMode = 'analytical_preview';
  private upstreamResult: Record<string, unknown> | null = null;
  private uploadedDataset: UploadedToolkitDataset | null = null;
  private observedSpectraUpload: Array<{ ion: string; vel_kms: number[]; flux_obs: number[]; flux_err: number[] }> | null = null;
  private installBusy = false;
  private exportTab: ExportTabId = 'f26';
  private activeMainTab: MainTabId = 'fit';
  private labView: LabView | null = null;
  private pendingTimer: number | null = null;
  private fetchSeq = 0;
  private bridgeSeq = 0;
  private nextCompSeq = 1;
  private evalAbort: AbortController | null = null;
  private bridgeAbort: AbortController | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private unsubscribeStore: (() => void) | null = null;
  private previouslyFocused: HTMLElement | null = null;
  private readonly handleKeyDown = (e: KeyboardEvent): void => {
    if (
      !e.defaultPrevented &&
      this.openState &&
      e.key === 'Escape' &&
      !this.el.classList.contains('vpfit-popout')
    ) {
      consumeEscapeEvent(e);
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      this.close();
    }
  };

  private presetSelectEl!: HTMLSelectElement;
  private zInputEl!: HTMLInputElement;
  private rInputEl!: HTMLInputElement;
  private snrInputEl!: HTMLInputElement;
  private metricsEl!: HTMLElement;
  private errorEl!: HTMLElement;
  private tieTbodyEl!: HTMLTableSectionElement;
  private compTbodyEl!: HTMLTableSectionElement;
  private canvasEl!: HTMLCanvasElement;
  private canvasSkeletonEl!: HTMLElement;
  private exportPreEl!: HTMLPreElement;
  private tabButtons!: NodeListOf<HTMLButtonElement>;

  constructor(opts: VpfitToolkitModalOptions = {}) {
    this.opts = opts;
    ensureVpfitStyles();

    const backdrop = document.createElement('div');
    backdrop.className = 'vpfit-backdrop modal-backdrop';
    backdrop.setAttribute('aria-hidden', 'true');
    backdrop.innerHTML = `
      <div class="vpfit-dialog" role="dialog" aria-modal="true" aria-labelledby="vpfit-modal-title">
        <header class="vpfit-header">
          <div class="vpfit-title-group">
            <h2 id="vpfit-modal-title" class="vpfit-title">VPFIT / VoigtFit Absorber</h2>
            <span class="vpfit-provenance-badge" data-role="provenance-pill" aria-live="polite" data-tooltip="Built-in analytical Voigt profile preview; switches to Real Upstream when VoigtFit executes">Analytical Preview</span>
            <span class="vpfit-cite-tag cgs-parts"><span>Carswell &amp; Webb (2014)</span> <span>Krogager (2018)</span></span>
          </div>
          <div class="vpfit-controls">
            <label class="vpfit-field">
              <span>Preset</span>
              <select class="vpfit-select" data-cursor="pointer" data-vpfit-preset aria-label="Absorber preset"></select>
            </label>
            <label class="vpfit-field">
              <span><i>z</i><sub>sys</sub></span>
              <input class="vpfit-input vpfit-input-num" type="number" step="0.001" min="0" max="15" value="0.225" data-vpfit-z aria-label="Systemic redshift">
            </label>
            <label class="vpfit-field">
              <span><i>R</i></span>
              <input class="vpfit-input vpfit-input-num" type="number" step="1000" min="1000" max="200000" value="20000" data-vpfit-r aria-label="Resolving power">
            </label>
            <label class="vpfit-field">
              <span>S/N</span>
              <input class="vpfit-input vpfit-input-num" type="number" step="1" min="5" max="200" value="32" data-vpfit-snr aria-label="Signal to noise ratio">
            </label>
            <button type="button" class="vpfit-btn vpfit-btn-primary" data-cursor="pointer" data-vpfit-run>Evaluate</button>
            <button type="button" class="vpfit-btn" data-cursor="pointer" data-vpfit-install-env style="display:none;" data-tooltip="Install managed cgm environment with VoigtFit">Install Managed Env (cgm)</button>
            <button type="button" class="vpfit-btn" data-cursor="pointer" data-vpfit-run-upstream style="display:none;" data-tooltip="Execute Voigt profile fit with real upstream VoigtFit">Run Upstream</button>
            <button type="button" class="vpfit-btn" data-cursor="pointer" data-vpfit-popout data-tooltip="Open full-window toolkit">Pop-out</button>
            <button type="button" class="vpfit-btn" data-cursor="pointer" data-vpfit-close aria-label="Close">Close</button>
          </div>
        </header>

        <div class="vpfit-metrics" data-vpfit-metrics></div>

        <div class="vpfit-header" data-vpfit-upload-bar style="padding:6px 14px;gap:8px;">
          <div class="vpfit-controls">
            <input type="file" accept="${TOOLKIT_UPLOAD_ACCEPT}" data-vpfit-file style="display:none;" aria-label="Upload user absorber spectrum" />
            <button type="button" class="vpfit-btn" data-cursor="pointer" data-vpfit-upload data-tooltip="Upload observed 1D spectrum (CSV, TSV, JSON, FITS, HDF5)">Upload Spectrum (CSV / FITS / JSON / HDF5)</button>
            <button type="button" class="vpfit-btn" data-cursor="pointer" data-vpfit-clear-upload style="display:none;">Clear File</button>
            <span class="vpfit-cite-tag" data-vpfit-upload-status aria-live="polite">No user spectrum loaded</span>
          </div>
          <div class="vpfit-controls">
            <button type="button" class="vpfit-btn" data-cursor="pointer" data-vpfit-export-csv data-tooltip="Download fitted components and spectrum as CSV">Export CSV</button>
            <button type="button" class="vpfit-btn" data-cursor="pointer" data-vpfit-export-json data-tooltip="Download full VPFIT/VoigtFit payload with provenance as JSON">Export JSON</button>
          </div>
        </div>

        <div class="vpfit-body">
          <div class="vpfit-left">
            <section class="vpfit-section">
              <div class="vpfit-section-head">
                <h3 class="vpfit-section-title">Thermal + Turbulent Tie Groups</h3>
                <span class="vpfit-formula"><i>b</i><sup>2</sup> = 2<i>k</i><sub>B</sub><i>T</i> / <i>m</i><sub>ion</sub> + <i>b</i><sub>turb</sub><sup>2</sup></span>
                <button type="button" class="vpfit-btn" data-cursor="pointer" data-vpfit-add-group>+ Group</button>
              </div>
              <div class="vpfit-table-wrap">
                <table class="vpfit-table">
                  <thead>
                    <tr>
                      <th>Code</th>
                      <th><i>v</i> (km s<sup>&minus;1</sup>)</th>
                      <th><i>T</i> (K)</th>
                      <th><i>b</i><sub>turb</sub> (km s<sup>&minus;1</sup>)</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody data-vpfit-tie-tbody></tbody>
                </table>
              </div>
            </section>

            <section class="vpfit-section">
              <div class="vpfit-section-head">
                <h3 class="vpfit-section-title">Multi-Component Voigt Table</h3>
                <button type="button" class="vpfit-btn" data-cursor="pointer" data-vpfit-add-comp>+ Component</button>
              </div>
              <div class="vpfit-table-wrap">
                <table class="vpfit-table">
                  <thead>
                    <tr>
                      <th>Ion</th>
                      <th>log<sub>10</sub>(<i>N</i> / cm<sup>&minus;2</sup>)</th>
                      <th><i>v</i> (km s<sup>&minus;1</sup>)</th>
                      <th><i>b</i> (km s<sup>&minus;1</sup>)</th>
                      <th>Tie <i>z</i></th>
                      <th>Tie <i>b</i></th>
                      <th>Fix</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody data-vpfit-comp-tbody></tbody>
                </table>
              </div>
              <div class="vpfit-status-err" data-vpfit-error hidden role="alert"></div>
            </section>
          </div>

          <div class="vpfit-right">
            <div class="vpfit-tab-list" role="tablist" aria-label="VPFIT views">
              <button type="button" id="vpfit-main-tab-fit" class="vpfit-tab active" data-cursor="pointer" role="tab" tabindex="0" aria-selected="true" aria-controls="vpfit-main-pane-fit" data-vpfit-main-tab="fit">Fit &amp; Profiles</button>
              <button type="button" id="vpfit-main-tab-lab" class="vpfit-tab" data-cursor="pointer" role="tab" tabindex="-1" aria-selected="false" aria-controls="vpfit-main-pane-lab" data-vpfit-main-tab="lab" data-tooltip="Runs VPFIT or VoigtFit itself on your 1D absorption spectrum">Your data</button>
            </div>
            <div id="vpfit-main-pane-fit" role="tabpanel" aria-labelledby="vpfit-main-tab-fit" style="display:flex;flex-direction:column;gap:10px;">
            <section class="vpfit-section">
              <div class="vpfit-section-head">
                <h3 class="vpfit-section-title">Multi-Ion Profiles &amp; Normalized Residuals</h3>
                <span class="vpfit-cite-tag">Velocity space (km s<sup>&minus;1</sup>)</span>
              </div>
              <div class="vpfit-canvas-wrap">
                <div class="vpfit-skeleton-layer" data-vpfit-canvas-skeleton hidden></div>
                <canvas role="img" class="vpfit-canvas" data-cursor="crosshair" data-vpfit-canvas aria-label="Multi-Ion Profiles & Normalized Residuals plot"></canvas>
              </div>
            </section>

            <section class="vpfit-section">
              <div class="vpfit-tabs">
                <div class="vpfit-tab-list" role="tablist" aria-label="VPFIT export formats">
                  <button type="button" id="vpfit-tab-f26" class="vpfit-tab active" data-cursor="pointer" role="tab" tabindex="0" aria-selected="true" aria-controls="vpfit-export-panel" data-vpfit-tab="f26">vpfit.f26</button>
                  <button type="button" id="vpfit-tab-voigtfit" class="vpfit-tab" data-cursor="pointer" role="tab" tabindex="-1" aria-selected="false" aria-controls="vpfit-export-panel" data-vpfit-tab="voigtfit">run_voigtfit.py</button>
                  <button type="button" id="vpfit-tab-bibtex" class="vpfit-tab" data-cursor="pointer" role="tab" tabindex="-1" aria-selected="false" aria-controls="vpfit-export-panel" data-vpfit-tab="bibtex">BibTeX</button>
                </div>
                <div class="vpfit-controls">
                  <button type="button" class="vpfit-btn" data-cursor="pointer" data-vpfit-copy>Copy</button>
                  <button type="button" class="vpfit-btn" data-cursor="pointer" data-vpfit-download>Download</button>
                </div>
              </div>
              <pre id="vpfit-export-panel" class="vpfit-export-pre" data-vpfit-export role="tabpanel" aria-labelledby="vpfit-tab-f26"></pre>
            </section>
            </div>
            <div id="vpfit-main-pane-lab" role="tabpanel" aria-labelledby="vpfit-main-tab-lab" hidden></div>
          </div>
        </div>
      </div>
    `;

    this.el = backdrop;
    this.presetSelectEl = backdrop.querySelector<HTMLSelectElement>('[data-vpfit-preset]')!;
    this.zInputEl = backdrop.querySelector<HTMLInputElement>('[data-vpfit-z]')!;
    this.rInputEl = backdrop.querySelector<HTMLInputElement>('[data-vpfit-r]')!;
    this.snrInputEl = backdrop.querySelector<HTMLInputElement>('[data-vpfit-snr]')!;
    this.metricsEl = backdrop.querySelector<HTMLElement>('[data-vpfit-metrics]')!;
    this.errorEl = backdrop.querySelector<HTMLElement>('[data-vpfit-error]')!;
    this.tieTbodyEl = backdrop.querySelector<HTMLTableSectionElement>('[data-vpfit-tie-tbody]')!;
    this.compTbodyEl = backdrop.querySelector<HTMLTableSectionElement>('[data-vpfit-comp-tbody]')!;
    this.canvasEl = backdrop.querySelector<HTMLCanvasElement>('[data-vpfit-canvas]')!;
    this.canvasSkeletonEl = backdrop.querySelector<HTMLElement>('[data-vpfit-canvas-skeleton]')!;
    this.exportPreEl = backdrop.querySelector<HTMLPreElement>('[data-vpfit-export]')!;
    this.tabButtons = backdrop.querySelectorAll<HTMLButtonElement>('[data-vpfit-tab]');

    this.renderColdSkeletons();
    this.bindEvents();
  }

  private renderColdSkeletons(): void {
    this.metricsEl.innerHTML = renderSkeletonLines({
      label: 'Loading VPFIT reduced chi-squared and absorber metrics',
      widths: [64, 48],
      compact: true,
    });
    this.tieTbodyEl.innerHTML = `<tr><td colspan="5">${renderSkeletonLines({
      label: 'Loading VPFIT thermal and turbulent tie groups',
      widths: [72, 58],
      compact: true,
    })}</td></tr>`;
    this.compTbodyEl.innerHTML = `<tr><td colspan="8">${renderSkeletonLines({
      label: 'Loading VPFIT multi-component Voigt table',
      widths: [80, 66, 74],
      compact: true,
    })}</td></tr>`;
    this.canvasSkeletonEl.innerHTML = renderSkeletonCardStack({
      label: 'Loading VPFIT multi-ion velocity profiles and residuals',
      cards: [
        { titleWidth: 44, lineWidths: [82, 66], compact: true },
        { titleWidth: 38, lineWidths: [74, 58], compact: true },
      ],
    });
    this.canvasSkeletonEl.hidden = false;
    this.exportPreEl.innerHTML = renderSkeletonLines({
      label: 'Loading VPFIT f26 and VoigtFit export deck',
      widths: [56, 84, 70, 62],
      includeTitle: true,
      compact: true,
    });
  }

  private clearColdSkeletons(): void {
    this.canvasSkeletonEl.innerHTML = '';
    this.canvasSkeletonEl.hidden = true;
    if (!this.lastResult) {
      this.metricsEl.innerHTML = '';
      this.tieTbodyEl.innerHTML = '';
      this.compTbodyEl.innerHTML = '';
      this.exportPreEl.textContent = 'VPFIT / VoigtFit export unavailable.';
    }
  }

  private bindEvents(): void {
    this.el.addEventListener('click', (ev) => {
      if (ev.target === this.el && !this.el.classList.contains('vpfit-popout')) {
        this.close();
      }
    });

    this.el.querySelector('[data-vpfit-close]')?.addEventListener('click', () => this.close());
    this.el.querySelector('[data-vpfit-run]')?.addEventListener('click', () => {
      this.activeEngineMode = 'analytical_preview';
      void this.evaluateNow();
    });
    this.el.querySelector('[data-vpfit-install-env]')?.addEventListener('click', () => {
      void this.installManagedEnv();
    });
    this.el.querySelector('[data-vpfit-run-upstream]')?.addEventListener('click', () => {
      void this.runUpstreamVoigtFit();
    });
    this.el.querySelector('[data-vpfit-upload]')?.addEventListener('click', () => {
      const inp = this.el.querySelector<HTMLInputElement>('[data-vpfit-file]');
      if (inp) {
        inp.value = '';
        inp.click();
      }
    });
    this.el.querySelector<HTMLInputElement>('[data-vpfit-file]')?.addEventListener('change', (ev) => {
      const file = (ev.target as HTMLInputElement).files?.[0];
      if (file) void this.handleUploadedSpectrum(file);
    });
    this.el.querySelector('[data-vpfit-clear-upload]')?.addEventListener('click', () => {
      this.uploadedDataset = null;
      this.observedSpectraUpload = null;
      this.syncUploadUi();
      void this.evaluateNow();
    });
    this.el.querySelector('[data-vpfit-export-csv]')?.addEventListener('click', () => {
      this.exportCsv();
    });
    this.el.querySelector('[data-vpfit-export-json]')?.addEventListener('click', () => {
      this.exportJson();
    });
    this.el.querySelector('[data-vpfit-popout]')?.addEventListener('click', () => {
      if (this.opts.onPopOut) {
        this.opts.onPopOut();
        return;
      }
      const url = new URL(window.location.href);
      url.searchParams.delete('workflow');
      url.searchParams.delete('step');
      url.searchParams.delete('lab');
      url.searchParams.set('toolkit', 'vpfit');
      url.searchParams.set('preset', this.presetId);
      openPopoutWindow(url.toString());
    });

    this.presetSelectEl.addEventListener('change', () => {
      const id = this.presetSelectEl.value;
      const found = this.presets.find((p) => p.id === id);
      if (found) {
        this.applyPreset(found);
        void this.evaluateNow();
      }
    });

    const onHeaderNumChange = () => {
      const zRaw = Number(this.zInputEl.value);
      const rRaw = Number(this.rInputEl.value);
      const sRaw = Number(this.snrInputEl.value);
      this.zSys = Number.isFinite(zRaw) ? Math.min(20, Math.max(0, zRaw)) : 0;
      this.resolvingPower = Number.isFinite(rRaw) ? Math.min(250000, Math.max(1000, rRaw)) : 20000;
      this.snr = Number.isFinite(sRaw) ? Math.min(500, Math.max(3, sRaw)) : 32;
      this.zInputEl.value = String(this.zSys);
      this.rInputEl.value = String(this.resolvingPower);
      this.snrInputEl.value = String(this.snr);
      this.scheduleEvaluate();
    };
    this.zInputEl.addEventListener('change', onHeaderNumChange);
    this.rInputEl.addEventListener('change', onHeaderNumChange);
    this.snrInputEl.addEventListener('change', onHeaderNumChange);

    this.el.querySelector('[data-vpfit-add-group]')?.addEventListener('click', () => {
      const nextCode = this.nextTieGroupCode();
      this.tieGroups.push({
        group_id: nextCode,
        v_kms: 0,
        temp_k: 20000,
        b_turb_kms: 8.0,
      });
      this.renderTieGroups();
      this.renderComponents();
      this.scheduleEvaluate();
    });

    this.el.querySelector('[data-vpfit-add-comp]')?.addEventListener('click', () => {
      const defaultGroup = this.tieGroups[0]?.group_id ?? null;
      this.components.push({
        id: this.nextComponentId(),
        ion: 'CIV',
        log10_n_cm2: 13.5,
        v_kms: 0,
        b_kms: 10.0,
        tie_z_group: defaultGroup,
        tie_b_group: defaultGroup,
        fixed_z: false,
        fixed_b: false,
        fixed_n: false,
      });
      this.renderComponents();
      this.scheduleEvaluate();
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-vpfit-main-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.vpfitMainTab as MainTabId | undefined;
        if (tab) this.setMainTab(tab);
      });
    });

    this.tabButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = (btn.dataset.vpfitTab as ExportTabId) ?? 'f26';
        if (this.activeMainTab !== 'fit') {
          this.setMainTab('fit');
        }
        this.exportTab = tab;
        syncRovingTablistState(Array.from(this.tabButtons), (b) => b.dataset.vpfitTab === tab);
        this.exportPreEl.setAttribute('aria-labelledby', `vpfit-tab-${tab}`);
        this.renderExportDeck();
      });
    });

    this.el.querySelector('[data-vpfit-copy]')?.addEventListener('click', () => {
      const content = this.getActiveExportContent();
      if (!content) return;
      void copyTextToClipboard(content).then(() => {
        this.opts.onNotify?.('Copied to clipboard', this.getActiveExportFilename());
      });
    });

    this.el.querySelector('[data-vpfit-download]')?.addEventListener('click', () => {
      const content = this.getActiveExportContent();
      if (!content) return;
      const filename = this.getActiveExportFilename();
      const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
      triggerBlobDownload(blob, filename);
      this.opts.onNotify?.('Downloaded export', filename);
    });

    this.unsubscribeStore = store.subscribe(() => {
      if (this.openState && this.lastResult && this.activeMainTab !== 'lab') {
        this.drawPlot();
      }
    });
  }

  private nextComponentId(): string {
    let maxId = this.nextCompSeq - 1;
    for (const c of this.components) {
      const m = /^c(\d+)$/i.exec(c.id.trim());
      if (m) {
        maxId = Math.max(maxId, Number(m[1]));
      }
    }
    const assigned = maxId + 1;
    this.nextCompSeq = assigned + 1;
    return `c${assigned}`;
  }

  private nextTieGroupCode(): string {
    const used = new Set(this.tieGroups.map((g) => g.group_id.toLowerCase()));
    for (let code = 97; code <= 122; code++) {
      const ch = String.fromCharCode(code);
      if (!used.has(ch)) return ch;
    }
    return `g${this.tieGroups.length + 1}`;
  }

  private applyPreset(p: VpfitPresetSpec): void {
    this.presetId = p.id;
    this.zSys = p.z_sys;
    this.resolvingPower = p.resolving_power;
    this.snr = p.snr;
    this.tieGroups = p.tie_groups.map((g) => ({ ...g }));
    this.components = p.components.map((c) => ({ ...c }));
    this.zInputEl.value = String(this.zSys);
    this.rInputEl.value = String(this.resolvingPower);
    this.snrInputEl.value = String(this.snr);
    this.renderTieGroups();
    this.renderComponents();
  }

  isOpen(): boolean {
    return this.openState;
  }

  open(opts?: { preset?: string | null; popout?: boolean }): void {
    this.previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.openState = true;
    this.el.classList.add('open');
    (this.focusTrap ??= new ModalFocusTrap(this.el)).activate();
    this.el.classList.toggle('vpfit-popout', Boolean(opts?.popout));
    this.el.setAttribute('aria-hidden', 'false');
    document.addEventListener('keydown', this.handleKeyDown);
    const dialog = this.el.querySelector<HTMLElement>('.vpfit-dialog') ?? this.el;
    if (!dialog.hasAttribute('tabindex')) dialog.setAttribute('tabindex', '-1');
    const firstFocusable = dialog.querySelector<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
    (firstFocusable ?? dialog).focus();
    uisfx.play('popover-open');

    if (opts?.preset) {
      this.presetId = opts.preset;
    }

    if (!this.bridgeStatus) {
      void this.probeBridgeStatus();
    }

    if (!this.lastResult || (opts?.preset && opts.preset !== this.lastResult.preset)) {
      this.tieGroups = [];
      this.components = [];
      void this.evaluateNow(true);
    } else {
      this.drawPlot();
    }
    this.attachResizeObserver();
    this._bindRovingTablists();
    if (this.activeMainTab === 'lab') {
      this.setMainTab('lab');
    }
  }

  private ensureLabViewMounted(): void {
    const host = this.el.querySelector<HTMLElement>('#vpfit-main-pane-lab');
    if (!host) return;
    if (!this.labView) {
      this.labView = new LabView('vpfit', {
        onNotify: this.opts.onNotify,
        onOpenBuiltin: () => this.setMainTab('fit'),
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

  private setMainTab(tab: MainTabId): void {
    this.activeMainTab = tab;
    const tabs = Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-vpfit-main-tab]'));
    tabs.forEach((b) => b.classList.toggle('active', b.dataset.vpfitMainTab === tab));
    syncRovingTablistState(tabs, (b) => b.dataset.vpfitMainTab === tab);
    const isLab = tab === 'lab';
    this.el.querySelector('.vpfit-body')?.classList.toggle('vpfit-body-lab', isLab);
    this.metricsEl.hidden = isLab;
    const uploadBar = this.el.querySelector<HTMLElement>('[data-vpfit-upload-bar]');
    if (uploadBar) uploadBar.hidden = isLab;
    const pill = this.el.querySelector<HTMLElement>('[data-role="provenance-pill"]');
    if (pill) pill.hidden = isLab;
    const fitPane = this.el.querySelector<HTMLElement>('#vpfit-main-pane-fit');
    const labPane = this.el.querySelector<HTMLElement>('#vpfit-main-pane-lab');
    if (fitPane) fitPane.style.display = isLab ? 'none' : 'flex';
    if (labPane) labPane.hidden = !isLab;
    if (isLab) {
      this.ensureLabViewMounted();
      return;
    }
    if (this.lastResult) {
      this.drawPlot();
    }
  }

  private attachResizeObserver(): void {
    this.detachResizeObserver();
    if (typeof ResizeObserver === 'undefined') return;
    const target = this.canvasEl.parentElement ?? this.canvasEl;
    this.resizeObserver = new ResizeObserver(() => {
      if (this.openState && this.lastResult && this.activeMainTab !== 'lab') {
        this.drawPlot();
      }
    });
    this.resizeObserver.observe(target);
  }

  private detachResizeObserver(): void {
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
  }

  close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    this.detachResizeObserver();
    this.focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    this.disposeLabView();
    if (!this.openState) return;
    this.openState = false;
    document.removeEventListener('keydown', this.handleKeyDown);
    this.fetchSeq += 1;
    this.bridgeSeq += 1;
    this.evalAbort?.abort();
    this.evalAbort = null;
    this.bridgeAbort?.abort();
    this.bridgeAbort = null;
    this.el.classList.remove('open', 'vpfit-popout');
    this.el.setAttribute('aria-hidden', 'true');
    if (this.pendingTimer !== null) {
      window.clearTimeout(this.pendingTimer);
      this.pendingTimer = null;
    }
    if (this.previouslyFocused && document.contains(this.previouslyFocused)) {
      this.previouslyFocused.focus();
    }
    this.previouslyFocused = null;
    if (!opts?.silent) {
      uisfx.play('popover-close');
      this.opts.onClose?.();
    }
  }

  dispose(): void {
    this._unbindRovingTablists();
    this.detachResizeObserver();
    this.focusTrap?.destroy();
    this.disposeLabView();
    this.openState = false;
    document.removeEventListener('keydown', this.handleKeyDown);
    this.fetchSeq += 1;
    this.bridgeSeq += 1;
    this.evalAbort?.abort();
    this.evalAbort = null;
    this.bridgeAbort?.abort();
    this.bridgeAbort = null;
    if (this.pendingTimer !== null) {
      window.clearTimeout(this.pendingTimer);
      this.pendingTimer = null;
    }
    this.unsubscribeStore?.();
    this.unsubscribeStore = null;
    this.el.remove();
  }

  destroy(): void {
    this.dispose();
  }

  private scheduleEvaluate(): void {
    if (this.pendingTimer !== null) {
      window.clearTimeout(this.pendingTimer);
    }
    this.pendingTimer = window.setTimeout(() => {
      this.pendingTimer = null;
      void this.evaluateNow();
    }, 120);
  }

  private async evaluateNow(hydrateFromPreset = false): Promise<void> {
    this.evalAbort?.abort();
    const controller = new AbortController();
    this.evalAbort = controller;
    const seq = ++this.fetchSeq;
    this.errorEl.hidden = true;
    if (!this.lastResult) {
      this.renderColdSkeletons();
    }
    try {
      const payload: Record<string, unknown> = {
        preset: this.presetId,
      };
      if (!hydrateFromPreset) {
        payload.z_sys = this.zSys;
        payload.resolving_power = this.resolvingPower;
        payload.snr = this.snr;
        payload.tie_groups = this.tieGroups;
        payload.components = this.components;
        payload.allow_empty_components = true;
      }
      if (this.observedSpectraUpload && this.observedSpectraUpload.length > 0) {
        payload.observed_spectra = this.observedSpectraUpload;
      }

      const res = await fetch(`${API_BASE}/api/toolkits/vpfit/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      const data = (await res.json()) as VpfitApiResult & { error?: string };
      if (seq !== this.fetchSeq || controller.signal.aborted) return;
      if (!res.ok) {
        this.clearColdSkeletons();
        this.errorEl.textContent = data.error ?? `Evaluation failed (${res.status})`;
        this.errorEl.hidden = false;
        return;
      }

      this.lastResult = data;
      this.clearColdSkeletons();
      this.presets = data.presets ?? this.presets;
      this.renderPresetOptions();

      if (hydrateFromPreset) {
        this.presetId = data.preset;
        this.zSys = data.z_sys;
        this.resolvingPower = data.resolving_power;
        this.snr = data.snr;
        this.zInputEl.value = String(this.zSys);
        this.rInputEl.value = String(this.resolvingPower);
        this.snrInputEl.value = String(this.snr);
        this.tieGroups = data.tie_groups.map((g) => ({ ...g }));
        this.components = data.resolved_components.map((c) => ({
          id: c.id,
          ion: c.ion,
          log10_n_cm2: Number(c.log10_n_cm2.toFixed(3)),
          v_kms: Number(c.v_kms.toFixed(2)),
          b_kms: Number(c.b_total_kms.toFixed(2)),
          tie_z_group: c.tie_z_group,
          tie_b_group: c.tie_b_group,
          fixed_z: c.fixed_z,
          fixed_b: c.fixed_b,
          fixed_n: c.fixed_n,
        }));
      }

      this.renderMetrics();
      this.renderTieGroups();
      this.renderComponents();
      this.renderExportDeck();
      this.drawPlot();
    } catch (err) {
      if (
        seq !== this.fetchSeq ||
        controller.signal.aborted ||
        (err instanceof DOMException && err.name === 'AbortError')
      ) {
        return;
      }
      this.clearColdSkeletons();
      this.errorEl.textContent = err instanceof Error ? err.message : String(err);
      this.errorEl.hidden = false;
    } finally {
      if (this.evalAbort === controller) {
        this.evalAbort = null;
      }
    }
  }

  private renderPresetOptions(): void {
    const html = this.presets
      .map(
        (p) =>
          `<option value="${escapeHtml(p.id)}"${p.id === this.presetId ? ' selected' : ''}>${escapeHtml(p.label)}</option>`,
      )
      .join('');
    if (this.presetSelectEl.innerHTML !== html) {
      this.presetSelectEl.innerHTML = html;
    }
  }

  private currentProvenance() {
    const installed = Boolean(
      this.bridgeStatus?.vpfit.available || this.bridgeStatus?.voigtfit.available || this.cgmEnvReady,
    );
    const pkgLabel = this.bridgeStatus?.vpfit.available && !this.bridgeStatus?.voigtfit.available
      ? 'VPFIT'
      : 'VoigtFit';
    return formatEngineProvenance({
      toolkitName: 'VPFIT / VoigtFit',
      packageLabel: pkgLabel,
      envGroup: 'cgm',
      activeMode: this.activeEngineMode,
      upstreamInstalled: installed,
      upstreamVersion: null,
      upstreamPrefix: 'Real Upstream',
    });
  }

  private syncUploadUi(): void {
    const statusEl = this.el.querySelector<HTMLElement>('[data-vpfit-upload-status]');
    const clearBtn = this.el.querySelector<HTMLButtonElement>('[data-vpfit-clear-upload]');
    if (statusEl) {
      statusEl.textContent = this.uploadedDataset ? this.uploadedDataset.summary : 'No user spectrum loaded';
    }
    if (clearBtn) {
      clearBtn.style.display = this.uploadedDataset ? 'inline-block' : 'none';
    }
  }

  private syncEngineButtons(): void {
    const prov = this.currentProvenance();
    const pill = this.el.querySelector<HTMLElement>('[data-role="provenance-pill"]');
    if (pill) {
      pill.textContent = prov.mode === 'upstream' ? prov.badgeText : 'Analytical Preview';
      pill.dataset.tooltip = prov.tooltip;
    }
    const installBtn = this.el.querySelector<HTMLButtonElement>('[data-vpfit-install-env]');
    const upstreamBtn = this.el.querySelector<HTMLButtonElement>('[data-vpfit-run-upstream]');
    if (installBtn) {
      installBtn.style.display = prov.installVisible ? 'inline-block' : 'none';
      installBtn.textContent = prov.installLabel;
    }
    if (upstreamBtn) {
      upstreamBtn.style.display = prov.upstreamInstalled ? 'inline-block' : 'none';
    }
  }

  private async handleUploadedSpectrum(file: File): Promise<void> {
    this.errorEl.hidden = true;
    try {
      const ds = await parseUploadedToolkitFile(file);
      this.uploadedDataset = ds;
      const tri = extractNumericTriplets(
        ds,
        ['vel', 'velocity', 'vel_kms', 'wave_a', 'wavelength', 'wave', 'lambda'],
        ['flux', 'flux_obs', 'norm_flux', 'normalized_flux', 'value'],
        ['err', 'flux_err', 'error', 'sigma'],
      );
      if (tri && tri.xs.length >= 8) {
        const isWave = tri.xCol.toLowerCase().includes('wav') || tri.xCol.toLowerCase().includes('lam');
        const ionId = this.lastResult?.ion_spectra[0]?.ion ?? this.components[0]?.ion ?? 'HI';
        const lambdaRest = this.lastResult?.ion_spectra[0]?.lambda_rest_a ?? 1215.6701;
        const obsCenter = lambdaRest * (1 + this.zSys);
        const cKms = 299792.458;
        const velKms = isWave
          ? tri.xs.map((w) => cKms * ((w - obsCenter) / Math.max(obsCenter, 1e-6)))
          : tri.xs;
        this.observedSpectraUpload = [
          {
            ion: ionId,
            vel_kms: velKms,
            flux_obs: tri.ys,
            flux_err: tri.errs,
          },
        ];
      }
      this.syncUploadUi();
      this.opts.onNotify?.('Loaded user absorber spectrum', ds.summary);
      if (this.observedSpectraUpload) {
        await this.evaluateNow();
      }
    } catch (err) {
      this.errorEl.textContent = `Upload failed: ${err instanceof Error ? err.message : String(err)}`;
      this.errorEl.hidden = false;
    }
  }

  private async installManagedEnv(): Promise<void> {
    if (this.installBusy) return;
    this.installBusy = true;
    const btn = this.el.querySelector<HTMLButtonElement>('[data-vpfit-install-env]');
    if (btn) btn.disabled = true;
    const statusEl = this.el.querySelector<HTMLElement>('[data-vpfit-upload-status]');
    const res = await triggerToolkitEnvInstall({
      envGroup: 'cgm',
      backendId: 'voigtfit',
      onProgress: (line) => {
        if (statusEl) statusEl.textContent = `Installing cgm env: ${line.slice(0, 72)}`;
      },
    });
    this.installBusy = false;
    if (btn) btn.disabled = false;
    if (res.ok) {
      this.opts.onNotify?.('Installed cgm environment', 'Re-probing VoigtFit...');
      await this.probeBridgeStatus();
      this.syncUploadUi();
    } else {
      this.errorEl.textContent = `Managed env install failed: ${res.error ?? 'Unknown error'}`;
      this.errorEl.hidden = false;
      this.syncUploadUi();
    }
  }

  private async runUpstreamVoigtFit(): Promise<void> {
    if (!this.lastResult || this.lastResult.ion_spectra.length === 0) return;
    const spec = this.lastResult.ion_spectra[0];
    const cKms = 299792.458;
    const obsCenter = spec.lambda_rest_a * (1 + this.zSys);
    const waveA = spec.vel_kms.map((v) => obsCenter * (1 + v / cKms));
    try {
      const resp = await fetch(`${API_BASE}/api/upstream-spec/run-step`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          step: 'voigt_fit',
          wave_a: waveA,
          flux: spec.flux_obs,
          err: spec.flux_err,
          z_abs: this.zSys,
          rest_wave_a: spec.lambda_rest_a,
          n_components: Math.max(1, Math.min(6, this.components.length || 1)),
          fwhm_kms: this.lastResult.lsf_fwhm_kms,
        }),
      });
      const out = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
      if (resp.ok && out.engine_mode === 'upstream') {
        this.upstreamResult = out;
        this.activeEngineMode = 'upstream';
        this.renderMetrics();
        this.opts.onNotify?.('Real Upstream VoigtFit completed', 'Fitted in managed cgm env');
      } else {
        this.activeEngineMode = 'analytical_preview';
        this.renderMetrics();
        this.opts.onNotify?.('Analytical Preview active', String(out.note ?? 'VoigtFit upstream execution unavailable'));
      }
    } catch {
      this.activeEngineMode = 'analytical_preview';
      this.renderMetrics();
    }
  }

  private exportCsv(): void {
    if (!this.lastResult) return;
    const rows: Array<Array<string | number>> = [];
    for (const spec of this.lastResult.ion_spectra) {
      for (let i = 0; i < spec.vel_kms.length; i += 1) {
        rows.push([
          spec.ion,
          spec.lambda_rest_a,
          spec.vel_kms[i],
          spec.flux_obs[i],
          spec.flux_err[i],
          spec.flux_model[i],
          spec.residuals_sigma[i],
        ]);
      }
    }
    exportToolkitCsv(
      `vpfit_${this.presetId}.csv`,
      ['ion', 'lambda_rest_a', 'vel_kms', 'flux_obs', 'flux_err', 'flux_model', 'residual_sigma'],
      rows,
    );
    this.opts.onNotify?.('Exported CSV', `vpfit_${this.presetId}.csv`);
  }

  private exportJson(): void {
    if (!this.lastResult) return;
    const prov = this.currentProvenance();
    exportToolkitJson(
      `vpfit_${this.presetId}.json`,
      {
        toolkit: 'vpfit',
        engine_mode: prov.mode,
        engine_label: prov.badgeText,
        env_group: 'cgm',
        upstream_version: null,
        uploaded_file: this.uploadedDataset?.filename ?? null,
        uploaded_rows: this.uploadedDataset?.rowCount ?? 0,
      },
      {
        preset: this.presetId,
        z_sys: this.zSys,
        resolving_power: this.resolvingPower,
        snr: this.snr,
        tie_groups: this.tieGroups,
        components: this.components,
      },
      {
        analytical_preview: this.lastResult,
        upstream: this.upstreamResult,
      },
    );
    this.opts.onNotify?.('Exported JSON', `vpfit_${this.presetId}.json`);
  }

  private async probeBridgeStatus(): Promise<void> {
    this.bridgeAbort?.abort();
    const controller = new AbortController();
    this.bridgeAbort = controller;
    const seq = ++this.bridgeSeq;
    try {
      const [res, envs] = await Promise.all([
        fetch(`${API_BASE}/api/toolkits/vpfit/bridge`, { signal: controller.signal }),
        fetchEnvs(false, { signal: controller.signal }).catch(() => null),
      ]);
      if (seq !== this.bridgeSeq || controller.signal.aborted || !this.openState) return;
      if (envs) {
        const cgm = envs.groups.find((g) => g.id === 'cgm');
        this.cgmEnvReady = cgm?.state === 'ready';
      }
      if (res.ok) {
        this.bridgeStatus = (await res.json()) as VpfitBridgeStatus;
      }
      this.renderMetrics();
    } catch (err) {
      if (
        seq !== this.bridgeSeq ||
        controller.signal.aborted ||
        (err instanceof DOMException && err.name === 'AbortError')
      ) {
        return;
      }
      // Optional bridge probe; native Rust evaluation remains primary.
    } finally {
      if (this.bridgeAbort === controller) {
        this.bridgeAbort = null;
      }
    }
  }

  private renderMetrics(): void {
    this.syncEngineButtons();
    const r = this.lastResult;
    if (!r) return;
    const prov = this.currentProvenance();
    this.metricsEl.innerHTML = `
      <span class="vpfit-metric">
        <span class="vpfit-metric-label">Engine</span>
        <span class="vpfit-metric-val" data-vpfit-engine-badge data-tooltip="${escapeHtml(prov.tooltip)}">${escapeHtml(prov.badgeText)}</span>
      </span>
      <span class="vpfit-metric">
        <span class="vpfit-metric-label">&chi;<sup>2</sup><sub>&nu;</sub></span>
        <span class="vpfit-metric-val">${r.chi2_red.toFixed(3)}</span>
      </span>
      <span class="vpfit-metric">
        <span class="vpfit-metric-label">&chi;<sup>2</sup> / dof</span>
        <span class="vpfit-metric-val">${r.chi2.toFixed(1)} / ${r.dof}</span>
      </span>
      <span class="vpfit-metric">
        <span class="vpfit-metric-label">RMS</span>
        <span class="vpfit-metric-val">${r.rms_sigma.toFixed(3)}&sigma;</span>
      </span>
      <span class="vpfit-metric">
        <span class="vpfit-metric-label">Free params</span>
        <span class="vpfit-metric-val">${r.n_free_params}</span>
      </span>
      <span class="vpfit-metric">
        <span class="vpfit-metric-label">LSF FWHM</span>
        <span class="vpfit-metric-val">${r.lsf_fwhm_kms.toFixed(1)} km s<sup>&minus;1</sup></span>
      </span>
      <span class="vpfit-metric">
        <span class="vpfit-metric-label">AIC / BIC</span>
        <span class="vpfit-metric-val">${r.aic.toFixed(1)} / ${r.bic.toFixed(1)}</span>
      </span>
    `;
  }

  private renderTieGroups(): void {
    this.tieTbodyEl.innerHTML = '';
    this.tieGroups.forEach((g, idx) => {
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td><strong>${escapeHtml(g.group_id)}</strong></td>
        <td><input class="vpfit-cell-input" type="number" step="1" value="${g.v_kms}" data-g-field="v_kms" aria-label="Tie group ${escapeHtml(g.group_id)} velocity"></td>
        <td><input class="vpfit-cell-input" style="width:82px" type="number" step="1000" min="0" value="${Math.round(g.temp_k)}" data-g-field="temp_k" aria-label="Tie group ${escapeHtml(g.group_id)} temperature"></td>
        <td><input class="vpfit-cell-input" type="number" step="0.5" min="0" value="${g.b_turb_kms}" data-g-field="b_turb_kms" aria-label="Tie group ${escapeHtml(g.group_id)} turbulent b"></td>
        <td><button type="button" class="vpfit-del-btn" data-cursor="pointer" data-g-del aria-label="Remove tie group ${escapeHtml(g.group_id)}">&times;</button></td>
      `;

      tr.querySelectorAll<HTMLInputElement>('[data-g-field]').forEach((inp) => {
        inp.addEventListener('change', () => {
          const field = inp.dataset.gField as 'v_kms' | 'temp_k' | 'b_turb_kms';
          const val = Number(inp.value);
          if (Number.isFinite(val)) {
            const clamped = field === 'v_kms' ? val : Math.max(0, val);
            this.tieGroups[idx][field] = clamped;
            inp.value = String(field === 'temp_k' ? Math.round(clamped) : clamped);
            this.scheduleEvaluate();
          }
        });
      });

      tr.querySelector('[data-g-del]')?.addEventListener('click', () => {
        const removed = this.tieGroups[idx].group_id;
        this.tieGroups.splice(idx, 1);
        for (const c of this.components) {
          if (c.tie_z_group === removed) c.tie_z_group = null;
          if (c.tie_b_group === removed) c.tie_b_group = null;
        }
        this.renderTieGroups();
        this.renderComponents();
        this.scheduleEvaluate();
      });

      this.tieTbodyEl.appendChild(tr);
    });
  }

  private renderComponents(): void {
    this.compTbodyEl.innerHTML = '';
    if (this.components.length === 0) {
      const emptyTr = document.createElement('tr');
      emptyTr.innerHTML = `<td colspan="8" style="color:var(--text-muted);text-align:center;padding:10px 6px;">No components (continuum-only model). Click + Component to add an absorber.</td>`;
      this.compTbodyEl.appendChild(emptyTr);
      return;
    }
    const resolvedList = this.lastResult?.resolved_components ?? [];
    const resolvedById = new Map<string, VpfitResolvedComponent>();
    for (const rc of resolvedList) {
      resolvedById.set(rc.id, rc);
    }

    this.components.forEach((c, idx) => {
      const byIdx =
        resolvedList.length === this.components.length && resolvedList[idx]?.id === c.id
          ? resolvedList[idx]
          : undefined;
      const rc = byIdx ?? resolvedById.get(c.id);
      const shownV = c.tie_z_group && rc ? rc.v_kms : c.v_kms;
      const shownB = c.tie_b_group && rc ? rc.b_total_kms : c.b_kms;

      const ionOptions = SUPPORTED_IONS.map(
        (s) =>
          `<option value="${s.id}"${s.id === c.ion ? ' selected' : ''}>${s.label}</option>`,
      ).join('');

      const tieOptions = (selected: string | null) =>
        `<option value="">Untied</option>` +
        this.tieGroups
          .map(
            (g) =>
              `<option value="${escapeHtml(g.group_id)}"${g.group_id === selected ? ' selected' : ''}>${escapeHtml(g.group_id)}</option>`,
          )
          .join('');

      const bTitle =
        c.tie_b_group && rc
          ? `Tied (${c.tie_b_group}): b_th = ${rc.b_thermal_kms.toFixed(2)}, b_turb = ${rc.b_turb_kms.toFixed(2)} km/s`
          : 'Untied Doppler b';

      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td><select class="vpfit-cell-select" data-cursor="pointer" data-c-ion aria-label="Component ion">${ionOptions}</select></td>
        <td><input class="vpfit-cell-input" type="number" step="0.05" min="8" max="22" value="${c.log10_n_cm2.toFixed(2)}" data-c-n aria-label="Column density"></td>
        <td><input class="vpfit-cell-input" type="number" step="1" value="${shownV.toFixed(1)}" ${c.tie_z_group ? 'disabled' : ''} data-c-v aria-label="Velocity"></td>
        <td><input class="vpfit-cell-input" type="number" step="0.5" min="0.5" value="${shownB.toFixed(2)}" ${c.tie_b_group ? 'disabled' : ''} data-tooltip="${escapeHtml(bTitle)}" data-c-b aria-label="Doppler b"></td>
        <td><select class="vpfit-cell-select" data-cursor="pointer" data-c-tiez aria-label="Tie redshift group">${tieOptions(c.tie_z_group)}</select></td>
        <td><select class="vpfit-cell-select" data-cursor="pointer" data-c-tieb aria-label="Tie Doppler b group">${tieOptions(c.tie_b_group)}</select></td>
        <td>
          <span class="vpfit-fix-group">
            <button type="button" class="vpfit-fix-btn${c.fixed_z ? ' active' : ''}" data-cursor="pointer" data-c-fix="fixed_z" aria-pressed="${c.fixed_z}" data-tooltip="Fix z" aria-label="Fix redshift z">z</button>
            <button type="button" class="vpfit-fix-btn${c.fixed_b ? ' active' : ''}" data-cursor="pointer" data-c-fix="fixed_b" aria-pressed="${c.fixed_b}" data-tooltip="Fix b" aria-label="Fix Doppler b">b</button>
            <button type="button" class="vpfit-fix-btn${c.fixed_n ? ' active' : ''}" data-cursor="pointer" data-c-fix="fixed_n" aria-pressed="${c.fixed_n}" data-tooltip="Fix log N" aria-label="Fix column density log N">N</button>
          </span>
        </td>
        <td><button type="button" class="vpfit-del-btn" data-cursor="pointer" data-c-del aria-label="Delete component">&times;</button></td>
      `;

      tr.querySelector<HTMLSelectElement>('[data-c-ion]')?.addEventListener('change', (e) => {
        this.components[idx].ion = (e.target as HTMLSelectElement).value;
        this.scheduleEvaluate();
      });
      tr.querySelector<HTMLInputElement>('[data-c-n]')?.addEventListener('change', (e) => {
        const val = Number((e.target as HTMLInputElement).value);
        if (Number.isFinite(val)) {
          this.components[idx].log10_n_cm2 = val;
          this.scheduleEvaluate();
        }
      });
      tr.querySelector<HTMLInputElement>('[data-c-v]')?.addEventListener('change', (e) => {
        const val = Number((e.target as HTMLInputElement).value);
        if (Number.isFinite(val)) {
          this.components[idx].v_kms = val;
          this.scheduleEvaluate();
        }
      });
      tr.querySelector<HTMLInputElement>('[data-c-b]')?.addEventListener('change', (e) => {
        const inp = e.target as HTMLInputElement;
        const val = Number(inp.value);
        if (Number.isFinite(val)) {
          const clamped = Math.max(0.5, val);
          this.components[idx].b_kms = clamped;
          inp.value = clamped.toFixed(2);
          this.scheduleEvaluate();
        }
      });
      tr.querySelector<HTMLSelectElement>('[data-c-tiez]')?.addEventListener('change', (e) => {
        const val = (e.target as HTMLSelectElement).value;
        this.components[idx].tie_z_group = val ? val : null;
        this.renderComponents();
        this.scheduleEvaluate();
      });
      tr.querySelector<HTMLSelectElement>('[data-c-tieb]')?.addEventListener('change', (e) => {
        const val = (e.target as HTMLSelectElement).value;
        this.components[idx].tie_b_group = val ? val : null;
        this.renderComponents();
        this.scheduleEvaluate();
      });
      tr.querySelectorAll<HTMLButtonElement>('[data-c-fix]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const key = btn.dataset.cFix as 'fixed_z' | 'fixed_b' | 'fixed_n';
          this.components[idx][key] = !this.components[idx][key];
          btn.classList.toggle('active', this.components[idx][key]);
          btn.setAttribute('aria-pressed', String(this.components[idx][key]));
          this.scheduleEvaluate();
        });
      });
      tr.querySelector('[data-c-del]')?.addEventListener('click', () => {
        this.components.splice(idx, 1);
        this.renderComponents();
        this.scheduleEvaluate();
      });

      this.compTbodyEl.appendChild(tr);
    });
  }

  private getActiveExportContent(): string {
    if (!this.lastResult) return '';
    if (this.exportTab === 'f26') return this.lastResult.vpfit_f26;
    if (this.exportTab === 'voigtfit') return this.lastResult.voigtfit_py;
    return this.lastResult.bibtex;
  }

  private getActiveExportFilename(): string {
    if (this.exportTab === 'f26') return 'vpfit.f26';
    if (this.exportTab === 'voigtfit') return 'run_voigtfit.py';
    return 'vpfit_voigtfit.bib';
  }

  private renderExportDeck(): void {
    this.exportPreEl.textContent = this.getActiveExportContent();
  }

  private drawPlot(): void {
    if (this.activeMainTab === 'lab') return;
    const res = this.lastResult;
    if (!res || res.ion_spectra.length === 0) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = this.canvasEl.getBoundingClientRect();
    const cssW = Math.max(420, Math.round(rect.width || 620));
    const nIons = res.ion_spectra.length;
    const panelH = 112;
    const padTop = 12;
    const padBottom = 34;
    const cssH = padTop + nIons * panelH + padBottom;

    this.canvasEl.style.height = `${cssH}px`;
    this.canvasEl.width = Math.round(cssW * dpr);
    this.canvasEl.height = Math.round(cssH * dpr);

    const ctx = this.canvasEl.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const isLight = document.documentElement.dataset.theme === 'light';
    const bgColor = isLight ? '#f4f4ef' : '#08090d';
    const borderColor = isLight ? 'rgba(17, 19, 24, 0.22)' : 'rgba(255, 255, 255, 0.16)';
    const gridColor = isLight ? 'rgba(17, 19, 24, 0.08)' : 'rgba(255, 255, 255, 0.07)';
    const textPrimary = isLight ? '#111318' : '#f1f3f7';
    const textMuted = isLight ? '#4a505d' : '#9aa2b2';
    const dataColor = isLight ? '#1f2937' : '#d5dbe7';
    const modelColor = isLight ? '#b45309' : '#f5b942';
    const residColor = isLight ? '#0f766e' : '#38bdf8';
    const tickColor = isLight ? '#991b1b' : '#f87171';

    ctx.fillStyle = bgColor;
    ctx.fillRect(0, 0, cssW, cssH);

    const padLeft = 48;
    const padRight = 14;
    const plotW = cssW - padLeft - padRight;

    const firstVel = res.ion_spectra[0].vel_kms;
    const vMin = firstVel[0] ?? -240;
    const vMax = firstVel[firstVel.length - 1] ?? 240;
    const xOf = (v: number) => padLeft + ((v - vMin) / Math.max(vMax - vMin, 1)) * plotW;

    res.ion_spectra.forEach((ionSpec, idx) => {
      const yTop = padTop + idx * panelH;
      const fluxH = 66;
      const residH = 30;
      const residTop = yTop + fluxH + 4;

      const yFlux = (f: number) => yTop + (1.18 - f) / 1.32 * fluxH;
      const yResid = (r: number) => residTop + (4.2 - Math.max(-4.2, Math.min(4.2, r))) / 8.4 * residH;

      // Grid lines
      ctx.strokeStyle = gridColor;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (const fRef of [0.0, 0.5, 1.0]) {
        const y = yFlux(fRef);
        ctx.moveTo(padLeft, y);
        ctx.lineTo(padLeft + plotW, y);
      }
      ctx.moveTo(xOf(0), yTop);
      ctx.lineTo(xOf(0), residTop + residH);
      ctx.stroke();

      // Panel frames
      ctx.strokeStyle = borderColor;
      ctx.strokeRect(padLeft, yTop, plotW, fluxH);
      ctx.strokeRect(padLeft, residTop, plotW, residH);

      // Clip flux panel contents to the flux frame
      ctx.save();
      ctx.beginPath();
      ctx.rect(padLeft, yTop, plotW, fluxH);
      ctx.clip();

      // Observed flux (stepped)
      ctx.strokeStyle = dataColor;
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      const vArr = ionSpec.vel_kms;
      for (let i = 0; i < vArr.length; i++) {
        const xCurr = xOf(vArr[i]);
        const yCurr = yFlux(ionSpec.flux_obs[i]);
        const xPrev = i > 0 ? 0.5 * (xOf(vArr[i - 1]) + xCurr) : xCurr;
        const xNext = i + 1 < vArr.length ? 0.5 * (xCurr + xOf(vArr[i + 1])) : xCurr;
        if (i === 0) {
          ctx.moveTo(xPrev, yCurr);
        } else {
          ctx.lineTo(xPrev, yCurr);
        }
        ctx.lineTo(xNext, yCurr);
      }
      ctx.stroke();

      // Model Voigt curve
      ctx.strokeStyle = modelColor;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ionSpec.vel_kms.forEach((v, i) => {
        const x = xOf(v);
        const y = yFlux(ionSpec.flux_model[i]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();

      // Component tick marks
      ctx.strokeStyle = tickColor;
      ctx.lineWidth = 1.4;
      for (const comp of res.resolved_components) {
        if (comp.ion !== ionSpec.ion) continue;
        const x = xOf(comp.v_kms);
        ctx.beginPath();
        ctx.moveTo(x, yTop + 3);
        ctx.lineTo(x, yTop + 11);
        ctx.stroke();
      }
      ctx.restore();

      // Residual +/- 1 sigma lines
      ctx.strokeStyle = gridColor;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (const sRef of [-1, 0, 1]) {
        const y = yResid(sRef);
        ctx.moveTo(padLeft, y);
        ctx.lineTo(padLeft + plotW, y);
      }
      ctx.stroke();

      // Normalized residuals (clipped to residual panel)
      ctx.save();
      ctx.beginPath();
      ctx.rect(padLeft, residTop, plotW, residH);
      ctx.clip();
      ctx.strokeStyle = residColor;
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ionSpec.vel_kms.forEach((v, i) => {
        const x = xOf(v);
        const y = yResid(ionSpec.residuals_sigma[i]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
      ctx.restore();

      // Ion label + stats
      ctx.font = `600 11px ${UI_SANS}`;
      ctx.fillStyle = textPrimary;
      ctx.textAlign = 'left';
      ctx.fillText(
        `${ionSpec.display_name} ${ionSpec.lambda_rest_a.toFixed(1)} \u00c5`,
        padLeft + 6,
        yTop + 14,
      );

      ctx.font = `10.5px ${UI_MONO}`;
      ctx.fillStyle = textMuted;
      ctx.textAlign = 'right';
      ctx.fillText(
        `Wr=${ionSpec.ew_rest_ma.toFixed(0)} m\u00c5  \u03c7\u00b2/\u03bd=${ionSpec.chi2_red.toFixed(2)}`,
        padLeft + plotW - 6,
        yTop + 14,
      );

      // Y-axis labels
      ctx.font = `9.5px ${UI_MONO}`;
      ctx.fillStyle = textMuted;
      ctx.textAlign = 'right';
      ctx.fillText('1.0', padLeft - 5, yFlux(1.0) + 3);
      ctx.fillText('0.0', padLeft - 5, yFlux(0.0) + 3);
      ctx.fillText('0\u03c3', padLeft - 5, yResid(0) + 3);
    });

    // Shared velocity X-axis ticks
    ctx.font = `10px ${UI_MONO}`;
    ctx.fillStyle = textMuted;
    ctx.textAlign = 'center';
    const axisY = padTop + nIons * panelH + 14;
    const step = vMax - vMin >= 300 ? 100 : 50;
    const startTick = Math.ceil(vMin / step) * step;
    for (let v = startTick; v <= vMax; v += step) {
      const x = xOf(v);
      ctx.fillText(`${v}`, x, axisY);
    }
    ctx.fillStyle = textPrimary;
    ctx.fillText('Velocity (km s\u207b\u00b9)', padLeft + plotW / 2, cssH - 5);
  }
}
