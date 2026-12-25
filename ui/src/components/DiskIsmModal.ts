import {
  fetchGalaxyKinematics,
  fetchHiH2Analysis,
  type GalaxyKinematicsResponse,
  type H2ModelId,
  type HiH2AnalysisResponse,
  type HiH2RadialBin,
} from '../api/client';
import { store } from '../state/store';
import { downloadBlob } from '../utils/binaryExport';
import { uisfx } from '../utils/uisfx';
import { drawMathText, escapeHtml, formatMathHtml } from '../utils/mathFormat';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { bindBackdropClickGuard } from '../lib/modalOverlayGuard';
export interface DiskIsmCsvExportItem {
  kind: 'kinematics' | 'hih2';
  filename: string;
  content: string;
}

export function buildDiskIsmCsvExports(
  kinematics: Pick<GalaxyKinematicsResponse, 'snapshot_name' | 'csv'> | null,
  hih2: Pick<HiH2AnalysisResponse, 'csv' | 'sfr_estimate'> | null,
  model: string,
): DiskIsmCsvExportItem[] {
  const snapRaw = typeof kinematics?.snapshot_name === 'string' ? kinematics.snapshot_name : 'galaxy';
  const slug =
    snapRaw
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'galaxy';
  const modelRaw = typeof model === 'string' ? model : 'model';
  const modelSlug =
    modelRaw
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'model';

  const items: DiskIsmCsvExportItem[] = [];
  const kinCsv = typeof kinematics?.csv === 'string' ? kinematics.csv.trim() : '';
  if (kinCsv) {
    items.push({
      kind: 'kinematics',
      filename: `${slug}_disk_kinematics.csv`,
      content: `${kinCsv}\n`,
    });
  }
  const hih2Csv = typeof hih2?.csv === 'string' ? hih2.csv.trim() : '';
  if (hih2Csv) {
    items.push({
      kind: 'hih2',
      filename: `${slug}_disk_hih2_${modelSlug}${hih2?.sfr_estimate ? SFR_ESTIMATE_FILE : ''}.csv`,
      content: `${hih2Csv}\n`,
    });
  }
  return items;
}

/** Same words as the server puts in the names of its files. */
const SFR_ESTIMATE_FILE = '_SFR_estimated_from_gas_density';

export interface DiskIsmModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}

type KsBasis = 'h2' | 'gas';

const MODEL_META: ReadonlyArray<{ id: H2ModelId; label: string; title: string }> = [
  { id: 'br06', label: 'BR06', title: 'Blitz & Rosolowsky (2006) hydrostatic midplane pressure' },
  { id: 'k13', label: 'K13', title: 'Krumholz (2013) dust-shielding + UV radiation field' },
  { id: 'gk11', label: 'GK11', title: 'Gnedin & Kravtsov (2011) metallicity + UV self-shielding' },
];

const PLASMA_STOPS: readonly [number, number, number][] = [
  [36, 12, 118],
  [124, 28, 160],
  [200, 68, 118],
  [244, 140, 66],
  [248, 224, 72],
];

const VIRIDIS_LIGHT_STOPS: readonly [number, number, number][] = [
  [54, 10, 92],
  [48, 76, 138],
  [24, 136, 132],
  [76, 168, 74],
  [176, 140, 12],
];

function ensureDiskIsmStyles(): void {
  if (typeof document === 'undefined' || !document.head) return;
  if (document.getElementById('cgs-disk-ism-styles')) return;
  const style = document.createElement('style');
  style.id = 'cgs-disk-ism-styles';
  style.textContent = `
    .diskism-dialog {
      width: min(96vw, 1260px);
      height: min(92vh, 860px);
      max-height: 92vh;
      background: var(--bg-panel);
      border: 1px solid var(--border-strong);
      border-radius: 12px;
      box-shadow: 0 24px 64px rgba(0, 0, 0, 0.52);
      display: flex;
      flex-direction: column;
      overflow: hidden;
      color: var(--text-primary);
      font-family: var(--font-sans);
    }
    .diskism-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 10px 14px;
      border-bottom: 1px solid var(--border-hairline);
      background: var(--bg-surface);
      flex-shrink: 0;
      flex-wrap: wrap;
    }
    .diskism-title-group {
      display: flex;
      align-items: center;
      gap: 10px;
      min-width: 0;
      flex-wrap: wrap;
    }
    .diskism-title {
      font-size: 13.5px;
      font-weight: 600;
      letter-spacing: -0.01em;
      color: var(--text-primary);
      white-space: nowrap;
    }
    .diskism-badge {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      height: 22px;
      padding: 0 8px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 500;
      font-family: var(--font-mono);
      background: var(--bg-elevated);
      border: 1px solid var(--border-hairline);
      color: var(--text-secondary);
      max-width: 300px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .diskism-badge.is-demo {
      border-color: var(--accent-border, var(--gold));
      color: var(--gold);
    }
    .diskism-badge.is-catalog {
      border-color: rgba(56, 189, 248, 0.45);
      background: rgba(56, 189, 248, 0.10);
      color: #38bdf8;
    }
    [data-theme='light'] .diskism-badge.is-catalog {
      border-color: rgba(2, 132, 199, 0.35);
      background: rgba(2, 132, 199, 0.08);
      color: #0369a1;
    }
    .diskism-controls {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .diskism-seg {
      display: inline-flex;
      padding: 2px;
      border-radius: 7px;
      background: var(--bg-elevated);
      border: 1px solid var(--border-hairline);
      gap: 2px;
    }
    .diskism-seg-btn {
      height: 24px;
      padding: 0 9px;
      border: 0;
      border-radius: 5px;
      background: transparent;
      color: var(--text-secondary);
      font-size: 11px;
      font-weight: 600;
      font-family: var(--font-mono);
      cursor: pointer;
      transition: background 120ms ease, color 120ms ease;
    }
    .diskism-seg-btn:hover {
      color: var(--text-primary);
    }
    .diskism-seg-btn.active {
      background: var(--bg-active);
      color: var(--text-primary);
      box-shadow: inset 0 0 0 1px var(--border-strong);
    }
    [data-theme='light'] .diskism-seg-btn.active {
      background: #ffffff;
      color: #0f172a;
      box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08), inset 0 0 0 1px rgba(15, 23, 42, 0.12);
    }
    .diskism-action-btn {
      height: 28px;
      padding: 0 10px;
      border-radius: 6px;
      border: 1px solid var(--border-strong);
      background: var(--bg-elevated);
      color: var(--text-primary);
      font-size: 11.5px;
      font-weight: 500;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 5px;
      white-space: nowrap;
    }
    .diskism-action-btn:hover {
      background: var(--bg-active);
    }
    .diskism-close-btn {
      width: 28px;
      height: 28px;
      border-radius: 6px;
      border: 1px solid var(--border-hairline);
      background: transparent;
      color: var(--text-secondary);
      font-size: 16px;
      line-height: 1;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }
    .diskism-close-btn:hover {
      background: var(--bg-active);
      color: var(--text-primary);
    }
    .diskism-status {
      padding: 6px 14px;
      font-size: 11.5px;
      color: var(--text-secondary);
      background: var(--bg-elevated);
      border-bottom: 1px solid var(--border-hairline);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      flex-shrink: 0;
      min-height: 28px;
    }
    .diskism-status.is-error {
      color: #f87171;
    }
    [data-theme='light'] .diskism-status.is-error {
      color: #b91c1c;
    }
    .diskism-grid {
      flex: 1 1 auto;
      min-height: 0;
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      grid-template-rows: repeat(2, minmax(0, 1fr));
      gap: 10px;
      padding: 10px 12px;
      overflow: hidden;
    }
    .diskism-panel {
      display: flex;
      flex-direction: column;
      min-width: 0;
      min-height: 0;
      background: var(--bg-surface);
      border: 1px solid var(--border-hairline);
      border-radius: 9px;
      overflow: hidden;
    }
    .diskism-panel-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 6px 10px;
      border-bottom: 1px solid var(--border-hairline);
      flex-shrink: 0;
    }
    .diskism-panel-title {
      font-size: 12px;
      font-weight: 600;
      color: var(--text-primary);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .diskism-panel-sub {
      font-size: 10.5px;
      font-family: var(--font-mono);
      color: var(--text-muted);
      white-space: nowrap;
    }
    .diskism-canvas-wrap {
      position: relative;
      flex: 1 1 auto;
      min-height: 0;
      width: 100%;
    }
    .diskism-canvas-wrap canvas {
      display: block;
      width: 100%;
      height: 100%;
    }
    .diskism-pills {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 5px 10px;
      border-top: 1px solid var(--border-hairline);
      background: var(--bg-elevated);
      flex-wrap: wrap;
      flex-shrink: 0;
    }
    .diskism-pill {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 2px 6px;
      border-radius: 5px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-surface);
      font-size: 10.5px;
      font-family: var(--font-mono);
      font-variant-numeric: tabular-nums;
      color: var(--text-primary);
      white-space: nowrap;
    }
    .diskism-pill-k {
      color: var(--text-muted);
      font-weight: 500;
    }
    .diskism-pill-v {
      color: var(--text-primary);
      font-weight: 600;
    }
    .diskism-pill-cat {
      color: #38bdf8;
      font-size: 10px;
    }
    [data-theme='light'] .diskism-pill-cat {
      color: #0369a1;
    }
    .diskism-mini-seg {
      display: inline-flex;
      padding: 1px;
      border-radius: 5px;
      background: var(--bg-elevated);
      border: 1px solid var(--border-hairline);
      gap: 1px;
    }
    .diskism-mini-seg button {
      height: 24px;
      padding: 0 6px;
      border: 0;
      border-radius: 4px;
      background: transparent;
      color: var(--text-secondary);
      font-size: 10px;
      font-family: var(--font-mono);
      font-weight: 600;
      cursor: pointer;
    }
    .diskism-mini-seg button.active {
      background: var(--bg-active);
      color: var(--text-primary);
    }
    @media (max-width: 820px) {
      .diskism-grid {
        grid-template-columns: 1fr;
        grid-template-rows: repeat(4, minmax(180px, 1fr));
        overflow-y: auto;
      }
    }
  
    @media (prefers-reduced-motion: reduce) {
      .diskism-seg-btn {
        animation: none !important;
        transition: none !important;
      }
    }
`;
  document.head.appendChild(style);
}

