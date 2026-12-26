import { noteLines } from '../lib/ionCubeModel';
import type { CapturedView } from '../lib/capturedView';
import { copyTextToClipboard } from '../lib/kinematics';
import { escapeLatex, sanitizeExportFilename, triggerBlobDownload as triggerDownload } from '../lib/exportUtils';
import { bindBackdropClickGuard } from '../lib/modalOverlayGuard';
import { crc32 } from '../utils/binaryExport';
import { uisfx } from '../utils/uisfx';
import { formatLegendBound } from './explorerHudModel';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
export type ComposerLayoutId = 'quad-2x2' | 'hero-1x2' | 'strip-3col';
export type JournalPresetId = 'apj-double' | 'apj-single' | 'mnras-double';
export type ComposerTheme = 'light' | 'dark';
export type ComposerPanelKind = '3d-stage' | 'voigt-spectra' | 'radial-analysis' | 'metadata-summary';

export interface ComposerPanelSlot {
  kind: ComposerPanelKind;
  title: string;
  tag: string;
}

export interface FigureComposerContext {
  scale: string;
  galaxyLabel: string;
  suite: string;
  /** NaN in any number below means it is not known; the figure then leaves it out. */
  bKpc: number;
  rVirKpc: number;
  redshift: number;
  /** R of the drawn spectra, per band when they differ; '' when there is no one value. */
  resolvingPower: string;
  snr: number;
  /** What the spectra panel shows, in the words of the caption. */
  spectraShown: string;
  theme: 'dark' | 'light';
  topIons: Array<{ label: string; logN: number; ewMa?: number }>;
  capture3dDataUrl: () => Promise<string | null>;
  /** What the reader must know about the ions of the last 3D capture; '' for none. */
  note3d?: () => string;
  /** Scale and colour bar of the last 3D capture. */
  view3d?: () => CapturedView | null;
  captureSpectraCanvas: (theme?: ComposerTheme) => HTMLCanvasElement | null;
  captureAnalysisCanvas: (theme?: ComposerTheme) => HTMLCanvasElement | null;
}

/** The longest 1, 2 or 5 times a power of ten that fits in `maxPx`, as a bar for a picture at `pxPerKpc`. */
export function roundScaleBar(pxPerKpc: number, maxPx: number): { px: number; label: string } {
  const max = maxPx / pxPerKpc;
  const p = 10 ** Math.floor(Math.log10(max));
  const kpc = ([5, 2].find((m) => m * p <= max) ?? 1) * p;
  const [div, unit] = kpc >= 1000 ? [1000, 'Mpc'] : kpc >= 1 ? [1, 'kpc'] : kpc >= 1e-5 ? [1e-3, 'pc'] : [1 / 206264806.247, 'AU'];
  return { px: kpc * pxPerKpc, label: `${Number((kpc / div).toPrecision(3))} ${unit}` };
}

/** What an empty panel says: what is missing, and what to do. */
const EMPTY_PANEL: Record<Exclude<ComposerPanelKind, 'metadata-summary'>, string> = {
  '3d-stage': 'No 3D view captured yet. Open 3D View and try again.',
  'voigt-spectra': 'No spectrum made yet. Open Spectra and try again.',
  'radial-analysis': 'No analysis plot made yet. Open Analysis and try again.',
};

export interface FigureComposerOptions {
  getContext: () => FigureComposerContext;
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}

interface JournalSpec {
  id: JournalPresetId;
  label: string;
  shortLabel: string;
  widthIn: number;
  latexEnv: 'figure*' | 'figure';
  aspectHeightRatio: Record<ComposerLayoutId, number>;
}

const JOURNAL_SPECS: Record<JournalPresetId, JournalSpec> = {
  'apj-double': {
    id: 'apj-double',
    label: 'ApJ Double (7.1 in)',
    shortLabel: 'ApJ 7.1"',
    widthIn: 7.1,
    latexEnv: 'figure*',
    aspectHeightRatio: {
      'quad-2x2': 0.72,
      'hero-1x2': 0.62,
      'strip-3col': 0.44,
    },
  },
  'apj-single': {
    id: 'apj-single',
    label: 'ApJ Single (3.5 in)',
    shortLabel: 'ApJ 3.5"',
    widthIn: 3.5,
    latexEnv: 'figure',
    aspectHeightRatio: {
      'quad-2x2': 0.92,
      'hero-1x2': 0.82,
      'strip-3col': 0.56,
    },
  },
  'mnras-double': {
    id: 'mnras-double',
    label: 'MNRAS Double (6.9 in)',
    shortLabel: 'MNRAS 6.9"',
    widthIn: 6.9,
    latexEnv: 'figure*',
    aspectHeightRatio: {
      'quad-2x2': 0.74,
      'hero-1x2': 0.64,
      'strip-3col': 0.45,
    },
  },
};

const LAYOUT_SPECS: Record<ComposerLayoutId, { label: string; slotCount: number }> = {
  'quad-2x2': { label: '2×2 Quad', slotCount: 4 },
  'hero-1x2': { label: '1+2 Hero', slotCount: 3 },
  'strip-3col': { label: '3-Column Strip', slotCount: 3 },
};

const STYLE_ID = 'cgs-figure-composer-styles';

function injectPngDpi(pngBytes: Uint8Array, dpi: number): Uint8Array {
  if (
    !Number.isFinite(dpi) ||
    dpi <= 0 ||
    pngBytes.length < 33 ||
    pngBytes[0] !== 0x89 ||
    pngBytes[1] !== 0x50 ||
    pngBytes[2] !== 0x4e ||
    pngBytes[3] !== 0x47 ||
    pngBytes[12] !== 0x49 ||
    pngBytes[13] !== 0x48 ||
    pngBytes[14] !== 0x44 ||
    pngBytes[15] !== 0x52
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

function escapeXml(str: string): string {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function escapeLatexText(str: string): string {
  return escapeLatex(String(str ?? ''));
}

const RESERVED_WIN_NAME_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
const RASTER_DATA_URL_RE = /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i;

/**
 * Accept only base64-encoded raster data URLs (PNG/JPEG/WebP/GIF) so SVGs,
 * arbitrary protocols, or attribute-breaking characters cannot enter `<img>`/`<image>`.
 */
export function sanitizeRasterDataUrl(dataUrl: string | null | undefined): string | null {
  if (typeof dataUrl !== 'string') return null;
  const trimmed = dataUrl.trim();
  if (!trimmed || !RASTER_DATA_URL_RE.test(trimmed)) return null;
  return trimmed.replace(/\s+/g, '');
}

function sanitizeSlug(raw: string): string {
  let cleaned = String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/\.{2,}/g, '.')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, 80)
    .replace(/[._-]+$/g, '');
  if (!cleaned || !/[a-z0-9]/.test(cleaned)) {
    return 'figure';
  }
  if (RESERVED_WIN_NAME_RE.test(cleaned)) {
    cleaned = `fig-${cleaned}`;
  }
  return cleaned;
}

/** `text` of a number that is known, else nothing. Lengths, R and S/N are known only when positive. */
function known(val: number, text: (v: number) => string, min = Number.MIN_VALUE): string {
  return Number.isFinite(val) && val >= min ? text(val) : '';
}

/**
 * A lost or cleared WebGL buffer reads back fully transparent; the 3D view paints every pixel opaque, however dark.
 * So only transparency means that nothing was captured.
 */
function isBlankReadback(img: HTMLImageElement): boolean {
  const probe = document.createElement('canvas');
  probe.width = 24;
  probe.height = 24;
  const g = probe.getContext('2d');
  if (!g) return false;
  g.drawImage(img, 0, 0, 24, 24);
  return g.getImageData(0, 0, 24, 24).data.every((v, i) => i % 4 !== 3 || v === 0);
}

function loadImage(dataUrl: string | null): Promise<HTMLImageElement | null> {
  const safeUrl = sanitizeRasterDataUrl(dataUrl);
  if (!safeUrl || typeof Image === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    let settled = false;
    const img = new Image();
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      img.onload = null;
      img.onerror = null;
      resolve(null);
    }, 5000);
    const finish = (result: HTMLImageElement | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      img.onload = null;
      img.onerror = null;
      resolve(result);
    };
    img.onload = () => finish(img);
    img.onerror = () => finish(null);
    try {
      img.src = safeUrl;
    } catch {
      finish(null);
    }
  });
}

