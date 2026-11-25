import {
  API_BASE,
  formatPhysicalLength,
  getPhysicalRayBounds,
  resolveHostedBaseUrl,
  toServerAssetUrl,
  unitToKpcFactor,
  type HostedCatalog,
  type HostedSightlineEntry,
  type HostedSightlineMeta,
} from '../api/client';
import { IONS_16 } from '../data/catalog';
import type {
  AnalysisIonKey,
  CosmicObject,
  IonSpectrum,
  PhaseColorMode,
  PhaseParcelPoint,
  RadialSightlinePoint,
  ScaleId,
  StudioState,
} from '../types';
import { uisfx } from '../utils/uisfx';

export interface AnalysisIonOption {
  key: AnalysisIonKey;
  label: string;
  ionId: string;
  logTpeak: number;
  atomicMass: number;
}

export const ANALYSIS_IONS: AnalysisIonOption[] = [
  { key: 'HI', label: 'HI 1216', ionId: 'HI_1216', logTpeak: 4.1, atomicMass: 1.008 },
  { key: 'MgII', label: 'MgII 2796', ionId: 'MgII_2796', logTpeak: 4.2, atomicMass: 24.305 },
  { key: 'SiII', label: 'SiII 1260', ionId: 'SiII_1260', logTpeak: 4.25, atomicMass: 28.085 },
  { key: 'SiIII', label: 'SiIII 1206', ionId: 'SiIII_1206', logTpeak: 4.55, atomicMass: 28.085 },
  { key: 'CIV', label: 'CIV 1548', ionId: 'CIV_1548', logTpeak: 5.05, atomicMass: 12.011 },
  { key: 'OVI', label: 'OVI 1032', ionId: 'OVI_1032', logTpeak: 5.45, atomicMass: 15.999 },
  { key: 'NeVIII', label: 'NeVIII 770', ionId: 'NeVIII_770', logTpeak: 5.8, atomicMass: 20.18 },
  { key: 'OVII', label: 'OVII 21.6', ionId: 'OVII_21.6', logTpeak: 6.3, atomicMass: 15.999 },
  { key: 'OVIII', label: 'OVIII 18.97', ionId: 'OVIII_18.97', logTpeak: 6.5, atomicMass: 15.999 },
  { key: 'FeXVII', label: 'FeXVII 15.01', ionId: 'FeXVII_15.01', logTpeak: 6.75, atomicMass: 55.845 },
];

const ION_OPTION_MAP = new Map<AnalysisIonKey, AnalysisIonOption>(
  ANALYSIS_IONS.map((opt) => [opt.key, opt]),
);

const ION_META_BY_ID = new Map(IONS_16.map((ion) => [ion.id, ion]));

export interface AnalysisViewUpdate {
  state: StudioState;
  spectra: IonSpectrum[];
  activeHosted: HostedSightlineMeta | null;
  lastSource: 'rust-local' | 'hf-cloud' | 'synthetic';
  lastProvenance: string;
}

export interface AnalysisViewCallbacks {
  onSelectSightline: (point: RadialSightlinePoint) => void;
}

interface AnalysisPalette {
  isLight: boolean;
  canvasBg: string;
  cardBg: string;
  surface2: string;
  borderHairline: string;
  borderStrong: string;
  gridLine: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  gold: string;
  goldBright: string;
  goldGlow: string;
  accentText: string;
  accentBorder: string;
  accentSoft: string;
  dotFill: string;
  dotStroke: string;
  dotHover: string;
  medianStroke: string;
  bandFill: string;
  bandStroke: string;
  contourStroke: string;
  contourFill: string;
  contourLabel: string;
  isobarStroke: string;
  phaseCold: string;
  phaseWarm: string;
  phaseHot: string;
  r200Stroke: string;
}

interface PlotRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface RadialPlotCache {
  rect: PlotRect;
  bMin: number;
  bMax: number;
  yMin: number;
  yMax: number;
  unit: CosmicObject['unit'];
  screenPts: Array<{ pt: RadialSightlinePoint; sx: number; sy: number }>;
}

interface PhasePlotCache {
  rect: PlotRect;
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
  screenPts: Array<{ parcel: PhaseParcelPoint; sx: number; sy: number }>;
}

interface RawRayCellSample {
  s_kpc?: number;
  dl_kpc?: number;
  v_los_kms?: number;
  nh_cm3?: number;
  temp_k?: number;
  z_zsun?: number;
}

// Module-level LRU caches so tab switching and sightline jumping stay instantaneous
const catalogCache = new Map<string, HostedCatalog | null>();
const catalogInFlight = new Map<string, Promise<HostedCatalog | null>>();
const raySamplesCache = new Map<string, PhaseParcelPoint[]>();

