import { API_BASE } from '../api/client';
import { copyTextToClipboard } from '../lib/kinematics';
import { store } from '../state/store';
import { escapeHtml } from '../utils/mathFormat';
import { safeFixed } from '../utils/safeFormat';
import { iconSvg } from './IconSprite';

import { downloadTextFile } from '../lib/exportUtils';
import { UI_SANS, UI_MONO } from '../utils/typography';
import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { consumeEscapeEvent } from '../lib/modalOverlayGuard';
import { bindRovingTablist } from '../lib/rovingTablist';
import { LabView } from './LabView';
import { Wave3dRealToolsBar } from '../lib/wave3dRealTools';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
type TempDiagId = 'oiii4363_5007' | 'nii5755_6584';
type DensityDiagId = 'sii6716_6731' | 'oii3729_3726' | 'ariv4711_4740';
type PynebPresetId = 'orion' | 'izw18' | 'ngc7027' | 'm101_ngc5471';
type PynebTabId = 'lab' | 'diagnostics' | 'abundances' | 'script';
type PynebEngineMode = 'native_rust' | 'external_pyneb';

export interface PynebExternalEngineStatus {
  available: boolean;
  python_executable: string | null;
  pyneb_version: string | null;
  default_engine: string;
  message: string;
}

interface PynebRequest {
  preset: string;
  engine_mode: PynebEngineMode;
  primary_temp_diag: TempDiagId;
  primary_density_diag: DensityDiagId;
  ratio_o3_4363_5007: number;
  ratio_n2_5755_6584: number;
  ratio_s2_6716_6731: number;
  ratio_o2_3729_3726: number;
  ratio_ar4_4711_4740: number;
  flux_o3_5007_hb: number;
  flux_o2_3727_hb: number;
  flux_n2_6584_hb: number;
  flux_s2_6724_hb: number;
  flux_he2_4686_hb: number;
  grid_points: number;
}

interface DiagnosticCurve {
  id: string;
  label: string;
  kind: string;
  observed_ratio: number;
  log_ne: number[];
  te_k: number[];
}

interface CrossIntersection {
  temp_diag: string;
  density_diag: string;
  te_k: number;
  ne_cm3: number;
  log_ne: number;
  iterations: number;
  is_primary: boolean;
}

interface IonicAbundanceRow {
  ion: string;
  line_label: string;
  flux_over_hb: number;
  te_used_k: number;
  ne_used_cm3: number;
  emissivity_ratio: number;
  abundance_x_over_h: number;
  log12_x_over_h: number;
}

interface TotalAbundanceSummary {
  o_plus_over_h: number;
  o_2plus_over_h: number;
  n_plus_over_h: number;
  s_plus_over_h: number;
  icf_o: number;
  icf_n: number;
  icf_s: number;
  o_over_h: number;
  log12_o_h: number;
  n_over_h: number;
  log12_n_h: number;
  log_n_over_o: number;
  s_over_h: number;
  log12_s_h: number;
  z_over_z_solar: number;
}

interface PynebResponse {
  preset: string;
  engine_used: string;
  external_engine_note?: string | null;
  te_primary_k: number;
  ne_primary_cm3: number;
  log_ne_primary: number;
  te_high_k: number;
  te_low_k: number;
  intersections: CrossIntersection[];
  curves: DiagnosticCurve[];
  ionic_abundances: IonicAbundanceRow[];
  total_abundances: TotalAbundanceSummary;
  run_pyneb_py: string;
  bibtex: string;
}

const PYNEB_PRESETS: Record<PynebPresetId, { label: string; req: PynebRequest }> = {
  orion: {
    label: 'Orion Nebula (M42)',
    req: {
      preset: 'orion',
      engine_mode: 'native_rust',
      primary_temp_diag: 'oiii4363_5007',
      primary_density_diag: 'sii6716_6731',
      ratio_o3_4363_5007: 0.0036,
      ratio_n2_5755_6584: 0.0115,
      ratio_s2_6716_6731: 0.66,
      ratio_o2_3729_3726: 0.62,
      ratio_ar4_4711_4740: 1.15,
      flux_o3_5007_hb: 3.42,
      flux_o2_3727_hb: 1.28,
      flux_n2_6584_hb: 0.58,
      flux_s2_6724_hb: 0.11,
      flux_he2_4686_hb: 0.0,
      grid_points: 40,
    },
  },
  izw18: {
    label: 'I Zw 18 (Metal-Poor)',
    req: {
      preset: 'izw18',
      engine_mode: 'native_rust',
      primary_temp_diag: 'oiii4363_5007',
      primary_density_diag: 'sii6716_6731',
      ratio_o3_4363_5007: 0.0285,
      ratio_n2_5755_6584: 0.029,
      ratio_s2_6716_6731: 1.28,
      ratio_o2_3729_3726: 1.32,
      ratio_ar4_4711_4740: 1.34,
      flux_o3_5007_hb: 2.15,
      flux_o2_3727_hb: 0.36,
      flux_n2_6584_hb: 0.012,
      flux_s2_6724_hb: 0.035,
      flux_he2_4686_hb: 0.02,
      grid_points: 40,
    },
  },
  ngc7027: {
    label: 'NGC 7027 (Planetary Nebula)',
    req: {
      preset: 'ngc7027',
      engine_mode: 'native_rust',
      primary_temp_diag: 'oiii4363_5007',
      primary_density_diag: 'ariv4711_4740',
      ratio_o3_4363_5007: 0.0175,
      ratio_n2_5755_6584: 0.0245,
      ratio_s2_6716_6731: 0.5,
      ratio_o2_3729_3726: 0.43,
      ratio_ar4_4711_4740: 0.58,
      flux_o3_5007_hb: 11.4,
      flux_o2_3727_hb: 0.48,
      flux_n2_6584_hb: 0.92,
      flux_s2_6724_hb: 0.065,
      flux_he2_4686_hb: 0.42,
      grid_points: 40,
    },
  },
  m101_ngc5471: {
    label: 'M101 NGC 5471 (H II)',
    req: {
      preset: 'm101_ngc5471',
      engine_mode: 'native_rust',
      primary_temp_diag: 'oiii4363_5007',
      primary_density_diag: 'oii3729_3726',
      ratio_o3_4363_5007: 0.0128,
      ratio_n2_5755_6584: 0.0185,
      ratio_s2_6716_6731: 1.24,
      ratio_o2_3729_3726: 1.26,
      ratio_ar4_4711_4740: 1.32,
      flux_o3_5007_hb: 6.45,
      flux_o2_3727_hb: 1.12,
      flux_n2_6584_hb: 0.095,
      flux_s2_6724_hb: 0.145,
      flux_he2_4686_hb: 0.0,
      grid_points: 40,
    },
  },
};

function formatIonHtml(ion: string): string {
  switch (ion) {
    case 'O+':
      return 'O<sup>+</sup>/H<sup>+</sup>';
    case 'O2+':
      return 'O<sup>2+</sup>/H<sup>+</sup>';
    case 'N+':
      return 'N<sup>+</sup>/H<sup>+</sup>';
    case 'S+':
      return 'S<sup>+</sup>/H<sup>+</sup>';
    default:
      return escapeHtml(ion);
  }
}

