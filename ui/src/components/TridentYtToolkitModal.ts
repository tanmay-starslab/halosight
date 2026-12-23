import { markQuantities, quantityNote } from '../lib/engineProvenanceLine';
import { downloadTextFile } from '../lib/exportUtils';
import { API_BASE } from '../api/client';
import { copyTextToClipboard } from '../lib/kinematics';
import { store } from '../state/store';
import { workspaceRouter } from '../state/workspaceRouter';
import { observeElementResize, prepareHiDpiCanvas } from '../utils/canvasHiDpi';
import { drawMathText, escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { UI_MONO } from '../utils/typography';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { consumeEscapeEvent } from '../lib/modalOverlayGuard';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { LabView } from './LabView';
import { renderSkeletonCardStack } from '../lib/skeletonMarkup';
import {
  Wave3dRealToolsBar,
  type UploadedDatasetInspection,
  type UpstreamRunResponse,
} from '../lib/wave3dRealTools';
export type SimCodeId =
  | 'IllustrisTNG'
  | 'FIRE-2/GIZMO'
  | 'EAGLE'
  | 'SIMBA'
  | 'Enzo'
  | 'RAMSES'
  | 'SWIFT';

export type InstrumentLsfId =
  | 'COS-G130M'
  | 'COS-G160M'
  | 'HIRES'
  | 'UVES'
  | 'MUSE'
  | 'X-IFU';

export type YtPlotTypeId = 'projection' | 'slice' | 'phase_plot';

export interface TridentYtRequestPayload {
  sim_code: SimCodeId;
  snapshot_path?: string;
  ray_start: [number, number, number];
  ray_end: [number, number, number];
  impact_param_kpc: number;
  r200_kpc: number;
  log_m200_msun: number;
  redshift: number;
  instrument: InstrumentLsfId;
  snr: number;
  ions: string[];
  plot: {
    plot_type: YtPlotTypeId;
    axis: 'x' | 'y' | 'z';
    width_kpc: number;
    field: string;
    weight_field: string | null;
    colormap: string;
  };
  salsa: {
    n_sightlines: number;
    min_impact_kpc: number;
    max_impact_kpc: number;
    min_log_n: number;
    absorber_method: 'spice' | 'simple';
    seed: number;
  };
}

interface SimCodeMeta {
  code: SimCodeId;
  label: string;
  yt_frontend: string;
  solver_family: string;
  default_snapshot_path: string;
}

interface InstrumentSpec {
  instrument: InstrumentLsfId;
  label: string;
  lsf_fwhm_kms: number;
  resolving_power: number;
  band: string;
}

interface RaySample {
  l_kpc: number;
  r_kpc: number;
  log_nh_cm3: number;
  log_t_k: number;
  log_z_zsun: number;
  v_los_kms: number;
  log_n_primary_ion_cm3: number;
}

interface IonSightlineSummary {
  ion: string;
  trident_line: string;
  rest_wave_angstrom: number;
  obs_wave_angstrom: number;
  log_n_cm2: number;
  ew_rest_ma: number;
  v_cen_kms: number;
  dv90_kms: number;
  max_tau: number;
  saturated: boolean;
  in_instrument_band: boolean;
}

interface SalsaAbsorberPreview {
  absorber_id: number;
  ion: string;
  log_n_cm2: number;
  v_cen_kms: number;
  b_doppler_kms: number;
  ew_rest_ma: number;
  l_kpc: number;
  log_t_k: number;
  log_nh_cm3: number;
  log_z_zsun: number;
}

interface SyntheticSpectrumPreview {
  primary_ion: string;
  trident_line: string;
  rest_wave_angstrom: number;
  obs_wave_angstrom: number;
  lsf_fwhm_kms: number;
  snr: number;
  velocity_kms: number[];
  wavelength_angstrom: number[];
  flux_raw: number[];
  flux_convolved: number[];
  flux_noisy: number[];
  tau: number[];
}

interface PreviewMap2D {
  nx: number;
  ny: number;
  plot_type: YtPlotTypeId;
  field: string;
  x_label: string;
  y_label: string;
  colorbar_label: string;
  x_min: number;
  x_max: number;
  y_min: number;
  y_max: number;
  v_min: number;
  v_max: number;
  values: number[];
}

export interface TridentYtResultPayload {
  sim_meta: SimCodeMeta;
  instrument_spec: InstrumentSpec;
  ray_length_code: number;
  ray_length_kpc: number;
  impact_param_kpc: number;
  b_over_r200: number;
  redshift: number;
  ray_samples: RaySample[];
  ion_summaries: IonSightlineSummary[];
  salsa_absorbers: SalsaAbsorberPreview[];
  spectrum: SyntheticSpectrumPreview;
  preview_map: PreviewMap2D;
  run_yt_trident_py: string;
  run_salsa_catalog_py: string;
  bibtex: string;
}

export interface TridentYtEngineStatus {
  native_engine: string;
  native_available: boolean;
  python_executable: string | null;
  yt_available: boolean;
  yt_version: string | null;
  trident_available: boolean;
  trident_version: string | null;
  salsa_available: boolean;
  salsa_version: string | null;
  external_bridge_ready: boolean;
  install_command: string;
}

export interface TridentYtToolkitModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
  onPopOut?: () => void;
}

type ActiveTab = 'preview' | 'yt_script' | 'salsa_script' | 'bibtex' | 'lab';

export const SIM_CODES: readonly SimCodeId[] = [
  'IllustrisTNG',
  'FIRE-2/GIZMO',
  'EAGLE',
  'SIMBA',
  'Enzo',
  'RAMSES',
  'SWIFT',
];

export const INSTRUMENTS: readonly InstrumentLsfId[] = [
  'COS-G130M',
  'COS-G160M',
  'HIRES',
  'UVES',
  'MUSE',
  'X-IFU',
];

export const ALL_IONS: readonly string[] = [
  'H I',
  'Mg II',
  'Si II',
  'Si III',
  'C IV',
  'O VI',
  'Ne VIII',
  'O VII',
  'O VIII',
];

let styleInjected = false;

