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
import { escapeHtml, formatSciUnicode } from '../utils/mathFormat';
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
  scale: string;
  /** Where the object's gas is: hosted cells, the file open on the server, or a demo the user opened. */
  gas: 'hosted' | 'file' | 'demo';
  lastSource: string;
  theme: string;
  /** Selected CLOUDY grid (`c17-fg11` or `c23-fg20`) for ion fields. */
  model: string;
}

const FIELDS = buildMapFields(IONS_16.map((t) => t.ion));
const CB_W = 72;
const MAX_RASTER_DIM = 4096;
const MAX_RASTER_PIXELS = 4_194_304;
const STYLE_ID = 'cgs-map-panel-styles';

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
  if (typeof unit !== 'string') return '';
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
    .map(([v, l]) => `<option value="${escapeHtml(v)}"${v === sel ? ' selected' : ''}>${escapeHtml(l)}</option>`)
    .join('');

function ensureStyles(): void {
  if (typeof document === 'undefined' || !document.head || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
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
  private fetchGen = 0;
  private fitsDownloadGen = 0;
  private data: FieldMapResponse | null = null;
  private error: string | null = null;
  private abort: AbortController | null = null;
  private fitsDownloadAbort: AbortController | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private resizeRafId: number | null = null;
  private errorFlashTimer: number | null = null;
  private revokeTimers = new Map<number, string>();
  private cleanupFns: Array<() => void> = [];
  private destroyed = false;
  private image: HTMLCanvasElement | null = null;
  private canvas!: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D | null = null;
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
    this.ctx = this.canvas.getContext('2d');
    this.weightSel = this.el.querySelector('[data-map="weight"]')!;
    this.depositionSel = this.el.querySelector('[data-map="deposition"]')!;
    this.widthVal = this.el.querySelector('[data-map="width-val"]')!;
    this.syncControls();

    const listen = (target: EventTarget, type: string, handler: EventListener): void => {
      target.addEventListener(type, handler);
      this.cleanupFns.push(() => target.removeEventListener(type, handler));
    };

    const bindSelect = (key: 'field' | 'method' | 'weight' | 'view' | 'deposition') => {
      const sel = this.el.querySelector<HTMLSelectElement>(`[data-map="${key}"]`)!;
      listen(sel, 'change', () => {
        if (this.destroyed) return;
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
    listen(width, 'input', () => {
      if (this.destroyed) return;
      const parsed = Number(width.value);
      if (!Number.isFinite(parsed) || parsed <= 0) return;
      this.state.widthRvir = parsed;
      this.syncControls();
    });
    listen(width, 'change', () => {
      if (this.destroyed) return;
      this.refresh();
    });
    const fitsBtn = this.el.querySelector<HTMLButtonElement>('[data-map="fits"]')!;
    listen(fitsBtn, 'click', () => {
      if (this.destroyed) return;
      void this.downloadFits();
    });
  }

  private body(): MapRenderBody {
    return {
      ...buildMapRequest(this.state, FIELDS, this.last?.scale),
      model: this.last?.model,
      // Without a source the server maps the open file, or its demo halo when none is open.
      ...(this.last?.gas === 'hosted' ? { source: 'hosted_cells', object_id: this.last.objectId } : {}),
    };
  }

  private syncControls(): void {
    const body = this.body();
    this.weightSel.disabled = !weightApplies(body);
    this.depositionSel.disabled = !depositionApplies(body);
    const safeWidth =
      Number.isFinite(this.state.widthRvir) && this.state.widthRvir > 0
        ? this.state.widthRvir
        : DEFAULT_MAP_STATE.widthRvir;
    this.state.widthRvir = safeWidth;
    const sub = document.createElement('sub');
    sub.textContent = 'vir';
    this.widthVal.replaceChildren(`${safeWidth.toFixed(2)} R`, sub);
  }

  setVisible(visible: boolean): void {
    if (this.destroyed) return;
    const next = Boolean(visible);
    this.isVisible = next;
    if (!next) {
      if (this.resizeRafId !== null) {
        if (typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(this.resizeRafId);
        }
        this.resizeRafId = null;
      }
      if (this.abort) {
        this.fetchGen += 1;
        this.abort.abort();
        this.abort = null;
        this.fetchKey = '';
        this.el.classList.remove('is-loading');
      }
      return;
    }
    this.refresh();
    if (this.resizeRafId !== null) {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this.resizeRafId);
      }
      this.resizeRafId = null;
    }
    if (typeof requestAnimationFrame === 'function') {
      this.resizeRafId = requestAnimationFrame(() => {
        this.resizeRafId = null;
        if (this.destroyed || !this.isVisible) return;
        this.resize();
      });
    } else {
      this.resize();
    }
  }

  update(u: MapPanelUpdate): void {
    if (this.destroyed || !u || typeof u !== 'object') return;
    const themeChanged = this.last?.theme !== u.theme;
    if (this.last && this.last.objectId !== u.objectId) this.clearMap();
    this.last = u;
    if (!this.isVisible) return;
    this.refresh();
    if (themeChanged) this.draw();
  }

  private clearMap(): void {
    this.data = null;
    this.image = null;
    this.error = null;
    if (this.isVisible) this.draw();
  }

  private clearErrorFlashTimer(): void {
    if (this.errorFlashTimer !== null) {
      window.clearTimeout(this.errorFlashTimer);
      this.errorFlashTimer = null;
    }
  }

  private refresh(): void {
    if (this.destroyed || !this.isVisible || !this.last) return;
    const body = this.body();
    const key = JSON.stringify([body, this.last?.objectId, this.last?.lastSource]);
    if (key === this.fetchKey) return;
    this.fetchKey = key;
    this.clearErrorFlashTimer();
    const gen = (this.fetchGen += 1);
    this.abort?.abort();
    const ctrl = new AbortController();
    this.abort = ctrl;
    const isStale = (): boolean =>
      this.destroyed || ctrl.signal.aborted || gen !== this.fetchGen || this.abort !== ctrl;
    this.el.classList.add('is-loading');
    let req: Promise<Response>;
    try {
      req = fetch(`${API_BASE}/api/maps/render`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: BINARY_ACCEPT },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
    } catch (err) {
      if (!isStale()) {
        this.error = mapErrorText(err);
        this.fetchKey = '';
        this.abort = null;
        this.el.classList.remove('is-loading');
        this.draw();
      }
      return;
    }
    req
      .then(async (res) => {
        if (isStale()) return null;
        if (!res || typeof res !== 'object') throw new Error('Empty map response');
        if (res.status === 409) throw new Error('Gas cells not downloaded yet. Open 2D Maps to get them');
        if (!res.ok) {
          let serverMsg: string | undefined;
          try {
            const errJson = await readPayload<{ error?: unknown }>(res);
            if (typeof errJson?.error === 'string' && errJson.error.trim()) {
              serverMsg = errJson.error.trim();
            }
          } catch {
            // non-JSON HTTP error body falls through to HTTP status
          }
          throw new Error(serverMsg ?? `HTTP ${res.status}`);
        }
        const json = await readPayload<FieldMapResponse>(res);
        if (isStale()) return null;
        return json;
      })
      .then((map) => {
        if (isStale()) return;
        if (!map || typeof map !== 'object') {
          this.data = null;
          this.image = null;
          this.error = 'Empty map';
          return;
        }
        if (this.last?.gas !== 'demo' && /^demo-/.test(map.snapshot_name ?? '')) {
          throw new Error('The server no longer holds this file. Open it again');
        }
        const image = this.rasterize(map);
        if (!image) {
          this.data = null;
          this.image = null;
          this.error = 'Empty map';
          return;
        }
        this.data = map;
        this.error = null;
        this.image = image;
      })
      .catch((err: unknown) => {
        if (isStale()) return;
        this.data = null;
        this.image = null;
        this.error = mapErrorText(err);
        this.fetchKey = '';
      })
      .finally(() => {
        if (isStale()) return;
        this.abort = null;
        this.el.classList.remove('is-loading');
        this.draw();
      });
  }

  private signed(): boolean {
    return FIELDS.find((f) => f.value === this.state.field)?.signed === true;
  }

  private widenDegenerateRange(value: number): [number, number] {
    if (!Number.isFinite(value)) return [0, 1];
    const loUnit = value - 1;
    const hiUnit = value + 1;
    if (Number.isFinite(loUnit) && Number.isFinite(hiUnit) && hiUnit > loUnit) {
      return [loUnit, hiUnit];
    }
    const scaled = Math.abs(value) * 1e-3;
    const loScaled = value - scaled;
    const hiScaled = value + scaled;
    if (Number.isFinite(loScaled) && Number.isFinite(hiScaled) && hiScaled > loScaled) {
      return [loScaled, hiScaled];
    }
    if (value > 0) return [value * 0.999, value];
    if (value < 0) return [value, value * 0.999];
    return [0, 1];
  }

  private range(map: FieldMapResponse): [number, number] {
    if (!map || typeof map !== 'object') return this.signed() ? [-1, 1] : [0, 1];
    const p5Ok = typeof map.p5 === 'number' && Number.isFinite(map.p5);
    const p99Ok = typeof map.p99 === 'number' && Number.isFinite(map.p99);
    if (this.signed()) {
      if (!p5Ok && !p99Ok) return [-1, 1];
      const a5 = p5Ok ? Math.abs(map.p5) : 0;
      const a99 = p99Ok ? Math.abs(map.p99) : 0;
      const m = Math.max(a5, a99, 1e-6);
      return Number.isFinite(m) && m > 0 ? [-m, m] : [-1, 1];
    }
    if (!p5Ok && !p99Ok) return [0, 1];
    if (!p5Ok) {
      const lo = map.p99 - 1;
      return Number.isFinite(lo) && map.p99 > lo ? [lo, map.p99] : this.widenDegenerateRange(map.p99);
    }
    if (!p99Ok) {
      const hi = map.p5 + 1;
      return Number.isFinite(hi) && hi > map.p5 ? [map.p5, hi] : this.widenDegenerateRange(map.p5);
    }
    return map.p99 > map.p5 ? [map.p5, map.p99] : this.widenDegenerateRange(map.p5);
  }

  private rasterize(map: FieldMapResponse): HTMLCanvasElement | null {
    if (!map || typeof map !== 'object') return null;
    const { width: w, height: h, values } = map;
    if (!Number.isInteger(w) || !Number.isInteger(h) || w <= 0 || h <= 0) {
      return null;
    }
    if (w > MAX_RASTER_DIM || h > MAX_RASTER_DIM || w * h > MAX_RASTER_PIXELS) {
      return null;
    }
    if (
      !values ||
      typeof values !== 'object' ||
      typeof values.length !== 'number' ||
      !Number.isFinite(values.length) ||
      values.length < w * h
    ) {
      return null;
    }
    const off = document.createElement('canvas');
    off.width = w;
    off.height = h;
    const octx = off.getContext('2d');
    if (!octx) return null;
    const img = octx.createImageData(w, h);
    const table = lut(this.signed() ? 'coolwarm' : 'inferno');
    const [lo, hi] = this.range(map);
    let finiteCount = 0;
    for (let y = 0; y < h; y++) {
      // map row 0 is the bottom edge (-half along the up axis)
      const dst = (h - 1 - y) * w;
      for (let x = 0; x < w; x++) {
        const v = values[y * w + x];
        if (typeof v !== 'number' || !Number.isFinite(v)) continue;
        finiteCount += 1;
        const idx = lutOffset(v, lo, hi);
        const o = (dst + x) * 4;
        img.data[o] = table[idx];
        img.data[o + 1] = table[idx + 1];
        img.data[o + 2] = table[idx + 2];
        img.data[o + 3] = 255;
      }
    }
    if (finiteCount === 0) return null;
    octx.putImageData(img, 0, 0);
    return off;
  }

  resize(): void {
    if (this.destroyed || !this.isVisible || !this.ctx) return;
    const rawDpr = window.devicePixelRatio;
    const dpr = Number.isFinite(rawDpr) && rawDpr > 0 ? Math.min(rawDpr, 2) : 1;
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    this.draw();
  }

  private draw(): void {
    if (this.destroyed || !this.isVisible || !this.ctx) return;
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return;
    this.drawToContext(this.ctx, w, h, undefined, false);
  }

  private drawToContext(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    themeOverride?: 'light' | 'dark',
    fillBackground = false,
  ): void {
    if (!ctx || !Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return;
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
    const extent = 2 * this.data.half_extent_kpc;
    const extentLabel =
      typeof this.data.half_extent_kpc === 'number' && Number.isFinite(extent) && extent >= 0
        ? `${Math.round(extent)} kpc`
        : '— kpc';
    ctx.fillText(extentLabel, x0, y0 + side + 3);
    ctx.textAlign = 'right';
    // Hosted cells carry the name of their file, which says nothing.
    const snapName =
      this.last?.gas === 'hosted' ? this.last.objectId : typeof this.data.snapshot_name === 'string' ? this.data.snapshot_name : '';
    ctx.fillText(
      [snapName, ionSourceTag(this.data)].filter(Boolean).join('  '),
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
      const safeV = v === 0 ? 0 : v;
      return Math.abs(safeV) >= 1e4 || (Math.abs(safeV) < 1e-2 && safeV !== 0)
        ? formatSciUnicode(safeV, 1)
        : safeV.toFixed(Math.abs(safeV) >= 100 ? 0 : 1);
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
    if (!ctx || !Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return;
    this.drawToContext(ctx, w, h, themeOverride, true);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.isVisible = false;
    this.fetchGen += 1;
    this.fitsDownloadGen += 1;
    if (this.resizeRafId !== null) {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this.resizeRafId);
      }
      this.resizeRafId = null;
    }
    if (this.errorFlashTimer !== null) {
      window.clearTimeout(this.errorFlashTimer);
      this.errorFlashTimer = null;
    }
    for (const [timerId, url] of this.revokeTimers) {
      window.clearTimeout(timerId);
      try {
        URL.revokeObjectURL(url);
      } catch {
        // ignore revoke failures during teardown
      }
    }
    this.revokeTimers.clear();
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.abort?.abort();
    this.abort = null;
    this.fitsDownloadAbort?.abort();
    this.fitsDownloadAbort = null;
    for (const fn of this.cleanupFns) {
      fn();
    }
    this.cleanupFns = [];
    this.el.classList.remove('is-loading');
    this.data = null;
    this.image = null;
  }

  private async downloadFits(): Promise<void> {
    if (this.destroyed || !this.data) return;
    const gen = (this.fitsDownloadGen += 1);
    this.fitsDownloadAbort?.abort();
    const ctrl = new AbortController();
    this.fitsDownloadAbort = ctrl;
    const isStale = (): boolean =>
      this.destroyed || ctrl.signal.aborted || gen !== this.fitsDownloadGen || this.fitsDownloadAbort !== ctrl;
    const body = this.body();
    try {
      const res = await fetch(`${API_BASE}/api/maps/fits`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      if (isStale()) return;
      if (!res || typeof res !== 'object') throw new Error('Empty FITS response');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      if (isStale()) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `halosight_map_${body.field}_${body.method}.fits`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      if (this.destroyed || typeof window === 'undefined') {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // ignore revoke errors
        }
        return;
      }
      const timerId = window.setTimeout(() => {
        this.revokeTimers.delete(timerId);
        try {
          URL.revokeObjectURL(url);
        } catch {
          // ignore revoke errors
        }
      }, 4000);
      this.revokeTimers.set(timerId, url);
    } catch (err) {
      if (isStale()) return;
      // a failed download only flashes its error; the map stays usable
      const msg = mapErrorText(err);
      this.error = msg;
      this.draw();
      this.clearErrorFlashTimer();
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
