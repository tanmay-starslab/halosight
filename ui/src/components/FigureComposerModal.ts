import { noteLines } from '../lib/ionCubeModel';
import { lut } from '../engine/colormaps';
import { copyTextToClipboard } from '../lib/kinematics';
import { escapeLatex, sanitizeExportFilename, triggerBlobDownload as triggerDownload } from '../lib/exportUtils';
import { bindBackdropClickGuard } from '../lib/modalOverlayGuard';
import { crc32 } from '../utils/binaryExport';
import { uisfx } from '../utils/uisfx';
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
  fieldLabel: string;
  colormap?: string;
  fieldRange?: [number, number];
  fieldUnit?: string;
  bKpc: number;
  rVirKpc: number;
  redshift: number;
  resolvingPower: number;
  snr: number;
  theme: 'dark' | 'light';
  topIons: Array<{ label: string; logN: number; ewMa?: number }>;
  capture3dDataUrl: () => Promise<string | null>;
  /** What the reader must know about the ions of the last 3D capture; '' for none. */
  note3d?: () => string;
  captureSpectraCanvas: (theme?: ComposerTheme) => HTMLCanvasElement | null;
  captureAnalysisCanvas: (theme?: ComposerTheme) => HTMLCanvasElement | null;
}

export function getColormapGradientStops(
  cmapName = 'inferno',
  n = 7,
): Array<{ offset: number; color: string }> {
  const table = lut(cmapName || 'inferno');
  const count = Math.max(2, n);
  const stops: Array<{ offset: number; color: string }> = [];
  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    const idx = Math.min(255, Math.max(0, Math.round(t * 255))) * 4;
    stops.push({
      offset: t,
      color: `rgb(${table[idx]},${table[idx + 1]},${table[idx + 2]})`,
    });
  }
  return stops;
}

export function resolveFieldColorbarMeta(
  fieldLabel: string,
  range?: [number, number],
  unit?: string,
): { minLabel: string; maxLabel: string; unitLabel: string } {
  const key = (fieldLabel || '').toLowerCase();
  let lo = -5.0;
  let hi = 0.0;
  let defaultUnit = 'log₁₀ n_H (cm⁻³)';
  if (key.includes('temp')) {
    lo = 4.0;
    hi = 7.0;
    defaultUnit = 'log₁₀ T (K)';
  } else if (key.includes('metal') || key.includes('z/z')) {
    lo = -2.5;
    hi = 0.5;
    defaultUnit = 'log₁₀ (Z/Z☉)';
  } else if (key.includes('vel')) {
    lo = -300;
    hi = 300;
    defaultUnit = 'v (km s⁻¹)';
  } else if (key.includes('sb_') || key.includes('emission')) {
    lo = -20.0;
    hi = -16.0;
    defaultUnit = 'log₁₀ SB (erg s⁻¹ cm⁻² arcsec⁻²)';
  } else if (key.includes('press')) {
    lo = 1.0;
    hi = 5.0;
    defaultUnit = 'log₁₀ (P/k_B) (K cm⁻³)';
  } else if (key.includes('entrop')) {
    lo = 0.5;
    hi = 3.0;
    defaultUnit = 'log₁₀ K (keV cm²)';
  }
  if (range && Number.isFinite(range[0]) && Number.isFinite(range[1]) && range[1] > range[0]) {
    lo = range[0];
    hi = range[1];
  }
  const fmt = (v: number) => (Math.abs(v) >= 100 ? String(Math.round(v)) : v.toFixed(1));
  return {
    minLabel: fmt(lo),
    maxLabel: fmt(hi),
    unitLabel: unit && unit.trim() ? unit.trim() : defaultUnit,
  };
}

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

function safeFiniteNum(val: unknown, fallback = 0): number {
  return typeof val === 'number' && Number.isFinite(val) ? val : fallback;
}

function formatNum(val: number, digits = 1): string {
  if (!Number.isFinite(val)) return '0';
  return val.toFixed(digits);
}