function formatSciHtml(val: number): string {
  if (!Number.isFinite(val) || val <= 0) return '0';
  const exp = Math.floor(Math.log10(val));
  const mant = val / Math.pow(10, exp);
  const expStr = exp < 0 ? `−${Math.abs(exp)}` : `${exp}`;
  return `${mant.toFixed(2)} × 10<sup>${expStr}</sup>`;
}

function injectPynebStyles(): void {
  if (document.querySelector('style[data-pyneb-toolkit-style]')) return;
  const style = document.createElement('style');
  style.setAttribute('data-pyneb-toolkit-style', '1');
  style.textContent = `
    .pyneb-modal-dialog {
      width: min(1120px, 95vw);
      max-height: 90vh;
      display: flex;
      flex-direction: column;
      background: var(--bg-panel, #111622);
      color: var(--text-primary, #f1f5f9);
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.22));
      border-radius: 12px;
      overflow: hidden;
    }
    .pyneb-layout {
      display: grid;
      grid-template-columns: 310px 1fr;
      gap: 16px;
      padding: 16px;
      overflow-y: auto;
      min-height: 540px;
    }
    @media (max-width: 860px) {
      .pyneb-layout { grid-template-columns: 1fr; }
    }
    .pyneb-modal-dialog > .modal-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 10px 12px 0 16px;
    }
    .pyneb-modal-dialog > .modal-header .modal-close {
      min-width: 28px;
      min-height: 28px;
      flex: none;
      border: 0;
      border-radius: 6px;
      background: transparent;
      color: inherit;
      font-size: 20px;
      line-height: 1;
      cursor: pointer;
    }
    .pyneb-modal-dialog > .modal-header .modal-close:hover { background: var(--bg-hover, rgba(148, 163, 184, 0.14)); }
    .pyneb-tabbar { padding: 10px 16px 0; }
    .pyneb-tabbar .pyneb-tabs { margin: 0; }
    .pyneb-layout.pyneb-layout-lab { grid-template-columns: 1fr; }
    .pyneb-layout.pyneb-layout-lab .pyneb-sidebar { display: none; }
    .pyneb-sidebar {
      display: flex;
      flex-direction: column;
      gap: 12px;
      padding: 12px;
      border-radius: 8px;
      background: var(--bg-surface, rgba(15, 23, 42, 0.5));
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
    }
    .pyneb-section-title {
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: var(--text-secondary, #94a3b8);
      margin: 2px 0 4px;
    }
    .pyneb-field-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 8px;
    }
    .pyneb-field {
      display: flex;
      flex-direction: column;
      gap: 4px;
      font-size: 12px;
      color: var(--text-secondary, #cbd5e1);
    }
    .pyneb-field input,
    .pyneb-field select {
      width: 100%;
      padding: 6px 8px;
      border-radius: 6px;
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.28));
      background: var(--bg-panel, #0f172a);
      color: var(--text-primary, #f8fafc);
      font-size: 12px;
      font-family: var(--font-mono);
    }
    .pyneb-main {
      display: flex;
      flex-direction: column;
      gap: 12px;
      min-width: 0;
    }
    .pyneb-kpi-row {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 10px;
    }
    .pyneb-kpi {
      padding: 10px 12px;
      border-radius: 8px;
      background: var(--bg-surface, rgba(15, 23, 42, 0.5));
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
    }
    .pyneb-kpi-label {
      font-size: 11px;
      color: var(--text-secondary, #94a3b8);
      margin-bottom: 4px;
    }
    .pyneb-kpi-value {
      font-size: 16px;
      font-weight: 700;
      color: var(--text-primary, #f8fafc);
      font-variant-numeric: tabular-nums;
    }
    .pyneb-tabs {
      display: flex;
      gap: 6px;
      border-bottom: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
      padding-bottom: 8px;
    }
    .pyneb-tab-btn {
      min-height: 28px;
      padding: 6px 12px;
      border-radius: 6px;
      border: 1px solid transparent;
      background: transparent;
      color: var(--text-secondary, #94a3b8);
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }
    .pyneb-tab-btn.active {
      background: var(--bg-elevated, rgba(56, 189, 248, 0.14));
      border-color: var(--accent-primary-text, #38bdf8);
      color: var(--text-primary, #f8fafc);
    }
    .pyneb-canvas-wrap {
      position: relative;
      height: 360px;
      border-radius: 8px;
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
      overflow: hidden;
    }
    .pyneb-canvas {
      width: 100%;
      height: 100%;
      display: block;
    }
    .pyneb-hover-readout {
      position: absolute;
      top: 10px;
      right: 12px;
      padding: 4px 8px;
      border-radius: 6px;
      font-size: 11px;
      font-family: var(--font-mono);
      background: var(--bg-panel, rgba(15, 23, 42, 0.88));
      color: var(--text-primary, #f8fafc);
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.28));
      pointer-events: none;
    }
    .pyneb-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 12px;
    }
    .pyneb-table th,
    .pyneb-table td {
      text-align: left;
      padding: 8px 10px;
      border-bottom: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.18));
      font-variant-numeric: tabular-nums;
    }
    .pyneb-table th {
      font-size: 11px;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--text-secondary, #94a3b8);
    }
    .pyneb-code {
      margin: 0;
      padding: 12px;
      border-radius: 8px;
      background: var(--bg-surface, #0b101b);
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.2));
      color: var(--text-primary, #e2e8f0);
      font-family: var(--font-mono);
      font-size: 11.5px;
      line-height: 1.45;
      overflow: auto;
      max-height: 290px;
      white-space: pre;
    }
    .pyneb-actions {
      display: flex;
      gap: 8px;
      flex-wrap: wrap;
    }
    .pyneb-btn {
      min-height: 28px;
      padding: 7px 12px;
      border-radius: 6px;
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.3));
      background: var(--bg-elevated, rgba(30, 41, 59, 0.6));
      color: var(--text-primary, #f8fafc);
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }
    .pyneb-btn-primary {
      background: #0369a1;
      border-color: #0369a1;
      color: #ffffff;
    }
    .pyneb-btn-primary:hover {
      background: #075985;
      border-color: #075985;
    }
    .pyneb-btn:focus-visible,
    .pyneb-tab-btn:focus-visible,
    .pyneb-field input:focus-visible,
    .pyneb-field select:focus-visible,
    .pyneb-modal-dialog .modal-close:focus-visible {
      outline: 2px solid var(--accent-primary-text, #38bdf8);
      outline-offset: 2px;
    }
    .pyneb-engine-badge {
      display: inline-flex;
      align-items: center;
      padding: 3px 9px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 600;
      font-family: var(--font-mono);
      background: rgba(56, 189, 248, 0.14);
      border: 1px solid rgba(56, 189, 248, 0.35);
      color: #bae6fd;
      white-space: nowrap;
    }
    [data-theme='light'] .pyneb-engine-badge {
      background: #e0f2fe;
      border-color: #0369a1;
      color: #0c4a6e;
    }
    .pyneb-engine-badge.is-fallback {
      background: rgba(245, 158, 11, 0.16);
      border-color: rgba(245, 158, 11, 0.45);
      color: #fde68a;
    }
    [data-theme='light'] .pyneb-engine-badge.is-fallback {
      background: #fef3c7;
      border-color: #b45309;
      color: #78350f;
    }
    .pyneb-engine-note {
      padding: 8px 10px;
      border-radius: 6px;
      font-size: 11.5px;
      background: var(--bg-surface, rgba(15, 23, 42, 0.5));
      border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.25));
      color: var(--text-secondary, #cbd5e1);
    }
    [data-theme='light'] .pyneb-engine-note {
      background: #fef3c7;
      border-color: rgba(180, 83, 9, 0.35);
      color: #78350f;
    }
  `;
  document.head.appendChild(style);
}