function injectStyles(): void {
  if (styleInjected || typeof document === 'undefined') return;
  styleInjected = true;
  const style = document.createElement('style');
  style.id = 'trident-yt-toolkit-styles';
  style.textContent = `
.tyt-backdrop {
  position: fixed;
  inset: 0;
  z-index: var(--z-modal, 200);
  display: none;
  align-items: center;
  justify-content: center;
  background: var(--modal-scrim);
  backdrop-filter: blur(8px);
  padding: 20px;
}
.tyt-backdrop.open {
  display: flex;
}
.tyt-backdrop.tyt-popout {
  padding: 0;
  background: var(--bg-canvas);
}
.tyt-dialog {
  width: min(1320px, 96vw);
  height: min(860px, 92vh);
  display: flex;
  flex-direction: column;
  background: var(--bg-surface-solid);
  border: 1px solid var(--border-strong);
  border-radius: 12px;
  box-shadow: var(--shadow-modal);
  color: var(--text-primary);
  overflow: hidden;
  font-family: var(--font-sans);
}
.tyt-backdrop.tyt-popout .tyt-dialog {
  width: 100vw;
  height: var(--vh, 100vh);
  border-radius: 0;
  border: none;
  box-shadow: none;
}
.tyt-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px;
  background: var(--bg-chrome);
  border-bottom: 1px solid var(--border-hairline);
}
.tyt-title-group {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.tyt-title {
  margin: 0;
  font-size: var(--fs-lg);
  font-weight: 600;
  color: var(--text-primary);
}
.tyt-subtitle {
  font-size: var(--fs-xs);
  color: var(--text-muted);
}
.tyt-header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.tyt-btn {
  appearance: none;
  border: 1px solid var(--border-strong);
  background: var(--bg-surface-2);
  color: var(--text-primary);
  border-radius: 6px;
  padding: 6px 12px;
  font-size: var(--fs-sm);
  font-weight: 500;
  cursor: pointer;
}
.tyt-btn:hover {
  background: var(--bg-hover);
}
.tyt-btn-primary {
  background: var(--accent-soft);
  border-color: var(--accent-border);
  color: var(--accent-text);
}
.tyt-body {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 320px 1fr;
}
.tyt-body.tyt-body-lab {
  grid-template-columns: 1fr;
}
.tyt-body.tyt-body-lab .tyt-sidebar {
  display: none;
}
@media (max-width: 920px) {
  .tyt-body {
    grid-template-columns: 1fr;
    overflow-y: auto;
  }
}
.tyt-sidebar {
  border-right: 1px solid var(--border-hairline);
  background: var(--bg-surface);
  padding: 12px 14px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.tyt-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--border-hairline);
}
.tyt-section:last-child {
  border-bottom: none;
}
.tyt-section-title {
  font-size: var(--fs-xs);
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--text-secondary);
}
.tyt-field {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.tyt-field label {
  font-size: var(--fs-xs);
  color: var(--text-secondary);
}
.tyt-input,
.tyt-select {
  width: 100%;
  background: var(--bg-surface-2);
  color: var(--text-primary);
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  padding: 5px 8px;
  font-size: var(--fs-sm);
  font-family: var(--font-mono);
}
.tyt-grid-2 {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px;
}
.tyt-grid-3 {
  display: grid;
  grid-template-columns: 1fr 1fr 1fr;
  gap: 6px;
}
.tyt-ion-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}
.tyt-chip {
  appearance: none;
  border: 1px solid var(--border-strong);
  background: var(--bg-surface-2);
  color: var(--text-secondary);
  border-radius: 5px;
  min-height: 24px;
  padding: 3px 8px;
  font-size: var(--fs-xs);
  cursor: pointer;
}
.tyt-chip.active {
  background: var(--accent-soft);
  border-color: var(--accent-border);
  color: var(--accent-text);
  font-weight: 600;
}
.tyt-main {
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.tyt-tabs {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 8px 14px 0;
  border-bottom: 1px solid var(--border-hairline);
  background: var(--bg-chrome);
}
.tyt-tab {
  appearance: none;
  border: 1px solid transparent;
  border-bottom: none;
  background: transparent;
  color: var(--text-muted);
  padding: 7px 12px;
  font-size: var(--fs-sm);
  font-weight: 500;
  cursor: pointer;
  border-radius: 6px 6px 0 0;
}
.tyt-tab.active {
  background: var(--bg-surface-solid);
  border-color: var(--border-hairline);
  color: var(--text-primary);
}
.tyt-panel {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.tyt-kpi-row {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
}
.tyt-kpi {
  background: var(--bg-surface-2);
  border: 1px solid var(--border-hairline);
  border-radius: 8px;
  padding: 8px 10px;
}
.tyt-kpi-label {
  font-size: var(--fs-2xs);
  color: var(--text-muted);
}
.tyt-kpi-val {
  font-size: var(--fs-base);
  font-weight: 600;
  font-family: var(--font-mono);
  color: var(--text-primary);
}
.tyt-canvas-card {
  background: var(--bg-surface-2);
  border: 1px solid var(--border-hairline);
  border-radius: 8px;
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.tyt-canvas-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: var(--fs-xs);
  color: var(--text-secondary);
}
.tyt-canvas {
  width: 100%;
  display: block;
  border-radius: 4px;
  background: var(--canvas-bg);
}
.tyt-split-row {
  display: grid;
  grid-template-columns: 1.35fr 1fr;
  gap: 10px;
}
.tyt-table-wrap {
  overflow-x: auto;
  border: 1px solid var(--border-hairline);
  border-radius: 8px;
}
.tyt-table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--fs-xs);
  font-family: var(--font-mono);
}
.tyt-table th,
.tyt-table td {
  padding: 6px 8px;
  text-align: right;
  border-bottom: 1px solid var(--border-hairline);
}
.tyt-table th:first-child,
.tyt-table td:first-child {
  text-align: left;
}
.tyt-table th {
  background: var(--bg-surface-2);
  color: var(--text-secondary);
  font-family: var(--font-sans);
  font-weight: 600;
}
.tyt-code-toolbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}
.tyt-code-pre {
  margin: 0;
  padding: 12px;
  background: var(--canvas-bg);
  border: 1px solid var(--border-hairline);
  border-radius: 8px;
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-primary);
  overflow: auto;
  user-select: text;
  white-space: pre;
}
.tyt-btn:focus-visible,
.tyt-tab:focus-visible,
.tyt-chip:focus-visible,
.tyt-input:focus-visible,
.tyt-select:focus-visible {
  outline: 2px solid var(--accent-text);
  outline-offset: 2px;
}
.tyt-engine-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 8px;
  border-radius: 5px;
  border: 1px solid var(--border-strong);
  background: var(--bg-surface-2);
  color: var(--text-secondary);
  font-size: var(--fs-2xs);
  font-family: var(--font-mono);
}
.tyt-error {
  padding: 8px 10px;
  border-radius: 6px;
  border: 1px solid #ef4444;
  background: rgba(239, 68, 68, 0.14);
  color: var(--text-primary);
  font-size: var(--fs-xs);
}
`;
  document.head.appendChild(style);
}

export function defaultTridentYtRequest(): TridentYtRequestPayload {
  return {
    sim_code: 'IllustrisTNG',
    ray_start: [0.1, 0.56, 0.5],
    ray_end: [0.9, 0.56, 0.5],
    impact_param_kpc: 45,
    r200_kpc: 215,
    log_m200_msun: 12.1,
    redshift: 0.2,
    instrument: 'COS-G130M',
    snr: 20,
    ions: ['H I', 'Mg II', 'C IV', 'O VI'],
    plot: {
      plot_type: 'projection',
      axis: 'z',
      width_kpc: 400,
      field: 'density',
      weight_field: null,
      colormap: 'viridis',
    },
    salsa: {
      n_sightlines: 25,
      min_impact_kpc: 15,
      max_impact_kpc: 250,
      min_log_n: 12.5,
      absorber_method: 'spice',
      seed: 42,
    },
  };
}

function viridisRgb(t: number): [number, number, number] {
  const c = Math.max(0, Math.min(1, t));
  const r = Math.round(255 * Math.min(1, Math.max(0, -0.35 + 1.65 * c * c)));
  const g = Math.round(255 * Math.min(1, Math.max(0, 0.05 + 0.92 * Math.sin(c * Math.PI * 0.72))));
  const b = Math.round(255 * Math.min(1, Math.max(0, 0.33 + 0.45 * Math.sin(c * Math.PI) - 0.25 * c)));
  return [r, g, b];
}

export class TridentYtToolkitModal {
  private _rovingTablistCleanups: Array<() => void> = [];
  private _bindRovingTablists(): void {
    this._unbindRovingTablists();
    if (typeof this.el?.querySelectorAll !== 'function') return;
    this._rovingTablistCleanups = Array.from(
      this.el.querySelectorAll<HTMLElement>('[role="tablist"]'),
    ).map((tl) => {
      const tabs = Array.from(tl.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
      syncRovingTablistState(tabs, (t) => t.getAttribute('aria-selected') === 'true');
      return bindRovingTablist(tl);
    });
  }
  private _unbindRovingTablists(): void {
    if (Array.isArray(this._rovingTablistCleanups)) {
      for (const fn of this._rovingTablistCleanups) fn();
    }
    this._rovingTablistCleanups = [];
  }
  public readonly el: HTMLElement;
  private focusTrap: ModalFocusTrap | null = null;
  private readonly opts: TridentYtToolkitModalOptions;
  private req: TridentYtRequestPayload = defaultTridentYtRequest();
  private result: TridentYtResultPayload | null = null;
  private engineStatus: TridentYtEngineStatus | null = null;
  private uploadedDataset: UploadedDatasetInspection | null = null;
  private upstreamResult: UpstreamRunResponse | null = null;
  private activeTab: ActiveTab = 'preview';
  private labView: LabView | null = null;
  private loading = false;
  private errorMsg: string | null = null;
  private popoutMode = false;
  private runAbortController: AbortController | null = null;
  private runRequestGen = 0;
  private statusAbortController: AbortController | null = null;
  private statusRequestGen = 0;
  private unsubscribeTheme: (() => void) | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private previouslyFocused: HTMLElement | null = null;
  private realToolsBar: Wave3dRealToolsBar | null = null;
  private readonly onKeyDown: (ev: KeyboardEvent) => void;

  constructor(opts: TridentYtToolkitModalOptions = {}) {
    injectStyles();
    this.opts = opts;
    this.el = document.createElement('div');
    this.el.className = 'tyt-backdrop';
    this.el.setAttribute('role', 'dialog');
    this.el.setAttribute('aria-modal', 'true');
    this.el.setAttribute('aria-hidden', 'true');
    this.el.setAttribute('aria-label', 'yt / Trident / SALSA Multi-Code Simulation');

    this.el.addEventListener('click', (ev) => {
      if (ev.target === this.el && !this.popoutMode) {
        this.close();
      }
    });

    this.onKeyDown = (ev: KeyboardEvent) => {
      if (!ev.defaultPrevented && ev.key === 'Escape' && this.isOpen() && !this.popoutMode) {
        consumeEscapeEvent(ev);
        ev.preventDefault();
        ev.stopPropagation();
        ev.stopImmediatePropagation();
        this.close();
      }
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('keydown', this.onKeyDown);
    }

    this.unsubscribeTheme = store.subscribe(() => {
      if (this.isOpen() && this.result && this.activeTab === 'preview') {
        requestAnimationFrame(() => this.drawCanvases());
      }
    });

    this.render();
    this.resizeObserver = observeElementResize(this.el, () => {
      if (this.isOpen() && this.result && this.activeTab === 'preview') {
        this.drawCanvases();
      }
    });
  }

  public isOpen(): boolean {
    return this.el.classList.contains('open');
  }

  public open(options?: { popout?: boolean }): void {
    const activeEl = document.activeElement;
    this.previouslyFocused =
      activeEl instanceof HTMLElement &&
      activeEl !== document.body &&
      activeEl !== document.documentElement &&
      !this.el.contains(activeEl)
        ? activeEl
        : null;
    this.popoutMode = Boolean(options?.popout);
    this.el.classList.toggle('tyt-popout', this.popoutMode);
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    uisfx.play('popover-open');
    this.render();
    this._bindRovingTablists();
    if (this.activeTab === 'lab') {
      this.ensureLabViewMounted();
    }
    const dialog = this.el.querySelector<HTMLElement>('.tyt-dialog') ?? this.el;
    if (!dialog.hasAttribute('tabindex')) dialog.setAttribute('tabindex', '-1');
    (this.focusTrap ??= new ModalFocusTrap(this.el)).activate({ focusFirst: false });
    const firstFocusable = dialog.querySelector<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
    (firstFocusable ?? dialog).focus();
    void this.fetchEngineStatus();
    void this.realToolsBar?.refreshEnvStatus();
    void this.runToolkit();
  }

  public close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    this.disposeLabView();
    this.abortPendingRequests();
    this.loading = false;
    const wasOpen = this.isOpen();
    if (wasOpen) {
      if (!opts?.silent) uisfx.play('popover-close');
      this.el.classList.remove('open');
      this.el.setAttribute('aria-hidden', 'true');
    }
    this.focusTrap?.deactivate({ restoreFocus: false });
    const opener = this.previouslyFocused;
    this.previouslyFocused = null;
    if (!opts?.silent && wasOpen && opener && opener.isConnected && opener !== document.body && !opener.hidden) {
      opener.focus();
    }
    if (!wasOpen) return;
    this.opts.onClose?.();
  }