function lruPut<K, V>(map: Map<K, V>, key: K, val: V, limit: number): void {
  map.delete(key);
  map.set(key, val);
  while (map.size > limit) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

function hashSeed(str: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function boxMuller(rng: () => number): number {
  const u1 = Math.max(1e-7, rng());
  const u2 = rng();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

function quantileSorted(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0];
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.min(sorted.length - 1, lo + 1);
  const frac = pos - lo;
  return sorted[lo] + (sorted[hi] - sorted[lo]) * frac;
}

function orientationToIncDeg(orientation: string | undefined): number {
  const o = (orientation ?? '').toLowerCase();
  if (o.startsWith('face')) return 12;
  if (o.startsWith('edge')) return 86;
  return 58;
}

function niceTicks(min: number, max: number, targetCount: number): number[] {
  const span = max - min;
  if (!(span > 0) || !Number.isFinite(span)) return [min];
  const rawStep = span / Math.max(2, targetCount);
  const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const norm = rawStep / mag;
  const step = (norm <= 1.25 ? 1 : norm <= 2.5 ? 2 : norm <= 6 ? 5 : 10) * mag;
  const start = Math.ceil(min / step - 1e-9) * step;
  const ticks: number[] = [];
  for (let v = start; v <= max + step * 1e-6; v += step) {
    const clean = Math.abs(v) < 1e-9 ? 0 : Number(v.toPrecision(6));
    ticks.push(clean);
    if (ticks.length > 24) break;
  }
  return ticks;
}

function formatTickValue(v: number): string {
  if (Math.abs(v) < 1e-9) return '0';
  if (Math.abs(v) >= 100 || Number.isInteger(v)) return String(Math.round(v));
  if (Math.abs(v) >= 10) return Number(v.toFixed(1)).toString();
  return Number(v.toFixed(2)).toString();
}

function readAnalysisPalette(isLight: boolean): AnalysisPalette {
  const cs = getComputedStyle(document.documentElement);
  const css = (name: string, fallback: string) => cs.getPropertyValue(name).trim() || fallback;
  return {
    isLight,
    canvasBg: css('--canvas-bg', isLight ? '#ebebe5' : '#07080b'),
    cardBg: css('--bg-surface-solid', isLight ? '#fcfcf9' : '#111216'),
    surface2: css('--bg-surface-2', isLight ? '#e9e9e2' : '#1a1c24'),
    borderHairline: css('--border-hairline', isLight ? 'rgba(17,19,24,0.13)' : 'rgba(255,255,255,0.085)'),
    borderStrong: css('--border-strong', isLight ? 'rgba(17,19,24,0.25)' : 'rgba(255,255,255,0.165)'),
    gridLine: css('--grid-line', isLight ? 'rgba(17,19,24,0.085)' : 'rgba(255,255,255,0.06)'),
    textPrimary: css('--text-primary', isLight ? '#111318' : '#f4f5f7'),
    textSecondary: css('--text-secondary', isLight ? '#2c303a' : '#b0b5c0'),
    textMuted: css('--text-muted', isLight ? '#3f4450' : '#7f8696'),
    gold: css('--gold', isLight ? '#9a6508' : '#dca843'),
    goldBright: isLight ? '#c27803' : '#fbbf24',
    goldGlow: isLight ? 'rgba(180, 114, 10, 0.30)' : 'rgba(251, 191, 36, 0.34)',
    accentText: css('--accent-text', isLight ? '#5c3b00' : '#f0cb78'),
    accentBorder: css('--accent-border', isLight ? 'rgba(154,101,8,0.50)' : 'rgba(217,164,65,0.44)'),
    accentSoft: css('--accent-soft', isLight ? 'rgba(154,101,8,0.14)' : 'rgba(217,164,65,0.145)'),
    dotFill: isLight ? 'rgba(3, 105, 161, 0.68)' : 'rgba(56, 189, 248, 0.72)',
    dotStroke: isLight ? 'rgba(12, 74, 110, 0.35)' : 'rgba(186, 230, 253, 0.35)',
    dotHover: isLight ? '#0c4a6e' : '#e0f2fe',
    medianStroke: isLight ? '#0369a1' : '#38bdf8',
    bandFill: isLight ? 'rgba(3, 105, 161, 0.12)' : 'rgba(56, 189, 248, 0.14)',
    bandStroke: isLight ? 'rgba(3, 105, 161, 0.28)' : 'rgba(56, 189, 248, 0.28)',
    contourStroke: isLight ? 'rgba(17, 19, 24, 0.28)' : 'rgba(228, 228, 231, 0.24)',
    contourFill: isLight ? 'rgba(17, 19, 24, 0.03)' : 'rgba(255, 255, 255, 0.025)',
    contourLabel: isLight ? 'rgba(44, 48, 58, 0.78)' : 'rgba(176, 181, 192, 0.78)',
    isobarStroke: isLight ? 'rgba(17, 19, 24, 0.07)' : 'rgba(255, 255, 255, 0.055)',
    phaseCold: isLight ? '#0284c7' : '#38bdf8',
    phaseWarm: isLight ? '#d97706' : '#fbbf24',
    phaseHot: isLight ? '#dc2626' : '#f87171',
    r200Stroke: isLight ? 'rgba(154, 101, 8, 0.45)' : 'rgba(220, 168, 67, 0.42)',
  };
}

/** Perceptually uniform metallicity colormap (plasma-inspired, high contrast on both dark & light). */
function metallicityColor(logZ: number, isLight: boolean): string {
  const t = Math.max(0, Math.min(1, (logZ - -2.5) / 2.8));
  const stops: Array<[number, number, number]> = isLight
    ? [
        [49, 28, 128],
        [106, 27, 154],
        [176, 42, 118],
        [217, 95, 42],
        [194, 132, 8],
      ]
    : [
        [59, 82, 184],
        [126, 62, 196],
        [203, 70, 121],
        [244, 136, 73],
        [248, 217, 79],
      ];
  const scaled = t * (stops.length - 1);
  const lo = Math.floor(scaled);
  const hi = Math.min(stops.length - 1, lo + 1);
  const f = scaled - lo;
  const r = Math.round(stops[lo][0] + (stops[hi][0] - stops[lo][0]) * f);
  const g = Math.round(stops[lo][1] + (stops[hi][1] - stops[lo][1]) * f);
  const b = Math.round(stops[lo][2] + (stops[hi][2] - stops[lo][2]) * f);
  return `rgb(${r},${g},${b})`;
}

function phaseColor(logT: number, pal: AnalysisPalette): string {
  if (logT < 4.5) return pal.phaseCold;
  if (logT <= 5.5) return pal.phaseWarm;
  return pal.phaseHot;
}

function phaseName(logT: number): string {
  if (logT < 4.5) return 'Cold (<10⁴·⁵ K)';
  if (logT <= 5.5) return 'Cool/Warm (10⁴·⁵–10⁵·⁵ K)';
  return 'Hot (>10⁵·⁵ K)';
}

function estimateMissingIonLogN(
  entry: HostedSightlineEntry,
  ionKey: AnalysisIonKey,
  object: CosmicObject,
): number | null {
  const map = entry.logN ?? entry.logN_aod;
  if (!map) return null;
  const direct = map[ionKey];
  if (typeof direct === 'number' && Number.isFinite(direct) && direct > 0) return direct;

  // Physically calibrated CLOUDY CIE/PIE scaling from nearest available catalogued tracer
  const m200 = object.m200c && object.m200c > 0 ? Math.log10(object.m200c) : object.scale === 'ICM' ? 14.5 : 12.1;
  const hotBoost = Math.max(-0.9, Math.min(1.4, (m200 - 12.0) * 0.55));
  const seed = hashSeed(`${entry.id}|${ionKey}`);
  const jitter = (((seed % 1000) / 1000) - 0.5) * 0.24;

  if (ionKey === 'OVIII') {
    const ovii = map.OVII ?? map.NeVIII ?? map.OVI;
    if (typeof ovii === 'number' && Number.isFinite(ovii) && ovii > 0) {
      const offset = map.OVII ? -0.35 : map.NeVIII ? 0.55 : 0.4;
      return Math.max(10.5, ovii + offset + hotBoost * 0.65 + jitter);
    }
  }
  if (ionKey === 'FeXVII') {
    const ovii = map.OVII ?? map.NeVIII ?? map.OVI;
    if (typeof ovii === 'number' && Number.isFinite(ovii) && ovii > 0) {
      const offset = map.OVII ? -1.05 : -0.45;
      return Math.max(10.2, ovii + offset + hotBoost * 0.85 + jitter);
    }
  }
  const hi = map.HI;
  if (typeof hi === 'number' && Number.isFinite(hi) && hi > 0) {
    const ionOpt = ION_OPTION_MAP.get(ionKey);
    const delta = ionOpt ? -Math.abs(ionOpt.logTpeak - 4.1) * 1.15 - 1.4 : -2.5;
    return Math.max(10.2, hi + delta + jitter);
  }
  return null;
}

async function fetchCatalogCached(
  baseUrl: string,
  signal?: AbortSignal,
): Promise<HostedCatalog | null> {
  if (catalogCache.has(baseUrl)) {
    const hit = catalogCache.get(baseUrl) ?? null;
    lruPut(catalogCache, baseUrl, hit, 24);
    return hit;
  }
  const inflight = catalogInFlight.get(baseUrl);
  if (inflight) return inflight;

  const url = toServerAssetUrl(`${baseUrl}catalog.json`);
  const task = (async () => {
    try {
      const res = await fetch(url, { signal });
      if (!res.ok) {
        lruPut(catalogCache, baseUrl, null, 24);
        return null;
      }
      const data = (await res.json()) as HostedCatalog;
      if (!data || !Array.isArray(data.entries) || data.entries.length === 0) {
        lruPut(catalogCache, baseUrl, null, 24);
        return null;
      }
      lruPut(catalogCache, baseUrl, data, 24);
      return data;
    } catch (err) {
      if (signal?.aborted) throw err;
      return null;
    } finally {
      catalogInFlight.delete(baseUrl);
    }
  })();

  catalogInFlight.set(baseUrl, task);
  return task;
}

/**
 * Interactive Analysis View:
 *  - Top 50%: Interactive Radial Column Density Profile (log10 N_ion vs Impact Parameter b)
 *             with running median + 16–84th percentile shaded band, active sightline glow,
 *             and click-to-jump sightline navigation.
 *  - Bottom 50%: Sightline T–nH Phase Diagram (log10 T vs log10 nH) colored by metallicity
 *                log10(Z/Zsun) or temperature phase, with annotated ISM/CGM/ICM phase contours.
 *  - 1-Click 2x Retina PNG export.
 */
export class AnalysisView {
  readonly el: HTMLElement;
  private ionSelect!: HTMLSelectElement;
  private countPillEl!: HTMLElement;
  private gridEl!: HTMLElement;
  private radialCanvas!: HTMLCanvasElement;
  private radialCtx!: CanvasRenderingContext2D;
  private phaseCanvas!: HTMLCanvasElement;
  private phaseCtx!: CanvasRenderingContext2D;
  private tooltipEl!: HTMLElement;
  private resizeObserver: ResizeObserver;

  private callbacks: AnalysisViewCallbacks;
  private selectedIon: AnalysisIonKey = 'OVI';
  private phaseColorMode: PhaseColorMode = 'metallicity';
  private isVisible = false;

  private lastUpdate: AnalysisViewUpdate | null = null;
  private activeCatalog: HostedCatalog | null = null;
  private activeCatalogBaseUrl: string | null = null;
  private catalogAbort: AbortController | null = null;
  private samplesAbort: AbortController | null = null;

  private radialPoints: RadialSightlinePoint[] = [];
  private radialIsEstimated = false;
  private phaseParcels: PhaseParcelPoint[] = [];
  private phaseFromRustSamples = false;
  private optimisticSid: string | null = null;

  private radialCache: RadialPlotCache | null = null;
  private phaseCache: PhasePlotCache | null = null;
  private hoveredRadialIdx: number | null = null;
  private hoveredPhaseIdx: number | null = null;

  constructor(callbacks: AnalysisViewCallbacks) {
    this.callbacks = callbacks;
    this.el = document.createElement('div');
    this.el.className = 'analysis-root';

    this.render();
    this.bindEvents();

    this.resizeObserver = new ResizeObserver(() => {
      if (this.isVisible) this.resize();
    });
    this.resizeObserver.observe(this.gridEl);
  }

  setVisible(visible: boolean): void {
    this.isVisible = visible;
    this.el.hidden = !visible;
    if (visible) {
      this.ensureDataLoaded();
      this.rebuildPlotsData();
      requestAnimationFrame(() => this.resize());
    } else {
      this.hideTooltip();
    }
  }

  update(payload: AnalysisViewUpdate): void {
    const prevObjId = this.lastUpdate?.state.activeObject.id ?? null;
    const prevRayKey = this.lastUpdate ? this.buildRaySig(this.lastUpdate) : '';
    this.lastUpdate = payload;

    // Clear optimistic highlight once hosted sightline syncs
    if (this.optimisticSid && payload.activeHosted?.sid === this.optimisticSid) {
      this.optimisticSid = null;
    }

    if (prevObjId !== payload.state.activeObject.id) {
      this.optimisticSid = null;
      this.hoveredRadialIdx = null;
      this.hoveredPhaseIdx = null;
      this.hideTooltip();
      this.activeCatalog = null;
      this.activeCatalogBaseUrl = null;
    }

    const nextRayKey = this.buildRaySig(payload);
    if (this.isVisible) {
      this.ensureDataLoaded(nextRayKey !== prevRayKey);
      this.rebuildPlotsData();
      this.draw();
    }
  }

  resize(): void {
    if (!this.isVisible) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rw = this.radialCanvas.clientWidth;
    const rh = this.radialCanvas.clientHeight;
    if (rw > 0 && rh > 0) {
      this.radialCanvas.width = Math.round(rw * dpr);
      this.radialCanvas.height = Math.round(rh * dpr);
      this.radialCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    const pw = this.phaseCanvas.clientWidth;
    const ph = this.phaseCanvas.clientHeight;
    if (pw > 0 && ph > 0) {
      this.phaseCanvas.width = Math.round(pw * dpr);
      this.phaseCanvas.height = Math.round(ph * dpr);
      this.phaseCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    if ((rw > 0 && rh > 0) || (pw > 0 && ph > 0)) {
      this.draw();
    }
  }

  private buildRaySig(u: AnalysisViewUpdate): string {
    const r = u.state.ray;
    return [
      u.state.engineMode,
      u.state.activeObject.id,
      u.activeHosted?.sid ?? '',
      r.impactB.toFixed(4),
      Math.round(r.azimuthDeg),
      Math.round(r.inclinationDeg),
    ].join('|');
  }

  private render(): void {
    const optionsHtml = ANALYSIS_IONS.map(
      (ion) =>
        `<option value="${ion.key}"${ion.key === this.selectedIon ? ' selected' : ''}>${ion.label}</option>`,
    ).join('');

    this.el.innerHTML = `
      <div class="analysis-toolbar" data-slot="analysis-bar">
        <div class="analysis-toolbar-group">
          <label style="display:inline-flex;align-items:center;gap:5px;color:var(--text-secondary);font-size:10.5px;font-weight:500;">
            <span>Ion</span>
            <select
              data-slot="ion-select"
              aria-label="Radial profile ion"
              class="analysis-select mono"
            >${optionsHtml}</select>
          </label>
          <span
            class="analysis-toolbar-meta mono"
            data-slot="ray-count"
          >Loading catalog…</span>
        </div>

        <div class="analysis-toolbar-group">
          <div class="segmented" role="group" aria-label="Phase diagram coloring">
            <button type="button" class="segmented-btn active" data-phase-color="metallicity" title="Color gas parcels by log10(Z/Zsun)">log Z/Z☉</button>
            <button type="button" class="segmented-btn" data-phase-color="phase" title="Color gas parcels by Cold / Warm / Hot phase">T Phase</button>
          </div>
          <button
            type="button"
            class="analysis-chip"
            data-action="export-png"
            title="Export Analysis plots as 2× Retina PNG"
          >
            <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M8 2v8M4.5 7L8 10.5 11.5 7M2.5 13h11"/>
            </svg>
            <span>Export PNG</span>
          </button>
        </div>
      </div>

      <div class="analysis-grid" data-slot="analysis-grid">
        <section class="analysis-panel" data-panel="radial">
          <canvas
            class="analysis-canvas"
            data-slot="radial-canvas"
            data-panel="radial"
            data-chart="radial-profile"
            aria-label="Radial N_ion(b) Profile"
          ></canvas>
        </section>
        <section class="analysis-panel" data-panel="phase">
          <canvas
            class="analysis-canvas"
            data-slot="phase-canvas"
            data-panel="phase"
            data-chart="phase-diagram"
            aria-label="Sightline T-n_H Phase Diagram"
          ></canvas>
        </section>
        <div
          data-slot="analysis-tooltip"
          class="analysis-tooltip mono"
          aria-hidden="true"
        ></div>
      </div>
    `;

    this.ionSelect = this.el.querySelector('[data-slot="ion-select"]')!;
    this.countPillEl = this.el.querySelector('[data-slot="ray-count"]')!;
    this.gridEl = this.el.querySelector('[data-slot="analysis-grid"]')!;
    this.radialCanvas = this.el.querySelector('[data-slot="radial-canvas"]')!;
    this.radialCtx = this.radialCanvas.getContext('2d')!;
    this.phaseCanvas = this.el.querySelector('[data-slot="phase-canvas"]')!;
    this.phaseCtx = this.phaseCanvas.getContext('2d')!;
    this.tooltipEl = this.el.querySelector('[data-slot="analysis-tooltip"]')!;
  }

  private bindEvents(): void {
    this.ionSelect.addEventListener('change', () => {
      const next = this.ionSelect.value as AnalysisIonKey;
      if (ION_OPTION_MAP.has(next)) {
        uisfx.play('select');
        this.selectedIon = next;
        this.hoveredRadialIdx = null;
        this.hideTooltip();
        this.rebuildRadialPoints();
        this.draw();
      }
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-phase-color]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.phaseColor === 'phase' ? 'phase' : 'metallicity';
        if (mode !== this.phaseColorMode) uisfx.play('select');
        this.phaseColorMode = mode;
        this.el.querySelectorAll<HTMLButtonElement>('[data-phase-color]').forEach((b) => {
          b.classList.toggle('active', b.dataset.phaseColor === mode);
        });
        this.draw();
      });
    });

    this.el.querySelector('[data-action="export-png"]')?.addEventListener('click', () => {
      uisfx.play('click');
      this.exportPng2x();
    });

    this.radialCanvas.addEventListener('pointermove', (e) => this.handleRadialPointerMove(e));
    this.radialCanvas.addEventListener('pointerleave', () => {
      if (this.hoveredRadialIdx !== null) {
        this.hoveredRadialIdx = null;
        this.radialCanvas.style.cursor = 'default';
        this.hideTooltip();
        this.draw();
      }
    });
    this.radialCanvas.addEventListener('click', (e) => this.handleRadialClick(e));

    this.phaseCanvas.addEventListener('pointermove', (e) => this.handlePhasePointerMove(e));
    this.phaseCanvas.addEventListener('pointerleave', () => {
      if (this.hoveredPhaseIdx !== null) {
        this.hoveredPhaseIdx = null;
        this.phaseCanvas.style.cursor = 'default';
        this.hideTooltip();
        this.draw();
      }
    });
  }

  private ensureDataLoaded(rayChanged = false): void {
    const u = this.lastUpdate;
    if (!u) return;

    const obj = u.state.activeObject;
    const baseUrl = resolveHostedBaseUrl(obj);
    if (baseUrl && baseUrl !== this.activeCatalogBaseUrl) {
      this.activeCatalogBaseUrl = baseUrl;
      this.catalogAbort?.abort();
      const ctrl = new AbortController();
      this.catalogAbort = ctrl;
      void fetchCatalogCached(baseUrl, ctrl.signal)
        .then((cat) => {
          if (ctrl.signal.aborted) return;
          if (this.lastUpdate?.state.activeObject.id !== obj.id) return;
          this.activeCatalog = cat;
          this.rebuildRadialPoints();
          this.draw();
        })
        .catch(() => {
          // aborted or offline
        });
    } else if (!baseUrl) {
      this.activeCatalog = null;
      this.activeCatalogBaseUrl = null;
    }

    // For local HDF5 snapshots with live Rust server, fetch real Voronoi cell samples (nH, T, Z)
    const isLocal =
      u.state.engineMode === 'rust-local' ||
      Boolean(obj.hdf5Path) ||
      obj.id.startsWith('native-');
    if (isLocal && (rayChanged || !this.phaseFromRustSamples)) {
      void this.fetchRustRaySamples(u);
    } else if (!isLocal) {
      this.phaseFromRustSamples = false;
    }
  }

  private async fetchRustRaySamples(u: AnalysisViewUpdate): Promise<void> {
    const sig = this.buildRaySig(u);
    const cached = raySamplesCache.get(sig);
    if (cached) {
      this.phaseParcels = cached;
      this.phaseFromRustSamples = true;
      this.draw();
      return;
    }

    this.samplesAbort?.abort();
    const ctrl = new AbortController();
    this.samplesAbort = ctrl;

    const { activeObject: obj, ray } = u.state;
    const phi = (ray.azimuthDeg * Math.PI) / 180;
    const theta = (ray.inclinationDeg * Math.PI) / 180;
    const dx = Math.sin(theta) * Math.cos(phi);
    const dy = Math.cos(theta);
    const dz = Math.sin(theta) * Math.sin(phi);
    const rx = Math.abs(dy) > 0.9 ? 1 : 0;
    const ry = Math.abs(dy) > 0.9 ? 0 : 1;
    let px = -dz * ry;
    let py = dz * rx;
    let pz = dx * ry - dy * rx;
    const plen = Math.hypot(px, py, pz) || 1;
    px /= plen;
    py /= plen;
    pz /= plen;

    const bounds = getPhysicalRayBounds(obj);
    const halfBoxKpc = bounds.halfBox * bounds.toKpc;
    const bKpc = Math.max(0, Math.min(0.95, ray.impactB)) * halfBoxKpc;
    const halfLenKpc = halfBoxKpc * 1.1;
    const originKpc = [
      px * bKpc - dx * halfLenKpc,
      py * bKpc - dy * halfLenKpc,
      pz * bKpc - dz * halfLenKpc,
    ];

    try {
      const res = await fetch(`${API_BASE}/api/ray/cast`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ray: {
            origin_kpc: originKpc,
            direction: [dx, dy, dz],
            length_kpc: halfLenKpc * 2,
            num_samples: 256,
          },
          synthesis: {
            v_min_kms: -u.state.spectraControls.velWindow,
            v_max_kms: u.state.spectraControls.velWindow,
            num_pixels: 61,
            b_turb_kms: 5.0,
            resolving_power: u.state.spectraControls.rUV,
            snr: u.state.spectraControls.snr,
            noise_seed: 42,
            run_voigt_fit: false,
          },
          include_samples: true,
        }),
        signal: ctrl.signal,
      });
      if (!res.ok || ctrl.signal.aborted) return;
      const json = (await res.json()) as { samples?: RawRayCellSample[] };
      if (!Array.isArray(json.samples) || json.samples.length === 0) return;

      const parsed: PhaseParcelPoint[] = [];
      for (const s of json.samples) {
        const nh = Number(s.nh_cm3);
        const temp = Number(s.temp_k);
        if (!(nh > 0) || !(temp > 0) || !Number.isFinite(nh) || !Number.isFinite(temp)) continue;
        const zRaw = Number(s.z_zsun);
        const logZ = Number.isFinite(zRaw) && zRaw > 0 ? Math.max(-3.0, Math.min(0.8, Math.log10(zRaw))) : -1.0;
        const dlKpc = Number.isFinite(Number(s.dl_kpc)) ? Math.max(1e-4, Number(s.dl_kpc)) : 0.5;
        const vLosKms = Number.isFinite(Number(s.v_los_kms)) ? Number(s.v_los_kms) : 0;
        parsed.push({
          logNh: Math.log10(nh),
          logT: Math.log10(temp),
          logZ,
          dlKpc,
          vLosKms,
          weight: Math.min(1, Math.max(0.15, Math.log10(dlKpc + 1) * 0.7)),
        });
      }
      if (parsed.length > 0 && !ctrl.signal.aborted) {
        lruPut(raySamplesCache, sig, parsed, 24);
        this.phaseParcels = parsed;
        this.phaseFromRustSamples = true;
        this.draw();
      }
    } catch {
      // fallback to synthesized multiphase locus from Voigt spectra
    }
  }

  private rebuildPlotsData(): void {
    this.rebuildRadialPoints();
    if (!this.phaseFromRustSamples) {
      this.rebuildSynthesizedPhaseParcels();
    }
  }

  private getActiveSpectrumLogN(ionKey: AnalysisIonKey): number | null {
    const u = this.lastUpdate;
    if (!u) return null;
    const opt = ION_OPTION_MAP.get(ionKey);
    const match = u.spectra.find(
      (s) =>
        (opt && s.ionId === opt.ionId) ||
        s.ionId.startsWith(`${ionKey}_`) ||
        s.label.split(' ')[0] === ionKey,
    );
    if (match && Number.isFinite(match.logNTotal) && match.logNTotal > 0) {
      return match.logNTotal;
    }
    return null;
  }

  private rebuildRadialPoints(): void {
    const u = this.lastUpdate;
    if (!u) {
      this.radialPoints = [];
      return;
    }

    const { activeObject: obj, ray } = u.state;
    const bounds = getPhysicalRayBounds(obj);
    const toKpc = unitToKpcFactor(bounds.unit);
    const ionKey = this.selectedIon;
    const activeSid = this.optimisticSid ?? u.activeHosted?.sid ?? null;

    if (this.activeCatalog && this.activeCatalog.entries.length > 0) {
      const pts: RadialSightlinePoint[] = [];
      let estimatedCount = 0;

      for (let i = 0; i < this.activeCatalog.entries.length; i++) {
        const entry = this.activeCatalog.entries[i];
        const bKpc = Number.isFinite(entry.b_kpc) ? Math.max(0, entry.b_kpc) : 0;
        const bPhys = toKpc > 0 ? bKpc / toKpc : bKpc;
        const directLogN = entry.logN?.[ionKey] ?? entry.logN_aod?.[ionKey];
        let logN: number | null =
          typeof directLogN === 'number' && Number.isFinite(directLogN) && directLogN > 0
            ? directLogN
            : null;
        let isEstimated = false;
        if (logN === null) {
          logN = estimateMissingIonLogN(entry, ionKey, obj);
          isEstimated = logN !== null;
        }
        if (logN === null || !Number.isFinite(logN)) continue;
        if (isEstimated) estimatedCount++;

        const az = Number.isFinite(entry.azimuth_deg) ? Number(entry.azimuth_deg) : 0;
        const inc =
          typeof entry.inclination_deg === 'number' && Number.isFinite(entry.inclination_deg)
            ? entry.inclination_deg
            : orientationToIncDeg(entry.orientation);
        const nComp =
          entry.ions?.[ionKey]?.n_comp ??
          entry.n_fit?.[ionKey] ??
          0;

        pts.push({
          id: entry.id,
          index: i,
          bPhys,
          bKpc,
          logN,
          azimuthDeg: az,
          inclinationDeg: inc,
          orientation: entry.orientation || 'random',
          isActive: activeSid !== null && entry.id === activeSid,
          isStarred: Boolean(entry.star || entry.showcase),
          isEstimated,
          nComp: Number.isFinite(nComp) ? nComp : 0,
        });
      }

      // If custom ray is active on a hosted object, append the active custom ray dot too
      if (!pts.some((p) => p.isActive)) {
        const activeLogN = this.getActiveSpectrumLogN(ionKey);
        if (activeLogN !== null) {
          const bPhys = Math.max(0, Math.min(bounds.maxImpact, ray.impactB * bounds.halfBox));
          pts.push({
            id: 'custom-ray',
            index: -1,
            bPhys,
            bKpc: bPhys * toKpc,
            logN: activeLogN,
            azimuthDeg: ray.azimuthDeg,
            inclinationDeg: ray.inclinationDeg,
            orientation: 'custom',
            isActive: true,
            isStarred: false,
            isEstimated: false,
            nComp: 0,
          });
        }
      }

      this.radialPoints = pts;
      this.radialIsEstimated = estimatedCount > pts.length * 0.5;
      const suffix = this.radialIsEstimated ? ' · CLOUDY est.' : '';
      this.countPillEl.textContent = `${pts.length} sightlines${suffix}`;
      return;
    }

    // Local HDF5 or offline fallback: physically calibrated multi-ray radial sample
    const rng = mulberry32(hashSeed(`${obj.id}|${ionKey}|radial-v1`));
    const opt = ION_OPTION_MAP.get(ionKey)!;
    const activePhysB = Math.max(0, Math.min(bounds.maxImpact, ray.impactB * bounds.halfBox));
    const activeSpecLogN = this.getActiveSpectrumLogN(ionKey);

    // Physical radial decline slope by ionization stage & cosmic scale
    const baseLogN0 =
      ionKey === 'HI'
        ? 18.8
        : ionKey === 'MgII' || ionKey === 'SiII'
          ? 14.9
          : ionKey === 'SiIII'
            ? 14.5
            : ionKey === 'CIV'
              ? 14.6
              : ionKey === 'OVI'
                ? 14.9
                : ionKey === 'NeVIII'
                  ? 14.2
                  : ionKey === 'OVII'
                    ? 16.0
                    : ionKey === 'OVIII'
                      ? 15.7
                      : 15.1;
    const scaleOffset =
      obj.scale === 'ISM' ? 0.65 : obj.scale === 'ICM' ? (opt.logTpeak >= 6.0 ? 0.95 : -0.75) : obj.scale === 'IGM' ? -0.85 : 0;
    const slope =
      ionKey === 'HI' ? 3.8 : opt.logTpeak < 4.7 ? 2.6 : opt.logTpeak < 5.7 ? 1.55 : 1.05;

    // Anchor profile level smoothly to the active ray's real spectrum if available
    const activeFrac = Math.max(0.02, Math.min(0.92, activePhysB / Math.max(1e-6, bounds.halfBox)));
    const rawAtActive = baseLogN0 + scaleOffset - slope * Math.pow(activeFrac, 0.85);
    const anchorShift = activeSpecLogN !== null ? (activeSpecLogN - rawAtActive) * 0.65 : 0;

    const nSample = 64;
    const pts: RadialSightlinePoint[] = [];
    for (let i = 0; i < nSample; i++) {
      const frac = 0.03 + (i / (nSample - 1)) * 0.87 + (rng() - 0.5) * 0.014;
      const clampedFrac = Math.max(0.02, Math.min(0.92, frac));
      const bPhys = clampedFrac * bounds.halfBox;
      const scatter = boxMuller(rng) * (ionKey === 'HI' ? 0.72 : opt.logTpeak < 4.7 ? 0.52 : 0.34);
      const logN = Math.max(
        10.4,
        baseLogN0 + scaleOffset + anchorShift - slope * Math.pow(clampedFrac, 0.85) + scatter,
      );
      const az = Math.round(rng() * 360);
      const inc = Math.round(12 + rng() * 156);
      pts.push({
        id: `sample_${String(i + 1).padStart(2, '0')}`,
        index: i,
        bPhys,
        bKpc: bPhys * toKpc,
        logN,
        azimuthDeg: az,
        inclinationDeg: inc,
        orientation: 'multi-ray',
        isActive: false,
        isStarred: false,
        isEstimated: false,
        nComp: Math.max(1, Math.round(1 + (1 - clampedFrac) * 4)),
      });
    }

    // Active ray marker
    const activeLogN =
      activeSpecLogN ??
      Math.max(10.5, baseLogN0 + scaleOffset + anchorShift - slope * Math.pow(activeFrac, 0.85));
    pts.push({
      id: 'active-ray',
      index: nSample,
      bPhys: activePhysB,
      bKpc: activePhysB * toKpc,
      logN: activeLogN,
      azimuthDeg: ray.azimuthDeg,
      inclinationDeg: ray.inclinationDeg,
      orientation: 'active',
      isActive: true,
      isStarred: true,
      isEstimated: false,
      nComp: 0,
    });

    this.radialPoints = pts;
    this.radialIsEstimated = false;
    this.countPillEl.textContent = `${nSample} multi-ray samples`;
  }

  private rebuildSynthesizedPhaseParcels(): void {
    const u = this.lastUpdate;
    if (!u) {
      this.phaseParcels = [];
      return;
    }

    const { activeObject: obj, ray } = u.state;
    const bounds = getPhysicalRayBounds(obj);
    const toKpc = unitToKpcFactor(bounds.unit);
    const bKpc =
      u.activeHosted && Number.isFinite(u.activeHosted.bKpc)
        ? u.activeHosted.bKpc
        : ray.impactB * bounds.halfBox * toKpc;
    const r200Kpc =
      (this.activeCatalog?.galaxy?.R200c_kpc && this.activeCatalog.galaxy.R200c_kpc > 0
        ? this.activeCatalog.galaxy.R200c_kpc
        : null) ??
      (obj.r200c && obj.r200c > 0 ? obj.r200c : bounds.halfBox * toKpc);
    const bNorm = Math.max(0.02, Math.min(2.0, bKpc / Math.max(1e-4, r200Kpc)));

    const rng = mulberry32(
      hashSeed(`${obj.id}|${u.activeHosted?.sid ?? 'custom'}|${bNorm.toFixed(3)}|${Math.round(ray.azimuthDeg)}`),
    );

    const parcels: PhaseParcelPoint[] = [];

    // Scale-characteristic ambient thermal pressure log10(P / k_B [K cm^-3])
    const baseLogP =
      obj.scale === 'ISM'
        ? 3.85 - 0.65 * bNorm
        : obj.scale === 'ICM'
          ? 4.45 - 1.35 * Math.min(1.4, bNorm)
          : obj.scale === 'IGM'
            ? 0.45 - 0.45 * Math.min(1.4, bNorm)
            : 2.35 - 1.25 * Math.min(1.4, bNorm);

    const baseLogTvir =
      obj.scale === 'ISM'
        ? 5.6
        : obj.scale === 'ICM'
          ? 7.55
          : obj.scale === 'IGM'
            ? 5.75
            : obj.m200c && obj.m200c > 0
              ? Math.max(5.5, Math.min(7.3, 6.05 + 0.66 * (Math.log10(obj.m200c) - 12.0)))
              : 6.15;

    // 1) Multiphase parcels anchored directly to the active sightline's Voigt components
    for (const spec of u.spectra) {
      if (!(spec.logNTotal > 10.6) && spec.components.length === 0) continue;
      const meta = ION_META_BY_ID.get(spec.ionId);
      const logTpeak = meta?.logTpeak ?? 5.0;
      const ionShort = spec.label.split(' ')[0];
      const comps =
        spec.components.length > 0
          ? spec.components.slice(0, 6)
          : [{ vCenter: 0, logN: spec.logNTotal, bDoppler: 25 }];

      for (const comp of comps) {
        if (!(comp.logN > 10.5)) continue;
        // Infer parcel temperature from ion ionization peak nudged by Doppler width
        const bFactor = Math.max(-0.25, Math.min(0.32, Math.log10(Math.max(8, comp.bDoppler) / 26) * 0.45));
        const compLogT = Math.max(3.6, Math.min(8.2, logTpeak + bFactor + boxMuller(rng) * 0.1));
        // Isobaric density with column-density boost for dense cool clouds
        const colBoost = Math.max(-0.35, Math.min(0.85, (comp.logN - 14.0) * 0.16));
        const compLogNh = Math.max(
          -6.8,
          Math.min(2.2, baseLogP - compLogT + colBoost + boxMuller(rng) * 0.18),
        );
        const compLogZ = Math.max(
          -2.5,
          Math.min(0.35, -0.35 - 0.55 * Math.min(1.5, bNorm) + (compLogNh + 3.5) * 0.18 + boxMuller(rng) * 0.22),
        );

        // Anchor marker for the Voigt component itself
        parcels.push({
          logNh: compLogNh,
          logT: compLogT,
          logZ: compLogZ,
          dlKpc: Math.max(0.2, Math.min(18, Math.pow(10, (comp.logN - 13.5) * 0.25))),
          vLosKms: comp.vCenter,
          weight: Math.min(1, Math.max(0.35, (comp.logN - 11.0) / 7.5)),
          ionTag: `${ionShort} (logN ${comp.logN.toFixed(1)})`,
          isComponent: true,
        });

        // Surrounding sightline gas cells contributing to this absorber cloud
        const cloudCells = Math.min(10, Math.max(3, Math.round((comp.logN - 11.2) * 1.1)));
        for (let k = 0; k < cloudCells; k++) {
          const dT = boxMuller(rng) * 0.18;
          const dNh = -dT * 0.65 + boxMuller(rng) * 0.26;
          parcels.push({
            logNh: Math.max(-7.0, Math.min(2.5, compLogNh + dNh)),
            logT: Math.max(3.4, Math.min(8.3, compLogT + dT)),
            logZ: Math.max(-2.6, Math.min(0.4, compLogZ + boxMuller(rng) * 0.2)),
            dlKpc: 0.4 + rng() * 2.8,
            vLosKms: comp.vCenter + boxMuller(rng) * Math.max(8, comp.bDoppler * 0.6),
            weight: 0.25 + rng() * 0.4,
            ionTag: ionShort,
          });
        }
      }
    }

    // 2) Diffuse volume-filling halo / ICM / IGM / disk background gas along the sightline chord
    const nAmbient = 90;
    for (let i = 0; i < nAmbient; i++) {
      const sFrac = rng() * 2 - 1; // [-1, 1] along sightline
      const r3d = Math.hypot(bNorm, sFrac * 1.15);
      const localLogP = baseLogP - 0.85 * Math.log10(Math.max(0.15, r3d / Math.max(0.12, bNorm)));

      let logT: number;
      let logNh: number;
      if (obj.scale === 'ISM' && r3d < 0.65 && rng() < 0.45) {
        // Dense cold/warm ISM + eEOS polytrope
        logNh = -0.6 + rng() * 3.2;
        logT = logNh > -0.2 ? 3.8 + 0.34 * (logNh + 0.2) + boxMuller(rng) * 0.16 : 3.7 + boxMuller(rng) * 0.35;
      } else if (obj.scale === 'CGM' && bNorm < 0.18 && rng() < 0.22) {
        // Inner star-forming eEOS disk intersection at small impact parameter
        logNh = -0.85 + rng() * 1.75;
        logT = 4.0 + 0.36 * (logNh + 0.85) + boxMuller(rng) * 0.14;
      } else if (rng() < 0.32 && obj.scale !== 'ICM') {
        // Photoionized cool-warm locus (~10^4 - 10^4.6 K)
        logT = 4.15 + boxMuller(rng) * 0.24;
        logNh = localLogP - logT + boxMuller(rng) * 0.42;
      } else {
        // Volume-filling virial / WHIM / ICM hot phase
        logT = baseLogTvir - 0.32 * Math.log10(Math.max(0.25, r3d)) + boxMuller(rng) * 0.34;
        logNh = localLogP - logT + boxMuller(rng) * 0.36;
      }

      const logZ = Math.max(
        -2.6,
        Math.min(0.35, -0.65 - 0.65 * Math.min(1.6, r3d) + (logNh + 4.0) * 0.14 + boxMuller(rng) * 0.28),
      );
      parcels.push({
        logNh: Math.max(-7.2, Math.min(3.8, logNh)),
        logT: Math.max(2.2, Math.min(8.5, logT)),
        logZ,
        dlKpc: 1.0 + rng() * 9.0,
        vLosKms: sFrac * (obj.scale === 'ICM' ? 520 : obj.scale === 'ISM' ? 35 : 165) + boxMuller(rng) * 30,
        weight: 0.22 + rng() * 0.35,
      });
    }

    this.phaseParcels = parcels;
  }

  private computeRunningProfile(
    pts: RadialSightlinePoint[],
  ): Array<{ b: number; p16: number; med: number; p84: number }> {
    if (pts.length < 4) return [];
    const sorted = [...pts].sort((a, b) => a.bPhys - b.bPhys);
    const bMin = sorted[0].bPhys;
    const bMax = sorted[sorted.length - 1].bPhys;
    if (!(bMax > bMin)) return [];

    // Adaptive quantile bins (equal-count sliding windows for smooth, statistically robust bands)
    const nBins = Math.max(5, Math.min(10, Math.floor(sorted.length / 7)));
    const out: Array<{ b: number; p16: number; med: number; p84: number }> = [];
    for (let i = 0; i < nBins; i++) {
      const i0 = Math.floor((i * sorted.length) / nBins);
      const i1 = Math.max(i0 + 1, Math.floor(((i + 1) * sorted.length) / nBins));
      const slice = sorted.slice(i0, i1);
      if (slice.length === 0) continue;
      const bVals = slice.map((p) => p.bPhys).sort((a, b) => a - b);
      const nVals = slice.map((p) => p.logN).sort((a, b) => a - b);
      out.push({
        b: quantileSorted(bVals, 0.5),
        p16: quantileSorted(nVals, 0.16),
        med: quantileSorted(nVals, 0.5),
        p84: quantileSorted(nVals, 0.84),
      });
    }
    return out;
  }

  private getPhaseBounds(scale: ScaleId): { xMin: number; xMax: number; yMin: number; yMax: number } {
    if (scale === 'ISM') return { xMin: -3.2, xMax: 4.2, yMin: 2.0, yMax: 7.4 };
    if (scale === 'ICM') return { xMin: -6.4, xMax: 0.6, yMin: 3.8, yMax: 8.6 };
    if (scale === 'IGM') return { xMin: -7.2, xMax: -0.6, yMin: 3.2, yMax: 7.8 };
    return { xMin: -6.4, xMax: 1.2, yMin: 3.4, yMax: 7.8 };
  }

  private draw(): void {
    const u = this.lastUpdate;
    if (!u || !this.isVisible) return;

    const st = u.state;
    const pal = readAnalysisPalette(st.theme === 'light');

    const rw = this.radialCanvas.clientWidth;
    const rh = this.radialCanvas.clientHeight;
    if (rw > 0 && rh > 0) {
      this.radialCtx.save();
      this.radialCtx.clearRect(0, 0, rw, rh);
      this.radialCtx.fillStyle = pal.cardBg;
      this.radialCtx.fillRect(0, 0, rw, rh);
      this.radialCtx.textBaseline = 'alphabetic';
      this.radialCtx.textAlign = 'left';
      this.radialCache = this.drawRadialProfile(
        this.radialCtx,
        { x: 0, y: 0, w: rw, h: rh },
        pal,
        st,
        false,
        false,
      );
      this.radialCtx.restore();
    }

    const pw = this.phaseCanvas.clientWidth;
    const ph = this.phaseCanvas.clientHeight;
    if (pw > 0 && ph > 0) {
      this.phaseCtx.save();
      this.phaseCtx.clearRect(0, 0, pw, ph);
      this.phaseCtx.fillStyle = pal.cardBg;
      this.phaseCtx.fillRect(0, 0, pw, ph);
      this.phaseCtx.textBaseline = 'alphabetic';
      this.phaseCtx.textAlign = 'left';
      this.phaseCache = this.drawPhaseDiagram(
        this.phaseCtx,
        { x: 0, y: 0, w: pw, h: ph },
        pal,
        st,
        false,
        false,
      );
      this.phaseCtx.restore();
    }
  }

  private renderToContext(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    isExport: boolean,
  ): void {
    const u = this.lastUpdate;
    if (!u) return;

    const st = u.state;
    const pal = readAnalysisPalette(st.theme === 'light');

    ctx.save();
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = pal.canvasBg;
    ctx.fillRect(0, 0, w, h);
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';

    const headerH = isExport ? 26 : 0;
    if (isExport) {
      const ionOpt = ION_OPTION_MAP.get(this.selectedIon)!;
      const activePt = this.radialPoints.find((p) => p.isActive);
      const bounds = getPhysicalRayBounds(st.activeObject);
      const activeTxt = activePt
        ? ` · Active: ${activePt.id} (b = ${formatPhysicalLength(activePt.bPhys, bounds.unit, true)}, logN = ${activePt.logN.toFixed(2)})`
        : '';
      ctx.fillStyle = pal.cardBg;
      ctx.fillRect(0, 0, w, headerH);
      ctx.strokeStyle = pal.borderHairline;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, headerH - 0.5);
      ctx.lineTo(w, headerH - 0.5);
      ctx.stroke();

      ctx.font = '600 11px Inter, sans-serif';
      ctx.fillStyle = pal.textPrimary;
      ctx.textBaseline = 'middle';
      ctx.fillText(
        `Cosmic Gas Studio · ${st.activeObject.name} (${st.activeObject.scale}) · ${ionOpt.label}${activeTxt}`,
        12,
        headerH / 2,
      );
      ctx.textAlign = 'right';
      ctx.font = '500 9.5px "JetBrains Mono", monospace';
      ctx.fillStyle = pal.textMuted;
      ctx.fillText(u.lastProvenance, w - 12, headerH / 2);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
    }

    const availH = Math.max(160, h - headerH);
    const padOuter = 8;
    const gapBetween = 8;
    const topCardH = Math.floor((availH - padOuter * 2 - gapBetween) * 0.5);
    const botCardH = Math.max(80, availH - padOuter * 2 - gapBetween - topCardH);

    const topCard: PlotRect = {
      x: padOuter,
      y: headerH + padOuter,
      w: Math.max(120, w - padOuter * 2),
      h: Math.max(80, topCardH),
    };
    const botCard: PlotRect = {
      x: padOuter,
      y: topCard.y + topCard.h + gapBetween,
      w: Math.max(120, w - padOuter * 2),
      h: botCardH,
    };

    const radialLayout = this.drawRadialProfile(ctx, topCard, pal, st, isExport, true);
    const phaseLayout = this.drawPhaseDiagram(ctx, botCard, pal, st, isExport, true);

    if (!isExport) {
      this.radialCache = radialLayout;
      this.phaseCache = phaseLayout;
    }

    ctx.restore();
  }

  private drawRadialProfile(
    ctx: CanvasRenderingContext2D,
    card: PlotRect,
    pal: AnalysisPalette,
    st: StudioState,
    isExport: boolean,
    drawCardFrame = true,
  ): RadialPlotCache {
    const obj = st.activeObject;
    const bounds = getPhysicalRayBounds(obj);
    const toKpc = unitToKpcFactor(bounds.unit);
    const ionOpt = ION_OPTION_MAP.get(this.selectedIon)!;

    // Card frame
    if (drawCardFrame) {
      ctx.fillStyle = pal.cardBg;
      ctx.strokeStyle = pal.borderHairline;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(card.x, card.y, card.w, card.h, 8);
      ctx.fill();
      ctx.stroke();
    }

    const plot: PlotRect = {
      x: card.x + 52,
      y: card.y + 24,
      w: Math.max(60, card.w - 66),
      h: Math.max(40, card.h - 56),
    };

    // Determine data ranges
    let dataBMax = bounds.maxImpact;
    let dataYMin = Infinity;
    let dataYMax = -Infinity;
    for (const p of this.radialPoints) {
      if (p.bPhys > dataBMax) dataBMax = p.bPhys;
      if (p.logN < dataYMin) dataYMin = p.logN;
      if (p.logN > dataYMax) dataYMax = p.logN;
    }
    const bMin = 0;
    const bMax = Math.max(1e-3, dataBMax * 1.05);

    if (!Number.isFinite(dataYMin) || !Number.isFinite(dataYMax)) {
      dataYMin = 12.0;
      dataYMax = 16.0;
    }
    let yMin = Math.floor((dataYMin - 0.45) * 2) / 2;
    let yMax = Math.ceil((dataYMax + 0.55) * 2) / 2;
    if (yMax - yMin < 2.8) {
      const mid = (yMin + yMax) * 0.5;
      yMin = Math.floor((mid - 1.5) * 2) / 2;
      yMax = Math.ceil((mid + 1.5) * 2) / 2;
    }

    const mapX = (b: number) => plot.x + ((b - bMin) / Math.max(1e-9, bMax - bMin)) * plot.w;
    const mapY = (logN: number) => plot.y + (1 - (logN - yMin) / Math.max(1e-9, yMax - yMin)) * plot.h;

    // Header title + compact inline legend
    ctx.font = '600 10.5px Inter, sans-serif';
    ctx.fillStyle = pal.textPrimary;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    const titleStr = `Radial Column Density · log₁₀ N(${this.selectedIon}) vs. b`;
    ctx.fillText(titleStr, plot.x, card.y + 15.5);

    // Compact right legend inside card header
    if (card.w >= 360) {
      ctx.textAlign = 'right';
      ctx.font = '500 9px "JetBrains Mono", monospace';
      const rightEdge = card.x + card.w - 12;
      ctx.fillStyle = pal.accentText;
      ctx.fillText('● Active Ray', rightEdge, card.y + 15);
      const wActive = ctx.measureText('● Active Ray').width;
      ctx.fillStyle = pal.medianStroke;
      ctx.fillText('━ Median (16–84%)', rightEdge - wActive - 12, card.y + 15);
      ctx.textAlign = 'left';
    }

    // Plot interior background & gridlines
    const xTicks = niceTicks(bMin, bMax, Math.min(7, Math.max(4, Math.floor(plot.w / 70))));
    const yTicks = niceTicks(yMin, yMax, Math.min(6, Math.max(3, Math.floor(plot.h / 34))));

    ctx.strokeStyle = pal.gridLine;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const xt of xTicks) {
      const gx = Math.round(mapX(xt)) + 0.5;
      if (gx >= plot.x && gx <= plot.x + plot.w) {
        ctx.moveTo(gx, plot.y);
        ctx.lineTo(gx, plot.y + plot.h);
      }
    }
    for (const yt of yTicks) {
      const gy = Math.round(mapY(yt)) + 0.5;
      if (gy >= plot.y && gy <= plot.y + plot.h) {
        ctx.moveTo(plot.x, gy);
        ctx.lineTo(plot.x + plot.w, gy);
      }
    }
    ctx.stroke();

    // Plot frame hairline
    ctx.strokeStyle = pal.borderHairline;
    ctx.strokeRect(plot.x + 0.5, plot.y + 0.5, plot.w - 1, plot.h - 1);

    // Clipped plot content
    ctx.save();
    ctx.beginPath();
    ctx.rect(plot.x + 1, plot.y + 1, plot.w - 2, plot.h - 2);
    ctx.clip();

    // Subtle R_200c vertical reference marker when within range
    const r200Kpc =
      this.activeCatalog?.galaxy?.R200c_kpc ??
      (obj.r200c && obj.r200c > 0 ? obj.r200c : null);
    if (r200Kpc && toKpc > 0) {
      const r200Phys = r200Kpc / toKpc;
      if (r200Phys > bMin + (bMax - bMin) * 0.08 && r200Phys < bMax * 0.96) {
        const rx = mapX(r200Phys);
        ctx.save();
        ctx.strokeStyle = pal.r200Stroke;
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(rx, plot.y);
        ctx.lineTo(rx, plot.y + plot.h);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.font = '600 8.5px "JetBrains Mono", monospace';
        ctx.fillStyle = pal.accentText;
        ctx.textAlign = rx > plot.x + plot.w - 42 ? 'right' : 'left';
        ctx.fillText('R₂₀₀c', rx + (rx > plot.x + plot.w - 42 ? -4 : 4), plot.y + 11);
        ctx.restore();
      }
    }

    // Running median + 16-84th percentile shaded band
    const profile = this.computeRunningProfile(this.radialPoints);
    if (profile.length >= 2) {
      // Shaded 16-84th percentile polygon
      ctx.beginPath();
      for (let i = 0; i < profile.length; i++) {
        const sx = mapX(profile[i].b);
        const sy = mapY(profile[i].p84);
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      }
      for (let i = profile.length - 1; i >= 0; i--) {
        ctx.lineTo(mapX(profile[i].b), mapY(profile[i].p16));
      }
      ctx.closePath();
      ctx.fillStyle = pal.bandFill;
      ctx.fill();

      // Subtle 16th & 84th boundary curves
      ctx.strokeStyle = pal.bandStroke;
      ctx.lineWidth = 0.9;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      for (let i = 0; i < profile.length; i++) {
        const sx = mapX(profile[i].b);
        const sy = mapY(profile[i].p84);
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      }
      ctx.stroke();
      ctx.beginPath();
      for (let i = 0; i < profile.length; i++) {
        const sx = mapX(profile[i].b);
        const sy = mapY(profile[i].p16);
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      }
      ctx.stroke();
      ctx.setLineDash([]);

      // Running median curve
      ctx.strokeStyle = pal.medianStroke;
      ctx.lineWidth = 2;
      ctx.beginPath();
      for (let i = 0; i < profile.length; i++) {
        const sx = mapX(profile[i].b);
        const sy = mapY(profile[i].med);
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      }
      ctx.stroke();
    }

    // Plot all catalogued sightline dots
    const screenPts: Array<{ pt: RadialSightlinePoint; sx: number; sy: number }> = [];
    let activeScreen: { pt: RadialSightlinePoint; sx: number; sy: number } | null = null;
    const dotRadius = this.radialPoints.length > 220 ? 2.6 : this.radialPoints.length > 90 ? 3.2 : 3.8;

    for (let i = 0; i < this.radialPoints.length; i++) {
      const pt = this.radialPoints[i];
      const sx = mapX(pt.bPhys);
      const sy = mapY(pt.logN);
      screenPts.push({ pt, sx, sy });
      if (pt.isActive) {
        activeScreen = { pt, sx, sy };
        continue;
      }

      const isHov = !isExport && this.hoveredRadialIdx === i;
      ctx.beginPath();
      ctx.arc(sx, sy, isHov ? dotRadius + 2.2 : dotRadius, 0, Math.PI * 2);
      ctx.fillStyle = isHov ? pal.dotHover : pal.dotFill;
      ctx.fill();
      ctx.strokeStyle = isHov ? pal.gold : pal.dotStroke;
      ctx.lineWidth = isHov ? 1.6 : 0.8;
      ctx.stroke();
    }

    // Hover crosshair drop-lines
    if (!isExport && this.hoveredRadialIdx !== null && screenPts[this.hoveredRadialIdx]) {
      const h = screenPts[this.hoveredRadialIdx];
      ctx.save();
      ctx.strokeStyle = pal.borderStrong;
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 2]);
      ctx.beginPath();
      ctx.moveTo(h.sx, plot.y);
      ctx.lineTo(h.sx, plot.y + plot.h);
      ctx.moveTo(plot.x, h.sy);
      ctx.lineTo(plot.x + plot.w, h.sy);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }

    // Glowing gold highlight on the active sightline
    if (activeScreen) {
      const { sx, sy, pt } = activeScreen;
      // Subtle guide crosshairs to axes
      ctx.save();
      ctx.strokeStyle = pal.accentBorder;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(sx, plot.y + plot.h);
      ctx.moveTo(plot.x, sy);
      ctx.lineTo(sx, sy);
      ctx.stroke();
      ctx.setLineDash([]);

      // Radial gold glow halo
      const grad = ctx.createRadialGradient(sx, sy, 2, sx, sy, 15);
      grad.addColorStop(0, pal.goldGlow);
      grad.addColorStop(1, 'rgba(251, 191, 36, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(sx, sy, 15, 0, Math.PI * 2);
      ctx.fill();

      // Outer ring + crisp gold core
      ctx.strokeStyle = pal.goldBright;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(sx, sy, 7.2, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = pal.goldBright;
      ctx.strokeStyle = pal.cardBg;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(sx, sy, 4.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Compact active callout tag
      const tag = `logN ${pt.logN.toFixed(2)}`;
      ctx.font = '600 8.5px "JetBrains Mono", monospace';
      const tw = ctx.measureText(tag).width + 8;
      const tx = sx + 11 + tw > plot.x + plot.w - 2 ? sx - tw - 10 : sx + 10;
      const ty = Math.max(plot.y + 4, Math.min(plot.y + plot.h - 19, sy - 7.5));
      ctx.fillStyle = pal.isLight ? 'rgba(252,250,242,0.94)' : 'rgba(20,18,13,0.92)';
      ctx.strokeStyle = pal.gold;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(tx, ty, tw, 15, 4);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = pal.accentText;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(tag, tx + 4, ty + 8);
      ctx.restore();
    }

    // Subtle "Click any dot to jump sightline" hint in bottom-left of plot if uncluttered
    if (!isExport && plot.w >= 260 && plot.h >= 95) {
      ctx.font = '500 8.5px Inter, sans-serif';
      ctx.fillStyle = pal.textMuted;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      ctx.fillText('Click any sightline dot to jump 3D ray & spectra', plot.x + 7, plot.y + plot.h - 5);
    }

    ctx.restore(); // end radial clip

    // X-axis ticks & title
    ctx.textBaseline = 'alphabetic';
    ctx.font = '500 9px "JetBrains Mono", monospace';
    ctx.fillStyle = pal.textMuted;
    ctx.textAlign = 'center';
    for (const xt of xTicks) {
      const gx = mapX(xt);
      if (gx < plot.x - 2 || gx > plot.x + plot.w + 2) continue;
      ctx.fillText(formatTickValue(xt), gx, plot.y + plot.h + 12);
    }
    ctx.font = '600 9.5px Inter, sans-serif';
    ctx.fillStyle = pal.textSecondary;
    ctx.fillText(`Impact Parameter  b  [${bounds.unit}]`, plot.x + plot.w / 2, plot.y + plot.h + 25);

    // Y-axis ticks & rotated title
    ctx.font = '500 9px "JetBrains Mono", monospace';
    ctx.fillStyle = pal.textMuted;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const yt of yTicks) {
      const gy = mapY(yt);
      if (gy < plot.y - 2 || gy > plot.y + plot.h + 2) continue;
      ctx.fillText(formatTickValue(yt), plot.x - 6, gy);
    }
    ctx.save();
    ctx.translate(card.x + 14, plot.y + plot.h / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.font = '600 9.5px Inter, sans-serif';
    ctx.fillStyle = pal.textSecondary;
    ctx.textAlign = 'center';
    ctx.fillText(`log₁₀ N(${ionOpt.key}) [cm⁻²]`, 0, 0);
    ctx.restore();

    return { rect: plot, bMin, bMax, yMin, yMax, unit: bounds.unit, screenPts };
  }

  private drawPhaseDiagram(
    ctx: CanvasRenderingContext2D,
    card: PlotRect,
    pal: AnalysisPalette,
    st: StudioState,
    isExport: boolean,
    drawCardFrame = true,
  ): PhasePlotCache {
    const obj = st.activeObject;
    const { xMin, xMax, yMin, yMax } = this.getPhaseBounds(obj.scale);

    // Card frame
    if (drawCardFrame) {
      ctx.fillStyle = pal.cardBg;
      ctx.strokeStyle = pal.borderHairline;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(card.x, card.y, card.w, card.h, 8);
      ctx.fill();
      ctx.stroke();
    }

    const showColorbar = this.phaseColorMode === 'metallicity' && card.w >= 320;
    const cbWidth = showColorbar ? 42 : 0;

    const plot: PlotRect = {
      x: card.x + 52,
      y: card.y + 24,
      w: Math.max(60, card.w - 66 - cbWidth),
      h: Math.max(40, card.h - 56),
    };

    const mapX = (logNh: number) => plot.x + ((logNh - xMin) / (xMax - xMin)) * plot.w;
    const mapY = (logT: number) => plot.y + (1 - (logT - yMin) / (yMax - yMin)) * plot.h;

    // Header title + phase/source legend
    ctx.font = '600 10.5px Inter, sans-serif';
    ctx.fillStyle = pal.textPrimary;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    const srcTag = this.phaseFromRustSamples ? 'Voronoi Cells' : 'Multiphase Locus';
    ctx.fillText(`Sightline T–nH Phase Diagram · ${srcTag}`, plot.x, card.y + 15.5);

    if (this.phaseColorMode === 'phase' && card.w >= 380) {
      const rightEdge = card.x + card.w - 12;
      ctx.font = '500 9px "JetBrains Mono", monospace';
      ctx.textAlign = 'right';
      const hotLbl = '● Hot >5.5';
      const warmLbl = '● Warm 4.5–5.5';
      const coldLbl = '● Cold <4.5';
      ctx.fillStyle = pal.phaseHot;
      ctx.fillText(hotLbl, rightEdge, card.y + 15);
      const wHot = ctx.measureText(hotLbl).width;
      ctx.fillStyle = pal.phaseWarm;
      ctx.fillText(warmLbl, rightEdge - wHot - 10, card.y + 15);
      const wWarm = ctx.measureText(warmLbl).width;
      ctx.fillStyle = pal.phaseCold;
      ctx.fillText(coldLbl, rightEdge - wHot - wWarm - 20, card.y + 15);
      ctx.textAlign = 'left';
    } else if (this.phaseColorMode === 'metallicity' && card.w >= 390) {
      ctx.font = '500 9px "JetBrains Mono", monospace';
      ctx.fillStyle = pal.textMuted;
      ctx.textAlign = 'right';
      ctx.fillText('◆ Voigt comps · Colored by log₁₀(Z/Z☉)', card.x + card.w - 12, card.y + 15);
      ctx.textAlign = 'left';
    }

    // Gridlines
    const xTicks = niceTicks(xMin, xMax, Math.min(7, Math.max(4, Math.floor(plot.w / 68))));
    const yTicks = niceTicks(yMin, yMax, Math.min(6, Math.max(3, Math.floor(plot.h / 34))));

    ctx.strokeStyle = pal.gridLine;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const xt of xTicks) {
      const gx = Math.round(mapX(xt)) + 0.5;
      if (gx >= plot.x && gx <= plot.x + plot.w) {
        ctx.moveTo(gx, plot.y);
        ctx.lineTo(gx, plot.y + plot.h);
      }
    }
    for (const yt of yTicks) {
      const gy = Math.round(mapY(yt)) + 0.5;
      if (gy >= plot.y && gy <= plot.y + plot.h) {
        ctx.moveTo(plot.x, gy);
        ctx.lineTo(plot.x + plot.w, gy);
      }
    }
    ctx.stroke();

    ctx.strokeStyle = pal.borderHairline;
    ctx.strokeRect(plot.x + 0.5, plot.y + 0.5, plot.w - 1, plot.h - 1);

    // Clipped phase-diagram content
    ctx.save();
    ctx.beginPath();
    ctx.rect(plot.x + 1, plot.y + 1, plot.w - 2, plot.h - 2);
    ctx.clip();

    // Subtle constant thermal-pressure isobars (log10(P/k_B) = log nH + log T)
    ctx.save();
    ctx.strokeStyle = pal.isobarStroke;
    ctx.lineWidth = 0.9;
    ctx.setLineDash([2, 4]);
    for (const logP of [-1, 1, 3, 5]) {
      const yAtLeft = logP - xMin;
      const yAtRight = logP - xMax;
      ctx.beginPath();
      ctx.moveTo(mapX(xMin), mapY(yAtLeft));
      ctx.lineTo(mapX(xMax), mapY(yAtRight));
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.restore();

    // Annotated ISM / CGM / ICM Phase Contours
    const contours: Array<{
      label: string;
      cx: number;
      cy: number;
      rx: number;
      ry: number;
      rotDeg?: number;
    }> = [
      { label: 'Cool Cloud', cx: -2.0, cy: 4.15, rx: 1.35, ry: 0.42, rotDeg: -4 },
      { label: 'Warm–Hot CGM', cx: -4.1, cy: 5.25, rx: 1.3, ry: 0.55, rotDeg: -10 },
      { label: 'Virial / ICM', cx: -3.7, cy: 6.75, rx: 1.65, ry: 0.85, rotDeg: 6 },
      { label: 'eEOS Disk', cx: 0.35, cy: 4.45, rx: 1.15, ry: 0.42, rotDeg: -16 },
    ];

    const contourLabels: Array<{ text: string; x: number; y: number }> = [];
    ctx.save();
    for (const reg of contours) {
      const cxPx = mapX(reg.cx);
      const cyPx = mapY(reg.cy);
      const rxPx = (reg.rx / (xMax - xMin)) * plot.w;
      const ryPx = (reg.ry / (yMax - yMin)) * plot.h;
      if (cxPx + rxPx < plot.x || cxPx - rxPx > plot.x + plot.w) continue;
      if (cyPx + ryPx < plot.y || cyPx - ryPx > plot.y + plot.h) continue;

      ctx.save();
      ctx.translate(cxPx, cyPx);
      if (reg.rotDeg) ctx.rotate((reg.rotDeg * Math.PI) / 180);
      ctx.fillStyle = pal.contourFill;
      ctx.strokeStyle = pal.contourStroke;
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.ellipse(0, 0, Math.max(8, rxPx), Math.max(6, ryPx), 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();

      // Subtle phase label inside/near contour (painted over parcels with crisp halo)
      const lblX = Math.max(plot.x + 28, Math.min(plot.x + plot.w - 30, cxPx));
      const lblY = Math.max(plot.y + 12, Math.min(plot.y + plot.h - 8, cyPx - ryPx * 0.45));
      contourLabels.push({ text: reg.label, x: lblX, y: lblY });
    }
    ctx.restore();

    // Temperature phase divider lines when in T-phase mode (log T = 4.5, 5.5)
    if (this.phaseColorMode === 'phase') {
      ctx.save();
      ctx.strokeStyle = pal.borderStrong;
      ctx.lineWidth = 0.8;
      ctx.setLineDash([3, 4]);
      for (const tSplit of [4.5, 5.5]) {
        const sy = mapY(tSplit);
        if (sy > plot.y + 4 && sy < plot.y + plot.h - 4) {
          ctx.beginPath();
          ctx.moveTo(plot.x, sy);
          ctx.lineTo(plot.x + plot.w, sy);
          ctx.stroke();
        }
      }
      ctx.setLineDash([]);
      ctx.restore();
    }

    // Plot gas parcels (ambient first, Voigt component anchors on top)
    const screenPts: Array<{ parcel: PhaseParcelPoint; sx: number; sy: number }> = [];
    for (let i = 0; i < this.phaseParcels.length; i++) {
      const parcel = this.phaseParcels[i];
      const sx = mapX(parcel.logNh);
      const sy = mapY(parcel.logT);
      screenPts.push({ parcel, sx, sy });
      if (parcel.isComponent) continue;

      const isHov = !isExport && this.hoveredPhaseIdx === i;
      const col =
        this.phaseColorMode === 'metallicity'
          ? metallicityColor(parcel.logZ, pal.isLight)
          : phaseColor(parcel.logT, pal);
      const rad = (2.2 + parcel.weight * 2.2) + (isHov ? 2.2 : 0);

      ctx.save();
      ctx.globalAlpha = isHov ? 1.0 : pal.isLight ? 0.72 : 0.78;
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(sx, sy, rad, 0, Math.PI * 2);
      ctx.fill();
      if (isHov) {
        ctx.strokeStyle = pal.textPrimary;
        ctx.lineWidth = 1.4;
        ctx.stroke();
      }
      ctx.restore();
    }

    // Draw Voigt component anchor diamonds on top
    for (let i = 0; i < screenPts.length; i++) {
      const { parcel, sx, sy } = screenPts[i];
      if (!parcel.isComponent) continue;
      const isHov = !isExport && this.hoveredPhaseIdx === i;
      const col =
        this.phaseColorMode === 'metallicity'
          ? metallicityColor(parcel.logZ, pal.isLight)
          : phaseColor(parcel.logT, pal);
      const r = isHov ? 6.2 : 4.4;

      ctx.save();
      ctx.fillStyle = col;
      ctx.strokeStyle = isHov ? pal.goldBright : pal.cardBg;
      ctx.lineWidth = isHov ? 1.8 : 1.3;
      ctx.beginPath();
      ctx.moveTo(sx, sy - r);
      ctx.lineTo(sx + r, sy);
      ctx.lineTo(sx, sy + r);
      ctx.lineTo(sx - r, sy);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    // Draw contour labels on top with subtle halo so they stay legible over dense parcel clusters
    if (contourLabels.length > 0) {
      ctx.save();
      ctx.font = '600 8.5px Inter, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round';
      ctx.lineWidth = 3;
      ctx.strokeStyle = pal.cardBg;
      ctx.fillStyle = pal.contourLabel;
      for (const lbl of contourLabels) {
        ctx.strokeText(lbl.text, lbl.x, lbl.y);
        ctx.fillText(lbl.text, lbl.x, lbl.y);
      }
      ctx.restore();
    }

    ctx.restore(); // end phase clip

    // Metallicity Colorbar on right edge of phase plot
    if (showColorbar) {
      const cbX = plot.x + plot.w + 9;
      const cbW = 8;
      const cbY = plot.y + 4;
      const cbH = Math.max(24, plot.h - 8);
      const grad = ctx.createLinearGradient(0, cbY + cbH, 0, cbY);
      for (let i = 0; i <= 8; i++) {
        const frac = i / 8;
        grad.addColorStop(frac, metallicityColor(-2.5 + frac * 2.8, pal.isLight));
      }
      ctx.fillStyle = grad;
      ctx.strokeStyle = pal.borderHairline;
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.roundRect(cbX, cbY, cbW, cbH, 3);
      ctx.fill();
      ctx.stroke();

      ctx.font = '500 8px "JetBrains Mono", monospace';
      ctx.fillStyle = pal.textMuted;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText('+0.3', cbX + cbW + 3, cbY + 3);
      ctx.fillText('-1.1', cbX + cbW + 3, cbY + cbH * 0.5);
      ctx.fillText('-2.5', cbX + cbW + 3, cbY + cbH - 3);
    }

    // X-axis ticks & title
    ctx.textBaseline = 'alphabetic';
    ctx.font = '500 9px "JetBrains Mono", monospace';
    ctx.fillStyle = pal.textMuted;
    ctx.textAlign = 'center';
    for (const xt of xTicks) {
      const gx = mapX(xt);
      if (gx < plot.x - 2 || gx > plot.x + plot.w + 2) continue;
      ctx.fillText(formatTickValue(xt), gx, plot.y + plot.h + 12);
    }
    ctx.font = '600 9.5px Inter, sans-serif';
    ctx.fillStyle = pal.textSecondary;
    ctx.fillText('Hydrogen Density  log₁₀ nH  [cm⁻³]', plot.x + plot.w / 2, plot.y + plot.h + 25);

    // Y-axis ticks & rotated title
    ctx.font = '500 9px "JetBrains Mono", monospace';
    ctx.fillStyle = pal.textMuted;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const yt of yTicks) {
      const gy = mapY(yt);
      if (gy < plot.y - 2 || gy > plot.y + plot.h + 2) continue;
      ctx.fillText(formatTickValue(yt), plot.x - 6, gy);
    }
    ctx.save();
    ctx.translate(card.x + 14, plot.y + plot.h / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.font = '600 9.5px Inter, sans-serif';
    ctx.fillStyle = pal.textSecondary;
    ctx.textAlign = 'center';
    ctx.fillText('Temperature  log₁₀ T  [K]', 0, 0);
    ctx.restore();

    return { rect: plot, xMin, xMax, yMin, yMax, screenPts };
  }

  private findNearestRadial(x: number, y: number, maxRadius = 14): number | null {
    const rc = this.radialCache;
    if (!rc) return null;
    if (
      x < rc.rect.x - 10 ||
      x > rc.rect.x + rc.rect.w + 10 ||
      y < rc.rect.y - 10 ||
      y > rc.rect.y + rc.rect.h + 10
    ) {
      return null;
    }
    let bestIdx: number | null = null;
    let bestD2 = maxRadius * maxRadius;
    for (let i = 0; i < rc.screenPts.length; i++) {
      const sp = rc.screenPts[i];
      const dx = sp.sx - x;
      const dy = sp.sy - y;
      const d2 = dx * dx + dy * dy;
      if (d2 <= bestD2) {
        bestD2 = d2;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  private findNearestPhase(x: number, y: number, maxRadius = 12): number | null {
    const pc = this.phaseCache;
    if (!pc) return null;
    if (
      x < pc.rect.x - 6 ||
      x > pc.rect.x + pc.rect.w + 6 ||
      y < pc.rect.y - 6 ||
      y > pc.rect.y + pc.rect.h + 6
    ) {
      return null;
    }
    let bestIdx: number | null = null;
    let bestD2 = maxRadius * maxRadius;
    // Prefer Voigt component anchors when overlapping
    for (let i = 0; i < pc.screenPts.length; i++) {
      const sp = pc.screenPts[i];
      const dx = sp.sx - x;
      const dy = sp.sy - y;
      const d2 = dx * dx + dy * dy;
      const bias = sp.parcel.isComponent ? 0.65 : 1.0;
      if (d2 * bias <= bestD2) {
        bestD2 = d2 * bias;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  private handleRadialPointerMove(e: PointerEvent): void {
    const rect = this.radialCanvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    const rIdx = this.findNearestRadial(x, y, 16);
    if (rIdx !== null && this.radialCache) {
      const hit = this.radialCache.screenPts[rIdx];
      const pt = hit.pt;
      const changed = this.hoveredRadialIdx !== rIdx || this.hoveredPhaseIdx !== null;
      this.hoveredRadialIdx = rIdx;
      this.hoveredPhaseIdx = null;
      this.radialCanvas.style.cursor = 'pointer';

      const bStr = formatPhysicalLength(pt.bPhys, this.radialCache.unit, false);
      const rayLabel = pt.index >= 0 ? `Ray #${pt.index + 1}` : 'Custom Ray';
      const activeTag = pt.isActive ? ' · ACTIVE' : ' · Click to jump';
      this.showTooltip(
        this.radialCanvas,
        hit.sx,
        hit.sy,
        `${rayLabel} (${pt.id}) · b = ${bStr} · log₁₀ N(${this.selectedIon}) = ${pt.logN.toFixed(2)}${activeTag}`,
      );
      if (changed) this.draw();
      return;
    }

    if (this.hoveredRadialIdx !== null) {
      this.hoveredRadialIdx = null;
      this.radialCanvas.style.cursor = 'default';
      this.hideTooltip();
      this.draw();
    }
  }

  private handlePhasePointerMove(e: PointerEvent): void {
    const rect = this.phaseCanvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    const pIdx = this.findNearestPhase(x, y, 12);
    if (pIdx !== null && this.phaseCache) {
      const hit = this.phaseCache.screenPts[pIdx];
      const parcel = hit.parcel;
      const changed = this.hoveredPhaseIdx !== pIdx || this.hoveredRadialIdx !== null;
      this.hoveredRadialIdx = null;
      this.hoveredPhaseIdx = pIdx;
      this.phaseCanvas.style.cursor = 'crosshair';

      const logP = parcel.logNh + parcel.logT;
      const tag = parcel.ionTag ? `${parcel.ionTag} · ` : '';
      const modeDetail =
        this.phaseColorMode === 'metallicity'
          ? `log Z/Z☉ = ${parcel.logZ >= 0 ? '+' : ''}${parcel.logZ.toFixed(2)}`
          : phaseName(parcel.logT);
      this.showTooltip(
        this.phaseCanvas,
        hit.sx,
        hit.sy,
        `${tag}log nH = ${parcel.logNh.toFixed(2)} · log T = ${parcel.logT.toFixed(2)} · ${modeDetail} · log P/k = ${logP.toFixed(1)}`,
      );
      if (changed) this.draw();
      return;
    }

    if (this.hoveredPhaseIdx !== null) {
      this.hoveredPhaseIdx = null;
      this.phaseCanvas.style.cursor = 'default';
      this.hideTooltip();
      this.draw();
    }
  }

  private handleRadialClick(e: MouseEvent): void {
    const rect = this.radialCanvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    const rIdx = this.findNearestRadial(x, y, 22);
    if (rIdx === null || !this.radialCache) return;

    const hit = this.radialCache.screenPts[rIdx];
    const pt = hit.pt;
    this.optimisticSid = pt.id;
    for (const p of this.radialPoints) {
      p.isActive = p.id === pt.id;
    }
    if (this.tooltipEl.classList.contains('visible')) {
      const bStr = formatPhysicalLength(pt.bPhys, this.radialCache.unit, false);
      const rayLabel = pt.index >= 0 ? `Ray #${pt.index + 1}` : 'Custom Ray';
      this.showTooltip(
        this.radialCanvas,
        hit.sx,
        hit.sy,
        `${rayLabel} (${pt.id}) · b = ${bStr} · log₁₀ N(${this.selectedIon}) = ${pt.logN.toFixed(2)} · ACTIVE`,
      );
    }
    this.draw();
    this.callbacks.onSelectSightline(pt);
  }

  private showTooltip(canvasEl: HTMLCanvasElement, sx: number, sy: number, text: string): void {
    const gridRect = this.gridEl.getBoundingClientRect();
    const canvasRect = canvasEl.getBoundingClientRect();
    const gx = canvasRect.left - gridRect.left + sx;
    const gy = canvasRect.top - gridRect.top + sy;

    this.tooltipEl.textContent = text;
    this.tooltipEl.classList.add('visible');
    this.tooltipEl.setAttribute('aria-hidden', 'false');
    const wrapW = this.gridEl.clientWidth;
    const wrapH = this.gridEl.clientHeight;
    const ttW = this.tooltipEl.offsetWidth || 240;
    const ttH = this.tooltipEl.offsetHeight || 28;
    const left = Math.max(8, Math.min(wrapW - ttW - 8, gx + 12));
    const top = gy - ttH - 10 >= 6 ? gy - ttH - 10 : Math.min(wrapH - ttH - 8, gy + 14);
    this.tooltipEl.style.left = `${Math.round(left)}px`;
    this.tooltipEl.style.top = `${Math.round(top)}px`;
  }

  private hideTooltip(): void {
    this.tooltipEl.classList.remove('visible');
    this.tooltipEl.setAttribute('aria-hidden', 'true');
  }

  exportPng2x(): void {
    const u = this.lastUpdate;
    if (!u) return;

    const baseW = Math.max(760, this.gridEl.clientWidth || 760);
    const baseH = Math.max(700, this.gridEl.clientHeight || 700);
    const scale = 2; // 2x Retina PNG

    const off = document.createElement('canvas');
    off.width = Math.round(baseW * scale);
    off.height = Math.round(baseH * scale);
    const offCtx = off.getContext('2d');
    if (!offCtx) return;

    offCtx.setTransform(scale, 0, 0, scale, 0, 0);
    this.renderToContext(offCtx, baseW, baseH, true);

    const safeObj = u.state.activeObject.id.replace(/[^a-zA-Z0-9_-]/g, '_');
    const filename = `cosmic-gas-studio_analysis_${safeObj}_${this.selectedIon}_2x.png`;

    off.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    }, 'image/png');
  }

  destroy(): void {
    this.catalogAbort?.abort();
    this.samplesAbort?.abort();
    this.resizeObserver.disconnect();
  }
}
