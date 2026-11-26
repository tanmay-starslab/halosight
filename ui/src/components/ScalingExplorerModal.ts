import { CATALOG_OBJECTS } from '../data/catalog';
import {
  clearPinnedRef,
  formatShortCompareLabel,
  getPinnedRef,
  subscribePinnedRef,
  type PinnedComparisonRef,
} from '../state/comparison';
import { store } from '../state/store';
import type { CosmicObject, ScaleId } from '../types';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';

export type ScalingPresetId = 'shmr' | 'virial' | 'sfms' | 'redshift' | 'rays';
export type ScalingScaleFilter = 'ALL' | ScaleId;

export interface ScalingExplorerOptions {
  onSelectObject?: (obj: CosmicObject) => void;
  onPinRef?: (obj: CosmicObject) => void;
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}

interface AxisPresetSpec {
  id: ScalingPresetId;
  shortLabel: string;
  title: string;
  xLabel: string;
  yLabel: string;
  yIsLogKpc?: boolean;
  showShmrRef?: boolean;
  getX: (obj: CosmicObject) => number | null;
  getY: (obj: CosmicObject) => number | null;
  formatX: (v: number) => string;
  formatY: (v: number) => string;
}

interface PlottedPoint {
  obj: CosmicObject;
  suiteGroup: string;
  xVal: number;
  yVal: number;
  px: number;
  py: number;
}

interface PlotBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
}

type MarkerShape = 'circle' | 'diamond' | 'square' | 'triangle';

const SUITE_GROUP_ORDER = [
  'TNG-Cluster',
  'TNG50-1',
  'SIMBA-25',
  'Auriga',
  'CAMELS',
  'TNG300-1',
  'TNG100-1',
  'SIMBA-100',
  'FIRE-2',
  'Illustris-1',
  'ISM / Other',
  'Local HDF5',
] as const;

const SUITE_COLORS_DARK: Record<string, string> = {
  'TNG50-1': '#f0b44b',
  'TNG-Cluster': '#e06c75',
  'TNG100-1': '#61afef',
  'TNG300-1': '#56b6c2',
  'SIMBA-25': '#c678dd',
  'SIMBA-100': '#a78bfa',
  Auriga: '#4ade80',
  'FIRE-2': '#fb923c',
  CAMELS: '#38bdf8',
  'Illustris-1': '#f472b6',
  'ISM / Other': '#94a3b8',
  'Local HDF5': '#facc15',
};

const SUITE_COLORS_LIGHT: Record<string, string> = {
  'TNG50-1': '#b87600',
  'TNG-Cluster': '#c23645',
  'TNG100-1': '#1d6ec2',
  'TNG300-1': '#0e7c86',
  'SIMBA-25': '#8a3ab0',
  'SIMBA-100': '#5b3ec4',
  Auriga: '#15803d',
  'FIRE-2': '#c2510a',
  CAMELS: '#0369a1',
  'Illustris-1': '#be185d',
  'ISM / Other': '#475569',
  'Local HDF5': '#9a6508',
};

// Okabe-Ito colorblind-safe palette (with distinct marker shapes for full CVD clarity)
const OKABE_ITO_DARK: readonly string[] = [
  '#E69F00',
  '#56B4E9',
  '#009E73',
  '#F0E442',
  '#0072B2',
  '#D55E00',
  '#CC79A7',
  '#999999',
];

const OKABE_ITO_LIGHT: readonly string[] = [
  '#C87F00',
  '#0072B2',
  '#00805D',
  '#9A8600',
  '#005285',
  '#B84C00',
  '#A64D7E',
  '#595959',
];

const CVD_SHAPES: readonly MarkerShape[] = ['circle', 'diamond', 'square', 'triangle'];

function normalizeSuiteGroup(obj: CosmicObject): string {
  if (obj.hdf5Path || obj.id.startsWith('native-')) return 'Local HDF5';
  if (obj.suite.startsWith('CAMELS')) return 'CAMELS';
  if (
    obj.suite === 'TNG-Cluster' ||
    obj.suite === 'TNG50-1' ||
    obj.suite === 'TNG100-1' ||
    obj.suite === 'TNG300-1' ||
    obj.suite === 'SIMBA-25' ||
    obj.suite === 'SIMBA-100' ||
    obj.suite === 'Auriga' ||
    obj.suite === 'FIRE-2' ||
    obj.suite === 'Illustris-1'
  ) {
    return obj.suite;
  }
  return 'ISM / Other';
}

function toLog10Positive(val: number | undefined): number | null {
  if (typeof val !== 'number' || !Number.isFinite(val) || val <= 0) return null;
  const lv = Math.log10(val);
  return Number.isFinite(lv) ? lv : null;
}

function toLogMass(val: number | undefined): number | null {
  if (typeof val !== 'number' || !Number.isFinite(val) || val <= 0) return null;
  const lv = val > 100 ? Math.log10(val) : val;
  return Number.isFinite(lv) && lv > 0 && lv < 22 ? lv : null;
}

function formatKpcFromLog(logKpc: number): string {
  const kpc = Math.pow(10, logKpc);
  if (!Number.isFinite(kpc)) return '-';
  if (kpc >= 10000) return `${(kpc / 1000).toFixed(0)}k`;
  if (kpc >= 1000) return `${(kpc / 1000).toFixed(1)}k`;
  if (kpc >= 10) return `${Math.round(kpc)}`;
  if (kpc >= 1) return kpc.toFixed(1);
  if (kpc >= 0.1) return kpc.toFixed(2);
  return kpc.toFixed(3);
}

function formatR200Readable(r200c: number | undefined): string {
  if (typeof r200c !== 'number' || !Number.isFinite(r200c) || r200c <= 0) return 'N/A';
  if (r200c >= 1000) return `${(r200c / 1000).toFixed(2)} Mpc`;
  if (r200c >= 10) return `${Math.round(r200c)} kpc`;
  if (r200c >= 1) return `${r200c.toFixed(1)} kpc`;
  return `${Math.round(r200c * 1000)} pc`;
}

function formatSfrReadable(sfr: number | undefined): string {
  if (typeof sfr !== 'number' || !Number.isFinite(sfr)) return 'N/A';
  if (sfr <= 0) return '0 (quenched)';
  if (sfr >= 100) return `${sfr.toFixed(0)} M☉/yr`;
  if (sfr >= 1) return `${sfr.toFixed(2)} M☉/yr`;
  return `${sfr.toFixed(3)} M☉/yr`;
}

/** Moster et al. (2013, MNRAS 428, 3121) z=0 SHMR reference curve: log10(M200c) -> log10(Mstar). */
function moster13LogMstar(logM200c: number): number {
  const logM1 = 11.59;
  const norm = 0.0351;
  const beta = 1.376;
  const gamma = 0.608;
  const ratio = Math.pow(10, logM200c - logM1);
  const f = (2 * norm) / (Math.pow(ratio, -beta) + Math.pow(ratio, gamma));
  return logM200c + Math.log10(f);
}