function sampleRamp(t: number, isLight: boolean): string {
  const clamped = Number.isFinite(t) ? Math.max(0, Math.min(1, t)) : 0;
  const stops = isLight ? VIRIDIS_LIGHT_STOPS : PLASMA_STOPS;
  const scaled = clamped * (stops.length - 1);
  const idx = Math.min(stops.length - 2, Math.max(0, Math.floor(scaled)));
  const frac = scaled - idx;
  const a = stops[idx];
  const b = stops[idx + 1];
  const r = Math.round(a[0] + (b[0] - a[0]) * frac);
  const g = Math.round(a[1] + (b[1] - a[1]) * frac);
  const bl = Math.round(a[2] + (b[2] - a[2]) * frac);
  return `rgb(${r}, ${g}, ${bl})`;
}

function formatMassLog(msun: number | null | undefined): string {
  if (typeof msun !== 'number' || !Number.isFinite(msun) || msun <= 0) return 'N/A';
  return `10^${Math.log10(msun).toFixed(2)} M☉`;
}

function formatNum(v: number | null | undefined, digits = 2): string {
  if (typeof v !== 'number' || !Number.isFinite(v)) return 'N/A';
  return v.toFixed(digits);
}

function formatExp(v: number | null | undefined, digits = 1): string {
  if (typeof v !== 'number' || !Number.isFinite(v)) return 'N/A';
  return v.toExponential(digits);
}

function formatInt(v: number | null | undefined): string {
  if (typeof v !== 'number' || !Number.isFinite(v)) return 'N/A';
  return Math.round(v).toLocaleString();
}

function finiteMinMax(values: readonly number[]): [number, number] | null {
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i];
    if (typeof v !== 'number' || !Number.isFinite(v)) continue;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return min <= max ? [min, max] : null;
}

function isAbortError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { name?: unknown }).name === 'AbortError';
}

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null;
}

function isValidKinematics(data: unknown): data is GalaxyKinematicsResponse {
  return (
    isRecord(data) &&
    Array.isArray(data.circularity_hist) &&
    Array.isArray(data.rotation_curve)
  );
}

function isValidHiH2(data: unknown): data is HiH2AnalysisResponse {
  return (
    isRecord(data) &&
    Array.isArray(data.radial_profile) &&
    Array.isArray(data.ks_pixels) &&
    Array.isArray(data.ks_reference_lines)
  );
}

function normalizeH2Model(raw: unknown): H2ModelId | null {
  if (typeof raw !== 'string') return null;
  const norm = raw.trim().toLowerCase();
  if (norm === 'br06' || norm === 'k13' || norm === 'gk11') return norm;
  if (norm === 'kmt09' || norm === 'kmt' || norm === 'krumholz' || norm === 'krumholz13') {
    return 'k13';
  }
  return null;
}

export class DiskIsmModal {
  private _focusTrap: ModalFocusTrap | null = null;
  private _roTargetEl: Element | null = null;
  readonly el: HTMLElement;
  private isOpen = false;
  private model: H2ModelId = 'br06';
  private ksBasis: KsBasis = 'h2';
  private kinematics: GalaxyKinematicsResponse | null = null;
  private hih2: HiH2AnalysisResponse | null = null;
  private loading = false;
  private errorMsg: string | null = null;
  private reqSeq = 0;
  private drawRafId: number | null = null;
  private pendingFullDraw = false;
  private disposed = false;

  private snapBadgeEl!: HTMLElement;
  private catalogBadgeEl!: HTMLElement;
  private statusEl!: HTMLElement;
  private modelBtns = new Map<H2ModelId, HTMLButtonElement>();
  private ksBasisBtns = new Map<KsBasis, HTMLButtonElement>();

  private circCanvas!: HTMLCanvasElement;
  private rotCanvas!: HTMLCanvasElement;
  private radCanvas!: HTMLCanvasElement;
  private ksCanvas!: HTMLCanvasElement;

  private circPillsEl!: HTMLElement;
  private rotPillsEl!: HTMLElement;
  private radPillsEl!: HTMLElement;
  private ksPillsEl!: HTMLElement;

  private circSubEl!: HTMLElement;
  private rotSubEl!: HTMLElement;
  private radSubEl!: HTMLElement;

  private abortCtrl: AbortController | null = null;
  private listenerAbortCtrl: AbortController | null = null;
  private _unbindBackdropClick: (() => void) | null = null;
  private ro: ResizeObserver | null = null;
  private unsubStore: (() => void) | null = null;

  constructor(private opts: DiskIsmModalOptions = {}) {
    ensureDiskIsmStyles();
    this.el = document.createElement('div');
    this.el.setAttribute('aria-hidden', 'true');
    this.el.className = 'modal-backdrop';
    this.el.dataset.modal = 'disk-ism';
    this.renderShell();

    this.unsubStore = store.subscribe((_state, changed) => {
      if (this.isOpen && !this.disposed && changed.has('theme')) {
        this.drawAllPanels();
      }
      if (this.isOpen && !this.disposed && changed.has('activeObject')) {
        void this.refreshAll();
      }
    });
  }

  open(): void {
    if (this.disposed) return;
    this.el.setAttribute('aria-hidden', 'false');
    if (this.ro && this._roTargetEl) this.ro.observe(this._roTargetEl);
    (this._focusTrap ??= new ModalFocusTrap(this.el, { onEscape: () => this.close() })).activate();
    if (this.isOpen) return;
    this.isOpen = true;
    uisfx.play('popover-open');
    this.el.classList.add('open');
    this.syncModelButtons();
    this.syncKsBasisButtons();
    void this.refreshAll();
  }

  /** Apply recorded macro parameters (h2_model, compute_ks) and refresh analysis. */
  applyMacroParams(params: { h2Model?: string | null; computeKs?: boolean }): void {
    if (!params || typeof params !== 'object') return;
    const nextModel = normalizeH2Model(params.h2Model);
    if (nextModel) {
      this.model = nextModel;
    }
    if (typeof params.computeKs === 'boolean') {
      this.ksBasis = params.computeKs ? 'h2' : 'gas';
    }
    this.syncModelButtons();
    this.syncKsBasisButtons();
    if (this.isOpen && !this.disposed) {
      void this.refreshAll();
    }
  }

  close(opts?: { silent?: boolean }): void {
    this.el?.setAttribute?.('aria-hidden', 'true');
    this.ro?.disconnect();
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    this.cancelPendingRequests();
    if (!this.isOpen) return;
    this.isOpen = false;
    if (!opts?.silent) uisfx.play('popover-close');
    this.el?.classList?.remove?.('open');
    this.opts?.onClose?.();
  }

  dispose(): void {
    this.disposed = true;
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.isOpen = false;
    this.cancelPendingRequests();
    this.ro?.disconnect();
    this.ro = null;
    this.listenerAbortCtrl?.abort();
    this.listenerAbortCtrl = null;
    this._unbindBackdropClick?.();
    this._unbindBackdropClick = null;
    this.unsubStore?.();
    this.unsubStore = null;
    this.el?.classList?.remove?.('open');
    this.el?.setAttribute?.('aria-hidden', 'true');
  }

