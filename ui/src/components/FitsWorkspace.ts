import {
  decompressGzipBuffer,
  isGzipBuffer,
  isGzippedFitsFilename,
  MAX_DROPPED_FITS_BYTES,
  MAX_DROPPED_TEXT_BYTES,
  parseSimpleFits2D,
  type ParsedSimpleFits2D,
} from '../lib/fileDropRouter';
import { store } from '../state/store';
import type { CosmicObject } from '../types';
import { escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import {
  evalStretchValue,
  type Map2DDescriptor,
  Observatory2DInspector,
  prepareStretchContext,
} from './Observatory2DInspector';

export interface FitsWorkspaceOptions {
  onOpenIfuViewer?: (initialPath?: string) => void;
  onNotify?: (message: string, sub?: string) => void;
  onFitsChange?: (fitsPath: string | null) => void;
}

type SyntheticFieldId = 'gas_column' | 'hi_column' | 'ovi_column' | 'temperature';

const FIELD_META: Record<
  SyntheticFieldId,
  { label: string; unit: string; diverging?: boolean }
> = {
  gas_column: { label: 'Gas Surface Density', unit: 'log₁₀(cm⁻²)' },
  hi_column: { label: 'H I Column Density', unit: 'log₁₀(cm⁻²)' },
  ovi_column: { label: 'O VI Column Density', unit: 'log₁₀(cm⁻²)' },
  temperature: { label: 'Mass-Weighted Temperature', unit: 'log10(K)' },
};

let fitsWorkspaceStylesInjected = false;
function ensureFitsWorkspaceStyles(): void {
  if (fitsWorkspaceStylesInjected || typeof document === 'undefined') return;
  fitsWorkspaceStylesInjected = true;
  if (document.getElementById('cgs-fits-workspace-styles')) return;
  const style = document.createElement('style');
  style.id = 'cgs-fits-workspace-styles';
  style.textContent = `
    .cgs-fits-workspace {
      display: none;
      flex: 1 1 auto;
      min-width: 0;
      min-height: 0;
      flex-direction: column;
      background: var(--bg-canvas);
      position: relative;
      overflow: hidden;
    }
    .cgs-fits-workspace.active {
      display: flex;
    }
    .cgs-fits-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 6px 12px;
      background: var(--bg-surface);
      border-bottom: 1px solid var(--border-hairline);
      flex-shrink: 0;
      flex-wrap: wrap;
    }
    .cgs-fits-title-group {
      display: flex;
      align-items: center;
      gap: 10px;
      min-width: 0;
    }
    .cgs-fits-title {
      font-size: 13px;
      font-weight: 600;
      color: var(--text-primary);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .cgs-fits-meta {
      font-size: 11.5px;
      color: var(--text-secondary);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }
    .cgs-fits-actions {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .cgs-fits-select,
    .cgs-fits-btn {
      height: 26px;
      padding: 0 9px;
      border-radius: 5px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-canvas);
      color: var(--text-primary);
      font-family: inherit;
      font-size: 11.5px;
      font-weight: 500;
      cursor: pointer;
    }
    .cgs-fits-btn:hover,
    .cgs-fits-select:hover {
      background: var(--bg-hover);
    }
    .cgs-fits-btn:focus-visible,
    .cgs-fits-select:focus-visible {
      outline: 2px solid var(--accent, #38bdf8);
      outline-offset: 1px;
    }
    .cgs-fits-body {
      flex: 1 1 auto;
      min-height: 0;
      min-width: 0;
      display: flex;
      flex-direction: column;
      overflow: hidden;
      position: relative;
    }
    .cgs-fits-body > .obs2d-drawer {
      flex-shrink: 0;
      margin: 0 10px 10px;
    }
    .cgs-fits-canvas-stage {
      flex: 1 1 auto;
      min-width: 0;
      min-height: 0;
      position: relative;
      display: flex;
      align-items: center;
      justify-content: center;
      background: var(--bg-canvas);
      padding: 10px;
      overflow: hidden;
    }
    .cgs-fits-canvas {
      display: block;
      width: 100%;
      height: 100%;
      border-radius: 6px;
      border: 1px solid var(--border-hairline);
      background: #060911;
    }
    [data-theme='light'] .cgs-fits-canvas {
      background: #0d1522;
    }
  `;
  document.head.appendChild(style);
}

function hashSeed(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function infernoRgb(t: number, colorblindSafe: boolean): [number, number, number] {
  const u = Math.max(0, Math.min(1, t));
  if (colorblindSafe) {
    // Cividis-inspired perceptual ramp
    const r = Math.round(255 * Math.min(1, Math.max(0, 0.00 + 1.02 * u * u + 0.15 * u)));
    const g = Math.round(255 * Math.min(1, Math.max(0, 0.13 + 0.78 * u)));
    const b = Math.round(255 * Math.min(1, Math.max(0, 0.30 + 0.25 * Math.sin(u * Math.PI) - 0.12 * u)));
    return [r, g, b];
  }
  // Clean observatory Inferno ramp
  const r = Math.round(255 * Math.min(1, Math.max(0, 1.55 * Math.pow(u, 0.72) - 0.12 * Math.sin(u * Math.PI))));
  const g = Math.round(255 * Math.min(1, Math.max(0, Math.pow(u, 1.65) * 0.98)));
  const b = Math.round(255 * Math.min(1, Math.max(0, 0.62 * Math.sin(u * Math.PI * 0.95) + 0.45 * Math.pow(u, 3.2))));
  return [r, g, b];
}

function buildHaloProjectionMap(obj: CosmicObject, field: SyntheticFieldId): Map2DDescriptor {
  const size = 192;
  const values = new Float32Array(size * size);
  const seed = hashSeed(`${obj.id}:${field}`);
  const rng = (idx: number) => {
    const x = Math.sin(seed * 0.0001 + idx * 12.9898) * 43758.5453;
    return x - Math.floor(x);
  };

  const clumps: Array<{ cx: number; cy: number; sig: number; amp: number }> = [];
  for (let k = 0; k < 14; k++) {
    const angle = rng(k * 4 + 1) * Math.PI * 2;
    const rad = 0.08 + rng(k * 4 + 2) * 0.42;
    clumps.push({
      cx: Math.cos(angle) * rad,
      cy: Math.sin(angle) * rad,
      sig: 0.04 + rng(k * 4 + 3) * 0.11,
      amp: 0.35 + rng(k * 4 + 4) * 1.15,
    });
  }

  const phiFil = rng(99) * Math.PI;
  const cosF = Math.cos(phiFil);
  const sinF = Math.sin(phiFil);

  for (let iy = 0; iy < size; iy++) {
    const y = (iy / (size - 1)) * 2 - 1;
    for (let ix = 0; ix < size; ix++) {
      const x = (ix / (size - 1)) * 2 - 1;
      const r2 = x * x + y * y;
      const r = Math.sqrt(r2);

      // Core halo + filamentary inflows + satellite clumps
      const core = Math.exp(-r / 0.28) * 2.4 + Math.exp(-r2 / 0.55) * 0.8;
      const uRot = x * cosF + y * sinF;
      const vRot = -x * sinF + y * cosF;
      const filament = Math.exp(-(vRot * vRot) / (0.018 + 0.02 * Math.abs(uRot))) * Math.exp(-r2 / 0.9) * 0.55;

      let clumpSum = 0;
      for (let k = 0; k < clumps.length; k++) {
        const c = clumps[k];
        const dx = x - c.cx;
        const dy = y - c.cy;
        clumpSum += c.amp * Math.exp(-(dx * dx + dy * dy) / (2 * c.sig * c.sig));
      }

      let val: number;
      if (field === 'temperature') {
        val = 4.6 + 1.55 * Math.exp(-r2 / 0.42) + 0.45 * filament - 0.35 * Math.min(1.5, clumpSum);
      } else if (field === 'ovi_column') {
        const shell = Math.exp(-Math.pow((r - 0.34) / 0.22, 2)) * 1.35;
        val = 12.6 + shell + 0.7 * filament + 0.38 * clumpSum;
      } else if (field === 'hi_column') {
        val = 14.2 + 2.5 * core + 1.1 * filament + 1.25 * clumpSum;
      } else {
        val = 18.4 + 1.45 * core + 0.65 * filament + 0.7 * clumpSum;
      }
      values[iy * size + ix] = val;
    }
  }

  const meta = FIELD_META[field];
  return {
    width: size,
    height: size,
    values,
    yUp: true,
    unit: meta.unit,
    label: `${obj.name} | ${meta.label}`,
    halfExtentKpc: Math.max(10, obj.boxSize * 0.5),
    redshift: obj.redshift,
    raDeg: 185.0 + (seed % 40) * 0.15,
    decDeg: 12.0 + ((seed >> 8) % 30) * 0.12,
    diverging: meta.diverging,
  };
}

export class FitsWorkspace {
  readonly el: HTMLElement;
  private readonly opts: FitsWorkspaceOptions;
  private active = false;
  private field: SyntheticFieldId = 'gas_column';
  private loadedFits: ParsedSimpleFits2D | null = null;
  private loadedFitsPath: string | null = null;
  private currentMap: Map2DDescriptor | null = null;
  private inspector: Observatory2DInspector;
  private canvasEl!: HTMLCanvasElement;
  private titleEl!: HTMLElement;
  private metaEl!: HTMLElement;
  private fieldSelectEl!: HTMLSelectElement;
  private fileInputEl!: HTMLInputElement;
  private detachCanvas: (() => void) | null = null;
  private ro: ResizeObserver | null = null;
  private unsubStore: (() => void) | null = null;

  constructor(opts: FitsWorkspaceOptions = {}) {
    ensureFitsWorkspaceStyles();
    this.opts = opts;
    this.el = document.createElement('section');
    this.el.className = 'cgs-fits-workspace';
    this.el.setAttribute('aria-label', '2D FITS Workspace');
    this.el.dataset.workspacePanel = 'fits';

    this.inspector = new Observatory2DInspector({
      scopeId: 'ws-fits',
      initialStretch: 'zscale',
      enablePvSlit: false,
      isHostOpen: () => this.active,
      getActiveMap: () => this.currentMap,
      onRedraw: () => this.redrawCanvas(),
      onNotify: this.opts.onNotify,
    });

    this.render();
    this.refreshFromActiveObject();

    this.unsubStore = store.subscribe((_st, changed) => {
      if (changed.has('activeObject') && !this.loadedFits) {
        this.refreshFromActiveObject();
      } else if (this.active && (changed.has('theme') || changed.has('colorblindSafe'))) {
        this.redrawCanvas();
        this.inspector.redrawInspectorCanvases();
      }
    });
  }

  private render(): void {
    this.el.innerHTML = `
      <div class="cgs-fits-header">
        <div class="cgs-fits-title-group">
          <span class="cgs-fits-title" data-slot="fits-title">2D FITS Inspector</span>
          <span class="cgs-fits-meta" data-slot="fits-meta">192 x 192</span>
        </div>
        <div class="cgs-fits-actions">
          <select class="cgs-fits-select" data-slot="field-select" aria-label="2D projection field">
            <option value="gas_column">Gas Surface Density</option>
            <option value="hi_column">H I Column Density</option>
            <option value="ovi_column">O VI Column Density</option>
            <option value="temperature">Temperature</option>
          </select>
          <button type="button" class="cgs-fits-btn" data-action="open-fits-file">Open FITS / .reg</button>
          <button type="button" class="cgs-fits-btn" data-action="open-ifu-cube">IFU Cube</button>
          <input type="file" data-slot="fits-file-input" accept=".fits,.fit,.fts,.fits.gz,.reg" hidden />
        </div>
      </div>
      <div class="cgs-fits-body" data-slot="fits-body">
        <div class="cgs-fits-canvas-stage" data-slot="canvas-stage">
          <canvas class="cgs-fits-canvas" data-slot="fits-canvas"></canvas>
        </div>
      </div>
    `;

    this.titleEl = this.el.querySelector('[data-slot="fits-title"]')!;
    this.metaEl = this.el.querySelector('[data-slot="fits-meta"]')!;
    this.fieldSelectEl = this.el.querySelector('[data-slot="field-select"]')!;
    this.fileInputEl = this.el.querySelector('[data-slot="fits-file-input"]')!;
    this.canvasEl = this.el.querySelector('[data-slot="fits-canvas"]')!;
    const headerEl = this.el.querySelector('.cgs-fits-header')!;
    const bodyEl = this.el.querySelector('[data-slot="fits-body"]')!;

    headerEl.insertAdjacentElement('afterend', this.inspector.toolbarEl);
    bodyEl.appendChild(this.inspector.drawerEl);
    this.el.appendChild(this.inspector.ds9OverlayEl);

    this.detachCanvas = this.inspector.attachCanvas(this.canvasEl, (w, h) => this.computeMapRect(w, h));

    this.fieldSelectEl.addEventListener('change', () => {
      uisfx.play('select');
      this.loadedFits = null;
      this.loadedFitsPath = null;
      this.opts.onFitsChange?.(null);
      this.field = this.fieldSelectEl.value as SyntheticFieldId;
      this.refreshFromActiveObject();
    });

    this.el.querySelector('[data-action="open-fits-file"]')?.addEventListener('click', () => {
      uisfx.play('click');
      this.fileInputEl.click();
    });

    this.el.querySelector('[data-action="open-ifu-cube"]')?.addEventListener('click', () => {
      uisfx.play('popover-open');
      this.opts.onOpenIfuViewer?.();
    });

    this.fileInputEl.addEventListener('change', () => {
      const file = this.fileInputEl.files?.[0];
      this.fileInputEl.value = '';
      if (!file) return;
      if (file.name.toLowerCase().endsWith('.reg')) {
        void this.loadDs9RegionsFile(file);
      } else {
        void this.loadFitsFile(file);
      }
    });

    if (typeof ResizeObserver !== 'undefined') {
      this.ro = new ResizeObserver(() => {
        if (this.active) {
          this.redrawCanvas();
        }
      });
      this.ro.observe(this.canvasEl);
    }
  }

  setActive(next: boolean): void {
    if (this.active === next) return;
    this.active = next;
    this.el.classList.toggle('active', next);
    if (next) {
      requestAnimationFrame(() => {
        this.redrawCanvas();
        this.inspector.redrawInspectorCanvases();
      });
    }
  }

  isActive(): boolean {
    return this.active;
  }

  getActiveFitsPath(): string | null {
    return this.loadedFitsPath;
  }

  async loadFitsFile(file: File): Promise<boolean> {
    try {
      if (file.size > MAX_DROPPED_FITS_BYTES) {
        const limitMb = Math.round(MAX_DROPPED_FITS_BYTES / (1024 * 1024));
        this.opts.onNotify?.(
          'FITS file too large for quick 2D loader',
          `${file.name} exceeds ${limitMb} MB — open in IFU Cube for streaming`,
        );
        return false;
      }
      let buf = await file.arrayBuffer();
      if (isGzippedFitsFilename(file.name) || isGzipBuffer(buf)) {
        const decompressed = await decompressGzipBuffer(buf, MAX_DROPPED_FITS_BYTES);
        if (!decompressed) {
          this.opts.onNotify?.(
            'Unable to decompress FITS file',
            `${file.name} exceeds size limit or uses unsupported compression`,
          );
          return false;
        }
        buf = decompressed;
      }
      const parsed = parseSimpleFits2D(buf, file.name);
      if (!parsed) {
        this.opts.onNotify?.(
          'FITS file routed to 2D Workspace',
          `${file.name} (multi-extension or unsupported FITS can be opened in IFU Cube)`,
        );
        return false;
      }
      this.loadedFits = parsed;
      this.loadedFitsPath = file.name;
      this.opts.onFitsChange?.(this.loadedFitsPath);
      this.currentMap = {
        width: parsed.width,
        height: parsed.height,
        values: parsed.values,
        yUp: true,
        unit: parsed.bunit,
        label: parsed.objectName,
        halfExtentKpc: Math.max(10, parsed.width * 0.25),
        redshift: store.get().activeObject.redshift,
        raDeg: parsed.raDeg,
        decDeg: parsed.decDeg,
      };
      this.updateHeaderMeta();
      this.inspector.onMapDataUpdated();
      this.redrawCanvas();
      this.opts.onNotify?.('Loaded 2D FITS Image', `${parsed.objectName} (${parsed.width} x ${parsed.height})`);
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.opts.onNotify?.('Failed to read FITS file', msg);
      return false;
    }
  }

  async loadDs9RegionsFile(file: File): Promise<boolean> {
    try {
      if (file.size > MAX_DROPPED_TEXT_BYTES) {
        const limitMb = Math.round(MAX_DROPPED_TEXT_BYTES / (1024 * 1024));
        this.opts.onNotify?.('DS9 region file too large', `${file.name} exceeds ${limitMb} MB limit`);
        return false;
      }
      const text = await file.text();
      const textarea = this.inspector.ds9OverlayEl.querySelector<HTMLTextAreaElement>('textarea');
      if (textarea) {
        textarea.value = text;
        const importBtn = this.inspector.ds9OverlayEl.querySelector<HTMLButtonElement>('[data-action="import-ds9"]');
        importBtn?.click();
      }
      this.opts.onNotify?.('Imported DS9 Regions', file.name);
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.opts.onNotify?.('Failed to read DS9 region file', msg);
      return false;
    }
  }

  private refreshFromActiveObject(): void {
    const obj = store.get().activeObject;
    this.currentMap = buildHaloProjectionMap(obj, this.field);
    this.updateHeaderMeta();
    this.inspector.onMapDataUpdated();
    if (this.active) {
      this.redrawCanvas();
    }
  }

  private updateHeaderMeta(): void {
    if (!this.currentMap) return;
    this.titleEl.innerHTML = escapeHtml(this.currentMap.label);
    const metaParts = [
      `${this.currentMap.width} x ${this.currentMap.height}`,
      this.currentMap.unit,
    ];
    if (this.currentMap.raDeg !== undefined && this.currentMap.decDeg !== undefined) {
      metaParts.push(`RA ${this.currentMap.raDeg.toFixed(2)} deg Dec ${this.currentMap.decDeg.toFixed(2)} deg`);
    }
    this.metaEl.textContent = metaParts.join(' | ');
  }

  private computeMapRect(w: number, h: number): { x: number; y: number; w: number; h: number } {
    const pad = 20;
    const availW = Math.max(32, w - pad * 2);
    const availH = Math.max(32, h - pad * 2);
    const aspect = this.currentMap ? this.currentMap.width / Math.max(1, this.currentMap.height) : 1;
    let rw = availW;
    let rh = rw / aspect;
    if (rh > availH) {
      rh = availH;
      rw = rh * aspect;
    }
    return {
      x: Math.floor((w - rw) * 0.5),
      y: Math.floor((h - rh) * 0.5),
      w: Math.max(16, Math.floor(rw)),
      h: Math.max(16, Math.floor(rh)),
    };
  }

  redrawCanvas(): void {
    const desc = this.currentMap;
    if (!desc) return;
    const rect = this.canvasEl.getBoundingClientRect();
    const cssW = Math.max(200, Math.floor(rect.width));
    const cssH = Math.max(180, Math.floor(rect.height));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (this.canvasEl.width !== Math.round(cssW * dpr) || this.canvasEl.height !== Math.round(cssH * dpr)) {
      this.canvasEl.width = Math.round(cssW * dpr);
      this.canvasEl.height = Math.round(cssH * dpr);
    }

    const ctx = this.canvasEl.getContext('2d');
    if (!ctx) return;
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.fillStyle = store.get().theme === 'light' ? '#0d1522' : '#060911';
    ctx.fillRect(0, 0, cssW, cssH);

    const mapRect = this.computeMapRect(cssW, cssH);
    const { width, height, values } = desc;

    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < values.length; i++) {
      const v = values[i];
      if (v === null || !Number.isFinite(v)) continue;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi <= lo) {
      lo = 0;
      hi = 1;
    }

    const sctx = prepareStretchContext(
      values,
      lo,
      hi,
      this.inspector.getStretch(),
      Boolean(desc.diverging),
      false,
      this.inspector.getContrast(),
      this.inspector.getBias(),
    );

    const offscreen = document.createElement('canvas');
    offscreen.width = width;
    offscreen.height = height;
    const octx = offscreen.getContext('2d');
    if (octx) {
      const img = octx.createImageData(width, height);
      const data = img.data;
      const cvd = store.get().colorblindSafe;
      for (let iy = 0; iy < height; iy++) {
        const srcRow = desc.yUp ? height - 1 - iy : iy;
        for (let ix = 0; ix < width; ix++) {
          const val = values[srcRow * width + ix];
          const pxIdx = (iy * width + ix) * 4;
          if (val === null || !Number.isFinite(val)) {
            data[pxIdx] = 12;
            data[pxIdx + 1] = 16;
            data[pxIdx + 2] = 24;
            data[pxIdx + 3] = 255;
          } else {
            const u = evalStretchValue(sctx, val);
            const [r, g, b] = infernoRgb(u, cvd);
            data[pxIdx] = r;
            data[pxIdx + 1] = g;
            data[pxIdx + 2] = b;
            data[pxIdx + 3] = 255;
          }
        }
      }
      octx.putImageData(img, 0, 0);
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(offscreen, mapRect.x, mapRect.y, mapRect.w, mapRect.h);
    }

    ctx.strokeStyle = 'rgba(255,255,255,0.18)';
    ctx.lineWidth = 1;
    ctx.strokeRect(mapRect.x + 0.5, mapRect.y + 0.5, mapRect.w - 1, mapRect.h - 1);

    this.inspector.drawMapOverlays(ctx, mapRect, desc);
    ctx.restore();
  }

  destroy(): void {
    this.detachCanvas?.();
    this.ro?.disconnect();
    this.unsubStore?.();
    this.inspector.destroy();
  }
}
