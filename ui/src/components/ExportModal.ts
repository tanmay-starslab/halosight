import { uisfx } from '../utils/uisfx';

export type ExportTheme = 'dark' | 'light';
export type ExportResolution = 2 | 3;
export type ExportModalMode = 'figure' | 'session';

export interface ExportContext {
  scale: string;
  galaxyLabel: string;
  suite: string;
  bKpc: number;
  rVirKpc: number;
  redshift: number;
  activeTab: string;
  theme: 'dark' | 'light';
  capture3dDataUrl: () => Promise<string | null>;
  captureRightCanvases: () => HTMLCanvasElement[];
  serializeSession: () => Record<string, unknown>;
  getCatalogRows?: () => Array<Record<string, string | number>>;
}

export interface ExportModalOptions {
  getContext: () => ExportContext;
  onImportSession: (session: Record<string, unknown>) => Promise<void> | void;
  onClose?: () => void;
}

const STYLE_ELEMENT_ID = 'cgs-export-modal-styles';
const FIGURE_BASE_W = 1400;
const FIGURE_BASE_H = 820;

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Uint8Array, start: number, end: number): number {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function injectPngDpi(pngBytes: Uint8Array, dpi: number): Uint8Array {
  if (
    pngBytes.length < 33 ||
    pngBytes[0] !== 0x89 ||
    pngBytes[1] !== 0x50 ||
    pngBytes[2] !== 0x4e ||
    pngBytes[3] !== 0x47
  ) {
    return pngBytes;
  }
  const ppm = Math.round(dpi / 0.0254);
  const phys = new Uint8Array(21);
  const dv = new DataView(phys.buffer);
  dv.setUint32(0, 9, false);
  phys[4] = 0x70;
  phys[5] = 0x48;
  phys[6] = 0x59;
  phys[7] = 0x73;
  dv.setUint32(8, ppm, false);
  dv.setUint32(12, ppm, false);
  phys[16] = 1;
  dv.setUint32(17, crc32(phys, 4, 17), false);

  const out = new Uint8Array(pngBytes.length + 21);
  out.set(pngBytes.subarray(0, 33), 0);
  out.set(phys, 33);
  out.set(pngBytes.subarray(33), 54);
  return out;
}

function sanitizeFilenameSlug(raw: string): string {
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'halo';
}

function formatKpc(val: number): string {
  if (!Number.isFinite(val)) return '—';
  if (Math.abs(val) >= 100) return val.toFixed(0);
  if (Math.abs(val) >= 10) return val.toFixed(1);
  return val.toFixed(2);
}

function formatRedshift(z: number): string {
  if (!Number.isFinite(z)) return '0.00';
  return z === 0 ? '0.0' : z.toFixed(2);
}

function formatActiveTabTitle(activeTab: string): string {
  const norm = activeTab.trim().toLowerCase();
  if (norm === 'analysis') return 'Thermodynamic Phase & Radial Profile';
  if (norm === 'detectability') return 'Instrument Detectability Matrix';
  return '16-Ion Synthetic Absorption Spectra';
}

function loadImageFromDataUrl(dataUrl: string | null): Promise<HTMLImageElement | null> {
  if (!dataUrl || !dataUrl.startsWith('data:image/')) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}

const CATALOG_PRIORITY_COLUMNS = [
  'ray_id',
  'sightline_id',
  'object',
  'scale',
  'suite',
  'redshift',
  'b_kpc',
  'b_over_r200c',
  'b_over_r200',
  'angle_deg',
  'azimuth_deg',
  'inclination_deg',
] as const;

function escapeCsvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : '';
  }
  const str = String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function buildCatalogCsv(
  rows: Array<Record<string, string | number>>,
): { csv: string; columns: string[] } {
  const priorityPresent = new Set<string>();
  const extraCols: string[] = [];
  const extraSeen = new Set<string>();

  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    for (const key of Object.keys(row)) {
      if ((CATALOG_PRIORITY_COLUMNS as readonly string[]).includes(key)) {
        priorityPresent.add(key);
      } else if (!extraSeen.has(key)) {
        extraSeen.add(key);
        extraCols.push(key);
      }
    }
  }

  const columns: string[] = [
    ...CATALOG_PRIORITY_COLUMNS.filter((col) => priorityPresent.has(col)),
    ...extraCols,
  ];

  const lines: string[] = [columns.map((col) => escapeCsvCell(col)).join(',')];
  for (const row of rows) {
    lines.push(columns.map((col) => escapeCsvCell(row?.[col])).join(','));
  }

  return {
    csv: `${lines.join('\r\n')}\r\n`,
    columns,
  };
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function parseSchemaMajorVersion(raw: Record<string, unknown>): number | null {
  const candidate = raw.schemaVersion ?? raw.version;
  if (typeof candidate === 'number' && Number.isFinite(candidate)) {
    return Math.floor(candidate);
  }
  if (typeof candidate === 'string' && candidate.trim().length > 0) {
    const match = /^v?(\d+)(?:\.\d+)*$/i.exec(candidate.trim());
    if (match) return Number(match[1]);
  }
  return null;
}

function validateSessionPayload(raw: unknown): { ok: true; data: Record<string, unknown> } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Session file must contain a JSON object.' };
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.schema === 'string' && !obj.schema.toLowerCase().includes('cgs')) {
    return { ok: false, error: `Unrecognized session schema "${obj.schema}".` };
  }
  const major = parseSchemaMajorVersion(obj);
  if (major === null) {
    return { ok: false, error: 'Missing session schemaVersion (expected version 1).' };
  }
  if (major !== 1) {
    return { ok: false, error: `Unsupported session schemaVersion v${major} (expected v1).` };
  }
  return { ok: true, data: obj };
}

function ensureExportModalStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ELEMENT_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ELEMENT_ID;
  style.textContent = `
    .export-modal-backdrop {
      align-items: center;
      padding: 18px;
    }
    .export-card {
      width: min(880px, calc(100vw - 32px));
      max-height: calc(100vh - 36px);
      background: var(--bg-glass-strong);
      backdrop-filter: var(--glass-blur);
      -webkit-backdrop-filter: var(--glass-blur);
      border: 1px solid var(--border-strong);
      border-radius: 14px;
      box-shadow: var(--shadow-modal);
      color: var(--text-primary);
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    .modal-backdrop.open .export-card {
      animation: modal-glass-in 210ms var(--ease-flow) both;
    }
    .export-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 12px 16px;
      border-bottom: 1px solid var(--border-hairline);
      flex-shrink: 0;
    }
    .export-header-left {
      display: flex;
      align-items: center;
      gap: 12px;
      min-width: 0;
    }
    .export-title-wrap {
      min-width: 0;
    }
    .export-title {
      font-size: 13.5px;
      font-weight: 600;
      letter-spacing: -0.015em;
      color: var(--text-primary);
      line-height: 1.2;
    }
    .export-subtitle {
      font-size: 11px;
      color: var(--text-muted);
      margin-top: 2px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .export-header-right {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-shrink: 0;
    }
    .export-mode-seg {
      display: inline-flex;
      align-items: center;
      padding: 2px;
      border-radius: 7px;
      background: var(--bg-canvas);
      border: 1px solid var(--border-hairline);
    }
    .export-mode-btn {
      height: 24px;
      padding: 0 11px;
      border-radius: 5px;
      font-size: 11.5px;
      font-weight: 500;
      color: var(--text-muted);
      white-space: nowrap;
    }
    .export-mode-btn:hover {
      color: var(--text-primary);
    }
    .export-mode-btn.active {
      background: var(--bg-surface-2);
      color: var(--text-primary);
      box-shadow: 0 1px 3px rgba(0, 0, 0, 0.22), var(--glass-specular);
    }
    [data-theme='light'] .export-mode-btn.active {
      background: #ffffff;
      box-shadow: 0 1px 3px rgba(15, 18, 26, 0.12), inset 0 1px 0 rgba(255, 255, 255, 0.98);
    }
    .export-body {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      padding: 14px 16px 16px;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .export-panel {
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .export-toolbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
    }
    .export-control-group {
      display: flex;
      align-items: center;
      gap: 12px;
      flex-wrap: wrap;
    }
    .export-field {
      display: inline-flex;
      align-items: center;
      gap: 7px;
    }
    .export-field-label {
      font-size: 10.5px;
      font-weight: 600;
      letter-spacing: 0.05em;
      text-transform: uppercase;
      color: var(--text-muted);
    }
    .export-preview-frame {
      position: relative;
      width: 100%;
      border-radius: 10px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-canvas);
      overflow: hidden;
      display: flex;
      align-items: center;
      justify-content: center;
      min-height: 220px;
    }
    .export-preview-canvas {
      display: block;
      width: 100%;
      height: auto;
      aspect-ratio: 1400 / 820;
    }
    .export-preview-overlay {
      position: absolute;
      inset: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      background: color-mix(in srgb, var(--bg-canvas) 68%, transparent);
      backdrop-filter: blur(4px);
      font-size: 11.5px;
      color: var(--text-secondary);
      opacity: 0;
      pointer-events: none;
      transition: opacity 150ms ease;
    }
    .export-preview-overlay.visible {
      opacity: 1;
    }
    .export-footer-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
      padding: 10px 16px;
      border-top: 1px solid var(--border-hairline);
      background: color-mix(in srgb, var(--bg-surface) 75%, transparent);
      flex-shrink: 0;
    }
    .export-footer-left {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
      min-width: 0;
    }
    .export-meta-line {
      font-size: 11px;
      color: var(--text-muted);
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .export-actions {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-shrink: 0;
      flex-wrap: wrap;
    }
    .export-session-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      border: 1px solid var(--border-hairline);
      border-radius: 10px;
      background: var(--bg-canvas);
      overflow: hidden;
    }
    @media (max-width: 560px) {
      .export-session-grid {
        grid-template-columns: 1fr;
      }
    }
    .export-summary-row {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 10px;
      padding: 9px 12px;
      border-bottom: 1px solid var(--border-hairline);
      border-right: 1px solid var(--border-hairline);
      min-width: 0;
    }
    .export-summary-row:nth-child(2n) {
      border-right: none;
    }
    .export-summary-row:nth-last-child(-n + 2) {
      border-bottom: none;
    }
    .export-summary-key {
      font-size: 10.5px;
      font-weight: 500;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--text-muted);
      flex-shrink: 0;
    }
    .export-summary-val {
      font-size: 11.5px;
      color: var(--text-primary);
      text-align: right;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      min-width: 0;
    }
    .export-session-actions {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
      padding-top: 4px;
    }
    .export-session-note {
      font-size: 11px;
      color: var(--text-muted);
      line-height: 1.45;
    }
    .export-status {
      font-size: 11px;
      min-height: 16px;
      color: var(--text-secondary);
    }
    .export-status.is-ok {
      color: var(--emerald);
    }
    .export-status.is-error {
      color: #f87171;
    }
    .export-catalog-card {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
      padding: 10px 12px;
      border: 1px solid var(--border-hairline);
      border-radius: 10px;
      background: var(--bg-canvas);
    }
    .export-catalog-info {
      display: flex;
      flex-direction: column;
      gap: 3px;
      min-width: 0;
      flex: 1 1 260px;
    }
    .export-catalog-title {
      font-size: 12px;
      font-weight: 600;
      color: var(--text-primary);
      letter-spacing: -0.01em;
    }
    .export-catalog-meta {
      font-size: 10.5px;
      color: var(--text-muted);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
  `;
  document.head.appendChild(style);
}

export class ExportModal {
  readonly el: HTMLElement;

  private readonly opts: ExportModalOptions;
  private cardEl!: HTMLElement;
  private subtitleEl!: HTMLElement;
  private figurePanelEl!: HTMLElement;
  private sessionPanelEl!: HTMLElement;
  private previewCanvas!: HTMLCanvasElement;
  private previewOverlayEl!: HTMLElement;
  private figureMetaEl!: HTMLElement;
  private figureStatusEl!: HTMLElement;
  private downloadPngBtn!: HTMLButtonElement;
  private exportCatalogBtn!: HTMLButtonElement;
  private catalogStatusEl!: HTMLElement;
  private catalogMetaEl!: HTMLElement;
  private sessionSummaryEl!: HTMLElement;
  private sessionStatusEl!: HTMLElement;
  private fileInputEl!: HTMLInputElement;

  private openState = false;
  private activeMode: ExportModalMode = 'figure';
  private figureTheme: ExportTheme = 'dark';
  private resolution: ExportResolution = 2;
  private previewReqId = 0;
  private cached3dDataUrl: string | null = null;
  private cached3dImg: HTMLImageElement | null = null;
  private cachedRightCanvases: HTMLCanvasElement[] = [];
  private previousFocus: HTMLElement | null = null;
  private onKeyDownBound: (e: KeyboardEvent) => void;