  private scheduleDraw(full: boolean): void {
    if (full) {
      this.pendingFullDraw = true;
    }
    if (this.drawRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.drawRafId);
      this.drawRafId = null;
    }
    const run = () => {
      const drawAll = this.pendingFullDraw;
      this.pendingFullDraw = false;
      if (!this.isOpen || this.disposed) return;
      if (drawAll) {
        this.drawAllPanels();
      } else {
        this.drawRadialPanel();
        this.drawKsPanel();
      }
    };
    if (typeof requestAnimationFrame === 'function') {
      this.drawRafId = requestAnimationFrame(() => {
        this.drawRafId = null;
        run();
      });
    } else {
      run();
    }
  }

  private cancelPendingRequests(): void {
    if (this.drawRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.drawRafId);
      this.drawRafId = null;
    }
    this.pendingFullDraw = false;
    this.abortCtrl?.abort();
    this.abortCtrl = null;
    this.reqSeq = (this.reqSeq ?? 0) + 1;
  }

  isModalOpen(): boolean {
    return this.isOpen;
  }

  private renderShell(): void {
    this.el.innerHTML = `
      <div class="diskism-dialog" role="dialog" aria-modal="true" aria-label="Disk Kinematics and HI/H2 Lab">
        <div class="diskism-header">
          <div class="diskism-title-group">
            <span class="diskism-title">Disk Kinematics &amp; HI/H2 Lab</span>
            <span class="diskism-badge" data-slot="snap-badge">Loading snapshot...</span>
            <span class="diskism-badge is-catalog" data-slot="catalog-badge" hidden></span>
          </div>
          <div class="diskism-controls">
            <div class="diskism-seg" role="group" aria-label="H2 Partitioning Model">
              ${MODEL_META.map(
                (m) =>
                  `<button type="button" class="diskism-seg-btn${m.id === this.model ? ' active' : ''}" data-h2-model="${m.id}" aria-pressed="${m.id === this.model}" data-tooltip="${escapeHtml(m.title)}">${escapeHtml(m.label)}</button>`,
              ).join('')}
            </div>
            <button type="button" class="diskism-action-btn" data-action="export-csv" data-tooltip="Export Disk Kinematics &amp; Circularities as CSV">
              ${iconSvg('download', 13)}
              <span>Kinematics CSV</span>
            </button>
            <button type="button" class="diskism-action-btn" data-action="export-hih2-csv" data-tooltip="Export HI/H2 Radial Profiles &amp; Resolved KS Pixels as CSV">
              ${iconSvg('download', 13)}
              <span>HI/H2 CSV</span>
            </button>
            <button type="button" class="diskism-action-btn" data-action="export-png" data-tooltip="Export 4-Panel Publication Grid as HiDPI PNG">
              ${iconSvg('download', 13)}
              <span>Export PNG</span>
            </button>
            <button type="button" class="diskism-close-btn" data-action="close" aria-label="Close Disk &amp; ISM Lab" data-tooltip="Close (Esc)">&times;</button>
          </div>
        </div>

        <div class="diskism-status" data-slot="status" role="status" aria-live="polite">Ready</div>

        <div class="diskism-grid">
          <section class="diskism-panel" data-panel="circularity">
            <div class="diskism-panel-head">
              <span class="diskism-panel-title">1. Stellar Circularity Distribution p(ε)</span>
              <span class="diskism-panel-sub" data-slot="circ-sub">Bulge ε &lt; 0\u2003Cold Disk ε &gt; 0.7</span>
            </div>
            <div class="diskism-canvas-wrap"><canvas role="img" data-canvas="circ" aria-label="Disk Ism circ plot"></canvas></div>
            <div class="diskism-pills" data-slot="circ-pills"></div>
          </section>

          <section class="diskism-panel" data-panel="rotation">
            <div class="diskism-panel-head">
              <span class="diskism-panel-title">2. Rotation Curve v(R) &amp; Dispersion σ(R)</span>
              <span class="diskism-panel-sub" data-slot="rot-sub">${formatMathHtml('v_circ\u2003Stars\u2003Cold Gas')}</span>
            </div>
            <div class="diskism-canvas-wrap"><canvas role="img" data-canvas="rot" aria-label="Disk Ism rot plot"></canvas></div>
            <div class="diskism-pills" data-slot="rot-pills"></div>
          </section>

          <section class="diskism-panel" data-panel="hih2-radial">
            <div class="diskism-panel-head">
              <span class="diskism-panel-title">3. Radial Surface Density Σ_HI(R) vs Σ_H2(R)</span>
              <span class="diskism-panel-sub" data-slot="rad-sub">BR06 Partitioning</span>
            </div>
            <div class="diskism-canvas-wrap"><canvas role="img" data-canvas="rad" aria-label="Disk Ism rad plot"></canvas></div>
            <div class="diskism-pills" data-slot="rad-pills"></div>
          </section>

          <section class="diskism-panel" data-panel="ks-resolved">
            <div class="diskism-panel-head">
              <span class="diskism-panel-title">4. Resolved Kennicutt-Schmidt Relation</span>
              <div class="diskism-mini-seg" role="group" aria-label="KS X-Axis Basis">
                <button type="button" data-ks-basis="h2" class="active" aria-pressed="true" aria-label="Plot against H2 surface density">Σ_H2</button>
                <button type="button" data-ks-basis="gas" aria-pressed="false" aria-label="Plot against total gas surface density">Σ_gas</button>
              </div>
            </div>
            <div class="diskism-canvas-wrap"><canvas role="img" data-canvas="ks" aria-label="Disk Ism ks plot"></canvas></div>
            <div class="diskism-pills" data-slot="ks-pills"></div>
          </section>
        </div>
      </div>
    `;

    this.snapBadgeEl = this.el.querySelector('[data-slot="snap-badge"]')!;
    this.catalogBadgeEl = this.el.querySelector('[data-slot="catalog-badge"]')!;
    this.statusEl = this.el.querySelector('[data-slot="status"]')!;

    this.circCanvas = this.el.querySelector('[data-canvas="circ"]')!;
    this.rotCanvas = this.el.querySelector('[data-canvas="rot"]')!;
    this.radCanvas = this.el.querySelector('[data-canvas="rad"]')!;
    this.ksCanvas = this.el.querySelector('[data-canvas="ks"]')!;

    this.circPillsEl = this.el.querySelector('[data-slot="circ-pills"]')!;
    this.rotPillsEl = this.el.querySelector('[data-slot="rot-pills"]')!;
    this.radPillsEl = this.el.querySelector('[data-slot="rad-pills"]')!;
    this.ksPillsEl = this.el.querySelector('[data-slot="ks-pills"]')!;

    this.circSubEl = this.el.querySelector('[data-slot="circ-sub"]')!;
    this.rotSubEl = this.el.querySelector('[data-slot="rot-sub"]')!;
    this.radSubEl = this.el.querySelector('[data-slot="rad-sub"]')!;

    this.listenerAbortCtrl?.abort();
    const signal = (this.listenerAbortCtrl = new AbortController()).signal;

    this.el.querySelectorAll<HTMLButtonElement>('[data-h2-model]').forEach((btn) => {
      const id = normalizeH2Model(btn.dataset.h2Model);
      if (!id) return;
      this.modelBtns.set(id, btn);
      btn.addEventListener(
        'click',
        () => {
          if (this.model === id) return;
          uisfx.play('select');
          this.model = id;
          this.syncModelButtons();
          void this.refreshHiH2Only();
        },
        { signal },
      );
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-ks-basis]').forEach((btn) => {
      const rawBasis = btn.dataset.ksBasis;
      if (rawBasis !== 'h2' && rawBasis !== 'gas') return;
      const basis: KsBasis = rawBasis;
      this.ksBasisBtns.set(basis, btn);
      btn.addEventListener(
        'click',
        () => {
          if (this.ksBasis === basis) return;
          uisfx.play('select');
          this.ksBasis = basis;
          this.syncKsBasisButtons();
          this.drawKsPanel();
        },
        { signal },
      );
    });

    this.el.querySelector('[data-action="close"]')?.addEventListener('click', () => this.close(), { signal });
    this.el.querySelector('[data-action="export-csv"]')?.addEventListener('click', () => this.exportCsv('kinematics'), { signal });
    this.el.querySelector('[data-action="export-hih2-csv"]')?.addEventListener('click', () => this.exportCsv('hih2'), { signal });
    this.el.querySelector('[data-action="export-png"]')?.addEventListener('click', () => this.exportPng(), { signal });

    this._unbindBackdropClick?.();
    this._unbindBackdropClick = bindBackdropClickGuard(this.el, () => this.close());

    const grid = this.el.querySelector('.diskism-grid');
    if (grid && typeof ResizeObserver !== 'undefined') {
      this.ro = new ResizeObserver(() => {
        if (this.isOpen && !this.disposed) this.drawAllPanels();
      });
      this._roTargetEl = grid;
    }
  }

  private syncModelButtons(): void {
    for (const [id, btn] of this.modelBtns) {
      const active = id === this.model;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
  }

  private syncKsBasisButtons(): void {
    for (const [b, btn] of this.ksBasisBtns) {
      const active = b === this.ksBasis;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
  }

  private inferActiveSubhaloId(): number | undefined {
    const obj = store.get().activeObject;
    if (!obj) return undefined;
    for (const candidate of [obj.hdf5Path ?? '', obj.rawId ?? '', obj.name ?? '', obj.id ?? '']) {
      if (typeof candidate !== 'string') continue;
      const m = /(?:cutout_|subhalo_|subfind_|#)(\d+)/i.exec(candidate);
      if (m) {
        const parsed = Number.parseInt(m[1], 10);
        if (Number.isSafeInteger(parsed) && parsed >= 0) return parsed;
      }
    }
    return undefined;
  }

  private async refreshAll(): Promise<void> {
    if (this.disposed) return;
    this.abortCtrl?.abort();
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;
    const seq = ++this.reqSeq;
    this.loading = true;
    this.errorMsg = null;
    this.updateStatusBar();

    const subhaloId = this.inferActiveSubhaloId();
    try {
      // a file without stars has no kinematics, and its H I and H2 are still shown
      let noKinematics: string | null = null;
      const [kin, h2] = await Promise.all([
        fetchGalaxyKinematics({ subhalo_id: subhaloId }, { signal: ctrl.signal }).catch((err: unknown) => {
          if (isAbortError(err)) throw err;
          noKinematics = (err instanceof Error ? err.message : String(err)) || 'Unknown error';
          return null;
        }),
        fetchHiH2Analysis(
          {
            model: this.model,
            pixel_kpc: 1.0,
            subhalo_id: subhaloId,
          },
          { signal: ctrl.signal },
        ),
      ]);
      if (ctrl.signal.aborted || this.disposed || !this.isOpen || seq !== this.reqSeq) return;
      if ((kin && !isValidKinematics(kin)) || !isValidHiH2(h2)) {
        throw new Error('Invalid Disk ISM analysis response');
      }
      this.errorMsg = noKinematics;
      this.kinematics = kin;
      this.hih2 = h2;
      this.loading = false;
      this.syncHeaderAndPills();
      this.updateStatusBar();
      this.scheduleDraw(true);
    } catch (err) {
      if (ctrl.signal.aborted || this.disposed || !this.isOpen || isAbortError(err) || seq !== this.reqSeq) return;
      this.loading = false;
      this.errorMsg = (err instanceof Error ? err.message : String(err)) || 'Unknown error';
      if (this.snapBadgeEl && !this.hih2) this.snapBadgeEl.textContent = 'No data';
      this.updateStatusBar();
    } finally {
      if (this.abortCtrl === ctrl) this.abortCtrl = null;
    }
  }

  private async refreshHiH2Only(): Promise<void> {
    if (this.disposed) return;
    this.abortCtrl?.abort();
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;
    const seq = ++this.reqSeq;
    this.loading = true;
    this.errorMsg = null;
    this.updateStatusBar();
    const subhaloId = this.inferActiveSubhaloId();
    try {
      const h2 = await fetchHiH2Analysis(
        {
          model: this.model,
          pixel_kpc: 1.0,
          subhalo_id: subhaloId,
        },
        { signal: ctrl.signal },
      );
      if (ctrl.signal.aborted || this.disposed || !this.isOpen || seq !== this.reqSeq) return;
      if (!isValidHiH2(h2)) {
        throw new Error('Invalid HI/H2 analysis response');
      }
      this.hih2 = h2;
      this.loading = false;
      this.syncHeaderAndPills();
      this.updateStatusBar();
      this.scheduleDraw(false);
    } catch (err) {
      if (ctrl.signal.aborted || this.disposed || !this.isOpen || isAbortError(err) || seq !== this.reqSeq) return;
      this.loading = false;
      this.errorMsg = (err instanceof Error ? err.message : String(err)) || 'Unknown error';
      this.updateStatusBar();
    } finally {
      if (this.abortCtrl === ctrl) this.abortCtrl = null;
    }
  }

  private updateStatusBar(): void {
    if (!this.statusEl) return;
    this.statusEl.classList.toggle('is-error', Boolean(this.errorMsg));
    if (this.errorMsg) {
      this.statusEl.textContent = `Analysis error: ${this.errorMsg}`;
      return;
    }
    if (this.loading) {
      this.statusEl.textContent = `Computing on-the-fly stellar circularities & ${this.model.toUpperCase()} HI/H2 partitioning...`;
      return;
    }
    if (!this.kinematics || !this.hih2) {
      this.statusEl.textContent = 'Ready';
      return;
    }
    const kinMs = formatNum(this.kinematics.elapsed_ms, 1);
    const h2Ms = formatNum(this.hih2.elapsed_ms, 1);
    const starLabel = this.kinematics.stars_synthesized
      ? `${formatInt(this.kinematics.num_stars_aperture)} synthetic disk+bulge stars`
      : `${formatInt(this.kinematics.num_stars_aperture)} PartType4 stars`;
    const consErr = formatExp(this.hih2.mass_conservation_rel_err, 1);
    const ksCount = Array.isArray(this.hih2.ks_pixels) ? this.hih2.ks_pixels.length : 0;
    this.statusEl.innerHTML = `
      <span>${escapeHtml(starLabel)}\u2003${escapeHtml(this.hih2.model_name ?? this.model.toUpperCase())}\u2003${ksCount} KS pixels (${formatNum(this.hih2.pixel_kpc, 2)} kpc)\u2003Neutral-H ΔM/M = ${escapeHtml(consErr)}</span>
      <span class="mono">Kinematics ${kinMs} ms\u2003HI/H2 ${h2Ms} ms</span>
    `;
  }

  private syncHeaderAndPills(): void {
    const kin = this.kinematics;
    const h2 = this.hih2;
    if (!h2) return;

    if (this.snapBadgeEl) {
      const snapName = typeof h2.snapshot_name === 'string' && h2.snapshot_name ? h2.snapshot_name : 'Snapshot';
      this.snapBadgeEl.textContent = h2.is_demo_fallback
        ? `Demo: ${snapName}`
        : `${snapName} (z=${formatNum(h2.redshift, 2)})`;
      this.snapBadgeEl.classList.toggle('is-demo', Boolean(h2.is_demo_fallback));
    }

    const cKin = kin && isRecord(kin.catalog_comparison) ? kin.catalog_comparison : null;
    const cH2 = isRecord(h2.catalog_comparison) ? h2.catalog_comparison : null;
    const catParts: string[] = [];
    if (cKin) {
      catParts.push(
        `TNG Circs #${cKin.subhalo_id}: f_disk=${formatNum(cKin.circ_above_07_frac, 2)}`,
      );
    }
    if (cH2) {
      catParts.push(`TNG HI/H2 #${cH2.subhalo_id}: f_H2=${formatNum(cH2.f_h2, 2)}`);
    }
    if (this.catalogBadgeEl) {
      if (catParts.length > 0) {
        this.catalogBadgeEl.hidden = false;
        this.catalogBadgeEl.innerHTML = formatMathHtml(catParts.join('\u2003'));
      } else {
        this.catalogBadgeEl.hidden = true;
        this.catalogBadgeEl.textContent = '';
      }
    }

    const pill = (k: string, v: string, catVal?: string | null): string =>
      `<span class="diskism-pill"><span class="diskism-pill-k">${formatMathHtml(k)}</span><span class="diskism-pill-v">${formatMathHtml(v)}</span>${
        catVal ? `<span class="diskism-pill-cat">(TNG ${formatMathHtml(catVal)})</span>` : ''
      }</span>`;

    if (!kin) {
      // no stars, no stellar numbers: none of an earlier file stay either
      for (const el of [this.circSubEl, this.circPillsEl, this.rotSubEl, this.rotPillsEl]) el?.replaceChildren();
    } else {
      if (this.circSubEl) {
        this.circSubEl.innerHTML = formatMathHtml(
          `R_ap = ${formatNum(kin.aperture_kpc, 1)} kpc\u2003R_1/2,* = ${formatNum(kin.r_half_star_kpc, 1)} kpc`,
        );
      }
      if (this.circPillsEl) {
        this.circPillsEl.innerHTML = [
          pill('f_disk', formatNum(kin.circ_above_07_frac, 2), Number.isFinite(cKin?.circ_above_07_frac) ? formatNum(cKin?.circ_above_07_frac, 2) : null),
          pill('f_bulge', formatNum(kin.circ_twice_below_0_frac, 2), Number.isFinite(cKin?.circ_twice_below_0_frac) ? formatNum(cKin?.circ_twice_below_0_frac, 2) : null),
          pill('κ_rot', formatNum(kin.kappa_rot, 2)),
          pill('j*', `${formatInt(kin.j_star_kpc_kms)} kpc km/s`, Number.isFinite(cKin?.j_star_kpc_kms) ? formatInt(cKin?.j_star_kpc_kms) : null),
          pill('b/a', formatNum(kin.b_over_a, 2), Number.isFinite(cKin?.b_over_a) ? formatNum(cKin?.b_over_a, 2) : null),
          pill('c/a', formatNum(kin.c_over_a, 2), Number.isFinite(cKin?.c_over_a) ? formatNum(cKin?.c_over_a, 2) : null),
          pill('T', formatNum(kin.triaxiality, 2)),
        ].join('');
      }

      const rotBins = (Array.isArray(kin.rotation_curve) ? kin.rotation_curve : []).filter(isRecord);
      const starVsRange = finiteMinMax(rotBins.map((b) => b.star_v_over_sigma ?? Number.NaN));
      const peakVs = starVsRange ? starVsRange[1] : null;
      const gasVsRange = finiteMinMax(rotBins.map((b) => b.gas_v_over_sigma ?? Number.NaN));
      const peakGasVs = gasVsRange ? gasVsRange[1] : null;

      if (this.rotSubEl) {
        this.rotSubEl.innerHTML = formatMathHtml(
          `M* = ${formatMassLog(kin.stellar_mass_msun)}\u2003v_max = ${formatInt(kin.v_max_kms)} km/s`,
        );
      }
      if (this.rotPillsEl) {
        const lHatText = Array.isArray(kin.l_hat)
          ? `(${kin.l_hat.map((x) => formatNum(x, 2)).join(', ')})`
          : 'N/A';
        this.rotPillsEl.innerHTML = [
          pill('v_max', `${formatNum(kin.v_max_kms, 0)} km/s`),
          pill('Peak (v/σ)*', peakVs != null ? peakVs.toFixed(2) : 'N/A'),
          pill('Peak (v/σ)_gas', peakGasVs != null ? peakGasVs.toFixed(2) : 'N/A'),
          pill('L_hat', lHatText),
        ].join('');
      }
    }

    const hasRMol = typeof h2.r_mol_transition_kpc === 'number' && Number.isFinite(h2.r_mol_transition_kpc);
    if (this.radSubEl) {
      this.radSubEl.innerHTML = formatMathHtml(
        `${h2.model_name ?? this.model.toUpperCase()}${hasRMol ? `\u2003R_mol = ${formatNum(h2.r_mol_transition_kpc, 1)} kpc` : ''}`,
      );
    }
    if (this.radPillsEl) {
      this.radPillsEl.innerHTML = [
        pill('M_HI', formatMassLog(h2.m_hi_msun), Number.isFinite(cH2?.m_hi_msun) ? formatMassLog(cH2?.m_hi_msun) : null),
        pill('M_H2', formatMassLog(h2.m_h2_msun)),
        pill('f_H2', formatNum(h2.f_h2, 2), Number.isFinite(cH2?.f_h2) ? formatNum(cH2?.f_h2, 2) : null),
        pill('R_HI', `${formatNum(h2.r_half_hi_kpc, 1)} kpc`, Number.isFinite(cH2?.r_hi_kpc) ? formatNum(cH2?.r_hi_kpc, 1) : null),
        pill('R_H2', `${formatNum(h2.r_half_h2_kpc, 1)} kpc`, Number.isFinite(cH2?.r_h2_kpc) ? formatNum(cH2?.r_h2_kpc, 1) : null),
      ].join('');
    }

    if (this.ksPillsEl) {
      const hasTauDep = typeof h2.tau_dep_h2_gyr === 'number' && Number.isFinite(h2.tau_dep_h2_gyr);
      const ksLen = Array.isArray(h2.ks_pixels) ? h2.ks_pixels.length : 0;
      this.ksPillsEl.innerHTML = [
        pill(h2.sfr_estimate || 'SFR', `${formatNum(h2.total_sfr_msun_yr, 2)} M☉/yr`),
        pill('τ_dep,H2', hasTauDep ? `${formatNum(h2.tau_dep_h2_gyr, 2)} Gyr` : 'N/A'),
        pill('Pixels', `${ksLen}`),
        pill('Pixel Size', `${formatNum(h2.pixel_kpc, 2)} kpc`),
      ].join('');
    }
  }

  private getThemeColors() {
    const isLight = store.get().theme === 'light';
    return {
      isLight,
      bg: isLight ? '#fcfcfd' : '#0b0f15',
      grid: isLight ? 'rgba(15, 23, 42, 0.10)' : 'rgba(226, 232, 240, 0.10)',
      axis: isLight ? 'rgba(15, 23, 42, 0.40)' : 'rgba(226, 232, 240, 0.36)',
      text: isLight ? '#1e293b' : '#e2e8f0',
      muted: isLight ? '#475569' : '#94a3b8',
      bulgeFill: isLight ? 'rgba(220, 38, 38, 0.10)' : 'rgba(248, 113, 113, 0.14)',
      diskFill: isLight ? 'rgba(2, 132, 199, 0.11)' : 'rgba(56, 189, 248, 0.16)',
      curvePrimary: isLight ? '#0369a1' : '#38bdf8',
      curveSecondary: isLight ? '#c2410c' : '#fb923c',
      curveTertiary: isLight ? '#0f766e' : '#2dd4bf',
      curveQuaternary: isLight ? '#6d28d9' : '#c084fc',
      refLine: isLight ? 'rgba(51, 65, 85, 0.45)' : 'rgba(203, 213, 225, 0.36)',
    };
  }

  private prepareCanvas(canvas: HTMLCanvasElement | null | undefined): {
    ctx: CanvasRenderingContext2D;
    w: number;
    h: number;
  } | null {
    if (!canvas || typeof canvas.getBoundingClientRect !== 'function') return null;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(120, Math.floor(Number.isFinite(rect.width) ? rect.width : 0));
    const h = Math.max(90, Math.floor(Number.isFinite(rect.height) ? rect.height : 0));
    const dpr = Math.min(2, typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio) ? window.devicePixelRatio || 1 : 1);
    const pw = Math.round(w * dpr);
    const ph = Math.round(h * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w, h };
  }

  private drawAllPanels(): void {
    this.drawCircularityPanel();
    this.drawRotationPanel();
    this.drawRadialPanel();
    this.drawKsPanel();
  }

  private drawCircularityPanel(): void {
    const prep = this.prepareCanvas(this.circCanvas);
    if (!prep) return;
    const { ctx, w, h } = prep;
    const c = this.getThemeColors();

    ctx.fillStyle = c.bg;
    ctx.fillRect(0, 0, w, h);

    const kin = this.kinematics;
    if (!kin || !Array.isArray(kin.circularity_hist)) return;
    const bins = kin.circularity_hist.filter(
      (b) => isRecord(b) && Number.isFinite(b.eps_min) && Number.isFinite(b.eps_max) && Number.isFinite(b.pdf),
    );
    if (bins.length === 0) return;

    const pad = { l: 48, r: 16, t: 16, b: 32 };
    const pw = Math.max(40, w - pad.l - pad.r);
    const ph = Math.max(40, h - pad.t - pad.b);

    const xMin = -1.2;
    const xMax = 1.2;
    const pdfRange = finiteMinMax(bins.map((b) => b.pdf));
    const yMax = Math.max(0.5, pdfRange ? pdfRange[1] : 0.5) * 1.15;

    const toX = (eps: number) => pad.l + ((eps - xMin) / (xMax - xMin)) * pw;
    const toY = (pdf: number) => pad.t + ph - (pdf / yMax) * ph;

    // Shaded Bulge (eps < 0) and Cold Disk (eps > 0.7) bands
    ctx.fillStyle = c.bulgeFill;
    ctx.fillRect(toX(-1.2), pad.t, toX(0.0) - toX(-1.2), ph);
    ctx.fillStyle = c.diskFill;
    ctx.fillRect(toX(0.7), pad.t, toX(1.2) - toX(0.7), ph);

    // Grid lines
    ctx.strokeStyle = c.grid;
    ctx.lineWidth = 1;
    for (const xt of [-1.0, -0.5, 0.0, 0.5, 1.0]) {
      const gx = toX(xt);
      ctx.beginPath();
      ctx.moveTo(gx, pad.t);
      ctx.lineTo(gx, pad.t + ph);
      ctx.stroke();
    }
    for (let i = 1; i <= 4; i++) {
      const gy = pad.t + (ph * i) / 4;
      ctx.beginPath();
      ctx.moveTo(pad.l, gy);
      ctx.lineTo(pad.l + pw, gy);
      ctx.stroke();
    }

    // Threshold guides at eps = 0 and eps = 0.7
    ctx.save();
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = c.refLine;
    for (const xt of [0.0, 0.7]) {
      const gx = toX(xt);
      ctx.beginPath();
      ctx.moveTo(gx, pad.t);
      ctx.lineTo(gx, pad.t + ph);
      ctx.stroke();
    }
    ctx.restore();

    // Histogram fill & step outline
    ctx.beginPath();
    ctx.moveTo(toX(bins[0].eps_min), pad.t + ph);
    for (const b of bins) {
      ctx.lineTo(toX(b.eps_min), toY(b.pdf));
      ctx.lineTo(toX(b.eps_max), toY(b.pdf));
    }
    ctx.lineTo(toX(bins[bins.length - 1].eps_max), pad.t + ph);
    ctx.closePath();
    ctx.fillStyle = c.isLight ? 'rgba(3, 105, 161, 0.22)' : 'rgba(56, 189, 248, 0.24)';
    ctx.fill();

    ctx.beginPath();
    for (let i = 0; i < bins.length; i++) {
      const b = bins[i];
      if (i === 0) ctx.moveTo(toX(b.eps_min), toY(b.pdf));
      else ctx.lineTo(toX(b.eps_min), toY(b.pdf));
      ctx.lineTo(toX(b.eps_max), toY(b.pdf));
    }
    ctx.strokeStyle = c.curvePrimary;
    ctx.lineWidth = 1.8;
    ctx.stroke();

    // Region annotations
    const bulgePct = Number.isFinite(kin.circ_twice_below_0_frac) ? (kin.circ_twice_below_0_frac * 100).toFixed(0) : 'N/A';
    const diskPct = Number.isFinite(kin.circ_above_07_frac) ? (kin.circ_above_07_frac * 100).toFixed(0) : 'N/A';
    ctx.font = '600 10px -apple-system, BlinkMacSystemFont, system-ui, sans-serif';
    ctx.fillStyle = c.isLight ? '#b91c1c' : '#fca5a5';
    ctx.textAlign = 'left';
    ctx.fillText(`Bulge (${bulgePct}%)`, toX(-1.14), pad.t + 14);
    ctx.fillStyle = c.curvePrimary;
    ctx.textAlign = 'right';
    ctx.fillText(`Cold Disk (${diskPct}%)`, toX(1.16), pad.t + 14);

    // Axes & ticks
    ctx.strokeStyle = c.axis;
    ctx.lineWidth = 1;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    ctx.fillStyle = c.muted;
    ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'center';
    for (const xt of [-1.0, -0.5, 0.0, 0.5, 0.7, 1.0]) {
      ctx.fillText(xt.toFixed(1), toX(xt), pad.t + ph + 13);
    }
    ctx.textAlign = 'right';
    for (let i = 0; i <= 4; i++) {
      const val = (yMax * i) / 4;
      ctx.fillText(val.toFixed(1), pad.l - 5, toY(val) + 3);
    }

    ctx.fillStyle = c.text;
    ctx.font = '500 10.5px -apple-system, BlinkMacSystemFont, system-ui, sans-serif';
    drawMathText(ctx, 'Stellar Circularity ε = j_z / j_circ(r)', pad.l + pw * 0.5, h - 5, { align: 'center' });
    ctx.save();
    ctx.translate(13, pad.t + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'p(ε)', 0, 0, { align: 'center', baseline: 'middle' });
    ctx.restore();
  }

  private drawRotationPanel(): void {
    const prep = this.prepareCanvas(this.rotCanvas);
    if (!prep) return;
    const { ctx, w, h } = prep;
    const c = this.getThemeColors();

    ctx.fillStyle = c.bg;
    ctx.fillRect(0, 0, w, h);

    const kin = this.kinematics;
    const rotCurve = Array.isArray(kin?.rotation_curve) ? kin.rotation_curve.filter(isRecord) : [];
    if (!kin || rotCurve.length === 0) return;

    const pad = { l: 48, r: 16, t: 16, b: 32 };
    const pw = Math.max(40, w - pad.l - pad.r);
    const ph = Math.max(40, h - pad.t - pad.b);

    const lastRMax = rotCurve[rotCurve.length - 1].r_max_kpc;
    const rMax = Math.max(1.0, Number.isFinite(lastRMax) ? lastRMax : 1.0);
    let vTop = 100.0;
    for (const b of rotCurve) {
      if (Number.isFinite(b.v_circ_kms)) vTop = Math.max(vTop, b.v_circ_kms);
      if (typeof b.star_v_rot_kms === 'number' && Number.isFinite(b.star_v_rot_kms)) {
        vTop = Math.max(vTop, Math.abs(b.star_v_rot_kms));
      }
      if (typeof b.star_sigma_kms === 'number' && Number.isFinite(b.star_sigma_kms)) {
        vTop = Math.max(vTop, b.star_sigma_kms);
      }
      if (typeof b.gas_v_rot_kms === 'number' && Number.isFinite(b.gas_v_rot_kms)) {
        vTop = Math.max(vTop, Math.abs(b.gas_v_rot_kms));
      }
    }
    vTop = Math.ceil((vTop * 1.15) / 50) * 50;

    const toX = (r: number) => pad.l + (r / rMax) * pw;
    const toY = (v: number) => pad.t + ph - (Math.max(0, v) / vTop) * ph;

    // Grid
    ctx.strokeStyle = c.grid;
    ctx.lineWidth = 1;
    for (let i = 1; i <= 4; i++) {
      const gx = pad.l + (pw * i) / 4;
      ctx.beginPath();
      ctx.moveTo(gx, pad.t);
      ctx.lineTo(gx, pad.t + ph);
      ctx.stroke();
      const gy = pad.t + (ph * i) / 4;
      ctx.beginPath();
      ctx.moveTo(pad.l, gy);
      ctx.lineTo(pad.l + pw, gy);
      ctx.stroke();
    }

    const drawSeries = (
      pts: Array<[number, number]>,
      color: string,
      width: number,
      dashed = false,
    ) => {
      if (pts.length === 0) return;
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      if (dashed) ctx.setLineDash([5, 3]);
      ctx.beginPath();
      pts.forEach(([r, v], idx) => {
        const px = toX(r);
        const py = toY(v);
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
      ctx.restore();
    };

    const vcPts: Array<[number, number]> = rotCurve
      .filter((b) => Number.isFinite(b.r_mid_kpc) && Number.isFinite(b.v_circ_kms))
      .map((b) => [b.r_mid_kpc, b.v_circ_kms]);
    const starRotPts: Array<[number, number]> = rotCurve
      .filter((b) => Number.isFinite(b.r_mid_kpc) && typeof b.star_v_rot_kms === 'number' && Number.isFinite(b.star_v_rot_kms))
      .map((b) => [b.r_mid_kpc, Math.abs(b.star_v_rot_kms!)]);
    const gasRotPts: Array<[number, number]> = rotCurve
      .filter((b) => Number.isFinite(b.r_mid_kpc) && typeof b.gas_v_rot_kms === 'number' && Number.isFinite(b.gas_v_rot_kms))
      .map((b) => [b.r_mid_kpc, Math.abs(b.gas_v_rot_kms!)]);
    const starSigPts: Array<[number, number]> = rotCurve
      .filter((b) => Number.isFinite(b.r_mid_kpc) && typeof b.star_sigma_kms === 'number' && Number.isFinite(b.star_sigma_kms))
      .map((b) => [b.r_mid_kpc, b.star_sigma_kms!]);

    drawSeries(vcPts, c.text, 2.0, false);
    drawSeries(gasRotPts, c.curveTertiary, 1.9, false);
    drawSeries(starRotPts, c.curvePrimary, 1.9, false);
    drawSeries(starSigPts, c.curveSecondary, 1.6, true);

    // Legend
    const legend: Array<{ label: string; color: string; dashed?: boolean }> = [
      { label: 'v_circ', color: c.text },
      { label: 'v_rot,*', color: c.curvePrimary },
      { label: 'v_rot,gas', color: c.curveTertiary },
      { label: 'σ_*', color: c.curveSecondary, dashed: true },
    ];
    let lx = pad.l + 8;
    const ly = pad.t + 12;
    ctx.font = '500 10px ui-monospace, SFMono-Regular, Menlo, monospace';
    for (const item of legend) {
      ctx.save();
      ctx.strokeStyle = item.color;
      ctx.lineWidth = 2;
      if (item.dashed) ctx.setLineDash([4, 2]);
      ctx.beginPath();
      ctx.moveTo(lx, ly - 3);
      ctx.lineTo(lx + 14, ly - 3);
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = c.text;
      const drawnW = drawMathText(ctx, item.label, lx + 18, ly, { align: 'left' });
      lx += 18 + drawnW + 10;
    }

    // Axes
    ctx.strokeStyle = c.axis;
    ctx.lineWidth = 1;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    ctx.fillStyle = c.muted;
    ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'center';
    for (let i = 0; i <= 4; i++) {
      const rv = (rMax * i) / 4;
      ctx.fillText(rMax <= 5 ? rv.toFixed(2) : rv.toFixed(0), toX(rv), pad.t + ph + 13);
    }
    ctx.textAlign = 'right';
    for (let i = 0; i <= 4; i++) {
      const vv = (vTop * i) / 4;
      ctx.fillText(vv.toFixed(0), pad.l - 5, toY(vv) + 3);
    }

    ctx.fillStyle = c.text;
    ctx.font = '500 10.5px -apple-system, BlinkMacSystemFont, system-ui, sans-serif';
    drawMathText(ctx, 'Cylindrical Radius R [kpc]', pad.l + pw * 0.5, h - 5, { align: 'center' });
    ctx.save();
    ctx.translate(13, pad.t + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Velocity [km s^-1]', 0, 0, { align: 'center', baseline: 'middle' });
    ctx.restore();
  }

  private drawRadialPanel(): void {
    const prep = this.prepareCanvas(this.radCanvas);
    if (!prep) return;
    const { ctx, w, h } = prep;
    const c = this.getThemeColors();

    ctx.fillStyle = c.bg;
    ctx.fillRect(0, 0, w, h);

    const h2 = this.hih2;
    const radialProfile = Array.isArray(h2?.radial_profile) ? h2.radial_profile.filter(isRecord) : [];
    if (!h2 || radialProfile.length === 0) return;

    const pad = { l: 50, r: 16, t: 16, b: 32 };
    const pw = Math.max(40, w - pad.l - pad.r);
    const ph = Math.max(40, h - pad.t - pad.b);

    const rMax = Math.max(0.5, Number.isFinite(h2.max_radius_kpc) ? h2.max_radius_kpc : 0.5);
    const logs: number[] = [];
    for (const b of radialProfile) {
      if (Number.isFinite(b.sigma_hi_msun_pc2) && b.sigma_hi_msun_pc2 > 1e-4) logs.push(Math.log10(b.sigma_hi_msun_pc2));
      if (Number.isFinite(b.sigma_h2_msun_pc2) && b.sigma_h2_msun_pc2 > 1e-4) logs.push(Math.log10(b.sigma_h2_msun_pc2));
    }
    const logRange = finiteMinMax(logs);
    const yMin = logRange ? Math.max(-2.5, Math.floor(logRange[0] - 0.3)) : -1.5;
    const yMax = logRange ? Math.min(4.0, Math.ceil(logRange[1] + 0.4)) : 2.5;
    const ySpan = Math.max(1.5, yMax - yMin);

    const toX = (r: number) => pad.l + (r / rMax) * pw;
    const toY = (logSig: number) => pad.t + ph - ((logSig - yMin) / ySpan) * ph;

    // Grid
    ctx.strokeStyle = c.grid;
    ctx.lineWidth = 1;
    for (let i = 1; i <= 4; i++) {
      const gx = pad.l + (pw * i) / 4;
      ctx.beginPath();
      ctx.moveTo(gx, pad.t);
      ctx.lineTo(gx, pad.t + ph);
      ctx.stroke();
    }
    for (let ly = Math.ceil(yMin); ly <= Math.floor(yMax); ly++) {
      const gy = toY(ly);
      ctx.beginPath();
      ctx.moveTo(pad.l, gy);
      ctx.lineTo(pad.l + pw, gy);
      ctx.stroke();
    }

    // Molecular-to-atomic transition radius marker R_mol
    if (
      typeof h2.r_mol_transition_kpc === 'number' &&
      Number.isFinite(h2.r_mol_transition_kpc) &&
      h2.r_mol_transition_kpc >= 0 &&
      h2.r_mol_transition_kpc <= rMax
    ) {
      const rx = toX(h2.r_mol_transition_kpc);
      ctx.save();
      ctx.setLineDash([4, 3]);
      ctx.strokeStyle = c.curveQuaternary;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(rx, pad.t);
      ctx.lineTo(rx, pad.t + ph);
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = c.curveQuaternary;
      ctx.font = '600 10px -apple-system, BlinkMacSystemFont, system-ui, sans-serif';
      const alignDir = rx > pad.l + pw * 0.72 ? 'right' : 'left';
      const tx = rx > pad.l + pw * 0.72 ? rx - 4 : rx + 4;
      drawMathText(ctx, `R_mol ${h2.r_mol_transition_kpc.toFixed(1)} kpc`, tx, pad.t + 26, { align: alignDir });
    }

    const drawLogCurve = (getter: (b: HiH2RadialBin) => number, color: string) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      let started = false;
      for (const b of radialProfile) {
        const val = getter(b);
        if (!Number.isFinite(b.r_mid_kpc) || !Number.isFinite(val) || val <= 1e-4) {
          started = false;
          continue;
        }
        const lv = Math.log10(val);
        if (lv < yMin - 0.5) {
          started = false;
          continue;
        }
        const px = toX(b.r_mid_kpc);
        const py = toY(Math.max(yMin, Math.min(yMax, lv)));
        if (!started) {
          ctx.moveTo(px, py);
          started = true;
        } else {
          ctx.lineTo(px, py);
        }
      }
      ctx.stroke();
    };

    drawLogCurve((b) => b.sigma_hi_msun_pc2, c.curvePrimary);
    drawLogCurve((b) => b.sigma_h2_msun_pc2, c.curveSecondary);

    // Legend
    let lx = pad.l + 8;
    const ly = pad.t + 12;
    const modelLabel = (typeof h2.model === 'string' && h2.model ? h2.model : this.model).toUpperCase();
    ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
    for (const [label, col] of [
      ['Σ_HI (atomic)', c.curvePrimary],
      [`Σ_H2 (${modelLabel})`, c.curveSecondary],
    ] as const) {
      ctx.strokeStyle = col;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(lx, ly - 3);
      ctx.lineTo(lx + 14, ly - 3);
      ctx.stroke();
      ctx.fillStyle = c.text;
      const drawnW = drawMathText(ctx, label, lx + 18, ly, { align: 'left' });
      lx += 18 + drawnW + 12;
    }

    // Axes
    ctx.strokeStyle = c.axis;
    ctx.lineWidth = 1;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    ctx.fillStyle = c.muted;
    ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'center';
    for (let i = 0; i <= 4; i++) {
      const rv = (rMax * i) / 4;
      ctx.fillText(rMax <= 5 ? rv.toFixed(2) : rv.toFixed(0), toX(rv), pad.t + ph + 13);
    }
    for (let lyTick = Math.ceil(yMin); lyTick <= Math.floor(yMax); lyTick++) {
      drawMathText(ctx, `10^{${lyTick}}`, pad.l - 5, toY(lyTick) + 3, { align: 'right' });
    }

    ctx.fillStyle = c.text;
    ctx.font = '500 10.5px -apple-system, BlinkMacSystemFont, system-ui, sans-serif';
    drawMathText(ctx, 'Galactocentric Radius R [kpc]', pad.l + pw * 0.5, h - 5, { align: 'center' });
    ctx.save();
    ctx.translate(13, pad.t + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Σ [M☉ pc⁻²]', 0, 0, { align: 'center', baseline: 'middle' });
    ctx.restore();
  }

  private drawKsPanel(): void {
    const prep = this.prepareCanvas(this.ksCanvas);
    if (!prep) return;
    const { ctx, w, h } = prep;
    const c = this.getThemeColors();

    ctx.fillStyle = c.bg;
    ctx.fillRect(0, 0, w, h);

    const h2 = this.hih2;
    if (!h2) return;

    const pad = { l: 52, r: 44, t: 16, b: 32 };
    const pw = Math.max(40, w - pad.l - pad.r);
    const ph = Math.max(40, h - pad.t - pad.b);

    const pts: Array<{ lx: number; ly: number; r: number }> = [];
    const ksPixels = Array.isArray(h2.ks_pixels) ? h2.ks_pixels.filter(isRecord) : [];
    for (const p of ksPixels) {
      const sx = this.ksBasis === 'h2' ? p.sigma_h2 : p.sigma_gas;
      if (
        Number.isFinite(sx) &&
        sx > 1e-4 &&
        Number.isFinite(p.sigma_sfr) &&
        p.sigma_sfr > 1e-7 &&
        Number.isFinite(p.r_kpc)
      ) {
        pts.push({ lx: Math.log10(sx), ly: Math.log10(p.sigma_sfr), r: Math.max(0, p.r_kpc) });
      }
    }

    let xMin = -0.5;
    let xMax = 3.0;
    let yMin = -4.5;
    let yMax = 0.5;
    if (pts.length > 0) {
      const xRange = finiteMinMax(pts.map((p) => p.lx));
      const yRange = finiteMinMax(pts.map((p) => p.ly));
      if (xRange && yRange) {
        xMin = Math.min(-0.5, Math.floor(xRange[0] - 0.25));
        xMax = Math.max(2.5, Math.ceil(xRange[1] + 0.25));
        yMin = Math.min(-4.2, Math.floor(yRange[0] - 0.3));
        yMax = Math.max(0.2, Math.ceil(yRange[1] + 0.3));
      }
    }

    const toX = (lx: number) => pad.l + ((lx - xMin) / Math.max(1e-6, xMax - xMin)) * pw;
    const toY = (ly: number) => pad.t + ph - ((ly - yMin) / Math.max(1e-6, yMax - yMin)) * ph;

    // Grid
    ctx.strokeStyle = c.grid;
    ctx.lineWidth = 1;
    for (let lx = Math.ceil(xMin); lx <= Math.floor(xMax); lx++) {
      const gx = toX(lx);
      ctx.beginPath();
      ctx.moveTo(gx, pad.t);
      ctx.lineTo(gx, pad.t + ph);
      ctx.stroke();
    }
    for (let ly = Math.ceil(yMin); ly <= Math.floor(yMax); ly++) {
      const gy = toY(ly);
      ctx.beginPath();
      ctx.moveTo(pad.l, gy);
      ctx.lineTo(pad.l + pw, gy);
      ctx.stroke();
    }

    // Constant depletion-time lines (0.1, 1, 2, 10 Gyr) + Kennicutt+98 when basis === 'gas'
    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l, pad.t, pw, ph);
    ctx.clip();

    const refLines = Array.isArray(h2.ks_reference_lines) ? h2.ks_reference_lines.filter(isRecord) : [];
    for (const ref of refLines) {
      if (ref.basis === 'gas' && this.ksBasis !== 'gas') continue;
      if (!Number.isFinite(ref.slope) || !Number.isFinite(ref.intercept)) continue;
      const isK98 = ref.tau_dep_gyr == null;
      ctx.save();
      ctx.strokeStyle = isK98 ? c.curveSecondary : c.refLine;
      ctx.lineWidth = isK98 ? 1.5 : 1.0;
      ctx.setLineDash(isK98 ? [6, 3] : [4, 4]);
      ctx.beginPath();
      const y0 = ref.intercept + ref.slope * xMin;
      const y1 = ref.intercept + ref.slope * xMax;
      ctx.moveTo(toX(xMin), toY(y0));
      ctx.lineTo(toX(xMax), toY(y1));
      ctx.stroke();
      ctx.restore();

      // Label depletion time along right side
      const lxLabel = xMax - 0.12 * (xMax - xMin);
      const lyLabel = ref.intercept + ref.slope * lxLabel;
      if (lyLabel > yMin + 0.2 && lyLabel < yMax - 0.15) {
        ctx.fillStyle = isK98 ? c.curveSecondary : c.muted;
        ctx.font = '500 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.textAlign = 'right';
        ctx.fillText(typeof ref.label === 'string' ? ref.label : '', toX(xMax) - 4, toY(lyLabel) - 3);
      }
    }

    // Scatter points color-coded by galactocentric radius R
    const rMaxCol = Math.max(0.5, Number.isFinite(h2.max_radius_kpc) ? h2.max_radius_kpc : 0.5);
    for (const p of pts) {
      const t = Math.min(1, p.r / rMaxCol);
      ctx.fillStyle = sampleRamp(t, c.isLight);
      ctx.beginPath();
      ctx.arc(toX(p.lx), toY(p.ly), 2.5, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
    if (h2.sfr_estimate) {
      ctx.fillStyle = c.text;
      ctx.font = '500 10px -apple-system, BlinkMacSystemFont, system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText(h2.sfr_estimate, pad.l, pad.t - 5);
    }

    // Vertical radius colorbar on right margin
    const cbX = pad.l + pw + 8;
    const cbW = 8;
    const steps = 28;
    for (let i = 0; i < steps; i++) {
      const t = 1 - i / (steps - 1);
      ctx.fillStyle = sampleRamp(t, c.isLight);
      const y0 = pad.t + (ph * i) / steps;
      ctx.fillRect(cbX, y0, cbW, ph / steps + 1);
    }
    ctx.strokeStyle = c.axis;
    ctx.strokeRect(cbX, pad.t, cbW, ph);
    ctx.fillStyle = c.muted;
    ctx.font = '9px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'left';
    ctx.fillText(`${rMaxCol <= 5 ? rMaxCol.toFixed(1) : rMaxCol.toFixed(0)}`, cbX + cbW + 3, pad.t + 8);
    ctx.fillText('0', cbX + cbW + 3, pad.t + ph);
    ctx.fillText('R', cbX + 1, pad.t - 4);

    // Axes & ticks
    ctx.strokeStyle = c.axis;
    ctx.lineWidth = 1;
    ctx.strokeRect(pad.l, pad.t, pw, ph);

    ctx.fillStyle = c.muted;
    ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'center';
    for (let lx = Math.ceil(xMin); lx <= Math.floor(xMax); lx++) {
      ctx.fillText(`${lx}`, toX(lx), pad.t + ph + 13);
    }
    ctx.textAlign = 'right';
    for (let ly = Math.ceil(yMin); ly <= Math.floor(yMax); ly++) {
      ctx.fillText(`${ly}`, pad.l - 5, toY(ly) + 3);
    }

    ctx.fillStyle = c.text;
    ctx.font = '500 10.5px -apple-system, BlinkMacSystemFont, system-ui, sans-serif';
    const modelLabel = (typeof h2.model === 'string' && h2.model ? h2.model : this.model).toUpperCase();
    const xTitle =
      this.ksBasis === 'h2'
        ? `log_10(Σ_H2 / [M☉ pc⁻²]) [${modelLabel}]`
        : 'log_10(Σ_gas / [M☉ pc⁻²])';
    drawMathText(ctx, xTitle, pad.l + pw * 0.5, h - 5, { align: 'center' });
    ctx.save();
    ctx.translate(13, pad.t + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'log_10(Σ_SFR [M☉ yr⁻¹ kpc⁻²])', 0, 0, { align: 'center', baseline: 'middle' });
    ctx.restore();
  }

  private exportCsv(kind: 'kinematics' | 'hih2'): void {
    const exportsList = buildDiskIsmCsvExports(this.kinematics, this.hih2, this.model);
    const item = exportsList.find((entry) => entry.kind === kind);
    if (!item || !item.content) return;
    uisfx.play('select');
    const blob = new Blob([item.content], { type: 'text/csv;charset=utf-8' });
    downloadBlob(item.filename, blob);
    const label =
      kind === 'kinematics' ? 'Exported Disk Kinematics CSV' : 'Exported HI/H2 Profiles CSV';
    this.opts?.onNotify?.(label, item.filename);
  }

  private exportPng(): void {
    const kinSnap = this.kinematics;
    const h2Snap = this.hih2;
    const modelSnap = this.model;
    if (this.disposed || !kinSnap || !h2Snap) return;
    uisfx.play('select');
    const c = this.getThemeColors();
    const scale = 2;
    const outW = 1600;
    const outH = 1040;
    const headH = 56;
    const gap = 16;
    const cellW = Math.floor((outW - gap * 3) / 2);
    const cellH = Math.floor((outH - headH - gap * 3) / 2);

    const out = document.createElement('canvas');
    out.width = outW * scale;
    out.height = outH * scale;
    const ctx = out.getContext('2d');
    if (!ctx || typeof out.toBlob !== 'function') return;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);

    const snapName = typeof kinSnap.snapshot_name === 'string' && kinSnap.snapshot_name ? kinSnap.snapshot_name : 'galaxy';
    ctx.fillStyle = c.bg;
    ctx.fillRect(0, 0, outW, outH);
    ctx.fillStyle = c.text;
    ctx.font = '600 18px -apple-system, BlinkMacSystemFont, system-ui, sans-serif';
    ctx.fillText(
      `HaloSight — Disk Kinematics & HI/H2 Lab (${snapName})`,
      gap,
      26,
    );
    ctx.fillStyle = c.muted;
    ctx.font = '12px ui-monospace, SFMono-Regular, Menlo, monospace';
    drawMathText(
      ctx,
      `Model: ${h2Snap.model_name ?? modelSnap.toUpperCase()}\u2003f_{disk}=${formatNum(kinSnap.circ_above_07_frac, 2)}\u2003f_{bulge}=${formatNum(kinSnap.circ_twice_below_0_frac, 2)}\u2003κ_{rot}=${formatNum(kinSnap.kappa_rot, 2)}\u2003c/a=${formatNum(kinSnap.c_over_a, 2)}\u2003f_{H2}=${formatNum(h2Snap.f_h2, 2)}`,
      gap,
      46,
      { align: 'left', size: 12, color: c.muted, family: 'ui-monospace, SFMono-Regular, Menlo, monospace' },
    );

    const panels: Array<[HTMLCanvasElement, number, number]> = [
      [this.circCanvas, gap, headH + gap],
      [this.rotCanvas, gap * 2 + cellW, headH + gap],
      [this.radCanvas, gap, headH + gap * 2 + cellH],
      [this.ksCanvas, gap * 2 + cellW, headH + gap * 2 + cellH],
    ];
    for (const [src, x, y] of panels) {
      if (src && src.width > 0 && src.height > 0) {
        const ratio = Math.min(cellW / src.width, cellH / src.height);
        const dw = src.width * ratio;
        const dh = src.height * ratio;
        ctx.drawImage(src, x + (cellW - dw) * 0.5, y + (cellH - dh) * 0.5, dw, dh);
      }
      ctx.strokeStyle = c.axis;
      ctx.strokeRect(x, y, cellW, cellH);
    }

    out.toBlob((blob) => {
      if (!blob || this.disposed) return;
      const slug = snapName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_|_$/g, '');
      downloadBlob(`${slug || 'galaxy'}_disk_ism_${modelSnap}${h2Snap.sfr_estimate ? SFR_ESTIMATE_FILE : ''}.png`, blob);
      this.opts?.onNotify?.('Exported 4-Panel PNG', `${modelSnap.toUpperCase()} publication figure`);
    }, 'image/png');
  }

  destroy(): void {
    this.disposed = true;
    this.close({ silent: true });
    this.dispose();
    this.el?.remove?.();
  }
}