const AXIS_PRESETS: readonly AxisPresetSpec[] = [
  {
    id: 'shmr',
    shortLabel: 'M★ vs M₂₀₀c',
    title: 'Stellar Mass vs. Halo Mass (SHMR)',
    xLabel: 'log₁₀(M₂₀₀c / M☉)',
    yLabel: 'log₁₀(M★ / M☉)',
    showShmrRef: true,
    getX: (o) => toLogMass(o.m200c),
    getY: (o) => toLogMass(o.mstar),
    formatX: (v) => v.toFixed(2),
    formatY: (v) => v.toFixed(2),
  },
  {
    id: 'virial',
    shortLabel: 'M★ vs R₂₀₀c',
    title: 'Stellar Mass vs. Virial Radius',
    xLabel: 'log₁₀(M★ / M☉)',
    yLabel: 'R₂₀₀c [kpc] (log scale)',
    yIsLogKpc: true,
    getX: (o) => toLogMass(o.mstar),
    getY: (o) => toLog10Positive(o.r200c),
    formatX: (v) => v.toFixed(2),
    formatY: (v) => `${formatKpcFromLog(v)} kpc`,
  },
  {
    id: 'sfms',
    shortLabel: 'M★ vs SFR',
    title: 'Star-Forming Main Sequence (SFMS)',
    xLabel: 'log₁₀(M★ / M☉)',
    yLabel: 'log₁₀(SFR / M☉ yr⁻¹)',
    getX: (o) => toLogMass(o.mstar),
    getY: (o) => toLog10Positive(o.sfr),
    formatX: (v) => v.toFixed(2),
    formatY: (v) => v.toFixed(2),
  },
  {
    id: 'redshift',
    shortLabel: 'z vs Mass',
    title: 'Redshift vs. Halo Mass',
    xLabel: 'log₁₀(M₂₀₀c / M☉)',
    yLabel: 'Redshift (z)',
    getX: (o) => toLogMass(o.m200c),
    getY: (o) => (Number.isFinite(o.redshift) ? o.redshift : null),
    formatX: (v) => v.toFixed(2),
    formatY: (v) => v.toFixed(2),
  },
  {
    id: 'rays',
    shortLabel: 'Mass vs Rays',
    title: 'Stellar Mass vs. Sightline Coverage',
    xLabel: 'log₁₀(M★ / M☉)',
    yLabel: 'Sightlines (N_rays)',
    getX: (o) => toLogMass(o.mstar),
    getY: (o) =>
      typeof o.nRays === 'number' && Number.isFinite(o.nRays) && o.nRays > 0 ? o.nRays : null,
    formatX: (v) => v.toFixed(2),
    formatY: (v) => `${Math.round(v)}`,
  },
];

const PRESET_MAP: Record<ScalingPresetId, AxisPresetSpec> = Object.fromEntries(
  AXIS_PRESETS.map((p) => [p.id, p]),
) as Record<ScalingPresetId, AxisPresetSpec>;