function ensureComposerStyles(): void {
  if (typeof document === 'undefined' || !document.head || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    .composer-backdrop {
      align-items: center;
      padding: 16px;
    }
    .composer-card {
      width: min(1020px, calc(100vw - 28px));
      max-height: calc(var(--vh, 100vh) - 32px);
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
    .modal-backdrop.open .composer-card {
      animation: modal-glass-in 210ms var(--ease-flow) both;
    }
    .composer-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 12px 16px;
      border-bottom: 1px solid var(--border-hairline);
      flex-shrink: 0;
    }
    .composer-title {
      font-size: 14.5px;
      font-weight: 600;
      letter-spacing: -0.015em;
      color: var(--text-primary);
    }
    .composer-subtitle {
      font-size: 12px;
      color: var(--text-muted);
      margin-top: 2px;
    }
    .composer-body {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      padding: 14px 16px;
      display: grid;
      grid-template-columns: minmax(0, 1.45fr) minmax(260px, 0.85fr);
      gap: 14px;
    }
    @media (max-width: 820px) {
      .composer-body {
        grid-template-columns: 1fr;
      }
    }
    .composer-stage-col {
      display: flex;
      flex-direction: column;
      gap: 10px;
      min-width: 0;
    }
    .composer-controls-col {
      display: flex;
      flex-direction: column;
      gap: 10px;
      min-width: 0;
    }
    .composer-toolbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
    .composer-preview-wrap {
      position: relative;
      width: 100%;
      border-radius: 10px;
      border: 1px solid var(--border-strong);
      background: var(--bg-canvas);
      overflow: hidden;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 8px;
    }
    .composer-preview-canvas {
      display: block;
      max-width: 100%;
      max-height: 410px;
      width: auto;
      height: auto;
      border-radius: 4px;
      box-shadow: 0 6px 24px rgba(0, 0, 0, 0.28);
    }
    .composer-group {
      border: 1px solid var(--border-hairline);
      border-radius: 10px;
      background: var(--bg-canvas);
      padding: 10px 11px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .composer-group-title {
      font-size: 11.5px;
      font-weight: 650;
      color: var(--text-secondary);
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    .composer-slot-list {
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .composer-slot-row {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 5px 7px;
      border-radius: 7px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-surface-2);
    }
    .composer-slot-tag-input {
      width: 42px;
      height: 24px;
      padding: 0 5px;
      border-radius: 5px;
      border: 1px solid var(--border-strong);
      background: var(--bg-surface-solid);
      color: var(--text-primary);
      font-size: 11.5px;
      font-weight: 600;
      text-align: center;
    }
    .composer-slot-name {
      flex: 1;
      min-width: 0;
      font-size: 12px;
      color: var(--text-primary);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .composer-swap-btn {
      width: 24px;
      height: 24px;
      border-radius: 5px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-surface-solid);
      color: var(--text-secondary);
      font-size: 12px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }
    .composer-swap-btn:hover:not(:disabled) {
      color: var(--text-primary);
      border-color: var(--border-strong);
    }
    .composer-swap-btn:disabled {
      opacity: 0.35;
      cursor: default;
    }
    .composer-input,
    .composer-textarea,
    .composer-select {
      width: 100%;
      border-radius: 7px;
      border: 1px solid var(--border-strong);
      background: var(--bg-surface-solid);
      color: var(--text-primary);
      font-family: inherit;
      font-size: 12px;
      padding: 6px 8px;
      box-sizing: border-box;
    }
    .composer-textarea {
      resize: vertical;
      min-height: 58px;
      line-height: 1.4;
    }
    .composer-latex-pre {
      margin: 0;
      padding: 8px 9px;
      max-height: 152px;
      overflow: auto;
      border-radius: 7px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-surface-solid);
      color: var(--text-secondary);
      font-family: var(--font-mono);
      font-size: 10.8px;
      line-height: 1.4;
      white-space: pre-wrap;
      word-break: break-word;
      user-select: text;
    }
    .composer-footer {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
      padding: 10px 16px;
      border-top: 1px solid var(--border-hairline);
      background: color-mix(in srgb, var(--bg-surface) 78%, transparent);
      flex-shrink: 0;
    }
    .composer-footer-meta {
      font-size: 11.8px;
      color: var(--text-muted);
    }
    .composer-footer-actions {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
  
    @media (prefers-reduced-motion: reduce) {
      .modal-backdrop.open .composer-card {
        animation: none !important;
        transition: none !important;
      }
    }
`;
  document.head.appendChild(style);
}

interface PanelRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export class FigureComposerModal {
  private _focusTrap: ModalFocusTrap | null = null;
  readonly el: HTMLElement;

  private readonly opts: FigureComposerOptions;
  private openState = false;
  private layout: ComposerLayoutId = 'quad-2x2';
  private journal: JournalPresetId = 'apj-double';
  private figTheme: ComposerTheme = 'light';
  private panels: ComposerPanelSlot[] = [
    { kind: '3d-stage', title: '3D Volume Stage', tag: '(a)' },
    { kind: 'voigt-spectra', title: 'Voigt Spectra', tag: '(b)' },
    { kind: 'radial-analysis', title: 'Analysis Plot', tag: '(c)' },
    { kind: 'metadata-summary', title: 'Observables & Caption', tag: '(d)' },
  ];
  private figureTitle = '';
  private figureCaption = '';
  private autoCaption = '';

  private previewCanvas!: HTMLCanvasElement;
  private slotListEl!: HTMLElement;
  private titleInputEl!: HTMLInputElement;
  private captionInputEl!: HTMLTextAreaElement;
  private latexPreEl!: HTMLElement;
  private footerMetaEl!: HTMLElement;
  private statusEl!: HTMLElement;

  private cached3dDataUrl: string | null = null;
  private cached3dImg: HTMLImageElement | null = null;
  /** Read together with the picture: a later capture elsewhere must not relabel it. */
  private cached3dView: CapturedView | null = null;
  private cached3dNote = '';
  private cachedSpectraCanvas: HTMLCanvasElement | null = null;
  private cachedAnalysisCanvas: HTMLCanvasElement | null = null;
  private lastCtx: FigureComposerContext | null = null;
  private captureGen = 0;
  private destroyed = false;
  private backdropGuardCleanup: (() => void) | null = null;
  private shellAbort: AbortController | null = null;
  private retryTimerId: ReturnType<typeof setTimeout> | null = null;
  private retryResolve: (() => void) | null = null;

  constructor(opts: FigureComposerOptions) {
    this.opts = opts;
    ensureComposerStyles();

    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop composer-backdrop';
    this.el.dataset.figureComposer = 'true';
    this.el.setAttribute('aria-hidden', 'true');

    this.renderShell();
    this.bindEvents();
  }

  private renderShell(): void {
    this.el.innerHTML = `
      <div
        class="composer-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cgs-composer-title"
        tabindex="-1"
      >
        <div class="composer-header">
          <div>
            <div id="cgs-composer-title" class="composer-title">Publication Multi-Panel Figure Composer</div>
            <div class="composer-subtitle mono" data-slot="composer-sub">ApJ / MNRAS Multi-Panel Builder (300 DPI PNG\u2003Vector SVG\u2003LaTeX)</div>
          </div>
          <button type="button" class="icon-btn" data-composer-close aria-label="Close Figure Composer" data-tooltip="Close (Esc)">
            ${iconSvg('close', 14)}
          </button>
        </div>

        <div class="composer-body">
          <div class="composer-stage-col">
            <div class="composer-toolbar">
              <div class="segmented" role="group" aria-label="Figure layout template">
                <button type="button" class="segmented-btn active" data-composer-layout="quad-2x2" aria-pressed="true">2×2 Quad</button>
                <button type="button" class="segmented-btn" data-composer-layout="hero-1x2" aria-pressed="false">1+2 Hero</button>
                <button type="button" class="segmented-btn" data-composer-layout="strip-3col" aria-pressed="false">3-Column Strip</button>
              </div>
              <div class="segmented" role="group" aria-label="Figure paper theme">
                <button type="button" class="segmented-btn active" data-composer-theme="light" aria-pressed="true">Light Journal</button>
                <button type="button" class="segmented-btn" data-composer-theme="dark" aria-pressed="false">Dark Slide</button>
              </div>
              <button type="button" class="mini-pill-btn" data-composer-refresh data-tooltip="Re-capture live 3D viewport and plots">
                ${iconSvg('refresh', 12)}<span>Refresh</span>
              </button>
            </div>

            <div class="composer-preview-wrap">
              <canvas role="img"
                class="composer-preview-canvas"
                width="1065"
                height="768"
                data-composer-preview
                aria-label="Multi-panel publication figure preview"
              ></canvas>
            </div>

            <div class="composer-group">
              <div class="composer-group-title">Auto-Generated LaTeX Figure Snippet</div>
              <pre class="composer-latex-pre" data-composer-latex></pre>
            </div>
          </div>

          <div class="composer-controls-col">
            <div class="composer-group">
              <div class="composer-group-title">Journal Width Preset</div>
              <select class="composer-select mono" data-composer-journal aria-label="Journal width preset">
                <option value="apj-double" selected>ApJ Double Column (7.1 in / 2130 px @ 300 DPI)</option>
                <option value="apj-single">ApJ Single Column (3.5 in / 1050 px @ 300 DPI)</option>
                <option value="mnras-double">MNRAS Double Column (6.9 in / 2070 px @ 300 DPI)</option>
              </select>
            </div>

            <div class="composer-group">
              <div class="composer-group-title">Panels &amp; Labels (Swap / Reorder)</div>
              <div class="composer-slot-list" data-composer-slots></div>
            </div>

            <div class="composer-group">
              <div class="composer-group-title">Title &amp; Publication Caption</div>
              <input
                type="text"
                class="composer-input"
                data-composer-title-input
                placeholder="Figure title..."
                aria-label="Figure title"
              />
              <textarea
                class="composer-textarea"
                data-composer-caption-input
                placeholder="ApJ / MNRAS figure caption..."
                aria-label="Figure caption"
              ></textarea>
            </div>
          </div>
        </div>

        <div class="composer-footer">
          <div style="display:flex;align-items:center;gap:10px;min-width:0;flex-wrap:wrap;">
            <span class="composer-footer-meta mono" data-composer-meta></span>
            <span class="composer-footer-meta mono" data-composer-status role="status" aria-live="polite" style="color:var(--emerald);"></span>
          </div>
          <div class="composer-footer-actions">
            <button type="button" class="mini-pill-btn" style="height:30px;padding:0 12px;" data-composer-copy-latex>Copy LaTeX Figure</button>
            <button type="button" class="mini-pill-btn" style="height:30px;padding:0 12px;" data-composer-export-svg>Export Vector SVG</button>
            <button type="button" class="primary-btn" style="height:30px;padding:0 14px;" data-composer-export-png>Export 300 DPI PNG</button>
          </div>
        </div>
      </div>
    `;

    this.previewCanvas = this.el.querySelector('[data-composer-preview]')!;
    this.slotListEl = this.el.querySelector('[data-composer-slots]')!;
    this.titleInputEl = this.el.querySelector('[data-composer-title-input]')!;
    this.captionInputEl = this.el.querySelector('[data-composer-caption-input]')!;
    this.latexPreEl = this.el.querySelector('[data-composer-latex]')!;
    this.footerMetaEl = this.el.querySelector('[data-composer-meta]')!;
    this.statusEl = this.el.querySelector('[data-composer-status]')!;
  }

  private bindEvents(): void {
    this.backdropGuardCleanup?.();
    this.backdropGuardCleanup = bindBackdropClickGuard(this.el, () => this.close());

    this.shellAbort?.abort();
    this.shellAbort = new AbortController();
    const signal = this.shellAbort.signal;

    this.el.querySelector('[data-composer-close]')?.addEventListener('click', () => this.close(), { signal });

    this.el.querySelectorAll<HTMLButtonElement>('[data-composer-layout]').forEach((btn) => {
      btn.addEventListener(
        'click',
        () => {
          const next = btn.dataset.composerLayout as ComposerLayoutId;
          if (next && Object.prototype.hasOwnProperty.call(LAYOUT_SPECS, next) && next !== this.layout) {
            this.layout = next;
            uisfx.play('select');
            this.syncControlsUi();
            this.renderSlotsUi();
            this.redrawAll();
          }
        },
        { signal },
      );
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-composer-theme]').forEach((btn) => {
      btn.addEventListener(
        'click',
        () => {
          const next = btn.dataset.composerTheme as ComposerTheme;
          if ((next === 'light' || next === 'dark') && next !== this.figTheme) {
            this.figTheme = next;
            uisfx.play('select');
            this.syncControlsUi();
            this.recaptureThemedPlotCanvases();
            this.redrawAll();
          }
        },
        { signal },
      );
    });

    this.el.querySelector<HTMLSelectElement>('[data-composer-journal]')?.addEventListener(
      'change',
      (e) => {
        const val = (e.target as HTMLSelectElement).value as JournalPresetId;
        if (Object.prototype.hasOwnProperty.call(JOURNAL_SPECS, val)) {
          this.journal = val;
          uisfx.play('select');
          this.redrawAll();
        }
      },
      { signal },
    );

    this.el.querySelector('[data-composer-refresh]')?.addEventListener(
      'click',
      () => {
        uisfx.play('click');
        void this.captureSourcesAndRedraw();
      },
      { signal },
    );

    this.titleInputEl.addEventListener(
      'input',
      () => {
        this.figureTitle = this.titleInputEl.value;
        this.redrawAll();
      },
      { signal },
    );

    this.captionInputEl.addEventListener(
      'input',
      () => {
        this.figureCaption = this.captionInputEl.value;
        this.updateLatexPreview();
      },
      { signal },
    );

    this.el.querySelector('[data-composer-copy-latex]')?.addEventListener(
      'click',
      () => {
        void this.copyLatexSnippet();
      },
      { signal },
    );
    this.el.querySelector('[data-composer-export-svg]')?.addEventListener(
      'click',
      () => {
        this.exportVectorSvg();
      },
      { signal },
    );
    this.el.querySelector('[data-composer-export-png]')?.addEventListener(
      'click',
      () => {
        void this.export300DpiPng();
      },
      { signal },
    );
  }

  private cancelCaptureRetries(): void {
    this.captureGen += 1;
    if (this.retryTimerId !== null) {
      clearTimeout(this.retryTimerId);
      this.retryTimerId = null;
    }
    if (this.retryResolve) {
      const resolve = this.retryResolve;
      this.retryResolve = null;
      resolve();
    }
  }

  isOpen(): boolean {
    return this.openState;
  }

  open(): void {
    if (this.destroyed) return;
    this.openState = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    const card = this.el.querySelector<HTMLElement>('.composer-card');
    (this._focusTrap ??= new ModalFocusTrap(card ?? this.el, {
      onEscape: () => this.close(),
    })).activate();
    uisfx.play('popover-open');

    let ctx: FigureComposerContext;
    this.lastCtx = null;
    try {
      ctx = this.opts.getContext();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.statusEl.textContent = `Unable to read figure context: ${msg}`;
      return;
    }
    this.lastCtx = ctx;
    this.figureTitle = `${ctx.galaxyLabel} (${[ctx.suite, ctx.scale, known(ctx.redshift, (z) => `z = ${z.toFixed(2)}`, 0)].filter(Boolean).join(', ')})`;
    this.figureCaption = this.autoCaption = '';
    this.titleInputEl.value = this.figureTitle;
    this.statusEl.textContent = '';
    this.clear3d();
    this.previewCanvas.dataset.hasLive3d = 'pending';

    this.syncControlsUi();
    this.renderSlotsUi();
    void this.captureSourcesAndRedraw();
  }

  private clear3d(): void {
    this.cached3dDataUrl = null;
    this.cached3dImg = null;
    this.cached3dView = null;
    this.cached3dNote = '';
  }

  close(opts?: { silent?: boolean }): void {
    this.cancelCaptureRetries();
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!this.openState) return;
    this.openState = false;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    if (!opts?.silent) uisfx.play('popover-close');
    this.opts.onClose?.();
  }

  private syncControlsUi(): void {
    this.el.querySelectorAll<HTMLButtonElement>('[data-composer-layout]').forEach((btn) => {
      const active = btn.dataset.composerLayout === this.layout;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    this.el.querySelectorAll<HTMLButtonElement>('[data-composer-theme]').forEach((btn) => {
      const active = btn.dataset.composerTheme === this.figTheme;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    const jSel = this.el.querySelector<HTMLSelectElement>('[data-composer-journal]');
    if (jSel) jSel.value = this.journal;
  }

  private renderSlotsUi(): void {
    const activeCount = LAYOUT_SPECS[this.layout].slotCount;
    this.slotListEl.innerHTML = '';
    for (let i = 0; i < activeCount; i++) {
      const slot = this.panels[i];
      const row = document.createElement('div');
      row.className = 'composer-slot-row';
      row.innerHTML = `
        <input type="text" class="composer-slot-tag-input mono" value="${escapeXml(slot.tag)}" data-slot-tag="${i}" aria-label="Panel ${i + 1} label" />
        <span class="composer-slot-name">${escapeXml(slot.title)}</span>
        <button type="button" class="composer-swap-btn" data-swap-left="${i}" ${i === 0 ? 'disabled' : ''} data-tooltip="Move panel earlier" aria-label="Move panel ${i + 1} left">←</button>
        <button type="button" class="composer-swap-btn" data-swap-right="${i}" ${i === activeCount - 1 ? 'disabled' : ''} data-tooltip="Move panel later" aria-label="Move panel ${i + 1} right">→</button>
      `;
      row.querySelector<HTMLInputElement>('[data-slot-tag]')?.addEventListener('input', (ev) => {
        this.panels[i].tag = (ev.target as HTMLInputElement).value;
        this.redrawAll();
      });
      row.querySelector<HTMLButtonElement>('[data-swap-left]')?.addEventListener('click', () => {
        if (i > 0) {
          this.swapPanels(i - 1, i, 'left');
        }
      });
      row.querySelector<HTMLButtonElement>('[data-swap-right]')?.addEventListener('click', () => {
        if (i < activeCount - 1) {
          this.swapPanels(i, i + 1, 'right');
        }
      });
      this.slotListEl.appendChild(row);
    }
  }

  private swapPanels(a: number, b: number, focusDir?: 'left' | 'right'): void {
    if (a < 0 || b < 0 || a >= this.panels.length || b >= this.panels.length || a === b) return;
    const tmp = this.panels[a];
    this.panels[a] = this.panels[b];
    this.panels[b] = tmp;
    // Keep canonical (a)(b)(c)(d) tags ordered sequentially when swapping
    const tags = ['(a)', '(b)', '(c)', '(d)'];
    for (let i = 0; i < this.panels.length; i++) {
      if (tags.includes(this.panels[i].tag)) {
        this.panels[i].tag = tags[i];
      }
    }
    uisfx.play('click');
    this.renderSlotsUi();
    if (focusDir) {
      const targetIdx = focusDir === 'left' ? a : b;
      const primarySel = focusDir === 'left' ? `[data-swap-left="${targetIdx}"]` : `[data-swap-right="${targetIdx}"]`;
      const fallbackSel = focusDir === 'left' ? `[data-swap-right="${targetIdx}"]` : `[data-swap-left="${targetIdx}"]`;
      const primary = this.slotListEl.querySelector<HTMLButtonElement>(primarySel);
      const fallback = this.slotListEl.querySelector<HTMLButtonElement>(fallbackSel);
      const target = primary && !primary.disabled ? primary : fallback;
      target?.focus?.({ preventScroll: true });
    }
    this.redrawAll();
  }

  private recaptureThemedPlotCanvases(): void {
    let ctx: FigureComposerContext;
    try {
      ctx = this.opts.getContext();
      this.lastCtx = ctx;
    } catch {
      return;
    }
    try {
      this.cachedSpectraCanvas = ctx.captureSpectraCanvas(this.figTheme);
    } catch {
      this.cachedSpectraCanvas = null;
    }
    try {
      this.cachedAnalysisCanvas = ctx.captureAnalysisCanvas(this.figTheme);
    } catch {
      this.cachedAnalysisCanvas = null;
    }
  }

  private async captureSourcesAndRedraw(): Promise<void> {
    if (this.destroyed || !this.openState) return;
    this.cancelCaptureRetries();
    const gen = this.captureGen;
    let ctx: FigureComposerContext;
    try {
      ctx = this.opts.getContext();
      this.lastCtx = ctx;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.statusEl.textContent = `Unable to capture figure context: ${msg}`;
      return;
    }
    this.recaptureThemedPlotCanvases();
    this.redrawAll();

    const maxAttempts = 4;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (this.destroyed || gen !== this.captureGen || !this.openState) return;
      try {
        const dataUrl = sanitizeRasterDataUrl(await ctx.capture3dDataUrl());
        if (this.destroyed || gen !== this.captureGen || !this.openState) return;
        const view = ctx.view3d?.() ?? null;
        const note = ctx.note3d?.() ?? '';
        const img = await loadImage(dataUrl);
        if (this.destroyed || gen !== this.captureGen || !this.openState) return;
        if (img && dataUrl && !isBlankReadback(img)) {
          this.cached3dDataUrl = dataUrl;
          this.cached3dImg = img;
          this.cached3dView = view;
          this.cached3dNote = note;
          this.recaptureThemedPlotCanvases();
          this.previewCanvas.dataset.hasLive3d = 'true';
          this.redrawAll();
          return;
        }
      } catch {
        // retry on transient iframe/WebGL readback race
      }
      if (attempt < maxAttempts - 1) {
        await new Promise<void>((resolve) => {
          this.retryResolve = resolve;
          this.retryTimerId = setTimeout(() => {
            this.retryTimerId = null;
            this.retryResolve = null;
            resolve();
          }, 650);
        });
      }
    }

    if (!this.destroyed && gen === this.captureGen && this.openState) {
      this.previewCanvas.dataset.hasLive3d = String(Boolean(this.cached3dImg));
      this.redrawAll();
    }
  }

  private getOutputDimensions(dpi: number): { width: number; height: number } {
    const spec = JOURNAL_SPECS[this.journal];
    const safeDpi = Number.isFinite(dpi) && dpi > 0 ? dpi : 150;
    const width = Math.max(1, Math.round(spec.widthIn * safeDpi));
    const height = Math.max(1, Math.round(width * spec.aspectHeightRatio[this.layout]));
    return { width, height };
  }

  private computePanelRects(w: number, h: number): PanelRect[] {
    const pad = Math.round(w * 0.022);
    const headerH = Math.round(h * 0.075);
    const footerH = Math.round(h * 0.045);
    const gap = Math.round(w * 0.016);
    const innerX = pad;
    const innerY = pad + headerH;
    const innerW = w - pad * 2;
    const innerH = h - pad * 2 - headerH - footerH;

    if (this.layout === 'quad-2x2') {
      const pw = Math.floor((innerW - gap) / 2);
      const ph = Math.floor((innerH - gap) / 2);
      return [
        { x: innerX, y: innerY, w: pw, h: ph },
        { x: innerX + pw + gap, y: innerY, w: pw, h: ph },
        { x: innerX, y: innerY + ph + gap, w: pw, h: ph },
        { x: innerX + pw + gap, y: innerY + ph + gap, w: pw, h: ph },
      ];
    }
    if (this.layout === 'hero-1x2') {
      const leftW = Math.floor((innerW - gap) * 0.56);
      const rightW = innerW - gap - leftW;
      const rightH = Math.floor((innerH - gap) / 2);
      return [
        { x: innerX, y: innerY, w: leftW, h: innerH },
        { x: innerX + leftW + gap, y: innerY, w: rightW, h: rightH },
        { x: innerX + leftW + gap, y: innerY + rightH + gap, w: rightW, h: innerH - rightH - gap },
      ];
    }
    // strip-3col
    const pw = Math.floor((innerW - gap * 2) / 3);
    return [
      { x: innerX, y: innerY, w: pw, h: innerH },
      { x: innerX + pw + gap, y: innerY, w: pw, h: innerH },
      { x: innerX + (pw + gap) * 2, y: innerY, w: innerW - (pw + gap) * 2, h: innerH },
    ];
  }

  private renderFigureToCanvas(canvas: HTMLCanvasElement, w: number, h: number): void {
    canvas.width = w;
    canvas.height = h;
    const g = canvas.getContext('2d');
    if (!g) return;

    let ctx: FigureComposerContext;
    try {
      ctx = this.lastCtx ?? this.opts.getContext();
      this.lastCtx = ctx;
    } catch (err) {
      const isLight = this.figTheme === 'light';
      g.fillStyle = isLight ? '#ffffff' : '#090a0e';
      g.fillRect(0, 0, w, h);
      const msg = err instanceof Error ? err.message : String(err);
      this.statusEl.textContent = `Unable to read figure context: ${msg}`;
      return;
    }
    const isLight = this.figTheme === 'light';
    const bg = isLight ? '#ffffff' : '#090a0e';
    const panelBg = isLight ? '#f8f8f6' : '#11131a';
    const ink = isLight ? '#14151a' : '#f2f3f5';
    const muted = isLight ? '#4f5563' : '#9aa1b0';
    const border = isLight ? '#cbd1dc' : '#2b3040';
    const accent = isLight ? '#9c6c15' : '#d9a441';
    const scale = w / 1065;

    g.fillStyle = bg;
    g.fillRect(0, 0, w, h);

    // Header title bar
    const pad = Math.round(w * 0.022);
    g.fillStyle = ink;
    g.font = `600 ${Math.round(16 * scale)}px -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif`;
    g.textBaseline = 'top';
    g.fillText(this.figureTitle || ctx.galaxyLabel, pad, pad);

    g.fillStyle = muted;
    g.font = `500 ${Math.round(11 * scale)}px -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif`;
    g.fillText(this.subtitle(ctx), pad, pad + Math.round(21 * scale));

    const rects = this.computePanelRects(w, h);
    const activeCount = LAYOUT_SPECS[this.layout].slotCount;

    for (let i = 0; i < activeCount; i++) {
      const slot = this.panels[i];
      const r = rects[i];

      g.fillStyle = slot.kind === '3d-stage' ? '#05070b' : panelBg;
      g.fillRect(r.x, r.y, r.w, r.h);

      this.drawPanelContent(g, slot, r, ctx, scale, { isLight, ink, muted, border, accent });

      // Crisp panel border
      g.strokeStyle = border;
      g.lineWidth = Math.max(1, Math.round(1.2 * scale));
      g.strokeRect(r.x + 0.5, r.y + 0.5, r.w - 1, r.h - 1);

      // Panel label tag badge (a), (b), (c), (d)
      const tagText = `${slot.tag} ${slot.title}`;
      g.font = `650 ${Math.round(11 * scale)}px -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif`;
      const tw = g.measureText(tagText).width;
      const bx = r.x + Math.round(8 * scale);
      const by = r.y + Math.round(8 * scale);
      const bw = Math.round(tw + 14 * scale);
      const bh = Math.round(20 * scale);
      g.fillStyle = slot.kind === '3d-stage' ? 'rgba(9, 10, 14, 0.78)' : isLight ? 'rgba(255,255,255,0.92)' : 'rgba(15,17,24,0.86)';
      g.fillRect(bx, by, bw, bh);
      g.strokeStyle = slot.kind === '3d-stage' ? 'rgba(255,255,255,0.22)' : border;
      g.lineWidth = Math.max(1, 0.8 * scale);
      g.strokeRect(bx, by, bw, bh);
      g.fillStyle = slot.kind === '3d-stage' ? '#f5f6f8' : ink;
      g.textBaseline = 'middle';
      g.fillText(tagText, bx + Math.round(7 * scale), by + bh * 0.52);
    }

    // Footer provenance line
    g.fillStyle = muted;
    g.font = `500 ${Math.round(10 * scale)}px -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif`;
    g.textBaseline = 'bottom';
    const journalSpec = JOURNAL_SPECS[this.journal];
    g.fillText(
      `HaloSight\u2003${journalSpec.label}\u2003300 DPI Publication Composite`,
      pad,
      h - Math.round(pad * 0.5),
    );
  }

  private subtitle(ctx: FigureComposerContext): string {
    return [
      ctx.scale,
      ctx.suite,
      known(ctx.bKpc, (b) => `b = ${b.toFixed(1)} kpc`, 0),
      known(ctx.rVirKpc, (r) => `R200c = ${r.toFixed(0)} kpc`),
      known(ctx.redshift, (z) => `z = ${z.toFixed(2)}`, 0),
    ].filter(Boolean).join('\u2003');
  }

  /** The rows of the summary panel; a row whose number is not known is left out. */
  private metaRows(ctx: FigureComposerContext): Array<[string, string]> {
    const ratio = known(ctx.rVirKpc, (r) => ` (${(ctx.bKpc / r).toFixed(2)} R200c)`);
    const rows: Array<[string, string]> = [
      ['Target Halo', `${ctx.galaxyLabel} (${ctx.suite})`],
      ['Cosmic Scale', [ctx.scale, known(ctx.redshift, (z) => `z = ${z.toFixed(2)}`, 0)].filter(Boolean).join('\u2003')],
      ['Impact Param', known(ctx.bKpc, (b) => `b = ${b.toFixed(1)} kpc${ratio}`, 0)],
      ['Virial Radius', known(ctx.rVirKpc, (r) => `R200c = ${r.toFixed(1)} kpc`)],
      ['Spectrograph', [ctx.resolvingPower && `R = ${ctx.resolvingPower}`, known(ctx.snr, (s) => `S/N = ${Math.round(s)}`)].filter(Boolean).join('\u2003')],
      ['3D Field', this.cached3dView?.field ?? ''],
    ];
    return rows.filter(([, v]) => v);
  }

  /** The caption names only the panels in the figure that hold something. */
  private buildCaption(ctx: FigureComposerContext): string {
    const facts = [known(ctx.redshift, (z) => `z = ${z.toFixed(2)}`, 0), known(ctx.rVirKpc, (r) => `R_200c = ${r.toFixed(0)} kpc`)];
    const instrument = [ctx.resolvingPower && `R = ${ctx.resolvingPower}`, known(ctx.snr, (s) => `S/N = ${Math.round(s)}`)].filter(Boolean);
    const shown = this.panels.slice(0, LAYOUT_SPECS[this.layout].slotCount).flatMap(({ kind }) =>
      kind === '3d-stage' && this.cached3dImg ? ['the 3D view']
        : kind === 'voigt-spectra' && this.cachedSpectraCanvas ? [ctx.spectraShown]
          : kind === 'radial-analysis' && this.cachedAnalysisCanvas ? ['the analysis plot'] : []);
    return (
      `HaloSight figure of ${ctx.galaxyLabel} (${[ctx.suite, ...facts].filter(Boolean).join(', ')})` +
      known(ctx.bKpc, (b) => ` along a sightline at b = ${b.toFixed(1)} kpc`, 0) +
      (instrument.length ? ` (${instrument.join(', ')})` : '') +
      '.' +
      (shown.length ? ` Panels show ${shown.join(', ').replace(/, ([^,]*)$/, ' and $1')}.` : '')
    );
  }

  /** Follow what the panels hold until the user writes a caption. */
  private syncCaption(): void {
    if (!this.lastCtx) return;
    const next = this.buildCaption(this.lastCtx);
    if (this.figureCaption === this.autoCaption) this.captionInputEl.value = this.figureCaption = next;
    this.autoCaption = next;
  }

  /** Pixels per picture pixel when the captured frame fills panel `r`, cropped at its centre. */
  private coverRatio(img: HTMLImageElement, r: PanelRect): number {
    return Math.max(r.w / img.naturalWidth, r.h / img.naturalHeight);
  }

  /** Length bar for the frame in `r`, from the camera that made it; null when the frame did not say. */
  private stageScaleBar(r: PanelRect): { px: number; label: string } | null {
    const img = this.cached3dImg;
    const view = this.cached3dView;
    if (!img || !view?.heightKpc) return null;
    const bar = roundScaleBar((this.coverRatio(img, r) * img.naturalHeight) / view.heightKpc, r.w * 0.25);
    return view.flat ? bar : { ...bar, label: `${bar.label} at view centre` };
  }

  private drawPanelContent(
    g: CanvasRenderingContext2D,
    slot: ComposerPanelSlot,
    r: PanelRect,
    ctx: FigureComposerContext,
    scale: number,
    pal: { isLight: boolean; ink: string; muted: string; border: string; accent: string },
  ): void {
    const innerPad = Math.round(10 * scale);
    const topClear = Math.round(32 * scale);

    if (slot.kind === '3d-stage') {
      const img = this.cached3dImg;
      if (!img) {
        this.drawEmptyPanel(g, slot.kind, r, scale, '#9aa1b0');
        return;
      }
      // Centre-cover crop: the frame fills the panel without bars at the sides
      const ratio = this.coverRatio(img, r);
      const dw = img.naturalWidth * ratio;
      const dh = img.naturalHeight * ratio;
      g.save();
      g.beginPath();
      g.rect(r.x, r.y, r.w, r.h);
      g.clip();
      g.drawImage(img, r.x + (r.w - dw) * 0.5, r.y + (r.h - dh) * 0.5, dw, dh);
      g.restore();

      // Scale bar (bottom-left)
      const sb = this.stageScaleBar(r);
      if (sb) {
        const barX = r.x + innerPad;
        const barY = r.y + r.h - Math.round(18 * scale);
        g.fillStyle = '#ffffff';
        g.fillRect(barX, barY, sb.px, Math.max(2, Math.round(2.5 * scale)));
        g.font = `600 ${Math.round(10 * scale)}px -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif`;
        g.textBaseline = 'bottom';
        g.fillText(sb.label, barX, barY - Math.round(4 * scale));
      }

      // Colour bar (bottom-right): the one on screen when the frame was captured
      const cb = this.cached3dView?.bar;
      if (cb) {
        const cbW = Math.round(r.w * 0.30);
        const cbH = Math.max(6, Math.round(8 * scale));
        const cbX = r.x + r.w - innerPad - cbW;
        const cbY = r.y + r.h - Math.round(28 * scale);
        const cbGrad = g.createLinearGradient(cbX, cbY, cbX + cbW, cbY);
        for (const [at, color] of cb.stops) cbGrad.addColorStop(at, color);
        g.fillStyle = cbGrad;
        g.fillRect(cbX, cbY, cbW, cbH);
        g.strokeStyle = 'rgba(255,255,255,0.5)';
        g.lineWidth = Math.max(1, 0.8 * scale);
        g.strokeRect(cbX, cbY, cbW, cbH);

        g.fillStyle = '#e5e7eb';
        g.font = `500 ${Math.round(8.5 * scale)}px -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif`;
        g.textBaseline = 'bottom';
        g.textAlign = 'right';
        g.fillText(this.cached3dView?.field ?? '', cbX + cbW, cbY - Math.round(3 * scale), r.w * 0.55);

        g.font = `500 ${Math.round(8 * scale)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
        g.textBaseline = 'top';
        g.fillText(formatLegendBound(cb.hi, cb.isLog, cb.signed), cbX + cbW, cbY + cbH + Math.round(2 * scale));
        g.textAlign = 'left';
        g.fillText(formatLegendBound(cb.lo, cb.isLog, cb.signed), cbX, cbY + cbH + Math.round(2 * scale));
      }
      g.fillStyle = '#e5e7eb';
      g.font = `500 ${Math.round(8 * scale)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      g.textBaseline = 'top';
      noteLines(this.cached3dNote).forEach((line, k) => {
        g.fillText(line, r.x + innerPad, r.y + topClear + Math.round((2 + 12 * k) * scale), r.w - 2 * innerPad);
      });
      return;
    }

    if (slot.kind !== 'metadata-summary') {
      const plot = slot.kind === 'voigt-spectra' ? this.cachedSpectraCanvas : this.cachedAnalysisCanvas;
      if (plot) this.drawFitCanvas(g, plot, r.x + innerPad, r.y + topClear, r.w - innerPad * 2, r.h - topClear - innerPad);
      else this.drawEmptyPanel(g, slot.kind, r, scale, pal.muted);
      return;
    }

    // metadata-summary panel
    const x0 = r.x + Math.round(14 * scale);
    let y = r.y + Math.round(38 * scale);
    const lineH = Math.round(18 * scale);
    for (const [k, v] of this.metaRows(ctx)) {
      g.fillStyle = pal.muted;
      g.font = `600 ${Math.round(10.5 * scale)}px -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif`;
      g.textBaseline = 'top';
      g.fillText(k, x0, y);
      g.fillStyle = pal.ink;
      g.font = `500 ${Math.round(10.5 * scale)}px -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif`;
      g.fillText(v, x0 + Math.round(92 * scale), y, r.x + r.w - x0 - Math.round(100 * scale));
      y += lineH;
    }

    const topIons = Array.isArray(ctx.topIons) ? ctx.topIons : [];
    if (topIons.length > 0 && y + lineH * 2 < r.y + r.h) {
      y += Math.round(6 * scale);
      g.fillStyle = pal.accent;
      g.font = `650 ${Math.round(10 * scale)}px -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif`;
      g.fillText('Dominant Absorbers (log₁₀ N / cm⁻²)', x0, y);
      y += Math.round(16 * scale);
      const maxShow = Math.min(4, topIons.length);
      for (let k = 0; k < maxShow && y + lineH < r.y + r.h; k++) {
        const ion = topIons[k];
        if (!ion) continue;
        g.fillStyle = pal.ink;
        g.font = `500 ${Math.round(10 * scale)}px -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif`;
        g.fillText(`${ion.label}:  log N = ${ion.logN.toFixed(2)}`, x0, y);
        y += Math.round(15 * scale);
      }
    }
  }

  private drawFitCanvas(
    g: CanvasRenderingContext2D,
    src: HTMLCanvasElement,
    x: number,
    y: number,
    w: number,
    h: number,
  ): void {
    if (!src || src.width <= 0 || src.height <= 0 || w <= 0 || h <= 0) return;
    const ratio = Math.min(w / src.width, h / src.height);
    const dw = src.width * ratio;
    const dh = src.height * ratio;
    g.drawImage(src, x + (w - dw) * 0.5, y + (h - dh) * 0.5, dw, dh);
  }

  private drawEmptyPanel(g: CanvasRenderingContext2D, kind: keyof typeof EMPTY_PANEL, r: PanelRect, scale: number, color: string): void {
    g.fillStyle = color;
    g.font = `500 ${Math.round(10.5 * scale)}px -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(EMPTY_PANEL[kind], r.x + r.w / 2, r.y + r.h / 2, r.w * 0.94);
    g.textAlign = 'left';
  }

  buildLatexSnippet(): string {
    const ctx = this.lastCtx ?? this.opts.getContext();
    const spec = JOURNAL_SPECS[this.journal];
    const slug = sanitizeSlug(`${ctx.galaxyLabel}-${this.layout}`);
    const env = spec.latexEnv;
    const widthSpec = env === 'figure*' ? '\\textwidth' : '\\columnwidth';
    const captionEsc = escapeLatexText([this.figureCaption.trim() || this.figureTitle, this.cached3dNote].filter(Boolean).join(' '));

    return [
      `\\begin{${env}}[htbp]`,
      `  \\centering`,
      `  \\includegraphics[width=${widthSpec}]{halosight_${slug}.pdf}`,
      `  \\caption{${captionEsc}}`,
      `  \\label{fig:${slug}}`,
      `\\end{${env}}`,
    ].join('\n');
  }

  buildVectorSvg(): string {
    const ctx = this.lastCtx ?? this.opts.getContext();
    // One layout for every width, scaled by the viewBox, so the text keeps its proportion to the panels
    const out = this.getOutputDimensions(150);
    const w = 1065;
    const h = Math.round((out.height * w) / out.width);
    const isLight = this.figTheme === 'light';
    const bg = isLight ? '#ffffff' : '#090a0e';
    const panelBg = isLight ? '#f8f8f6' : '#11131a';
    const ink = isLight ? '#14151a' : '#f2f3f5';
    const muted = isLight ? '#4f5563' : '#9aa1b0';
    const border = isLight ? '#cbd1dc' : '#2b3040';
    const pad = Math.round(w * 0.022);
    const rects = this.computePanelRects(w, h);
    const activeCount = LAYOUT_SPECS[this.layout].slotCount;

    const panelSvgChunks: string[] = [];
    for (let i = 0; i < activeCount; i++) {
      const slot = this.panels[i];
      const r = rects[i];

      let imgDataUrl: string | null = null;
      if (slot.kind === '3d-stage' && this.cached3dDataUrl && this.cached3dImg) {
        imgDataUrl = sanitizeRasterDataUrl(this.cached3dDataUrl);
      } else if (slot.kind === 'voigt-spectra' && this.cachedSpectraCanvas) {
        try {
          imgDataUrl = sanitizeRasterDataUrl(this.cachedSpectraCanvas.toDataURL('image/png'));
        } catch {
          imgDataUrl = null;
        }
      } else if (slot.kind === 'radial-analysis' && this.cachedAnalysisCanvas) {
        try {
          imgDataUrl = sanitizeRasterDataUrl(this.cachedAnalysisCanvas.toDataURL('image/png'));
        } catch {
          imgDataUrl = null;
        }
      }

      const fill = slot.kind === '3d-stage' ? '#05070b' : panelBg;
      const parts: string[] = [];
      parts.push(`<rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" fill="${fill}" stroke="${border}" stroke-width="1.2" />`);
      const text = (x: number, y: number, size: number, fillColor: string, line: string, extra = '') =>
        parts.push(`<text x="${x}" y="${y}" fill="${fillColor}" font-size="${size}" font-family="-apple-system, Helvetica, Arial, sans-serif"${extra}>${escapeXml(line)}</text>`);
      if (slot.kind === 'metadata-summary') {
        this.metaRows(ctx).forEach(([k, v], idx) => text(r.x + 14, r.y + 52 + idx * 20, 11.5, ink, `${k}: ${v}`));
      } else if (!imgDataUrl) {
        text(r.x + r.w / 2, r.y + r.h / 2, 10.5, slot.kind === '3d-stage' ? '#9aa1b0' : muted, EMPTY_PANEL[slot.kind], ' text-anchor="middle"');
      } else if (slot.kind === '3d-stage') {
        parts.push(`<image x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" preserveAspectRatio="xMidYMid slice" href="${escapeXml(imgDataUrl)}" />`);
        const sb = this.stageScaleBar(r);
        if (sb) {
          const barY = r.y + r.h - 18;
          parts.push(`<rect x="${r.x + 12}" y="${barY}" width="${sb.px.toFixed(2)}" height="3" fill="#ffffff" />`);
          text(r.x + 12, barY - 5, 10.5, '#ffffff', sb.label, ' font-weight="600"');
        }
        const cb = this.cached3dView?.bar;
        if (cb) {
          const cbW = Math.round(r.w * 0.30);
          const cbX = r.x + r.w - 12 - cbW;
          const cbY = r.y + r.h - 28;
          const stops = cb.stops.map(([at, color]) => `<stop offset="${(at * 100).toFixed(1)}%" stop-color="${escapeXml(color)}"/>`).join('');
          parts.push(`<defs><linearGradient id="cgsActiveCmapGrad">${stops}</linearGradient></defs>`);
          parts.push(`<rect x="${cbX}" y="${cbY}" width="${cbW}" height="8" fill="url(#cgsActiveCmapGrad)" stroke="rgba(255,255,255,0.5)" stroke-width="0.8" />`);
          text(cbX + cbW, cbY - 4, 9, '#e5e7eb', this.cached3dView?.field ?? '', ' text-anchor="end"');
          text(cbX, cbY + 18, 8.5, '#e5e7eb', formatLegendBound(cb.lo, cb.isLog, cb.signed));
          text(cbX + cbW, cbY + 18, 8.5, '#e5e7eb', formatLegendBound(cb.hi, cb.isLog, cb.signed), ' text-anchor="end"');
        }
        noteLines(this.cached3dNote).forEach((line, k) => text(r.x + 12, r.y + 42 + 12 * k, 8.5, '#e5e7eb', line));
      } else {
        parts.push(
          `<image x="${r.x + 6}" y="${r.y + 28}" width="${Math.max(10, r.w - 12)}" height="${Math.max(10, r.h - 34)}" preserveAspectRatio="xMidYMid meet" href="${escapeXml(imgDataUrl)}" />`,
        );
      }

      const tagText = `${slot.tag} ${slot.title}`;
      const badgeBg = slot.kind === '3d-stage' ? 'rgba(9,10,14,0.82)' : isLight ? '#ffffff' : '#12151f';
      const badgeInk = slot.kind === '3d-stage' ? '#f5f6f8' : ink;
      parts.push(`<rect x="${r.x + 8}" y="${r.y + 8}" width="${Math.max(96, tagText.length * 7.2 + 16)}" height="20" rx="3" fill="${badgeBg}" stroke="${border}" stroke-width="0.8" />`);
      parts.push(
        `<text x="${r.x + 15}" y="${r.y + 22}" fill="${badgeInk}" font-size="11" font-weight="600" font-family="-apple-system, Helvetica, Arial, sans-serif">${escapeXml(tagText)}</text>`,
      );

      panelSvgChunks.push(`<g data-panel="${escapeXml(slot.kind)}">${parts.join('')}</g>`);
    }

    return [
      `<?xml version="1.0" encoding="UTF-8"?>`,
      `<svg xmlns="http://www.w3.org/2000/svg" width="${out.width}" height="${out.height}" viewBox="0 0 ${w} ${h}">`,
      `<rect width="${w}" height="${h}" fill="${bg}" />`,
      `<text x="${pad}" y="${pad + 16}" fill="${ink}" font-size="16" font-weight="600" font-family="-apple-system, Helvetica, Arial, sans-serif">${escapeXml(this.figureTitle || ctx.galaxyLabel)}</text>`,
      `<text x="${pad}" y="${pad + 33}" fill="${muted}" font-size="11" font-family="-apple-system, Helvetica, Arial, sans-serif">${escapeXml(this.subtitle(ctx))}</text>`,
      ...panelSvgChunks,
      `<text x="${pad}" y="${h - Math.round(pad * 0.45)}" fill="${muted}" font-size="10" font-family="-apple-system, Helvetica, Arial, sans-serif">${escapeXml(`HaloSight\u2003${JOURNAL_SPECS[this.journal].label}\u2003Vector SVG`)}</text>`,
      `</svg>`,
    ].join('\n');
  }

  private updateLatexPreview(): void {
    try {
      this.latexPreEl.textContent = this.buildLatexSnippet();
    } catch (err) {
      this.latexPreEl.textContent = '';
      const msg = err instanceof Error ? err.message : String(err);
      this.statusEl.textContent = `Unable to read figure context: ${msg}`;
    }
  }

  private redrawAll(): void {
    const previewDims = this.getOutputDimensions(150);
    const fullDims = this.getOutputDimensions(300);
    this.syncCaption();
    this.renderFigureToCanvas(this.previewCanvas, previewDims.width, previewDims.height);
    this.updateLatexPreview();
    const spec = JOURNAL_SPECS[this.journal];
    this.footerMetaEl.textContent = `${fullDims.width} × ${fullDims.height} px @ 300 DPI\u2003${spec.shortLabel}\u2003${LAYOUT_SPECS[this.layout].label}`;
  }

  private async copyLatexSnippet(): Promise<void> {
    try {
      const tex = this.buildLatexSnippet();
      const ok = await copyTextToClipboard(tex);
      if (this.destroyed) return;
      uisfx.play(ok ? 'select' : 'click');
      if (ok) {
        this.statusEl.textContent = 'Copied LaTeX figure snippet';
        this.opts.onNotify?.('Copied LaTeX figure snippet', JOURNAL_SPECS[this.journal].shortLabel);
      } else {
        this.statusEl.textContent = 'Clipboard copy unavailable; copy from LaTeX preview box';
        this.opts.onNotify?.('Clipboard copy unavailable', 'Copy from the LaTeX preview box');
      }
    } catch (err) {
      if (this.destroyed) return;
      const msg = err instanceof Error ? err.message : String(err);
      this.statusEl.textContent = `LaTeX copy failed: ${msg}`;
      this.opts.onNotify?.('LaTeX copy failed', msg);
    }
  }

  private exportVectorSvg(): void {
    try {
      const ctx = this.lastCtx ?? this.opts.getContext();
      const svg = this.buildVectorSvg();
      const slug = sanitizeSlug(`${ctx.galaxyLabel}-${this.layout}-${this.journal}`);
      const filename = sanitizeExportFilename(`halosight_${slug}.svg`, 'halosight_figure.svg');
      triggerDownload(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }), filename);
      uisfx.play('select');
      this.statusEl.textContent = `Exported ${filename}`;
      this.opts.onNotify?.('Exported Vector SVG figure', filename);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.statusEl.textContent = `SVG export failed: ${msg}`;
      this.opts.onNotify?.('SVG export failed', msg);
    }
  }

  private async export300DpiPng(): Promise<void> {
    try {
      const ctx = this.lastCtx ?? this.opts.getContext();
      const { width, height } = this.getOutputDimensions(300);
      const off = document.createElement('canvas');
      this.renderFigureToCanvas(off, width, height);
      const blob = await new Promise<Blob | null>((resolve, reject) => {
        try {
          off.toBlob(resolve, 'image/png');
        } catch (err) {
          reject(err);
        }
      });
      if (this.destroyed) return;
      if (!blob) {
        this.statusEl.textContent = 'PNG export failed: canvas encoding returned empty image';
        this.opts.onNotify?.('PNG export failed', 'Canvas encoding returned empty image');
        return;
      }
      const rawBytes = new Uint8Array(await blob.arrayBuffer());
      if (this.destroyed) return;
      const withDpi = injectPngDpi(rawBytes, 300);
      const slug = sanitizeSlug(`${ctx.galaxyLabel}-${this.layout}-${this.journal}`);
      const filename = sanitizeExportFilename(`halosight_${slug}_300dpi.png`, 'halosight_figure_300dpi.png');
      triggerDownload(new Blob([withDpi.buffer as ArrayBuffer], { type: 'image/png' }), filename);
      uisfx.play('select');
      this.statusEl.textContent = `Exported ${width}×${height} 300 DPI PNG`;
      this.opts.onNotify?.('Exported 300 DPI PNG figure', `${width}×${height} px`);
    } catch (err) {
      if (this.destroyed) return;
      const msg = err instanceof Error ? err.message : String(err);
      this.statusEl.textContent = `PNG export failed: ${msg}`;
      this.opts.onNotify?.('PNG export failed', msg);
    }
  }

  destroy(): void {
    this.destroyed = true;
    this.close({ silent: true });
    this.cancelCaptureRetries();
    this.backdropGuardCleanup?.();
    this.backdropGuardCleanup = null;
    this.shellAbort?.abort();
    this.shellAbort = null;
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.clear3d();
    this.cachedSpectraCanvas = null;
    this.cachedAnalysisCanvas = null;
    this.lastCtx = null;
    this.el.remove();
  }
}