  constructor(opts: ExportModalOptions) {
    this.opts = opts;
    ensureExportModalStyles();

    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop export-modal-backdrop';
    this.el.dataset.exportModal = 'true';
    this.el.setAttribute('aria-hidden', 'true');

    this.onKeyDownBound = (e: KeyboardEvent) => this.handleKeyDown(e);

    this.renderShell();
    this.bindEvents();
  }

  private renderShell(): void {
    this.el.innerHTML = `
      <div
        class="export-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cgs-export-modal-title"
        tabindex="-1"
      >
        <div class="export-header">
          <div class="export-header-left">
            <div class="export-title-wrap">
              <div id="cgs-export-modal-title" class="export-title">Export Studio</div>
              <div class="export-subtitle mono" data-slot="subtitle">Publication Figure &amp; Research Session</div>
            </div>
          </div>
          <div class="export-header-right">
            <div class="export-mode-seg" role="tablist" aria-label="Export mode">
              <button
                type="button"
                class="export-mode-btn active"
                role="tab"
                aria-selected="true"
                data-export-mode="figure"
              >Publication Figure</button>
              <button
                type="button"
                class="export-mode-btn"
                role="tab"
                aria-selected="false"
                data-export-mode="session"
              >Research Session</button>
            </div>
            <button
              type="button"
              class="icon-btn"
              data-export-close
              aria-label="Close Export Studio"
              title="Close (Esc)"
            >✕</button>
          </div>
        </div>

        <div class="export-body">
          <section
            class="export-panel"
            role="tabpanel"
            aria-label="Publication Figure PNG"
            data-export-panel="figure"
          >
            <div class="export-toolbar">
              <div class="export-control-group">
                <div class="export-field">
                  <span class="export-field-label">Style</span>
                  <div class="segmented" role="group" aria-label="Figure theme">
                    <button
                      type="button"
                      class="segmented-btn active"
                      data-export-theme="dark"
                      aria-pressed="true"
                    >Dark Observatory</button>
                    <button
                      type="button"
                      class="segmented-btn"
                      data-export-theme="light"
                      aria-pressed="false"
                    >Light Journal Paper</button>
                  </div>
                </div>

                <div class="export-field">
                  <span class="export-field-label">Resolution</span>
                  <div class="segmented" role="group" aria-label="Export resolution">
                    <button
                      type="button"
                      class="segmented-btn active"
                      data-export-resolution="2"
                      aria-pressed="true"
                    >2× Publication</button>
                    <button
                      type="button"
                      class="segmented-btn"
                      data-export-resolution="3"
                      aria-pressed="false"
                    >3× Print</button>
                  </div>
                </div>
              </div>

              <button
                type="button"
                class="mini-pill-btn"
                data-export-refresh
                title="Re-capture active 3D stage and spectral plots"
              >↻ Refresh Capture</button>
            </div>

            <div class="export-preview-frame">
              <canvas
                class="export-preview-canvas"
                width="${FIGURE_BASE_W}"
                height="${FIGURE_BASE_H}"
                data-export-preview
                aria-label="Publication figure live preview"
              ></canvas>
              <div class="export-preview-overlay mono" data-slot="preview-overlay">
                Capturing WebGL2 stage &amp; plots…
              </div>
            </div>

            <div class="export-meta-line mono" data-slot="figure-meta">
              2800 × 1640 px · 300 DPI · Dark Observatory
            </div>
          </section>

          <section
            class="export-panel"
            role="tabpanel"
            aria-label="Research Session JSON"
            data-export-panel="session"
            hidden
          >
            <div class="export-session-note">
              Saves your complete reproducible research workspace as a portable
              <span class="mono">.cgs-session.json</span> file (schema v1). Load a saved session to restore scale, halo, sightline geometry, reference overlay, favorites, and layout.
            </div>

            <div class="export-session-grid" data-session-summary></div>

            <div class="export-catalog-card" data-catalog-export-panel>
              <div class="export-catalog-info">
                <div class="export-catalog-title">Full Halo Sightline Catalog (RFC-4180 CSV)</div>
                <div class="export-catalog-meta mono" data-catalog-export-meta>
                  ray_id · b_kpc · b_over_r200c · angle_deg · ion logN columns
                </div>
              </div>
            </div>
          </section>
        </div>

        <div class="export-footer-bar">
          <div class="export-footer-left">
            <input
              type="file"
              accept=".json,.cgs-session.json"
              data-session-load-input
              hidden
            />
            <button
              type="button"
              class="mini-pill-btn"
              style="height:28px;padding:0 11px;"
              data-session-load-btn
              title="Restore workspace from a saved .cgs-session.json file"
            >Load Session</button>
            <button
              type="button"
              class="mini-pill-btn"
              style="height:28px;padding:0 11px;"
              data-session-save
              title="Download reproducible .cgs-session.json workspace snapshot"
            >Save Session (.json)</button>
            <button
              type="button"
              class="mini-pill-btn"
              style="height:28px;padding:0 11px;"
              data-export-catalog-csv
              title="Download RFC-4180 CSV catalog of all sightlines in the active halo"
            >Export Catalog CSV</button>
            <span class="export-status mono" data-export-status role="status" aria-live="polite"></span>
            <span class="export-status mono" data-session-status role="status" aria-live="polite" hidden></span>
            <span class="export-status mono" data-export-catalog-status role="status" aria-live="polite" hidden></span>
          </div>
          <div class="export-actions">
            <button
              type="button"
              class="primary-btn"
              data-export-download-png
            >Download PNG</button>
          </div>
        </div>
      </div>
    `;

    this.cardEl = this.el.querySelector('.export-card')!;
    this.subtitleEl = this.el.querySelector('[data-slot="subtitle"]')!;
    this.figurePanelEl = this.el.querySelector('[data-export-panel="figure"]')!;
    this.sessionPanelEl = this.el.querySelector('[data-export-panel="session"]')!;
    this.previewCanvas = this.el.querySelector('[data-export-preview]')!;
    this.previewOverlayEl = this.el.querySelector('[data-slot="preview-overlay"]')!;
    this.figureMetaEl = this.el.querySelector('[data-slot="figure-meta"]')!;
    this.figureStatusEl = this.el.querySelector('[data-export-status]')!;
    this.downloadPngBtn = this.el.querySelector('[data-export-download-png]')!;
    this.exportCatalogBtn = this.el.querySelector('[data-export-catalog-csv]')!;
    this.catalogStatusEl = this.el.querySelector('[data-export-catalog-status]')!;
    this.catalogMetaEl = this.el.querySelector('[data-catalog-export-meta]')!;
    this.sessionSummaryEl = this.el.querySelector('[data-session-summary]')!;
    this.sessionStatusEl = this.el.querySelector('[data-session-status]')!;
    this.fileInputEl = this.el.querySelector('[data-session-load-input]')!;
  }

