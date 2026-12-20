import { API_BASE } from '../api/client';
import { copyTextToClipboard, downloadTextFile } from '../lib/exportUtils';
import { settingsStore, type IonizationTableId } from '../state/settingsStore';
import { store } from '../state/store';
import { buildToolkitUrl } from '../state/workspaceRouter';
import { prepareHiDpiCanvas } from '../utils/canvasHiDpi';
import { escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';
import { UI_SANS, UI_MONO } from '../utils/typography';

import { getPlotTheme } from '../utils/plotTheme';
import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { LabView } from './LabView';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
import {
  augmentScriptWithUpload,
  createRealDataBridgeBar,
  resolveHonestEngineProvenance,
  type RealDataBridgeBarHandle,
  type ToolkitUploadInspectResult,
} from '../lib/toolkitRealDataBridge';
import { openPopoutWindow } from '../lib/popoutWindow';
export type CloudySedKind = 'fg11' | 'hm12' | 'fg20' | 'agn_power_law' | 'blackbody' | 'cie';

export interface CloudyToolkitParams {
  title: string;
  sed: CloudySedKind;
  redshift: number;
  log_nh: number;
  log_z_sun: number;
  log_t_eval: number;
  log_u: number | null;
  stop_column_density: number;
  stop_temperature_k: number;
  include_cmb: boolean;
  cosmic_rays: boolean;
  grains: boolean;
  blackbody_temp_k: number;
  agn_alpha_ox: number;
  constant_temperature_log: number | null;
  t_grid_points: number;
  prefer_upstream?: boolean;
}

interface CloudyPreset {
  id: string;
  name: string;
  regime: string;
  params: CloudyToolkitParams;
}

interface CloudyIonPoint {
  id: string;
  label: string;
  fraction: number;
  log10_fraction: number;
  log10_column_density: number;
}

interface CloudyIonCurve {
  id: string;
  label: string;
  fractions: number[];
}

interface CloudyCoolingPoint {
  log_t: number;
  lambda_cool: number;
  gamma_heat: number;
  lambda_net: number;
  electron_fraction: number;
}

interface CloudyExternalBridgeStatus {
  available: boolean;
  binary_path: string | null;
  engine_mode: string;
  install_hint: string;
  upstream_executed?: boolean;
  upstream_version?: string | null;
  upstream_note?: string | null;
}

interface CloudyToolkitResponse {
  sed_label: string;
  ionization_model: string;
  redshift: number;
  log_nh: number;
  log_z_sun: number;
  log_t_eval: number;
  log_u_effective: number;
  stop_column_density: number;
  log_t_eq: number | null;
  t_cool_myr: number;
  lambda_net_eval: number;
  electron_fraction_eval: number;
  ions_at_eval: CloudyIonPoint[];
  log_t_grid: number[];
  ion_curves: CloudyIonCurve[];
  cooling_curve: CloudyCoolingPoint[];
  cloudy_in_deck: string;
  run_cloudy_sh: string;
  bibtex: string;
  presets: CloudyPreset[];
  external_bridge?: CloudyExternalBridgeStatus;
  elapsed_ms: number;
}

export const DEFAULT_CLOUDY_PARAMS: CloudyToolkitParams = {
  title: 'HaloSight CGM Photoionization Model',
  sed: 'fg11',
  redshift: 0.2,
  log_nh: -3.0,
  log_z_sun: -0.5,
  log_t_eval: 4.3,
  log_u: null,
  stop_column_density: 19.0,
  stop_temperature_k: 100.0,
  include_cmb: true,
  cosmic_rays: false,
  grains: false,
  blackbody_temp_k: 45_000,
  agn_alpha_ox: -1.4,
  constant_temperature_log: null,
  t_grid_points: 61,
};

export function formatSigned(n: number, digits = 2): string {
  if (!Number.isFinite(n)) return '0.00';
  return n < 0 ? `\u2212${Math.abs(n).toFixed(digits)}` : n.toFixed(digits);
}

export interface CloudyToolkitModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}

const STYLE_ID = 'cloudy-toolkit-modal-styles';

function ensureStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
.cloudy-tk-backdrop {
  position: fixed;
  inset: 0;
  z-index: var(--z-modal, 200);
  display: none;
  align-items: center;
  justify-content: center;
  background: var(--modal-scrim, rgba(6, 7, 10, 0.68));
  padding: 18px;
}
.cloudy-tk-backdrop.open {
  display: flex;
}
.cloudy-tk-backdrop.popout {
  padding: 0;
  background: var(--bg-canvas, #090a0d);
}
.cloudy-tk-card {
  width: min(1320px, 96vw);
  height: min(880px, 94vh);
  display: flex;
  flex-direction: column;
  background: var(--bg-surface-solid, #111216);
  color: var(--text-primary, #f4f5f7);
  border: 1px solid var(--border-strong, rgba(255, 255, 255, 0.18));
  border-radius: 14px;
  box-shadow: var(--shadow-modal, 0 28px 72px rgba(0, 0, 0, 0.8));
  overflow: hidden;
  font-family: var(--font-sans, ${UI_SANS});
}
.cloudy-tk-backdrop.popout .cloudy-tk-card {
  width: 100vw;
  height: var(--vh, 100vh);
  border-radius: 0;
  border: none;
}
.cloudy-tk-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 16px;
  border-bottom: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.09));
  background: var(--bg-chrome, rgba(15, 16, 21, 0.96));
  flex-wrap: wrap;
}
.cloudy-tk-header-left {
  display: flex;
  align-items: center;
  gap: 10px;
}
.cloudy-tk-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border-radius: 7px;
  background: var(--accent-soft, rgba(217, 164, 65, 0.15));
  color: var(--accent-text, #f2cf80);
  border: 1px solid var(--accent-border, rgba(217, 164, 65, 0.46));
}
.cloudy-tk-title {
  margin: 0;
  font-size: 14.5px;
  font-weight: 600;
  letter-spacing: -0.01em;
}
.cloudy-tk-status {
  font-family: var(--font-mono, ${UI_MONO});
  font-size: 11px;
  color: var(--text-muted, #9299a8);
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.12));
}
.cloudy-tk-header-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.cloudy-tk-select,
.cloudy-tk-btn {
  height: 28px;
  padding: 0 10px;
  border-radius: 6px;
  border: 1px solid var(--border-strong, rgba(255, 255, 255, 0.18));
  background: var(--bg-surface-2, rgba(26, 28, 36, 0.94));
  color: var(--text-primary, #f4f5f7);
  font-size: 12px;
  cursor: pointer;
}
.cloudy-tk-btn:hover {
  background: var(--bg-hover, rgba(255, 255, 255, 0.08));
}
.cloudy-tk-btn-primary {
  background: var(--accent-soft, rgba(217, 164, 65, 0.18));
  border-color: var(--accent-border, rgba(217, 164, 65, 0.55));
  color: var(--accent-text, #f2cf80);
  font-weight: 600;
}
.cloudy-tk-close {
  width: 28px;
  height: 28px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 6px;
  border: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.12));
  background: transparent;
  color: var(--text-secondary, #c0c6d2);
  cursor: pointer;
  font-size: 15px;
}
.cloudy-tk-close:hover {
  background: var(--bg-hover, rgba(255, 255, 255, 0.08));
  color: var(--text-primary, #f4f5f7);
}
.cloudy-tk-btn:focus-visible,
.cloudy-tk-select:focus-visible,
.cloudy-tk-close:focus-visible,
.cloudy-tk-range:focus-visible,
.cloudy-tk-check input:focus-visible,
.cloudy-tk-pre:focus-visible,
.cloudy-tk-table-scroll:focus-visible {
  outline: 2px solid var(--accent-border, #e2b56b);
  outline-offset: 2px;
}
.cloudy-tk-engine-badge {
  font-family: var(--font-mono, ${UI_MONO});
  font-size: 11px;
  color: var(--accent-text, #f2cf80);
  background: var(--accent-soft, rgba(217, 164, 65, 0.14));
  border: 1px solid var(--accent-border, rgba(217, 164, 65, 0.42));
  padding: 2px 8px;
  border-radius: 999px;
}
.cloudy-tk-body {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 280px 1fr;
  overflow: hidden;
}
.cloudy-tk-body.cloudy-tk-body-lab {
  grid-template-columns: 1fr;
}
.cloudy-tk-body.cloudy-tk-body-lab .cloudy-tk-sidebar,
.cloudy-tk-body.cloudy-tk-body-lab .cloudy-tk-kpis {
  display: none;
}
.cloudy-tk-tabs {
  display: flex;
  gap: 6px;
  border-bottom: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.09));
  padding-bottom: 6px;
}
.cloudy-tk-tab {
  min-height: 24px;
  min-width: 24px;
  padding: 4px 10px;
  border-radius: 6px;
  border: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.14));
  background: var(--bg-surface-2, rgba(26, 28, 36, 0.65));
  color: var(--text-secondary, #c0c6d2);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}
.cloudy-tk-tab.active {
  background: var(--accent-soft, rgba(217, 164, 65, 0.16));
  border-color: var(--accent-border, rgba(217, 164, 65, 0.48));
  color: var(--accent-text, #f2cf80);
  font-weight: 600;
}
.cloudy-tk-panel-wrap {
  display: flex;
  flex-direction: column;
  gap: 10px;
  flex: 1;
  min-height: 0;
}
@media (max-width: 900px) {
  .cloudy-tk-body {
    grid-template-columns: 1fr;
    overflow-y: auto;
  }
}
.cloudy-tk-sidebar {
  border-right: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.09));
  padding: 12px 14px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 10px;
  background: var(--bg-surface, rgba(14, 15, 20, 0.94));
}
.cloudy-tk-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.cloudy-tk-field-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  color: var(--text-secondary, #c0c6d2);
}
.cloudy-tk-val {
  font-family: var(--font-mono, ${UI_MONO});
  font-size: 11.5px;
  color: var(--text-primary, #f4f5f7);
}
.cloudy-tk-range {
  width: 100%;
  accent-color: var(--gold, #dca843);
}
.cloudy-tk-toggles {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px;
  padding-top: 4px;
  border-top: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.09));
}
.cloudy-tk-check {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 24px;
  font-size: 12px;
  color: var(--text-secondary, #c0c6d2);
  cursor: pointer;
}
.cloudy-tk-main {
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 14px;
  overflow-y: auto;
}
.cloudy-tk-kpis {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 8px;
}
@media (max-width: 960px) {
  .cloudy-tk-kpis {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
.cloudy-tk-kpi {
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.1));
  background: var(--bg-surface-2, rgba(26, 28, 36, 0.65));
}
.cloudy-tk-kpi-label {
  font-size: 11px;
  color: var(--text-muted, #9299a8);
}
.cloudy-tk-kpi-value {
  font-family: var(--font-mono, ${UI_MONO});
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-primary, #f4f5f7);
  margin-top: 2px;
}
.cloudy-tk-plots {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
  min-height: 290px;
}
@media (max-width: 1000px) {
  .cloudy-tk-plots {
    grid-template-columns: 1fr;
  }
}
.cloudy-tk-plot-box {
  display: flex;
  flex-direction: column;
  border-radius: 10px;
  border: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.1));
  background: var(--bg-surface-2, rgba(26, 28, 36, 0.45));
  overflow: hidden;
}
.cloudy-tk-plot-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 10px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary, #c0c6d2);
  border-bottom: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.08));
}
.cloudy-tk-canvas {
  width: 100%;
  height: 270px;
  display: block;
}
.cloudy-tk-bottom {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
  min-height: 210px;
}
@media (max-width: 1000px) {
  .cloudy-tk-bottom {
    grid-template-columns: 1fr;
  }
}
.cloudy-tk-panel {
  display: flex;
  flex-direction: column;
  border-radius: 10px;
  border: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.1));
  background: var(--bg-surface-2, rgba(26, 28, 36, 0.45));
  overflow: hidden;
}
.cloudy-tk-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 11.5px;
  font-family: var(--font-mono, ${UI_MONO});
}
.cloudy-tk-table th,
.cloudy-tk-table td {
  padding: 4px 8px;
  text-align: right;
  border-bottom: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.06));
}
.cloudy-tk-table th:first-child,
.cloudy-tk-table td:first-child {
  text-align: left;
}
.cloudy-tk-table th {
  color: var(--text-muted, #9299a8);
  font-weight: 600;
}
.cloudy-tk-pre {
  margin: 0;
  padding: 10px 12px;
  font-family: var(--font-mono, ${UI_MONO});
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--text-primary, #f4f5f7);
  overflow: auto;
  flex: 1;
  max-height: 230px;
  white-space: pre;
}
`;
  document.head.appendChild(style);
}

function prepCanvas(
  canvas: HTMLCanvasElement,
): { ctx: CanvasRenderingContext2D; w: number; h: number } | null {
  return prepareHiDpiCanvas(canvas, { minSize: 12 });
}

function downloadText(filename: string, content: string, mime = 'text/plain;charset=utf-8'): void {
  downloadTextFile(content, filename, mime);
}

export class CloudyToolkitModal {
  readonly el: HTMLElement;
  private focusTrap: ModalFocusTrap | null = null;
  private openFlag = false;
  private popoutFlag = false;
  private previousFocus: HTMLElement | null = null;
  private params: CloudyToolkitParams = { ...DEFAULT_CLOUDY_PARAMS };
  private preUploadParams: CloudyToolkitParams | null = null;
  private unsubStore: (() => void) | null = null;
  private unsubSettings: (() => void) | null = null;
  private useCustomU = false;
  private data: CloudyToolkitResponse | null = null;
  private hasRenderedResults = false;
  private fetchTimer: number | null = null;
  private reqSeq = 0;
  private abortCtrl: AbortController | null = null;

  private ionCanvas!: HTMLCanvasElement;
  private coolCanvas!: HTMLCanvasElement;
  private statusEl!: HTMLElement;
  private engineBadgeEl!: HTMLElement;
  private kpiEl!: HTMLElement;
  private ionTableBody!: HTMLElement;
  private deckPre!: HTMLElement;
  private presetSelect!: HTMLSelectElement;
  private runUpstreamBtn: HTMLButtonElement | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private realBridge: RealDataBridgeBarHandle | null = null;
  private activeTab: 'model' | 'lab' = 'model';
  private labView: LabView | null = null;
  private unbindTablist: (() => void) | null = null;

  constructor(private opts: CloudyToolkitModalOptions = {}) {
    ensureStyles();
    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop cloudy-tk-backdrop';
    this.el.setAttribute('aria-hidden', 'true');
    this.render();
    this.applyIonizationTableDefault(settingsStore.get().ionizationTable);
    this.bindEvents();

    this.unsubStore = store.subscribe((_state, changed) => {
      if (this.openFlag && changed.has('theme') && this.activeTab !== 'lab') {
        this.drawAllPlots();
      }
    });
    this.unsubSettings = settingsStore.subscribe((settings, changed) => {
      if (changed.has('ionizationTable')) {
        this.applyIonizationTableDefault(settings.ionizationTable);
        if (this.openFlag) {
          void this.runModel();
        }
      }
    });
  }

  private applyIonizationTableDefault(table: IonizationTableId): void {
    const nextSed: CloudySedKind =
      table === 'cie' ? 'cie' : table === 'fg20' ? 'fg20' : 'fg11';
    const includeCmb = table !== 'cie';
    this.params.sed = nextSed;
    this.params.include_cmb = includeCmb;
    this.params.constant_temperature_log =
      table === 'cie' ? this.params.log_t_eval : null;
    const sedEl = this.el.querySelector<HTMLSelectElement>('[data-ctrl="sed"]');
    if (sedEl) sedEl.value = nextSed;
    const cmbEl = this.el.querySelector<HTMLInputElement>('[data-ctrl="include_cmb"]');
    if (cmbEl) cmbEl.checked = includeCmb;
  }

  isOpen(): boolean {
    return this.openFlag;
  }

  open(options?: { popout?: boolean; presetId?: string }): void {
    if (options?.popout) {
      this.popoutFlag = true;
      this.el.classList.add('popout');
    }
    if (this.openFlag) return;
    this.previousFocus =
      typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    this.openFlag = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    (this.focusTrap ??= new ModalFocusTrap(this.el, {
      onEscape: () => {
        if (!this.popoutFlag) this.close();
      },
    })).activate();
    uisfx.play('popover-open');
    this.attachResizeObserver();
    this._bindTablist();
    this.el.querySelector<HTMLElement>('[data-slot="preset"]')?.focus();
    void this.realBridge?.refreshEnvStatus();
    void this.runModel(options?.presetId);
    if (this.activeTab === 'lab') {
      this.setActiveTab('lab');
    }
  }

  close(opts?: { silent?: boolean }): void {
    this.unbindTablist?.();
    this.unbindTablist = null;
    this.disposeLabView();
    if (!this.openFlag) return;
    this.openFlag = false;
    if (this.fetchTimer !== null) {
      window.clearTimeout(this.fetchTimer);
      this.fetchTimer = null;
    }
    this.reqSeq++;
    this.abortCtrl?.abort();
    this.abortCtrl = null;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    this.focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    const opener = this.previousFocus;
    this.previousFocus = null;
    if (
      !opts?.silent &&
      opener &&
      opener.isConnected &&
      typeof document !== 'undefined' &&
      opener !== document.body &&
      document.activeElement !== opener
    ) {
      opener.focus();
    }
    if (!opts?.silent) uisfx.play('popover-close');
    this.detachResizeObserver();
    this.opts.onClose?.();
  }

  private render(): void {
    this.el.innerHTML = `
      <div class="cloudy-tk-card" role="dialog" aria-modal="true" aria-label="CLOUDY Photoionization and Cooling">
        <div class="cloudy-tk-header">
          <div class="cloudy-tk-header-left">
            <span class="cloudy-tk-icon">${iconSvg('scatter', 14)}</span>
            <h2 class="cloudy-tk-title">CLOUDY Photoionization &amp; Cooling</h2>
            <span class="cloudy-tk-engine-badge" data-slot="engine">Analytical Preview</span>
            <span class="cloudy-tk-status" data-slot="status" role="status" aria-live="polite">Ready</span>
          </div>
          <div class="cloudy-tk-header-controls">
            <select class="cloudy-tk-select" data-slot="preset" data-cursor="pointer" aria-label="Model Preset">
              <option value="cgm_cool_cloud">Cool CGM Absorber (FG11)</option>
              <option value="cgm_warm_hot">Warm-Hot O VI Halo (FG20)</option>
              <option value="agn_nlr">AGN Narrow-Line Cloud</option>
              <option value="hii_starburst">Starburst H II Region</option>
              <option value="high_z_dla">High-z Lyman Limit / DLA</option>
            </select>
            <button type="button" class="cloudy-tk-btn cloudy-tk-btn-primary" data-action="run-upstream" data-cursor="pointer" style="display:none" data-tooltip="Run the detected local CLOUDY binary on halosight_cloudy.in">Run Local CLOUDY</button>
            <button type="button" class="cloudy-tk-btn cloudy-tk-btn-primary" data-action="export-in" data-cursor="pointer">Export .in</button>
            <button type="button" class="cloudy-tk-btn" data-action="export-sh" data-cursor="pointer">run_cloudy.sh</button>
            <button type="button" class="cloudy-tk-btn" data-action="export-bib" data-cursor="pointer">BibTeX</button>
            <button type="button" class="cloudy-tk-btn" data-action="popout" data-cursor="pointer" data-tooltip="Open full-window toolkit">Pop-out</button>
            <button type="button" class="cloudy-tk-close" data-action="close" data-cursor="pointer" aria-label="Close">&times;</button>
          </div>
        </div>

        <div class="cloudy-tk-body">
          <aside class="cloudy-tk-sidebar">
            <div class="cloudy-tk-field">
              <div class="cloudy-tk-field-row">
                <label for="cloudy-sed">Incident SED</label>
              </div>
              <select id="cloudy-sed" class="cloudy-tk-select" data-ctrl="sed" data-cursor="pointer">
                <option value="fg11">FG11 UVB (Faucher-Gigu&egrave;re et al. 2009/2011)</option>
                <option value="fg20">FG20 UVB (Faucher-Gigu&egrave;re 2020)</option>
                <option value="hm12">HM12 UVB (Haardt &amp; Madau 2012, deck)</option>
                <option value="agn_power_law">AGN Power-Law Continuum</option>
                <option value="blackbody">Stellar Blackbody</option>
                <option value="cie">CIE (Collisional Ionization Equilibrium)</option>
              </select>
            </div>

            <div class="cloudy-tk-field" data-cond="blackbody" style="display:none">
              <div class="cloudy-tk-field-row">
                <label for="cloudy-bb"><i>T</i><sub>BB</sub> (K)</label>
                <span class="cloudy-tk-val" data-val="blackbody_temp_k">45000 K</span>
              </div>
              <input id="cloudy-bb" class="cloudy-tk-range" type="range" min="10000" max="150000" step="1000" value="45000" data-ctrl="blackbody_temp_k" data-cursor="pointer" />
            </div>

            <div class="cloudy-tk-field" data-cond="agn_power_law" style="display:none">
              <div class="cloudy-tk-field-row">
                <label for="cloudy-aox">&alpha;<sub>ox</sub></label>
                <span class="cloudy-tk-val" data-val="agn_alpha_ox">&minus;1.40</span>
              </div>
              <input id="cloudy-aox" class="cloudy-tk-range" type="range" min="-2.0" max="-0.9" step="0.05" value="-1.4" data-ctrl="agn_alpha_ox" data-cursor="pointer" />
            </div>

            <div class="cloudy-tk-field">
              <div class="cloudy-tk-field-row">
                <label for="cloudy-nh">log<sub>10</sub>(<i>n</i><sub>H</sub> / cm<sup>&minus;3</sup>) (hden)</label>
                <span class="cloudy-tk-val" data-val="log_nh">&minus;3.00</span>
              </div>
              <input id="cloudy-nh" class="cloudy-tk-range" type="range" min="-6.0" max="4.0" step="0.1" value="-3.0" data-ctrl="log_nh" data-cursor="pointer" />
            </div>

            <div class="cloudy-tk-field">
              <div class="cloudy-tk-field-row">
                <label for="cloudy-z">log<sub>10</sub>(<i>Z</i> / Z<sub>&#9737;</sub>) (metals)</label>
                <span class="cloudy-tk-val" data-val="log_z_sun">&minus;0.50</span>
              </div>
              <input id="cloudy-z" class="cloudy-tk-range" type="range" min="-3.0" max="1.0" step="0.1" value="-0.5" data-ctrl="log_z_sun" data-cursor="pointer" />
            </div>

            <div class="cloudy-tk-field">
              <div class="cloudy-tk-field-row">
                <label for="cloudy-t">Eval log<sub>10</sub>(<i>T</i> / K)</label>
                <span class="cloudy-tk-val" data-val="log_t_eval">4.30</span>
              </div>
              <input id="cloudy-t" class="cloudy-tk-range" type="range" min="3.5" max="8.5" step="0.05" value="4.3" data-ctrl="log_t_eval" data-cursor="pointer" />
            </div>

            <div class="cloudy-tk-field">
              <div class="cloudy-tk-field-row">
                <label for="cloudy-red">Redshift <i>z</i></label>
                <span class="cloudy-tk-val" data-val="redshift">0.20</span>
              </div>
              <input id="cloudy-red" class="cloudy-tk-range" type="range" min="0.0" max="5.0" step="0.05" value="0.2" data-ctrl="redshift" data-cursor="pointer" />
            </div>

            <div class="cloudy-tk-field">
              <div class="cloudy-tk-field-row">
                <label for="cloudy-stop">Stop log<sub>10</sub>(<i>N</i><sub>H</sub> / cm<sup>&minus;2</sup>)</label>
                <span class="cloudy-tk-val" data-val="stop_column_density">19.00</span>
              </div>
              <input id="cloudy-stop" class="cloudy-tk-range" type="range" min="15.0" max="23.0" step="0.1" value="19.0" data-ctrl="stop_column_density" data-cursor="pointer" />
            </div>

            <div class="cloudy-tk-field">
              <div class="cloudy-tk-field-row">
                <label class="cloudy-tk-check" data-cursor="pointer">
                  <input type="checkbox" data-ctrl="use_custom_u" data-cursor="pointer" />
                  <span>Override log<sub>10</sub> <i>U</i></span>
                </label>
                <span class="cloudy-tk-val" data-val="log_u">Auto</span>
              </div>
              <input id="cloudy-log-u" class="cloudy-tk-range" type="range" min="-5.5" max="1.5" step="0.1" value="-2.0" data-ctrl="log_u" data-cursor="pointer" aria-label="Override ionization parameter log10 U" disabled />
            </div>

            <div class="cloudy-tk-toggles">
              <label class="cloudy-tk-check" data-cursor="pointer">
                <input type="checkbox" checked data-ctrl="include_cmb" data-cursor="pointer" />
                <span>CMB <i>z</i></span>
              </label>
              <label class="cloudy-tk-check" data-cursor="pointer">
                <input type="checkbox" data-ctrl="cosmic_rays" data-cursor="pointer" />
                <span>Cosmic Rays</span>
              </label>
              <label class="cloudy-tk-check" data-cursor="pointer">
                <input type="checkbox" data-ctrl="grains" data-cursor="pointer" />
                <span>ISM Grains</span>
              </label>
            </div>
          </aside>

          <section class="cloudy-tk-main">
            <div class="cloudy-tk-kpis" data-slot="kpis"></div>

            <div class="cloudy-tk-tabs" role="tablist" aria-label="CLOUDY views">
              <button type="button" id="cloudy-tab-model" class="cloudy-tk-tab active" role="tab" tabindex="0" aria-selected="true" aria-controls="cloudy-panel-model" data-tab="model" data-cursor="pointer">Ionization &amp; Cooling</button>
              <button type="button" id="cloudy-tab-lab" class="cloudy-tk-tab" role="tab" tabindex="-1" aria-selected="false" aria-controls="cloudy-panel-lab" data-tab="lab" data-cursor="pointer" data-tooltip="Runs Cloudy itself on your input deck or parameters">Your data</button>
            </div>

            <div id="cloudy-panel-model" class="cloudy-tk-panel-wrap" role="tabpanel" aria-labelledby="cloudy-tab-model">
            <div class="cloudy-tk-plots">
              <div class="cloudy-tk-plot-box">
                <div class="cloudy-tk-plot-head">
                  <span>Ionization Fractions vs. log<sub>10</sub>(<i>T</i> / K)</span>
                  <span style="font-weight:400;opacity:0.75">10 CGM/ISM Ions</span>
                </div>
                <canvas role="img" class="cloudy-tk-canvas" data-canvas="ions" data-cursor="crosshair" aria-label="Cloudy ions plot"></canvas>
              </div>
              <div class="cloudy-tk-plot-box">
                <div class="cloudy-tk-plot-head">
                  <span>Cooling &amp; Heating &Lambda;(<i>T</i>, <i>n</i><sub>H</sub>, <i>Z</i>, <i>U</i>)</span>
                  <span style="font-weight:400;opacity:0.75">erg cm<sup>3</sup> s<sup>&minus;1</sup></span>
                </div>
                <canvas role="img" class="cloudy-tk-canvas" data-canvas="cooling" data-cursor="crosshair" aria-label="Cloudy cooling plot"></canvas>
              </div>
            </div>

            <div class="cloudy-tk-bottom">
              <div class="cloudy-tk-panel">
                <div class="cloudy-tk-plot-head">
                  <span>Ionization State at Eval <i>T</i></span>
                </div>
                <div class="cloudy-tk-table-scroll" style="overflow:auto;flex:1" tabindex="0" aria-label="Ionization state table">
                  <table class="cloudy-tk-table">
                    <thead>
                      <tr>
                        <th>Ion</th>
                        <th><i>f</i><sub>ion</sub></th>
                        <th>log<sub>10</sub> <i>f</i></th>
                        <th>log<sub>10</sub>(<i>N</i> / cm<sup>&minus;2</sup>)</th>
                      </tr>
                    </thead>
                    <tbody data-slot="ion-table"></tbody>
                  </table>
                </div>
              </div>

              <div class="cloudy-tk-panel">
                <div class="cloudy-tk-plot-head">
                  <span>halosight_cloudy.in</span>
                  <button type="button" class="cloudy-tk-btn" data-action="copy-in" data-cursor="pointer" style="height:24px;font-size:11px">Copy</button>
                </div>
                <pre class="cloudy-tk-pre" data-slot="deck" tabindex="0" aria-label="Generated halosight_cloudy.in deck"></pre>
              </div>
            </div>
            </div>

            <div id="cloudy-panel-lab" role="tabpanel" aria-labelledby="cloudy-tab-lab" hidden></div>
          </section>
        </div>
      </div>
    `;

    this.ionCanvas = this.el.querySelector<HTMLCanvasElement>('[data-canvas="ions"]')!;
    this.coolCanvas = this.el.querySelector<HTMLCanvasElement>('[data-canvas="cooling"]')!;
    this.statusEl = this.el.querySelector<HTMLElement>('[data-slot="status"]')!;
    this.engineBadgeEl = this.el.querySelector<HTMLElement>('[data-slot="engine"]')!;
    this.kpiEl = this.el.querySelector<HTMLElement>('[data-slot="kpis"]')!;
    this.ionTableBody = this.el.querySelector<HTMLElement>('[data-slot="ion-table"]')!;
    this.deckPre = this.el.querySelector<HTMLElement>('[data-slot="deck"]')!;
    this.presetSelect = this.el.querySelector<HTMLSelectElement>('[data-slot="preset"]')!;
    this.runUpstreamBtn = this.el.querySelector<HTMLButtonElement>('[data-action="run-upstream"]');
    this.renderColdSkeletons();

    const card = this.el.querySelector<HTMLElement>('.cloudy-tk-card');
    const bodyEl = this.el.querySelector<HTMLElement>('.cloudy-tk-body');
    if (card && bodyEl) {
      this.realBridge?.destroy();
      this.realBridge = createRealDataBridgeBar({
        toolkit: 'cloudy',
        toolkitName: 'CLOUDY Photoionization & Cooling',
        upstreamLabel: 'CLOUDY c23/c25',
        envGroup: null,
        externalInstallHint: 'Install CLOUDY binary: mamba install -c conda-forge cloudy',
        onUploadInspected: (res: ToolkitUploadInspectResult) => {
          this.applyUploadedCloudyParams(res);
        },
        onUploadCleared: () => {
          if (this.preUploadParams) {
            const restored = this.preUploadParams;
            this.preUploadParams = null;
            this.applyParams(restored);
            this.scheduleRun();
          }
        },
        onEnvReady: () => {
          if (this.openFlag) void this.runModel();
        },
        onExportHandoff: () => {
          if (!this.data) return null;
          return {
            toolkit: 'cloudy',
            toolkitName: 'CLOUDY Photoionization & Cooling',
            provenance: this.realBridge!.getProvenance(),
            envGroup: null,
            params: { ...this.params },
            upload: this.realBridge!.getUpload(),
            scriptFilename: 'run_cloudy.sh',
            scriptContent: augmentScriptWithUpload(
              this.data.run_cloudy_sh,
              this.realBridge!.getUpload(),
              'shell',
            ),
            bibtex: this.data.bibtex,
          };
        },
        onNotify: (title, subtitle) => this.opts.onNotify?.(title, subtitle),
      });
      card.insertBefore(this.realBridge.element, bodyEl);
    }
  }

  private applyUploadedCloudyParams(res: ToolkitUploadInspectResult): void {
    const dp = res.detected_params;
    const next: CloudyToolkitParams = { ...this.params };
    let changed = false;
    if (typeof dp.log_nh === 'number' && Number.isFinite(dp.log_nh)) {
      next.log_nh = Math.max(-6, Math.min(4, dp.log_nh));
      changed = true;
    }
    if (typeof dp.log_z_sun === 'number' && Number.isFinite(dp.log_z_sun)) {
      next.log_z_sun = Math.max(-4, Math.min(1, dp.log_z_sun));
      changed = true;
    }
    if (typeof dp.redshift === 'number' && Number.isFinite(dp.redshift)) {
      next.redshift = Math.max(0, Math.min(6, dp.redshift));
      changed = true;
    }
    if (typeof dp.log_u === 'number' && Number.isFinite(dp.log_u)) {
      next.log_u = Math.max(-5.5, Math.min(1.5, dp.log_u));
      changed = true;
    }
    if (typeof dp.stop_column_density === 'number' && Number.isFinite(dp.stop_column_density)) {
      next.stop_column_density = Math.max(14, Math.min(24, dp.stop_column_density));
      changed = true;
    }
    if (typeof dp.stop_temperature_k === 'number' && Number.isFinite(dp.stop_temperature_k)) {
      next.stop_temperature_k = Math.max(10, Math.min(1e5, dp.stop_temperature_k));
      changed = true;
    }
    if (typeof dp.blackbody_temp_k === 'number' && Number.isFinite(dp.blackbody_temp_k)) {
      next.blackbody_temp_k = Math.max(5_000, Math.min(500_000, dp.blackbody_temp_k));
      changed = true;
    }
    if (typeof dp.agn_alpha_ox === 'number' && Number.isFinite(dp.agn_alpha_ox)) {
      next.agn_alpha_ox = Math.max(-2.2, Math.min(-0.8, dp.agn_alpha_ox));
      changed = true;
    }
    if (typeof dp.log_t_eval === 'number' && Number.isFinite(dp.log_t_eval)) {
      next.log_t_eval = Math.max(3.5, Math.min(8.5, dp.log_t_eval));
      changed = true;
    }
    if (
      typeof dp.constant_temperature_log === 'number' &&
      Number.isFinite(dp.constant_temperature_log)
    ) {
      next.constant_temperature_log = Math.max(3.5, Math.min(8.5, dp.constant_temperature_log));
      changed = true;
    }
    if (
      typeof dp.sed === 'string' &&
      (['fg11', 'hm12', 'fg20', 'agn_power_law', 'blackbody', 'cie'] as const).includes(
        dp.sed as CloudySedKind,
      )
    ) {
      next.sed = dp.sed as CloudySedKind;
      changed = true;
    }
    if (typeof dp.include_cmb === 'boolean') {
      next.include_cmb = dp.include_cmb;
      changed = true;
    }
    if (typeof dp.cosmic_rays === 'boolean') {
      next.cosmic_rays = dp.cosmic_rays;
      changed = true;
    }
    if (typeof dp.grains === 'boolean') {
      next.grains = dp.grains;
      changed = true;
    }
    if (changed) {
      if (!this.preUploadParams) {
        this.preUploadParams = { ...this.params };
      }
      this.applyParams(next);
      this.scheduleRun();
    }
  }

  private bindEvents(): void {
    this.el.addEventListener('click', (e) => {
      if (e.target === this.el && !this.popoutFlag) {
        this.close();
      }
    });

    this.el.querySelector('[data-action="close"]')?.addEventListener('click', () => this.close());
    this.el.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.tab as 'model' | 'lab' | undefined;
        if (next) this.setActiveTab(next);
      });
    });
    this.runUpstreamBtn?.addEventListener('click', () => {
      if (this.openFlag) void this.runModel(undefined, true);
    });

    this.el.querySelector('[data-action="popout"]')?.addEventListener('click', () => {
      const url = new URL(buildToolkitUrl('cloudy'));
      url.searchParams.delete('workflow');
      url.searchParams.delete('step');
      url.searchParams.delete('lab');
      const win = openPopoutWindow(url.toString());
      if (win) {
        try {
          win.opener = null;
        } catch {
          // ignore restricted opener setter errors
        }
      }
    });

    this.el.querySelector('[data-action="export-in"]')?.addEventListener('click', () => {
      if (!this.data) return;
      downloadText('halosight_cloudy.in', this.data.cloudy_in_deck);
      this.opts.onNotify?.('Exported halosight_cloudy.in');
    });

    this.el.querySelector('[data-action="copy-in"]')?.addEventListener('click', () => {
      if (!this.data) return;
      void copyTextToClipboard(this.data.cloudy_in_deck).then((ok) => {
        this.opts.onNotify?.(
          ok ? 'Copied halosight_cloudy.in to clipboard' : 'Copy unavailable',
        );
      });
    });

    this.el.querySelector('[data-action="export-sh"]')?.addEventListener('click', () => {
      if (!this.data) return;
      const script = augmentScriptWithUpload(
        this.data.run_cloudy_sh,
        this.realBridge?.getUpload() ?? null,
        'shell',
      );
      downloadText('run_cloudy.sh', script);
      this.opts.onNotify?.('Exported run_cloudy.sh');
    });

    this.el.querySelector('[data-action="export-bib"]')?.addEventListener('click', () => {
      if (!this.data) return;
      downloadText('cloudy_c23.bib', this.data.bibtex);
      this.opts.onNotify?.('Exported CLOUDY BibTeX');
    });

    this.presetSelect.addEventListener('change', () => {
      const id = this.presetSelect.value;
      const found = this.data?.presets.find((p) => p.id === id);
      if (found) {
        this.applyParams(found.params);
        this.scheduleRun();
      }
    });

    this.el.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-ctrl]').forEach((input) => {
      input.addEventListener('input', () => {
        this.readControlsFromDom();
        this.syncControlLabels();
        this.scheduleRun();
      });
      input.addEventListener('change', () => {
        this.readControlsFromDom();
        this.syncControlLabels();
        this.scheduleRun();
      });
    });
  }

  private applyParams(p: CloudyToolkitParams): void {
    this.params = { ...p };
    this.useCustomU = p.log_u !== null;

    const setVal = (ctrl: string, val: string) => {
      const el = this.el.querySelector<HTMLInputElement | HTMLSelectElement>(`[data-ctrl="${ctrl}"]`);
      if (el) el.value = val;
    };
    const setCheck = (ctrl: string, checked: boolean) => {
      const el = this.el.querySelector<HTMLInputElement>(`[data-ctrl="${ctrl}"]`);
      if (el) el.checked = checked;
    };

    setVal('sed', p.sed);
    setVal('blackbody_temp_k', String(p.blackbody_temp_k));
    setVal('agn_alpha_ox', String(p.agn_alpha_ox));
    setVal('log_nh', String(p.log_nh));
    setVal('log_z_sun', String(p.log_z_sun));
    setVal('log_t_eval', String(p.log_t_eval));
    setVal('redshift', String(p.redshift));
    setVal('stop_column_density', String(p.stop_column_density));
    setCheck('use_custom_u', this.useCustomU);
    if (p.log_u !== null) setVal('log_u', String(p.log_u));
    setCheck('include_cmb', p.include_cmb);
    setCheck('cosmic_rays', p.cosmic_rays);
    setCheck('grains', p.grains);

    this.syncControlLabels();
  }

  private readControlsFromDom(): void {
    const num = (ctrl: string, fallback: number): number => {
      const el = this.el.querySelector<HTMLInputElement>(`[data-ctrl="${ctrl}"]`);
      const v = el ? Number(el.value) : NaN;
      return Number.isFinite(v) ? v : fallback;
    };
    const chk = (ctrl: string): boolean => {
      const el = this.el.querySelector<HTMLInputElement>(`[data-ctrl="${ctrl}"]`);
      return Boolean(el?.checked);
    };

    const sedEl = this.el.querySelector<HTMLSelectElement>('[data-ctrl="sed"]');
    this.params.sed = (sedEl?.value as CloudySedKind) || 'hm12';
    this.params.blackbody_temp_k = num('blackbody_temp_k', 45_000);
    this.params.agn_alpha_ox = num('agn_alpha_ox', -1.4);
    this.params.log_nh = num('log_nh', -3.0);
    this.params.log_z_sun = num('log_z_sun', -0.5);
    this.params.log_t_eval = num('log_t_eval', 4.3);
    this.params.redshift = num('redshift', 0.2);
    this.params.stop_column_density = num('stop_column_density', 19.0);
    this.useCustomU = chk('use_custom_u');
    const uSlider = this.el.querySelector<HTMLInputElement>('[data-ctrl="log_u"]');
    if (uSlider) uSlider.disabled = !this.useCustomU;
    this.params.log_u = this.useCustomU ? num('log_u', -2.0) : null;
    this.params.include_cmb = chk('include_cmb');
    this.params.cosmic_rays = chk('cosmic_rays');
    this.params.grains = chk('grains');
    // Sync constant_temperature_log with log_t_eval in CIE mode and clear it for photoionization SEDs
    // so switching away from CIE never leaks a stale `constant temperature ... log` card.
    this.params.constant_temperature_log =
      this.params.sed === 'cie' ? this.params.log_t_eval : null;
  }

  private syncControlLabels(): void {
    const setText = (key: string, text: string) => {
      const el = this.el.querySelector<HTMLElement>(`[data-val="${key}"]`);
      if (el) el.textContent = text;
    };
    setText('blackbody_temp_k', `${Math.round(this.params.blackbody_temp_k)} K`);
    setText('agn_alpha_ox', formatSigned(this.params.agn_alpha_ox));
    setText('log_nh', formatSigned(this.params.log_nh));
    setText('log_z_sun', formatSigned(this.params.log_z_sun));
    setText('log_t_eval', this.params.log_t_eval.toFixed(2));
    setText('redshift', this.params.redshift.toFixed(2));
    setText('stop_column_density', this.params.stop_column_density.toFixed(2));
    setText('log_u', this.useCustomU && this.params.log_u !== null ? formatSigned(this.params.log_u) : 'Auto');

    const bbRow = this.el.querySelector<HTMLElement>('[data-cond="blackbody"]');
    const agnRow = this.el.querySelector<HTMLElement>('[data-cond="agn_power_law"]');
    if (bbRow) bbRow.style.display = this.params.sed === 'blackbody' ? '' : 'none';
    if (agnRow) agnRow.style.display = this.params.sed === 'agn_power_law' ? '' : 'none';
  }

  private scheduleRun(): void {
    if (!this.openFlag) return;
    if (this.fetchTimer !== null) window.clearTimeout(this.fetchTimer);
    this.fetchTimer = window.setTimeout(() => {
      this.fetchTimer = null;
      if (!this.openFlag) return;
      void this.runModel();
    }, 60);
  }

  private async runModel(initialPresetId?: string, preferUpstream = false): Promise<void> {
    if (!this.openFlag) return;
    const seq = ++this.reqSeq;
    this.abortCtrl?.abort();
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;
    this.statusEl.textContent = preferUpstream ? 'Running local CLOUDY...' : 'Running...';
    this.renderColdSkeletons();
    try {
      const payload: CloudyToolkitParams = { ...this.params, prefer_upstream: preferUpstream };
      const resp = await fetch(`${API_BASE}/api/toolkits/cloudy/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: ctrl.signal,
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const json = (await resp.json()) as CloudyToolkitResponse;
      if (seq !== this.reqSeq || !this.openFlag || ctrl.signal.aborted) return;
      this.data = json;

      if (initialPresetId) {
        const preset = json.presets.find((p) => p.id === initialPresetId);
        if (preset) {
          this.presetSelect.value = preset.id;
          this.applyParams(preset.params);
          void this.runModel();
          return;
        }
      }

      this.statusEl.textContent = `${json.elapsed_ms.toFixed(1)} ms`;
      this.renderResults();
      this.drawAllPlots();
    } catch (err) {
      if (
        seq !== this.reqSeq ||
        !this.openFlag ||
        ctrl.signal.aborted ||
        (err instanceof DOMException && err.name === 'AbortError')
      ) {
        return;
      }
      this.clearColdSkeletons();
      this.statusEl.textContent = 'Error';
      this.opts.onNotify?.('CLOUDY Studio error', String(err));
    } finally {
      if (this.abortCtrl === ctrl) {
        this.abortCtrl = null;
      }
    }
  }

  private renderColdSkeletons(): void {
    if (this.hasRenderedResults) return;
    this.kpiEl.innerHTML = `<div style="grid-column:1 / -1">${renderSkeletonCardStack({
      label: 'Loading CLOUDY photoionization and cooling telemetry',
      cards: [{ titleWidth: 44, lineWidths: [78, 56], compact: true }],
    })}</div>`;
    this.ionTableBody.innerHTML = `<tr><td colspan="4">${renderSkeletonCardStack({
      label: 'Loading CLOUDY ionization state table',
      cards: [
        { titleWidth: 46, lineWidths: [82], compact: true },
        { titleWidth: 38, lineWidths: [72], compact: true },
      ],
    })}</td></tr>`;
    this.deckPre.innerHTML = renderSkeletonLines({
      label: 'Generating halosight_cloudy.in input deck',
      widths: [56, 86, 74, 62],
      includeTitle: true,
    });
  }

  private clearColdSkeletons(): void {
    if (this.hasRenderedResults) return;
    this.kpiEl.innerHTML = '';
    this.ionTableBody.innerHTML = '';
    this.deckPre.textContent = '';
  }

  private renderResults(): void {
    const d = this.data;
    if (!d) return;
    this.hasRenderedResults = true;

    if (d.external_bridge) {
      const executed = Boolean(d.external_bridge.upstream_executed);
      const prov = resolveHonestEngineProvenance({
        upstreamLabel: 'CLOUDY',
        upstreamExecuted: executed,
        upstreamDetected: d.external_bridge.available,
        upstreamVersion: d.external_bridge.upstream_version ?? null,
        envGroup: null,
      });
      this.engineBadgeEl.textContent = prov.badgeText;
      this.engineBadgeEl.dataset.tooltip = d.external_bridge.upstream_note
        ? `${prov.tooltip} ${d.external_bridge.upstream_note}`
        : `${prov.tooltip} ${d.external_bridge.install_hint}`;
      this.realBridge?.setProvenance({
        upstreamExecuted: executed,
        upstreamDetected: d.external_bridge.available,
        upstreamVersion: d.external_bridge.upstream_version ?? null,
      });
      if (this.runUpstreamBtn) {
        this.runUpstreamBtn.style.display = d.external_bridge.available ? '' : 'none';
      }
    }

    const netSign = d.lambda_net_eval < 0 ? 'Heat ' : 'Cool ';
    const logNet = Math.log10(Math.max(Math.abs(d.lambda_net_eval), 1e-30));
    const hasEq = d.log_t_eq !== null && Number.isFinite(d.log_t_eq);
    const isCie = this.params.sed === 'cie' || d.sed_label.startsWith('CIE');

    this.kpiEl.innerHTML = `
      <div class="cloudy-tk-kpi">
        <div class="cloudy-tk-kpi-label">log<sub>10</sub> <i>U</i></div>
        <div class="cloudy-tk-kpi-value">${isCie ? 'N/A' : formatSigned(d.log_u_effective)}</div>
      </div>
      <div class="cloudy-tk-kpi">
        <div class="cloudy-tk-kpi-label">log<sub>10</sub>(<i>T</i><sub>eq</sub> / K)</div>
        <div class="cloudy-tk-kpi-value">${hasEq ? d.log_t_eq!.toFixed(2) : 'N/A'}</div>
      </div>
      <div class="cloudy-tk-kpi">
        <div class="cloudy-tk-kpi-label"><i>t</i><sub>cool</sub></div>
        <div class="cloudy-tk-kpi-value">${d.t_cool_myr < 1000 ? `${d.t_cool_myr.toFixed(1)} Myr` : `${(d.t_cool_myr / 1000).toFixed(2)} Gyr`}</div>
      </div>
      <div class="cloudy-tk-kpi">
        <div class="cloudy-tk-kpi-label"><i>x</i><sub>e</sub> = <i>n</i><sub>e</sub> / <i>n</i><sub>H</sub></div>
        <div class="cloudy-tk-kpi-value">${Number.isFinite(d.electron_fraction_eval) ? d.electron_fraction_eval.toFixed(3) : '0.000'}</div>
      </div>
      <div class="cloudy-tk-kpi">
        <div class="cloudy-tk-kpi-label">log<sub>10</sub> |&Lambda;<sub>net</sub>|</div>
        <div class="cloudy-tk-kpi-value">${netSign}${formatSigned(logNet)}</div>
      </div>
    `;

    this.ionTableBody.innerHTML = d.ions_at_eval
      .map(
        (ion) => `
        <tr>
          <td>${escapeHtml(ion.label)}</td>
          <td>${ion.fraction >= 1e-3 ? ion.fraction.toFixed(3) : ion.fraction.toExponential(1)}</td>
          <td>${formatSigned(ion.log10_fraction)}</td>
          <td>${Number.isFinite(ion.log10_column_density) ? ion.log10_column_density.toFixed(2) : '0.00'}</td>
        </tr>`,
      )
      .join('');

    this.deckPre.textContent = d.cloudy_in_deck;
  }

  private _bindTablist(): void {
    this.unbindTablist?.();
    const tl = this.el.querySelector<HTMLElement>('.cloudy-tk-tabs[role="tablist"]');
    if (!tl) return;
    const tabs = Array.from(tl.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    syncRovingTablistState(tabs, (b) => b.dataset.tab === this.activeTab);
    this.unbindTablist = bindRovingTablist(tl);
  }

  private ensureLabViewMounted(): void {
    const host = this.el.querySelector<HTMLElement>('#cloudy-panel-lab');
    if (!host) return;
    if (!this.labView) {
      this.labView = new LabView('cloudy', {
        onNotify: this.opts.onNotify,
        onOpenBuiltin: () => this.setActiveTab('model'),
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

  private setActiveTab(tab: 'model' | 'lab'): void {
    this.activeTab = tab;
    const tabs = Array.from(this.el.querySelectorAll<HTMLButtonElement>('.cloudy-tk-tab[data-tab]'));
    tabs.forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    syncRovingTablistState(tabs, (b) => b.dataset.tab === tab);
    const isLab = tab === 'lab';
    this.el.querySelector('.cloudy-tk-body')?.classList.toggle('cloudy-tk-body-lab', isLab);
    if (this.engineBadgeEl) this.engineBadgeEl.hidden = isLab;
    if (this.realBridge?.element) this.realBridge.element.hidden = isLab;
    const modelPanel = this.el.querySelector<HTMLElement>('#cloudy-panel-model');
    const labPanel = this.el.querySelector<HTMLElement>('#cloudy-panel-lab');
    if (modelPanel) modelPanel.style.display = isLab ? 'none' : 'flex';
    if (labPanel) labPanel.hidden = !isLab;
    if (isLab) {
      this.ensureLabViewMounted();
      return;
    }
    if (this.data) this.drawAllPlots();
  }

  private drawAllPlots(): void {
    if (this.activeTab === 'lab') return;
    this.drawIonPlot();
    this.drawCoolingPlot();
  }

  private drawIonPlot(): void {
    const prep = prepCanvas(this.ionCanvas);
    const d = this.data;
    if (!prep || !d || d.log_t_grid.length < 2) return;
    const { ctx, w, h } = prep;
    const th = getPlotTheme();

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(0, 0, w, h);

    const m = { l: 48, r: 16, t: 18, b: 36 };
    const pw = w - m.l - m.r;
    const ph = h - m.t - m.b;

    const xMin = 3.5;
    const xMax = 8.5;
    const yMin = -4.0;
    const yMax = 0.1;

    const xOf = (lt: number) => m.l + ((lt - xMin) / (xMax - xMin)) * pw;
    const yOf = (lf: number) => m.t + ((yMax - Math.max(lf, yMin)) / (yMax - yMin)) * ph;

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (let lt = 4; lt <= 8; lt += 1) {
      const x = xOf(lt);
      ctx.beginPath();
      ctx.moveTo(x, m.t);
      ctx.lineTo(x, m.t + ph);
      ctx.stroke();
    }
    for (let ly = -4; ly <= 0; ly += 1) {
      const y = yOf(ly);
      ctx.beginPath();
      ctx.moveTo(m.l, y);
      ctx.lineTo(m.l + pw, y);
      ctx.stroke();
    }

    // Eval temperature vertical marker
    const xEval = xOf(d.log_t_eval);
    ctx.strokeStyle = th.marker;
    ctx.lineWidth = 1.2;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(xEval, m.t);
    ctx.lineTo(xEval, m.t + ph);
    ctx.stroke();
    ctx.setLineDash([]);

    // Curves
    d.ion_curves.forEach((curve, idx) => {
      ctx.strokeStyle = th.ions[idx % th.ions.length];
      ctx.lineWidth = idx === 0 ? 2.0 : 1.5;
      ctx.beginPath();
      let started = false;
      for (let i = 0; i < d.log_t_grid.length; i++) {
        const f = curve.fractions[i];
        const lf = f > 1e-6 ? Math.log10(f) : -6.0;
        const x = xOf(d.log_t_grid[i]);
        const y = yOf(lf);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
    });

    // Axes frame & ticks
    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(m.l, m.t, pw, ph);

    ctx.fillStyle = th.textMuted;
    ctx.font = `500 10px ${UI_MONO}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let lt = 4; lt <= 8; lt += 1) {
      ctx.fillText(lt.toFixed(0), xOf(lt), m.t + ph + 4);
    }
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let ly = -4; ly <= 0; ly += 1) {
      ctx.fillText(ly < 0 ? `\u2212${Math.abs(ly)}` : '0', m.l - 6, yOf(ly));
    }

    ctx.fillStyle = th.textSec;
    ctx.font = `500 10.5px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText('log\u2081\u2080(T / K)', m.l + pw * 0.5, h - 3);

    // Compact horizontal legend at top
    ctx.font = `600 9.5px ${UI_SANS}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    const perRow = 5;
    const colW = pw / perRow;
    d.ion_curves.forEach((curve, idx) => {
      const col = idx % perRow;
      const row = Math.floor(idx / perRow);
      const lx = m.l + 6 + col * colW;
      const ly = m.t + 5 + row * 13;
      ctx.fillStyle = th.ions[idx % th.ions.length];
      ctx.fillRect(lx, ly + 3, 10, 2.5);
      ctx.fillStyle = th.text;
      ctx.fillText(curve.label, lx + 14, ly);
    });
  }

  private drawCoolingPlot(): void {
    const prep = prepCanvas(this.coolCanvas);
    const d = this.data;
    if (!prep || !d || d.cooling_curve.length < 2) return;
    const { ctx, w, h } = prep;
    const th = getPlotTheme();

    ctx.fillStyle = th.panelBg;
    ctx.fillRect(0, 0, w, h);

    const m = { l: 52, r: 16, t: 18, b: 36 };
    const pw = w - m.l - m.r;
    const ph = h - m.t - m.b;

    const xMin = 3.5;
    const xMax = 8.5;
    const yMin = -26.5;
    const yMax = -20.5;

    const xOf = (lt: number) => m.l + ((lt - xMin) / (xMax - xMin)) * pw;
    const yOf = (val: number) => {
      const lv = Math.log10(Math.max(val, 1e-28));
      return m.t + ((yMax - Math.max(Math.min(lv, yMax), yMin)) / (yMax - yMin)) * ph;
    };

    // Grid
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (let lt = 4; lt <= 8; lt += 1) {
      const x = xOf(lt);
      ctx.beginPath();
      ctx.moveTo(x, m.t);
      ctx.lineTo(x, m.t + ph);
      ctx.stroke();
    }
    for (let ly = -26; ly <= -21; ly += 1) {
      const y = m.t + ((yMax - ly) / (yMax - yMin)) * ph;
      ctx.beginPath();
      ctx.moveTo(m.l, y);
      ctx.lineTo(m.l + pw, y);
      ctx.stroke();
    }

    // Thermal equilibrium vertical line (only when a crossing exists on the grid)
    const hasEq = d.log_t_eq !== null && Number.isFinite(d.log_t_eq);
    if (hasEq) {
      const xEq = xOf(d.log_t_eq!);
      ctx.strokeStyle = th.marker;
      ctx.lineWidth = 1.2;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(xEq, m.t);
      ctx.lineTo(xEq, m.t + ph);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Lambda_cool (solid)
    ctx.strokeStyle = th.cool;
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    d.cooling_curve.forEach((pt, idx) => {
      const x = xOf(pt.log_t);
      const y = yOf(pt.lambda_cool);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Gamma_heat (dashed)
    ctx.strokeStyle = th.heat;
    ctx.lineWidth = 1.8;
    ctx.setLineDash([5, 3]);
    ctx.beginPath();
    d.cooling_curve.forEach((pt, idx) => {
      const x = xOf(pt.log_t);
      const y = yOf(pt.gamma_heat);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.setLineDash([]);

    // |Lambda_net| (thin crisp overlay)
    ctx.strokeStyle = th.net;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    d.cooling_curve.forEach((pt, idx) => {
      const x = xOf(pt.log_t);
      const y = yOf(Math.abs(pt.lambda_net));
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Frame & ticks
    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(m.l, m.t, pw, ph);

    ctx.fillStyle = th.textMuted;
    ctx.font = `500 10px ${UI_MONO}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let lt = 4; lt <= 8; lt += 1) {
      ctx.fillText(lt.toFixed(0), xOf(lt), m.t + ph + 4);
    }
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let ly = -26; ly <= -21; ly += 1) {
      const y = m.t + ((yMax - ly) / (yMax - yMin)) * ph;
      ctx.fillText(`\u2212${Math.abs(ly)}`, m.l - 6, y);
    }

    ctx.fillStyle = th.textSec;
    ctx.font = `500 10.5px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText('log\u2081\u2080(T / K)', m.l + pw * 0.5, h - 3);

    // Legend
    const legendItems = [
      { label: 'Cooling \u039b', color: th.cool },
      { label: 'Heating \u0393/n\u2095\u00b2', color: th.heat },
      { label: 'Net |\u039b|', color: th.net },
      ...(hasEq ? [{ label: `log\u2081\u2080 T\u2091q = ${d.log_t_eq!.toFixed(2)}`, color: th.marker }] : []),
    ];
    ctx.font = `600 10px ${UI_SANS}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    legendItems.forEach((item, i) => {
      const lx = m.l + pw - 118;
      const ly = m.t + 7 + i * 14;
      ctx.fillStyle = item.color;
      ctx.fillRect(lx, ly + 4, 10, 2.5);
      ctx.fillStyle = th.text;
      ctx.fillText(item.label, lx + 14, ly);
    });
  }

  private attachResizeObserver(): void {
    if (this.resizeObserver || typeof ResizeObserver === 'undefined') return;
    this.resizeObserver = new ResizeObserver(() => {
      if (this.openFlag && this.data && this.activeTab !== 'lab') {
        this.drawAllPlots();
      }
    });
    this.resizeObserver.observe(this.el);
  }

  private detachResizeObserver(): void {
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
  }

  destroy(): void {
    this.unbindTablist?.();
    this.unbindTablist = null;
    this.focusTrap?.destroy();
    this.disposeLabView();
    this.realBridge?.destroy();
    this.realBridge = null;
    this.close({ silent: true });
    this.unsubStore?.();
    this.unsubStore = null;
    this.unsubSettings?.();
    this.unsubSettings = null;
    this.detachResizeObserver();
    this.el.remove();
  }
}