  public dispose(): void {
    this._unbindRovingTablists();
    this.focusTrap?.destroy();
    this.disposeLabView();
    this.abortPendingRequests();
    this.loading = false;
    this.unsubscribeTheme?.();
    this.unsubscribeTheme = null;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.realToolsBar?.dispose();
    this.realToolsBar = null;
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', this.onKeyDown);
    }
  }

  public destroy(): void {
    this.close({ silent: true });
    this.dispose();
    this.el.remove();
  }

  private ensureLabViewMounted(): void {
    const host = this.el.querySelector<HTMLElement>('#tyt-panel-lab');
    if (!host) return;
    if (!this.labView) {
      this.labView = new LabView('trident-yt', {
        onNotify: this.opts.onNotify,
        onOpenBuiltin: () => this.setActiveTab('preview'),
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

  private setActiveTab(next: ActiveTab): void {
    this.activeTab = next;
    const allTabs = Array.from(this.el.querySelectorAll<HTMLButtonElement>('.tyt-tab'));
    allTabs.forEach((t) => {
      t.classList.toggle('active', t.dataset.tab === next);
    });
    syncRovingTablistState(allTabs, (t) => t.dataset.tab === next);
    const isLab = next === 'lab';
    this.el.querySelector('.tyt-body')?.classList.toggle('tyt-body-lab', isLab);
    const badge = this.el.querySelector<HTMLElement>('[data-role="engine-badge"]');
    if (badge) badge.hidden = isLab;
    const rtSlot = this.el.querySelector<HTMLElement>('[data-tyt-realtools-slot]');
    if (rtSlot) rtSlot.hidden = isLab;
    const panel = this.el.querySelector<HTMLElement>('[data-role="panel"]');
    const labPanel = this.el.querySelector<HTMLElement>('[data-role="lab-panel"]');
    if (panel) {
      panel.hidden = isLab;
      if (!isLab) {
        panel.setAttribute('aria-labelledby', `tyt-tab-${next}`);
      }
    }
    if (labPanel) labPanel.hidden = !isLab;
    if (isLab) {
      this.ensureLabViewMounted();
      return;
    }
    this.renderPanel();
  }

  private ensureRealToolsBar(): Wave3dRealToolsBar {
    if (!this.realToolsBar) {
      this.realToolsBar = new Wave3dRealToolsBar({
        toolkit: 'trident-yt',
        envGroup: 'cgm',
        upstreamLabel: 'yt + Trident',
        acceptExtensions: ['.hdf5', '.h5', '.fits', '.fit', '.csv', '.tsv', '.txt', '.dat', '.json'],
        uploadHint: 'HDF5 Dataset / Sightline CSV',
        getParams: () => ({
          sim_code: this.req.sim_code,
          redshift: this.req.redshift,
          ray_start: this.req.ray_start,
          ray_end: this.req.ray_end,
          impact_param_kpc: this.req.impact_param_kpc,
          r200_kpc: this.req.r200_kpc,
          log_m200_msun: this.req.log_m200_msun,
          instrument: this.req.instrument,
          snr: this.req.snr,
          ions: this.req.ions,
          plot: this.req.plot,
          salsa: this.req.salsa,
          box_kpc: Math.max(100.0, this.req.r200_kpc * 2.0),
        }),
        getScriptExport: (upload) => {
          if (!this.result) return null;
          let content = this.result.run_yt_trident_py;
          const activeUpload = upload ?? this.uploadedDataset;
          if (activeUpload?.filename) {
            const safeName = activeUpload.filename.replace(/["'\\\r\n]/g, '');
            content = content.replace(
              /^SNAPSHOT_PATH\s*=\s*"[^"]*"/m,
              `SNAPSHOT_PATH = "${safeName}"`,
            );
          }
          return { filename: 'run_yt_trident.py', content };
        },
        getJsonExport: (_prov, _upload, upstreamResult) =>
          this.result || upstreamResult?.result
            ? {
                filename: `trident_yt_${this.req.sim_code.toLowerCase().replace(/[^a-z0-9]+/g, '_')}.json`,
                data: upstreamResult?.result ? { result: this.result, upload_result: upstreamResult.result } : this.result,
              }
            : null,
        getCsvExport: (_upload, upstreamResult) => {
          if (upstreamResult?.engine_mode === 'upstream' && upstreamResult.result) {
            const r = upstreamResult.result;
            return {
              filename: `trident_yt_upstream_${this.req.sim_code.toLowerCase().replace(/[^a-z0-9]+/g, '_')}.csv`,
              headers: [
                'engine',
                'input_source',
                'yt_version',
                'trident_installed',
                'ray_n_cells',
                'ray_length_kpc',
                'mean_temperature_k',
                'log10_h_col_dens_cm2',
              ],
              rows: [[
                String(r.engine ?? 'yt'),
                String(r.input_source ?? ''),
                String(r.yt_version ?? ''),
                Boolean(r.trident_installed),
                Number(r.ray_n_cells ?? 0),
                Number(r.ray_length_kpc ?? 0),
                r.mean_temperature_k === null || r.mean_temperature_k === undefined ? null : Number(r.mean_temperature_k),
                r.log10_h_col_dens_cm2 === null || r.log10_h_col_dens_cm2 === undefined ? null : Number(r.log10_h_col_dens_cm2),
              ]],
            };
          }
          if (!this.result) return null;
          return {
            filename: `trident_yt_ions_${this.req.sim_code.toLowerCase().replace(/[^a-z0-9]+/g, '_')}.csv`,
            headers: [
              'ion',
              'trident_line',
              'rest_wave_angstrom',
              'obs_wave_angstrom',
              'log_n_cm2',
              'ew_rest_ma',
              'v_cen_kms',
              'dv90_kms',
              'max_tau',
              'saturated',
            ],
            rows: this.result.ion_summaries.map((ion) => [
              ion.ion,
              ion.trident_line,
              ion.rest_wave_angstrom,
              ion.obs_wave_angstrom,
              ion.log_n_cm2,
              ion.ew_rest_ma,
              ion.v_cen_kms,
              ion.dv90_kms,
              ion.max_tau,
              ion.saturated,
            ]),
          };
        },
        onStatusChanged: (mode, label) => {
          const badge = this.el.querySelector<HTMLElement>('[data-role="engine-badge"]');
          if (!badge) return;
          if (mode === 'upstream') {
            badge.textContent = label;
          } else {
            this.updateEngineBadge();
          }
        },
        onUploadChanged: (upload) => {
          this.uploadedDataset = upload;
          if (upload?.filename) {
            const safeName = upload.filename.replace(/["'\\\r\n]/g, '');
            this.req.snapshot_path = safeName;
            const snapInput = this.el.querySelector<HTMLInputElement>('#tyt-snap-path');
            if (snapInput) snapInput.value = safeName;
          } else {
            this.req.snapshot_path = undefined;
            const snapInput = this.el.querySelector<HTMLInputElement>('#tyt-snap-path');
            if (snapInput) snapInput.value = '';
          }
          if (this.isOpen()) {
            void this.runToolkit();
          }
        },
        onUpstreamResult: (res) => {
          this.upstreamResult = res;
          this.updateEngineBadge();
          if (this.isOpen()) {
            this.renderPanel();
          }
        },
        runInWindow: () => this.runToolkit(true),
        onNotify: (msg, detail) => this.opts.onNotify?.(msg, detail),
      });
    }
    return this.realToolsBar;
  }

  private abortPendingRequests(): void {
    this.runRequestGen += 1;
    if (this.runAbortController) {
      this.runAbortController.abort();
      this.runAbortController = null;
    }
    this.statusRequestGen += 1;
    if (this.statusAbortController) {
      this.statusAbortController.abort();
      this.statusAbortController = null;
    }
  }

  private async fetchEngineStatus(): Promise<void> {
    if (this.statusAbortController) {
      this.statusAbortController.abort();
    }
    const controller = new AbortController();
    this.statusAbortController = controller;
    const reqGen = ++this.statusRequestGen;

    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/trident-yt/status`, {
        signal: controller.signal,
      });
      if (reqGen !== this.statusRequestGen || !this.isOpen()) return;
      if (!resp.ok) return;
      const status = (await resp.json()) as TridentYtEngineStatus;
      if (reqGen !== this.statusRequestGen || !this.isOpen()) return;
      this.engineStatus = status;
      this.updateEngineBadge();
    } catch {
      // Optional probe or aborted request; native Rust engine remains primary
    } finally {
      if (this.statusAbortController === controller) {
        this.statusAbortController = null;
      }
    }
  }

  private updateEngineBadge(): void {
    const badge = this.el.querySelector<HTMLElement>('[data-role="engine-badge"]');
    if (!badge) return;
    if (this.realToolsBar?.getEngineMode() === 'upstream' && !this.upstreamResult) return; // the bar wrote the label
    if (this.upstreamResult?.engine_mode === 'upstream') {
      const eng = String(this.upstreamResult?.result?.engine ?? 'yt + Trident');
      badge.textContent = `Upstream (${eng})`;
      return;
    }
    if (!this.engineStatus) {
      badge.textContent = 'Analytical Preview';
      return;
    }
    const extLabel = this.engineStatus.external_bridge_ready
      ? `yt ${this.engineStatus.yt_version ?? ''}, Trident ${this.engineStatus.trident_version ?? ''} detected`.replace(/\s+/g, ' ').replace(/ ,/g, ',')
      : 'Local yt/Trident: Script Export';
    badge.textContent = `Analytical Preview, ${extLabel}`;
    badge.dataset.tooltip = this.engineStatus.external_bridge_ready
      ? `Detected at ${this.engineStatus.python_executable ?? 'python3'}; click Run Upstream for real yt/Trident execution`
      : `Optional external bridge not detected. Install locally with: ${this.engineStatus.install_command}`;
  }

  private async runToolkit(requireUpstream = false): Promise<void> {
    if (this.runAbortController) {
      this.runAbortController.abort();
    }
    const controller = new AbortController();
    this.runAbortController = controller;
    const reqGen = ++this.runRequestGen;

    this.loading = true;
    this.errorMsg = null;
    this.renderPanel();

    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/trident-yt/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requireUpstream ? { ...this.req, engine_mode: 'upstream' } : this.req),
        signal: controller.signal,
      });
      const text = await resp.text();
      if (reqGen !== this.runRequestGen || !this.isOpen()) return;
      let data: unknown = null;
      try {
        data = JSON.parse(text);
      } catch {
        // Non-JSON body (proxy or server error page): reported below without the parser message.
      }
      if (!resp.ok) {
        const e = (data as { error?: unknown } | null)?.error;
        this.errorMsg = typeof e === 'string' ? e : `HTTP ${resp.status}`;
      } else if (data === null) {
        this.errorMsg = 'Server returned an unreadable response';
      } else {
        this.result = data as TridentYtResultPayload;
        this.upstreamResult = null;
      }
    } catch (err) {
      if (
        controller.signal.aborted ||
        reqGen !== this.runRequestGen ||
        (err instanceof Error && err.name === 'AbortError')
      ) {
        return;
      }
      this.errorMsg = err instanceof Error ? err.message : 'Network error';
    } finally {
      if (this.runAbortController === controller) {
        this.runAbortController = null;
      }
      if (reqGen === this.runRequestGen) {
        this.loading = false;
        if (this.isOpen()) {
          this.renderPanel();
        }
      }
    }
  }

  private render(): void {
    this.el.innerHTML = `
      <div class="tyt-dialog">
        <div class="tyt-header">
          <div class="tyt-title-group">
            <h2 class="tyt-title">yt / Trident / SALSA Multi-Code</h2>
            <div class="tyt-subtitle">Turk+11, Hummels+17, Boyd+20</div>
          </div>
          <div class="tyt-header-actions">
            <span class="tyt-engine-badge" data-role="engine-badge"${this.activeTab === 'lab' ? ' hidden' : ''}>Analytical Preview</span>
            <button type="button" class="tyt-btn tyt-btn-primary" data-act="run" data-cursor="pointer">Run</button>
            ${
              this.popoutMode
                ? ''
                : '<button type="button" class="tyt-btn" data-act="popout" data-cursor="pointer" data-tooltip="Open in full window">Pop Out</button>'
            }
            ${
              this.popoutMode
                ? ''
                : '<button type="button" class="tyt-btn" data-act="close" data-cursor="pointer" aria-label="Close">Close</button>'
            }
          </div>
        </div>
        <div data-tyt-realtools-slot${this.activeTab === 'lab' ? ' hidden' : ''}></div>
        <div class="tyt-body${this.activeTab === 'lab' ? ' tyt-body-lab' : ''}">
          <aside class="tyt-sidebar" data-role="sidebar"></aside>
          <section class="tyt-main">
            <div class="tyt-tabs" role="tablist" aria-label="Toolkit views">
              <button type="button" id="tyt-tab-preview" role="tab" aria-controls="tyt-panel" aria-selected="${this.activeTab === 'preview'}" tabindex="${this.activeTab === 'preview' ? '0' : '-1'}" class="tyt-tab ${this.activeTab === 'preview' ? 'active' : ''}" data-tab="preview" data-cursor="pointer">Ray &amp; Spectrum</button>
              <button type="button" id="tyt-tab-yt_script" role="tab" aria-controls="tyt-panel" aria-selected="${this.activeTab === 'yt_script'}" tabindex="${this.activeTab === 'yt_script' ? '0' : '-1'}" class="tyt-tab ${this.activeTab === 'yt_script' ? 'active' : ''}" data-tab="yt_script" data-cursor="pointer">run_yt_trident.py</button>
              <button type="button" id="tyt-tab-salsa_script" role="tab" aria-controls="tyt-panel" aria-selected="${this.activeTab === 'salsa_script'}" tabindex="${this.activeTab === 'salsa_script' ? '0' : '-1'}" class="tyt-tab ${this.activeTab === 'salsa_script' ? 'active' : ''}" data-tab="salsa_script" data-cursor="pointer">run_salsa_catalog.py</button>
              <button type="button" id="tyt-tab-bibtex" role="tab" aria-controls="tyt-panel" aria-selected="${this.activeTab === 'bibtex'}" tabindex="${this.activeTab === 'bibtex' ? '0' : '-1'}" class="tyt-tab ${this.activeTab === 'bibtex' ? 'active' : ''}" data-tab="bibtex" data-cursor="pointer">BibTeX</button>
              <button type="button" id="tyt-tab-lab" role="tab" aria-controls="tyt-panel-lab" aria-selected="${this.activeTab === 'lab'}" tabindex="${this.activeTab === 'lab' ? '0' : '-1'}" class="tyt-tab ${this.activeTab === 'lab' ? 'active' : ''}" data-tab="lab" data-cursor="pointer" data-tooltip="Runs yt and Trident itself on your simulation snapshot or ray">Your data</button>
            </div>
            <div class="tyt-panel" id="tyt-panel" role="tabpanel" aria-labelledby="tyt-tab-${this.activeTab === 'lab' ? 'preview' : this.activeTab}" tabindex="0" data-role="panel"${this.activeTab === 'lab' ? ' hidden' : ''}></div>
            <div class="tyt-panel" id="tyt-panel-lab" role="tabpanel" aria-labelledby="tyt-tab-lab" tabindex="0" data-role="lab-panel"${this.activeTab === 'lab' ? '' : ' hidden'}></div>
          </section>
        </div>
      </div>
    `;

    this.updateEngineBadge();
    const rtSlot = this.el.querySelector<HTMLElement>('[data-tyt-realtools-slot]');
    if (rtSlot) {
      rtSlot.appendChild(this.ensureRealToolsBar().el);
    }

    this.el.querySelector('[data-act="run"]')?.addEventListener('click', () => {
      void this.runToolkit();
    });
    this.el.querySelector('[data-act="close"]')?.addEventListener('click', () => {
      this.close();
    });
    this.el.querySelector('[data-act="popout"]')?.addEventListener('click', () => {
      if (this.opts.onPopOut) {
        this.opts.onPopOut();
      } else {
        workspaceRouter.popOutToolkit('trident-yt');
      }
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.tab as ActiveTab;
        if (!next || next === this.activeTab) return;
        this.setActiveTab(next);
      });
    });

    this.renderSidebar();
    this.renderPanel();
  }

  private renderSidebar(): void {
    const sidebar = this.el.querySelector<HTMLElement>('[data-role="sidebar"]');
    if (!sidebar) return;

    const simOptions = SIM_CODES.map(
      (c) => `<option value="${escapeHtml(c)}" ${this.req.sim_code === c ? 'selected' : ''}>${escapeHtml(c)}</option>`,
    ).join('');

    const instOptions = INSTRUMENTS.map(
      (ins) =>
        `<option value="${escapeHtml(ins)}" ${this.req.instrument === ins ? 'selected' : ''}>${escapeHtml(ins)}</option>`,
    ).join('');

    const ionChips = ALL_IONS.map((ion) => {
      const active = this.req.ions.includes(ion);
      return `<button type="button" class="tyt-chip ${active ? 'active' : ''}" aria-pressed="${active}" data-ion="${escapeHtml(ion)}" data-cursor="pointer">${escapeHtml(ion)}</button>`;
    }).join('');

    sidebar.innerHTML = `
      <div class="tyt-section">
        <div class="tyt-section-title">Simulation Code</div>
        <div class="tyt-field">
          <label for="tyt-sim-code">Code / yt Frontend</label>
          <select id="tyt-sim-code" class="tyt-select" data-cursor="pointer">${simOptions}</select>
        </div>
        <div class="tyt-field">
          <label for="tyt-snap-path">Snapshot Path (optional)</label>
          <input id="tyt-snap-path" class="tyt-input" type="text" placeholder="Auto default per code" value="${escapeHtml(this.req.snapshot_path ?? '')}" />
        </div>
      </div>

      <div class="tyt-section">
        <div class="tyt-section-title">Sightline &amp; Halo</div>
        <div class="tyt-field">
          <label>Start (x₀, y₀, z₀) [0, 1]</label>
          <div class="tyt-grid-3">
            <input data-coord="s0" aria-label="Ray start x" class="tyt-input" type="number" step="0.01" min="0" max="1" value="${this.req.ray_start[0]}" />
            <input data-coord="s1" aria-label="Ray start y" class="tyt-input" type="number" step="0.01" min="0" max="1" value="${this.req.ray_start[1]}" />
            <input data-coord="s2" aria-label="Ray start z" class="tyt-input" type="number" step="0.01" min="0" max="1" value="${this.req.ray_start[2]}" />
          </div>
        </div>
        <div class="tyt-field">
          <label>End (x₁, y₁, z₁) [0, 1]</label>
          <div class="tyt-grid-3">
            <input data-coord="e0" aria-label="Ray end x" class="tyt-input" type="number" step="0.01" min="0" max="1" value="${this.req.ray_end[0]}" />
            <input data-coord="e1" aria-label="Ray end y" class="tyt-input" type="number" step="0.01" min="0" max="1" value="${this.req.ray_end[1]}" />
            <input data-coord="e2" aria-label="Ray end z" class="tyt-input" type="number" step="0.01" min="0" max="1" value="${this.req.ray_end[2]}" />
          </div>
        </div>
        <div class="tyt-grid-2">
          <div class="tyt-field">
            <label for="tyt-b">Impact b (kpc)</label>
            <input id="tyt-b" class="tyt-input" type="number" step="5" min="0" max="2500" value="${this.req.impact_param_kpc}" />
          </div>
          <div class="tyt-field">
            <label for="tyt-r200">R<sub>200c</sub> (kpc)</label>
            <input id="tyt-r200" class="tyt-input" type="number" step="5" min="10" max="3000" value="${this.req.r200_kpc}" />
          </div>
        </div>
        <div class="tyt-grid-2">
          <div class="tyt-field">
            <label for="tyt-m200">log<sub>10</sub>(M<sub>200c</sub> / M<sub>&#9737;</sub>)</label>
            <input id="tyt-m200" class="tyt-input" type="number" step="0.1" min="9.0" max="15.5" value="${this.req.log_m200_msun}" />
          </div>
          <div class="tyt-field">
            <label for="tyt-z">Redshift z</label>
            <input id="tyt-z" class="tyt-input" type="number" step="0.05" min="0" max="10" value="${this.req.redshift}" />
          </div>
        </div>
      </div>

      <div class="tyt-section">
        <div class="tyt-section-title">Trident Instrument LSF</div>
        <div class="tyt-grid-2">
          <div class="tyt-field">
            <label for="tyt-inst">Instrument</label>
            <select id="tyt-inst" class="tyt-select" data-cursor="pointer">${instOptions}</select>
          </div>
          <div class="tyt-field">
            <label for="tyt-snr">Target S/N</label>
            <input id="tyt-snr" class="tyt-input" type="number" step="2" min="1" max="500" value="${this.req.snr}" />
          </div>
        </div>
        <div class="tyt-field">
          <label>Ions (first ion = spectrum preview)</label>
          <div class="tyt-ion-chips">${ionChips}</div>
        </div>
      </div>

      <div class="tyt-section">
        <div class="tyt-section-title">yt Plot &amp; SALSA Catalog</div>
        <div class="tyt-grid-2">
          <div class="tyt-field">
            <label for="tyt-plot-type">Plot Type</label>
            <select id="tyt-plot-type" class="tyt-select" data-cursor="pointer">
              <option value="projection" ${this.req.plot.plot_type === 'projection' ? 'selected' : ''}>ProjectionPlot</option>
              <option value="slice" ${this.req.plot.plot_type === 'slice' ? 'selected' : ''}>SlicePlot</option>
              <option value="phase_plot" ${this.req.plot.plot_type === 'phase_plot' ? 'selected' : ''}>PhasePlot</option>
            </select>
          </div>
          <div class="tyt-field">
            <label for="tyt-plot-field">Field</label>
            <select id="tyt-plot-field" class="tyt-select" data-cursor="pointer">
              <option value="density" ${this.req.plot.field === 'density' ? 'selected' : ''}>density</option>
              <option value="temperature" ${this.req.plot.field === 'temperature' ? 'selected' : ''}>temperature</option>
              <option value="metallicity" ${this.req.plot.field === 'metallicity' ? 'selected' : ''}>metallicity</option>
            </select>
          </div>
        </div>
        <div class="tyt-grid-2">
          <div class="tyt-field">
            <label for="tyt-salsa-n">SALSA Sightlines</label>
            <input id="tyt-salsa-n" class="tyt-input" type="number" step="5" min="1" max="500" value="${this.req.salsa.n_sightlines}" />
          </div>
          <div class="tyt-field">
            <label for="tyt-salsa-method">Extractor</label>
            <select id="tyt-salsa-method" class="tyt-select" data-cursor="pointer">
              <option value="spice" ${this.req.salsa.absorber_method === 'spice' ? 'selected' : ''}>SPICE</option>
              <option value="simple" ${this.req.salsa.absorber_method === 'simple' ? 'selected' : ''}>Simple</option>
            </select>
          </div>
        </div>
      </div>
    `;

    // Bind control listeners
    sidebar.querySelector<HTMLSelectElement>('#tyt-sim-code')?.addEventListener('change', (e) => {
      this.req.sim_code = (e.target as HTMLSelectElement).value as SimCodeId;
      void this.runToolkit();
    });
    sidebar.querySelector<HTMLInputElement>('#tyt-snap-path')?.addEventListener('change', (e) => {
      const val = (e.target as HTMLInputElement).value.trim();
      this.req.snapshot_path = val || undefined;
      void this.runToolkit();
    });
    const parseFiniteInput = (inp: HTMLInputElement | null): number | null => {
      if (!inp) return null;
      const raw = inp.value.trim();
      if (!raw) return null;
      const v = Number(raw);
      return Number.isFinite(v) ? v : null;
    };
    sidebar.querySelectorAll<HTMLInputElement>('[data-coord]').forEach((inp) => {
      inp.addEventListener('change', () => {
        const key = inp.dataset.coord;
        const v = parseFiniteInput(inp);
        if (v === null) return;
        if (key === 's0') this.req.ray_start[0] = v;
        if (key === 's1') this.req.ray_start[1] = v;
        if (key === 's2') this.req.ray_start[2] = v;
        if (key === 'e0') this.req.ray_end[0] = v;
        if (key === 'e1') this.req.ray_end[1] = v;
        if (key === 'e2') this.req.ray_end[2] = v;
        void this.runToolkit();
      });
    });
    sidebar.querySelector<HTMLInputElement>('#tyt-b')?.addEventListener('change', (e) => {
      const v = parseFiniteInput(e.target as HTMLInputElement);
      if (v === null) return;
      this.req.impact_param_kpc = v;
      void this.runToolkit();
    });
    sidebar.querySelector<HTMLInputElement>('#tyt-r200')?.addEventListener('change', (e) => {
      const v = parseFiniteInput(e.target as HTMLInputElement);
      if (v === null) return;
      this.req.r200_kpc = v;
      void this.runToolkit();
    });
    sidebar.querySelector<HTMLInputElement>('#tyt-m200')?.addEventListener('change', (e) => {
      const v = parseFiniteInput(e.target as HTMLInputElement);
      if (v === null) return;
      this.req.log_m200_msun = v;
      void this.runToolkit();
    });
    sidebar.querySelector<HTMLInputElement>('#tyt-z')?.addEventListener('change', (e) => {
      const v = parseFiniteInput(e.target as HTMLInputElement);
      if (v === null) return;
      this.req.redshift = v;
      void this.runToolkit();
    });
    sidebar.querySelector<HTMLSelectElement>('#tyt-inst')?.addEventListener('change', (e) => {
      this.req.instrument = (e.target as HTMLSelectElement).value as InstrumentLsfId;
      void this.runToolkit();
    });
    sidebar.querySelector<HTMLInputElement>('#tyt-snr')?.addEventListener('change', (e) => {
      const v = parseFiniteInput(e.target as HTMLInputElement);
      if (v === null) return;
      this.req.snr = v;
      void this.runToolkit();
    });
    sidebar.querySelectorAll<HTMLButtonElement>('[data-ion]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const ion = btn.dataset.ion;
        if (!ion) return;
        if (this.req.ions.includes(ion)) {
          if (this.req.ions.length > 1) {
            this.req.ions = this.req.ions.filter((x) => x !== ion);
          }
        } else {
          this.req.ions = [...this.req.ions, ion];
        }
        this.renderSidebar();
        void this.runToolkit();
      });
    });
    sidebar.querySelector<HTMLSelectElement>('#tyt-plot-type')?.addEventListener('change', (e) => {
      this.req.plot.plot_type = (e.target as HTMLSelectElement).value as YtPlotTypeId;
      void this.runToolkit();
    });
    sidebar.querySelector<HTMLSelectElement>('#tyt-plot-field')?.addEventListener('change', (e) => {
      this.req.plot.field = (e.target as HTMLSelectElement).value;
      void this.runToolkit();
    });
    sidebar.querySelector<HTMLInputElement>('#tyt-salsa-n')?.addEventListener('change', (e) => {
      const v = parseFiniteInput(e.target as HTMLInputElement);
      if (v === null) return;
      this.req.salsa.n_sightlines = Math.max(1, Math.min(500, Math.round(v)));
      void this.runToolkit();
    });
    sidebar.querySelector<HTMLSelectElement>('#tyt-salsa-method')?.addEventListener('change', (e) => {
      this.req.salsa.absorber_method = (e.target as HTMLSelectElement).value as 'spice' | 'simple';
      void this.runToolkit();
    });
  }

  private renderPanel(): void {
    if (this.activeTab === 'lab') return;
    const panel = this.el.querySelector<HTMLElement>('[data-role="panel"]');
    if (!panel) return;

    if (this.errorMsg) {
      panel.innerHTML = `<div class="tyt-error" role="alert" aria-live="assertive">${escapeHtml(this.errorMsg)}</div>`;
      return;
    }

    if (!this.result) {
      panel.innerHTML = this.loading
        ? renderSkeletonCardStack({
            label: 'Loading yt, Trident, and SALSA synthetic sightline telemetry',
            cards: [
              { titleWidth: 44, lineWidths: [82, 60], compact: true },
              { titleWidth: 38, lineWidths: [76, 54], compact: true },
              { titleWidth: 50, lineWidths: [70], compact: true },
            ],
          })
        : '<div class="tyt-subtitle">Click Run Preview to generate.</div>';
      return;
    }

    const r = this.result;

    if (this.activeTab === 'yt_script') {
      this.renderScriptTab(panel, 'run_yt_trident.py', r.run_yt_trident_py);
      return;
    }
    if (this.activeTab === 'salsa_script') {
      this.renderScriptTab(panel, 'run_salsa_catalog.py', r.run_salsa_catalog_py);
      return;
    }
    if (this.activeTab === 'bibtex') {
      this.renderScriptTab(panel, 'trident_yt_salsa.bib', r.bibtex);
      return;
    }

    const ionRows = r.ion_summaries
      .map(
        (ion) => `
        <tr>
          <td>${escapeHtml(ion.ion)} (${ion.rest_wave_angstrom.toFixed(1)} &#8491;)</td>
          <td>${ion.obs_wave_angstrom.toFixed(1)} &#8491;</td>
          <td>${ion.log_n_cm2.toFixed(2)}</td>
          <td>${ion.ew_rest_ma.toFixed(1)}</td>
          <td>${ion.v_cen_kms >= 0 ? '+' : ''}${ion.v_cen_kms.toFixed(1)}</td>
          <td>${ion.dv90_kms.toFixed(1)}</td>
          <td>${ion.in_instrument_band ? 'In Band' : 'Out of Band'}</td>
        </tr>`,
      )
      .join('');

    const upRes =
      this.upstreamResult?.engine_mode === 'upstream' && this.upstreamResult.result
        ? (this.upstreamResult.result as Record<string, unknown>)
        : null;
    const upSpec =
      upRes && typeof upRes.spectrum === 'object' && upRes.spectrum !== null
        ? (upRes.spectrum as Record<string, unknown>)
        : null;

    const kpi1Label = upRes ? 'Upstream Engine' : 'yt Frontend';
    const kpi1Val = upRes
      ? `${String(upRes.engine ?? 'yt')} (yt ${String(upRes.yt_version ?? '')})`.trim()
      : r.sim_meta.yt_frontend;
    const kpi2Label = upRes ? 'Upstream Ray / log N(H)' : 'Impact Parameter b / R<sub>200c</sub>';
    const kpi2Val = upRes
      ? `${Number(upRes.ray_length_kpc ?? 0).toFixed(1)} kpc, log N = ${upRes.log10_h_col_dens_cm2 != null ? Number(upRes.log10_h_col_dens_cm2).toFixed(2) : 'n/a'}`
      : `${r.impact_param_kpc.toFixed(0)} kpc (${r.b_over_r200.toFixed(2)})`;
    const kpi3Label = upRes ? 'Mean T (Upstream)' : 'Instrument LSF';
    const kpi3Val = upRes
      ? (upRes.mean_temperature_k != null ? `${Number(upRes.mean_temperature_k).toExponential(2)} K` : 'n/a')
      : `${r.instrument_spec.lsf_fwhm_kms.toFixed(1)} km s<sup>&#8722;1</sup>`;
    const kpi4Label = upRes ? 'Ray Cells (Upstream)' : `SALSA Components${quantityNote(r, 'salsa_absorbers')}`;
    const kpi4Val = upRes
      ? `${Number(upRes.ray_n_cells ?? 0)}`
      : `${r.salsa_absorbers.length}`;

    const specLineLabel = upSpec ? String(upSpec.trident_line ?? r.spectrum.trident_line) : r.spectrum.trident_line;
    const specObsWave = upSpec ? Number(upSpec.obs_wave_angstrom ?? r.spectrum.obs_wave_angstrom) : r.spectrum.obs_wave_angstrom;
    const specSnr = upSpec ? Number(upSpec.snr ?? r.spectrum.snr) : r.spectrum.snr;
    const specFwhm = upSpec ? Number(upSpec.lsf_fwhm_kms ?? r.spectrum.lsf_fwhm_kms) : r.spectrum.lsf_fwhm_kms;
    const specSourceTag = upSpec ? 'Upstream Trident Spectrum' : 'Synthetic Trident Spectrum';

    const uploadBanner = this.uploadedDataset
      ? `<div class="tyt-subtitle" data-role="upload-status">Active upload: ${escapeHtml(this.uploadedDataset.filename)} (${escapeHtml(this.uploadedDataset.format)}, ${this.uploadedDataset.row_count} rows)</div>`
      : '';

    panel.innerHTML = `
      ${uploadBanner}
      <div class="tyt-kpi-row">
        <div class="tyt-kpi">
          <div class="tyt-kpi-label">${kpi1Label}</div>
          <div class="tyt-kpi-val">${escapeHtml(kpi1Val)}</div>
        </div>
        <div class="tyt-kpi">
          <div class="tyt-kpi-label">${kpi2Label}</div>
          <div class="tyt-kpi-val">${escapeHtml(kpi2Val)}</div>
        </div>
        <div class="tyt-kpi">
          <div class="tyt-kpi-label">${kpi3Label}</div>
          <div class="tyt-kpi-val">${kpi3Val}</div>
        </div>
        <div class="tyt-kpi">
          <div class="tyt-kpi-label">${kpi4Label}</div>
          <div class="tyt-kpi-val">${escapeHtml(kpi4Val)}</div>
        </div>
      </div>

      <div class="tyt-canvas-card">
        <div class="tyt-canvas-head">
          <span>${specSourceTag}: ${escapeHtml(specLineLabel)} (&#955;<sub>obs</sub> = ${specObsWave.toFixed(2)} &#8491;)</span>
          <span>S/N = ${specSnr.toFixed(0)}, FWHM = ${specFwhm.toFixed(1)} km s<sup>&#8722;1</sup></span>
        </div>
        <canvas role="img" class="tyt-canvas" data-canvas="spectrum" data-cursor="crosshair" width="880" height="195" aria-label="Trident Yt spectrum plot"></canvas>
      </div>

      <div class="tyt-split-row">
        <div class="tyt-canvas-card">
          <div class="tyt-canvas-head">
            <span data-quantity="ray_samples">Light-Ray Thermodynamic Profile</span>
            <span>log<sub>10</sub>(n<sub>H</sub> / cm<sup>&#8722;3</sup>) &amp; log<sub>10</sub>(T / K)</span>
          </div>
          <canvas role="img" class="tyt-canvas" data-canvas="ray" data-cursor="crosshair" width="480" height="190" aria-label="Trident Yt ray plot"></canvas>
        </div>
        <div class="tyt-canvas-card">
          <div class="tyt-canvas-head">
            <span data-quantity="preview_map">yt ${escapeHtml(r.preview_map.plot_type)} (${escapeHtml(r.preview_map.field)})</span>
            <span>${escapeHtml(r.preview_map.colorbar_label)}</span>
          </div>
          <canvas role="img" class="tyt-canvas" data-canvas="map" data-cursor="crosshair" width="320" height="190" aria-label="Trident Yt 2D spatial map plot"></canvas>
        </div>
      </div>

      <div class="tyt-table-wrap">
        <table class="tyt-table">
          <thead>
            <tr>
              <th>Ion Transition</th>
              <th>&#955;<sub>obs</sub></th>
              <th>log<sub>10</sub>(N / cm<sup>&#8722;2</sup>)</th>
              <th data-quantity="ion_summaries">W<sub>r</sub> (m&#8491;)</th>
              <th>v<sub>cen</sub> (km s<sup>&#8722;1</sup>)</th>
              <th>&#916;v<sub>90</sub> (km s<sup>&#8722;1</sup>)</th>
              <th>Band</th>
            </tr>
          </thead>
          <tbody>${ionRows}</tbody>
        </table>
      </div>
    `;

    if (!upRes) markQuantities(panel, r);
    requestAnimationFrame(() => this.drawCanvases());
  }

  private renderScriptTab(panel: HTMLElement, filename: string, content: string): void {
    panel.innerHTML = `
      <div class="tyt-code-toolbar">
        <span class="tyt-subtitle">${escapeHtml(filename)}</span>
        <div class="tyt-header-actions">
          <button type="button" class="tyt-btn" data-act="copy-code" data-cursor="pointer">Copy</button>
          <button type="button" class="tyt-btn tyt-btn-primary" data-act="dl-code" data-cursor="pointer">Download ${escapeHtml(filename)}</button>
        </div>
      </div>
      <pre class="tyt-code-pre" tabindex="0"><code>${escapeHtml(content)}</code></pre>
    `;

    panel.querySelector('[data-act="copy-code"]')?.addEventListener('click', () => {
      void copyTextToClipboard(content).then((ok) => {
        this.opts.onNotify?.(ok ? `Copied ${filename}` : 'Copy unavailable');
      });
    });
    panel.querySelector('[data-act="dl-code"]')?.addEventListener('click', () => {
      downloadTextFile(content, filename);
      this.opts.onNotify?.(`Downloaded ${filename}`);
    });
  }

  private drawCanvases(): void {
    if (!this.result) return;
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    const bg = isLight ? '#ebebe5' : '#07080b';
    const grid = isLight ? 'rgba(17,19,24,0.12)' : 'rgba(255,255,255,0.09)';
    const text = isLight ? '#2c313c' : '#c0c6d2';
    const accent = isLight ? '#9a6508' : '#f2cf80';
    const cyan = isLight ? '#0369a1' : '#38bdf8';
    const coral = isLight ? '#be123c' : '#fb7185';

    this.drawSpectrumCanvas(bg, grid, text, accent, cyan);
    this.drawRayCanvas(bg, grid, text, cyan, coral);
    this.drawMapCanvas(bg, text, accent);
  }

  private drawSpectrumCanvas(
    bg: string,
    grid: string,
    text: string,
    accent: string,
    cyan: string,
  ): void {
    const canvas = this.el.querySelector<HTMLCanvasElement>('[data-canvas="spectrum"]');
    if (!canvas || !this.result) return;
    const setup = prepareHiDpiCanvas(canvas, { minSize: 16 });
    if (!setup) return;
    const { ctx, w, h } = setup;
    const padL = 46;
    const padR = 16;
    const padT = 14;
    const padB = 36;
    const pw = w - padL - padR;
    const ph = h - padT - padB;

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    const upRes =
      this.upstreamResult?.engine_mode === 'upstream' && this.upstreamResult.result
        ? (this.upstreamResult.result as Record<string, unknown>)
        : null;
    const upSpec =
      upRes && typeof upRes.spectrum === 'object' && upRes.spectrum !== null
        ? (upRes.spectrum as {
            velocity_kms?: number[];
            flux_convolved?: number[];
            flux_noisy?: number[];
          })
        : null;
    const useUpstreamSpec =
      Array.isArray(upSpec?.velocity_kms) &&
      upSpec.velocity_kms.length >= 2 &&
      Array.isArray(upSpec.flux_convolved) &&
      Array.isArray(upSpec.flux_noisy);

    const velocityKms = useUpstreamSpec ? upSpec!.velocity_kms! : this.result.spectrum.velocity_kms;
    const fluxNoisy = useUpstreamSpec ? upSpec!.flux_noisy! : this.result.spectrum.flux_noisy;
    const fluxConvolved = useUpstreamSpec ? upSpec!.flux_convolved! : this.result.spectrum.flux_convolved;

    const n = velocityKms.length;
    if (n < 2) return;
    const vMin = velocityKms[0];
    const vMax = velocityKms[n - 1];
    const vSpan = Math.abs(vMax - vMin) > 1e-9 ? vMax - vMin : 1.0;
    const xOf = (v: number) => padL + ((v - vMin) / vSpan) * pw;
    const yOf = (f: number) => padT + (1 - Math.max(-0.1, Math.min(1.2, f)) / 1.2) * ph;

    // Grid
    ctx.strokeStyle = grid;
    ctx.lineWidth = 1;
    for (const f of [0, 0.5, 1.0]) {
      const y = yOf(f);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + pw, y);
      ctx.stroke();
    }
    for (const v of [-400, -200, 0, 200, 400]) {
      const x = xOf(v);
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + ph);
      ctx.stroke();
    }

    // Noisy flux step trace
    ctx.strokeStyle = cyan;
    ctx.lineWidth = 1.15;
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const x = xOf(velocityKms[i]);
      const y = yOf(fluxNoisy[i]);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // LSF-convolved model trace
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const x = xOf(velocityKms[i]);
      const y = yOf(fluxConvolved[i]);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // Axis labels
    ctx.fillStyle = text;
    ctx.font = `11px ${UI_MONO}`;
    ctx.textAlign = 'right';
    ctx.fillText('1.0', padL - 6, yOf(1.0) + 4);
    ctx.fillText('0.5', padL - 6, yOf(0.5) + 4);
    ctx.fillText('0.0', padL - 6, yOf(0.0) + 4);
    ctx.textAlign = 'center';
    for (const v of [-400, -200, 0, 200, 400]) {
      ctx.fillText(`${v}`, xOf(v), padT + ph + 13);
    }
    ctx.fillText('Velocity (km/s)', padL + pw * 0.5, h - 6);
  }

  private drawRayCanvas(
    bg: string,
    grid: string,
    text: string,
    cyan: string,
    coral: string,
  ): void {
    const canvas = this.el.querySelector<HTMLCanvasElement>('[data-canvas="ray"]');
    if (!canvas || !this.result) return;
    const setup = prepareHiDpiCanvas(canvas, { minSize: 16 });
    if (!setup) return;
    const { ctx, w, h } = setup;
    const padL = 42;
    const padR = 42;
    const padT = 14;
    const padB = 26;
    const pw = w - padL - padR;
    const ph = h - padT - padB;

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    const upRes =
      this.upstreamResult?.engine_mode === 'upstream' && this.upstreamResult.result
        ? (this.upstreamResult.result as Record<string, unknown>)
        : null;
    const upSamples =
      upRes && Array.isArray(upRes.ray_samples) && upRes.ray_samples.length >= 2
        ? (upRes.ray_samples as Array<{ l_kpc: number; log_nh_cm3: number; log_t_k: number }>)
        : null;
    const samples = upSamples ?? this.result.ray_samples;
    if (samples.length < 2) return;
    const lMin = samples[0].l_kpc;
    const lMax = samples[samples.length - 1].l_kpc;
    const lSpan = Math.abs(lMax - lMin) > 1e-9 ? lMax - lMin : 1.0;
    const xOf = (l: number) => padL + ((l - lMin) / lSpan) * pw;
    const yNh = (nh: number) => padT + (1 - (nh - -7.0) / 6.5) * ph;
    const yT = (t: number) => padT + (1 - (t - 3.5) / 4.0) * ph;

    ctx.strokeStyle = grid;
    ctx.lineWidth = 1;
    for (let k = 0; k <= 4; k++) {
      const y = padT + (k / 4) * ph;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + pw, y);
      ctx.stroke();
    }

    // log10(n_H)
    ctx.strokeStyle = cyan;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    samples.forEach((s, i) => {
      const x = xOf(s.l_kpc);
      const y = Math.max(padT, Math.min(padT + ph, yNh(s.log_nh_cm3)));
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // log10(T)
    ctx.strokeStyle = coral;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    samples.forEach((s, i) => {
      const x = xOf(s.l_kpc);
      const y = Math.max(padT, Math.min(padT + ph, yT(s.log_t_k)));
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    ctx.font = `10px ${UI_MONO}`;
    drawMathText(ctx, 'n_H', 4, padT + 10, { align: 'left', color: cyan });
    ctx.fillStyle = cyan;
    ctx.textAlign = 'right';
    for (const nhTick of [-1, -3, -5, -7]) {
      const yt = yNh(nhTick);
      if (yt >= padT && yt <= padT + ph + 2) {
        ctx.fillText(`${nhTick}`, padL - 4, yt + 3);
      }
    }
    ctx.fillStyle = coral;
    ctx.textAlign = 'left';
    for (const tTick of [7.5, 5.5, 3.5]) {
      const yt = yT(tTick);
      if (yt >= padT && yt <= padT + ph + 2) {
        ctx.fillText(tTick.toFixed(1), padL + pw + 4, yt + 3);
      }
    }
    ctx.textAlign = 'right';
    ctx.fillText('T (K)', w - 4, padT + 10);
    ctx.fillStyle = text;
    ctx.textAlign = 'left';
    ctx.fillText(lMin.toFixed(0), padL, padT + ph + 11);
    ctx.textAlign = 'center';
    ctx.fillText('Sightline l (kpc)', padL + pw * 0.5, h - 4);
    ctx.textAlign = 'right';
    ctx.fillText(lMax.toFixed(0), padL + pw, padT + ph + 11);
  }

  private drawMapCanvas(bg: string, text: string, accent: string): void {
    const canvas = this.el.querySelector<HTMLCanvasElement>('[data-canvas="map"]');
    if (!canvas || !this.result) return;
    const setup = prepareHiDpiCanvas(canvas, { minSize: 16 });
    if (!setup) return;
    const { ctx, w, h } = setup;
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    const m = this.result.preview_map;
    const padL = 38;
    const padR = 38;
    const padT = 10;
    const padB = 28;
    const pw = w - padL - padR;
    const ph = h - padT - padB;
    const cellW = pw / m.nx;
    const cellH = ph / m.ny;
    const span = Math.max(1e-6, m.v_max - m.v_min);

    for (let iy = 0; iy < m.ny; iy++) {
      for (let ix = 0; ix < m.nx; ix++) {
        const val = m.values[iy * m.nx + ix];
        const t = (val - m.v_min) / span;
        const [r, g, b] = viridisRgb(t);
        ctx.fillStyle = `rgb(${r},${g},${b})`;
        ctx.fillRect(padL + ix * cellW, padT + (m.ny - 1 - iy) * cellH, Math.ceil(cellW), Math.ceil(cellH));
      }
    }

    // Draw projected sightline ray vector according to active plot.axis (x -> y,z; y -> x,z; z -> x,y)
    if (m.plot_type !== 'phase_plot') {
      const axis = this.req.plot.axis;
      const projCoords = (pt: [number, number, number]): [number, number] => {
        if (axis === 'x') return [pt[1], pt[2]];
        if (axis === 'y') return [pt[0], pt[2]];
        return [pt[0], pt[1]];
      };
      const [u0, v0] = projCoords(this.req.ray_start);
      const [u1, v1] = projCoords(this.req.ray_end);
      const clamp01 = (v: number) => Math.max(0.02, Math.min(0.98, v));
      const x0 = padL + clamp01(u0) * pw;
      const y0 = padT + (1 - clamp01(v0)) * ph;
      const x1 = padL + clamp01(u1) * pw;
      const y1 = padT + (1 - clamp01(v1)) * ph;
      ctx.strokeStyle = accent;
      ctx.lineWidth = 2;
      ctx.beginPath();
      if (Math.hypot(x1 - x0, y1 - y0) < 3) {
        // Ray is parallel to projection axis: draw a pierce-point crosshair
        ctx.moveTo(x0 - 5, y0);
        ctx.lineTo(x0 + 5, y0);
        ctx.moveTo(x0, y0 - 5);
        ctx.lineTo(x0, y0 + 5);
      } else {
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
      }
      ctx.stroke();
    }

    // Compact vertical colorbar strip with numeric v_min / v_max labels
    const cbX = padL + pw + 6;
    const cbW = 6;
    for (let k = 0; k < 24; k++) {
      const frac = k / 23;
      const [r, g, b] = viridisRgb(1 - frac);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(cbX, padT + frac * ph, cbW, Math.ceil(ph / 23));
    }

    ctx.fillStyle = text;
    ctx.font = `9.5px ${UI_MONO}`;
    ctx.textAlign = 'left';
    ctx.fillText(m.v_max.toFixed(1), cbX + cbW + 3, padT + 8);
    ctx.fillText(m.v_min.toFixed(1), cbX + cbW + 3, padT + ph);
    ctx.textAlign = 'right';
    ctx.fillText(m.y_max.toFixed(0), padL - 4, padT + 8);
    ctx.fillText(m.y_min.toFixed(0), padL - 4, padT + ph);
    ctx.textAlign = 'left';
    ctx.fillText(m.x_min.toFixed(0), padL, padT + ph + 10);
    ctx.textAlign = 'right';
    ctx.fillText(m.x_max.toFixed(0), padL + pw, padT + ph + 10);
    ctx.textAlign = 'center';
    ctx.fillText(m.x_label, padL + pw * 0.5, h - 4);
  }
}