  private bindEvents(): void {
    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) {
        this.close();
      }
    });

    this.el.querySelector('[data-export-close]')?.addEventListener('click', () => {
      this.close();
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-export-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.exportMode === 'session' ? 'session' : 'figure';
        if (mode !== this.activeMode) {
          uisfx.play('select');
          this.setMode(mode);
        }
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-export-theme]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next: ExportTheme = btn.dataset.exportTheme === 'light' ? 'light' : 'dark';
        if (next === this.figureTheme) return;
        uisfx.play('select');
        this.figureTheme = next;
        this.syncThemeButtons();
        this.updateFigureMetaLine();
        this.drawPreviewFromCache();
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-export-resolution]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next: ExportResolution = btn.dataset.exportResolution === '3' ? 3 : 2;
        if (next === this.resolution) return;
        uisfx.play('select');
        this.resolution = next;
        this.syncResolutionButtons();
        this.updateFigureMetaLine();
        this.drawPreviewFromCache();
      });
    });

    this.el.querySelector('[data-export-refresh]')?.addEventListener('click', () => {
      uisfx.play('click');
      void this.refreshPreview();
    });

    this.downloadPngBtn.addEventListener('click', () => {
      uisfx.play('select');
      void this.downloadPublicationPng();
    });

    this.el.querySelector('[data-session-save]')?.addEventListener('click', () => {
      uisfx.play('select');
      this.saveSessionJson();
    });

    this.exportCatalogBtn.addEventListener('click', () => {
      uisfx.play('select');
      this.exportCatalogCsv();
    });

    this.el.querySelector('[data-session-load-btn]')?.addEventListener('click', () => {
      uisfx.play('click');
      this.fileInputEl.click();
    });

    this.fileInputEl.addEventListener('change', () => {
      const file = this.fileInputEl.files?.[0];
      if (!file) return;
      void this.handleSessionFileSelected(file).finally(() => {
        this.fileInputEl.value = '';
      });
    });
  }

  isOpen(): boolean {
    return this.openState;
  }

  open(initialMode?: ExportModalMode): void {
    const wasOpen = this.openState;
    if (!wasOpen) {
      this.previousFocus =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }

    const ctx = this.opts.getContext();
    this.figureTheme = ctx.theme === 'light' ? 'light' : 'dark';
    this.syncThemeButtons();
    this.syncResolutionButtons();

    if (initialMode) {
      this.activeMode = initialMode;
    }
    this.syncModeUI();
    this.updateHeaderSubtitle(ctx);
    this.updateFigureMetaLine();
    this.renderSessionSummary(ctx);
    this.setFigureStatus('');
    this.setSessionStatus('');
    this.setCatalogStatus('');

    this.openState = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');

    if (!wasOpen) {
      uisfx.play('popover-open');
      document.addEventListener('keydown', this.onKeyDownBound, true);
    }

    if (this.activeMode === 'figure') {
      void this.refreshPreview();
    }

    requestAnimationFrame(() => {
      if (!this.openState) return;
      const activeModeBtn = this.el.querySelector<HTMLButtonElement>(
        `[data-export-mode="${this.activeMode}"]`,
      );
      (activeModeBtn ?? this.cardEl).focus({ preventScroll: true });
    });
  }

  close(opts: { silent?: boolean } = {}): void {
    if (!this.openState) return;
    this.openState = false;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    document.removeEventListener('keydown', this.onKeyDownBound, true);
    if (!opts.silent) {
      uisfx.play('popover-close');
    }
    const target = this.previousFocus;
    this.previousFocus = null;
    if (target && target.isConnected) {
      requestAnimationFrame(() => {
        if (!this.openState && target.isConnected) {
          target.focus({ preventScroll: true });
        }
      });
    }
    this.opts.onClose?.();
  }

  setMode(mode: ExportModalMode): void {
    this.activeMode = mode;
    this.syncModeUI();
    const ctx = this.opts.getContext();
    this.updateHeaderSubtitle(ctx);
    if (mode === 'figure') {
      if (!this.cached3dImg && this.cachedRightCanvases.length === 0) {
        void this.refreshPreview();
      } else {
        this.drawPreviewFromCache();
      }
    } else {
      this.renderSessionSummary(ctx);
    }
  }

  dispose(): void {
    document.removeEventListener('keydown', this.onKeyDownBound, true);
    this.el.remove();
  }

  private handleKeyDown(e: KeyboardEvent): void {
    if (!this.openState) return;

    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      this.close();
      return;
    }

    if (e.key === 'Tab') {
      const focusables = this.getFocusableElements();
      if (focusables.length === 0) {
        e.preventDefault();
        this.cardEl.focus({ preventScroll: true });
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;

      if (!active || !this.cardEl.contains(active)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
        return;
      }
      if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    }
  }

  private getFocusableElements(): HTMLElement[] {
    return Array.from(this.cardEl.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter((el) => {
      if (!el.isConnected || el.hidden || el.closest('[hidden]')) return false;
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      return el.getClientRects().length > 0;
    });
  }

  private syncModeUI(): void {
    const isFigure = this.activeMode === 'figure';
    this.figurePanelEl.hidden = !isFigure;
    this.sessionPanelEl.hidden = isFigure;
    this.figureStatusEl.hidden = !isFigure;
    this.sessionStatusEl.hidden = isFigure;
    const saveBtn = this.el.querySelector<HTMLButtonElement>('[data-session-save]');
    if (saveBtn) {
      saveBtn.className = isFigure ? 'mini-pill-btn' : 'primary-btn';
      saveBtn.style.height = isFigure ? '28px' : '';
      saveBtn.style.padding = isFigure ? '0 11px' : '';
    }
    this.downloadPngBtn.className = isFigure ? 'primary-btn' : 'mini-pill-btn';
    this.downloadPngBtn.style.height = isFigure ? '' : '28px';
    this.downloadPngBtn.style.padding = isFigure ? '' : '0 11px';
    this.el.querySelectorAll<HTMLButtonElement>('[data-export-mode]').forEach((btn) => {
      const active = btn.dataset.exportMode === this.activeMode;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });
  }

  private syncThemeButtons(): void {
    this.el.querySelectorAll<HTMLButtonElement>('[data-export-theme]').forEach((btn) => {
      const active = btn.dataset.exportTheme === this.figureTheme;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
  }

  private syncResolutionButtons(): void {
    this.el.querySelectorAll<HTMLButtonElement>('[data-export-resolution]').forEach((btn) => {
      const active = Number(btn.dataset.exportResolution) === this.resolution;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
  }

  private updateHeaderSubtitle(ctx: ExportContext): void {
    const bStr = formatKpc(ctx.bKpc);
    this.subtitleEl.textContent = `${ctx.scale} · ${ctx.galaxyLabel} · b = ${bStr} kpc`;
  }

  private updateFigureMetaLine(): void {
    const outW = FIGURE_BASE_W * this.resolution;
    const outH = FIGURE_BASE_H * this.resolution;
    const dpi = this.resolution === 3 ? 450 : 300;
    const themeLabel = this.figureTheme === 'light' ? 'Light Journal Paper' : 'Dark Observatory';
    this.figureMetaEl.textContent = `${outW} × ${outH} px · ${dpi} DPI · ${themeLabel}`;
  }

  private setFigureStatus(text: string, tone: 'neutral' | 'ok' | 'error' = 'neutral'): void {
    if (text) this.setCatalogStatus('');
    this.figureStatusEl.textContent = text;
    this.figureStatusEl.classList.toggle('is-ok', tone === 'ok');
    this.figureStatusEl.classList.toggle('is-error', tone === 'error');
  }

  private setSessionStatus(text: string, tone: 'neutral' | 'ok' | 'error' = 'neutral'): void {
    if (text) this.setCatalogStatus('');
    this.sessionStatusEl.textContent = text;
    this.sessionStatusEl.classList.toggle('is-ok', tone === 'ok');
    this.sessionStatusEl.classList.toggle('is-error', tone === 'error');
  }

  private setCatalogStatus(text: string, tone: 'neutral' | 'ok' | 'error' = 'neutral'): void {
    this.catalogStatusEl.textContent = text;
    this.catalogStatusEl.hidden = text.length === 0;
    this.catalogStatusEl.classList.toggle('is-ok', tone === 'ok');
    this.catalogStatusEl.classList.toggle('is-error', tone === 'error');
  }

  private updateCatalogMeta(ctx: ExportContext): void {
    if (!ctx.getCatalogRows) {
      this.catalogMetaEl.textContent = 'No sightline catalog provider attached for this view';
      return;
    }
    try {
      const rows = ctx.getCatalogRows() ?? [];
      if (!Array.isArray(rows) || rows.length === 0) {
        this.catalogMetaEl.textContent = `0 sightlines loaded for ${ctx.galaxyLabel}`;
        return;
      }
      const keySet = new Set<string>();
      for (const row of rows) {
        if (!row || typeof row !== 'object') continue;
        for (const key of Object.keys(row)) keySet.add(key);
      }
      const logNCols = Array.from(keySet).filter((k) => k.startsWith('logN_'));
      const colSummary =
        logNCols.length > 0
          ? `${keySet.size} columns (${logNCols.length} ion logN columns)`
          : `${keySet.size} columns (${Array.from(keySet).slice(0, 6).join(', ')})`;
      this.catalogMetaEl.textContent = `${rows.length} sightlines ready · ${colSummary}`;
    } catch {
      this.catalogMetaEl.textContent = 'ray_id · b_kpc · b_over_r200c · angle_deg · ion logN columns';
    }
  }

  private exportCatalogCsv(): void {
    const ctx = this.opts.getContext();
    this.figureStatusEl.textContent = '';
    this.sessionStatusEl.textContent = '';

    if (typeof ctx.getCatalogRows !== 'function') {
      this.setCatalogStatus('Sightline catalog unavailable', 'error');
      return;
    }

    try {
      const rows = ctx.getCatalogRows();
      if (!Array.isArray(rows) || rows.length === 0) {
        this.setCatalogStatus(`No sightlines available for ${ctx.galaxyLabel}`, 'error');
        return;
      }

      const { csv } = buildCatalogCsv(rows);
      const slug = sanitizeFilenameSlug(ctx.galaxyLabel);
      const filename = `cosmic-gas-catalog-${slug}.csv`;
      triggerBlobDownload(new Blob([csv], { type: 'text/csv;charset=utf-8' }), filename);
      this.updateCatalogMeta(ctx);
      this.setCatalogStatus(`Exported ${rows.length} sightlines ✓`, 'ok');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.setCatalogStatus(`CSV export failed: ${msg}`, 'error');
    }
  }

  async refreshPreview(): Promise<void> {
    const reqId = ++this.previewReqId;
    const ctx = this.opts.getContext();
    this.updateHeaderSubtitle(ctx);
    this.previewOverlayEl.classList.add('visible');

    let dataUrl: string | null = null;
    try {
      dataUrl = await ctx.capture3dDataUrl();
    } catch {
      dataUrl = null;
    }

    const img3d = await loadImageFromDataUrl(dataUrl);
    if (reqId !== this.previewReqId) return;

    let rightCanvases: HTMLCanvasElement[] = [];
    try {
      const raw = ctx.captureRightCanvases();
      rightCanvases = Array.isArray(raw)
        ? raw.filter((c): c is HTMLCanvasElement => Boolean(c && c.width > 0 && c.height > 0))
        : [];
    } catch {
      rightCanvases = [];
    }

    this.cached3dDataUrl = dataUrl;
    this.cached3dImg = img3d;
    this.cachedRightCanvases = rightCanvases;
    this.previewOverlayEl.classList.remove('visible');
    this.drawPreviewFromCache(ctx);
  }

  private drawPreviewFromCache(existingCtx?: ExportContext): void {
    const ctx = existingCtx ?? this.opts.getContext();
    this.compositeFigure(
      this.previewCanvas,
      1,
      this.figureTheme,
      ctx,
      this.cached3dImg,
      this.cachedRightCanvases,
    );
  }

  private async downloadPublicationPng(): Promise<void> {
    const ctx = this.opts.getContext();
    this.downloadPngBtn.disabled = true;
    this.setFigureStatus('Rendering PNG…');

    try {
      if (!this.cached3dDataUrl && !this.cached3dImg) {
        await this.refreshPreview();
      }

      const outCanvas = document.createElement('canvas');
      this.compositeFigure(
        outCanvas,
        this.resolution,
        this.figureTheme,
        ctx,
        this.cached3dImg,
        this.cachedRightCanvases,
      );

      const dpi = this.resolution === 3 ? 450 : 300;
      const slug = sanitizeFilenameSlug(ctx.galaxyLabel);
      const filename = `cosmic-gas-studio-${slug}-${this.figureTheme}-${this.resolution}x.png`;

      const blob = await new Promise<Blob | null>((resolve) => {
        outCanvas.toBlob((b) => resolve(b), 'image/png');
      });

      if (blob) {
        const rawBytes = new Uint8Array(await blob.arrayBuffer());
        const withDpi = injectPngDpi(rawBytes, dpi);
        const dpiCopy = new Uint8Array(withDpi.byteLength);
        dpiCopy.set(withDpi);
        triggerBlobDownload(new Blob([dpiCopy], { type: 'image/png' }), filename);
      } else {
        const dataUrl = outCanvas.toDataURL('image/png');
        const a = document.createElement('a');
        a.href = dataUrl;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
      }

      this.setFigureStatus(`Saved ${filename}`, 'ok');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.setFigureStatus(`PNG export failed: ${msg}`, 'error');
    } finally {
      this.downloadPngBtn.disabled = false;
    }
  }

  private compositeFigure(
    canvas: HTMLCanvasElement,
    scaleFactor: number,
    theme: ExportTheme,
    ctx: ExportContext,
    img3d: HTMLImageElement | null,
    rightCanvases: HTMLCanvasElement[],
  ): void {
    const W = FIGURE_BASE_W;
    const H = FIGURE_BASE_H;
    const pxW = Math.round(W * scaleFactor);
    const pxH = Math.round(H * scaleFactor);
    if (canvas.width !== pxW) canvas.width = pxW;
    if (canvas.height !== pxH) canvas.height = pxH;

    const g = canvas.getContext('2d');
    if (!g) return;

    g.save();
    g.scale(scaleFactor, scaleFactor);
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'high';

    const isLight = theme === 'light';
    const pal = isLight
      ? {
          pageBg: '#ffffff',
          panelBg: '#ffffff',
          stageBg: '#06080d',
          border: 'rgba(17, 19, 24, 0.20)',
          rule: 'rgba(17, 19, 24, 0.14)',
          ink: '#111318',
          inkMuted: '#4b505d',
          accent: '#8c5a08',
          badgeBg: 'rgba(154, 101, 8, 0.08)',
          badgeBorder: 'rgba(154, 101, 8, 0.34)',
        }
      : {
          pageBg: '#07090e',
          panelBg: '#0b0e16',
          stageBg: '#05070b',
          border: 'rgba(255, 255, 255, 0.14)',
          rule: 'rgba(255, 255, 255, 0.10)',
          ink: '#f4f5f7',
          inkMuted: '#9aa1b0',
          accent: '#e8c373',
          badgeBg: 'rgba(217, 164, 65, 0.14)',
          badgeBorder: 'rgba(217, 164, 65, 0.40)',
        };

    // Full page backdrop
    g.fillStyle = pal.pageBg;
    g.fillRect(0, 0, W, H);

    const padX = 24;
    const headerH = 66;
    const footerH = 44;
    const bodyTop = headerH + 10;
    const bodyBottom = H - footerH - 10;
    const bodyH = bodyBottom - bodyTop;
    const gap = 16;

    const bStr = formatKpc(ctx.bKpc);
    const rVirStr = formatKpc(ctx.rVirKpc);
    const bFrac =
      Number.isFinite(ctx.bKpc) && Number.isFinite(ctx.rVirKpc) && ctx.rVirKpc > 0
        ? (ctx.bKpc / ctx.rVirKpc).toFixed(2)
        : '—';
    const zStr = formatRedshift(ctx.redshift);

    // ===== Header Banner =====
    g.fillStyle = pal.ink;
    g.font = '600 18px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    g.textBaseline = 'alphabetic';
    g.textAlign = 'left';
    const headline = `Cosmic Gas Studio · ${ctx.scale} · ${ctx.galaxyLabel}`;
    g.fillText(headline, padX, 29);

    g.fillStyle = pal.inkMuted;
    g.font = '500 11.5px "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace';
    const subline = `${ctx.suite}  ·  z = ${zStr}  ·  b = ${bStr} kpc (${bFrac} R200c)  ·  R200c = ${rVirStr} kpc`;
    g.fillText(subline, padX, 50);

    // Header right publication tag
    const rightTag = 'CLOUDY c17.03 · FG11 UVB';
    g.font = '600 10.5px "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace';
    const tagW = g.measureText(rightTag).width + 18;
    const tagX = W - padX - tagW;
    const tagY = 14;
    g.fillStyle = pal.badgeBg;
    g.strokeStyle = pal.badgeBorder;
    g.lineWidth = 1;
    this.roundRectPath(g, tagX, tagY, tagW, 22, 5);
    g.fill();
    g.stroke();
    g.fillStyle = pal.accent;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(rightTag, tagX + tagW / 2, tagY + 11.5);

    g.fillStyle = pal.inkMuted;
    g.font = '500 11px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    g.textAlign = 'right';
    g.textBaseline = 'alphabetic';
    g.fillText(formatActiveTabTitle(ctx.activeTab), W - padX, 50);

    // Header hairline rule
    g.strokeStyle = pal.rule;
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(padX, headerH);
    g.lineTo(W - padX, headerH);
    g.stroke();

    // ===== Main Two-Column Composite =====
    const innerW = W - padX * 2;
    const leftW = Math.round((innerW - gap) * 0.465);
    const rightW = innerW - gap - leftW;
    const leftX = padX;
    const rightX = leftX + leftW + gap;
    const labelStripH = 26;

    // Panel (a): 3D Render
    this.drawPanelFrame(g, leftX, bodyTop, leftW, bodyH, pal.panelBg, pal.border);
    this.drawPanelHeader(
      g,
      leftX,
      bodyTop,
      leftW,
      labelStripH,
      `(a) 3D Volumetric Stage · ${ctx.scale}`,
      `b = ${bStr} kpc`,
      pal,
    );

    const stagePad = 8;
    const stageX = leftX + stagePad;
    const stageY = bodyTop + labelStripH + stagePad;
    const stageW = leftW - stagePad * 2;
    const stageH = bodyH - labelStripH - stagePad * 2;

    g.fillStyle = pal.stageBg;
    g.fillRect(stageX, stageY, stageW, stageH);

    if (img3d && img3d.naturalWidth > 0 && img3d.naturalHeight > 0) {
      this.drawImageContain(g, img3d, stageX, stageY, stageW, stageH);
    } else {
      g.fillStyle = '#9aa1b0';
      g.font = '500 12px "JetBrains Mono", ui-monospace, monospace';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText('3D WebGL2 render unavailable — click Refresh Capture', stageX + stageW / 2, stageY + stageH / 2);
    }
    g.strokeStyle = pal.border;
    g.lineWidth = 1;
    g.strokeRect(stageX + 0.5, stageY + 0.5, stageW - 1, stageH - 1);

    // Panel (b): Right-panel Canvases (Spectra or Analysis)
    this.drawPanelFrame(g, rightX, bodyTop, rightW, bodyH, pal.panelBg, pal.border);
    this.drawPanelHeader(
      g,
      rightX,
      bodyTop,
      rightW,
      labelStripH,
      `(b) ${formatActiveTabTitle(ctx.activeTab)}`,
      ctx.suite,
      pal,
    );

    const plotPad = 8;
    const plotX = rightX + plotPad;
    const plotY = bodyTop + labelStripH + plotPad;
    const plotW = rightW - plotPad * 2;
    const plotH = bodyH - labelStripH - plotPad * 2;

    const validRight = rightCanvases.filter((c) => c.width > 0 && c.height > 0);
    const invertForContrast =
      (theme === 'light' && ctx.theme === 'dark') || (theme === 'dark' && ctx.theme === 'light');

    if (validRight.length === 0) {
      g.fillStyle = pal.inkMuted;
      g.font = '500 12px "JetBrains Mono", ui-monospace, monospace';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText('No active spectral or analysis canvas to composite', plotX + plotW / 2, plotY + plotH / 2);
    } else if (validRight.length === 1) {
      this.drawRightCanvasFitted(
        g,
        validRight[0],
        plotX,
        plotY,
        plotW,
        plotH,
        invertForContrast,
        isLight ? '#ffffff' : '#07080b',
      );
      g.strokeStyle = pal.border;
      g.lineWidth = 1;
      g.strokeRect(plotX + 0.5, plotY + 0.5, plotW - 1, plotH - 1);
    } else {
      const subGap = 10;
      const count = validRight.length;
      const cellH = (plotH - subGap * (count - 1)) / count;
      for (let i = 0; i < count; i++) {
        const cy = plotY + i * (cellH + subGap);
        this.drawRightCanvasFitted(
          g,
          validRight[i],
          plotX,
          cy,
          plotW,
          cellH,
          invertForContrast,
          isLight ? '#ffffff' : '#07080b',
        );
        g.strokeStyle = pal.border;
        g.lineWidth = 1;
        g.strokeRect(plotX + 0.5, cy + 0.5, plotW - 1, cellH - 1);
      }
    }

    // ===== Footer Banner =====
    const footerTop = H - footerH;
    g.strokeStyle = pal.rule;
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(padX, footerTop);
    g.lineTo(W - padX, footerTop);
    g.stroke();

    const bannerText = `Cosmic Gas Studio · ${ctx.scale} · ${ctx.galaxyLabel} · b = ${bStr} kpc · CLOUDY c17.03`;
    g.fillStyle = pal.ink;
    g.font = '500 11.5px "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace';
    g.textAlign = 'left';
    g.textBaseline = 'middle';
    g.fillText(bannerText, padX, footerTop + footerH / 2 + 1);

    const outW = FIGURE_BASE_W * this.resolution;
    const outH = FIGURE_BASE_H * this.resolution;
    const today = new Date().toISOString().slice(0, 10);
    const metaRight = `${this.resolution}× (${outW}×${outH}) · ${isLight ? 'Journal Light' : 'Observatory Dark'} · ${today}`;
    g.fillStyle = pal.inkMuted;
    g.font = '500 10.5px "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace';
    g.textAlign = 'right';
    g.fillText(metaRight, W - padX, footerTop + footerH / 2 + 1);

    g.restore();
  }

  private roundRectPath(
    g: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    r: number,
  ): void {
    const rr = Math.min(r, w / 2, h / 2);
    g.beginPath();
    g.moveTo(x + rr, y);
    g.arcTo(x + w, y, x + w, y + h, rr);
    g.arcTo(x + w, y + h, x, y + h, rr);
    g.arcTo(x, y + h, x, y, rr);
    g.arcTo(x, y, x + w, y, rr);
    g.closePath();
  }

  private drawPanelFrame(
    g: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    fill: string,
    stroke: string,
  ): void {
    g.fillStyle = fill;
    g.strokeStyle = stroke;
    g.lineWidth = 1;
    this.roundRectPath(g, x + 0.5, y + 0.5, w - 1, h - 1, 6);
    g.fill();
    g.stroke();
  }

  private drawPanelHeader(
    g: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    leftLabel: string,
    rightLabel: string,
    pal: { rule: string; ink: string; inkMuted: string },
  ): void {
    g.strokeStyle = pal.rule;
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(x + 1, y + h + 0.5);
    g.lineTo(x + w - 1, y + h + 0.5);
    g.stroke();

    g.fillStyle = pal.ink;
    g.font = '600 11px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    g.textAlign = 'left';
    g.textBaseline = 'middle';
    g.fillText(leftLabel, x + 10, y + h / 2 + 0.5);

    g.fillStyle = pal.inkMuted;
    g.font = '500 10.5px "JetBrains Mono", ui-monospace, monospace';
    g.textAlign = 'right';
    g.fillText(rightLabel, x + w - 10, y + h / 2 + 0.5);
  }

  private drawImageContain(
    g: CanvasRenderingContext2D,
    source: HTMLImageElement | HTMLCanvasElement,
    x: number,
    y: number,
    w: number,
    h: number,
  ): void {
    const sw = source instanceof HTMLImageElement ? source.naturalWidth : source.width;
    const sh = source instanceof HTMLImageElement ? source.naturalHeight : source.height;
    if (sw <= 0 || sh <= 0) return;
    const ratio = Math.min(w / sw, h / sh);
    const dw = sw * ratio;
    const dh = sh * ratio;
    const dx = x + (w - dw) / 2;
    const dy = y + (h - dh) / 2;
    g.drawImage(source, dx, dy, dw, dh);
  }

  private drawRightCanvasFitted(
    g: CanvasRenderingContext2D,
    source: HTMLCanvasElement,
    x: number,
    y: number,
    w: number,
    h: number,
    invertContrast: boolean,
    slotBg: string,
  ): void {
    g.fillStyle = slotBg;
    g.fillRect(x, y, w, h);

    g.save();
    g.beginPath();
    g.rect(x, y, w, h);
    g.clip();
    if (invertContrast && 'filter' in g) {
      g.filter = 'invert(1) hue-rotate(180deg) contrast(1.06)';
    }
    this.drawImageContain(g, source, x, y, w, h);
    g.restore();
  }

  private renderSessionSummary(ctx: ExportContext): void {
    let serialized: Record<string, unknown> = {};
    try {
      serialized = ctx.serializeSession() ?? {};
    } catch {
      serialized = {};
    }

    const scaleStr =
      typeof serialized.scale === 'string' && serialized.scale.trim()
        ? serialized.scale
        : ctx.scale;

    const haloStr =
      typeof serialized.galaxyLabel === 'string' && serialized.galaxyLabel.trim()
        ? serialized.galaxyLabel
        : typeof serialized.objectName === 'string' && serialized.objectName.trim()
          ? serialized.objectName
          : ctx.galaxyLabel;

    const ray = serialized.ray as
      | { impactB?: unknown; azimuthDeg?: unknown; inclinationDeg?: unknown }
      | undefined;
    let sightlineStr = `b = ${formatKpc(ctx.bKpc)} kpc`;
    if (ray && typeof ray === 'object') {
      const parts: string[] = [`b = ${formatKpc(ctx.bKpc)} kpc`];
      if (Number.isFinite(Number(ray.azimuthDeg))) {
        parts.push(`φ ${Math.round(Number(ray.azimuthDeg))}°`);
      }
      if (Number.isFinite(Number(ray.inclinationDeg))) {
        parts.push(`i ${Math.round(Number(ray.inclinationDeg))}°`);
      }
      sightlineStr = parts.join(' · ');
    }

    const pinnedRaw =
      serialized.pinnedReference ??
      serialized.pinnedSightline ??
      serialized.pinned ??
      serialized.compareReference;
    let pinnedStr = 'None';
    if (typeof pinnedRaw === 'string' && pinnedRaw.trim()) {
      pinnedStr = pinnedRaw.trim();
    } else if (pinnedRaw && typeof pinnedRaw === 'object') {
      const pObj = pinnedRaw as Record<string, unknown>;
      const label = pObj.label ?? pObj.galaxyLabel ?? pObj.name ?? pObj.id;
      pinnedStr = typeof label === 'string' && label.trim() ? label.trim() : 'Active';
    }

    let favCount = 0;
    if (Array.isArray(serialized.favorites)) {
      favCount = serialized.favorites.length;
    } else if (typeof serialized.favoritesCount === 'number' && Number.isFinite(serialized.favoritesCount)) {
      favCount = serialized.favoritesCount;
    }
    const favoritesStr = `${favCount} ${favCount === 1 ? 'object' : 'objects'}`;

    const themeRaw = typeof serialized.theme === 'string' ? serialized.theme : ctx.theme;
    const themeStr = themeRaw === 'light' ? 'Light Alabaster' : 'Dark Obsidian';

    let splitStr = '50% / 50%';
    const splitRaw = Number(serialized.splitRatio);
    if (Number.isFinite(splitRaw) && splitRaw > 0) {
      const pct = splitRaw <= 1 ? Math.round(splitRaw * 100) : Math.round(splitRaw);
      const clamped = Math.max(10, Math.min(90, pct));
      splitStr = `${clamped}% / ${100 - clamped}%`;
    }

    const rows: Array<{ key: string; val: string }> = [
      { key: 'Scale', val: scaleStr },
      { key: 'Halo / Object', val: haloStr },
      { key: 'Sightline', val: sightlineStr },
      { key: 'Pinned Ref', val: pinnedStr },
      { key: 'Favorites', val: favoritesStr },
      { key: 'Theme', val: themeStr },
      { key: 'Split Ratio', val: splitStr },
      { key: 'Schema', val: 'cgs-session v1' },
    ];

    this.sessionSummaryEl.innerHTML = '';
    const frag = document.createDocumentFragment();
    for (const row of rows) {
      const el = document.createElement('div');
      el.className = 'export-summary-row';
      const k = document.createElement('span');
      k.className = 'export-summary-key';
      k.textContent = row.key;
      const v = document.createElement('span');
      v.className = 'export-summary-val mono';
      v.textContent = row.val;
      v.title = row.val;
      el.append(k, v);
      frag.appendChild(el);
    }
    this.sessionSummaryEl.appendChild(frag);
    this.updateCatalogMeta(ctx);
  }

  private saveSessionJson(): void {
    const ctx = this.opts.getContext();
    try {
      const raw = ctx.serializeSession() ?? {};
      const payload: Record<string, unknown> = {
        schema: 'cgs-session',
        schemaVersion: 1,
        exportedAt: new Date().toISOString(),
        ...raw,
      };
      const slug = sanitizeFilenameSlug(ctx.galaxyLabel);
      const filename = `cosmic-gas-session-${slug}.cgs-session.json`;
      const json = JSON.stringify(payload, null, 2);
      triggerBlobDownload(new Blob([json], { type: 'application/json' }), filename);
      this.setSessionStatus(`Saved ${filename}`, 'ok');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.setSessionStatus(`Save failed: ${msg}`, 'error');
    }
  }

  private async handleSessionFileSelected(file: File): Promise<void> {
    this.setSessionStatus(`Reading ${file.name}…`);
    let text = '';
    try {
      text = await file.text();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.setSessionStatus(`Could not read file: ${msg}`, 'error');
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      this.setSessionStatus(`Invalid JSON in "${file.name}".`, 'error');
      return;
    }

    const validated = validateSessionPayload(parsed);
    if (!validated.ok) {
      this.setSessionStatus(validated.error, 'error');
      return;
    }

    try {
      await this.opts.onImportSession(validated.data);
      uisfx.play('select');
      const nextCtx = this.opts.getContext();
      this.updateHeaderSubtitle(nextCtx);
      this.renderSessionSummary(nextCtx);
      this.setSessionStatus(`Loaded session from ${file.name}`, 'ok');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.setSessionStatus(`Failed to apply session: ${msg}`, 'error');
    }
  }
}
