import {
  fetchRadialProfiles,
  NoGasCellsError,
  runObsCrossmatch,
  type CoolCoreScorecard,
  type ObsCrossmatchResult,
  type ObsPoint,
  type ObsSurvey,
  type RadialProfileSector,
  type RadialProfilesRequest,
  type RadialProfilesResponse,
  type RadialShellBin,
} from '../api/client';
import type { CosmicObject, EngineMode, ThemeMode } from '../types';
import { uisfx } from '../utils/uisfx';
import { drawMathText, escapeHtml, formatMathHtml } from '../utils/mathFormat';
import { iconSvg } from './IconSprite';
import {
  ObsOverlayPicker,
  drawObsEnvelopeBand,
  drawObsPoints,
  getObsDrawPalette,
  renderScorecardIntoElement,
} from './ObsOverlayPicker';

import { downloadTextFile as triggerDownload } from '../lib/exportUtils';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
import { UI_SANS, UI_MONO } from '../utils/typography';
const STYLES_ID = 'cgs-radial-profiles-w30a-styles';
const K_B_KEV = 8.617333262e-8;

type XAxisMode = 'r200' | 'kpc';
type PanelId = 'density-temp' | 'entropy' | 'precipitation' | 'mdot';

interface PanelPalette {
  isLight: boolean;
  cardBg: string;
  plotBg: string;
  border: string;
  grid: string;
  axis: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  neLine: string;
  neBand: string;
  tempLine: string;
  tslLine: string;
  entropyLine: string;
  entropyBand: string;
  acceptFill: string;
  acceptStroke: string;
  precipLine: string;
  voitBandFill: string;
  voitBandStroke: string;
  voitLine10: string;
  coldLine: string;
  warmLine: string;
  hotLine: string;
  netLine: string;
  zeroLine: string;
  crosshair: string;
}

function readPalette(isLight: boolean): PanelPalette {
  if (isLight) {
    return {
      isLight: true,
      cardBg: '#fcfcf9',
      plotBg: '#f6f6f1',
      border: 'rgba(17, 19, 24, 0.14)',
      grid: 'rgba(17, 19, 24, 0.085)',
      axis: 'rgba(17, 19, 24, 0.34)',
      textPrimary: '#111318',
      textSecondary: '#2c313c',
      textMuted: '#4b515e',
      neLine: '#0369a1',
      neBand: 'rgba(3, 105, 161, 0.14)',
      tempLine: '#b45309',
      tslLine: '#be123c',
      entropyLine: '#6d28d9',
      entropyBand: 'rgba(109, 40, 217, 0.14)',
      acceptFill: 'rgba(154, 101, 8, 0.10)',
      acceptStroke: 'rgba(154, 101, 8, 0.45)',
      precipLine: '#047857',
      voitBandFill: 'rgba(180, 83, 9, 0.13)',
      voitBandStroke: 'rgba(180, 83, 9, 0.36)',
      voitLine10: '#9a3412',
      coldLine: '#0284c7',
      warmLine: '#b45309',
      hotLine: '#dc2626',
      netLine: 'rgba(17, 19, 24, 0.72)',
      zeroLine: 'rgba(17, 19, 24, 0.42)',
      crosshair: 'rgba(154, 101, 8, 0.65)',
    };
  }
  return {
    isLight: false,
    cardBg: '#101218',
    plotBg: '#0a0c10',
    border: 'rgba(255, 255, 255, 0.10)',
    grid: 'rgba(255, 255, 255, 0.075)',
    axis: 'rgba(255, 255, 255, 0.28)',
    textPrimary: '#f4f5f7',
    textSecondary: '#c0c6d2',
    textMuted: '#8d96a8',
    neLine: '#38bdf8',
    neBand: 'rgba(56, 189, 248, 0.17)',
    tempLine: '#f59e0b',
    tslLine: '#fb7185',
    entropyLine: '#a78bfa',
    entropyBand: 'rgba(167, 139, 250, 0.17)',
    acceptFill: 'rgba(220, 168, 67, 0.11)',
    acceptStroke: 'rgba(220, 168, 67, 0.46)',
    precipLine: '#34d399',
    voitBandFill: 'rgba(245, 158, 11, 0.14)',
    voitBandStroke: 'rgba(245, 158, 11, 0.40)',
    voitLine10: '#fbbf24',
    coldLine: '#38bdf8',
    warmLine: '#f59e0b',
    hotLine: '#fb7185',
    netLine: 'rgba(244, 245, 247, 0.78)',
    zeroLine: 'rgba(255, 255, 255, 0.36)',
    crosshair: 'rgba(242, 207, 128, 0.72)',
  };
}

function ensureStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(STYLES_ID)) return;
  const style = document.createElement('style');
  style.id = STYLES_ID;
  style.textContent = `
    .radial-profiles-root {
      flex: 1;
      min-width: 0;
      min-height: 0;
      display: flex;
      flex-direction: column;
      background: var(--canvas-bg);
      color: var(--text-primary);
      font-family: ${UI_SANS};
      position: relative;
      overflow: hidden;
    }
    .rp-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      padding: 4px 10px;
      background: var(--bg-chrome);
      border-bottom: 1px solid var(--border-hairline);
      flex-shrink: 0;
      min-width: 0;
      overflow: hidden;
    }
    .rp-header-group {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
      flex-shrink: 0;
    }
    .rp-header-group.is-right {
      flex-shrink: 1;
      overflow: hidden;
    }
    .rp-seg {
      display: inline-flex;
      align-items: center;
      height: 30px;
      padding: 2px;
      border-radius: 7px;
      background: var(--bg-hover);
      border: 1px solid var(--border-hairline);
      gap: 1px;
      flex-shrink: 0;
    }
    .rp-seg-btn {
      height: 24px;
      min-height: 24px;
      min-width: 24px;
      padding: 0 7px;
      border-radius: 5px;
      font-size: 11px;
      font-weight: 500;
      color: var(--text-secondary);
      white-space: nowrap;
    }
    .rp-seg-btn:hover {
      color: var(--text-primary);
    }
    .rp-seg-btn.active {
      background: var(--accent-soft);
      color: var(--accent-text);
      border: 1px solid var(--accent-border);
      font-weight: 600;
    }
    .rp-cc-pill {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      height: 23px;
      padding: 0 7px;
      border-radius: 6px;
      font-size: 10.5px;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      border: 1px solid var(--border-strong);
      background: var(--bg-surface-2);
      color: var(--text-primary);
      overflow: hidden;
      text-overflow: ellipsis;
      min-width: 0;
    }
    .rp-cc-pill.is-scc {
      border-color: rgba(52, 211, 153, 0.45);
      background: rgba(16, 185, 129, 0.14);
      color: #34d399;
    }
    [data-theme='light'] .rp-cc-pill.is-scc {
      border-color: rgba(4, 120, 87, 0.40);
      background: rgba(16, 185, 129, 0.12);
      color: #047857;
    }
    .rp-cc-pill.is-wcc {
      border-color: var(--accent-border);
      background: var(--accent-soft);
      color: var(--accent-text);
    }
    .rp-cc-pill.is-ncc {
      border-color: rgba(251, 113, 133, 0.45);
      background: rgba(244, 63, 94, 0.14);
      color: #fb7185;
    }
    [data-theme='light'] .rp-cc-pill.is-ncc {
      border-color: rgba(190, 18, 60, 0.40);
      background: rgba(244, 63, 94, 0.11);
      color: #be123c;
    }
    .rp-source-tag {
      display: inline-flex;
      align-items: center;
      height: 22px;
      padding: 0 7px;
      border-radius: 5px;
      font-size: 10.5px;
      font-weight: 500;
      font-variant-numeric: tabular-nums;
      color: var(--text-secondary);
      background: var(--bg-hover);
      border: 1px solid var(--border-hairline);
      white-space: nowrap;
      flex-shrink: 0;
    }
    .rp-export-btn {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      height: 24px;
      min-height: 24px;
      min-width: 24px;
      padding: 0 8px;
      border-radius: 6px;
      font-size: 11px;
      font-weight: 500;
      color: var(--text-secondary);
      background: var(--bg-hover);
      border: 1px solid var(--border-hairline);
      white-space: nowrap;
      flex-shrink: 0;
    }
    .rp-export-btn:hover {
      color: var(--text-primary);
      border-color: var(--border-strong);
      background: var(--bg-active);
    }
    .rp-export-btn.is-done {
      border-color: var(--accent-border);
      background: var(--accent-soft);
      color: var(--accent-text);
    }
    .rp-grid {
      flex: 1;
      min-width: 0;
      min-height: 0;
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      grid-template-rows: repeat(2, minmax(0, 1fr));
      gap: 7px;
      padding: 7px 8px;
      position: relative;
      overflow: hidden;
    }
    .rp-card {
      position: relative;
      min-width: 0;
      min-height: 0;
      border-radius: 9px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-chrome);
      overflow: hidden;
      display: flex;
    }
    .rp-canvas {
      display: block;
      width: 100%;
      height: 100%;
      cursor: crosshair;
    }
    .rp-scorecard {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 4px 6px;
      padding: 5px 8px;
      background: var(--bg-chrome);
      border-top: 1px solid var(--border-hairline);
      flex-shrink: 0;
      min-width: 0;
    }
    .rp-metrics-row {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 4px 5px;
      min-width: 0;
      flex: 1 1 auto;
    }
    .rp-metric {
      display: inline-flex;
      align-items: baseline;
      gap: 3.5px;
      padding: 1.5px 6px;
      border-radius: 5px;
      background: var(--bg-hover);
      border: 1px solid var(--border-hairline);
      font-size: 10.5px;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }
    .rp-metric-k {
      color: var(--text-muted);
      font-weight: 500;
    }
    .rp-metric-v {
      color: var(--text-primary);
      font-weight: 600;
    }
    .rp-relax-tag {
      font-size: 10px;
      font-weight: 600;
      padding: 1px 5px;
      border-radius: 4px;
      margin-left: 2px;
    }
    .rp-relax-tag.is-relaxed {
      background: rgba(16, 185, 129, 0.16);
      color: #34d399;
    }
    [data-theme='light'] .rp-relax-tag.is-relaxed {
      background: rgba(4, 120, 87, 0.12);
      color: #047857;
    }
    .rp-relax-tag.is-disturbed {
      background: rgba(245, 158, 11, 0.16);
      color: #fbbf24;
    }
    [data-theme='light'] .rp-relax-tag.is-disturbed {
      background: rgba(180, 83, 9, 0.12);
      color: #b45309;
    }
    .rp-prov {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      font-size: 10.5px;
      color: var(--text-muted);
      white-space: nowrap;
      flex-shrink: 0;
      padding: 2px 6px;
      border-radius: 5px;
      border: 1px solid transparent;
      cursor: help;
    }
    .rp-prov:hover {
      color: var(--text-primary);
      border-color: var(--border-hairline);
      background: var(--bg-hover);
    }
    .rp-tooltip {
      position: absolute;
      pointer-events: none;
      z-index: 30;
      padding: 7px 9px;
      border-radius: 8px;
      background: var(--bg-glass-strong);
      border: 1px solid var(--border-strong);
      box-shadow: var(--shadow-float);
      color: var(--text-primary);
      font-family: ${UI_MONO};
      font-size: 11px;
      line-height: 1.45;
      white-space: pre-line;
      opacity: 0;
      transition: opacity 90ms ease;
      max-width: 280px;
    }
    .rp-tooltip.visible {
      opacity: 1;
    }
    .rp-loading-bar {
      position: absolute;
      top: 0;
      left: 0;
      right: 0;
      height: 2px;
      background: linear-gradient(90deg, transparent, var(--gold), transparent);
      opacity: 0;
      pointer-events: none;
      transition: opacity 140ms ease;
    }
    .rp-loading-bar.active {
      opacity: 1;
    }
    .rp-cold-skeleton {
      position: absolute;
      inset: 0;
      z-index: 12;
      padding: 7px 8px;
      background: var(--canvas-bg);
      display: flex;
      flex-direction: column;
    }
    .rp-cold-skeleton[hidden] {
      display: none;
    }
    .rp-cold-skeleton .cgs-skeleton-stack.rp-skeleton-grid {
      flex: 1;
      min-height: 0;
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      grid-template-rows: repeat(2, minmax(0, 1fr));
      gap: 7px;
      padding: 0;
    }
    .rp-cold-skeleton .cgs-skeleton-card {
      height: 100%;
      justify-content: center;
      border-radius: 9px;
    }
    .rp-scorecard-skeleton {
      min-width: 180px;
      max-width: 260px;
      padding: 2px 0;
    }
    @container (max-width: 680px) {
      .rp-source-tag {
        display: none;
      }
      .rp-header {
        padding: 4px 6px;
        gap: 4px;
      }
      .rp-header-group {
        gap: 4px;
      }
      .rp-seg-btn {
        padding: 0 4.5px;
        font-size: 10px;
      }
      .rp-cc-pill {
        padding: 0 5px;
        font-size: 9.5px;
        max-width: 145px;
      }
      .rp-export-btn {
        padding: 0 5px;
        font-size: 10px;
      }
      .radial-profiles-root .obs-picker-btn {
        height: 24px;
        padding: 0 5px;
        font-size: 10px;
      }
    }
  
    @media (prefers-reduced-motion: reduce) {
      .rp-tooltip,
      .rp-loading-bar {
        animation: none !important;
        transition: none !important;
      }
    }
`;
  document.head.appendChild(style);
}

