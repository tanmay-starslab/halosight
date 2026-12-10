import { API_BASE } from '../api/client';
import { IONS_16 } from '../data/catalog';
import { lut } from '../engine/colormaps';
import {
  DEFAULT_MAP_STATE,
  buildMapFields,
  buildMapRequest,
  depositionApplies,
  ionSourceTag,
  lutOffset,
  mapErrorText,
  weightApplies,
  type MapDepositionUi,
  type MapMethodUi,
  type MapRenderBody,
  type MapUiState,
  type MapViewUi,
  type MapWeightUi,
} from '../lib/mapRequest';
import { formatSciUnicode } from '../utils/mathFormat';
import { iconSvg } from './IconSprite';
import { BINARY_ACCEPT, readPayload } from '../api/binaryPayload';

/** Subset of the `FieldMap` JSON returned by `POST /api/maps/render`. */
interface FieldMapResponse {
  snapshot_name: string;
  field: string;
  unit: string;
  log: boolean;
  width: number;
  height: number;
  half_extent_kpc: number;
  p5: number;
  p99: number;
  values: ArrayLike<number | null>;
  /** CLOUDY grid used for ion fields, e.g. `c23-fg20`. */
  model?: string;
  /** `snapshot_x_HI` when H I comes from the snapshot's own neutral fraction. */
  hi_source?: string;
}

export interface MapPanelUpdate {
  objectId: string;
  /** Object scale (ISM/CGM/ICM/IGM), used to pick the demo snapshot. */
  scale: string;
  lastSource: string;
  theme: string;
  /** Selected CLOUDY grid (`c17-fg11` or `c23-fg20`) for ion fields. */
  model: string;
}

const FIELDS = buildMapFields(IONS_16.map((t) => t.ion));
const CB_W = 72;

const SUPERSCRIPT_MAP: Record<string, string> = {
  '-': '⁻',
  '+': '⁺',
  '0': '⁰',
  '1': '¹',
  '2': '²',
  '3': '³',
  '4': '⁴',
  '5': '⁵',
  '6': '⁶',
  '7': '⁷',
  '8': '⁸',
  '9': '⁹',
};

function formatCanvasUnit(unit: string): string {
  return unit
    .replace(/\blog10\b/g, 'log₁₀')
    .replace(/\^([+-]?\d+)/g, (_, exp: string) =>
      exp
        .split('')
        .map((ch) => SUPERSCRIPT_MAP[ch] ?? ch)
        .join(''),
    );
}

const opts = (items: Array<[string, string]>, sel: string): string =>
  items
    .map(([v, l]) => `<option value="${v}"${v === sel ? ' selected' : ''}>${l}</option>`)
    .join('');

let stylesMounted = false;
function ensureStyles(): void {
  if (stylesMounted) return;
  stylesMounted = true;
  const style = document.createElement('style');
  style.textContent = `
    .map-panel-root { display: flex; flex-direction: column; flex: 1; min-width: 0; min-height: 0; }
    .map-panel-bar {
      display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px;
      padding: 5px 8px; border-bottom: 1px solid var(--border-hairline); background: var(--bg-chrome);
    }
    .map-panel-bar .analysis-field { display: inline-flex; align-items: center; gap: 4px; }
    .map-panel-width { font-size: 10.5px; color: var(--text-muted); font-variant-numeric: tabular-nums; min-width: 40px; }
    .map-panel-spacer { flex: 1 1 auto; }
    .map-panel-body { position: relative; flex: 1; min-height: 0; }
    .map-panel-canvas { display: block; width: 100%; height: 100%; }
    .map-panel-root.is-loading .map-panel-canvas { opacity: 0.55; transition: opacity 0.15s; }
  
    @media (prefers-reduced-motion: reduce) {
      .map-panel-root.is-loading .map-panel-canvas {
        animation: none !important;
        transition: none !important;
      }
    }
`;
  document.head.appendChild(style);
}