export function formatPynebEngineLabel(engineUsed: string): string {
  switch (engineUsed) {
    case 'native_rust':
      return 'Native Rust (5-Level)';
    case 'external_pyneb':
      return 'Local PyNeb';
    default:
      return engineUsed || 'Native Rust (5-Level)';
  }
}

export interface PynebToolkitModalOptions {
  onNotify?: (msg: string, sub?: string) => void;
}

export class PynebToolkitModal {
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
  private openFlag = false;
  private activeTab: PynebTabId = 'lab';
  /** Shared lab view running upstream PyNeb on the user's file; built once, kept across tab switches. */
  private labView: LabView | null = null;
  private realToolsBar: Wave3dRealToolsBar | null = null;
  private req: PynebRequest = { ...PYNEB_PRESETS.orion.req };
  private data: PynebResponse | null = null;
  private engineStatus: PynebExternalEngineStatus | null = null;
  private loading = false;
  private errorMsg: string | null = null;
  private readonly onNotify?: (msg: string, sub?: string) => void;
  private unsubscribeTheme?: () => void;
  private runAbortController: AbortController | null = null;
  private statusAbortController: AbortController | null = null;
  private runRequestGen = 0;
  private statusRequestGen = 0;
  private previouslyFocused: HTMLElement | null = null;
  private readonly handleKeyDown = (e: KeyboardEvent): void => {
    if (!e.defaultPrevented && this.openFlag && e.key === 'Escape') {
      consumeEscapeEvent(e);
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      this.close();
    }
  };