function isCanvasVisuallyNonEmpty(c: HTMLCanvasElement | null): boolean {
  if (!c || c.width <= 0 || c.height <= 0) return false;
  try {
    const probe = document.createElement('canvas');
    probe.width = 24;
    probe.height = 24;
    const pctx = probe.getContext('2d');
    if (!pctx) return true;
    pctx.drawImage(c, 0, 0, 24, 24);
    const px = pctx.getImageData(0, 0, 24, 24).data;
    let painted = 0;
    for (let i = 0; i < px.length; i += 4) {
      if (px[i + 3] > 20 && px[i] + px[i + 1] + px[i + 2] > 18) {
        painted += 1;
      }
    }
    return painted >= 8;
  } catch {
    return false;
  }
}

function isImageVisuallyNonEmpty(img: HTMLImageElement | null): boolean {
  if (!img || img.naturalWidth <= 0 || img.naturalHeight <= 0) return false;
  try {
    const probe = document.createElement('canvas');
    probe.width = 24;
    probe.height = 24;
    const pctx = probe.getContext('2d');
    if (!pctx) return true;
    pctx.drawImage(img, 0, 0, 24, 24);
    const px = pctx.getImageData(0, 0, 24, 24).data;
    let brightPixels = 0;
    for (let i = 0; i < px.length; i += 4) {
      if (px[i] + px[i + 1] + px[i + 2] > 42 && px[i + 3] > 20) {
        brightPixels += 1;
      }
    }
    return brightPixels >= 24;
  } catch {
    return true;
  }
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
    { kind: 'voigt-spectra', title: '16-Ion Voigt Spectra', tag: '(b)' },
    { kind: 'radial-analysis', title: 'Radial / Phase Profile', tag: '(c)' },
    { kind: 'metadata-summary', title: 'Observables & Caption', tag: '(d)' },
  ];
  private figureTitle = '';
  private figureCaption = '';

  private previewCanvas!: HTMLCanvasElement;
  private slotListEl!: HTMLElement;
  private titleInputEl!: HTMLInputElement;
  private captionInputEl!: HTMLTextAreaElement;
  private latexPreEl!: HTMLElement;
  private footerMetaEl!: HTMLElement;
  private statusEl!: HTMLElement;

  private cached3dDataUrl: string | null = null;
  private cached3dImg: HTMLImageElement | null = null;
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
    this.figureTitle = `${ctx.galaxyLabel} (${ctx.suite}, ${ctx.scale}, z = ${formatNum(ctx.redshift, 2)})`;
    this.figureCaption =
      `Multi-panel HaloSight synthesis of ${ctx.galaxyLabel} (${ctx.suite}, z = ${formatNum(ctx.redshift, 2)}, ` +
      `R_200c = ${formatNum(ctx.rVirKpc, 0)} kpc) along sightline b = ${formatNum(ctx.bKpc, 1)} kpc ` +
      `(R = ${Math.round(safeFiniteNum(ctx.resolvingPower, 0))}, S/N = ${Math.round(safeFiniteNum(ctx.snr, 0))}). ` +
      `Panels show the 3D ${ctx.fieldLabel} volume projection, 16-ion FP64 Faddeeva Voigt absorption stack, and radial thermodynamic profile.`;

    this.titleInputEl.value = this.figureTitle;
    this.captionInputEl.value = this.figureCaption;
    this.statusEl.textContent = '';
    this.cached3dDataUrl = null;
    this.cached3dImg = null;
    this.previewCanvas.dataset.hasLive3d = 'pending';

    this.syncControlsUi();
    this.renderSlotsUi();
    this.redrawAll();
    void this.captureSourcesAndRedraw();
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

    const maxAttempts = 4;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (this.destroyed || gen !== this.captureGen || !this.openState) return;
      try {
        const dataUrl = sanitizeRasterDataUrl(await ctx.capture3dDataUrl());
        if (this.destroyed || gen !== this.captureGen || !this.openState) return;
        const img = await loadImage(dataUrl);
        if (this.destroyed || gen !== this.captureGen || !this.openState) return;
        if (isImageVisuallyNonEmpty(img) && img && dataUrl) {
          this.cached3dDataUrl = dataUrl;
          this.cached3dImg = img;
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
      this.previewCanvas.dataset.hasLive3d = String(isImageVisuallyNonEmpty(this.cached3dImg));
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
    const subtitle = `${ctx.scale}\u2003${ctx.suite}\u2003b = ${formatNum(ctx.bKpc, 1)} kpc\u2003R200c = ${formatNum(ctx.rVirKpc, 0)} kpc\u2003z = ${formatNum(ctx.redshift, 2)}`;
    g.fillText(subtitle, pad, pad + Math.round(21 * scale));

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
      if (isImageVisuallyNonEmpty(this.cached3dImg) && this.cached3dImg) {
        const iw = this.cached3dImg.naturalWidth;
        const ih = this.cached3dImg.naturalHeight;
        if (iw > 0 && ih > 0) {
          // Center-cover crop so the glowing 3D galaxy fills Panel (a) cleanly without pillarbox bars
          const ratio = Math.max(r.w / iw, r.h / ih);
          const dw = iw * ratio;
          const dh = ih * ratio;
          g.save();
          g.beginPath();
          g.rect(r.x, r.y, r.w, r.h);
          g.clip();
          g.drawImage(this.cached3dImg, r.x + (r.w - dw) * 0.5, r.y + (r.h - dh) * 0.5, dw, dh);
          g.restore();
        }
      } else {
        // High-contrast astrophysical halo + virial ring + sightline fallback if WebGL readback is blank
        const cx = r.x + r.w * 0.5;
        const cy = r.y + r.h * 0.52;
        const rad = Math.min(r.w, r.h) * 0.39;
        const grad = g.createRadialGradient(cx, cy, rad * 0.04, cx, cy, rad);
        grad.addColorStop(0, 'rgba(254, 236, 166, 0.96)');
        grad.addColorStop(0.26, 'rgba(224, 108, 52, 0.78)');
        grad.addColorStop(0.58, 'rgba(104, 34, 118, 0.48)');
        grad.addColorStop(0.86, 'rgba(26, 16, 54, 0.22)');
        grad.addColorStop(1, 'rgba(5, 7, 11, 0)');
        g.fillStyle = grad;
        g.fillRect(r.x, r.y, r.w, r.h);

        // Virial R200c dashed circle + active sightline ray
        g.save();
        g.strokeStyle = 'rgba(217, 164, 65, 0.45)';
        g.lineWidth = Math.max(1, scale);
        g.setLineDash([4 * scale, 4 * scale]);
        g.beginPath();
        g.arc(cx, cy, rad * 0.78, 0, Math.PI * 2);
        g.stroke();
        g.setLineDash([]);
        g.strokeStyle = 'rgba(255, 224, 130, 0.85)';
        g.lineWidth = Math.max(1.2, 1.4 * scale);
        g.beginPath();
        g.moveTo(cx - rad * 0.85, cy + rad * 0.28);
        g.lineTo(cx + rad * 0.85, cy - rad * 0.22);
        g.stroke();
        g.restore();
      }

      // Scale bar (bottom-left)
      const barW = Math.round(r.w * 0.22);
      const barX = r.x + innerPad;
      const barY = r.y + r.h - Math.round(18 * scale);
      g.fillStyle = '#ffffff';
      g.fillRect(barX, barY, barW, Math.max(2, Math.round(2.5 * scale)));
      g.font = `600 ${Math.round(10 * scale)}px -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif`;
      g.textBaseline = 'bottom';
      const scaleLenKpc = Math.max(10, Math.round((safeFiniteNum(ctx.rVirKpc, 200) * 0.5) / 10) * 10);
      g.fillText(`${scaleLenKpc} kpc`, barX, barY - Math.round(4 * scale));

      // Colorbar (bottom-right) using active colormap with numeric min/max ticks and physical units
      const cbW = Math.round(r.w * 0.30);
      const cbH = Math.max(6, Math.round(8 * scale));
      const cbX = r.x + r.w - innerPad - cbW;
      const cbY = r.y + r.h - Math.round(28 * scale);
      const cbStops = getColormapGradientStops(ctx.colormap || 'inferno', 7);
      const cbMeta = resolveFieldColorbarMeta(ctx.fieldLabel, ctx.fieldRange, ctx.fieldUnit);
      const cbGrad = g.createLinearGradient(cbX, cbY, cbX + cbW, cbY);
      for (const s of cbStops) {
        cbGrad.addColorStop(s.offset, s.color);
      }
      g.fillStyle = cbGrad;
      g.fillRect(cbX, cbY, cbW, cbH);
      g.strokeStyle = 'rgba(255,255,255,0.5)';
      g.lineWidth = Math.max(1, 0.8 * scale);
      g.strokeRect(cbX, cbY, cbW, cbH);

      g.fillStyle = '#e5e7eb';
      g.font = `500 ${Math.round(8.5 * scale)}px -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif`;
      g.textBaseline = 'bottom';
      g.textAlign = 'left';
      g.fillText(`${ctx.fieldLabel} [${cbMeta.unitLabel}]`, cbX, cbY - Math.round(3 * scale));

      g.font = `500 ${Math.round(8 * scale)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      g.textBaseline = 'top';
      g.textAlign = 'left';
      g.fillText(cbMeta.minLabel, cbX, cbY + cbH + Math.round(2 * scale));
      g.textAlign = 'right';
      g.fillText(cbMeta.maxLabel, cbX + cbW, cbY + cbH + Math.round(2 * scale));
      g.textAlign = 'left';
      g.fillStyle = '#e5e7eb';
      noteLines(ctx.note3d?.()).forEach((line, k) => {
        g.fillText(line, r.x + innerPad, r.y + topClear + Math.round((2 + 12 * k) * scale), r.w - 2 * innerPad);
      });
      return;
    }

    if (slot.kind === 'voigt-spectra') {
      if (isCanvasVisuallyNonEmpty(this.cachedSpectraCanvas) && this.cachedSpectraCanvas) {
        this.drawFitCanvas(g, this.cachedSpectraCanvas, r.x + innerPad, r.y + topClear, r.w - innerPad * 2, r.h - topClear - innerPad);
      } else {
        this.drawSchematicSpectra(g, r.x + innerPad, r.y + topClear, r.w - innerPad * 2, r.h - topClear - innerPad, ctx, scale, pal);
      }
      return;
    }

    if (slot.kind === 'radial-analysis') {
      if (isCanvasVisuallyNonEmpty(this.cachedAnalysisCanvas) && this.cachedAnalysisCanvas) {
        this.drawFitCanvas(g, this.cachedAnalysisCanvas, r.x + innerPad, r.y + topClear, r.w - innerPad * 2, r.h - topClear - innerPad);
      } else {
        this.drawSchematicRadialProfile(g, r.x + innerPad, r.y + topClear, r.w - innerPad * 2, r.h - topClear - innerPad, ctx, scale, pal);
      }
      return;
    }

    // metadata-summary panel
    const x0 = r.x + Math.round(14 * scale);
    let y = r.y + Math.round(38 * scale);
    const lineH = Math.round(18 * scale);
    const rows: Array<[string, string]> = [
      ['Target Halo', `${ctx.galaxyLabel} (${ctx.suite})`],
      ['Cosmic Scale', `${ctx.scale}\u2003z = ${formatNum(ctx.redshift, 2)}`],
      ['Impact Param', `b = ${formatNum(ctx.bKpc, 1)} kpc (${formatNum(ctx.bKpc / Math.max(1, safeFiniteNum(ctx.rVirKpc, 1)), 2)} R200c)`],
      ['Virial Radius', `R200c = ${formatNum(ctx.rVirKpc, 1)} kpc`],
      ['Spectrograph', `R = ${Math.round(safeFiniteNum(ctx.resolvingPower, 0))}\u2003S/N = ${Math.round(safeFiniteNum(ctx.snr, 0))}`],
      ['Active Field', ctx.fieldLabel],
    ];
    for (const [k, v] of rows) {
      g.fillStyle = pal.muted;
      g.font = `600 ${Math.round(10.5 * scale)}px -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif`;
      g.textBaseline = 'top';
      g.fillText(k, x0, y);
      g.fillStyle = pal.ink;
      g.font = `500 ${Math.round(10.5 * scale)}px -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif`;
      g.fillText(v, x0 + Math.round(92 * scale), y);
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
        g.fillText(`${ion.label}:  log N = ${formatNum(ion.logN, 2)}`, x0, y);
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

  private drawSchematicSpectra(
    g: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    ctx: FigureComposerContext,
    scale: number,
    pal: { ink: string; muted: string; border: string; accent: string },
  ): void {
    const srcIons = Array.isArray(ctx.topIons) ? ctx.topIons : [];
    const ions = srcIons.length >= 3 ? srcIons.slice(0, 3) : [
      { label: 'H I 1216', logN: 15.8 },
      { label: 'C IV 1548', logN: 13.9 },
      { label: 'O VI 1032', logN: 14.3 },
    ];
    const rowH = h / ions.length;
    ions.forEach((ion, idx) => {
      const ry = y + idx * rowH;
      const baseLine = ry + rowH * 0.28;
      const depth = rowH * 0.56;
      g.strokeStyle = pal.border;
      g.lineWidth = Math.max(1, 0.8 * scale);
      g.beginPath();
      g.moveTo(x, baseLine);
      g.lineTo(x + w, baseLine);
      g.stroke();

      g.strokeStyle = idx === 0 ? pal.accent : idx === 1 ? '#3b82f6' : '#10b981';
      g.lineWidth = Math.max(1.2, 1.5 * scale);
      g.beginPath();
      const nPts = 80;
      const center = 0.45 + idx * 0.05;
      for (let p = 0; p <= nPts; p++) {
        const t = p / nPts;
        const dv = (t - center) / 0.06;
        const dip = Math.exp(-dv * dv) * (0.55 + 0.12 * idx);
        const px = x + t * w;
        const py = baseLine + dip * depth;
        if (p === 0) g.moveTo(px, py);
        else g.lineTo(px, py);
      }
      g.stroke();

      g.fillStyle = pal.ink;
      g.font = `600 ${Math.round(9.5 * scale)}px -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif`;
      g.textBaseline = 'top';
      g.fillText(`${ion.label} (log N = ${formatNum(ion.logN, 2)})`, x + Math.round(4 * scale), ry + Math.round(4 * scale));
    });
  }

  private drawSchematicRadialProfile(
    g: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    ctx: FigureComposerContext,
    scale: number,
    pal: { ink: string; muted: string; border: string; accent: string },
  ): void {
    const axL = x + Math.round(32 * scale);
    const axB = y + h - Math.round(22 * scale);
    const axW = Math.max(20, w - Math.round(40 * scale));
    const axH = Math.max(20, h - Math.round(32 * scale));

    g.strokeStyle = pal.border;
    g.lineWidth = Math.max(1, scale);
    g.beginPath();
    g.moveTo(axL, y + Math.round(6 * scale));
    g.lineTo(axL, axB);
    g.lineTo(axL + axW, axB);
    g.stroke();

    // Smooth radial density falloff curve
    g.strokeStyle = pal.accent;
    g.lineWidth = Math.max(1.5, 2 * scale);
    g.beginPath();
    for (let i = 0; i <= 40; i++) {
      const t = i / 40;
      const val = Math.pow(1 - t * 0.78, 1.35);
      const px = axL + t * axW;
      const py = axB - val * axH * 0.85 - axH * 0.08;
      if (i === 0) g.moveTo(px, py);
      else g.lineTo(px, py);
    }
    g.stroke();

    g.fillStyle = pal.muted;
    g.font = `500 ${Math.round(9.5 * scale)}px -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif`;
    g.textBaseline = 'top';
    g.fillText(`r / R200c (R200c = ${formatNum(ctx.rVirKpc, 0)} kpc)`, axL + axW * 0.25, axB + Math.round(5 * scale));
  }

  buildLatexSnippet(): string {
    const ctx = this.lastCtx ?? this.opts.getContext();
    const spec = JOURNAL_SPECS[this.journal];
    const slug = sanitizeSlug(`${ctx.galaxyLabel}-${this.layout}`);
    const env = spec.latexEnv;
    const widthSpec = env === 'figure*' ? '\\textwidth' : '\\columnwidth';
    const captionEsc = escapeLatexText([this.figureCaption.trim() || this.figureTitle, ctx.note3d?.()].filter(Boolean).join(' '));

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
    const { width: w, height: h } = this.getOutputDimensions(150);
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
      if (slot.kind === '3d-stage' && this.cached3dDataUrl && isImageVisuallyNonEmpty(this.cached3dImg)) {
        imgDataUrl = sanitizeRasterDataUrl(this.cached3dDataUrl);
      } else if (slot.kind === 'voigt-spectra' && isCanvasVisuallyNonEmpty(this.cachedSpectraCanvas) && this.cachedSpectraCanvas) {
        try {
          imgDataUrl = sanitizeRasterDataUrl(this.cachedSpectraCanvas.toDataURL('image/png'));
        } catch {
          imgDataUrl = null;
        }
      } else if (slot.kind === 'radial-analysis' && isCanvasVisuallyNonEmpty(this.cachedAnalysisCanvas) && this.cachedAnalysisCanvas) {
        try {
          imgDataUrl = sanitizeRasterDataUrl(this.cachedAnalysisCanvas.toDataURL('image/png'));
        } catch {
          imgDataUrl = null;
        }
      }

      const fill = slot.kind === '3d-stage' ? '#05070b' : panelBg;
      const parts: string[] = [];
      parts.push(`<rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" fill="${fill}" stroke="${border}" stroke-width="1.2" />`);
      if (imgDataUrl) {
        parts.push(
          `<image x="${r.x + 6}" y="${r.y + 28}" width="${Math.max(10, r.w - 12)}" height="${Math.max(10, r.h - 34)}" preserveAspectRatio="xMidYMid meet" href="${escapeXml(imgDataUrl)}" />`,
        );
      } else if (slot.kind === 'metadata-summary') {
        const metaLines = [
          `Target: ${ctx.galaxyLabel} (${ctx.suite})`,
          `Scale: ${ctx.scale}\u2003z = ${formatNum(ctx.redshift, 2)}`,
          `Impact: b = ${formatNum(ctx.bKpc, 1)} kpc (R200c = ${formatNum(ctx.rVirKpc, 0)} kpc)`,
          `Instrument: R = ${Math.round(safeFiniteNum(ctx.resolvingPower, 0))}\u2003S/N = ${Math.round(safeFiniteNum(ctx.snr, 0))}`,
          `Field: ${ctx.fieldLabel}`,
        ];
        metaLines.forEach((line, idx) => {
          parts.push(
            `<text x="${r.x + 14}" y="${r.y + 52 + idx * 20}" fill="${ink}" font-size="11.5" font-family="-apple-system, Helvetica, Arial, sans-serif">${escapeXml(line)}</text>`,
          );
        });
      }

      if (slot.kind === '3d-stage') {
        const barW = Math.round(r.w * 0.22);
        const barX = r.x + 12;
        const barY = r.y + r.h - 18;
        const scaleLenKpc = Math.max(10, Math.round((safeFiniteNum(ctx.rVirKpc, 200) * 0.5) / 10) * 10);
        parts.push(`<rect x="${barX}" y="${barY}" width="${barW}" height="3" fill="#ffffff" />`);
        parts.push(
          `<text x="${barX}" y="${barY - 5}" fill="#ffffff" font-size="10.5" font-weight="600" font-family="-apple-system, Helvetica, Arial, sans-serif">${scaleLenKpc} kpc</text>`,
        );
        const cbW = Math.round(r.w * 0.30);
        const cbX = r.x + r.w - 12 - cbW;
        const cbY = r.y + r.h - 28;
        const cbMeta = resolveFieldColorbarMeta(ctx.fieldLabel, ctx.fieldRange, ctx.fieldUnit);
        parts.push(
          `<rect x="${cbX}" y="${cbY}" width="${cbW}" height="8" fill="url(#cgsActiveCmapGrad)" stroke="rgba(255,255,255,0.5)" stroke-width="0.8" />`,
        );
        parts.push(
          `<text x="${cbX}" y="${cbY - 4}" fill="#e5e7eb" font-size="9" font-family="-apple-system, Helvetica, Arial, sans-serif">${escapeXml(`${ctx.fieldLabel} [${cbMeta.unitLabel}]`)}</text>`,
        );
        parts.push(
          `<text x="${cbX}" y="${cbY + 18}" fill="#e5e7eb" font-size="8.5" font-family="ui-monospace, Menlo, monospace">${escapeXml(cbMeta.minLabel)}</text>`,
        );
        parts.push(
          `<text x="${cbX + cbW}" y="${cbY + 18}" text-anchor="end" fill="#e5e7eb" font-size="8.5" font-family="ui-monospace, Menlo, monospace">${escapeXml(cbMeta.maxLabel)}</text>`,
        );
        noteLines(ctx.note3d?.()).forEach((line, k) => {
          parts.push(
            `<text x="${r.x + 12}" y="${r.y + 42 + 12 * k}" fill="#e5e7eb" font-size="8.5" font-family="-apple-system, Helvetica, Arial, sans-serif">${escapeXml(line)}</text>`,
          );
        });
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

    const subtitle = `${ctx.scale}\u2003${ctx.suite}\u2003b = ${formatNum(ctx.bKpc, 1)} kpc\u2003R200c = ${formatNum(ctx.rVirKpc, 0)} kpc\u2003z = ${formatNum(ctx.redshift, 2)}`;
    const svgCmapStops = getColormapGradientStops(ctx.colormap || 'inferno', 7)
      .map((s) => `<stop offset="${Math.round(s.offset * 100)}%" stop-color="${escapeXml(s.color)}"/>`)
      .join('');

    return [
      `<?xml version="1.0" encoding="UTF-8"?>`,
      `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`,
      `<defs><linearGradient id="cgsActiveCmapGrad" x1="0%" y1="0%" x2="100%" y2="0%">${svgCmapStops}</linearGradient></defs>`,
      `<rect width="${w}" height="${h}" fill="${bg}" />`,
      `<text x="${pad}" y="${pad + 16}" fill="${ink}" font-size="16" font-weight="600" font-family="-apple-system, Helvetica, Arial, sans-serif">${escapeXml(this.figureTitle || ctx.galaxyLabel)}</text>`,
      `<text x="${pad}" y="${pad + 33}" fill="${muted}" font-size="11" font-family="-apple-system, Helvetica, Arial, sans-serif">${escapeXml(subtitle)}</text>`,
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
    this.cached3dDataUrl = null;
    this.cached3dImg = null;
    this.cachedSpectraCanvas = null;
    this.cachedAnalysisCanvas = null;
    this.lastCtx = null;
    this.el.remove();
  }
}