export class MapPanel {
  readonly el: HTMLElement;
  private state: MapUiState = { ...DEFAULT_MAP_STATE };
  private isVisible = false;
  private last: MapPanelUpdate | null = null;
  private fetchKey = '';
  private data: FieldMapResponse | null = null;
  private error: string | null = null;
  private abort: AbortController | null = null;
  private fitsDownloadAbort: AbortController | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private resizeRafId: number | null = null;
  private errorFlashTimer: number | null = null;
  private destroyed = false;
  private image: HTMLCanvasElement | null = null;
  private canvas!: HTMLCanvasElement;
  private ctx!: CanvasRenderingContext2D;
  private weightSel!: HTMLSelectElement;
  private depositionSel!: HTMLSelectElement;
  private widthVal!: HTMLElement;

  constructor() {
    ensureStyles();
    this.el = document.createElement('div');
    this.el.className = 'map-panel-root';
    this.render();
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.isVisible && this.resize());
      this.resizeObserver.observe(this.canvas);
    }
  }

  private render(): void {
    const s = this.state;
    this.el.innerHTML = `
      <div class="map-panel-bar">
        <label class="analysis-field" data-tooltip="Field">
          <select class="analysis-select mono" data-map="field" aria-label="Map field">${opts(
            FIELDS.map((f) => [f.value, f.label]),
            s.field,
          )}</select>
        </label>
        <label class="analysis-field" data-tooltip="Method">
          <select class="analysis-select" data-map="method" aria-label="Map method">${opts(
            [
              ['proj', 'Proj'],
              ['slice', 'Slice'],
              ['maxip', 'Max'],
              ['minip', 'Min'],
            ],
            s.method,
          )}</select>
        </label>
        <label class="analysis-field" data-tooltip="Weight">
          <select class="analysis-select" data-map="weight" aria-label="Map weight">${opts(
            [
              ['mass', 'Mass'],
              ['volume', 'Volume'],
              ['none', 'None'],
            ],
            s.weight,
          )}</select>
        </label>
        <label class="analysis-field" data-tooltip="View">
          <select class="analysis-select" data-map="view" aria-label="Map view">${opts(
            [
              ['face', 'Face'],
              ['edge', 'Edge'],
              ['xy', 'xy'],
              ['xz', 'xz'],
              ['yz', 'yz'],
            ],
            s.view,
          )}</select>
        </label>
        <label class="analysis-field" data-tooltip="Kernel deposition">
          <select class="analysis-select" data-map="deposition" aria-label="Kernel deposition">${opts(
            [
              ['fast', 'Fast'],
              ['exact_cubic', 'Exact M4'],
              ['exact_wendland', 'Exact C2'],
            ],
            s.deposition,
          )}</select>
        </label>
        <label class="analysis-field" data-tooltip="Width in virial radii">
          <input type="range" class="studio-range" data-map="width" aria-label="Map width in virial radii"
            min="0.25" max="4" step="0.25" value="${s.widthRvir}" style="width:72px;" />
          <span class="map-panel-width mono" data-map="width-val"></span>
        </label>
        <span class="map-panel-spacer"></span>
        <button type="button" class="analysis-chip" aria-label="About maps"
          data-tip-title="Field maps"
          data-tip="Densities project to columns, other fields to weighted means. Slice keeps a layer 10% of the width thick, counting cells that straddle its edges in full; Max and Min keep the extreme value along the line of sight. Width is in virial radii."
        >${iconSvg('help', 12)}</button>
        <button type="button" class="analysis-chip" data-map="fits" aria-label="Download FITS"
          data-tip-title="Download FITS" data-tip="Current map as a 2D FITS image with kpc offset axes."
        >${iconSvg('download', 12)}<span>FITS</span></button>
      </div>
      <div class="map-panel-body">
        <canvas class="map-panel-canvas" role="img" aria-label="Projected field map"></canvas>
      </div>
    `;
    this.canvas = this.el.querySelector('canvas')!;
    this.ctx = this.canvas.getContext('2d')!;
    this.weightSel = this.el.querySelector('[data-map="weight"]')!;
    this.depositionSel = this.el.querySelector('[data-map="deposition"]')!;
    this.widthVal = this.el.querySelector('[data-map="width-val"]')!;
    this.syncControls();

    const bindSelect = (key: 'field' | 'method' | 'weight' | 'view' | 'deposition') => {
      const sel = this.el.querySelector<HTMLSelectElement>(`[data-map="${key}"]`)!;
      sel.addEventListener('change', () => {
        if (key === 'field') this.state.field = sel.value;
        if (key === 'method') this.state.method = sel.value as MapMethodUi;
        if (key === 'weight') this.state.weight = sel.value as MapWeightUi;
        if (key === 'view') this.state.view = sel.value as MapViewUi;
        if (key === 'deposition') this.state.deposition = sel.value as MapDepositionUi;
        this.syncControls();
        this.refresh();
      });
    };
    (['field', 'method', 'weight', 'view', 'deposition'] as const).forEach(bindSelect);
    const width = this.el.querySelector<HTMLInputElement>('[data-map="width"]')!;
    width.addEventListener('input', () => {
      this.state.widthRvir = Number(width.value);
      this.syncControls();
    });
    width.addEventListener('change', () => this.refresh());
    this.el
      .querySelector<HTMLButtonElement>('[data-map="fits"]')!
      .addEventListener('click', () => void this.downloadFits());
  }

  private body(): MapRenderBody {
    return { ...buildMapRequest(this.state, FIELDS, this.last?.scale), model: this.last?.model };
  }

  private syncControls(): void {
    const body = this.body();
    this.weightSel.disabled = !weightApplies(body);
    this.depositionSel.disabled = !depositionApplies(body);
    this.widthVal.innerHTML = `${this.state.widthRvir.toFixed(2)} R<sub>vir</sub>`;
  }

  setVisible(visible: boolean): void {
    this.isVisible = visible;
    if (!visible || this.destroyed) return;
    this.refresh();
    if (this.resizeRafId !== null) {
      cancelAnimationFrame(this.resizeRafId);
      this.resizeRafId = null;
    }
    this.resizeRafId = requestAnimationFrame(() => {
      this.resizeRafId = null;
      if (this.destroyed) return;
      this.resize();
    });
  }

  update(u: MapPanelUpdate): void {
    const themeChanged = this.last?.theme !== u.theme;
    this.last = u;
    if (!this.isVisible) return;
    this.refresh();
    if (themeChanged) this.draw();
  }

  private refresh(): void {
    if (!this.isVisible) return;
    const body = this.body();
    const key = JSON.stringify([body, this.last?.objectId, this.last?.lastSource]);
    if (key === this.fetchKey) return;
    this.fetchKey = key;
    this.abort?.abort();
    const ctrl = new AbortController();
    this.abort = ctrl;
    this.el.classList.add('is-loading');
    fetch(`${API_BASE}/api/maps/render`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: BINARY_ACCEPT },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    })
      .then(async (res) => {
        const json = await readPayload<FieldMapResponse & { error?: string }>(res);
        if (!res.ok) throw new Error(json?.error ?? `HTTP ${res.status}`);
        return json as FieldMapResponse;
      })
      .then((map) => {
        if (ctrl.signal.aborted) return;
        this.data = map;
        this.error = null;
        this.image = this.rasterize(map);
      })
      .catch((err: unknown) => {
        if (ctrl.signal.aborted) return;
        this.error = mapErrorText(err);
        this.fetchKey = '';
      })
      .finally(() => {
        if (ctrl.signal.aborted) return;
        this.el.classList.remove('is-loading');
        this.draw();
      });
  }

  private signed(): boolean {
    return FIELDS.find((f) => f.value === this.state.field)?.signed === true;
  }

  private range(map: FieldMapResponse): [number, number] {
    const p5Ok = typeof map.p5 === 'number' && Number.isFinite(map.p5);
    const p99Ok = typeof map.p99 === 'number' && Number.isFinite(map.p99);
    if (this.signed()) {
      if (!p5Ok && !p99Ok) return [-1, 1];
      const a5 = p5Ok ? Math.abs(map.p5) : 0;
      const a99 = p99Ok ? Math.abs(map.p99) : 0;
      const m = Math.max(a5, a99, 1e-6);
      return [-m, m];
    }
    if (!p5Ok && !p99Ok) return [0, 1];
    if (!p5Ok) return [map.p99 - 1, map.p99];
    if (!p99Ok) return [map.p5, map.p5 + 1];
    return map.p99 > map.p5 ? [map.p5, map.p99] : [map.p5 - 1, map.p5 + 1];
  }

  private rasterize(map: FieldMapResponse): HTMLCanvasElement | null {
    const { width: w, height: h } = map;
    if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
      return null;
    }
    const off = document.createElement('canvas');
    off.width = w;
    off.height = h;
    const octx = off.getContext('2d')!;
    const img = octx.createImageData(w, h);
    const table = lut(this.signed() ? 'coolwarm' : 'inferno');
    const [lo, hi] = this.range(map);
    for (let y = 0; y < h; y++) {
      // map row 0 is the bottom edge (-half along the up axis)
      const dst = (h - 1 - y) * w;
      for (let x = 0; x < w; x++) {
        const v = map.values[y * w + x];
        if (v == null || !Number.isFinite(v)) continue;
        const idx = lutOffset(v, lo, hi);
        const o = (dst + x) * 4;
        img.data[o] = table[idx];
        img.data[o + 1] = table[idx + 1];
        img.data[o + 2] = table[idx + 2];
        img.data[o + 3] = 255;
      }
    }
    octx.putImageData(img, 0, 0);
    return off;
  }

  resize(): void {
    if (!this.isVisible) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (w > 0 && h > 0) {
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    this.draw();
  }

  private draw(): void {
    if (!this.isVisible) return;
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (w <= 0 || h <= 0) return;
    this.drawToContext(this.ctx, w, h, undefined, false);
  }

  private drawToContext(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    themeOverride?: 'light' | 'dark',
    fillBackground = false,
  ): void {
    const domIsLight =
      typeof document !== 'undefined' &&
      document.documentElement.getAttribute('data-theme') === 'light';
    const isLight =
      themeOverride !== undefined
        ? themeOverride === 'light'
        : this.last?.theme === 'light' || domIsLight;
    const useCssVars = themeOverride === undefined || isLight === domIsLight;
    const css = useCssVars ? getComputedStyle(this.el) : null;
    const bg = isLight ? '#ffffff' : '#090a0e';
    const text =
      (css ? css.getPropertyValue('--text-muted').trim() : '') ||
      (isLight ? '#334155' : '#9aa4b2');
    const border =
      (css ? css.getPropertyValue('--border-hairline').trim() : '') ||
      (isLight ? 'rgba(15, 23, 42, 0.24)' : '#444');

    ctx.save();
    ctx.clearRect(0, 0, w, h);
    if (fillBackground) {
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, w, h);
    }
    ctx.font = '11px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = text;
    if (this.error || !this.data || !this.image) {
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(this.error ?? 'Rendering map', w / 2, h / 2);
      ctx.restore();
      return;
    }
    const pad = 10;
    const side = Math.max(40, Math.floor(Math.min(w - CB_W - 2 * pad, h - 2 * pad - 14)));
    const x0 = Math.max(pad, Math.floor((w - CB_W - side) / 2));
    const y0 = Math.max(pad, Math.floor((h - side - 14) / 2));
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(this.image, x0, y0, side, side);
    ctx.strokeStyle = border;
    ctx.strokeRect(x0 + 0.5, y0 + 0.5, side - 1, side - 1);

    // physical width label under the image
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    const extentLabel =
      typeof this.data.half_extent_kpc === 'number' && Number.isFinite(this.data.half_extent_kpc)
        ? `${Math.round(2 * this.data.half_extent_kpc)} kpc`
        : '— kpc';
    ctx.fillText(extentLabel, x0, y0 + side + 3);
    ctx.textAlign = 'right';
    ctx.fillText(
      [this.data.snapshot_name, ionSourceTag(this.data)].filter(Boolean).join('  '),
      x0 + side,
      y0 + side + 3,
    );

    // colorbar
    const cbX = x0 + side + 12;
    const cbW = 10;
    const table = lut(this.signed() ? 'coolwarm' : 'inferno');
    for (let i = 0; i < side; i++) {
      const idx = lutOffset(1 - i / Math.max(1, side - 1), 0, 1);
      ctx.fillStyle = `rgb(${table[idx]},${table[idx + 1]},${table[idx + 2]})`;
      ctx.fillRect(cbX, y0 + i, cbW, 1);
    }
    ctx.strokeStyle = border;
    ctx.strokeRect(cbX + 0.5, y0 + 0.5, cbW - 1, side - 1);
    const [lo, hi] = this.range(this.data);
    const fmt = (v: number): string => {
      if (typeof v !== 'number' || !Number.isFinite(v)) return '—';
      return Math.abs(v) >= 1e4 || (Math.abs(v) < 1e-2 && v !== 0)
        ? formatSciUnicode(v, 1)
        : v.toFixed(Math.abs(v) >= 100 ? 0 : 1);
    };
    ctx.fillStyle = text;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(fmt(hi), cbX + cbW + 6, y0);
    ctx.textBaseline = 'bottom';
    ctx.fillText(fmt(lo), cbX + cbW + 6, y0 + side);
    ctx.save();
    ctx.translate(cbX + cbW + 22, y0 + side / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(formatCanvasUnit(this.data.unit), 0, 0);
    ctx.restore();
    ctx.restore();
  }

  /** Render the 2D map directly into a HiDPI export canvas with an opaque theme background. */
  renderExportToCanvas(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    themeOverride?: 'light' | 'dark',
  ): void {
    if (w <= 0 || h <= 0) return;
    this.drawToContext(ctx, w, h, themeOverride, true);
  }

  destroy(): void {
    this.destroyed = true;
    if (this.resizeRafId !== null) {
      cancelAnimationFrame(this.resizeRafId);
      this.resizeRafId = null;
    }
    if (this.errorFlashTimer !== null) {
      window.clearTimeout(this.errorFlashTimer);
      this.errorFlashTimer = null;
    }
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.abort?.abort();
    this.abort = null;
    this.fitsDownloadAbort?.abort();
    this.fitsDownloadAbort = null;
  }

  private async downloadFits(): Promise<void> {
    if (this.destroyed) return;
    this.fitsDownloadAbort?.abort();
    const ctrl = new AbortController();
    this.fitsDownloadAbort = ctrl;
    try {
      const res = await fetch(`${API_BASE}/api/maps/fits`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(this.body()),
        signal: ctrl.signal,
      });
      if (this.destroyed || ctrl.signal.aborted) return;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      if (this.destroyed || ctrl.signal.aborted) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `halosight_map_${this.state.field}_${this.state.method}.fits`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 4000);
    } catch (err) {
      if (this.destroyed || ctrl.signal.aborted) return;
      // a failed download only flashes its error; the map stays usable
      const msg = mapErrorText(err);
      this.error = msg;
      this.draw();
      if (this.errorFlashTimer !== null) {
        window.clearTimeout(this.errorFlashTimer);
      }
      this.errorFlashTimer = window.setTimeout(() => {
        this.errorFlashTimer = null;
        if (this.destroyed) return;
        if (this.error === msg && this.data) {
          this.error = null;
          this.draw();
        }
      }, 4000);
    } finally {
      if (this.fitsDownloadAbort === ctrl) {
        this.fitsDownloadAbort = null;
      }
    }
  }
}