  constructor(opts: PynebToolkitModalOptions = {}) {
    this.onNotify = opts.onNotify;
    injectPynebStyles();

    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop';
    this.el.setAttribute('role', 'dialog');
    this.el.setAttribute('aria-modal', 'true');
    this.el.setAttribute('aria-hidden', 'true');
    this.el.setAttribute('aria-label', 'PyNeb Nebular Diagnostics');

    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) this.close();
    });

    this.renderShell();
  }

  isOpen(): boolean {
    return this.openFlag;
  }

  open(): void {
    this.previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.openFlag = true;
    this.el.classList.add('open');
    (this.focusTrap ??= new ModalFocusTrap(this.el)).activate();
    this.el.setAttribute('aria-hidden', 'false');
    document.addEventListener('keydown', this.handleKeyDown);
    const dialog = this.el.querySelector<HTMLElement>('.pyneb-modal-dialog') ?? this.el;
    if (!dialog.hasAttribute('tabindex')) dialog.setAttribute('tabindex', '-1');
    const firstFocusable = dialog.querySelector<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
    (firstFocusable ?? dialog).focus();
    if (!this.unsubscribeTheme) {
      let lastTheme = store.get().theme;
      this.unsubscribeTheme = store.subscribe((state) => {
        if (state.theme !== lastTheme) {
          lastTheme = state.theme;
          if (this.openFlag) this.drawDiagnosticCanvas();
        }
      });
    }
    if (!this.engineStatus) {
      void this.fetchEngineStatus();
    }
    void this.realToolsBar?.refreshEnvStatus();
    if (!this.data && !this.loading) {
      void this.runCalculation();
    } else {
      if (this.activeTab === 'lab' && !this.labView) {
        this.renderMain();
      } else {
        window.requestAnimationFrame(() => this.drawDiagnosticCanvas());
      }
    }
      this._bindRovingTablists();
  }

  close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    this.labView?.destroy();
    this.labView = null;
    this.focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    this.openFlag = false;
    document.removeEventListener('keydown', this.handleKeyDown);
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    this.runRequestGen += 1;
    this.statusRequestGen += 1;
    if (this.runAbortController) {
      this.runAbortController.abort();
      this.runAbortController = null;
    }
    if (this.statusAbortController) {
      this.statusAbortController.abort();
      this.statusAbortController = null;
    }
    this.loading = false;
    if (this.previouslyFocused && document.contains(this.previouslyFocused)) {
      this.previouslyFocused.focus();
    }
    this.previouslyFocused = null;
  }

  destroy(): void {
    this._unbindRovingTablists();
    this.focusTrap?.destroy();
    this.close({ silent: true });
    document.removeEventListener('keydown', this.handleKeyDown);
    this.unsubscribeTheme?.();
    this.unsubscribeTheme = undefined;
    this.labView?.destroy();
    this.labView = null;
    this.realToolsBar?.dispose();
    this.realToolsBar = null;
    this.el.remove();
  }

  private renderShell(): void {
    this.el.innerHTML = `
      <div class="pyneb-modal-dialog">
        <div class="modal-header">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            ${iconSvg('jwst-prism', 18)}
            <h2 style="margin:0;font-size:15px;font-weight:700;">PyNeb Nebular Diagnostics</h2>
            <span style="font-size:11px;color:var(--text-secondary,#94a3b8);">Luridiana et al. 2015</span>
            <span class="pyneb-engine-badge" data-pyneb-engine-badge aria-live="polite">Analytical Preview</span>
          </div>
          <button type="button" class="modal-close" data-pyneb-close data-cursor="pointer" aria-label="Close">&times;</button>
        </div>
        <div data-pyneb-realtools-slot></div>
        <div class="pyneb-tabbar" data-pyneb-tabbar></div>
        <div class="pyneb-layout">
          <aside class="pyneb-sidebar" data-pyneb-sidebar></aside>
          <section id="pyneb-tabpanel" class="pyneb-main" data-pyneb-main role="tabpanel" aria-labelledby="pyneb-tab-diagnostics"></section>
        </div>
      </div>
    `;

    this.el.querySelector('[data-pyneb-close]')?.addEventListener('click', () => this.close());
    const rtSlot = this.el.querySelector<HTMLElement>('[data-pyneb-realtools-slot]');
    if (rtSlot) {
      this.realToolsBar = new Wave3dRealToolsBar({
        toolkit: 'pyneb',
        envGroup: 'cgm',
        upstreamLabel: 'PyNeb',
        acceptExtensions: ['.csv', '.tsv', '.txt', '.dat', '.ecsv', '.json'],
        uploadHint: 'Emission-Line Flux CSV / JSON',
        getParams: () => ({
          preset: this.req.preset,
          primary_temp_diag: this.req.primary_temp_diag,
          primary_density_diag: this.req.primary_density_diag,
          o3_4363_5007: this.req.ratio_o3_4363_5007,
          s2_6731_6716: this.req.ratio_s2_6716_6731 > 0 ? 1 / this.req.ratio_s2_6716_6731 : 0.85,
          ratio_n2_5755_6584: this.req.ratio_n2_5755_6584,
          ratio_o2_3729_3726: this.req.ratio_o2_3729_3726,
          ratio_ar4_4711_4740: this.req.ratio_ar4_4711_4740,
        }),
        getScriptExport: () =>
          this.data ? { filename: 'run_pyneb.py', content: this.data.run_pyneb_py } : null,
        getJsonExport: (_prov, _upload, upstreamResult) => {
          if (upstreamResult?.result) {
            return {
              filename: `pyneb_upstream_${this.req.preset}.json`,
              data: {
                upstream_result: upstreamResult.result,
                analytical_preview: this.data,
              },
            };
          }
          return this.data
            ? { filename: `pyneb_${this.req.preset}.json`, data: this.data }
            : null;
        },
        getCsvExport: (_upload, upstreamResult) => {
          if (upstreamResult?.engine_mode === 'upstream' && upstreamResult.result) {
            const r = upstreamResult.result;
            return {
              filename: `pyneb_upstream_${this.req.preset}.csv`,
              headers: [
                'input_source',
                'temp_diagnostic',
                'dens_diagnostic',
                'te_k',
                'ne_cm3',
                'emissivity_oiii_5007',
                'emissivity_oiii_4363',
                'emissivity_sii_6716',
                'emissivity_sii_6731',
              ],
              rows: [[
                String(r.input_source ?? 'parameters'),
                String(r.temp_diagnostic ?? '[OIII] 4363/5007'),
                String(r.dens_diagnostic ?? '[SII] 6731/6716'),
                Number(r.te_k ?? 0),
                Number(r.ne_cm3 ?? 0),
                Number(r.emissivity_oiii_5007 ?? 0),
                Number(r.emissivity_oiii_4363 ?? 0),
                Number(r.emissivity_sii_6716 ?? 0),
                Number(r.emissivity_sii_6731 ?? 0),
              ]],
            };
          }
          if (!this.data) return null;
          return {
            filename: `pyneb_abundances_${this.req.preset}.csv`,
            headers: [
              'ion',
              'line_label',
              'flux_over_hb',
              'te_used_k',
              'ne_used_cm3',
              'emissivity_ratio',
              'abundance_x_over_h',
              'log12_x_over_h',
            ],
            rows: this.data.ionic_abundances.map((row) => [
              row.ion,
              row.line_label,
              row.flux_over_hb,
              row.te_used_k,
              row.ne_used_cm3,
              row.emissivity_ratio,
              row.abundance_x_over_h,
              row.log12_x_over_h,
            ]),
          };
        },
        onStatusChanged: (mode, label) => {
          const badge = this.el.querySelector<HTMLElement>('[data-pyneb-engine-badge]');
          if (!badge) return;
          if (mode === 'upstream') {
            badge.textContent = label;
            badge.classList.remove('is-fallback');
          } else {
            this.syncEngineBadge();
          }
        },
        onNotify: (msg, sub) => this.onNotify?.(msg, sub),
      });
      rtSlot.appendChild(this.realToolsBar.el);
    }
    this.renderSidebar();
    this.renderMain();
  }

  private renderSidebar(): void {
    const host = this.el.querySelector('[data-pyneb-sidebar]');
    if (!host) return;

    const presetOptions = (Object.keys(PYNEB_PRESETS) as PynebPresetId[])
      .map(
        (id) =>
          `<option value="${id}" ${this.req.preset === id ? 'selected' : ''}>${escapeHtml(PYNEB_PRESETS[id].label)}</option>`,
      )
      .join('');

    const extLabel = this.engineStatus?.available
      ? `Local PyNeb (${escapeHtml(this.engineStatus.pyneb_version ?? 'detected')})`
      : 'Local PyNeb (auto-fallback to Rust)';

    host.innerHTML = `
      <div class="pyneb-field">
        <label for="pyneb-preset">Benchmark Preset</label>
        <select id="pyneb-preset" data-pyneb-preset data-cursor="pointer">${presetOptions}</select>
      </div>

      <div class="pyneb-field">
        <label for="pyneb-engine">Solver Engine</label>
        <select id="pyneb-engine" data-pyneb-field="engine_mode" data-cursor="pointer">
          <option value="native_rust" ${this.req.engine_mode === 'native_rust' ? 'selected' : ''}>Native Rust (5-Level)</option>
          <option value="external_pyneb" ${this.req.engine_mode === 'external_pyneb' ? 'selected' : ''}>${extLabel}</option>
        </select>
      </div>

      <div class="pyneb-section-title">Cross-Intersection Pair</div>
      <div class="pyneb-field">
        <label for="pyneb-tdiag">Temperature Diagnostic</label>
        <select id="pyneb-tdiag" data-pyneb-field="primary_temp_diag" data-cursor="pointer">
          <option value="oiii4363_5007" ${this.req.primary_temp_diag === 'oiii4363_5007' ? 'selected' : ''}>[O III] 4363/5007</option>
          <option value="nii5755_6584" ${this.req.primary_temp_diag === 'nii5755_6584' ? 'selected' : ''}>[N II] 5755/6584</option>
        </select>
      </div>
      <div class="pyneb-field">
        <label for="pyneb-ddiag">Density Diagnostic</label>
        <select id="pyneb-ddiag" data-pyneb-field="primary_density_diag" data-cursor="pointer">
          <option value="sii6716_6731" ${this.req.primary_density_diag === 'sii6716_6731' ? 'selected' : ''}>[S II] 6716/6731</option>
          <option value="oii3729_3726" ${this.req.primary_density_diag === 'oii3729_3726' ? 'selected' : ''}>[O II] 3729/3726</option>
          <option value="ariv4711_4740" ${this.req.primary_density_diag === 'ariv4711_4740' ? 'selected' : ''}>[Ar IV] 4711/4740</option>
        </select>
      </div>

      <div class="pyneb-section-title">Diagnostic Ratios</div>
      <div class="pyneb-field-grid">
        <label class="pyneb-field">[O III] 4363/5007
          <input type="number" step="any" min="0.0001" data-pyneb-num="ratio_o3_4363_5007" value="${this.req.ratio_o3_4363_5007}" />
        </label>
        <label class="pyneb-field">[N II] 5755/6584
          <input type="number" step="any" min="0.0001" data-pyneb-num="ratio_n2_5755_6584" value="${this.req.ratio_n2_5755_6584}" />
        </label>
        <label class="pyneb-field">[S II] 6716/6731
          <input type="number" step="any" min="0.35" max="1.6" data-pyneb-num="ratio_s2_6716_6731" value="${this.req.ratio_s2_6716_6731}" />
        </label>
        <label class="pyneb-field">[O II] 3729/3726
          <input type="number" step="any" min="0.3" max="1.6" data-pyneb-num="ratio_o2_3729_3726" value="${this.req.ratio_o2_3729_3726}" />
        </label>
        <label class="pyneb-field">[Ar IV] 4711/4740
          <input type="number" step="any" min="0.1" max="1.6" data-pyneb-num="ratio_ar4_4711_4740" value="${this.req.ratio_ar4_4711_4740}" />
        </label>
      </div>

      <div class="pyneb-section-title">Line Fluxes (I / Hβ)</div>
      <div class="pyneb-field-grid">
        <label class="pyneb-field">[O III] 5007
          <input type="number" step="any" min="0.001" data-pyneb-num="flux_o3_5007_hb" value="${this.req.flux_o3_5007_hb}" />
        </label>
        <label class="pyneb-field">[O II] 3726+3729
          <input type="number" step="any" min="0.001" data-pyneb-num="flux_o2_3727_hb" value="${this.req.flux_o2_3727_hb}" />
        </label>
        <label class="pyneb-field">[N II] 6584
          <input type="number" step="any" min="0.001" data-pyneb-num="flux_n2_6584_hb" value="${this.req.flux_n2_6584_hb}" />
        </label>
        <label class="pyneb-field">[S II] 6716+6731
          <input type="number" step="any" min="0.001" data-pyneb-num="flux_s2_6724_hb" value="${this.req.flux_s2_6724_hb}" />
        </label>
        <label class="pyneb-field">He II 4686
          <input type="number" step="any" min="0" data-pyneb-num="flux_he2_4686_hb" value="${this.req.flux_he2_4686_hb}" />
        </label>
      </div>

      <div class="pyneb-actions" style="margin-top:4px;">
        <button type="button" class="pyneb-btn pyneb-btn-primary" data-pyneb-run data-cursor="pointer" style="flex:1;">
          ${this.loading ? 'Solving...' : 'Solve Diagnostics'}
        </button>
      </div>
    `;

    host.querySelector('[data-pyneb-preset]')?.addEventListener('change', (e) => {
      const id = (e.target as HTMLSelectElement).value as PynebPresetId;
      if (PYNEB_PRESETS[id]) {
        const currentMode = this.req.engine_mode;
        this.req = { ...PYNEB_PRESETS[id].req, engine_mode: currentMode };
        this.renderSidebar();
        void this.runCalculation();
      }
    });

    host.querySelectorAll('[data-pyneb-field]').forEach((el) => {
      el.addEventListener('change', (e) => {
        const key = el.getAttribute('data-pyneb-field') as
          | 'primary_temp_diag'
          | 'primary_density_diag'
          | 'engine_mode';
        const val = (e.target as HTMLSelectElement).value;
        if (key === 'primary_temp_diag') this.req.primary_temp_diag = val as TempDiagId;
        if (key === 'primary_density_diag') this.req.primary_density_diag = val as DensityDiagId;
        if (key === 'engine_mode') this.req.engine_mode = val as PynebEngineMode;
        void this.runCalculation();
      });
    });

    host.querySelectorAll('[data-pyneb-num]').forEach((el) => {
      el.addEventListener('change', (e) => {
        const input = e.target as HTMLInputElement;
        const key = el.getAttribute('data-pyneb-num') as keyof PynebRequest;
        const parsed = Number.parseFloat(input.value);
        const isRatio = typeof key === 'string' && key.startsWith('ratio_');
        const valid = Number.isFinite(parsed) && (isRatio ? parsed > 0 : parsed >= 0);
        if (valid) {
          input.setCustomValidity?.('');
          (this.req as unknown as Record<string, number>)[key] = parsed;
        } else {
          input.setCustomValidity?.(
            isRatio
              ? 'Diagnostic line ratio must be a positive number (> 0).'
              : 'Line flux must be a non-negative number (>= 0).',
          );
          input.reportValidity?.();
        }
      });
    });

    host.querySelector('[data-pyneb-run]')?.addEventListener('click', () => {
      void this.runCalculation();
    });
  }

  private syncRunButton(): void {
    const runBtn = this.el.querySelector<HTMLButtonElement>('[data-pyneb-run]');
    if (runBtn) {
      runBtn.textContent = this.loading ? 'Solving...' : 'Solve Diagnostics';
    }
  }

  private syncEngineBadge(): boolean {
    const badge = this.el.querySelector<HTMLElement>('[data-pyneb-engine-badge]');
    const d = this.data;
    const fellBack = Boolean(
      d && this.req.engine_mode === 'external_pyneb' && d.engine_used !== 'external_pyneb',
    );
    if (!badge) return fellBack;
    if (this.realToolsBar?.getEngineMode() === 'upstream') {
      badge.textContent = 'Upstream (PyNeb)';
      badge.classList.remove('is-fallback');
      return fellBack;
    }

    if (d) {
      const label = formatPynebEngineLabel(d.engine_used);
      badge.textContent = fellBack ? `Engine: ${label} (fallback)` : `Engine: ${label}`;
      badge.dataset.engineUsed = d.engine_used;
      badge.classList.toggle('is-fallback', fellBack);
      if (d.external_engine_note) {
        badge.dataset.tooltip = d.external_engine_note;
      } else if (fellBack) {
        badge.dataset.tooltip = `Requested Local PyNeb; executed with ${label}.`;
      } else {
        badge.removeAttribute('data-tooltip');
      }
    } else if (this.loading) {
      badge.textContent = 'Engine: Running...';
      delete badge.dataset.engineUsed;
      badge.classList.remove('is-fallback');
      badge.removeAttribute('data-tooltip');
    } else {
      badge.textContent = 'Engine: Pending';
      delete badge.dataset.engineUsed;
      badge.classList.remove('is-fallback');
      badge.removeAttribute('data-tooltip');
    }
    return fellBack;
  }

  private renderMain(): void {
    const host = this.el.querySelector('[data-pyneb-main]');
    if (!host) return;
    const lab = this.activeTab === 'lab';
    this.el.querySelector('.pyneb-layout')?.classList.toggle('pyneb-layout-lab', lab);
    const headBadge = this.el.querySelector<HTMLElement>('[data-pyneb-engine-badge]');
    if (headBadge) headBadge.hidden = lab; // the lab view carries its own engine badge

    const d = this.data;
    const fellBack = this.syncEngineBadge();
    const teVal =
      d && Number.isFinite(d.te_primary_k)
        ? `${Math.round(d.te_primary_k).toLocaleString()} K`
        : '--';
    const neVal = d ? `${safeFixed(d.ne_primary_cm3, 0, '--')} cm<sup>−3</sup>` : '--';
    const ohVal = d ? safeFixed(d.total_abundances.log12_o_h, 2, '--') : '--';
    const noVal = d ? safeFixed(d.total_abundances.log_n_over_o, 2, '--') : '--';
    const fallbackBannerText =
      d?.external_engine_note ||
      (fellBack && d
        ? `Local PyNeb unavailable; executed with ${formatPynebEngineLabel(d.engine_used)}.`
        : null);
    const engineNoteHtml = fallbackBannerText
      ? `<div class="pyneb-engine-note" role="status" data-pyneb-engine-note>${escapeHtml(fallbackBannerText)}</div>`
      : '';

    let tabBody = '';
    if (this.errorMsg) {
      tabBody = `<div style="padding:12px;border-radius:8px;background:rgba(220,38,38,0.12);border:1px solid #dc2626;color:var(--text-primary,#f8fafc);font-size:12px;">${escapeHtml(this.errorMsg)}</div>`;
    } else if (this.loading && !d) {
      if (this.activeTab === 'diagnostics') {
        tabBody = renderSkeletonCardStack({
          label: 'Solving PyNeb nebular diagnostics',
          cards: [
            { titleWidth: 42, lineWidths: [92, 86, 74] },
            { titleWidth: 34, lineWidths: [82, 68], compact: true },
          ],
        });
      } else if (this.activeTab === 'abundances') {
        tabBody = renderSkeletonCardStack({
          label: 'Computing PyNeb ionic abundances',
          cards: [
            { titleWidth: 46, lineWidths: [88, 76, 68], compact: true },
            { titleWidth: 38, lineWidths: [80, 62], compact: true },
          ],
        });
      } else {
        tabBody = renderSkeletonLines({
          label: 'Generating run_pyneb.py and BibTeX',
          widths: [52, 92, 84, 78, 64],
          includeTitle: true,
        });
      }
    } else if (this.activeTab === 'diagnostics') {
      const rows = (d?.intersections ?? [])
        .map(
          (row) => `
          <tr style="${row.is_primary ? 'font-weight:700;' : ''}">
            <td>${escapeHtml(row.temp_diag)}</td>
            <td>${escapeHtml(row.density_diag)}</td>
            <td>${Number.isFinite(row.te_k) ? `${Math.round(row.te_k).toLocaleString()} K` : '--'}</td>
            <td>${safeFixed(row.ne_cm3, 1, '--')} cm<sup>−3</sup></td>
            <td>${safeFixed(row.log_ne, 2, '--')}</td>
          </tr>`,
        )
        .join('');

      tabBody = `
        <div class="pyneb-canvas-wrap">
          <canvas role="img" class="pyneb-canvas" data-pyneb-canvas data-cursor="crosshair" aria-label="Pyneb diagnostic plot"></canvas>
          <div class="pyneb-hover-readout" data-pyneb-hover>Hover plot to inspect (log<sub>10</sub> n<sub>e</sub>, T<sub>e</sub>)</div>
        </div>
        <table class="pyneb-table">
          <thead>
            <tr>
              <th>Temperature Line</th>
              <th>Density Line</th>
              <th>T<sub>e</sub></th>
              <th>n<sub>e</sub></th>
              <th>log<sub>10</sub>(n<sub>e</sub> / cm<sup>−3</sup>)</th>
            </tr>
          </thead>
          <tbody>${rows || '<tr><td colspan="5">Run solver to compute intersections.</td></tr>'}</tbody>
        </table>
      `;
    } else if (this.activeTab === 'abundances') {
      const ionRows = (d?.ionic_abundances ?? [])
        .map(
          (r) => `
          <tr>
            <td>${formatIonHtml(r.ion)}</td>
            <td>${escapeHtml(r.line_label)}</td>
            <td>${safeFixed(r.flux_over_hb, 3, '--')}</td>
            <td>${Number.isFinite(r.te_used_k) ? `${Math.round(r.te_used_k).toLocaleString()} K` : '--'}</td>
            <td>${formatSciHtml(r.abundance_x_over_h)}</td>
            <td>${safeFixed(r.log12_x_over_h, 3, '--')}</td>
          </tr>`,
        )
        .join('');

      const tot = d?.total_abundances;
      tabBody = `
        <table class="pyneb-table">
          <thead>
            <tr>
              <th>Ion</th>
              <th>Line</th>
              <th>I / Hβ</th>
              <th>T<sub>e</sub> Zone</th>
              <th>X<sup>i+</sup>/H<sup>+</sup></th>
              <th>12 + log<sub>10</sub>(X<sup>i+</sup>/H<sup>+</sup>)</th>
            </tr>
          </thead>
          <tbody>${ionRows || '<tr><td colspan="6">Run solver to compute ionic abundances.</td></tr>'}</tbody>
        </table>
        ${
          tot
            ? `<div class="pyneb-kpi-row" style="margin-top:8px;">
                <div class="pyneb-kpi">
                  <div class="pyneb-kpi-label">ICF(O) / ICF(N) / ICF(S)</div>
                  <div class="pyneb-kpi-value" style="font-size:13px;">${safeFixed(tot.icf_o, 2, '--')} / ${safeFixed(tot.icf_n, 2, '--')} / ${safeFixed(tot.icf_s, 2, '--')}</div>
                </div>
                <div class="pyneb-kpi">
                  <div class="pyneb-kpi-label">12 + log<sub>10</sub>(N/H)</div>
                  <div class="pyneb-kpi-value">${safeFixed(tot.log12_n_h, 2, '--')}</div>
                </div>
                <div class="pyneb-kpi">
                  <div class="pyneb-kpi-label">12 + log<sub>10</sub>(S/H)</div>
                  <div class="pyneb-kpi-value">${safeFixed(tot.log12_s_h, 2, '--')}</div>
                </div>
                <div class="pyneb-kpi">
                  <div class="pyneb-kpi-label">Z / Z<sub>⊙</sub></div>
                  <div class="pyneb-kpi-value">${safeFixed(tot.z_over_z_solar, 2, '--')}</div>
                </div>
              </div>`
            : ''
        }
      `;
    } else {
      tabBody = `
        <div class="pyneb-actions">
          <button type="button" class="pyneb-btn pyneb-btn-primary" data-pyneb-dl-py data-cursor="pointer">Download run_pyneb.py</button>
          <button type="button" class="pyneb-btn" data-pyneb-copy-py data-cursor="pointer">Copy Script</button>
          <button type="button" class="pyneb-btn" data-pyneb-copy-bib data-cursor="pointer">Copy BibTeX</button>
        </div>
        <pre class="pyneb-code">${escapeHtml(d?.run_pyneb_py ?? '# Run solver to generate run_pyneb.py')}</pre>
        <pre class="pyneb-code" style="max-height:140px;">${escapeHtml(d?.bibtex ?? '')}</pre>
      `;
    }

    const tabs = `
      <div class="pyneb-tabs" role="tablist" aria-label="PyNeb analysis views">
        <button type="button" id="pyneb-tab-lab" role="tab" aria-selected="${lab ? 'true' : 'false'}" aria-controls="pyneb-tabpanel" tabindex="${lab ? '0' : '-1'}" class="pyneb-tab-btn ${lab ? 'active' : ''}" data-pyneb-tab="lab" data-cursor="pointer" data-tooltip="Runs PyNeb itself on your line file">Your data</button>
        <button type="button" id="pyneb-tab-diagnostics" role="tab" aria-selected="${this.activeTab === 'diagnostics' ? 'true' : 'false'}" aria-controls="pyneb-tabpanel" tabindex="${this.activeTab === 'diagnostics' ? '0' : '-1'}" class="pyneb-tab-btn ${this.activeTab === 'diagnostics' ? 'active' : ''}" data-pyneb-tab="diagnostics" data-cursor="pointer">T<sub>e</sub> vs n<sub>e</sub> Contours</button>
        <button type="button" id="pyneb-tab-abundances" role="tab" aria-selected="${this.activeTab === 'abundances' ? 'true' : 'false'}" aria-controls="pyneb-tabpanel" tabindex="${this.activeTab === 'abundances' ? '0' : '-1'}" class="pyneb-tab-btn ${this.activeTab === 'abundances' ? 'active' : ''}" data-pyneb-tab="abundances" data-cursor="pointer">Ionic Abundances</button>
        <button type="button" id="pyneb-tab-script" role="tab" aria-selected="${this.activeTab === 'script' ? 'true' : 'false'}" aria-controls="pyneb-tabpanel" tabindex="${this.activeTab === 'script' ? '0' : '-1'}" class="pyneb-tab-btn ${this.activeTab === 'script' ? 'active' : ''}" data-pyneb-tab="script" data-cursor="pointer">run_pyneb.py &amp; BibTeX</button>
      </div>`;

    host.setAttribute('aria-labelledby', `pyneb-tab-${this.activeTab}`);

    const tabbar = this.el.querySelector('[data-pyneb-tabbar]');
    const wasTabFocused = Boolean(
      tabbar && document.activeElement && tabbar.contains(document.activeElement),
    );
    if (tabbar) tabbar.innerHTML = tabs; // one tab bar above both layouts, so tabs never move
    host.innerHTML = lab ? '<div data-pyneb-lab-host></div>' : `
      <div class="pyneb-kpi-row">
        <div class="pyneb-kpi">
          <div class="pyneb-kpi-label">Primary T<sub>e</sub></div>
          <div class="pyneb-kpi-value">${teVal}</div>
        </div>
        <div class="pyneb-kpi">
          <div class="pyneb-kpi-label">Primary n<sub>e</sub></div>
          <div class="pyneb-kpi-value">${neVal}</div>
        </div>
        <div class="pyneb-kpi">
          <div class="pyneb-kpi-label">12 + log<sub>10</sub>(O/H)</div>
          <div class="pyneb-kpi-value">${ohVal}</div>
        </div>
        <div class="pyneb-kpi">
          <div class="pyneb-kpi-label">log<sub>10</sub>(N/O)</div>
          <div class="pyneb-kpi-value">${noVal}</div>
        </div>
      </div>

      ${engineNoteHtml}
      ${tabBody}
    `;

    tabbar?.querySelectorAll('[data-pyneb-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.activeTab = btn.getAttribute('data-pyneb-tab') as PynebTabId;
        this.renderMain();
      });
    });
    this._bindRovingTablists();
    if (wasTabFocused) {
      tabbar?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
    }

    if (lab) {
      if (!this.labView) {
        this.labView = new LabView('pyneb', {
          onNotify: this.onNotify,
          onOpenBuiltin: () => {
            this.activeTab = 'diagnostics';
            this.renderMain();
          },
        });
        void this.labView.load();
      }
      host.querySelector('[data-pyneb-lab-host]')?.replaceWith(this.labView.el);
    }

    host.querySelector('[data-pyneb-dl-py]')?.addEventListener('click', () => {
      if (!this.data) return;
      downloadTextFile(this.data.run_pyneb_py, 'run_pyneb.py');
      this.onNotify?.('Downloaded run_pyneb.py');
    });

    host.querySelector('[data-pyneb-copy-py]')?.addEventListener('click', () => {
      if (!this.data) return;
      void copyTextToClipboard(this.data.run_pyneb_py).then((ok) => {
        this.onNotify?.(ok ? 'Copied run_pyneb.py to clipboard' : 'Copy unavailable');
      });
    });

    host.querySelector('[data-pyneb-copy-bib]')?.addEventListener('click', () => {
      if (!this.data) return;
      void copyTextToClipboard(this.data.bibtex).then((ok) => {
        this.onNotify?.(ok ? 'Copied Luridiana2015A&A...573A..42L BibTeX' : 'Copy unavailable');
      });
    });

    if (this.activeTab === 'diagnostics') {
      this.bindCanvasHover();
      window.requestAnimationFrame(() => this.drawDiagnosticCanvas());
    }
  }

  private bindCanvasHover(): void {
    const canvas = this.el.querySelector('[data-pyneb-canvas]') as HTMLCanvasElement | null;
    const readout = this.el.querySelector('[data-pyneb-hover]') as HTMLElement | null;
    if (!canvas || !readout) return;

    canvas.addEventListener('mousemove', (e) => {
      const rect = canvas.getBoundingClientRect();
      const padL = 64;
      const padR = 20;
      const padT = 22;
      const padB = 46;
      const plotW = Math.max(1, rect.width - padL - padR);
      const plotH = Math.max(1, rect.height - padT - padB);
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      if (x < padL || x > rect.width - padR || y < padT || y > rect.height - padB) {
        return;
      }
      const logNe = 1.0 + ((x - padL) / plotW) * 4.5;
      const teK = 25000 - ((y - padT) / plotH) * 20000;
      readout.innerHTML = `log<sub>10</sub>(n<sub>e</sub> / cm<sup>−3</sup>) = ${logNe.toFixed(2)}, T<sub>e</sub> = ${Math.round(teK).toLocaleString()} K`;
    });

    canvas.addEventListener('mouseleave', () => {
      readout.innerHTML = 'Hover plot to inspect (log<sub>10</sub> n<sub>e</sub>, T<sub>e</sub>)';
    });
  }

  private drawDiagnosticCanvas(): void {
    const canvas = this.el.querySelector('[data-pyneb-canvas]') as HTMLCanvasElement | null;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(320, Math.floor(rect.width || 640));
    const h = Math.max(220, Math.floor(rect.height || 360));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const isLight = store.get().theme === 'light';
    const bg = isLight ? '#ffffff' : '#0b101b';
    const grid = isLight ? 'rgba(15, 23, 42, 0.12)' : 'rgba(148, 163, 184, 0.16)';
    const axis = isLight ? '#1e293b' : '#cbd5e1';
    const textCol = isLight ? '#0f172a' : '#f1f5f9';

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    const padL = 64;
    const padR = 20;
    const padT = 22;
    const padB = 46;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;

    const xMin = 1.0;
    const xMax = 5.5;
    const yMin = 5000;
    const yMax = 25000;
    const xToPx = (lne: number) => padL + ((lne - xMin) / (xMax - xMin)) * plotW;
    const yToPx = (te: number) => padT + ((yMax - te) / (yMax - yMin)) * plotH;

    // Gridlines and ticks
    ctx.strokeStyle = grid;
    ctx.lineWidth = 1;
    ctx.font = `11px ${UI_MONO}`;
    ctx.fillStyle = axis;

    for (let lne = 1; lne <= 5; lne += 1) {
      const px = xToPx(lne);
      ctx.beginPath();
      ctx.moveTo(px, padT);
      ctx.lineTo(px, padT + plotH);
      ctx.stroke();
      ctx.textAlign = 'center';
      ctx.fillText(lne.toFixed(1), px, padT + plotH + 16);
    }

    for (let te = 5000; te <= 25000; te += 5000) {
      const py = yToPx(te);
      ctx.beginPath();
      ctx.moveTo(padL, py);
      ctx.lineTo(padL + plotW, py);
      ctx.stroke();
      ctx.textAlign = 'right';
      ctx.fillText(`${(te / 1000).toFixed(0)}k`, padL - 8, py + 4);
    }

    // Axes border
    ctx.strokeStyle = axis;
    ctx.strokeRect(padL, padT, plotW, plotH);

    // Axis titles (Unicode subscripts/superscripts, zero raw LaTeX)
    ctx.fillStyle = textCol;
    ctx.font = `600 12px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText('log₁₀(nₑ / cm⁻³)', padL + plotW / 2, h - 10);

    ctx.save();
    ctx.translate(16, padT + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText('Tₑ (K)', 0, 0);
    ctx.restore();

    if (!this.data) return;

    const palette: Record<string, string> = isLight
      ? {
          o3_4363_5007: '#0369a1',
          n2_5755_6584: '#b45309',
          s2_6716_6731: '#be123c',
          o2_3729_3726: '#15803d',
          ar4_4711_4740: '#6d28d9',
        }
      : {
          o3_4363_5007: '#38bdf8',
          n2_5755_6584: '#f59e0b',
          s2_6716_6731: '#fb7185',
          o2_3729_3726: '#4ade80',
          ar4_4711_4740: '#a78bfa',
        };

    // Clip to plot area
    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, plotW, plotH);
    ctx.clip();

    for (const curve of this.data.curves) {
      const col = palette[curve.id] ?? '#38bdf8';
      ctx.strokeStyle = col;
      ctx.lineWidth = curve.kind === 'temperature' ? 2.4 : 2.0;
      ctx.setLineDash(curve.kind === 'density' ? [6, 4] : []);
      ctx.beginPath();
      for (let i = 0; i < curve.log_ne.length; i += 1) {
        const px = xToPx(curve.log_ne[i]);
        const py = yToPx(curve.te_k[i]);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
    }
    ctx.setLineDash([]);

    // Draw all intersections, highlighting primary
    for (const ix of this.data.intersections) {
      const px = xToPx(ix.log_ne);
      const py = yToPx(ix.te_k);
      if (ix.is_primary) {
        ctx.strokeStyle = isLight ? '#0f172a' : '#f8fafc';
        ctx.lineWidth = 1.2;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(px, padT);
        ctx.lineTo(px, padT + plotH);
        ctx.moveTo(padL, py);
        ctx.lineTo(padL + plotW, py);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.fillStyle = isLight ? '#0f172a' : '#ffffff';
        ctx.beginPath();
        ctx.arc(px, py, 5.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#0284c7';
        ctx.lineWidth = 2;
        ctx.stroke();
      } else {
        ctx.fillStyle = isLight ? 'rgba(15, 23, 42, 0.45)' : 'rgba(248, 250, 252, 0.5)';
        ctx.beginPath();
        ctx.arc(px, py, 3, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();

    // Compact legend (top-left inside plot)
    let ly = padT + 14;
    ctx.font = `11px ${UI_SANS}`;
    ctx.textAlign = 'left';
    for (const curve of this.data.curves) {
      const col = palette[curve.id] ?? '#38bdf8';
      ctx.strokeStyle = col;
      ctx.lineWidth = 2.2;
      ctx.setLineDash(curve.kind === 'density' ? [4, 3] : []);
      ctx.beginPath();
      ctx.moveTo(padL + 10, ly - 3);
      ctx.lineTo(padL + 28, ly - 3);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = textCol;
      ctx.fillText(curve.label, padL + 34, ly);
      ly += 16;
    }
  }

  private async fetchEngineStatus(): Promise<void> {
    if (this.statusAbortController) {
      this.statusAbortController.abort();
    }
    const controller = new AbortController();
    this.statusAbortController = controller;
    const gen = ++this.statusRequestGen;

    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/pyneb/status`, {
        signal: controller.signal,
      });
      if (gen !== this.statusRequestGen || controller.signal.aborted || !this.openFlag) return;
      if (!resp.ok) return;
      const parsed = (await resp.json()) as PynebExternalEngineStatus;
      if (gen !== this.statusRequestGen || controller.signal.aborted || !this.openFlag) return;
      this.engineStatus = parsed;
      const extOpt = this.el.querySelector<HTMLOptionElement>('#pyneb-engine option[value="external_pyneb"]');
      if (extOpt) {
        extOpt.textContent = parsed.available
          ? `Local PyNeb (${parsed.pyneb_version ?? 'detected'})`
          : 'Local PyNeb (auto-fallback to Rust)';
      } else {
        this.renderSidebar();
      }
    } catch {
      // Status probe is optional or was aborted; native Rust solver remains active.
    } finally {
      if (this.statusAbortController === controller) {
        this.statusAbortController = null;
      }
    }
  }

  private async runCalculation(): Promise<void> {
    if (this.runAbortController) {
      this.runAbortController.abort();
    }
    const controller = new AbortController();
    this.runAbortController = controller;
    const gen = ++this.runRequestGen;

    this.loading = true;
    this.errorMsg = null;
    this.syncRunButton();
    if (!this.data) {
      this.renderMain();
    }

    try {
      const resp = await fetch(`${API_BASE}/api/toolkits/pyneb/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(this.req),
        signal: controller.signal,
      });
      if (gen !== this.runRequestGen || controller.signal.aborted || !this.openFlag) return;
      if (!resp.ok) {
        let errDetail = `HTTP ${resp.status}`;
        try {
          const errJson = (await resp.json()) as { error?: string };
          if (typeof errJson?.error === 'string' && errJson.error.trim().length > 0) {
            errDetail = errJson.error.trim();
          }
        } catch {
          // non-JSON error body; keep HTTP status fallback
        }
        throw new Error(errDetail);
      }
      const parsed = (await resp.json()) as PynebResponse;
      if (gen !== this.runRequestGen || controller.signal.aborted || !this.openFlag) return;
      this.data = parsed;
    } catch (err) {
      if (
        gen !== this.runRequestGen ||
        controller.signal.aborted ||
        (err instanceof DOMException && err.name === 'AbortError') ||
        !this.openFlag
      ) {
        return;
      }
      this.errorMsg = err instanceof Error ? err.message : 'Failed to run PyNeb solver';
    } finally {
      if (this.runAbortController === controller) {
        this.runAbortController = null;
      }
      if (gen === this.runRequestGen) {
        this.loading = false;
        if (this.openFlag) {
          this.syncRunButton();
          this.renderMain();
        }
      }
    }
  }
}
