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
export interface DiskIsmCsvExportItem {
  kind: 'kinematics' | 'hih2';
  filename: string;
  content: string;
}

export function buildDiskIsmCsvExports(
  kinematics: Pick<GalaxyKinematicsResponse, 'snapshot_name' | 'csv'> | null,
  hih2: Pick<HiH2AnalysisResponse, 'csv'> | null,
  model: string,
): DiskIsmCsvExportItem[] {
  const slug =
    (kinematics?.snapshot_name ?? 'galaxy')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'galaxy';
  const modelSlug =
    model
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'model';

  const items: DiskIsmCsvExportItem[] = [];
  const kinCsv = kinematics?.csv?.trim();
  if (kinCsv) {
    items.push({
      kind: 'kinematics',
      filename: `${slug}_disk_kinematics.csv`,
      content: `${kinCsv}\n`,
    });
  }
  const hih2Csv = hih2?.csv?.trim();
  if (hih2Csv) {
    items.push({
      kind: 'hih2',
      filename: `${slug}_disk_hih2_${modelSlug}.csv`,
      content: `${hih2Csv}\n`,
    });
  }
  return items;
}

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

let stylesInjected = false;
function ensureDiskIsmStyles(): void {
  if (stylesInjected || typeof document === 'undefined') return;
  stylesInjected = true;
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
  const clamped = Math.max(0, Math.min(1, t));
  const stops = isLight ? VIRIDIS_LIGHT_STOPS : PLASMA_STOPS;
  const scaled = clamped * (stops.length - 1);
  const idx = Math.min(stops.length - 2, Math.floor(scaled));
  const frac = scaled - idx;
  const a = stops[idx];
  const b = stops[idx + 1];
  const r = Math.round(a[0] + (b[0] - a[0]) * frac);
  const g = Math.round(a[1] + (b[1] - a[1]) * frac);
  const bl = Math.round(a[2] + (b[2] - a[2]) * frac);
  return `rgb(${r}, ${g}, ${bl})`;
}

function formatMassLog(msun: number): string {
  if (!Number.isFinite(msun) || msun <= 0) return 'N/A';
  return `10^${Math.log10(msun).toFixed(2)} M☉`;
}