interface PlotRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface ChartPlotMeta {
  rect: PlotRect;
  xMin: number;
  xMax: number;
  logX: boolean;
}

export interface RadialProfilesPanelUpdate {
  object: CosmicObject;
  engineMode: EngineMode;
  theme: ThemeMode;
  lastSource: 'rust-local' | 'hf-cloud' | 'synthetic';
}

function fmtSci(val: number, digits = 2): string {
  if (!Number.isFinite(val) || val <= 0) return '--';
  if (val >= 0.01 && val < 1000) return val.toFixed(digits);
  return val.toExponential(digits - 1);
}

function fmtFixed(val: number, digits: number): string {
  if (!Number.isFinite(val)) return '--';
  return val.toFixed(digits);
}

function fmtSigned(val: number, digits: number): string {
  if (!Number.isFinite(val)) return '--';
  return `${val >= 0 ? '+' : ''}${val.toFixed(digits)}`;
}

function safeLog10(val: number, floor: number): number {
  const safe = Number.isFinite(val) && val > floor ? val : floor;
  return Math.log10(safe);
}

function finiteMinMax(
  values: readonly number[],
  fallbackMin: number,
  fallbackMax: number,
): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i];
    if (!Number.isFinite(v)) continue;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return [fallbackMin, fallbackMax];
  return [lo, hi];
}

function fmtCompact(val: number, digits = 1): string {
  if (!Number.isFinite(val)) return '--';
  const a = Math.abs(val);
  if (a >= 1000) return val.toExponential(1);
  if (a >= 100) return val.toFixed(0);
  if (a >= 10) return val.toFixed(digits);
  if (a >= 0.1) return val.toFixed(Math.max(digits, 2));
  if (a === 0) return '0';
  return val.toExponential(1);
}

export class RadialProfilesPanel {
  readonly el: HTMLElement;

  private sector: RadialProfileSector = 'all_sky';
  private xAxisMode: XAxisMode = 'r200';
  private isVisible = false;
  private lastUpdate: RadialProfilesPanelUpdate | null = null;
  private lastFetchKey: string | null = null;
  private data: RadialProfilesResponse | null = null;
  private abortCtrl: AbortController | null = null;
  private hoveredBinIdx: number | null = null;
  private hoveredPanel: PanelId | null = null;

  private loadingEl!: HTMLElement;
  private coldSkeletonEl!: HTMLElement;
  /** Why there is no profile, once the server said this object has no cells. */
  private emptyNote = '';
  private ccPillEl!: HTMLElement;
  private sourceTagEl!: HTMLElement;
  private csvBtnEl!: HTMLButtonElement;
  private latexBtnEl!: HTMLButtonElement;
  private gridEl!: HTMLElement;
  private tooltipEl!: HTMLElement;
  private scorecardMetricsEl!: HTMLElement;
  private obsPicker!: ObsOverlayPicker;
  private obsScorecardEl!: HTMLElement;
  private activeObsSurvey: ObsSurvey | null = null;
  private activeObsSubSample: string | null = null;
  private obsCrossmatch: ObsCrossmatchResult | null = null;
  private obsCrossmatchAbort: AbortController | null = null;
  private obsCrossmatchKey: string | null = null;

  private canvases!: Record<PanelId, HTMLCanvasElement>;
  private ctxs!: Record<PanelId, CanvasRenderingContext2D>;
  private plotMetas: Partial<Record<PanelId, ChartPlotMeta>> = {};
  private resizeObserver: ResizeObserver;
  private listenerAbort = new AbortController();
  private destroyed = false;
  private resizeRafId: number | null = null;
  private exportFlashTimers = new Set<number>();

  constructor() {
    ensureStyles();
    this.el = document.createElement('div');
    this.el.className = 'radial-profiles-root';
    this.render();
    this.bindEvents();

    this.resizeObserver = new ResizeObserver(() => {
      if (!this.destroyed && this.isVisible) this.resize();
    });
    this.resizeObserver.observe(this.gridEl);
  }

  private render(): void {
    const provTitle = [
      'Methodology & Literature Provenance:',
      'T_sl: Mazzotta et al. (2004, MNRAS 354, 10) spectroscopic-like temperature (T > 0.5 keV)',
      'K(r) & ACCEPT envelope: Cavagnolo et al. (2009, ApJS 182, 12); Voit et al. (2005)',
      't_cool/t_ff precipitation band (5-20): Voit et al. (2015, Nature 519, 203)',
      'Cool-Core & Relaxedness (K0, t_cool,0, c_SB, alpha_SB, Delta r/R200c): Hudson et al. (2010); Lehle et al. (2024, TNG-Cluster)',
    ].join('\n');

    this.el.innerHTML = `
      <div class="rp-loading-bar" data-rp-loading></div>
      <div class="rp-header" data-rp-header>
        <div class="rp-header-group">
          <div class="rp-seg" role="group" aria-label="Spherical or azimuthal sector">
            <button
              type="button"
              class="rp-seg-btn active"
              data-rp-sector="all_sky"
              data-cursor="pointer"
              data-tip-title="All-Sky Spherical Shells"
              data-tip="Average gas thermodynamics over full 4π solid-angle concentric radial shells."
              data-tip-physics="Full 4π spherical average"
            >All</button>
            <button
              type="button"
              class="rp-seg-btn"
              data-rp-sector="major_disk"
              data-cursor="pointer"
              data-tip-title="Major-Axis Disk Sector"
              data-tip="Restrict radial profiles to the equatorial disk plane to isolate co-rotating accretion."
              data-tip-physics="|Φ| < 30° from galaxy major axis"
            >Disk</button>
            <button
              type="button"
              class="rp-seg-btn"
              data-rp-sector="minor_outflow"
              data-cursor="pointer"
              data-tip-title="Minor-Axis Outflow Cone"
              data-tip="Restrict radial profiles to the biconical polar region driven by stellar or AGN winds."
              data-tip-physics="|Φ| > 60° along polar minor axis"
            >Outflow</button>
          </div>
          <div class="rp-seg" role="group" aria-label="Radial X-axis units">
            <button
              type="button"
              class="rp-seg-btn active"
              data-rp-xaxis="r200"
              data-cursor="pointer"
              data-tip-title="Virial-Normalized Radius"
              data-tip="Scale galactocentric radius by R₂₀₀c for self-similar halo &amp; cluster comparisons."
              data-tip-physics="x = r / R₂₀₀c"
            >r / R200c</button>
            <button
              type="button"
              class="rp-seg-btn"
              data-rp-xaxis="kpc"
              data-cursor="pointer"
              data-tip-title="Physical Radius [kpc]"
              data-tip="Display proper galactocentric distance in kiloparsecs."
              data-tip-physics="x = r [kpc]"
            >r [kpc]</button>
          </div>
          <span data-rp-obs-slot style="display:inline-flex;align-items:center;flex-shrink:0;"></span>
        </div>
        <div class="rp-header-group is-right">
          <span class="rp-cc-pill" data-rp-cc-pill data-tip-title="Cool-Core Classification" data-tip="Hudson+10 &amp; Lehle+24 cool-core diagnostic from central entropy K₀ and cooling time t_cool,0.">Awaiting profile</span>
          <span class="rp-source-tag" data-rp-source-tag data-tip-title="Profile Provenance" data-tip="Backend engine source and Rust radial binning compute latency.">--</span>
          <button
            type="button"
            class="rp-export-btn"
            data-rp-export="csv"
            data-cursor="pointer"
            data-tip-title="Export Radial Profile (CSV)"
            data-tip="Download all radial shells (nₑ, T(sl), K, t(cool)/t(ff), Ṁ) as an RFC-4180 CSV table."
          >
            ${iconSvg('download', 11)}
            <span>CSV</span>
          </button>
          <button
            type="button"
            class="rp-export-btn"
            data-rp-export="latex"
            data-cursor="pointer"
            data-tip-title="Export Radial Profile (LaTeX)"
            data-tip="Download a formatted ApJ/MNRAS deluxetable ready for manuscript inclusion."
          >
            ${iconSvg('download', 11)}
            <span>LaTeX</span>
          </button>
        </div>
      </div>

      <div class="rp-grid" data-rp-grid>
        <div class="rp-card">
          <canvas role="img" class="rp-canvas" data-rp-canvas="density-temp" data-cursor="crosshair" aria-label="Electron Density and Temperature Radial Profile"></canvas>
        </div>
        <div class="rp-card">
          <canvas role="img" class="rp-canvas" data-rp-canvas="entropy" data-cursor="crosshair" aria-label="Adiabatic Entropy K(r) Radial Profile"></canvas>
        </div>
        <div class="rp-card">
          <canvas role="img" class="rp-canvas" data-rp-canvas="precipitation" data-cursor="crosshair" aria-label="Precipitation Ratio t_cool over t_ff Radial Profile"></canvas>
        </div>
        <div class="rp-card">
          <canvas role="img" class="rp-canvas" data-rp-canvas="mdot" data-cursor="crosshair" aria-label="Multi-Phase Radial Mass Flux Mdot Profile"></canvas>
        </div>
        <div class="rp-cold-skeleton" data-rp-cold-skeleton>
          ${renderSkeletonCardStack({
            label: 'Computing radial thermodynamic profiles',
            className: 'rp-skeleton-grid',
            cards: [
              { titleWidth: 52, lineWidths: [84, 68, 76], compact: true },
              { titleWidth: 46, lineWidths: [78, 62, 70], compact: true },
              { titleWidth: 58, lineWidths: [82, 66, 72], compact: true },
              { titleWidth: 48, lineWidths: [80, 64, 74], compact: true },
            ],
          })}
        </div>
        <div class="rp-tooltip" data-rp-tooltip aria-hidden="true"></div>
      </div>

      <div class="rp-scorecard" data-rp-scorecard>
        <div class="rp-metrics-row" data-rp-metrics>
          ${renderSkeletonLines({
            label: 'Computing cool-core scorecard metrics',
            widths: [64],
            compact: true,
            className: 'rp-scorecard-skeleton',
          })}
        </div>
        <div class="obs-scorecard-pill is-inline" data-rp-obs-scorecard hidden></div>
        <span class="rp-prov" data-cursor="help" data-tooltip="${provTitle}">Hudson+10 / Voit+15 / Mazzotta+04 / Lehle+24</span>
      </div>
    `;

    this.loadingEl = this.el.querySelector('[data-rp-loading]')!;
    this.coldSkeletonEl = this.el.querySelector('[data-rp-cold-skeleton]')!;
    this.ccPillEl = this.el.querySelector('[data-rp-cc-pill]')!;
    this.sourceTagEl = this.el.querySelector('[data-rp-source-tag]')!;
    this.csvBtnEl = this.el.querySelector('[data-rp-export="csv"]')!;
    this.latexBtnEl = this.el.querySelector('[data-rp-export="latex"]')!;
    this.gridEl = this.el.querySelector('[data-rp-grid]')!;
    this.tooltipEl = this.el.querySelector('[data-rp-tooltip]')!;
    this.scorecardMetricsEl = this.el.querySelector('[data-rp-metrics]')!;
    this.obsScorecardEl = this.el.querySelector('[data-rp-obs-scorecard]')!;
    this.obsPicker = new ObsOverlayPicker({
      label: 'Benchmark',
      domains: ['icm_profile'],
      defaultUploadDomain: 'icm_profile',
      showSubsamplePills: true,
      onChange: (sel) => {
        if (this.destroyed) return;
        this.activeObsSurvey = sel.survey;
        this.activeObsSubSample = sel.subSample;
        this.obsCrossmatch = null;
        this.obsCrossmatchKey = null;
        if (!sel.survey) {
          this.obsCrossmatchAbort?.abort();
          this.obsCrossmatchAbort = null;
          renderScorecardIntoElement(this.obsScorecardEl, null);
        } else {
          this.refreshObsCrossmatch();
        }
        this.draw();
      },
    });
    this.el.querySelector('[data-rp-obs-slot]')?.appendChild(this.obsPicker.btnEl);

    const c1 = this.el.querySelector<HTMLCanvasElement>('[data-rp-canvas="density-temp"]')!;
    const c2 = this.el.querySelector<HTMLCanvasElement>('[data-rp-canvas="entropy"]')!;
    const c3 = this.el.querySelector<HTMLCanvasElement>('[data-rp-canvas="precipitation"]')!;
    const c4 = this.el.querySelector<HTMLCanvasElement>('[data-rp-canvas="mdot"]')!;

    this.canvases = {
      'density-temp': c1,
      entropy: c2,
      precipitation: c3,
      mdot: c4,
    };
    this.ctxs = {
      'density-temp': c1.getContext('2d')!,
      entropy: c2.getContext('2d')!,
      precipitation: c3.getContext('2d')!,
      mdot: c4.getContext('2d')!,
    };
  }