const SCALE_FILTERS: readonly ScalingScaleFilter[] = ['ALL', 'ISM', 'CGM', 'ICM', 'IGM'];

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escapeLatex(raw: string): string {
  return raw
    .replace(/\\/g, '\\textbackslash{}')
    .replace(/([_%&#${}])/g, '\\$1');
}

function escapeCsvCell(raw: string | number): string {
  const s = String(raw);
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function computeMedian(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : 0.5 * (sorted[mid - 1] + sorted[mid]);
}

function computePearsonR(points: readonly PlottedPoint[]): number | null {
  if (points.length < 3) return null;
  let sx = 0;
  let sy = 0;
  for (const p of points) {
    sx += p.xVal;
    sy += p.yVal;
  }
  const mx = sx / points.length;
  const my = sy / points.length;
  let num = 0;
  let dx2 = 0;
  let dy2 = 0;
  for (const p of points) {
    const dx = p.xVal - mx;
    const dy = p.yVal - my;
    num += dx * dy;
    dx2 += dx * dx;
    dy2 += dy * dy;
  }
  const denom = Math.sqrt(dx2 * dy2);
  if (denom <= 1e-12) return null;
  return num / denom;
}

function niceTicks(minVal: number, maxVal: number, targetCount: number): number[] {
  const span = maxVal - minVal;
  if (!Number.isFinite(span) || span <= 1e-9) return [minVal];
  const rawStep = span / Math.max(2, targetCount);
  const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const norm = rawStep / mag;
  const step = norm < 1.5 ? mag : norm < 3 ? 2 * mag : norm < 7 ? 5 * mag : 10 * mag;
  const start = Math.ceil(minVal / step - 1e-9) * step;
  const ticks: number[] = [];
  for (let v = start; v <= maxVal + step * 1e-6; v += step) {
    const clean = Math.abs(v) < 1e-10 ? 0 : Number(v.toFixed(6));
    ticks.push(clean);
    if (ticks.length > 24) break;
  }
  return ticks;
}

function drawMarkerPath(
  ctx: CanvasRenderingContext2D,
  shape: MarkerShape,
  cx: number,
  cy: number,
  r: number,
): void {
  ctx.beginPath();
  if (shape === 'circle') {
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
  } else if (shape === 'diamond') {
    const d = r * 1.25;
    ctx.moveTo(cx, cy - d);
    ctx.lineTo(cx + d, cy);
    ctx.lineTo(cx, cy + d);
    ctx.lineTo(cx - d, cy);
    ctx.closePath();
  } else if (shape === 'square') {
    const s = r * 0.96;
    ctx.rect(cx - s, cy - s, s * 2, s * 2);
  } else {
    const h = r * 1.25;
    ctx.moveTo(cx, cy - h);
    ctx.lineTo(cx + h, cy + h * 0.8);
    ctx.lineTo(cx - h, cy + h * 0.8);
    ctx.closePath();
  }
}

async function copyTextSafe(text: string): Promise<boolean> {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback for non-HTTPS local server contexts
    }
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', 'true');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    ta.style.pointerEvents = 'none';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

export class ScalingExplorerModal {
  readonly el: HTMLElement;
  private readonly opts: ScalingExplorerOptions;

  private presetBarEl!: HTMLElement;
  private scaleBarEl!: HTMLElement;
  private suiteBarEl!: HTMLElement;
  private plotWrapEl!: HTMLElement;
  private canvasEl!: HTMLCanvasElement;
  private hoverCardEl!: HTMLElement;
  private actionSummaryEl!: HTMLElement;
  private pinRefBtnEl!: HTMLButtonElement;
  private clearRefChipEl!: HTMLElement;
  private statsReadoutEl!: HTMLElement;
  private cvdBadgeEl!: HTMLElement;

  private openState = false;
  private presetId: ScalingPresetId = 'shmr';
  private scaleFilter: ScalingScaleFilter = 'ALL';
  private selectedSuites = new Set<string>();
  private plottedPoints: PlottedPoint[] = [];
  private filteredCount = 0;
  private hoveredPoint: PlottedPoint | null = null;
  private pinnedRef: PinnedComparisonRef | null = getPinnedRef();

  private ro: ResizeObserver | null = null;
  private unsubStore: (() => void) | null = null;
  private unsubPinned: (() => void) | null = null;

  constructor(opts: ScalingExplorerOptions = {}) {
    this.opts = opts;
    this.el = document.createElement('div');
    this.el.id = 'scaling-explorer-modal';
    this.el.className = 'modal-backdrop scaling-explorer-backdrop';
    this.el.setAttribute('data-scaling-explorer-modal', '');
    this.el.setAttribute('aria-hidden', 'true');

    this.render();
    this.bindEvents();

    this.unsubStore = store.subscribe((_state, changed) => {
      if (!this.openState) return;
      if (
        changed.has('theme') ||
        changed.has('colorblindSafe') ||
        changed.has('activeObject') ||
        changed.has('nativeSnapshots')
      ) {
        this.rebuildAll();
      }
    });

    this.unsubPinned = subscribePinnedRef((ref) => {
      this.pinnedRef = ref;
      if (this.openState) {
        this.syncQuickActionBar();
        this.drawPlot();
      }
    });
  }

  private getAllObjects(): CosmicObject[] {
    return [...store.get().nativeSnapshots, ...CATALOG_OBJECTS];
  }

  private getSuiteColor(suiteGroup: string): string {
    const st = store.get();
    const isLight = st.theme === 'light';
    if (st.colorblindSafe) {
      const idx = Math.max(0, SUITE_GROUP_ORDER.indexOf(suiteGroup as (typeof SUITE_GROUP_ORDER)[number]));
      const pal = isLight ? OKABE_ITO_LIGHT : OKABE_ITO_DARK;
      return pal[idx % pal.length];
    }
    const map = isLight ? SUITE_COLORS_LIGHT : SUITE_COLORS_DARK;
    return map[suiteGroup] ?? (isLight ? '#475569' : '#94a3b8');
  }

  private getSuiteShape(suiteGroup: string): MarkerShape {
    if (!store.get().colorblindSafe) return 'circle';
    const idx = Math.max(0, SUITE_GROUP_ORDER.indexOf(suiteGroup as (typeof SUITE_GROUP_ORDER)[number]));
    return CVD_SHAPES[idx % CVD_SHAPES.length];
  }

  private render(): void {
    const presetButtons = AXIS_PRESETS.map(
      (p) => `
        <button
          type="button"
          class="se-pill${p.id === this.presetId ? ' active' : ''}"
          data-se-preset="${p.id}"
          aria-pressed="${p.id === this.presetId}"
          title="${escapeHtml(p.title)}"
        >${escapeHtml(p.shortLabel)}</button>
      `,
    ).join('');

    const scaleButtons = SCALE_FILTERS.map(
      (sc) => `
        <button
          type="button"
          class="se-scale-pill${sc === this.scaleFilter ? ' active' : ''}"
          data-se-scale="${sc}"
          aria-pressed="${sc === this.scaleFilter}"
        >${sc === 'ALL' ? 'All' : sc}</button>
      `,
    ).join('');

    this.el.innerHTML = `
      <div
        class="scaling-explorer-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cgs-scaling-explorer-title"
        tabindex="-1"
        data-scaling-explorer-dialog
      >
        <div class="se-header">
          <div class="se-title-group">
            <span class="se-header-icon">${iconSvg('scatter', 15)}</span>
            <h2 id="cgs-scaling-explorer-title" class="se-title">Catalog Scaling Explorer</h2>
            <span class="se-subtitle mono" data-slot="se-subtitle">901 objects across 4 cosmic scales</span>
            <span class="se-cvd-badge" data-slot="se-cvd-badge" hidden>Okabe-Ito CVD</span>
          </div>
          <button
            type="button"
            class="icon-btn"
            data-se-close
            aria-label="Close Catalog Scaling Explorer"
            title="Close (Esc)"
          >${iconSvg('close', 14)}</button>
        </div>

        <div class="se-controls-row">
          <div class="se-presets" data-slot="se-presets" role="group" aria-label="Scaling relation axis presets">
            ${presetButtons}
          </div>
          <div class="se-scale-filters" data-slot="se-scales" role="group" aria-label="Filter by cosmic scale">
            ${scaleButtons}
          </div>
        </div>

        <div class="se-suite-strip" data-slot="se-suites" role="group" aria-label="Filter by simulation suite"></div>

        <div class="se-plot-wrap" data-slot="se-plot-wrap">
          <canvas class="se-canvas" data-slot="se-canvas"></canvas>
          <div class="se-hover-card" data-slot="se-hover-card" hidden></div>
        </div>

        <div class="se-action-bar">
          <div class="se-action-left">
            <span class="se-active-readout mono" data-slot="se-action-summary"></span>
            <button
              type="button"
              class="se-mini-btn"
              data-se-pin-ref
              title="Pin the active object as Comparison Reference (or Shift+Click any dot)"
            >${iconSvg('pin', 12)}<span>Pin as Ref</span></button>
            <span class="se-ref-chip" data-slot="se-ref-chip" hidden></span>
          </div>
          <span class="se-stats-readout mono" data-slot="se-stats-readout"></span>
        </div>

        <div class="se-footer">
          <span class="se-footer-hint">Click any dot to load in 3D + Spectra | Shift+Click to pin as Ref</span>
          <div class="se-footer-exports">
            <button type="button" class="se-export-btn" data-se-export-csv title="Download filtered sample table as CSV">
              ${iconSvg('download', 12)}<span>Export CSV</span>
            </button>
            <button type="button" class="se-export-btn" data-se-copy-latex title="Copy ApJ deluxetable summary to clipboard">
              ${iconSvg('file', 12)}<span>Copy ApJ LaTeX</span>
            </button>
            <button type="button" class="se-export-btn se-export-btn-primary" data-se-export-png title="Download high-DPI scatter plot PNG">
              ${iconSvg('download', 12)}<span>PNG</span>
            </button>
          </div>
        </div>
      </div>
    `;

    this.presetBarEl = this.el.querySelector<HTMLElement>('[data-slot="se-presets"]')!;
    this.scaleBarEl = this.el.querySelector<HTMLElement>('[data-slot="se-scales"]')!;
    this.suiteBarEl = this.el.querySelector<HTMLElement>('[data-slot="se-suites"]')!;
    this.plotWrapEl = this.el.querySelector<HTMLElement>('[data-slot="se-plot-wrap"]')!;
    this.canvasEl = this.el.querySelector<HTMLCanvasElement>('[data-slot="se-canvas"]')!;
    this.hoverCardEl = this.el.querySelector<HTMLElement>('[data-slot="se-hover-card"]')!;
    this.actionSummaryEl = this.el.querySelector<HTMLElement>('[data-slot="se-action-summary"]')!;
    this.pinRefBtnEl = this.el.querySelector<HTMLButtonElement>('[data-se-pin-ref]')!;
    this.clearRefChipEl = this.el.querySelector<HTMLElement>('[data-slot="se-ref-chip"]')!;
    this.statsReadoutEl = this.el.querySelector<HTMLElement>('[data-slot="se-stats-readout"]')!;
    this.cvdBadgeEl = this.el.querySelector<HTMLElement>('[data-slot="se-cvd-badge"]')!;
  }

  private bindEvents(): void {
    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) {
        this.close();
      }
    });

    this.el.querySelector('[data-se-close]')?.addEventListener('click', () => {
      this.close();
    });

    this.presetBarEl.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-se-preset]');
      if (!btn) return;
      const next = btn.dataset.sePreset as ScalingPresetId | undefined;
      if (!next || next === this.presetId || !PRESET_MAP[next]) return;
      this.presetId = next;
      this.hoveredPoint = null;
      this.hideHoverCard();
      uisfx.play('select');
      this.syncPresetButtons();
      this.rebuildDataAndDraw();
    });

    this.scaleBarEl.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-se-scale]');
      if (!btn) return;
      const next = btn.dataset.seScale as ScalingScaleFilter | undefined;
      if (!next || next === this.scaleFilter) return;
      this.scaleFilter = next;
      this.hoveredPoint = null;
      this.hideHoverCard();
      uisfx.play('scale');
      this.syncScaleButtons();
      this.rebuildAll();
    });

    this.suiteBarEl.addEventListener('click', (e) => {
      const resetBtn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-se-suite-reset]');
      if (resetBtn) {
        this.selectedSuites.clear();
        this.hoveredPoint = null;
        this.hideHoverCard();
        uisfx.play('click');
        this.rebuildAll();
        return;
      }
      const chip = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-se-suite]');
      if (!chip) return;
      const suite = chip.dataset.seSuite;
      if (!suite) return;

      if (this.selectedSuites.size === 0) {
        this.selectedSuites.add(suite);
      } else if (this.selectedSuites.has(suite)) {
        this.selectedSuites.delete(suite);
      } else {
        this.selectedSuites.add(suite);
      }
      this.hoveredPoint = null;
      this.hideHoverCard();
      uisfx.play('select');
      this.rebuildAll();
    });

    this.canvasEl.addEventListener('mousemove', (e) => this.handleCanvasMove(e));
    this.canvasEl.addEventListener('mouseleave', () => {
      if (this.hoveredPoint) {
        this.hoveredPoint = null;
        this.hideHoverCard();
        this.canvasEl.style.cursor = 'crosshair';
        this.drawPlot();
      }
    });
    this.canvasEl.addEventListener('click', (e) => this.handleCanvasClick(e));

    this.pinRefBtnEl.addEventListener('click', () => {
      const target = this.hoveredPoint?.obj ?? store.get().activeObject;
      this.pinObjectAsRef(target);
    });

    this.clearRefChipEl.addEventListener('click', (e) => {
      const clearBtn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-se-clear-ref]');
      if (!clearBtn) return;
      clearPinnedRef();
      uisfx.play('click');
      this.opts.onNotify?.('Cleared comparison reference');
    });

    this.el.querySelector('[data-se-export-csv]')?.addEventListener('click', () => {
      this.exportCsv();
    });

    this.el.querySelector('[data-se-copy-latex]')?.addEventListener('click', () => {
      void this.copyApjLatex();
    });

    this.el.querySelector('[data-se-export-png]')?.addEventListener('click', () => {
      this.exportPng();
    });

    if (typeof ResizeObserver !== 'undefined') {
      this.ro = new ResizeObserver(() => {
        if (this.openState) {
          this.drawPlot();
        }
      });
      this.ro.observe(this.plotWrapEl);
    }
  }

  isOpen(): boolean {
    return this.openState;
  }

  open(): void {
    if (this.openState) return;
    if (!this.el.isConnected && typeof document !== 'undefined' && document.body) {
      document.body.appendChild(this.el);
    }
    this.openState = true;
    this.pinnedRef = getPinnedRef();
    this.hoveredPoint = null;
    this.hideHoverCard();
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    uisfx.play('popover-open');

    this.syncPresetButtons();
    this.syncScaleButtons();
    this.rebuildAll();

    requestAnimationFrame(() => {
      if (!this.openState) return;
      this.drawPlot();
    });
  }

  close(opts: { silent?: boolean } = {}): void {
    if (!this.openState) return;
    this.openState = false;
    this.hoveredPoint = null;
    this.hideHoverCard();
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    if (!opts.silent) {
      uisfx.play('popover-close');
    }
    this.opts.onClose?.();
  }

  dispose(): void {
    this.ro?.disconnect();
    this.unsubStore?.();
    this.unsubPinned?.();
    this.el.remove();
  }

  private syncPresetButtons(): void {
    this.presetBarEl.querySelectorAll<HTMLButtonElement>('[data-se-preset]').forEach((btn) => {
      const active = btn.dataset.sePreset === this.presetId;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
  }

  private syncScaleButtons(): void {
    this.scaleBarEl.querySelectorAll<HTMLButtonElement>('[data-se-scale]').forEach((btn) => {
      const active = btn.dataset.seScale === this.scaleFilter;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
  }

  private rebuildAll(): void {
    const all = this.getAllObjects();
    const subtitleEl = this.el.querySelector<HTMLElement>('[data-slot="se-subtitle"]');
    if (subtitleEl) {
      subtitleEl.textContent = `${all.length} objects across 4 cosmic scales`;
    }
    this.cvdBadgeEl.hidden = !store.get().colorblindSafe;
    this.renderSuiteChips();
    this.rebuildDataAndDraw();
  }

  private renderSuiteChips(): void {
    const all = this.getAllObjects();
    const scalePool =
      this.scaleFilter === 'ALL' ? all : all.filter((o) => o.scale === this.scaleFilter);

    const counts = new Map<string, number>();
    for (const obj of scalePool) {
      const grp = normalizeSuiteGroup(obj);
      counts.set(grp, (counts.get(grp) ?? 0) + 1);
    }

    const activeSuites = SUITE_GROUP_ORDER.filter((g) => (counts.get(g) ?? 0) > 0);
    const hasFilter = this.selectedSuites.size > 0;
    const isCvd = store.get().colorblindSafe;

    const parts: string[] = [];
    if (hasFilter) {
      parts.push(
        `<button type="button" class="se-suite-chip se-suite-reset" data-se-suite-reset title="Show all simulation suites">All Suites</button>`,
      );
    }

    for (const grp of activeSuites) {
      const n = counts.get(grp) ?? 0;
      const color = this.getSuiteColor(grp);
      const selected = !hasFilter || this.selectedSuites.has(grp);
      const isolated = hasFilter && this.selectedSuites.has(grp);
      const shape = this.getSuiteShape(grp);
      const shapeClass = isCvd ? ` shape-${shape}` : '';
      parts.push(`
        <button
          type="button"
          class="se-suite-chip${selected ? ' active' : ' dimmed'}${isolated ? ' isolated' : ''}"
          data-se-suite="${escapeHtml(grp)}"
          aria-pressed="${isolated}"
          title="Click to ${isolated ? 'remove' : hasFilter ? 'toggle' : 'isolate'} ${escapeHtml(grp)} (${n} objects)"
        >
          <span class="se-swatch${shapeClass}" style="--swatch-color:${color}" aria-hidden="true"></span>
          <span class="se-suite-name">${escapeHtml(grp)}</span>
          <span class="se-suite-count mono">${n}</span>
        </button>
      `);
    }

    this.suiteBarEl.innerHTML = parts.join('');
  }

  private rebuildDataAndDraw(): void {
    const all = this.getAllObjects();
    const preset = PRESET_MAP[this.presetId];
    const hasSuiteFilter = this.selectedSuites.size > 0;

    const filtered: CosmicObject[] = [];
    const points: PlottedPoint[] = [];

    for (const obj of all) {
      if (this.scaleFilter !== 'ALL' && obj.scale !== this.scaleFilter) continue;
      const grp = normalizeSuiteGroup(obj);
      if (hasSuiteFilter && !this.selectedSuites.has(grp)) continue;
      filtered.push(obj);

      const xVal = preset.getX(obj);
      const yVal = preset.getY(obj);
      if (xVal === null || yVal === null || !Number.isFinite(xVal) || !Number.isFinite(yVal)) {
        continue;
      }
      points.push({ obj, suiteGroup: grp, xVal, yVal, px: 0, py: 0 });
    }

    this.filteredCount = filtered.length;
    this.plottedPoints = points;
    this.syncQuickActionBar();
    this.drawPlot();
  }

  private syncQuickActionBar(): void {
    const activeObj = store.get().activeObject;
    const focusObj = this.hoveredPoint?.obj ?? activeObj;
    const isActive = focusObj.id === activeObj.id;
    const logMstar = toLogMass(focusObj.mstar);
    const logM200 = toLogMass(focusObj.m200c);

    this.actionSummaryEl.textContent = `${isActive ? 'Active' : 'Focus'}: ${focusObj.name} | ${focusObj.suite} | log M★ ${logMstar !== null ? logMstar.toFixed(1) : 'N/A'} | log M₂₀₀c ${logM200 !== null ? logM200.toFixed(1) : 'N/A'}`;

    const ref = this.pinnedRef;
    if (ref) {
      const shortLbl = formatShortCompareLabel(ref.label, undefined, 20);
      this.clearRefChipEl.hidden = false;
      this.clearRefChipEl.innerHTML = `
        <span class="se-ref-dot" aria-hidden="true"></span>
        <span class="mono">Ref: ${escapeHtml(shortLbl)}</span>
        <button type="button" class="se-ref-clear" data-se-clear-ref title="Clear pinned comparison reference" aria-label="Clear pinned reference">${iconSvg('close', 10)}</button>
      `;
    } else {
      this.clearRefChipEl.hidden = true;
      this.clearRefChipEl.innerHTML = '';
    }

    const r = computePearsonR(this.plottedPoints);
    const rText = r !== null ? ` | r = ${r.toFixed(2)}` : '';
    const sampleText =
      this.plottedPoints.length === this.filteredCount
        ? `${this.plottedPoints.length} plotted`
        : `${this.plottedPoints.length} plotted / ${this.filteredCount} filtered`;
    this.statsReadoutEl.textContent = `${sampleText}${rText}`;
  }

  private computeDataBounds(width: number, height: number): PlotBounds {
    const left = 64;
    const right = Math.max(left + 80, width - 22);
    const top = 22;
    const bottom = Math.max(top + 80, height - 46);

    let xMin = Infinity;
    let xMax = -Infinity;
    let yMin = Infinity;
    let yMax = -Infinity;

    for (const p of this.plottedPoints) {
      if (p.xVal < xMin) xMin = p.xVal;
      if (p.xVal > xMax) xMax = p.xVal;
      if (p.yVal < yMin) yMin = p.yVal;
      if (p.yVal > yMax) yMax = p.yVal;
    }

    if (!Number.isFinite(xMin) || !Number.isFinite(yMin)) {
      xMin = 9;
      xMax = 15;
      yMin = 8;
      yMax = 13;
    } else {
      const xSpan = xMax - xMin;
      const xPad = xSpan > 1e-6 ? xSpan * 0.065 : 0.6;
      xMin -= xPad;
      xMax += xPad;

      if (this.presetId === 'redshift') {
        if (Math.abs(yMax - yMin) < 1e-4) {
          yMin = Math.max(-0.08, yMin - 0.08);
          yMax = yMax + 0.42;
        } else {
          const yPad = (yMax - yMin) * 0.12;
          yMin = Math.max(-0.05, yMin - yPad);
          yMax += yPad;
        }
      } else if (this.presetId === 'rays') {
        yMin = 0;
        yMax = Math.max(760, Math.ceil((yMax * 1.12) / 100) * 100);
      } else {
        const ySpan = yMax - yMin;
        const yPad = ySpan > 1e-6 ? ySpan * 0.08 : 0.6;
        yMin -= yPad;
        yMax += yPad;
      }
    }

    return {
      left,
      top,
      right,
      bottom,
      width: right - left,
      height: bottom - top,
      xMin,
      xMax,
      yMin,
      yMax,
    };
  }

  private renderScene(
    ctx: CanvasRenderingContext2D,
    cssW: number,
    cssH: number,
    isExport: boolean,
  ): void {
    const st = store.get();
    const isLight = st.theme === 'light';
    const isCvd = st.colorblindSafe;
    const preset = PRESET_MAP[this.presetId];
    const activeId = st.activeObject.id;
    const pinnedId = this.pinnedRef?.id ?? null;

    const bgColor = isLight ? '#f7f7f2' : '#090b10';
    const plotBgColor = isLight ? '#ffffff' : '#0c0f16';
    const gridColor = isLight ? 'rgba(17, 19, 24, 0.08)' : 'rgba(255, 255, 255, 0.065)';
    const axisColor = isLight ? 'rgba(17, 19, 24, 0.34)' : 'rgba(255, 255, 255, 0.24)';
    const labelColor = isLight ? '#2c313c' : '#c0c6d2';
    const tickColor = isLight ? '#4b515e' : '#9299a8';
    const goldColor = isLight ? '#b87600' : '#f5c451';
    const cyanColor = isLight ? '#008663' : '#14d9b0';
    const inkColor = isLight ? '#111318' : '#f4f5f7';

    ctx.fillStyle = bgColor;
    ctx.fillRect(0, 0, cssW, cssH);

    const topOffset = isExport ? 46 : 0;
    const bottomReserve = isExport ? 42 : 0;
    const bounds = this.computeDataBounds(cssW, cssH - topOffset - bottomReserve);
    bounds.top += topOffset;
    bounds.bottom += topOffset;

    const toPx = (x: number) =>
      bounds.left + ((x - bounds.xMin) / Math.max(1e-9, bounds.xMax - bounds.xMin)) * bounds.width;
    const toPy = (y: number) =>
      bounds.bottom - ((y - bounds.yMin) / Math.max(1e-9, bounds.yMax - bounds.yMin)) * bounds.height;

    // Export header title
    if (isExport) {
      ctx.fillStyle = inkColor;
      ctx.font = '600 15px -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(`Cosmic Gas Studio | ${preset.title}`, bounds.left, 22);
      ctx.fillStyle = tickColor;
      ctx.font = '500 11.5px -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif';
      ctx.textAlign = 'right';
      const scaleTag = this.scaleFilter === 'ALL' ? 'All Scales' : this.scaleFilter;
      ctx.fillText(`${this.plottedPoints.length} objects | ${scaleTag}`, bounds.right, 22);
    }

    // Plot interior background
    ctx.fillStyle = plotBgColor;
    ctx.fillRect(bounds.left, bounds.top, bounds.width, bounds.height);

    // Gridlines & ticks
    const xTicks = niceTicks(bounds.xMin, bounds.xMax, Math.max(5, Math.floor(bounds.width / 100)));
    const yTicks = preset.yIsLogKpc
      ? niceTicks(Math.floor(bounds.yMin), Math.ceil(bounds.yMax), 7).filter(
          (t) => Math.abs(t - Math.round(t)) < 0.01 || bounds.yMax - bounds.yMin < 2.2,
        )
      : niceTicks(bounds.yMin, bounds.yMax, Math.max(4, Math.floor(bounds.height / 64)));

    ctx.lineWidth = 1;
    ctx.strokeStyle = gridColor;
    ctx.font = '500 11px -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif';

    for (const xt of xTicks) {
      if (xt < bounds.xMin - 1e-6 || xt > bounds.xMax + 1e-6) continue;
      const px = Math.round(toPx(xt)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(px, bounds.top);
      ctx.lineTo(px, bounds.bottom);
      ctx.stroke();

      ctx.strokeStyle = axisColor;
      ctx.beginPath();
      ctx.moveTo(px, bounds.bottom);
      ctx.lineTo(px, bounds.bottom - 5);
      ctx.stroke();
      ctx.strokeStyle = gridColor;

      ctx.fillStyle = tickColor;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(Math.abs(xt - Math.round(xt)) < 1e-4 ? String(Math.round(xt)) : xt.toFixed(1), px, bounds.bottom + 7);
    }

    for (const yt of yTicks) {
      if (yt < bounds.yMin - 1e-6 || yt > bounds.yMax + 1e-6) continue;
      const py = Math.round(toPy(yt)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(bounds.left, py);
      ctx.lineTo(bounds.right, py);
      ctx.stroke();

      ctx.strokeStyle = axisColor;
      ctx.beginPath();
      ctx.moveTo(bounds.left, py);
      ctx.lineTo(bounds.left + 5, py);
      ctx.stroke();
      ctx.strokeStyle = gridColor;

      ctx.fillStyle = tickColor;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      const lbl = preset.yIsLogKpc
        ? formatKpcFromLog(yt)
        : this.presetId === 'rays'
          ? String(Math.round(yt))
          : this.presetId === 'redshift'
            ? yt.toFixed(2)
            : Math.abs(yt - Math.round(yt)) < 1e-4
              ? String(Math.round(yt))
              : yt.toFixed(1);
      ctx.fillText(lbl, bounds.left - 8, py);
    }

    // Optional Moster+13 z=0 SHMR reference curve
    if (preset.showShmrRef && bounds.xMax > 10.2 && bounds.xMin < 15.6) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(bounds.left, bounds.top, bounds.width, bounds.height);
      ctx.clip();

      const lo = Math.max(9.8, bounds.xMin);
      const hi = Math.min(15.6, bounds.xMax);
      if (hi > lo) {
        ctx.setLineDash([5, 4]);
        ctx.strokeStyle = isLight ? 'rgba(17, 19, 24, 0.34)' : 'rgba(244, 245, 247, 0.32)';
        ctx.lineWidth = 1.35;
        ctx.beginPath();
        const steps = 64;
        for (let i = 0; i <= steps; i++) {
          const lx = lo + ((hi - lo) * i) / steps;
          const ly = moster13LogMstar(lx);
          const px = toPx(lx);
          const py = toPy(ly);
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
        ctx.setLineDash([]);

        const lblLx = Math.min(hi - 0.15, Math.max(lo + 0.8, 15.2));
        const labelX = toPx(lblLx);
        const labelY = toPy(moster13LogMstar(lblLx));
        if (labelX > bounds.left + 110 && labelX < bounds.right - 8 && labelY > bounds.top + 14 && labelY < bounds.bottom - 22) {
          ctx.fillStyle = isLight ? 'rgba(44, 49, 60, 0.78)' : 'rgba(192, 198, 210, 0.76)';
          ctx.font = '500 10.5px -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif';
          ctx.textAlign = 'right';
          ctx.textBaseline = 'top';
          ctx.fillText('Moster+13 z=0 SHMR', labelX, labelY + 10);
        }
      }
      ctx.restore();
    }

    // Compute pixel positions and draw points
    ctx.save();
    ctx.beginPath();
    ctx.rect(bounds.left, bounds.top, bounds.width, bounds.height);
    ctx.clip();

    let activePt: PlottedPoint | null = null;
    let pinnedPt: PlottedPoint | null = null;
    const baseRadius = this.plottedPoints.length > 450 ? 3.4 : this.plottedPoints.length > 150 ? 4.0 : 4.6;

    for (const pt of this.plottedPoints) {
      const px = toPx(pt.xVal);
      const py = toPy(pt.yVal);
      if (!isExport) {
        pt.px = px;
        pt.py = py;
      }
      if (pt.obj.id === activeId) activePt = pt;
      if (pinnedId && pt.obj.id === pinnedId) pinnedPt = pt;

      const color = this.getSuiteColor(pt.suiteGroup);
      const shape = this.getSuiteShape(pt.suiteGroup);
      ctx.globalAlpha = isLight ? 0.76 : 0.78;
      ctx.fillStyle = color;
      drawMarkerPath(ctx, shape, px, py, baseRadius);
      ctx.fill();

      if (isCvd) {
        ctx.globalAlpha = 0.85;
        ctx.strokeStyle = isLight ? 'rgba(255,255,255,0.75)' : 'rgba(9,11,16,0.75)';
        ctx.lineWidth = 0.75;
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;

    // Crosshair for hovered point (interactive mode only)
    if (!isExport && this.hoveredPoint) {
      const hp = this.hoveredPoint;
      const hpx = toPx(hp.xVal);
      const hpy = toPy(hp.yVal);

      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = isLight ? 'rgba(17, 19, 24, 0.25)' : 'rgba(244, 245, 247, 0.26)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(hpx, bounds.top);
      ctx.lineTo(hpx, bounds.bottom);
      ctx.moveTo(bounds.left, hpy);
      ctx.lineTo(bounds.right, hpy);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }

    // Highlight Pinned Reference Object (dashed cyan/teal ring)
    if (pinnedPt) {
      const rpx = toPx(pinnedPt.xVal);
      const rpy = toPy(pinnedPt.yVal);
      ctx.save();
      ctx.beginPath();
      ctx.arc(rpx, rpy, baseRadius + 6, 0, Math.PI * 2);
      ctx.setLineDash([4, 3]);
      ctx.strokeStyle = cyanColor;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.fillStyle = cyanColor;
      drawMarkerPath(ctx, this.getSuiteShape(pinnedPt.suiteGroup), rpx, rpy, baseRadius + 1.2);
      ctx.fill();
      ctx.strokeStyle = plotBgColor;
      ctx.lineWidth = 1.4;
      ctx.stroke();
      ctx.restore();
    }

    // Highlight Active Object (bold gold halo ring + glow)
    if (activePt) {
      const apx = toPx(activePt.xVal);
      const apy = toPy(activePt.yVal);
      ctx.save();
      ctx.beginPath();
      ctx.arc(apx, apy, baseRadius + 8, 0, Math.PI * 2);
      ctx.fillStyle = isLight ? 'rgba(184, 118, 0, 0.14)' : 'rgba(245, 196, 81, 0.16)';
      ctx.fill();

      ctx.beginPath();
      ctx.arc(apx, apy, baseRadius + 5.2, 0, Math.PI * 2);
      ctx.strokeStyle = goldColor;
      ctx.lineWidth = 2.2;
      ctx.stroke();

      ctx.fillStyle = goldColor;
      drawMarkerPath(ctx, this.getSuiteShape(activePt.suiteGroup), apx, apy, baseRadius + 1.4);
      ctx.fill();
      ctx.strokeStyle = plotBgColor;
      ctx.lineWidth = 1.4;
      ctx.stroke();
      ctx.restore();
    }

    // Highlight Hovered Point
    if (!isExport && this.hoveredPoint) {
      const hp = this.hoveredPoint;
      const hpx = toPx(hp.xVal);
      const hpy = toPy(hp.yVal);
      const color = this.getSuiteColor(hp.suiteGroup);

      ctx.save();
      ctx.beginPath();
      ctx.arc(hpx, hpy, baseRadius + 4.5, 0, Math.PI * 2);
      ctx.strokeStyle = inkColor;
      ctx.lineWidth = 1.8;
      ctx.stroke();

      ctx.fillStyle = color;
      drawMarkerPath(ctx, this.getSuiteShape(hp.suiteGroup), hpx, hpy, baseRadius + 1.5);
      ctx.fill();
      ctx.restore();
    }

    // Subtle in-plot legend key for Active / Pinned rings (top-left inside plot)
    {
      const lx = bounds.left + 12;
      const ly = bounds.top + 14;
      ctx.font = '500 10.5px -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif';
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';

      // Active ring swatch
      ctx.beginPath();
      ctx.arc(lx + 4, ly, 4.5, 0, Math.PI * 2);
      ctx.strokeStyle = goldColor;
      ctx.lineWidth = 1.8;
      ctx.stroke();
      ctx.fillStyle = labelColor;
      ctx.fillText('Active', lx + 13, ly);

      if (pinnedPt || this.pinnedRef) {
        const rx = lx + 64;
        ctx.beginPath();
        ctx.arc(rx + 4, ly, 4.5, 0, Math.PI * 2);
        ctx.setLineDash([2.5, 2]);
        ctx.strokeStyle = cyanColor;
        ctx.lineWidth = 1.8;
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = labelColor;
        ctx.fillText('Pinned Ref', rx + 13, ly);
      }
    }

    ctx.restore();

    // Plot border frame
    ctx.strokeStyle = axisColor;
    ctx.lineWidth = 1;
    ctx.strokeRect(bounds.left + 0.5, bounds.top + 0.5, bounds.width, bounds.height);

    // Axis titles
    ctx.fillStyle = labelColor;
    ctx.font = '600 12px -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText(preset.xLabel, bounds.left + bounds.width * 0.5, bounds.bottom + 36);

    ctx.save();
    ctx.translate(18, bounds.top + bounds.height * 0.5);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText(preset.yLabel, 0, 0);
    ctx.restore();

    // Export footer suite legend strip
    if (isExport) {
      const presentGroups = Array.from(new Set(this.plottedPoints.map((p) => p.suiteGroup)));
      let cx = bounds.left;
      const cy = cssH - 18;
      ctx.font = '500 10.5px -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      for (const grp of presentGroups) {
        const w = ctx.measureText(grp).width + 24;
        if (cx + w > bounds.right) break;
        ctx.fillStyle = this.getSuiteColor(grp);
        drawMarkerPath(ctx, this.getSuiteShape(grp), cx + 4, cy, 3.6);
        ctx.fill();
        ctx.fillStyle = labelColor;
        ctx.fillText(grp, cx + 12, cy);
        cx += w;
      }
    }
  }

  private drawPlot(): void {
    const rect = this.plotWrapEl.getBoundingClientRect();
    const cssW = Math.max(320, Math.floor(rect.width));
    const cssH = Math.max(240, Math.floor(rect.height));
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);

    const targetW = Math.round(cssW * dpr);
    const targetH = Math.round(cssH * dpr);
    if (this.canvasEl.width !== targetW || this.canvasEl.height !== targetH) {
      this.canvasEl.width = targetW;
      this.canvasEl.height = targetH;
      this.canvasEl.style.width = `${cssW}px`;
      this.canvasEl.style.height = `${cssH}px`;
    }

    const ctx = this.canvasEl.getContext('2d');
    if (!ctx) return;
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.renderScene(ctx, cssW, cssH, false);
    ctx.restore();
  }

  private findNearestPoint(mouseX: number, mouseY: number): PlottedPoint | null {
    const hitRadius = 11;
    let best: PlottedPoint | null = null;
    let bestD2 = hitRadius * hitRadius;
    const activeId = store.get().activeObject.id;

    for (const pt of this.plottedPoints) {
      const dx = pt.px - mouseX;
      const dy = pt.py - mouseY;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestD2 || (d2 <= bestD2 + 4 && pt.obj.id === activeId)) {
        bestD2 = d2;
        best = pt;
      }
    }
    return best;
  }

  private handleCanvasMove(e: MouseEvent): void {
    const rect = this.canvasEl.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const hit = this.findNearestPoint(mx, my);

    if (hit !== this.hoveredPoint) {
      this.hoveredPoint = hit;
      this.canvasEl.style.cursor = hit ? 'pointer' : 'crosshair';
      this.syncQuickActionBar();
      this.drawPlot();
    }

    if (hit) {
      this.showHoverCard(hit, rect.width, rect.height);
    } else {
      this.hideHoverCard();
    }
  }

  private handleCanvasClick(e: MouseEvent): void {
    const rect = this.canvasEl.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const hit = this.findNearestPoint(mx, my) ?? this.hoveredPoint;
    if (!hit) return;

    if (e.shiftKey) {
      e.preventDefault();
      this.pinObjectAsRef(hit.obj);
      return;
    }

    uisfx.play('select');
    if (this.opts.onSelectObject) {
      this.opts.onSelectObject(hit.obj);
    } else {
      store.selectObject(hit.obj);
    }
    this.close({ silent: true });
    this.opts.onNotify?.(`Loaded ${hit.obj.name}`, `${hit.obj.suite} | ${hit.obj.scale}`);
  }

  private pinObjectAsRef(obj: CosmicObject): void {
    uisfx.play('toggle-on');
    if (this.opts.onPinRef) {
      this.opts.onPinRef(obj);
    } else {
      this.opts.onNotify?.('Pinned comparison reference', `${obj.name} (${obj.suite})`);
    }
    this.pinnedRef = getPinnedRef();
    this.syncQuickActionBar();
    this.drawPlot();
  }

  private showHoverCard(pt: PlottedPoint, wrapW: number, wrapH: number): void {
    const obj = pt.obj;
    const isActive = obj.id === store.get().activeObject.id;
    const isPinned = this.pinnedRef?.id === obj.id;
    const logMstar = toLogMass(obj.mstar);
    const logM200 = toLogMass(obj.m200c);
    const color = this.getSuiteColor(pt.suiteGroup);

    const badges: string[] = [`<span class="se-hc-scale">${escapeHtml(obj.scale)}</span>`];
    if (isActive) badges.push(`<span class="se-hc-badge is-active">Active</span>`);
    if (isPinned) badges.push(`<span class="se-hc-badge is-ref">Pinned Ref</span>`);

    const metricsParts = [
      escapeHtml(obj.suite),
      `z = ${obj.redshift.toFixed(2)}`,
      `log M★ ${logMstar !== null ? logMstar.toFixed(2) : 'N/A'}`,
      `log M₂₀₀c ${logM200 !== null ? logM200.toFixed(2) : 'N/A'}`,
      `R₂₀₀c ${formatR200Readable(obj.r200c)}`,
      `SFR ${formatSfrReadable(obj.sfr)}`,
      `${obj.nRays ?? 0} rays`,
    ];

    this.hoverCardEl.innerHTML = `
      <div class="se-hc-head">
        <span class="se-hc-swatch" style="background:${color}" aria-hidden="true"></span>
        <span class="se-hc-title">${escapeHtml(obj.name)}</span>
        <span class="se-hc-badges">${badges.join('')}</span>
      </div>
      <div class="se-hc-metrics mono">${metricsParts.join(' | ')}</div>
      <div class="se-hc-hint">Click to load in 3D + Spectra | Shift+Click to pin as Ref</div>
    `;

    this.hoverCardEl.hidden = false;

    const cardRect = this.hoverCardEl.getBoundingClientRect();
    const cardW = Math.min(wrapW - 20, Math.max(240, cardRect.width || 340));
    const cardH = Math.max(68, cardRect.height || 78);

    const pad = 14;
    let left = pt.px + 14;
    if (left + cardW > wrapW - pad) {
      left = pt.px - cardW - 14;
    }
    left = Math.max(pad, Math.min(wrapW - cardW - pad, left));

    let top = pt.py - cardH - 12;
    if (top < pad) {
      top = pt.py + 14;
    }
    top = Math.max(pad, Math.min(wrapH - cardH - pad, top));

    this.hoverCardEl.style.left = `${Math.round(left)}px`;
    this.hoverCardEl.style.top = `${Math.round(top)}px`;
  }

  private hideHoverCard(): void {
    this.hoverCardEl.hidden = true;
  }

  private exportCsv(): void {
    const header = [
      'id',
      'name',
      'scale',
      'suite',
      'redshift',
      'log10_m200c_msun',
      'log10_mstar_msun',
      'r200c_kpc',
      'sfr_msun_yr',
      'n_rays',
    ];
    const rows = [header.join(',')];
    for (const pt of this.plottedPoints) {
      const o = pt.obj;
      const lm200 = toLogMass(o.m200c);
      const lmstar = toLogMass(o.mstar);
      rows.push(
        [
          escapeCsvCell(o.id),
          escapeCsvCell(o.name),
          escapeCsvCell(o.scale),
          escapeCsvCell(o.suite),
          o.redshift.toFixed(3),
          lm200 !== null ? lm200.toFixed(4) : '',
          lmstar !== null ? lmstar.toFixed(4) : '',
          typeof o.r200c === 'number' && Number.isFinite(o.r200c) ? o.r200c.toFixed(3) : '',
          typeof o.sfr === 'number' && Number.isFinite(o.sfr) ? o.sfr.toFixed(4) : '',
          o.nRays ?? '',
        ].join(','),
      );
    }

    const csv = `${rows.join('\n')}\n`;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `cgs_scaling_${this.presetId}_${this.scaleFilter.toLowerCase()}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    uisfx.play('click');
    this.opts.onNotify?.('Exported scaling sample CSV', `${this.plottedPoints.length} objects`);
  }

  private async copyApjLatex(): Promise<void> {
    const preset = PRESET_MAP[this.presetId];
    const bySuite = new Map<string, CosmicObject[]>();
    for (const pt of this.plottedPoints) {
      const list = bySuite.get(pt.suiteGroup) ?? [];
      list.push(pt.obj);
      bySuite.set(pt.suiteGroup, list);
    }

    const lines: string[] = [
      '\\begin{deluxetable*}{lrrrrrr}',
      '\\tablecaption{Cosmic Gas Studio Cross-Suite Sample Summary (' +
        escapeLatex(preset.title) +
        '; Scale: ' +
        escapeLatex(this.scaleFilter) +
        ')}',
      '\\tablehead{',
      '  \\colhead{Suite} & \\colhead{$N$} & \\colhead{Med. $\\log M_{200\\mathrm{c}}$} & \\colhead{Med. $\\log M_{\\star}$} & \\colhead{Med. $R_{200\\mathrm{c}}$} & \\colhead{Med. SFR} & \\colhead{Total Rays} \\\\',
      '  \\colhead{} & \\colhead{} & \\colhead{($M_\\odot$)} & \\colhead{($M_\\odot$)} & \\colhead{(kpc)} & \\colhead{($M_\\odot\\,\\mathrm{yr}^{-1}$)} & \\colhead{}',
      '}',
      '\\startdata',
    ];

    const entries = Array.from(bySuite.entries()).sort((a, b) => b[1].length - a[1].length);
    for (const [grp, objs] of entries) {
      const m200s = objs.map((o) => toLogMass(o.m200c)).filter((v): v is number => v !== null);
      const mstars = objs.map((o) => toLogMass(o.mstar)).filter((v): v is number => v !== null);
      const r200s = objs
        .map((o) => o.r200c)
        .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0);
      const sfrs = objs
        .map((o) => o.sfr)
        .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
      const totalRays = objs.reduce((acc, o) => acc + (o.nRays ?? 0), 0);

      const medM200 = computeMedian(m200s);
      const medMstar = computeMedian(mstars);
      const medR200 = computeMedian(r200s);
      const medSfr = computeMedian(sfrs);

      lines.push(
        `  ${escapeLatex(grp)} & ${objs.length} & ${medM200 !== null ? medM200.toFixed(2) : '--'} & ${medMstar !== null ? medMstar.toFixed(2) : '--'} & ${medR200 !== null ? medR200.toFixed(1) : '--'} & ${medSfr !== null ? medSfr.toFixed(2) : '--'} & ${totalRays} \\\\`,
      );
    }

    lines.push('\\enddata');
    lines.push(
      `\\tablecomments{Exported from Cosmic Gas Studio Catalog Scaling Explorer ($N = ${this.plottedPoints.length}$ plotted / ${this.filteredCount} filtered).}`,
    );
    lines.push('\\end{deluxetable*}');

    const ok = await copyTextSafe(`${lines.join('\n')}\n`);
    uisfx.play(ok ? 'select' : 'click');
    this.opts.onNotify?.(
      ok ? 'Copied ApJ LaTeX table' : 'ApJ LaTeX table generated',
      `${entries.length} suites | ${this.plottedPoints.length} objects`,
    );
  }

  private exportPng(): void {
    const outW = 1120;
    const outH = 680;
    const scale = 2;
    const canvas = document.createElement('canvas');
    canvas.width = outW * scale;
    canvas.height = outH * scale;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.scale(scale, scale);
    this.renderScene(ctx, outW, outH, true);

    const dataUrl = canvas.toDataURL('image/png');
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = `cgs_scaling_${this.presetId}_${this.scaleFilter.toLowerCase()}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    uisfx.play('click');
    this.opts.onNotify?.('Saved scaling plot PNG', `${outW * scale}x${outH * scale}px`);
  }
}