function formatNum(v: number | null | undefined, digits = 2): string {
  if (typeof v !== 'number' || !Number.isFinite(v)) return 'N/A';
  return v.toFixed(digits);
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
      if (this.isOpen && changed.has('theme')) {
        this.drawAllPanels();
      }
      if (this.isOpen && changed.has('activeObject')) {
        void this.refreshAll();
      }
    });
  }

  open(): void {
    this.el.setAttribute('aria-hidden', 'false');
    if (this.ro && this._roTargetEl) this.ro.observe(this._roTargetEl);
    (this._focusTrap ??= new ModalFocusTrap(this.el)).activate();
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
    if (typeof params.h2Model === 'string' && params.h2Model.trim()) {
      const norm = params.h2Model.trim().toLowerCase();
      if (norm === 'kmt09' || norm === 'br06') {
        this.model = norm as H2ModelId;
      }
    }
    if (typeof params.computeKs === 'boolean') {
      this.ksBasis = params.computeKs ? 'h2' : 'gas';
    }
    this.syncModelButtons();
    this.syncKsBasisButtons();
    if (this.isOpen) {
      void this.refreshAll();
    }
  }

  close(opts?: { silent?: boolean }): void {
    this.el.setAttribute('aria-hidden', 'true');
    this.ro?.disconnect();
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!this.isOpen) return;
    this.isOpen = false;
    this.cancelPendingRequests();
    if (!opts?.silent) uisfx.play('popover-close');
    this.el.classList.remove('open');
    this.opts.onClose?.();
  }

  dispose(): void {
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.isOpen = false;
    this.cancelPendingRequests();
    this.ro?.disconnect();
    this.ro = null;
    this.unsubStore?.();
    this.unsubStore = null;
  }

  private cancelPendingRequests(): void {
    this.abortCtrl?.abort();
    this.abortCtrl = null;
    this.reqSeq += 1;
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
                  `<button type="button" class="diskism-seg-btn${m.id === this.model ? ' active' : ''}" data-h2-model="${m.id}" data-tooltip="${m.title}">${m.label}</button>`,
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
                <button type="button" data-ks-basis="h2" class="active">Σ_H2</button>
                <button type="button" data-ks-basis="gas">Σ_gas</button>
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

    this.el.querySelectorAll<HTMLButtonElement>('[data-h2-model]').forEach((btn) => {
      const id = btn.dataset.h2Model as H2ModelId;
      this.modelBtns.set(id, btn);
      btn.addEventListener('click', () => {
        if (this.model === id) return;
        uisfx.play('select');
        this.model = id;
        this.syncModelButtons();
        void this.refreshHiH2Only();
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-ks-basis]').forEach((btn) => {
      const basis = btn.dataset.ksBasis as KsBasis;
      this.ksBasisBtns.set(basis, btn);
      btn.addEventListener('click', () => {
        if (this.ksBasis === basis) return;
        uisfx.play('select');
        this.ksBasis = basis;
        this.syncKsBasisButtons();
        this.drawKsPanel();
      });
    });

    this.el.querySelector('[data-action="close"]')?.addEventListener('click', () => this.close());
    this.el.querySelector('[data-action="export-csv"]')?.addEventListener('click', () => this.exportCsv('kinematics'));
    this.el.querySelector('[data-action="export-hih2-csv"]')?.addEventListener('click', () => this.exportCsv('hih2'));
    this.el.querySelector('[data-action="export-png"]')?.addEventListener('click', () => this.exportPng());

    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) this.close();
    });

    const grid = this.el.querySelector('.diskism-grid');
    if (grid && typeof ResizeObserver !== 'undefined') {
      this.ro = new ResizeObserver(() => {
        if (this.isOpen) this.drawAllPanels();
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
    for (const candidate of [obj.hdf5Path ?? '', obj.rawId ?? '', obj.name ?? '', obj.id ?? '']) {
      const m = /(?:cutout_|subhalo_|subfind_|#)(\d+)/i.exec(candidate);
      if (m) {
        const parsed = Number.parseInt(m[1], 10);
        if (Number.isFinite(parsed)) return parsed;
      }
    }
    return undefined;
  }

  private async refreshAll(): Promise<void> {
    this.abortCtrl?.abort();
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;
    const seq = ++this.reqSeq;
    this.loading = true;
    this.errorMsg = null;
    this.updateStatusBar();

    const subhaloId = this.inferActiveSubhaloId();
    try {
      const [kin, h2] = await Promise.all([
        fetchGalaxyKinematics({ subhalo_id: subhaloId, fallback_preset: 'demo-cgm' }, { signal: ctrl.signal }),
        fetchHiH2Analysis(
          {
            model: this.model,
            pixel_kpc: 1.0,
            subhalo_id: subhaloId,
            fallback_preset: 'demo-cgm',
          },
          { signal: ctrl.signal },
        ),
      ]);
      if (ctrl.signal.aborted || seq !== this.reqSeq) return;
      this.kinematics = kin;
      this.hih2 = h2;
      this.loading = false;
      this.syncHeaderAndPills();
      this.updateStatusBar();
      requestAnimationFrame(() => this.drawAllPanels());
    } catch (err) {
      if (ctrl.signal.aborted || seq !== this.reqSeq) return;
      this.loading = false;
      this.errorMsg = err instanceof Error ? err.message : String(err);
      this.updateStatusBar();
    }
  }

  private async refreshHiH2Only(): Promise<void> {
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
          fallback_preset: 'demo-cgm',
        },
        { signal: ctrl.signal },
      );
      if (ctrl.signal.aborted || seq !== this.reqSeq) return;
      this.hih2 = h2;
      this.loading = false;
      this.syncHeaderAndPills();
      this.updateStatusBar();
      requestAnimationFrame(() => {
        this.drawRadialPanel();
        this.drawKsPanel();
      });
    } catch (err) {
      if (ctrl.signal.aborted || seq !== this.reqSeq) return;
      this.loading = false;
      this.errorMsg = err instanceof Error ? err.message : String(err);
      this.updateStatusBar();
    }
  }

  private updateStatusBar(): void {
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
    const kinMs = this.kinematics.elapsed_ms.toFixed(1);
    const h2Ms = this.hih2.elapsed_ms.toFixed(1);
    const starLabel = this.kinematics.stars_synthesized
      ? `${this.kinematics.num_stars_aperture.toLocaleString()} synthetic disk+bulge stars`
      : `${this.kinematics.num_stars_aperture.toLocaleString()} PartType4 stars`;
    const consErr = this.hih2.mass_conservation_rel_err.toExponential(1);
    this.statusEl.innerHTML = `
      <span>${escapeHtml(starLabel)}\u2003${escapeHtml(this.hih2.model_name)}\u2003${this.hih2.ks_pixels.length} KS pixels (${this.hih2.pixel_kpc.toFixed(2)} kpc)\u2003Neutral-H ΔM/M = ${escapeHtml(consErr)}</span>
      <span class="mono">Kinematics ${kinMs} ms\u2003HI/H2 ${h2Ms} ms</span>
    `;
  }

  private syncHeaderAndPills(): void {
    const kin = this.kinematics;
    const h2 = this.hih2;
    if (!kin || !h2) return;

    this.snapBadgeEl.textContent = kin.is_demo_fallback
      ? `Demo Fallback: ${kin.snapshot_name}`
      : `${kin.snapshot_name} (z=${kin.redshift.toFixed(2)})`;
    this.snapBadgeEl.classList.toggle('is-demo', kin.is_demo_fallback);

    const catParts: string[] = [];
    if (kin.catalog_comparison) {
      const c = kin.catalog_comparison;
      catParts.push(
        `TNG Circs #${c.subhalo_id}: f_disk=${formatNum(c.circ_above_07_frac, 2)}`,
      );
    }
    if (h2.catalog_comparison) {
      const c = h2.catalog_comparison;
      catParts.push(`TNG HI/H2 #${c.subhalo_id}: f_H2=${formatNum(c.f_h2, 2)}`);
    }
    if (catParts.length > 0) {
      this.catalogBadgeEl.hidden = false;
      this.catalogBadgeEl.innerHTML = formatMathHtml(catParts.join('\u2003'));
    } else {
      this.catalogBadgeEl.hidden = true;
      this.catalogBadgeEl.textContent = '';
    }

    const pill = (k: string, v: string, catVal?: string | null): string =>
      `<span class="diskism-pill"><span class="diskism-pill-k">${formatMathHtml(k)}</span><span class="diskism-pill-v">${formatMathHtml(v)}</span>${
        catVal ? `<span class="diskism-pill-cat">(TNG ${formatMathHtml(catVal)})</span>` : ''
      }</span>`;

    const cKin = kin.catalog_comparison;
    this.circSubEl.innerHTML = formatMathHtml(
      `R_ap = ${kin.aperture_kpc.toFixed(1)} kpc\u2003R_1/2,* = ${kin.r_half_star_kpc.toFixed(1)} kpc`,
    );
    this.circPillsEl.innerHTML = [
      pill('f_disk', kin.circ_above_07_frac.toFixed(2), cKin?.circ_above_07_frac != null ? cKin.circ_above_07_frac.toFixed(2) : null),
      pill('f_bulge', kin.circ_twice_below_0_frac.toFixed(2), cKin?.circ_twice_below_0_frac != null ? cKin.circ_twice_below_0_frac.toFixed(2) : null),
      pill('κ_rot', kin.kappa_rot.toFixed(2)),
      pill('j*', `${Math.round(kin.j_star_kpc_kms)} kpc km/s`, cKin?.j_star_kpc_kms != null ? `${Math.round(cKin.j_star_kpc_kms)}` : null),
      pill('b/a', kin.b_over_a.toFixed(2), cKin?.b_over_a != null ? cKin.b_over_a.toFixed(2) : null),
      pill('c/a', kin.c_over_a.toFixed(2), cKin?.c_over_a != null ? cKin.c_over_a.toFixed(2) : null),
      pill('T', kin.triaxiality.toFixed(2)),
    ].join('');

    const validStarVs = kin.rotation_curve
      .map((b) => b.star_v_over_sigma)
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    const peakVs = validStarVs.length > 0 ? Math.max(...validStarVs) : null;
    const validGasVs = kin.rotation_curve
      .map((b) => b.gas_v_over_sigma)
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    const peakGasVs = validGasVs.length > 0 ? Math.max(...validGasVs) : null;

    this.rotSubEl.innerHTML = formatMathHtml(
      `M* = ${formatMassLog(kin.stellar_mass_msun)}\u2003v_max = ${Math.round(kin.v_max_kms)} km/s`,
    );
    this.rotPillsEl.innerHTML = [
      pill('v_max', `${kin.v_max_kms.toFixed(0)} km/s`),
      pill('Peak (v/σ)*', peakVs != null ? peakVs.toFixed(2) : 'N/A'),
      pill('Peak (v/σ)_gas', peakGasVs != null ? peakGasVs.toFixed(2) : 'N/A'),
      pill('L_hat', `(${kin.l_hat.map((x) => x.toFixed(2)).join(', ')})`),
    ].join('');

    const cH2 = h2.catalog_comparison;
    this.radSubEl.innerHTML = formatMathHtml(
      `${h2.model_name}${h2.r_mol_transition_kpc != null ? `\u2003R_mol = ${h2.r_mol_transition_kpc.toFixed(1)} kpc` : ''}`,
    );
    this.radPillsEl.innerHTML = [
      pill('M_HI', formatMassLog(h2.m_hi_msun), cH2?.m_hi_msun != null ? formatMassLog(cH2.m_hi_msun) : null),
      pill('M_H2', formatMassLog(h2.m_h2_msun)),
      pill('f_H2', h2.f_h2.toFixed(2), cH2?.f_h2 != null ? cH2.f_h2.toFixed(2) : null),
      pill('R_HI', `${h2.r_half_hi_kpc.toFixed(1)} kpc`, cH2?.r_hi_kpc != null ? `${cH2.r_hi_kpc.toFixed(1)}` : null),
      pill('R_H2', `${h2.r_half_h2_kpc.toFixed(1)} kpc`, cH2?.r_h2_kpc != null ? `${cH2.r_h2_kpc.toFixed(1)}` : null),
    ].join('');

    this.ksPillsEl.innerHTML = [
      pill('SFR', `${h2.total_sfr_msun_yr.toFixed(2)} M☉/yr`),
      pill('τ_dep,H2', h2.tau_dep_h2_gyr != null ? `${h2.tau_dep_h2_gyr.toFixed(2)} Gyr` : 'N/A'),
      pill('Pixels', `${h2.ks_pixels.length}`),
      pill('Pixel Size', `${h2.pixel_kpc.toFixed(2)} kpc`),
    ].join('');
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

  private prepareCanvas(canvas: HTMLCanvasElement): {
    ctx: CanvasRenderingContext2D;
    w: number;
    h: number;
  } | null {
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(120, Math.floor(rect.width));
    const h = Math.max(90, Math.floor(rect.height));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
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
    if (!kin || kin.circularity_hist.length === 0) return;

    const pad = { l: 48, r: 16, t: 16, b: 32 };
    const pw = Math.max(40, w - pad.l - pad.r);
    const ph = Math.max(40, h - pad.t - pad.b);

    const xMin = -1.2;
    const xMax = 1.2;
    const yMax = Math.max(0.5, ...kin.circularity_hist.map((b) => b.pdf)) * 1.15;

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
    ctx.moveTo(toX(kin.circularity_hist[0].eps_min), pad.t + ph);
    for (const b of kin.circularity_hist) {
      ctx.lineTo(toX(b.eps_min), toY(b.pdf));
      ctx.lineTo(toX(b.eps_max), toY(b.pdf));
    }
    ctx.lineTo(toX(kin.circularity_hist[kin.circularity_hist.length - 1].eps_max), pad.t + ph);
    ctx.closePath();
    ctx.fillStyle = c.isLight ? 'rgba(3, 105, 161, 0.22)' : 'rgba(56, 189, 248, 0.24)';
    ctx.fill();

    ctx.beginPath();
    for (let i = 0; i < kin.circularity_hist.length; i++) {
      const b = kin.circularity_hist[i];
      if (i === 0) ctx.moveTo(toX(b.eps_min), toY(b.pdf));
      else ctx.lineTo(toX(b.eps_min), toY(b.pdf));
      ctx.lineTo(toX(b.eps_max), toY(b.pdf));
    }
    ctx.strokeStyle = c.curvePrimary;
    ctx.lineWidth = 1.8;
    ctx.stroke();

    // Region annotations
    ctx.font = '600 10px -apple-system, BlinkMacSystemFont, system-ui, sans-serif';
    ctx.fillStyle = c.isLight ? '#b91c1c' : '#fca5a5';
    ctx.textAlign = 'left';
    ctx.fillText(`Bulge (${(kin.circ_twice_below_0_frac * 100).toFixed(0)}%)`, toX(-1.14), pad.t + 14);
    ctx.fillStyle = c.curvePrimary;
    ctx.textAlign = 'right';
    ctx.fillText(`Cold Disk (${(kin.circ_above_07_frac * 100).toFixed(0)}%)`, toX(1.16), pad.t + 14);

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
    if (!kin || kin.rotation_curve.length === 0) return;

    const pad = { l: 48, r: 16, t: 16, b: 32 };
    const pw = Math.max(40, w - pad.l - pad.r);
    const ph = Math.max(40, h - pad.t - pad.b);

    const rMax = Math.max(1.0, kin.rotation_curve[kin.rotation_curve.length - 1].r_max_kpc);
    let vTop = 100.0;
    for (const b of kin.rotation_curve) {
      vTop = Math.max(
        vTop,
        b.v_circ_kms,
        Math.abs(b.star_v_rot_kms ?? 0),
        b.star_sigma_kms ?? 0,
        Math.abs(b.gas_v_rot_kms ?? 0),
      );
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

    const vcPts: Array<[number, number]> = kin.rotation_curve.map((b) => [b.r_mid_kpc, b.v_circ_kms]);
    const starRotPts: Array<[number, number]> = kin.rotation_curve
      .filter((b) => b.star_v_rot_kms != null)
      .map((b) => [b.r_mid_kpc, Math.abs(b.star_v_rot_kms!)]);
    const gasRotPts: Array<[number, number]> = kin.rotation_curve
      .filter((b) => b.gas_v_rot_kms != null)
      .map((b) => [b.r_mid_kpc, Math.abs(b.gas_v_rot_kms!)]);
    const starSigPts: Array<[number, number]> = kin.rotation_curve
      .filter((b) => b.star_sigma_kms != null)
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
    if (!h2 || h2.radial_profile.length === 0) return;

    const pad = { l: 50, r: 16, t: 16, b: 32 };
    const pw = Math.max(40, w - pad.l - pad.r);
    const ph = Math.max(40, h - pad.t - pad.b);

    const rMax = Math.max(0.5, h2.max_radius_kpc);
    const logs: number[] = [];
    for (const b of h2.radial_profile) {
      if (b.sigma_hi_msun_pc2 > 1e-4) logs.push(Math.log10(b.sigma_hi_msun_pc2));
      if (b.sigma_h2_msun_pc2 > 1e-4) logs.push(Math.log10(b.sigma_h2_msun_pc2));
    }
    const yMin = logs.length > 0 ? Math.max(-2.5, Math.floor(Math.min(...logs) - 0.3)) : -1.5;
    const yMax = logs.length > 0 ? Math.min(4.0, Math.ceil(Math.max(...logs) + 0.4)) : 2.5;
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
    if (h2.r_mol_transition_kpc != null && h2.r_mol_transition_kpc <= rMax) {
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
      for (const b of h2.radial_profile) {
        const val = getter(b);
        if (val <= 1e-4) {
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
    ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
    for (const [label, col] of [
      ['Σ_HI (atomic)', c.curvePrimary],
      [`Σ_H2 (${h2.model.toUpperCase()})`, c.curveSecondary],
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
    for (const p of h2.ks_pixels) {
      const sx = this.ksBasis === 'h2' ? p.sigma_h2 : p.sigma_gas;
      if (sx > 1e-4 && p.sigma_sfr > 1e-7) {
        pts.push({ lx: Math.log10(sx), ly: Math.log10(p.sigma_sfr), r: p.r_kpc });
      }
    }

    let xMin = -0.5;
    let xMax = 3.0;
    let yMin = -4.5;
    let yMax = 0.5;
    if (pts.length > 0) {
      const xs = pts.map((p) => p.lx);
      const ys = pts.map((p) => p.ly);
      xMin = Math.min(-0.5, Math.floor(Math.min(...xs) - 0.25));
      xMax = Math.max(2.5, Math.ceil(Math.max(...xs) + 0.25));
      yMin = Math.min(-4.2, Math.floor(Math.min(...ys) - 0.3));
      yMax = Math.max(0.2, Math.ceil(Math.max(...ys) + 0.3));
    }

    const toX = (lx: number) => pad.l + ((lx - xMin) / (xMax - xMin)) * pw;
    const toY = (ly: number) => pad.t + ph - ((ly - yMin) / (yMax - yMin)) * ph;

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

    for (const ref of h2.ks_reference_lines) {
      if (ref.basis === 'gas' && this.ksBasis !== 'gas') continue;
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
        ctx.fillText(ref.label, toX(xMax) - 4, toY(lyLabel) - 3);
      }
    }

    // Scatter points color-coded by galactocentric radius R
    const rMaxCol = Math.max(0.5, h2.max_radius_kpc);
    for (const p of pts) {
      const t = Math.min(1, p.r / rMaxCol);
      ctx.fillStyle = sampleRamp(t, c.isLight);
      ctx.beginPath();
      ctx.arc(toX(p.lx), toY(p.ly), 2.5, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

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
    const xTitle =
      this.ksBasis === 'h2'
        ? `log_10(Σ_H2 / [M☉ pc⁻²]) [${h2.model.toUpperCase()}]`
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
    if (!item) return;
    uisfx.play('select');
    const blob = new Blob([item.content], { type: 'text/csv;charset=utf-8' });
    downloadBlob(item.filename, blob);
    const label =
      kind === 'kinematics' ? 'Exported Disk Kinematics CSV' : 'Exported HI/H2 Profiles CSV';
    this.opts.onNotify?.(label, item.filename);
  }

  private exportPng(): void {
    if (!this.kinematics || !this.hih2) return;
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
    if (!ctx) return;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);

    ctx.fillStyle = c.bg;
    ctx.fillRect(0, 0, outW, outH);
    ctx.fillStyle = c.text;
    ctx.font = '600 18px -apple-system, BlinkMacSystemFont, system-ui, sans-serif';
    ctx.fillText(
      `HaloSight — Disk Kinematics & HI/H2 Lab (${this.kinematics.snapshot_name})`,
      gap,
      26,
    );
    ctx.fillStyle = c.muted;
    ctx.font = '12px ui-monospace, SFMono-Regular, Menlo, monospace';
    drawMathText(
      ctx,
      `Model: ${this.hih2.model_name}\u2003f_{disk}=${this.kinematics.circ_above_07_frac.toFixed(2)}\u2003f_{bulge}=${this.kinematics.circ_twice_below_0_frac.toFixed(2)}\u2003κ_{rot}=${this.kinematics.kappa_rot.toFixed(2)}\u2003c/a=${this.kinematics.c_over_a.toFixed(2)}\u2003f_{H2}=${this.hih2.f_h2.toFixed(2)}`,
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
      if (src.width > 0 && src.height > 0) {
        const ratio = Math.min(cellW / src.width, cellH / src.height);
        const dw = src.width * ratio;
        const dh = src.height * ratio;
        ctx.drawImage(src, x + (cellW - dw) * 0.5, y + (cellH - dh) * 0.5, dw, dh);
      }
      ctx.strokeStyle = c.axis;
      ctx.strokeRect(x, y, cellW, cellH);
    }

    out.toBlob((blob) => {
      if (!blob) return;
      const slug = this.kinematics!.snapshot_name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_|_$/g, '');
      downloadBlob(`${slug || 'galaxy'}_disk_ism_${this.model}.png`, blob);
      this.opts.onNotify?.('Exported 4-Panel PNG', `${this.model.toUpperCase()} publication figure`);
    }, 'image/png');
  }

  destroy(): void {
    this.close({ silent: true });
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.ro?.disconnect();
    this.ro = null;
    this.unsubStore?.();
    this.unsubStore = null;
    this.el.remove();
  }
}