  private bindEvents(): void {
    const signal = this.listenerAbort.signal;
    this.el.querySelectorAll<HTMLButtonElement>('[data-rp-sector]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = (btn.dataset.rpSector as RadialProfileSector) || 'all_sky';
        if (next === this.sector) return;
        uisfx.play('select');
        this.sector = next;
        this.el.querySelectorAll<HTMLButtonElement>('[data-rp-sector]').forEach((b) => {
          b.classList.toggle('active', b.dataset.rpSector === next);
        });
        this.hoveredBinIdx = null;
        this.hideTooltip();
        this.refresh(true);
      }, { signal });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-rp-xaxis]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next: XAxisMode = btn.dataset.rpXaxis === 'kpc' ? 'kpc' : 'r200';
        if (next === this.xAxisMode) return;
        uisfx.play('select');
        this.xAxisMode = next;
        this.el.querySelectorAll<HTMLButtonElement>('[data-rp-xaxis]').forEach((b) => {
          b.classList.toggle('active', b.dataset.rpXaxis === next);
        });
        this.draw();
      }, { signal });
    });

    this.csvBtnEl.addEventListener('click', () => {
      if (!this.data || typeof this.data.csv !== 'string' || !this.data.csv) return;
      uisfx.play('click');
      const slug = this.safeSlug();
      triggerDownload(this.data.csv, `halosight_radial_profile_${slug}_${this.sector}.csv`, 'text/csv;charset=utf-8');
      this.flashExportButton(this.csvBtnEl, 'CSV');
    }, { signal });

    this.latexBtnEl.addEventListener('click', () => {
      if (!this.data || typeof this.data.latex !== 'string' || !this.data.latex) return;
      uisfx.play('click');
      const slug = this.safeSlug();
      triggerDownload(this.data.latex, `halosight_radial_profile_${slug}_${this.sector}.tex`, 'application/x-tex;charset=utf-8');
      if (navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(this.data.latex).catch(() => {});
      }
      this.flashExportButton(this.latexBtnEl, 'LaTeX');
    }, { signal });

    const panelIds: PanelId[] = ['density-temp', 'entropy', 'precipitation', 'mdot'];
    for (const pid of panelIds) {
      const canvas = this.canvases[pid];
      canvas.addEventListener('pointermove', (e) => this.handlePointerMove(pid, canvas, e), { signal });
      canvas.addEventListener('pointerleave', () => {
        if (this.hoveredBinIdx !== null || this.hoveredPanel !== null) {
          this.hoveredBinIdx = null;
          this.hoveredPanel = null;
          this.hideTooltip();
          this.draw();
        }
      }, { signal });
    }
  }

  private flashExportButton(btn: HTMLButtonElement, label: string): void {
    if (this.destroyed) return;
    const span = btn.querySelector('span');
    btn.classList.add('is-done');
    if (span) span.textContent = 'Saved';
    const timerId = window.setTimeout(() => {
      this.exportFlashTimers.delete(timerId);
      if (this.destroyed) return;
      btn.classList.remove('is-done');
      if (span) span.textContent = label;
    }, 1100);
    this.exportFlashTimers.add(timerId);
  }

  private safeSlug(): string {
    const raw = this.lastUpdate?.object?.id || this.data?.snapshot_name || 'halo';
    return String(raw).replace(/[^a-zA-Z0-9_-]/g, '_') || 'halo';
  }

  setVisible(visible: boolean): void {
    const changed = this.isVisible !== visible;
    this.isVisible = visible;
    if (visible) {
      if (changed || !this.data) {
        this.refresh(false);
      }
      if (this.resizeRafId !== null) {
        cancelAnimationFrame(this.resizeRafId);
        this.resizeRafId = null;
      }
      this.resizeRafId = requestAnimationFrame(() => {
        this.resizeRafId = null;
        if (this.destroyed) return;
        this.resize();
      });
    } else {
      this.hoveredBinIdx = null;
      this.hoveredPanel = null;
      this.hideTooltip();
    }
  }

  update(payload: RadialProfilesPanelUpdate): void {
    const prevKey = this.buildKey(this.lastUpdate);
    const nextKey = this.buildKey(payload);
    const themeChanged = this.lastUpdate?.theme !== payload.theme;
    this.lastUpdate = payload;
    if (!this.isVisible) return;
    if (prevKey !== nextKey || !this.data) {
      this.refresh(false);
    } else if (themeChanged) {
      this.draw();
    }
  }

  private buildKey(u: RadialProfilesPanelUpdate | null): string {
    if (!u || !u.object) return '';
    return [
      u.engineMode,
      u.lastSource,
      u.object.id ?? '',
      u.object.hdf5Path ?? '',
      u.object.cells ?? '',
      this.sector,
    ].join('|');
  }

  refresh(force: boolean): void {
    const u = this.lastUpdate;
    if (this.destroyed || !u || !u.object) return;
    const key = this.buildKey(u);
    if (!force && this.lastFetchKey === key && (this.data || this.emptyNote)) {
      this.draw();
      return;
    }
    this.lastFetchKey = key;
    this.abortCtrl?.abort();
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;
    this.loadingEl.classList.add('active');
    if (!this.data) {
      this.coldSkeletonEl.hidden = false;
    }

    const obj = u.object;
    const req: RadialProfilesRequest = {
      n_bins: 24,
      sector: this.sector,
      engine_mode: u.engineMode,
      r200c_kpc: Number.isFinite(obj.r200c) && (obj.r200c as number) > 0 ? obj.r200c : undefined,
      m200c_msun: Number.isFinite(obj.m200c) && (obj.m200c as number) > 0 ? obj.m200c : undefined,
      mstar_msun: Number.isFinite(obj.mstar) && (obj.mstar as number) > 0 ? obj.mstar : undefined,
      halo_meta: {
        name: obj.name,
        scale: obj.scale,
        m200c: obj.m200c,
        r200c: obj.r200c,
        mstar: obj.mstar,
        redshift: obj.redshift,
      },
    };

    fetchRadialProfiles(req, ctrl.signal)
      .then((res) => {
        if (this.destroyed || ctrl.signal.aborted || this.abortCtrl !== ctrl) return;
        if (
          !res ||
          typeof res !== 'object' ||
          !Array.isArray(res.bins) ||
          !res.scorecard ||
          typeof res.scorecard !== 'object'
        ) {
          this.lastFetchKey = null;
          this.loadingEl.classList.remove('active');
          this.coldSkeletonEl.hidden = true;
          if (!this.data) {
            this.ccPillEl.textContent = 'Profile unavailable';
            this.scorecardMetricsEl.innerHTML = '';
          }
          return;
        }
        this.data = res;
        this.emptyNote = '';
        this.loadingEl.classList.remove('active');
        this.coldSkeletonEl.hidden = true;
        this.syncHeaderAndScorecard(res);
        this.refreshObsCrossmatch();
        this.resize();
      })
      .catch((err) => {
        if (
          this.destroyed ||
          ctrl.signal.aborted ||
          this.abortCtrl !== ctrl ||
          (err instanceof DOMException && err.name === 'AbortError')
        ) {
          return;
        }
        // No cells is a final answer; any other failure is asked again.
        this.emptyNote = err instanceof NoGasCellsError ? err.message : '';
        if (!this.emptyNote) this.lastFetchKey = null;
        this.loadingEl.classList.remove('active');
        this.coldSkeletonEl.hidden = true;
        // The profile on screen may be the last object's.
        this.data = null;
        this.ccPillEl.classList.remove('is-scc', 'is-wcc', 'is-ncc');
        this.ccPillEl.textContent = 'Profile unavailable';
        this.sourceTagEl.textContent = '--';
        delete this.sourceTagEl.dataset.tooltip;
        delete this.ccPillEl.dataset.tooltip;
        this.scorecardMetricsEl.innerHTML = '';
        this.resize();
      });
  }

  private syncHeaderAndScorecard(res: RadialProfilesResponse): void {
    const sc: CoolCoreScorecard = res.scorecard;
    const rawCode = typeof sc.classification_code === 'string' ? sc.classification_code.trim() : '';
    const code = rawCode === 'SCC' || rawCode === 'NCC' || rawCode === 'WCC' ? rawCode : 'WCC';
    const classification = typeof sc.classification === 'string' && sc.classification.trim()
      ? sc.classification
      : code;
    this.ccPillEl.classList.remove('is-scc', 'is-wcc', 'is-ncc');
    this.ccPillEl.classList.add(
      code === 'SCC' ? 'is-scc' : code === 'NCC' ? 'is-ncc' : 'is-wcc',
    );
    this.ccPillEl.innerHTML = formatMathHtml(
      `${code}, t_c/t_ff ${fmtCompact(sc.min_tcool_tff, 1)}, K_0 ${fmtCompact(sc.k0_kev_cm2, 1)}`,
    );
    this.ccPillEl.dataset.tooltip = `${classification}, min(t(cool)/t(ff)) = ${fmtCompact(sc.min_tcool_tff, 2)}, t(cool,0) = ${fmtCompact(sc.tcool0_gyr, 2)} Gyr, K₀ = ${fmtCompact(sc.k0_kev_cm2, 1)} keV cm²`;

    const sourceKind = typeof res.source_kind === 'string' && res.source_kind.trim()
      ? res.source_kind
      : 'Unknown';
    const snapshotName = typeof res.snapshot_name === 'string' && res.snapshot_name.trim()
      ? res.snapshot_name
      : 'halo';
    const numCells = Number.isFinite(res.num_cells) && res.num_cells > 0 ? res.num_cells : 0;
    const elapsedMs = Number.isFinite(res.elapsed_ms) && res.elapsed_ms >= 0 ? res.elapsed_ms : 0;
    const isLocal = sourceKind.toLowerCase().includes('voronoi');
    const shortSrc = isLocal ? '3D Voronoi' : sourceKind;
    const msStr = elapsedMs < 10 ? elapsedMs.toFixed(1) : Math.round(elapsedMs).toString();
    this.sourceTagEl.textContent = `${shortSrc}, ${msStr} ms`;
    this.sourceTagEl.dataset.tooltip = `${sourceKind}, ${snapshotName}${numCells > 0 ? ` (${numCells.toLocaleString()} cells)` : ''}, Computed in ${elapsedMs.toFixed(1)} ms`;

    const relaxedLabel = typeof sc.relaxedness_label === 'string' && sc.relaxedness_label.trim()
      ? sc.relaxedness_label
      : 'Unknown';
    const relaxCls = relaxedLabel === 'Relaxed' ? 'is-relaxed' : 'is-disturbed';
    const bhseStr = sc.b_hse_median != null && Number.isFinite(sc.b_hse_median)
      ? fmtSigned(sc.b_hse_median, 2)
      : '--';

    this.scorecardMetricsEl.innerHTML = `
      <span class="rp-metric" data-tooltip="Central adiabatic entropy K0 inside 0.012 R500c"><span class="rp-metric-k">${formatMathHtml('K_0')}</span><span class="rp-metric-v">${formatMathHtml(`${fmtCompact(sc.k0_kev_cm2, 1)} keV cm^2`)}</span></span>
      <span class="rp-metric" data-tooltip="Central radiative cooling time t_cool,0 inside 0.012 R500c"><span class="rp-metric-k">${formatMathHtml('t_cool,0')}</span><span class="rp-metric-v">${fmtCompact(sc.tcool0_gyr, 2)} Gyr</span></span>
      <span class="rp-metric" data-tooltip="X-ray surface-brightness concentration S_X(<40 kpc)/S_X(<400 kpc)"><span class="rp-metric-k">${formatMathHtml('c_SB')}</span><span class="rp-metric-v">${fmtFixed(sc.c_sb, 3)}</span></span>
      <span class="rp-metric" data-tooltip="Central electron density cuspiness -d ln(ne)/d ln(r) at 0.04 R500c"><span class="rp-metric-k">${formatMathHtml('alpha_SB')}</span><span class="rp-metric-v">${fmtFixed(sc.alpha_sb, 2)}</span></span>
      <span class="rp-metric" data-tooltip="Minimum precipitation ratio min(t_cool/t_ff) across 0.01-0.5 R200c"><span class="rp-metric-k">${formatMathHtml('min t_c/t_ff')}</span><span class="rp-metric-v">${fmtCompact(sc.min_tcool_tff, 1)}</span></span>
      <span class="rp-metric" data-tooltip="Gas center-of-mass offset Delta r / R200c (< 0.07 = Relaxed)"><span class="rp-metric-k">${formatMathHtml('Δr/R_200c')}</span><span class="rp-metric-v">${fmtFixed(sc.com_offset_r200, 3)}</span><span class="rp-relax-tag ${relaxCls}">${escapeHtml(relaxedLabel)}</span></span>
      <span class="rp-metric" data-tooltip="Median hydrostatic mass bias b_HSE = 1 - M_HSE / M_true"><span class="rp-metric-k">${formatMathHtml('b_HSE')}</span><span class="rp-metric-v">${bhseStr}</span></span>
    `;
  }

  resize(): void {
    if (!this.isVisible) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const panelIds: PanelId[] = ['density-temp', 'entropy', 'precipitation', 'mdot'];
    for (const pid of panelIds) {
      const c = this.canvases[pid];
      const w = c.clientWidth;
      const h = c.clientHeight;
      if (w > 0 && h > 0) {
        c.width = Math.round(w * dpr);
        c.height = Math.round(h * dpr);
        this.ctxs[pid].setTransform(dpr, 0, 0, dpr, 0, 0);
      }
    }
    this.draw();
  }

  private getXVal(b: RadialShellBin): number {
    const raw = this.xAxisMode === 'r200' ? b.r_over_r200 : b.r_mid_kpc;
    const floor = this.xAxisMode === 'r200' ? 1e-4 : 1e-3;
    return Number.isFinite(raw) && raw > floor ? raw : floor;
  }

  private getXLabel(): string {
    return this.xAxisMode === 'r200' ? 'r / R200c' : 'r [kpc]';
  }

  private getPopulatedBins(): Array<{ idx: number; bin: RadialShellBin }> {
    if (!this.data || !Array.isArray(this.data.bins)) return [];
    const out: Array<{ idx: number; bin: RadialShellBin }> = [];
    for (let i = 0; i < this.data.bins.length; i++) {
      const b = this.data.bins[i];
      if (!b || typeof b !== 'object') continue;
      const xRaw = this.xAxisMode === 'r200' ? b.r_over_r200 : b.r_mid_kpc;
      if (Number.isFinite(b.cell_count) && b.cell_count > 0 && Number.isFinite(xRaw)) {
        out.push({ idx: i, bin: b });
      }
    }
    return out;
  }

  draw(): void {
    if (!this.isVisible) return;
    const isLight =
      this.lastUpdate?.theme === 'light' ||
      (typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light');
    const pal = readPalette(isLight);

    const panels: PanelId[] = ['density-temp', 'entropy', 'precipitation', 'mdot'];
    for (const pid of panels) {
      const c = this.canvases[pid];
      const ctx = this.ctxs[pid];
      const w = c.clientWidth;
      const h = c.clientHeight;
      if (w <= 0 || h <= 0) continue;
      ctx.save();
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = pal.cardBg;
      ctx.fillRect(0, 0, w, h);
      this.plotMetas[pid] = this.drawPanel(ctx, pid, { x: 0, y: 0, w, h }, pal, false);
      ctx.restore();
    }
  }

  /** Render full 2x2 publication composite for AnalysisView 2x Retina PNG export. */
  renderExportToCanvas(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    themeOverride?: 'light' | 'dark',
  ): void {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return;
    const isLight =
      themeOverride !== undefined
        ? themeOverride === 'light'
        : this.lastUpdate?.theme === 'light' ||
          (typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light');
    const pal = readPalette(isLight);
    ctx.save();
    ctx.fillStyle = isLight ? '#ebebe5' : '#07080b';
    ctx.fillRect(0, 0, width, height);

    const headerH = 34;
    const footerH = 26;
    const pad = 10;
    const gap = 8;

    ctx.fillStyle = pal.textPrimary;
    ctx.font = `600 13px ${UI_SANS}`;
    const title = this.data && this.data.scorecard
      ? `${this.data.snapshot_name || 'halo'}, ${this.data.source_kind || 'Unknown'}, ${this.data.scorecard.classification || ''}`
      : 'Radial Thermodynamic Profiles';
    ctx.fillText(title, pad + 2, 22);

    const availW = width - pad * 2 - gap;
    const availH = height - headerH - footerH - pad - gap;
    const cellW = availW * 0.5;
    const cellH = availH * 0.5;
    const layout: Array<[PanelId, number, number]> = [
      ['density-temp', pad, headerH],
      ['entropy', pad + cellW + gap, headerH],
      ['precipitation', pad, headerH + cellH + gap],
      ['mdot', pad + cellW + gap, headerH + cellH + gap],
    ];

    for (const [pid, x, y] of layout) {
      ctx.save();
      ctx.fillStyle = pal.cardBg;
      ctx.strokeStyle = pal.border;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(x, y, cellW, cellH, 8);
      ctx.fill();
      ctx.stroke();
      ctx.clip();
      this.drawPanel(ctx, pid, { x, y, w: cellW, h: cellH }, pal, true);
      ctx.restore();
    }

    if (this.data && this.data.scorecard) {
      const sc = this.data.scorecard;
      ctx.fillStyle = pal.textSecondary;
      ctx.font = `500 11px ${UI_SANS}`;
      const foot = `K_0 = ${fmtCompact(sc.k0_kev_cm2, 1)} keV cm^2, t_cool,0 = ${fmtCompact(sc.tcool0_gyr, 2)} Gyr, c_SB = ${fmtFixed(sc.c_sb, 3)}, alpha_SB = ${fmtFixed(sc.alpha_sb, 2)}, min(t_cool/t_ff) = ${fmtCompact(sc.min_tcool_tff, 1)}, Δr/R_200c = ${fmtFixed(sc.com_offset_r200, 3)} (${sc.relaxedness_label || 'Unknown'})`;
      drawMathText(ctx, foot, pad + 2, height - 9, { maxWidth: Math.max(10, width - pad * 2 - 4) });
    }
    ctx.restore();
  }

  private drawPanel(
    ctx: CanvasRenderingContext2D,
    pid: PanelId,
    box: PlotRect,
    pal: PanelPalette,
    isExport: boolean,
  ): ChartPlotMeta {
    const compact = box.w < 360 || box.h < 200;
    const padL = pid === 'mdot' ? (compact ? 48 : 54) : compact ? 44 : 50;
    const padR = pid === 'density-temp' ? (compact ? 42 : 48) : compact ? 12 : 16;
    const padT = compact ? 24 : 28;
    const padB = compact ? 26 : 30;
    const rect: PlotRect = {
      x: box.x + padL,
      y: box.y + padT,
      w: Math.max(40, box.w - padL - padR),
      h: Math.max(40, box.h - padT - padB),
    };

    // Plot interior background
    ctx.fillStyle = pal.plotBg;
    ctx.fillRect(rect.x, rect.y, rect.w, rect.h);

    const pop = this.getPopulatedBins();
    if (!this.data || pop.length === 0) {
      ctx.fillStyle = pal.textMuted;
      ctx.font = `500 11.5px ${UI_SANS}`;
      ctx.textAlign = 'center';
      const text = this.data ? 'No populated radial shells in this sector' : this.emptyNote || 'Profile unavailable';
      ctx.fillText(text, rect.x + rect.w * 0.5, rect.y + rect.h * 0.5, rect.w - 8);
      ctx.textAlign = 'left';
      return { rect, xMin: -2, xMax: 0.2, logX: true };
    }

    const xLogs = pop.map(({ bin }) => Math.log10(this.getXVal(bin)));
    const [rawXMin, rawXMax] = finiteMinMax(xLogs, -2, 0.2);
    const xMin = rawXMin - 0.06;
    const xMax = rawXMax + 0.06;
    const mapX = (lx: number) => rect.x + ((lx - xMin) / Math.max(1e-6, xMax - xMin)) * rect.w;

    // Vertical log-x gridlines & ticks
    const tickLo = Math.ceil(xMin);
    const tickHi = Math.floor(xMax);
    const xTicks: number[] = [];
    for (let p = tickLo; p <= tickHi; p++) {
      xTicks.push(p);
    }
    if (xTicks.length < 3) {
      const steps = 4;
      xTicks.length = 0;
      for (let k = 0; k <= steps; k++) {
        xTicks.push(xMin + ((xMax - xMin) * k) / steps);
      }
    }

    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 1;
    ctx.font = `500 ${compact ? 9.5 : 10}px ${UI_MONO}`;
    ctx.fillStyle = pal.textMuted;
    ctx.textAlign = 'center';
    for (const lx of xTicks) {
      const sx = mapX(lx);
      if (sx < rect.x + 2 || sx > rect.x + rect.w - 2) continue;
      ctx.beginPath();
      ctx.moveTo(sx, rect.y);
      ctx.lineTo(sx, rect.y + rect.h);
      ctx.stroke();
      const val = Math.pow(10, lx);
      const lbl = val >= 100 ? Math.round(val).toString() : val >= 1 ? val.toFixed(1) : val.toFixed(2);
      ctx.fillText(lbl, sx, rect.y + rect.h + (compact ? 11 : 12));
    }
    ctx.fillStyle = pal.textSecondary;
    ctx.font = `500 ${compact ? 9.5 : 10}px ${UI_SANS}`;
    drawMathText(ctx, this.getXLabel(), rect.x + rect.w * 0.5, rect.y + rect.h + (compact ? 22 : 24), { align: 'center' });
    ctx.textAlign = 'left';

    if (pid === 'density-temp') {
      this.drawDensityTemp(ctx, rect, box, pop, xMin, xMax, mapX, pal, compact);
    } else if (pid === 'entropy') {
      this.drawEntropy(ctx, rect, box, pop, xMin, xMax, mapX, pal, compact);
    } else if (pid === 'precipitation') {
      this.drawPrecipitation(ctx, rect, box, pop, xMin, xMax, mapX, pal, compact);
    } else {
      this.drawMdot(ctx, rect, box, pop, xMin, xMax, mapX, pal, compact);
    }

    // Plot frame border
    ctx.strokeStyle = pal.axis;
    ctx.lineWidth = 1;
    ctx.strokeRect(rect.x, rect.y, rect.w, rect.h);

    // Synchronized vertical hover crosshair across all 4 panels
    if (!isExport && this.hoveredBinIdx !== null && Array.isArray(this.data.bins) && this.data.bins[this.hoveredBinIdx]) {
      const hb = this.data.bins[this.hoveredBinIdx];
      if (Number.isFinite(hb.cell_count) && hb.cell_count > 0) {
        const sx = mapX(Math.log10(this.getXVal(hb)));
        if (sx >= rect.x && sx <= rect.x + rect.w) {
          ctx.save();
          ctx.strokeStyle = pal.crosshair;
          ctx.lineWidth = 1.25;
          ctx.setLineDash([3, 3]);
          ctx.beginPath();
          ctx.moveTo(sx, rect.y);
          ctx.lineTo(sx, rect.y + rect.h);
          ctx.stroke();
          ctx.restore();
        }
      }
    }

    return { rect, xMin, xMax, logX: true };
  }

  private mapObsRadiusLogX(xVal: number, survey: ObsSurvey): number {
    const r500 = Number.isFinite(this.data?.r500c_kpc) && (this.data?.r500c_kpc ?? 0) > 0 ? this.data!.r500c_kpc : 150;
    const r200 = Number.isFinite(this.data?.r200c_kpc) && (this.data?.r200c_kpc ?? 0) > 0 ? this.data!.r200c_kpc : 220;
    const xLow = typeof survey.x_unit === 'string' ? survey.x_unit.toLowerCase() : '';
    let physVal = Number.isFinite(xVal) && xVal > 0 ? xVal : 1e-4;
    if (xLow.includes('r_500') || xLow.includes('r500')) {
      physVal = this.xAxisMode === 'r200' ? physVal * (r500 / Math.max(1e-3, r200)) : physVal * r500;
    } else if (xLow.includes('r_200') || xLow.includes('r200') || xLow.includes('r_vir')) {
      physVal = this.xAxisMode === 'r200' ? physVal : physVal * r200;
    } else if (xLow === 'kpc') {
      physVal = this.xAxisMode === 'r200' ? physVal / Math.max(1e-3, r200) : physVal;
    }
    return safeLog10(physVal, 1e-4);
  }

  private getObsPointsForQuantity(qty: string): ObsPoint[] {
    const survey = this.activeObsSurvey;
    if (!survey || !Array.isArray(survey.points)) return [];
    const qLow = qty.toLowerCase();
    const subFilter = this.activeObsSubSample?.toLowerCase() ?? null;
    return survey.points.filter((p) => {
      if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return false;
      const pIon = typeof p.ion === 'string' ? p.ion.toLowerCase() : null;
      const ionOk = pIon === qLow || (survey.is_custom && !pIon && qLow === 'k');
      if (!ionOk) return false;
      if (subFilter && (typeof p.sub_sample === 'string' ? p.sub_sample.toLowerCase() : '') !== subFilter) return false;
      return true;
    });
  }

  private refreshObsCrossmatch(): void {
    const survey = this.activeObsSurvey;
    const pop = this.getPopulatedBins();
    if (!survey || !this.data || pop.length < 2) {
      this.obsCrossmatch = null;
      this.obsCrossmatchKey = null;
      renderScorecardIntoElement(this.obsScorecardEl, null);
      return;
    }

    // Prefer K(r) for cross-match, fallback to ne(r) if K isn't present
    const kPts = this.getObsPointsForQuantity('K');
    const qty = kPts.length > 0 ? 'K' : 'ne';
    const targetPts = qty === 'K' ? kPts : this.getObsPointsForQuantity('ne');
    if (targetPts.length === 0) {
      this.obsCrossmatch = null;
      renderScorecardIntoElement(this.obsScorecardEl, null);
      return;
    }

    const xLow = typeof survey.x_unit === 'string' ? survey.x_unit.toLowerCase() : '';
    const simX: number[] = [];
    const simY: number[] = [];
    for (const { bin } of pop) {
      const xv = xLow === 'kpc'
        ? bin.r_mid_kpc
        : xLow.includes('r_200') || xLow.includes('r200')
          ? bin.r_over_r200
          : bin.r_over_r500;
      const yv = qty === 'K' ? bin.entropy_kev_cm2 : bin.ne_cm3;
      if (Number.isFinite(xv) && Number.isFinite(yv)) {
        simX.push(xv);
        simY.push(yv);
      }
    }
    if (simX.length < 2) {
      this.obsCrossmatch = null;
      this.obsCrossmatchKey = null;
      renderScorecardIntoElement(this.obsScorecardEl, null);
      return;
    }
    const subSamples = Array.isArray(survey.sub_samples) ? survey.sub_samples : [];
    const ions = Array.isArray(survey.ions) ? survey.ions : [];
    const subSample = this.activeObsSubSample ?? (subSamples.includes('SCC') ? 'SCC' : null);

    const key = `${survey.id}|${qty}|${subSample ?? ''}|${this.data.snapshot_name}|${this.sector}`;
    if (this.obsCrossmatchKey === key && this.obsCrossmatch) {
      renderScorecardIntoElement(this.obsScorecardEl, this.obsCrossmatch, 'dex');
      return;
    }
    this.obsCrossmatchKey = key;
    this.obsCrossmatchAbort?.abort();
    const ctrl = new AbortController();
    this.obsCrossmatchAbort = ctrl;

    void runObsCrossmatch(
      {
        survey_id: survey.id,
        ion: survey.is_custom && ions.length === 0 ? null : qty,
        sub_sample: subSample,
        use_log_y: true,
        sim_x: simX,
        sim_y: simY,
      },
      ctrl.signal,
    )
      .then((res) => {
        if (this.destroyed || ctrl.signal.aborted || this.obsCrossmatchKey !== key || this.obsCrossmatchAbort !== ctrl) return;
        this.obsCrossmatch = res;
        renderScorecardIntoElement(this.obsScorecardEl, res, 'dex');
      })
      .catch(() => {
        if (this.destroyed || ctrl.signal.aborted || this.obsCrossmatchAbort !== ctrl) return;
        this.obsCrossmatchKey = null;
        renderScorecardIntoElement(this.obsScorecardEl, null);
      });
  }

  private drawDensityTemp(
    ctx: CanvasRenderingContext2D,
    rect: PlotRect,
    box: PlotRect,
    pop: Array<{ idx: number; bin: RadialShellBin }>,
    _xMin: number,
    _xMax: number,
    mapX: (lx: number) => number,
    pal: PanelPalette,
    compact: boolean,
  ): void {
    const neLogs = pop.map(({ bin }) => safeLog10(bin.ne_cm3, 1e-10));
    const neLo = pop.map(({ bin }) => safeLog10(bin.ne_p16 || bin.ne_cm3, 1e-10));
    const neHi = pop.map(({ bin }) => safeLog10(bin.ne_p84 || bin.ne_cm3, 1e-10));
    const obsNePts = this.getObsPointsForQuantity('ne');
    const obsNeLogs = obsNePts.filter((p) => p.y > 0).map((p) => Math.log10(p.y));
    const [neMinRaw, neMaxRaw] = finiteMinMax([...neLogs, ...neLo, ...neHi, ...obsNeLogs], -5, 0);
    let yNeMin = Math.floor(neMinRaw - 0.3);
    let yNeMax = Math.ceil(neMaxRaw + 0.3);
    if (yNeMax - yNeMin < 2) {
      yNeMin -= 1;
      yNeMax += 1;
    }

    const tLogs = pop.map(({ bin }) => safeLog10(bin.t_mw_k, 100));
    const tslLogs = pop
      .filter(({ bin }) => bin.t_sl_kev != null && Number.isFinite(bin.t_sl_kev) && bin.t_sl_kev > 0)
      .map(({ bin }) => safeLog10((bin.t_sl_kev as number) / K_B_KEV, 100));
    const [tMinRaw, tMaxRaw] = finiteMinMax([...tLogs, ...(tslLogs.length ? tslLogs : tLogs)], 4, 8);
    let yTMin = Math.floor(tMinRaw - 0.3);
    let yTMax = Math.ceil(tMaxRaw + 0.3);
    if (yTMax - yTMin < 1.5) {
      yTMin -= 0.75;
      yTMax += 0.75;
    }

    const mapYNe = (v: number) => rect.y + rect.h - ((v - yNeMin) / Math.max(1e-6, yNeMax - yNeMin)) * rect.h;
    const mapYT = (v: number) => rect.y + rect.h - ((v - yTMin) / Math.max(1e-6, yTMax - yTMin)) * rect.h;

    // Horizontal grid & Left Y ticks (log10 ne)
    ctx.font = `500 ${compact ? 9.5 : 10}px ${UI_MONO}`;
    const nTicks = 4;
    for (let k = 0; k <= nTicks; k++) {
      const f = k / nTicks;
      const sy = rect.y + rect.h - f * rect.h;
      ctx.strokeStyle = pal.grid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(rect.x, sy);
      ctx.lineTo(rect.x + rect.w, sy);
      ctx.stroke();

      const neVal = yNeMin + f * (yNeMax - yNeMin);
      ctx.fillStyle = pal.neLine;
      ctx.textAlign = 'right';
      ctx.fillText(neVal.toFixed(1), rect.x - 5, sy + 3.5);

      const tVal = yTMin + f * (yTMax - yTMin);
      ctx.fillStyle = pal.tempLine;
      ctx.textAlign = 'left';
      ctx.fillText(tVal.toFixed(1), rect.x + rect.w + 5, sy + 3.5);
    }

    // Clipped curves
    ctx.save();
    ctx.beginPath();
    ctx.rect(rect.x, rect.y, rect.w, rect.h);
    ctx.clip();

    // ne 16-84% shaded band
    if (pop.length >= 2) {
      ctx.fillStyle = pal.neBand;
      ctx.beginPath();
      for (let i = 0; i < pop.length; i++) {
        const sx = mapX(Math.log10(this.getXVal(pop[i].bin)));
        const sy = mapYNe(neHi[i]);
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      }
      for (let i = pop.length - 1; i >= 0; i--) {
        const sx = mapX(Math.log10(this.getXVal(pop[i].bin)));
        const sy = mapYNe(neLo[i]);
        ctx.lineTo(sx, sy);
      }
      ctx.closePath();
      ctx.fill();
    }

    // ne solid curve
    ctx.strokeStyle = pal.neLine;
    ctx.lineWidth = 2;
    ctx.beginPath();
    pop.forEach(({ bin }, i) => {
      const sx = mapX(Math.log10(this.getXVal(bin)));
      const sy = mapYNe(neLogs[i]);
      if (i === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    });
    ctx.stroke();

    // T_mw solid curve
    ctx.strokeStyle = pal.tempLine;
    ctx.lineWidth = 2;
    ctx.beginPath();
    pop.forEach(({ bin }, i) => {
      const sx = mapX(Math.log10(this.getXVal(bin)));
      const sy = mapYT(tLogs[i]);
      if (i === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    });
    ctx.stroke();

    // Mazzotta+04 T_sl dashed curve (when > 0.5 keV cells exist)
    const hasTsl = tslLogs.length >= 2;
    if (hasTsl) {
      ctx.save();
      ctx.strokeStyle = pal.tslLine;
      ctx.lineWidth = 1.7;
      ctx.setLineDash([5, 3]);
      ctx.beginPath();
      let started = false;
      for (const { bin } of pop) {
        if (bin.t_sl_kev != null && Number.isFinite(bin.t_sl_kev) && bin.t_sl_kev > 0) {
          const sx = mapX(Math.log10(this.getXVal(bin)));
          const sy = mapYT(safeLog10(bin.t_sl_kev / K_B_KEV, 100));
          if (!started) {
            ctx.moveTo(sx, sy);
            started = true;
          } else {
            ctx.lineTo(sx, sy);
          }
        } else {
          started = false;
        }
      }
      ctx.stroke();
      ctx.restore();
    }

    // Observational n_e(r) and T_sl(r) reference bands & points (ACCEPT / TNG-Cluster / Custom)
    if (this.activeObsSurvey) {
      const survey = this.activeObsSurvey;
      const obsPal = getObsDrawPalette(pal.isLight, false);
      const subFilter = this.activeObsSubSample?.toLowerCase() ?? null;
      const bands = Array.isArray(survey.bands) ? survey.bands : [];
      for (const band of bands) {
        if (!band || typeof band.quantity !== 'string') continue;
        const q = band.quantity.toLowerCase();
        if (subFilter && (typeof band.sub_sample === 'string' ? band.sub_sample.toLowerCase() : '') !== subFilter) continue;
        if (q === 'ne') {
          drawObsEnvelopeBand(ctx, band, mapX, mapYNe, obsPal, {
            isSecondary: (band.sub_sample || '').toLowerCase() === 'ncc',
            xTransform: (xv) => this.mapObsRadiusLogX(xv, survey),
            yTransform: (yv) => safeLog10(yv, 1e-10),
          });
        } else if (q === 't_sl') {
          drawObsEnvelopeBand(ctx, band, mapX, mapYT, obsPal, {
            isSecondary: true,
            xTransform: (xv) => this.mapObsRadiusLogX(xv, survey),
            yTransform: (yv) => safeLog10(yv / K_B_KEV, 1e4),
          });
        }
      }
      if (obsNePts.length > 0) {
        drawObsPoints(ctx, obsNePts, survey, mapX, mapYNe, obsPal, {
          markerRadius: 3.4,
          xTransform: (p) => this.mapObsRadiusLogX(p.x, survey),
          yTransform: (y) => safeLog10(y, 1e-10),
          yErrTransform: (y, elo, ehi) => [
            safeLog10(y - elo, 1e-10),
            safeLog10(y + ehi, 1e-10),
          ],
        });
      }
    }
    ctx.restore();

    // Header title & compact inline legend
    ctx.textAlign = 'left';
    ctx.fillStyle = pal.textPrimary;
    ctx.font = `600 ${compact ? 10.5 : 11.5}px ${UI_SANS}`;
    drawMathText(ctx, compact ? 'Density & Temp' : 'Density n_e & Temperature T', box.x + 10, box.y + (compact ? 15 : 17));

    ctx.textAlign = 'right';
    ctx.font = `500 ${compact ? 9.5 : 10}px ${UI_SANS}`;
    const legY = box.y + (compact ? 15 : 17);
    let legX = box.x + box.w - 10;
    if (hasTsl) {
      ctx.fillStyle = pal.tslLine;
      drawMathText(ctx, 'T_sl', legX, legY, { align: 'right' });
      legX -= 28;
    }
    ctx.fillStyle = pal.tempLine;
    drawMathText(ctx, 'T_mw', legX, legY, { align: 'right' });
    legX -= 32;
    ctx.fillStyle = pal.neLine;
    drawMathText(ctx, 'n_e', legX, legY, { align: 'right' });

    // Rotated Y-axis titles
    ctx.save();
    ctx.fillStyle = pal.neLine;
    ctx.font = `500 ${compact ? 9 : 9.5}px ${UI_SANS}`;
    ctx.translate(box.x + 11, rect.y + rect.h * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'log_10 n_e [cm^-3]', 0, 0, { align: 'center', baseline: 'alphabetic' });
    ctx.restore();

    ctx.save();
    ctx.fillStyle = pal.tempLine;
    ctx.font = `500 ${compact ? 9 : 9.5}px ${UI_SANS}`;
    ctx.translate(box.x + box.w - 9, rect.y + rect.h * 0.5);
    ctx.rotate(Math.PI / 2);
    drawMathText(ctx, 'log_10 T [K]', 0, 0, { align: 'center', baseline: 'alphabetic' });
    ctx.restore();
    ctx.textAlign = 'left';
  }

  private drawEntropy(
    ctx: CanvasRenderingContext2D,
    rect: PlotRect,
    box: PlotRect,
    pop: Array<{ idx: number; bin: RadialShellBin }>,
    _xMin: number,
    _xMax: number,
    mapX: (lx: number) => number,
    pal: PanelPalette,
    compact: boolean,
  ): void {
    const kLogs = pop.map(({ bin }) => safeLog10(bin.entropy_kev_cm2, 1e-4));
    const kLo = pop.map(({ bin }) => safeLog10(bin.entropy_p16 || bin.entropy_kev_cm2, 1e-4));
    const kHi = pop.map(({ bin }) => safeLog10(bin.entropy_p84 || bin.entropy_kev_cm2, 1e-4));

    // Self-similar ACCEPT (Cavagnolo+09 / Voit+05) CC/NCC reference envelope
    const m200 = Number.isFinite(this.data?.m200c_msun) && (this.data?.m200c_msun ?? 0) > 0
      ? this.data!.m200c_msun!
      : 1.2e12;
    const kScale = 550.0 * Math.pow(Math.max(1e9, m200) / 5.0e14, 2.0 / 3.0);
    const acceptCC = pop.map(({ bin }) => {
      const r500 = Number.isFinite(bin.r_over_r500) && bin.r_over_r500 > 1e-3 ? bin.r_over_r500 : 1e-3;
      return safeLog10(kScale * (0.03 + 1.1 * Math.pow(r500, 1.1)), 1e-4);
    });
    const acceptNCC = pop.map(({ bin }) => {
      const r500 = Number.isFinite(bin.r_over_r500) && bin.r_over_r500 > 1e-3 ? bin.r_over_r500 : 1e-3;
      return safeLog10(kScale * (0.30 + 1.1 * Math.pow(r500, 1.1)), 1e-4);
    });

    const obsKPts = this.getObsPointsForQuantity('K');
    const obsKLogs = obsKPts.filter((p) => p.y > 0).map((p) => Math.log10(p.y));
    const [kMinRaw, kMaxRaw] = finiteMinMax([...kLogs, ...kLo, ...kHi, ...acceptCC, ...acceptNCC, ...obsKLogs], 0, 3);
    let yMin = Math.floor(kMinRaw - 0.25);
    let yMax = Math.ceil(kMaxRaw + 0.25);
    if (yMax - yMin < 1.8) {
      yMin -= 0.9;
      yMax += 0.9;
    }
    const mapY = (v: number) => rect.y + rect.h - ((v - yMin) / Math.max(1e-6, yMax - yMin)) * rect.h;

    // Horizontal grid & Y ticks
    ctx.font = `500 ${compact ? 9.5 : 10}px ${UI_MONO}`;
    const nTicks = 4;
    for (let k = 0; k <= nTicks; k++) {
      const f = k / nTicks;
      const sy = rect.y + rect.h - f * rect.h;
      ctx.strokeStyle = pal.grid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(rect.x, sy);
      ctx.lineTo(rect.x + rect.w, sy);
      ctx.stroke();

      const val = yMin + f * (yMax - yMin);
      ctx.fillStyle = pal.textMuted;
      ctx.textAlign = 'right';
      ctx.fillText(val.toFixed(1), rect.x - 5, sy + 3.5);
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(rect.x, rect.y, rect.w, rect.h);
    ctx.clip();

    // ACCEPT CC/NCC reference envelope
    if (pop.length >= 2) {
      ctx.fillStyle = pal.acceptFill;
      ctx.beginPath();
      for (let i = 0; i < pop.length; i++) {
        const sx = mapX(Math.log10(this.getXVal(pop[i].bin)));
        const sy = mapY(acceptNCC[i]);
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      }
      for (let i = pop.length - 1; i >= 0; i--) {
        const sx = mapX(Math.log10(this.getXVal(pop[i].bin)));
        const sy = mapY(acceptCC[i]);
        ctx.lineTo(sx, sy);
      }
      ctx.closePath();
      ctx.fill();

      ctx.save();
      ctx.strokeStyle = pal.acceptStroke;
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      pop.forEach(({ bin }, i) => {
        const sx = mapX(Math.log10(this.getXVal(bin)));
        const sy = mapY(acceptCC[i]);
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      });
      ctx.stroke();
      ctx.restore();
    }

    // 16-84% entropy scatter band
    if (pop.length >= 2) {
      ctx.fillStyle = pal.entropyBand;
      ctx.beginPath();
      for (let i = 0; i < pop.length; i++) {
        const sx = mapX(Math.log10(this.getXVal(pop[i].bin)));
        const sy = mapY(kHi[i]);
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      }
      for (let i = pop.length - 1; i >= 0; i--) {
        const sx = mapX(Math.log10(this.getXVal(pop[i].bin)));
        const sy = mapY(kLo[i]);
        ctx.lineTo(sx, sy);
      }
      ctx.closePath();
      ctx.fill();
    }

    // Median entropy K(r) line
    ctx.strokeStyle = pal.entropyLine;
    ctx.lineWidth = 2.1;
    ctx.beginPath();
    pop.forEach(({ bin }, i) => {
      const sx = mapX(Math.log10(this.getXVal(bin)));
      const sy = mapY(kLogs[i]);
      if (i === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    });
    ctx.stroke();

    // Active observational K(r) benchmark bands & error-bar points (ACCEPT / TNG-Cluster / Custom)
    if (this.activeObsSurvey) {
      const survey = this.activeObsSurvey;
      const obsPal = getObsDrawPalette(pal.isLight, false);
      const subFilter = this.activeObsSubSample?.toLowerCase() ?? null;
      const bands = Array.isArray(survey.bands) ? survey.bands : [];
      for (const band of bands) {
        if (!band || typeof band.quantity !== 'string' || band.quantity.toLowerCase() !== 'k') continue;
        if (subFilter && (typeof band.sub_sample === 'string' ? band.sub_sample.toLowerCase() : '') !== subFilter) continue;
        drawObsEnvelopeBand(ctx, band, mapX, mapY, obsPal, {
          isSecondary: (band.sub_sample || '').toLowerCase() === 'ncc',
          xTransform: (xv) => this.mapObsRadiusLogX(xv, survey),
          yTransform: (yv) => safeLog10(yv, 1e-4),
        });
      }
      if (obsKPts.length > 0) {
        drawObsPoints(ctx, obsKPts, survey, mapX, mapY, obsPal, {
          markerRadius: 3.6,
          xTransform: (p) => this.mapObsRadiusLogX(p.x, survey),
          yTransform: (y) => safeLog10(y, 1e-4),
          yErrTransform: (y, elo, ehi) => [
            safeLog10(y - elo, 1e-4),
            safeLog10(y + ehi, 1e-4),
          ],
        });
      }
    }
    ctx.restore();

    // Header & legend
    ctx.textAlign = 'left';
    ctx.fillStyle = pal.textPrimary;
    ctx.font = `600 ${compact ? 10.5 : 11.5}px ${UI_SANS}`;
    drawMathText(ctx, 'Adiabatic Entropy K(r)', box.x + 10, box.y + (compact ? 15 : 17));

    ctx.textAlign = 'right';
    ctx.font = `500 ${compact ? 9 : 9.5}px ${UI_SANS}`;
    ctx.fillStyle = this.activeObsSurvey ? (pal.isLight ? '#be123c' : '#fb7185') : pal.acceptStroke;
    drawMathText(
      ctx,
      this.activeObsSurvey ? this.activeObsSurvey.short_label : 'ACCEPT r^{1.1}',
      box.x + box.w - 10,
      box.y + (compact ? 15 : 17),
      { align: 'right' },
    );

    ctx.save();
    ctx.fillStyle = pal.textSecondary;
    ctx.font = `500 ${compact ? 9 : 9.5}px ${UI_SANS}`;
    ctx.translate(box.x + 11, rect.y + rect.h * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'log_10 K [keV cm^2]', 0, 0, { align: 'center' });
    ctx.restore();
    ctx.textAlign = 'left';
  }

  private drawPrecipitation(
    ctx: CanvasRenderingContext2D,
    rect: PlotRect,
    box: PlotRect,
    pop: Array<{ idx: number; bin: RadialShellBin }>,
    _xMin: number,
    _xMax: number,
    mapX: (lx: number) => number,
    pal: PanelPalette,
    compact: boolean,
  ): void {
    const valid = pop.filter(({ bin }) => Number.isFinite(bin.tcool_over_tff) && bin.tcool_over_tff > 0);
    const rLogs = valid.map(({ bin }) => Math.log10(bin.tcool_over_tff));

    // Always include Voit+15 precipitation band [5..20] => log10 [0.70..1.30]
    const [rMinRaw, rMaxRaw] = finiteMinMax(rLogs, 0.5, 1.5);
    let yMin = Math.min(0.2, rMinRaw) - 0.25;
    let yMax = Math.max(1.6, rMaxRaw) + 0.25;
    yMin = Math.max(-2.5, Math.floor(yMin * 2) / 2);
    yMax = Math.min(4.0, Math.ceil(yMax * 2) / 2);
    const mapY = (v: number) => rect.y + rect.h - ((v - yMin) / Math.max(0.5, yMax - yMin)) * rect.h;

    // Grid & Y ticks
    ctx.font = `500 ${compact ? 9.5 : 10}px ${UI_MONO}`;
    const nTicks = 4;
    for (let k = 0; k <= nTicks; k++) {
      const f = k / nTicks;
      const sy = rect.y + rect.h - f * rect.h;
      ctx.strokeStyle = pal.grid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(rect.x, sy);
      ctx.lineTo(rect.x + rect.w, sy);
      ctx.stroke();

      const lv = yMin + f * (yMax - yMin);
      ctx.fillStyle = pal.textMuted;
      ctx.textAlign = 'right';
      ctx.fillText(lv.toFixed(1), rect.x - 5, sy + 3.5);
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(rect.x, rect.y, rect.w, rect.h);
    ctx.clip();

    // Voit+15 Precipitation Band (t_cool / t_ff in [5, 20])
    const sy5 = mapY(Math.log10(5));
    const sy20 = mapY(Math.log10(20));
    const sy10 = mapY(1.0);
    ctx.fillStyle = pal.voitBandFill;
    ctx.fillRect(rect.x, sy20, rect.w, sy5 - sy20);
    ctx.strokeStyle = pal.voitBandStroke;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(rect.x, sy20);
    ctx.lineTo(rect.x + rect.w, sy20);
    ctx.moveTo(rect.x, sy5);
    ctx.lineTo(rect.x + rect.w, sy5);
    ctx.stroke();

    // t_cool / t_ff = 10 critical threshold line
    ctx.save();
    ctx.strokeStyle = pal.voitLine10;
    ctx.lineWidth = 1.4;
    ctx.setLineDash([5, 3]);
    ctx.beginPath();
    ctx.moveTo(rect.x, sy10);
    ctx.lineTo(rect.x + rect.w, sy10);
    ctx.stroke();
    ctx.restore();

    ctx.fillStyle = pal.voitLine10;
    ctx.font = `600 ${compact ? 8.5 : 9.5}px ${UI_MONO}`;
    ctx.textAlign = 'right';
    ctx.fillText('Voit+15 (5-20)', rect.x + rect.w - 5, sy20 + 10);
    ctx.textAlign = 'left';
    ctx.fillText('= 10', rect.x + 4, sy10 - 3);

    // Main t_cool / t_ff curve
    if (valid.length > 0) {
      ctx.strokeStyle = pal.precipLine;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      let minIdx = 0;
      let minVal = Infinity;
      valid.forEach(({ bin }, i) => {
        const sx = mapX(Math.log10(this.getXVal(bin)));
        const sy = mapY(rLogs[i]);
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
        if (bin.r_over_r200 >= 0.01 && bin.r_over_r200 <= 0.5 && bin.tcool_over_tff < minVal) {
          minVal = bin.tcool_over_tff;
          minIdx = i;
        }
      });
      ctx.stroke();

      // Highlight minimum point
      const mb = valid[minIdx].bin;
      const msx = mapX(Math.log10(this.getXVal(mb)));
      const msy = mapY(rLogs[minIdx]);
      ctx.fillStyle = pal.precipLine;
      ctx.beginPath();
      ctx.arc(msx, msy, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = pal.cardBg;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
    ctx.restore();

    // Title
    ctx.textAlign = 'left';
    ctx.fillStyle = pal.textPrimary;
    ctx.font = `600 ${compact ? 10.5 : 11.5}px ${UI_SANS}`;
    drawMathText(ctx, 'Precipitation Index t_cool / t_ff', box.x + 10, box.y + (compact ? 15 : 17));

    ctx.save();
    ctx.fillStyle = pal.textSecondary;
    ctx.font = `500 ${compact ? 9 : 9.5}px ${UI_SANS}`;
    ctx.translate(box.x + 11, rect.y + rect.h * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'log_10 (t_cool / t_ff)', 0, 0, { align: 'center' });
    ctx.restore();
    ctx.textAlign = 'left';
  }

  private drawMdot(
    ctx: CanvasRenderingContext2D,
    rect: PlotRect,
    box: PlotRect,
    pop: Array<{ idx: number; bin: RadialShellBin }>,
    _xMin: number,
    _xMax: number,
    mapX: (lx: number) => number,
    pal: PanelPalette,
    compact: boolean,
  ): void {
    const absFinite = (v: number) => (Number.isFinite(v) ? Math.abs(v) : 0);
    let maxAbs = 0.2;
    for (const { bin } of pop) {
      maxAbs = Math.max(
        maxAbs,
        absFinite(bin.mdot_in_cold),
        absFinite(bin.mdot_out_cold),
        absFinite(bin.mdot_in_warm),
        absFinite(bin.mdot_out_warm),
        absFinite(bin.mdot_in_hot),
        absFinite(bin.mdot_out_hot),
        absFinite(bin.mdot_net_msun_yr),
      );
    }

    // Sym-log scaling: asinh(y / yLin) gives smooth linear resolution around 0 + log reach at large fluxes
    const yLin = Math.max(0.05, maxAbs * 0.08);
    const sMax = Math.asinh(maxAbs * 1.18 / yLin);
    const mapY = (val: number) => {
      const s = Math.asinh(val / yLin);
      return rect.y + rect.h * 0.5 - (s / Math.max(1e-6, sMax)) * (rect.h * 0.46);
    };

    const yZero = mapY(0);

    // Symmetrical ticks around 0
    const tickVals = [-maxAbs, -maxAbs * 0.2, 0, maxAbs * 0.2, maxAbs];
    ctx.font = `500 ${compact ? 9 : 9.5}px ${UI_MONO}`;
    for (const tv of tickVals) {
      const sy = mapY(tv);
      if (sy < rect.y + 4 || sy > rect.y + rect.h - 4) continue;
      ctx.strokeStyle = tv === 0 ? pal.zeroLine : pal.grid;
      ctx.lineWidth = tv === 0 ? 1.25 : 1;
      ctx.beginPath();
      ctx.moveTo(rect.x, sy);
      ctx.lineTo(rect.x + rect.w, sy);
      ctx.stroke();

      ctx.fillStyle = tv === 0 ? pal.textPrimary : pal.textMuted;
      ctx.textAlign = 'right';
      const lbl = tv === 0 ? '0' : `${tv > 0 ? '+' : ''}${Math.abs(tv) >= 10 ? Math.round(tv).toString() : tv.toFixed(1)}`;
      ctx.fillText(lbl, rect.x - 5, sy + 3);
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(rect.x, rect.y, rect.w, rect.h);
    ctx.clip();

    const drawSeries = (getter: (b: RadialShellBin) => number, color: string, width: number, dashed = false) => {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      if (dashed) ctx.setLineDash([4, 3]);
      ctx.beginPath();
      let started = false;
      pop.forEach(({ bin }) => {
        const val = getter(bin);
        if (!Number.isFinite(val)) {
          started = false;
          return;
        }
        const sx = mapX(Math.log10(this.getXVal(bin)));
        const sy = mapY(val);
        if (!started) {
          ctx.moveTo(sx, sy);
          started = true;
        } else {
          ctx.lineTo(sx, sy);
        }
      });
      ctx.stroke();
      ctx.restore();
    };

    // Outflows (> 0) and Inflows (< 0) per temperature phase
    drawSeries((b) => b.mdot_out_cold, pal.coldLine, 1.8);
    drawSeries((b) => b.mdot_in_cold, pal.coldLine, 1.8);
    drawSeries((b) => b.mdot_out_warm, pal.warmLine, 1.6);
    drawSeries((b) => b.mdot_in_warm, pal.warmLine, 1.6);
    drawSeries((b) => b.mdot_out_hot, pal.hotLine, 1.8);
    drawSeries((b) => b.mdot_in_hot, pal.hotLine, 1.8);
    drawSeries((b) => b.mdot_net_msun_yr, pal.netLine, 1.4, true);

    // Outflow / Inflow side labels
    ctx.font = `600 ${compact ? 8.5 : 9}px ${UI_SANS}`;
    ctx.fillStyle = pal.textMuted;
    ctx.textAlign = 'left';
    ctx.fillText('+Outflow', rect.x + 5, rect.y + 11);
    ctx.fillText('-Inflow', rect.x + 5, rect.y + rect.h - 5);
    ctx.restore();

    // Header & legend
    ctx.textAlign = 'left';
    ctx.fillStyle = pal.textPrimary;
    ctx.font = `600 ${compact ? 10.5 : 11.5}px ${UI_SANS}`;
    ctx.fillText(compact ? 'Mass Flux' : 'Multi-Phase Mass Flux', box.x + 10, box.y + (compact ? 15 : 17));

    ctx.textAlign = 'right';
    ctx.font = `500 ${compact ? 9 : 9.5}px ${UI_MONO}`;
    const ly = box.y + (compact ? 15 : 17);
    let lx = box.x + box.w - 10;
    ctx.fillStyle = pal.netLine;
    ctx.fillText('Net', lx, ly);
    lx -= 28;
    ctx.fillStyle = pal.hotLine;
    ctx.fillText('Hot', lx, ly);
    lx -= 28;
    ctx.fillStyle = pal.warmLine;
    ctx.fillText('Warm', lx, ly);
    lx -= 34;
    ctx.fillStyle = pal.coldLine;
    ctx.fillText('Cold', lx, ly);

    ctx.save();
    ctx.fillStyle = pal.textSecondary;
    ctx.font = `500 ${compact ? 9 : 9.5}px ${UI_SANS}`;
    ctx.translate(box.x + 11, rect.y + rect.h * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Mdot [M_sun yr^-1]', 0, 0, { align: 'center' });
    ctx.restore();
    ctx.textAlign = 'left';
    void yZero;
  }

  private handlePointerMove(pid: PanelId, canvas: HTMLCanvasElement, e: PointerEvent): void {
    if (!this.data) return;
    const meta = this.plotMetas[pid];
    if (!meta) return;

    const cRect = canvas.getBoundingClientRect();
    const px = e.clientX - cRect.left;
    const py = e.clientY - cRect.top;
    if (
      px < meta.rect.x ||
      px > meta.rect.x + meta.rect.w ||
      py < meta.rect.y ||
      py > meta.rect.y + meta.rect.h
    ) {
      if (this.hoveredBinIdx !== null) {
        this.hoveredBinIdx = null;
        this.hoveredPanel = null;
        this.hideTooltip();
        this.draw();
      }
      return;
    }

    const frac = (px - meta.rect.x) / Math.max(1, meta.rect.w);
    const targetLogX = meta.xMin + frac * (meta.xMax - meta.xMin);
    let bestIdx: number | null = null;
    let bestDist = Infinity;
    const bins = Array.isArray(this.data.bins) ? this.data.bins : [];
    const populated = this.getPopulatedBins();
    for (let i = 0; i < populated.length; i++) {
      const { idx, bin: b } = populated[i];
      const d = Math.abs(Math.log10(this.getXVal(b)) - targetLogX);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = idx;
      }
    }

    if (bestIdx === null) {
      this.hideTooltip();
      return;
    }

    const changed = this.hoveredBinIdx !== bestIdx || this.hoveredPanel !== pid;
    this.hoveredBinIdx = bestIdx;
    this.hoveredPanel = pid;
    if (changed) this.draw();

    const b = bins[bestIdx];
    const lines = [
      `r = ${fmtCompact(b.r_mid_kpc, 1)} kpc (${fmtFixed(b.r_over_r200, 3)} R200c), N=${b.cell_count.toLocaleString()}`,
      `nₑ = ${fmtSci(b.ne_cm3, 2)} cm⁻³, T(mw) = ${fmtSci(b.t_mw_k, 2)} K${b.t_sl_kev != null && Number.isFinite(b.t_sl_kev) ? `, T(sl) = ${b.t_sl_kev.toFixed(2)} keV` : ''}`,
      `K = ${fmtCompact(b.entropy_kev_cm2, 1)} keV cm², t(cool)/t(ff) = ${fmtCompact(b.tcool_over_tff, 2)} (${fmtCompact(b.tcool_gyr, 2)}/${fmtCompact(b.tff_gyr, 2)} Gyr)`,
      `Ṁ [M☉ yr⁻¹] Cold ${fmtFixed(b.mdot_in_cold, 1)}/+${fmtFixed(b.mdot_out_cold, 1)}, Hot ${fmtFixed(b.mdot_in_hot, 1)}/+${fmtFixed(b.mdot_out_hot, 1)}, Net ${fmtSigned(b.mdot_net_msun_yr, 1)}`,
    ];
    if (b.b_hse != null && Number.isFinite(b.b_hse)) {
      lines.push(`b(HSE) = ${fmtSigned(b.b_hse, 2)}, M(enc) = ${fmtSci(b.m_enc_total_msun, 2)} M☉`);
    }

    this.showTooltip(canvas, px, py, lines.join('\n'));
  }

  private showTooltip(canvas: HTMLCanvasElement, sx: number, sy: number, text: string): void {
    const gridRect = this.gridEl.getBoundingClientRect();
    const cRect = canvas.getBoundingClientRect();
    const gx = cRect.left - gridRect.left + sx;
    const gy = cRect.top - gridRect.top + sy;

    this.tooltipEl.textContent = text;
    this.tooltipEl.classList.add('visible');
    this.tooltipEl.setAttribute('aria-hidden', 'false');

    const wrapW = this.gridEl.clientWidth;
    const wrapH = this.gridEl.clientHeight;
    const tipW = this.tooltipEl.offsetWidth || 260;
    const tipH = this.tooltipEl.offsetHeight || 74;

    const tipX = gx + 14 + tipW <= wrapW - 8 ? gx + 14 : Math.max(8, gx - tipW - 14);
    const tipY = gy - tipH - 10 >= 8 ? gy - tipH - 10 : Math.min(wrapH - tipH - 8, gy + 14);
    this.tooltipEl.style.left = `${Math.round(tipX)}px`;
    this.tooltipEl.style.top = `${Math.round(tipY)}px`;
  }

  private hideTooltip(): void {
    this.tooltipEl.classList.remove('visible');
    this.tooltipEl.setAttribute('aria-hidden', 'true');
  }

  destroy(): void {
    this.destroyed = true;
    if (this.resizeRafId !== null) {
      cancelAnimationFrame(this.resizeRafId);
      this.resizeRafId = null;
    }
    for (const timerId of this.exportFlashTimers) {
      window.clearTimeout(timerId);
    }
    this.exportFlashTimers.clear();
    this.abortCtrl?.abort();
    this.abortCtrl = null;
    this.obsCrossmatchAbort?.abort();
    this.obsCrossmatchAbort = null;
    this.listenerAbort.abort();
    this.hideTooltip();
    this.obsPicker.dispose();
    this.resizeObserver.disconnect();
  }
}
