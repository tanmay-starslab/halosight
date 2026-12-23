import '../styles/scaling-explorer-modal.css';
import {
  fetchCatalogColumns,
  fetchSubhaloDossier,
  getCachedCatalogOverview,
  loadSupplementaryCatalogs,
  queryCatalogScatter,
  runObsCrossmatch,
  subscribeCatalogOverview,
  type CatalogBinnedMedian,
  type CatalogColumnMeta,
  type CatalogColumnsOverview,
  type CatalogScatterPoint,
  type CatalogScatterQueryResponse,
  type JoinedCatalogSummary,
  type ObsCrossmatchResult,
  type ObsSurvey,
  type SubhaloDossier,
  type SubhaloDossierField,
  type SubhaloDossierGroup,
} from '../api/client';
import { CATALOG_OBJECTS, ensureFullCatalogLoaded, isFullCatalogLoaded } from '../data/catalog';
import {
  clearPinnedRef,
  formatShortCompareLabel,
  getPinnedRef,
  subscribePinnedRef,
  type PinnedComparisonRef,
} from '../state/comparison';
import { store } from '../state/store';
import {
  createRafScheduler,
  ensureStaticLayer,
  type OffscreenStaticLayer,
  type RafScheduler,
} from '../utils/canvasPerf';
import { escapeCsvCell, escapeLatex, sanitizeExportFilename } from '../lib/exportUtils';
import {
  pointInPolygon2D,
  selectionStore,
  type BrushTool,
  type SelectionState,
} from '../state/selection';
import { BrushOverlay, ensureBrushStyles } from './BrushOverlay';
import type { CosmicObject, ScaleId } from '../types';
import { uisfx } from '../utils/uisfx';
import { drawMathText, escapeHtml } from '../utils/mathFormat';
import { iconSvg } from './IconSprite';
import { setElementCursor } from '../lib/cursorState';
import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { renderSkeletonCardStack } from '../lib/skeletonMarkup';
import {
  ObsOverlayPicker,
  drawObsEnvelopeBand,
  drawObsPoints,
  getObsDrawPalette,
  renderScorecardIntoElement,
} from './ObsOverlayPicker';

import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
export type ScalingPresetId = 'shmr' | 'virial' | 'sfms' | 'sz' | 'redshift' | 'rays';
export type ScalingScaleFilter = 'ALL' | ScaleId;
export type ScalingExplorerMode = 'atlas' | 'supplementary';

export interface ScalingExplorerOptions {
  onSelectObject?: (obj: CosmicObject) => void;
  onPinRef?: (obj: CosmicObject) => void;
  onNotify?: (message: string, sub?: string) => void;
  onOpenCatalogManager?: () => void;
  onOpenMergerHistory?: () => void;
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

interface SuppPlottedPoint {
  raw: CatalogScatterPoint;
  px: number;
  py: number;
}

interface SuppQuickPreset {
  id: string;
  label: string;
  xCol: string;
  yCol: string;
  colorCol: string;
  xLog: boolean;
  yLog: boolean;
  colorLog: boolean;
}

const SUPP_QUICK_PRESETS: readonly SuppQuickPreset[] = [
  {
    id: 'disk-h2hi',
    label: 'Disk Frac vs H2/HI',
    xCol: 'CircAbove07Frac',
    yCol: 'log_mh2_mhi',
    colorCol: 'ExSituFrac',
    xLog: false,
    yLog: false,
    colorLog: false,
  },
  {
    id: 'exsitu-disk',
    label: 'Ex-Situ vs Disk Frac',
    xCol: 'ExSituFrac',
    yCol: 'CircAbove07Frac',
    colorCol: 'SubhaloMassStellar',
    xLog: false,
    yLog: false,
    colorLog: true,
  },
  {
    id: 'mstar-sfr',
    label: 'M* vs SFR',
    xCol: 'SubhaloMassStellar',
    yCol: 'SubhaloSFR',
    colorCol: 'CircAbove07Frac',
    xLog: true,
    yLog: true,
    colorLog: false,
  },
  {
    id: 'disperse-fh2',
    label: 'Filament Dist vs f_H2',
    xCol: 'd_skel',
    yCol: 'f_h2',
    colorCol: 'ExSituFrac',
    xLog: true,
    yLog: false,
    colorLog: false,
  },
  {
    id: 'mstar-mhi',
    label: 'M* vs M_HI',
    xCol: 'SubhaloMassStellar',
    yCol: 'm_hi',
    colorCol: 'SubhaloGasMetallicity',
    xLog: true,
    yLog: true,
    colorLog: false,
  },
];

// Perceptual 5-stop Viridis / Plasma / Cividis color ramps
const CMAP_PLASMA: readonly [number, number, number][] = [
  [54, 18, 134],
  [139, 34, 165],
  [208, 76, 114],
  [248, 149, 64],
  [246, 233, 66],
];

const CMAP_VIRIDIS_LIGHT: readonly [number, number, number][] = [
  [68, 1, 84],
  [59, 82, 139],
  [33, 145, 140],
  [94, 184, 78],
  [185, 152, 12],
];

const CMAP_CIVIDIS: readonly [number, number, number][] = [
  [0, 34, 78],
  [56, 78, 110],
  [122, 122, 120],
  [189, 173, 102],
  [253, 231, 55],
];

function sampleContinuousColor(t: number, isLight: boolean, isCvd: boolean): string {
  const safeT = Number.isFinite(t) ? t : 0;
  const clamped = Math.max(0, Math.min(1, safeT));
  const stops = isCvd ? CMAP_CIVIDIS : isLight ? CMAP_VIRIDIS_LIGHT : CMAP_PLASMA;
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

function formatAxisNumber(v: number): string {
  if (!Number.isFinite(v)) return 'N/A';
  const abs = Math.abs(v);
  if (abs === 0) return '0';
  if (abs >= 1e5 || (abs > 0 && abs < 1e-2)) return v.toExponential(2);
  if (abs >= 100) return v.toFixed(1);
  if (abs >= 10) return v.toFixed(2);
  return v.toFixed(3);
}

function formatTickCompact(v: number): string {
  if (!Number.isFinite(v)) return '';
  const abs = Math.abs(v);
  if (abs < 1e-10) return '0';
  if (abs >= 1e5 || abs < 1e-2) return v.toExponential(1);
  if (Math.abs(v - Math.round(v)) < 1e-4) return String(Math.round(v));
  if (abs >= 10) return v.toFixed(1);
  return v.toFixed(2);
}

function formatSuppAxisTitle(meta: CatalogColumnMeta, isLog: boolean): string {
  const label = typeof meta.label === 'string' ? meta.label : '';
  const unitSuffix = typeof meta.unit === 'string' && meta.unit ? ` [${meta.unit}]` : '';
  return isLog ? `log10(${label})${unitSuffix}` : `${label}${unitSuffix}`;
}

function hasValidAxisMeta(m: unknown): m is CatalogColumnMeta {
  if (m === null || typeof m !== 'object') return false;
  const rec = m as Record<string, unknown>;
  return typeof rec.key === 'string' && rec.key.length > 0 && typeof rec.label === 'string';
}

function isValidOverviewColumn(c: unknown): c is CatalogColumnMeta {
  if (!hasValidAxisMeta(c)) return false;
  const rec = c as unknown as Record<string, unknown>;
  return typeof rec.family_label === 'string';
}

function isValidJoinedCatalog(c: unknown): c is JoinedCatalogSummary {
  if (c === null || typeof c !== 'object') return false;
  const rec = c as Record<string, unknown>;
  return typeof rec.family_label === 'string';
}

function sanitizeSuppOverview(overview: unknown): CatalogColumnsOverview | null {
  if (overview === null || typeof overview !== 'object') return null;
  const rec = overview as Record<string, unknown>;
  if (!Array.isArray(rec.columns) || !Array.isArray(rec.catalogs)) return null;
  const raw = overview as CatalogColumnsOverview;
  return {
    ...raw,
    columns: raw.columns.filter(isValidOverviewColumn),
    catalogs: raw.catalogs.filter(isValidJoinedCatalog),
  };
}

function isValidBinnedMedian(b: unknown): b is CatalogBinnedMedian {
  if (b === null || typeof b !== 'object') return false;
  const rec = b as Record<string, unknown>;
  return (
    typeof rec.x_center === 'number' &&
    Number.isFinite(rec.x_center) &&
    typeof rec.y_median === 'number' &&
    Number.isFinite(rec.y_median) &&
    typeof rec.y_p16 === 'number' &&
    Number.isFinite(rec.y_p16) &&
    typeof rec.y_p84 === 'number' &&
    Number.isFinite(rec.y_p84)
  );
}

function isValidDossierGroup(g: unknown): g is SubhaloDossierGroup {
  if (g === null || typeof g !== 'object') return false;
  const rec = g as Record<string, unknown>;
  return typeof rec.family_label === 'string';
}

function isValidDossierField(f: unknown): f is SubhaloDossierField {
  if (f === null || typeof f !== 'object') return false;
  const rec = f as Record<string, unknown>;
  return typeof rec.key === 'string' && typeof rec.label === 'string';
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
  // FIRE-2 exists at two scales: its ISM disc patches are gas boxes, not FIRE-2 halos.
  if (obj.scale === 'ISM') return 'ISM / Other';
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
  if (!Number.isFinite(logKpc)) return '-';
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
  if (!Number.isFinite(logM200c)) return Number.NaN;
  const logM1 = 11.59;
  const norm = 0.0351;
  const beta = 1.376;
  const gamma = 0.608;
  const ratio = Math.pow(10, logM200c - logM1);
  if (!Number.isFinite(ratio) || ratio <= 0) return Number.NaN;
  const f = (2 * norm) / (Math.pow(ratio, -beta) + Math.pow(ratio, gamma));
  if (!Number.isFinite(f) || f <= 0) return Number.NaN;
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
    id: 'sz',
    shortLabel: 'Y₅₀₀ vs M₅₀₀',
    title: 'Thermal SZ Y₅₀₀ vs. Halo Mass M₅₀₀',
    xLabel: 'log₁₀(M₅₀₀ / M☉)',
    yLabel: 'log₁₀(Y₅₀₀ / Mpc²)',
    getX: (o) => {
      const lm200 = toLogMass(o.m200c);
      return lm200 !== null && lm200 >= 11.2 ? lm200 - 0.14 : null;
    },
    getY: (o) => {
      const lm200 = toLogMass(o.m200c);
      if (lm200 === null || lm200 < 11.2) return null;
      const lm500 = lm200 - 0.14;
      // Self-similar Arnaud+10 / Planck+13 thermal SZ scaling with deterministic halo-level scatter
      let h = 2166136261 >>> 0;
      for (let i = 0; i < o.id.length; i++) {
        h ^= o.id.charCodeAt(i);
        h = Math.imul(h, 16777619);
      }
      const jitter = (((h >>> 0) % 1000) / 1000 - 0.5) * 0.18;
      const ez23 = Math.pow(Math.sqrt(0.3089 * Math.pow(1 + Math.max(0, o.redshift), 3) + 0.6911), 2 / 3);
      return -4.74 + 1.79 * (lm500 - 14.5) + Math.log10(ez23) + jitter;
    },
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

function computeMedian(values: number[]): number | null {
  const finite = values.filter((v) => Number.isFinite(v));
  if (finite.length === 0) return null;
  const sorted = finite.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : 0.5 * (sorted[mid - 1] + sorted[mid]);
}

function computePearsonR(points: readonly PlottedPoint[]): number | null {
  const valid = points.filter((p) => Number.isFinite(p.xVal) && Number.isFinite(p.yVal));
  if (valid.length < 3) return null;
  let sx = 0;
  let sy = 0;
  for (const p of valid) {
    sx += p.xVal;
    sy += p.yVal;
  }
  const mx = sx / valid.length;
  const my = sy / valid.length;
  let num = 0;
  let dx2 = 0;
  let dy2 = 0;
  for (const p of valid) {
    const dx = p.xVal - mx;
    const dy = p.yVal - my;
    num += dx * dy;
    dx2 += dx * dx;
    dy2 += dy * dy;
  }
  const denom = Math.sqrt(dx2 * dy2);
  if (!Number.isFinite(denom) || denom <= 1e-12) return null;
  const r = num / denom;
  if (!Number.isFinite(r)) return null;
  return Math.max(-1, Math.min(1, r));
}

function niceTicks(minVal: number, maxVal: number, targetCount: number): number[] {
  if (!Number.isFinite(minVal) || !Number.isFinite(maxVal)) return [];
  const span = maxVal - minVal;
  if (!Number.isFinite(span) || span <= 1e-9) return [minVal];
  const safeCount = Number.isFinite(targetCount) ? Math.max(2, targetCount) : 5;
  const rawStep = span / safeCount;
  if (!Number.isFinite(rawStep) || rawStep <= 0) return [minVal];
  const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
  if (!Number.isFinite(mag) || mag <= 0) return [minVal];
  const norm = rawStep / mag;
  const step = norm < 1.5 ? mag : norm < 3 ? 2 * mag : norm < 7 ? 5 * mag : 10 * mag;
  if (!Number.isFinite(step) || step <= 0) return [minVal];
  const start = Math.ceil(minVal / step - 1e-9) * step;
  const ticks: number[] = [];
  for (let v = start; v <= maxVal + step * 1e-6; v += step) {
    const clean = Math.abs(v) < 1e-10 ? 0 : Number(v.toFixed(6));
    if (Number.isFinite(clean)) ticks.push(clean);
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
  if (
    typeof navigator !== 'undefined' &&
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === 'function'
  ) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback for non-HTTPS local server contexts
    }
  }
  if (typeof document === 'undefined' || !document.body) return false;
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', 'true');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    ta.style.pointerEvents = 'none';
    document.body.appendChild(ta);
    ta.select();
    const ok = typeof document.execCommand === 'function' ? document.execCommand('copy') : false;
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

export class ScalingExplorerModal {
  private _rovingTablistCleanups: Array<() => void> = [];
  private _bindRovingTablists(): void {
    this._unbindRovingTablists();
    if (typeof this.el?.querySelectorAll !== 'function') return;
    this._rovingTablistCleanups = Array.from(
      this.el.querySelectorAll<HTMLElement>('[role="tablist"]'),
    ).map((tl) => bindRovingTablist(tl));
  }
  private _unbindRovingTablists(): void {
    if (Array.isArray(this._rovingTablistCleanups)) {
      for (const fn of this._rovingTablistCleanups) fn();
    }
    this._rovingTablistCleanups = [];
  }
  private _focusTrap: ModalFocusTrap | null = null;
  readonly el: HTMLElement;
  private readonly opts: ScalingExplorerOptions;

  private presetBarEl!: HTMLElement;
  private scaleBarEl!: HTMLElement;
  private atlasControlsRowEl!: HTMLElement;
  private suiteBarEl!: HTMLElement;
  private suppControlsEl!: HTMLElement;
  private suppXSelectEl!: HTMLSelectElement;
  private suppYSelectEl!: HTMLSelectElement;
  private suppColorSelectEl!: HTMLSelectElement;
  private suppPresetsEl!: HTMLElement;
  private suppModeCountEl!: HTMLElement;
  private suppEmptyEl!: HTMLElement;
  private suppLoadingEl!: HTMLElement;
  private dossierDrawerEl!: HTMLElement;
  private dossierHeadTitleEl!: HTMLElement;
  private dossierHeadSubEl!: HTMLElement;
  private dossierBodyEl!: HTMLElement;
  private footerHintEl!: HTMLElement;
  private plotWrapEl!: HTMLElement;
  private canvasEl!: HTMLCanvasElement;
  private hoverCardEl!: HTMLElement;
  private actionSummaryEl!: HTMLElement;
  private pinRefBtnEl!: HTMLButtonElement;
  private clearRefChipEl!: HTMLElement;
  private statsReadoutEl!: HTMLElement;
  private cvdBadgeEl!: HTMLElement;
  private linkedSubsetEl!: HTMLElement;
  private brushToolsEl!: HTMLElement;
  private brushOverlay: BrushOverlay | null = null;
  private lastPlotBounds: PlotBounds | null = null;
  private localBrushTool: BrushTool = 'pointer';
  private unsubSelection: (() => void) | null = null;
  private obsPicker!: ObsOverlayPicker;
  private obsScorecardEl!: HTMLElement;
  private activeObsSurvey: ObsSurvey | null = null;
  private activeObsSubSample: string | null = null;
  private obsCrossmatch: ObsCrossmatchResult | null = null;
  private obsCrossmatchAbort: AbortController | null = null;
  private obsCrossmatchKey: string | null = null;

  private openState = false;
  private mode: ScalingExplorerMode = 'atlas';
  private presetId: ScalingPresetId = 'shmr';
  private scaleFilter: ScalingScaleFilter = 'ALL';
  private selectedSuites = new Set<string>();
  private plottedPoints: PlottedPoint[] = [];
  private filteredCount = 0;
  private hoveredPoint: PlottedPoint | null = null;
  private pinnedRef: PinnedComparisonRef | null = getPinnedRef();

  // Supplementary Catalog Explorer state
  private suppOverview: CatalogColumnsOverview | null = sanitizeSuppOverview(getCachedCatalogOverview());
  private suppOverviewLoading = false;
  private suppQuery: CatalogScatterQueryResponse | null = null;
  private suppPlottedPoints: SuppPlottedPoint[] = [];
  private suppHoveredPoint: SuppPlottedPoint | null = null;
  private suppSelectedId: number | null = null;
  private suppDossier: SubhaloDossier | null = null;
  private suppXCol = '';
  private suppYCol = '';
  private suppColorCol = '';
  private suppLogX = false;
  private suppLogY = false;
  private suppLogColor = false;
  private suppShowMedian = true;
  private suppOverviewReqId = 0;
  private suppDemoLoading = false;
  private suppDemoReqId = 0;
  private suppQueryReqId = 0;
  private suppDossierReqId = 0;
  private suppDossierAbortCtrl: AbortController | null = null;
  private suppColorRange: [number, number] = [0, 1];
  private openRafId: number | null = null;
  private dossierRafId: number | null = null;
  private listenerAbort: AbortController | null = null;
  private revokeTimers = new Set<ReturnType<typeof setTimeout>>();
  private pendingBlobUrls = new Map<ReturnType<typeof setTimeout>, string>();
  private destroyed = false;

  private ro: ResizeObserver | null = null;
  private unsubStore: (() => void) | null = null;
  private unsubPinned: (() => void) | null = null;
  private unsubCatalog: (() => void) | null = null;
  private pendingMoveEv: MouseEvent | null = null;
  private readonly moveScheduler: RafScheduler;
  private plotWrapCssW = 0;
  private plotWrapCssH = 0;
  private staticLayer: OffscreenStaticLayer | null = null;
  private staticSceneVersion = 0;
  private lastHoverCardKey = '';
  private lastSuppGeom: { left: number; right: number; top: number; bottom: number; radius: number } | null = null;
  private lastAtlasBaseRadius = 4.5;

  constructor(opts: ScalingExplorerOptions = {}) {
    this.opts = opts;
    this.moveScheduler = createRafScheduler(() => this.flushCanvasMove());
    this.el = document.createElement('div');
    this.el.id = 'scaling-explorer-modal';
    this.el.className = 'modal-backdrop scaling-explorer-backdrop';
    this.el.setAttribute('data-scaling-explorer-modal', '');
    this.el.setAttribute('aria-hidden', 'true');

    this.render();
    this.bindEvents();

    this.unsubStore = store.subscribe((_state, changed) => {
      if (this.destroyed || !this.openState) return;
      if (
        changed.has('theme') ||
        changed.has('colorblindSafe') ||
        changed.has('activeObject') ||
        changed.has('nativeSnapshots')
      ) {
        if (this.mode === 'atlas') {
          this.rebuildAll();
        } else {
          if (this.cvdBadgeEl) this.cvdBadgeEl.hidden = !store.get().colorblindSafe;
          this.drawPlot();
        }
      }
    });

    this.unsubPinned = subscribePinnedRef((ref) => {
      if (this.destroyed) return;
      this.pinnedRef = ref;
      if (this.openState && this.mode === 'atlas') {
        this.syncQuickActionBar();
        this.drawPlot();
      }
    });

    this.unsubCatalog = subscribeCatalogOverview((overview) => {
      if (this.destroyed) return;
      this.applySuppOverview(overview);
    });

    this.unsubSelection = selectionStore.subscribe((selSt) => {
      if (this.destroyed || !this.openState) return;
      this.syncLinkedSubsetUi(selSt);
      this.drawPlot();
    });
  }

  private getAllObjects(): CosmicObject[] {
    const snaps = store.get().nativeSnapshots;
    return Array.isArray(snaps) ? snaps.concat(CATALOG_OBJECTS) : CATALOG_OBJECTS.slice();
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
          data-cursor="pointer"
          aria-pressed="${p.id === this.presetId}"
          data-tooltip="${escapeHtml(p.title)}"
        >${escapeHtml(p.shortLabel)}</button>
      `,
    ).join('');

    const scaleButtons = SCALE_FILTERS.map(
      (sc) => `
        <button
          type="button"
          class="se-scale-pill${sc === this.scaleFilter ? ' active' : ''}"
          data-se-scale="${sc}"
          data-cursor="pointer"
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
            <span class="se-subtitle mono" data-slot="se-subtitle" role="status" aria-live="polite">945 objects across 4 cosmic scales</span>
            <span class="se-cvd-badge" data-slot="se-cvd-badge" hidden>Okabe-Ito CVD</span>
          </div>
          <div class="se-header-right">
            <div class="se-mode-switch" role="tablist" aria-label="Catalog data source">
              <button type="button" class="se-mode-btn active" role="tab" tabindex="0" aria-selected="true" data-se-mode="atlas" data-cursor="pointer">
                <span>945-Object Atlas</span>
              </button>
              <button type="button" class="se-mode-btn" role="tab" tabindex="-1" aria-selected="false" data-se-mode="supplementary" data-cursor="pointer">
                <span>Supplementary Catalogs</span>
                <span class="se-mode-count mono" data-slot="se-supp-count" hidden>0</span>
              </button>
            </div>
            <button
              type="button"
              class="se-mini-btn"
              data-se-open-history
              data-cursor="pointer"
              data-tooltip="Open Cosmic History &amp; Merger Tree Explorer"
            >${iconSvg('history-tree', 12)} <span>History</span></button>
            <button
              type="button"
              class="icon-btn"
              data-se-close
              data-cursor="pointer"
              aria-label="Close Catalog Scaling Explorer"
              data-tooltip="Close (Esc)"
            >${iconSvg('close', 14)}</button>
          </div>
        </div>

        <div class="se-controls-row" data-slot="se-atlas-controls">
          <div class="se-presets" data-slot="se-presets" role="group" aria-label="Scaling relation axis presets">
            ${presetButtons}
          </div>
          <div class="se-scale-filters" data-slot="se-scales" role="group" aria-label="Filter by cosmic scale">
            ${scaleButtons}
            <span data-slot="se-obs-slot" style="display:inline-flex;align-items:center;margin-left:4px;"></span>
          </div>
        </div>

        <div class="se-suite-strip" data-slot="se-suites" role="group" aria-label="Filter by simulation suite"></div>

        <div class="se-supp-controls" data-slot="se-supp-controls" hidden>
          <div class="se-supp-axes-row">
            <div class="se-axis-group">
              <span class="se-axis-tag">X</span>
              <select class="se-axis-select" data-slot="se-supp-x" data-cursor="pointer" aria-label="Supplementary catalog X-axis column"></select>
              <button type="button" class="se-log-pill mono" data-se-log="x" data-cursor="pointer" aria-pressed="false" data-tooltip="Toggle log10 X axis">log</button>
            </div>
            <div class="se-axis-group">
              <span class="se-axis-tag">Y</span>
              <select class="se-axis-select" data-slot="se-supp-y" data-cursor="pointer" aria-label="Supplementary catalog Y-axis column"></select>
              <button type="button" class="se-log-pill mono" data-se-log="y" data-cursor="pointer" aria-pressed="false" data-tooltip="Toggle log10 Y axis">log</button>
            </div>
            <div class="se-axis-group">
              <span class="se-axis-tag">Color</span>
              <select class="se-axis-select" data-slot="se-supp-color" data-cursor="pointer" aria-label="Supplementary catalog color-by column"></select>
              <button type="button" class="se-log-pill mono" data-se-log="color" data-cursor="pointer" aria-pressed="false" data-tooltip="Toggle log10 Color scale">log</button>
            </div>
          </div>
          <div class="se-supp-subrow">
            <div class="se-supp-presets" data-slot="se-supp-presets" role="group" aria-label="TNG supplementary quick pairs"></div>
            <div class="se-supp-tools">
              <button type="button" class="se-supp-preset-btn active" data-se-median-toggle data-cursor="pointer" aria-pressed="true" data-tooltip="Toggle binned median and 16th-84th percentile scatter band">Median Curve</button>
              <button type="button" class="se-supp-preset-btn" data-se-manage-catalogs data-cursor="pointer" data-tooltip="Attach local HDF5/CSV catalogs or load Demo TNG50 bundle">Manage Catalogs</button>
            </div>
          </div>
        </div>

        <div class="se-workspace-row">
          <div class="se-plot-wrap" data-slot="se-plot-wrap">
            <canvas role="img" class="se-canvas" data-slot="se-canvas" data-cursor="crosshair" aria-label="Catalog scaling relation scatter plot"></canvas>
            <div class="se-hover-card" data-slot="se-hover-card" hidden></div>
            <div class="se-supp-empty" data-slot="se-supp-loading" hidden></div>
            <div class="se-supp-empty" data-slot="se-supp-empty" hidden>
              <div class="se-supp-empty-title">No Supplementary Catalogs Attached Yet</div>
              <div class="se-supp-empty-sub">
                Attach any IllustrisTNG supplementary HDF5 catalog (stellar_circs, hih2_galaxy, stellar_assembly, sfr_catalog, disperse, fof_subhalo_tab_*), CAESAR/SIMBA, FIRE-2, or EAGLE table, or load the built-in 500-subhalo TNG50-1 Snap 99 bundle in one click.
              </div>
              <div class="se-supp-empty-actions">
                <button type="button" class="primary-btn" style="height:32px;padding:0 14px;" data-se-supp-load-demo data-cursor="pointer">Load Demo TNG50 Supplementary Bundle</button>
                <button type="button" class="mini-pill-btn" style="height:32px;padding:0 12px;" data-se-manage-catalogs data-cursor="pointer">Open Catalog Loader</button>
              </div>
            </div>
          </div>

          <aside class="se-dossier-drawer" data-slot="se-dossier-drawer" aria-label="Subhalo Supplementary Dossier" hidden>
            <div class="se-dossier-head">
              <div>
                <div class="se-dossier-title mono" data-slot="se-dossier-title">SubfindID</div>
                <div class="se-dossier-sub" data-slot="se-dossier-sub">Joined Supplementary Dossier</div>
              </div>
              <button type="button" class="icon-btn" data-se-dossier-close data-cursor="pointer" aria-label="Close dossier">${iconSvg('close', 13)}</button>
            </div>
            <div class="se-dossier-body" data-slot="se-dossier-body"></div>
          </aside>
        </div>

        <div class="se-action-bar">
          <div class="se-action-left">
            <div class="cgs-subset-seg" data-slot="se-brush-tools" role="group" aria-label="Catalog scatter brush tool">
              <button type="button" class="cgs-subset-seg-btn active" data-se-brush-tool="pointer" data-cursor="pointer" aria-pressed="true" data-tooltip="Pointer click/inspect mode">Pointer</button>
              <button type="button" class="cgs-subset-seg-btn" data-se-brush-tool="box" data-cursor="pointer" aria-pressed="false" data-tooltip="Box brush catalog galaxies">Box</button>
              <button type="button" class="cgs-subset-seg-btn" data-se-brush-tool="lasso" data-cursor="pointer" aria-pressed="false" data-tooltip="Freehand lasso catalog galaxies">Lasso</button>
            </div>
            <span class="cgs-subset-chip mono" data-slot="se-linked-subset" hidden></span>
            <span class="se-active-readout mono" data-slot="se-action-summary"></span>
            <button
              type="button"
              class="se-mini-btn"
              data-se-pin-ref
              data-cursor="pointer"
              data-tooltip="Pin the active object as Comparison Reference (or Shift+Click any dot)"
            >${iconSvg('pin', 12)}<span>Pin as Ref</span></button>
            <span class="se-ref-chip" data-slot="se-ref-chip" hidden></span>
          </div>
          <div style="display:inline-flex;align-items:center;gap:8px;min-width:0;">
            <div class="obs-scorecard-pill is-inline" data-slot="se-obs-scorecard" hidden></div>
            <span class="se-stats-readout mono" data-slot="se-stats-readout"></span>
          </div>
        </div>

        <div class="se-footer">
          <span class="se-footer-hint" data-slot="se-footer-hint">Click any dot to load in 3D + Spectra, Shift+Click to pin as Ref</span>
          <div class="se-footer-exports">
            <button type="button" class="se-export-btn" data-se-export-csv data-cursor="pointer" data-tooltip="Download filtered sample table as CSV">
              ${iconSvg('download', 12)}<span>Export CSV</span>
            </button>
            <button type="button" class="se-export-btn" data-se-copy-latex data-cursor="pointer" data-tooltip="Copy ApJ deluxetable summary to clipboard">
              ${iconSvg('file', 12)}<span>Copy ApJ LaTeX</span>
            </button>
            <button type="button" class="se-export-btn se-export-btn-primary" data-se-export-png data-cursor="pointer" data-tooltip="Download high-DPI scatter plot PNG">
              ${iconSvg('download', 12)}<span>PNG</span>
            </button>
          </div>
        </div>
      </div>
    `;

    this.presetBarEl = this.el.querySelector<HTMLElement>('[data-slot="se-presets"]')!;
    this.scaleBarEl = this.el.querySelector<HTMLElement>('[data-slot="se-scales"]')!;
    this.atlasControlsRowEl = this.el.querySelector<HTMLElement>('[data-slot="se-atlas-controls"]')!;
    this.suiteBarEl = this.el.querySelector<HTMLElement>('[data-slot="se-suites"]')!;
    this.suppControlsEl = this.el.querySelector<HTMLElement>('[data-slot="se-supp-controls"]')!;
    this.suppXSelectEl = this.el.querySelector<HTMLSelectElement>('[data-slot="se-supp-x"]')!;
    this.suppYSelectEl = this.el.querySelector<HTMLSelectElement>('[data-slot="se-supp-y"]')!;
    this.suppColorSelectEl = this.el.querySelector<HTMLSelectElement>('[data-slot="se-supp-color"]')!;
    this.suppPresetsEl = this.el.querySelector<HTMLElement>('[data-slot="se-supp-presets"]')!;
    this.suppModeCountEl = this.el.querySelector<HTMLElement>('[data-slot="se-supp-count"]')!;
    this.suppEmptyEl = this.el.querySelector<HTMLElement>('[data-slot="se-supp-empty"]')!;
    this.suppLoadingEl = this.el.querySelector<HTMLElement>('[data-slot="se-supp-loading"]')!;
    this.dossierDrawerEl = this.el.querySelector<HTMLElement>('[data-slot="se-dossier-drawer"]')!;
    this.dossierHeadTitleEl = this.el.querySelector<HTMLElement>('[data-slot="se-dossier-title"]')!;
    this.dossierHeadSubEl = this.el.querySelector<HTMLElement>('[data-slot="se-dossier-sub"]')!;
    this.dossierBodyEl = this.el.querySelector<HTMLElement>('[data-slot="se-dossier-body"]')!;
    this.footerHintEl = this.el.querySelector<HTMLElement>('[data-slot="se-footer-hint"]')!;
    this.plotWrapEl = this.el.querySelector<HTMLElement>('[data-slot="se-plot-wrap"]')!;
    this.canvasEl = this.el.querySelector<HTMLCanvasElement>('[data-slot="se-canvas"]')!;
    this.hoverCardEl = this.el.querySelector<HTMLElement>('[data-slot="se-hover-card"]')!;
    this.actionSummaryEl = this.el.querySelector<HTMLElement>('[data-slot="se-action-summary"]')!;
    this.pinRefBtnEl = this.el.querySelector<HTMLButtonElement>('[data-se-pin-ref]')!;
    this.clearRefChipEl = this.el.querySelector<HTMLElement>('[data-slot="se-ref-chip"]')!;
    this.statsReadoutEl = this.el.querySelector<HTMLElement>('[data-slot="se-stats-readout"]')!;
    this.cvdBadgeEl = this.el.querySelector<HTMLElement>('[data-slot="se-cvd-badge"]')!;
    this.linkedSubsetEl = this.el.querySelector<HTMLElement>('[data-slot="se-linked-subset"]')!;
    this.brushToolsEl = this.el.querySelector<HTMLElement>('[data-slot="se-brush-tools"]')!;
    ensureBrushStyles();
    this.brushOverlay = new BrushOverlay({
      hostEl: this.plotWrapEl,
      xField: 'catalog_x',
      yField: 'catalog_y',
      xLabel: 'X',
      yLabel: 'Y',
      getTool: () => this.localBrushTool,
      getPersistedSubsets: () => [],
      getGeometry: () => {
        const b = this.lastPlotBounds;
        if (!b) return null;
        return {
          rect: { x: b.left, y: b.top, w: b.width, h: b.height },
          xMin: b.xMin,
          xMax: b.xMax,
          yMin: b.yMin,
          yMax: b.yMax,
        };
      },
      onCommitBox: (xMin, xMax, yMin, yMax) => this.commitCatalogBrush('box', { xMin, xMax, yMin, yMax }),
      onCommitLasso: (vertices) => this.commitCatalogBrush('lasso', { vertices }),
    });
    this.obsScorecardEl = this.el.querySelector<HTMLElement>('[data-slot="se-obs-scorecard"]')!;
    this.obsPicker = new ObsOverlayPicker({
      label: 'Obs Anchor',
      domains: ['sz_scaling', 'cgm_radial'],
      defaultUploadDomain: 'sz_scaling',
      showSubsamplePills: true,
      onChange: (sel) => {
        if (this.destroyed) return;
        this.activeObsSurvey = sel.survey;
        this.activeObsSubSample = sel.subSample;
        this.obsCrossmatch = null;
        this.obsCrossmatchKey = null;
        if (sel.survey?.id === 'planck13_sz' && this.mode === 'atlas' && this.presetId !== 'sz') {
          this.presetId = 'sz';
          this.syncPresetButtons();
          this.rebuildDataAndDraw();
          return;
        }
        if (!sel.survey) {
          this.obsCrossmatchAbort?.abort();
          this.obsCrossmatchAbort = null;
          renderScorecardIntoElement(this.obsScorecardEl, null);
        } else {
          this.refreshObsCrossmatch();
        }
        this.drawPlot();
      },
    });
    this.el.querySelector('[data-slot="se-obs-slot"]')?.appendChild(this.obsPicker.btnEl);
  }

  private bindEvents(): void {
    this.listenerAbort?.abort();
    const ctrl = new AbortController();
    this.listenerAbort = ctrl;
    const listenerOpts = { signal: ctrl.signal };

    this.el.addEventListener(
      'click',
      (e) => {
        if (this.destroyed) return;
        if (e.target === this.el) {
          this.close();
        }
      },
      listenerOpts,
    );

    this.el.querySelector('[data-se-close]')?.addEventListener(
      'click',
      () => {
        if (this.destroyed) return;
        this.close();
      },
      listenerOpts,
    );

    this.el.querySelector('[data-se-open-history]')?.addEventListener(
      'click',
      () => {
        if (this.destroyed) return;
        this.opts?.onOpenMergerHistory?.();
      },
      listenerOpts,
    );

    this.el.querySelectorAll<HTMLButtonElement>('[data-se-mode]').forEach((btn) => {
      btn.addEventListener(
        'click',
        () => {
          if (this.destroyed) return;
          const next = btn.dataset.seMode === 'supplementary' ? 'supplementary' : 'atlas';
          if (next === this.mode) return;
          uisfx.play('select');
          this.setMode(next);
        },
        listenerOpts,
      );
    });

    this.suppXSelectEl?.addEventListener(
      'change',
      () => {
        if (this.destroyed) return;
        this.suppXCol = this.suppXSelectEl.value;
        const meta = this.findSuppColumnMeta(this.suppXCol);
        this.suppLogX = Boolean(meta?.log_recommended && (meta.min ?? 0) > 0);
        this.syncSuppLogButtons();
        void this.runSuppQuery();
      },
      listenerOpts,
    );

    this.suppYSelectEl?.addEventListener(
      'change',
      () => {
        if (this.destroyed) return;
        this.suppYCol = this.suppYSelectEl.value;
        const meta = this.findSuppColumnMeta(this.suppYCol);
        this.suppLogY = Boolean(meta?.log_recommended && (meta.min ?? 0) > 0);
        this.syncSuppLogButtons();
        void this.runSuppQuery();
      },
      listenerOpts,
    );

    this.suppColorSelectEl?.addEventListener(
      'change',
      () => {
        if (this.destroyed) return;
        this.suppColorCol = this.suppColorSelectEl.value;
        const meta = this.findSuppColumnMeta(this.suppColorCol);
        this.suppLogColor = Boolean(meta?.log_recommended && (meta.min ?? 0) > 0);
        this.syncSuppLogButtons();
        void this.runSuppQuery();
      },
      listenerOpts,
    );

    this.el.querySelectorAll<HTMLButtonElement>('[data-se-log]').forEach((btn) => {
      btn.addEventListener(
        'click',
        () => {
          if (this.destroyed) return;
          const axis = btn.dataset.seLog;
          if (axis === 'x') this.suppLogX = !this.suppLogX;
          else if (axis === 'y') this.suppLogY = !this.suppLogY;
          else if (axis === 'color') this.suppLogColor = !this.suppLogColor;
          else return;
          uisfx.play('click');
          this.syncSuppLogButtons();
          void this.runSuppQuery();
        },
        listenerOpts,
      );
    });

    this.suppPresetsEl?.addEventListener(
      'click',
      (e) => {
        if (this.destroyed) return;
        const target = e.target instanceof Element ? e.target : null;
        const btn = target?.closest<HTMLButtonElement>('[data-se-supp-preset]');
        if (!btn) return;
        const preset = SUPP_QUICK_PRESETS.find((p) => p.id === btn.dataset.seSuppPreset);
        if (!preset) return;
        uisfx.play('select');
        this.suppXCol = preset.xCol;
        this.suppYCol = preset.yCol;
        this.suppColorCol = preset.colorCol;
        this.suppLogX = preset.xLog;
        this.suppLogY = preset.yLog;
        this.suppLogColor = preset.colorLog;
        if (this.suppXSelectEl) this.suppXSelectEl.value = this.suppXCol;
        if (this.suppYSelectEl) this.suppYSelectEl.value = this.suppYCol;
        if (this.suppColorSelectEl) this.suppColorSelectEl.value = this.suppColorCol;
        this.syncSuppLogButtons();
        void this.runSuppQuery();
      },
      listenerOpts,
    );

    this.el.querySelector('[data-se-median-toggle]')?.addEventListener(
      'click',
      (e) => {
        if (this.destroyed) return;
        const btn = e.currentTarget instanceof HTMLButtonElement ? e.currentTarget : null;
        this.suppShowMedian = !this.suppShowMedian;
        if (btn) {
          btn.classList.toggle('active', this.suppShowMedian);
          btn.setAttribute('aria-pressed', String(this.suppShowMedian));
        }
        uisfx.play('click');
        this.drawPlot();
      },
      listenerOpts,
    );

    this.el.querySelectorAll('[data-se-manage-catalogs]').forEach((btn) => {
      btn.addEventListener(
        'click',
        () => {
          if (this.destroyed) return;
          uisfx.play('click');
          this.opts?.onOpenCatalogManager?.();
        },
        listenerOpts,
      );
    });

    this.el.querySelector('[data-se-supp-load-demo]')?.addEventListener(
      'click',
      () => {
        if (this.destroyed) return;
        uisfx.play('select');
        void this.loadDemoBundleInPlace();
      },
      listenerOpts,
    );

    this.el.querySelector('[data-se-dossier-close]')?.addEventListener(
      'click',
      () => {
        if (this.destroyed) return;
        uisfx.play('click');
        this.suppDossierAbortCtrl?.abort();
        this.suppDossierAbortCtrl = null;
        this.suppDossierReqId++;
        this.suppSelectedId = null;
        this.suppDossier = null;
        if (this.dossierDrawerEl) this.dossierDrawerEl.hidden = true;
        this.drawPlot();
      },
      listenerOpts,
    );

    this.dossierBodyEl?.addEventListener(
      'click',
      (e) => {
        if (this.destroyed) return;
        const target = e.target instanceof Element ? e.target : null;
        const loadBtn = target?.closest<HTMLButtonElement>('[data-se-dossier-load3d]');
        if (!loadBtn) return;
        const objId = loadBtn.dataset.seDossierLoad3d;
        if (!objId) return;
        const found = this.getAllObjects().find((o) => o.id === objId);
        if (!found) return;
        uisfx.play('select');
        if (typeof this.opts?.onSelectObject === 'function') {
          this.opts.onSelectObject(found);
        } else {
          store.selectObject(found);
        }
        this.close({ silent: true });
        this.opts?.onNotify?.(`Loaded ${found.name} in 3D`, `${found.suite}, ${found.scale}`);
      },
      listenerOpts,
    );

    this.presetBarEl?.addEventListener(
      'click',
      (e) => {
        if (this.destroyed) return;
        const target = e.target instanceof Element ? e.target : null;
        const btn = target?.closest<HTMLButtonElement>('[data-se-preset]');
        if (!btn) return;
        const next = btn.dataset.sePreset as ScalingPresetId | undefined;
        if (!next || next === this.presetId || !Object.prototype.hasOwnProperty.call(PRESET_MAP, next)) return;
        this.presetId = next;
        this.hoveredPoint = null;
        this.hideHoverCard();
        uisfx.play('select');
        this.syncPresetButtons();
        this.rebuildDataAndDraw();
      },
      listenerOpts,
    );

    this.scaleBarEl?.addEventListener(
      'click',
      (e) => {
        if (this.destroyed) return;
        const target = e.target instanceof Element ? e.target : null;
        const btn = target?.closest<HTMLButtonElement>('[data-se-scale]');
        if (!btn) return;
        const next = btn.dataset.seScale as ScalingScaleFilter | undefined;
        if (!next || next === this.scaleFilter || !SCALE_FILTERS.includes(next)) return;
        this.scaleFilter = next;
        this.hoveredPoint = null;
        this.hideHoverCard();
        uisfx.play('scale');
        this.syncScaleButtons();
        this.rebuildAll();
      },
      listenerOpts,
    );

    this.suiteBarEl?.addEventListener(
      'click',
      (e) => {
        if (this.destroyed) return;
        const target = e.target instanceof Element ? e.target : null;
        const resetBtn = target?.closest<HTMLButtonElement>('[data-se-suite-reset]');
        if (resetBtn) {
          this.selectedSuites.clear();
          this.hoveredPoint = null;
          this.hideHoverCard();
          uisfx.play('click');
          this.rebuildAll();
          return;
        }
        const chip = target?.closest<HTMLButtonElement>('[data-se-suite]');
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
      },
      listenerOpts,
    );

    this.canvasEl?.addEventListener(
      'mousemove',
      (e) => {
        if (this.destroyed || !this.openState) return;
        this.pendingMoveEv = e;
        this.moveScheduler.schedule();
      },
      listenerOpts,
    );
    this.canvasEl?.addEventListener(
      'mouseleave',
      () => {
        if (this.destroyed) return;
        this.moveScheduler.cancel();
        this.pendingMoveEv = null;
        if (this.mode === 'supplementary') {
          if (this.suppHoveredPoint) {
            this.suppHoveredPoint = null;
            this.hideHoverCard();
            setElementCursor(this.canvasEl, 'crosshair');
            this.drawPlot(true);
          }
          return;
        }
        if (this.hoveredPoint) {
          this.hoveredPoint = null;
          this.hideHoverCard();
          setElementCursor(this.canvasEl, 'crosshair');
          this.drawPlot(true);
        }
      },
      listenerOpts,
    );
    this.canvasEl?.addEventListener(
      'click',
      (e) => {
        if (this.destroyed || !this.openState) return;
        this.handleCanvasClick(e);
      },
      listenerOpts,
    );

    this.pinRefBtnEl?.addEventListener(
      'click',
      () => {
        if (this.destroyed) return;
        const target = this.hoveredPoint?.obj ?? store.get().activeObject;
        if (target) this.pinObjectAsRef(target);
      },
      listenerOpts,
    );

    this.clearRefChipEl?.addEventListener(
      'click',
      (e) => {
        if (this.destroyed) return;
        const target = e.target instanceof Element ? e.target : null;
        const clearBtn = target?.closest<HTMLButtonElement>('[data-se-clear-ref]');
        if (!clearBtn) return;
        clearPinnedRef();
        uisfx.play('click');
        this.opts?.onNotify?.('Cleared comparison reference');
      },
      listenerOpts,
    );

    this.el.querySelector('[data-se-export-csv]')?.addEventListener(
      'click',
      () => {
        if (this.destroyed) return;
        this.exportCsv();
      },
      listenerOpts,
    );

    this.el.querySelector('[data-se-copy-latex]')?.addEventListener(
      'click',
      () => {
        if (this.destroyed) return;
        void this.copyApjLatex();
      },
      listenerOpts,
    );

    this.el.querySelector('[data-se-export-png]')?.addEventListener(
      'click',
      () => {
        if (this.destroyed) return;
        this.exportPng();
      },
      listenerOpts,
    );

    this.brushToolsEl?.querySelectorAll<HTMLButtonElement>('[data-se-brush-tool]').forEach((btn) => {
      btn.addEventListener(
        'click',
        () => {
          if (this.destroyed) return;
          const raw = btn.dataset.seBrushTool;
          if (raw !== 'pointer' && raw !== 'box' && raw !== 'lasso') return;
          const nextTool: BrushTool = raw;
          this.localBrushTool = nextTool;
          uisfx.play('select');
          this.brushToolsEl.querySelectorAll<HTMLButtonElement>('[data-se-brush-tool]').forEach((b) => {
            const act = b.dataset.seBrushTool === nextTool;
            b.classList.toggle('active', act);
            b.setAttribute('aria-pressed', String(act));
          });
          this.brushOverlay?.syncInteractivity();
        },
        listenerOpts,
      );
    });

    this.linkedSubsetEl?.addEventListener(
      'click',
      (e) => {
        if (this.destroyed) return;
        const target = e.target instanceof Element ? e.target : null;
        const clearBtn = target?.closest('[data-se-clear-brush]');
        if (!clearBtn) return;
        uisfx.play('click');
        if (selectionStore.get().catalogBrush) {
          selectionStore.setCatalogBrush(null);
        } else {
          selectionStore.clearAll();
        }
      },
      listenerOpts,
    );

    if (typeof ResizeObserver !== 'undefined' && this.plotWrapEl) {
      this.ro = new ResizeObserver((entries) => {
        if (this.destroyed) return;
        for (const entry of entries) {
          const cr = entry.contentRect;
          if (
            Number.isFinite(cr.width) &&
            Number.isFinite(cr.height) &&
            cr.width > 0 &&
            cr.height > 0
          ) {
            this.plotWrapCssW = Math.max(320, Math.floor(cr.width));
            this.plotWrapCssH = Math.max(240, Math.floor(cr.height));
          }
        }
        if (this.openState) {
          this.drawPlot();
        }
      });
      this.ro.observe(this.plotWrapEl);
    }
  }

  isOpen(): boolean {
    return this.openState && !this.destroyed;
  }

  open(initialMode?: ScalingExplorerMode): void {
    if (this.destroyed) return;
    (this._focusTrap ??= new ModalFocusTrap(this.el, {
      onEscape: () => this.close(),
    })).activate();
    if (this.openState) {
      if (initialMode && initialMode !== this.mode) {
        this.setMode(initialMode);
      }
      return;
    }
    if (!this.el.isConnected && typeof document !== 'undefined' && document.body) {
      document.body.appendChild(this.el);
    }
    this.openState = true;
    if (!isFullCatalogLoaded()) {
      void ensureFullCatalogLoaded()
        .then(() => {
          if (!this.destroyed && this.openState) {
            this.rebuildAll();
            this.drawPlot();
          }
        })
        .catch(() => {
          // Keep bundled catalog objects when lazy catalog hydration fails offline
        });
    }
    this.pinnedRef = getPinnedRef();
    this.hoveredPoint = null;
    this.suppHoveredPoint = null;
    this.hideHoverCard();
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    uisfx.play('popover-open');

    if (initialMode === 'atlas' || initialMode === 'supplementary') {
      this.mode = initialMode;
    }
    this.syncModeUi();
    this.syncPresetButtons();
    this.syncScaleButtons();
    this.syncLinkedSubsetUi(selectionStore.get());
    this.brushOverlay?.syncInteractivity();
    if (this.mode === 'atlas') {
      this.rebuildAll();
    }
    void this.syncSuppOverviewFromServer();

    if (this.openRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.openRafId);
      this.openRafId = null;
    }
    if (typeof requestAnimationFrame === 'function') {
      this.openRafId = requestAnimationFrame(() => {
        this.openRafId = null;
        if (!this.destroyed && this.openState) {
          this.drawPlot();
        }
      });
    } else {
      this.drawPlot();
    }
    this._bindRovingTablists();
  }

  close(opts: { silent?: boolean } = {}): void {
    this._unbindRovingTablists();
    this.obsCrossmatchAbort?.abort();
    this.obsCrossmatchAbort = null;
    this.obsCrossmatchKey = null;
    this.suppDossierAbortCtrl?.abort();
    this.suppDossierAbortCtrl = null;
    this.suppDossierReqId++;
    this.suppQueryReqId++;
    this.suppOverviewReqId++;
    this.suppDemoReqId++;
    this.suppOverviewLoading = false;
    this.suppDemoLoading = false;
    const demoBtn = this.el.querySelector<HTMLButtonElement>('[data-se-supp-load-demo]');
    if (demoBtn) demoBtn.disabled = false;
    if (this.openRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.openRafId);
      this.openRafId = null;
    }
    if (this.dossierRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.dossierRafId);
      this.dossierRafId = null;
    }
    this.moveScheduler.cancel();
    this.pendingMoveEv = null;
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent && !this.destroyed });
    if (!this.openState) return;
    this.openState = false;
    this.hoveredPoint = null;
    this.suppHoveredPoint = null;
    this.hideHoverCard();
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    if (!opts.silent && !this.destroyed) {
      uisfx.play('popover-close');
    }
    if (!this.destroyed) {
      this.opts?.onClose?.();
    }
  }

  dispose(): void {
    this.destroy();
  }

  private setMode(next: ScalingExplorerMode): void {
    this.mode = next;
    this.hoveredPoint = null;
    this.suppHoveredPoint = null;
    this.hideHoverCard();
    this.syncModeUi();
    if (next === 'atlas') {
      this.rebuildAll();
    } else {
      void this.syncSuppOverviewFromServer();
    }
  }

  private syncModeUi(): void {
    const isSupp = this.mode === 'supplementary';
    syncRovingTablistState(Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-se-mode]')), (btn) => btn.dataset.seMode === this.mode);
    this.atlasControlsRowEl.hidden = isSupp;
    this.suiteBarEl.hidden = isSupp;
    this.suppControlsEl.hidden = !isSupp;
    this.pinRefBtnEl.hidden = isSupp;
    if (isSupp) {
      this.clearRefChipEl.hidden = true;
    }
    const hasCatalogs = (this.suppOverview?.loaded_count ?? 0) > 0;
    const showSuppLoading = isSupp && this.suppOverviewLoading && !hasCatalogs;
    if (this.suppLoadingEl) {
      this.suppLoadingEl.hidden = !showSuppLoading;
      if (showSuppLoading && !this.suppLoadingEl.innerHTML) {
        this.suppLoadingEl.innerHTML = `<div style="width:100%;max-width:440px;text-align:left;">${renderSkeletonCardStack({
          label: 'Loading supplementary catalogs',
          cards: [
            { titleWidth: 50, lineWidths: [82, 64] },
            { titleWidth: 42, lineWidths: [74, 56], compact: true },
          ],
        })}</div>`;
      }
    }
    this.suppEmptyEl.hidden = !isSupp || hasCatalogs || showSuppLoading;
    this.dossierDrawerEl.hidden = !isSupp || !this.suppDossier;
    this.footerHintEl.textContent = isSupp
      ? 'Click any point to inspect Subhalo Supplementary Dossier, Hover for joined values'
      : 'Click any dot to load in 3D + Spectra, Shift+Click to pin as Ref';
    this.cvdBadgeEl.hidden = !store.get().colorblindSafe;
  }

  private async syncSuppOverviewFromServer(): Promise<void> {
    if (this.destroyed) return;
    const reqId = ++this.suppOverviewReqId;
    const isCold = !this.suppOverview;
    if (isCold) {
      this.suppOverviewLoading = true;
      this.syncModeUi();
    }
    try {
      const overview = await fetchCatalogColumns();
      if (this.destroyed || reqId !== this.suppOverviewReqId) return;
      this.suppOverviewLoading = false;
      this.applySuppOverview(overview);
    } catch (err) {
      if (this.destroyed || reqId !== this.suppOverviewReqId) return;
      this.suppOverviewLoading = false;
      if (this.suppOverview) {
        this.applySuppOverview(this.suppOverview);
      } else {
        this.syncModeUi();
        if (this.mode === 'supplementary' && this.actionSummaryEl) {
          this.actionSummaryEl.textContent = `Catalog status unavailable: ${err instanceof Error ? err.message : String(err)}`;
        }
      }
    }
  }

  private applySuppOverview(overview: CatalogColumnsOverview): void {
    const safeOverview = sanitizeSuppOverview(overview);
    if (this.destroyed || !safeOverview) {
      return;
    }
    this.suppOverview = safeOverview;
    const count = Number.isFinite(safeOverview.loaded_count) ? Math.max(0, Math.trunc(safeOverview.loaded_count)) : 0;
    const rowCount = Number.isFinite(safeOverview.row_count) ? Math.max(0, Math.trunc(safeOverview.row_count)) : 0;
    this.suppModeCountEl.hidden = count === 0;
    this.suppModeCountEl.textContent = `${count}`;

    const subtitleEl = this.el.querySelector<HTMLElement>('[data-slot="se-subtitle"]');
    if (this.mode === 'supplementary' && subtitleEl) {
      subtitleEl.textContent =
        count > 0
          ? `${count} joined ${count === 1 ? 'catalog' : 'catalogs'}, ${rowCount.toLocaleString('en-US')} rows, ${safeOverview.columns.length} columns`
          : 'No supplementary catalogs loaded';
    }

    if (count === 0) {
      this.suppQuery = null;
      this.suppPlottedPoints = [];
      this.suppHoveredPoint = null;
      this.hideHoverCard();
      this.lastPlotBounds = null;
      this.lastSuppGeom = null;
      this.suppDossier = null;
      this.suppSelectedId = null;
      this.suppXCol = '';
      this.suppYCol = '';
      this.suppColorCol = '';
      this.syncModeUi();
      if (this.mode === 'supplementary') {
        this.actionSummaryEl.textContent = 'Attach TNG / CAESAR / FIRE-2 / EAGLE catalogs or load Demo TNG50 Bundle';
        this.statsReadoutEl.textContent = '0 plotted';
      }
      return;
    }

    this.populateSuppColumnSelects(safeOverview);
    this.renderSuppQuickPresets(safeOverview);
    this.syncModeUi();
    if (this.mode === 'supplementary' && this.openState) {
      void this.runSuppQuery();
    }
  }

  private findSuppColumnMeta(key: string): CatalogColumnMeta | undefined {
    return this.suppOverview?.columns.find((c) => isValidOverviewColumn(c) && c.key === key);
  }

  private populateSuppColumnSelects(overview: CatalogColumnsOverview): void {
    const validCols = Array.isArray(overview.columns) ? overview.columns.filter(isValidOverviewColumn) : [];
    const numericCols = validCols.filter(
      (c) => c.dtype !== 'string' && typeof c.finite_count === 'number' && Number.isFinite(c.finite_count) && c.finite_count > 0,
    );
    const byFamily = new Map<string, CatalogColumnMeta[]>();
    for (const c of numericCols) {
      const list = byFamily.get(c.family_label) ?? [];
      list.push(c);
      byFamily.set(c.family_label, list);
    }

    const buildOptions = (includeNone: boolean): string => {
      const parts: string[] = [];
      if (includeNone) {
        parts.push('<option value="">None (uniform color)</option>');
      }
      for (const [famLabel, cols] of byFamily.entries()) {
        const opts = cols
          .map((c) => {
            const unitStr = c.unit ? ` [${c.unit}]` : '';
            return `<option value="${escapeHtml(c.key)}">${escapeHtml(c.label + unitStr)}</option>`;
          })
          .join('');
        parts.push(`<optgroup label="${escapeHtml(famLabel)}">${opts}</optgroup>`);
      }
      return parts.join('');
    };

    const optHtml = buildOptions(false);
    this.suppXSelectEl.innerHTML = optHtml;
    this.suppYSelectEl.innerHTML = optHtml;
    this.suppColorSelectEl.innerHTML = buildOptions(true);

    const keySet = new Set(numericCols.map((c) => c.key));
    if (!this.suppXCol || !keySet.has(this.suppXCol)) {
      if (keySet.has('CircAbove07Frac') && keySet.has('log_mh2_mhi')) {
        this.suppXCol = 'CircAbove07Frac';
        this.suppYCol = 'log_mh2_mhi';
        this.suppColorCol = keySet.has('ExSituFrac') ? 'ExSituFrac' : (numericCols[2]?.key ?? '');
        this.suppLogX = false;
        this.suppLogY = false;
        this.suppLogColor = false;
      } else {
        this.suppXCol = numericCols[0]?.key ?? '';
        this.suppYCol = numericCols[1]?.key ?? numericCols[0]?.key ?? '';
        this.suppColorCol = numericCols[2]?.key ?? '';
        const mx = this.findSuppColumnMeta(this.suppXCol);
        const my = this.findSuppColumnMeta(this.suppYCol);
        const mc = this.findSuppColumnMeta(this.suppColorCol);
        this.suppLogX = Boolean(mx?.log_recommended && (mx.min ?? 0) > 0);
        this.suppLogY = Boolean(my?.log_recommended && (my.min ?? 0) > 0);
        this.suppLogColor = Boolean(mc?.log_recommended && (mc.min ?? 0) > 0);
      }
    } else {
      if (!keySet.has(this.suppYCol)) this.suppYCol = numericCols[1]?.key ?? numericCols[0]?.key ?? '';
      if (this.suppColorCol && !keySet.has(this.suppColorCol)) this.suppColorCol = '';
    }

    this.suppXSelectEl.value = this.suppXCol;
    this.suppYSelectEl.value = this.suppYCol;
    this.suppColorSelectEl.value = this.suppColorCol;
    this.syncSuppLogButtons();
  }

  private renderSuppQuickPresets(overview: CatalogColumnsOverview): void {
    const validCols = Array.isArray(overview.columns) ? overview.columns.filter(isValidOverviewColumn) : [];
    const validCatalogs = Array.isArray(overview.catalogs) ? overview.catalogs.filter(isValidJoinedCatalog) : [];
    const keySet = new Set(validCols.map((c) => c.key));
    const available = SUPP_QUICK_PRESETS.filter(
      (p) => keySet.has(p.xCol) && keySet.has(p.yCol),
    );
    if (available.length === 0) {
      this.suppPresetsEl.innerHTML = validCatalogs
        .slice(0, 4)
        .map((c) => `<span class="sim-field-chip">${escapeHtml(c.family_label)}</span>`)
        .join('');
      return;
    }
    this.suppPresetsEl.innerHTML = available
      .map((p) => {
        const active = this.suppXCol === p.xCol && this.suppYCol === p.yCol;
        return `<button type="button" class="se-supp-preset-btn${active ? ' active' : ''}" data-se-supp-preset="${escapeHtml(p.id)}" data-cursor="pointer" aria-pressed="${active}">${escapeHtml(p.label)}</button>`;
      })
      .join('');
  }

  private syncSuppLogButtons(): void {
    const map: Record<string, boolean> = {
      x: this.suppLogX,
      y: this.suppLogY,
      color: this.suppLogColor,
    };
    this.el.querySelectorAll<HTMLButtonElement>('[data-se-log]').forEach((btn) => {
      const k = btn.dataset.seLog ?? '';
      const active = Boolean(map[k]);
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
  }

  private async loadDemoBundleInPlace(): Promise<void> {
    if (this.destroyed || this.suppDemoLoading) return;
    this.suppDemoLoading = true;
    const demoReqId = ++this.suppDemoReqId;
    const btn = this.el.querySelector<HTMLButtonElement>('[data-se-supp-load-demo]');
    if (btn) btn.disabled = true;
    try {
      const ov = await loadSupplementaryCatalogs({
        demo_bundle: 'tng50-supp',
        join_mode: 'left',
        append: false,
      });
      if (this.destroyed || !this.openState || demoReqId !== this.suppDemoReqId) return;
      this.applySuppOverview(ov);
      const count = Number.isFinite(ov.loaded_count) ? ov.loaded_count : 0;
      const rows = Number.isFinite(ov.row_count) ? ov.row_count : 0;
      this.opts?.onNotify?.(
        'Loaded Demo TNG50-1 Supplementary Bundle',
        `${count} tables, ${rows} subhalos`,
      );
    } catch (err) {
      if (this.destroyed || !this.openState || demoReqId !== this.suppDemoReqId) return;
      const msg = err instanceof Error ? err.message : String(err);
      if (this.actionSummaryEl) this.actionSummaryEl.textContent = `Demo load failed: ${msg}`;
      this.opts?.onNotify?.('Failed to load Demo Bundle', msg);
    } finally {
      if (demoReqId === this.suppDemoReqId) {
        this.suppDemoLoading = false;
        if (btn && !this.destroyed) btn.disabled = false;
      }
    }
  }

  private async runSuppQuery(): Promise<void> {
    if (this.destroyed || !this.suppXCol || !this.suppYCol) return;
    const reqId = ++this.suppQueryReqId;
    try {
      const resp = await queryCatalogScatter({
        x_col: this.suppXCol,
        y_col: this.suppYCol,
        color_col: this.suppColorCol || null,
        x_log: this.suppLogX,
        y_log: this.suppLogY,
        color_log: this.suppLogColor,
        max_points: 10_000,
      });
      if (this.destroyed || reqId !== this.suppQueryReqId) return;
      if (
        !resp ||
        !Array.isArray(resp.points) ||
        !hasValidAxisMeta(resp.x_meta) ||
        !hasValidAxisMeta(resp.y_meta)
      ) {
        this.suppQuery = null;
        this.suppPlottedPoints = [];
        this.suppHoveredPoint = null;
        this.hideHoverCard();
        this.actionSummaryEl.textContent = 'Query error: malformed scatter response';
        this.drawPlot();
        return;
      }
      const finitePoints = resp.points.filter(
        (p) =>
          p !== null &&
          typeof p === 'object' &&
          Number.isFinite(p.id) &&
          typeof p.x === 'number' &&
          Number.isFinite(p.x) &&
          typeof p.y === 'number' &&
          Number.isFinite(p.y),
      );
      const safeColorMeta = hasValidAxisMeta(resp.color_meta) ? resp.color_meta : null;
      const safeResp: CatalogScatterQueryResponse = {
        ...resp,
        points: finitePoints,
        color_meta: safeColorMeta,
        median_y_binned: Array.isArray(resp.median_y_binned)
          ? resp.median_y_binned.filter(isValidBinnedMedian)
          : [],
      };
      this.suppQuery = safeResp;
      this.suppPlottedPoints = finitePoints.map((raw) => ({ raw, px: 0, py: 0 }));
      this.suppHoveredPoint = null;
      this.hideHoverCard();

      // Compute robust [p2, p98] color scale range
      const cVals = finitePoints
        .map((p) => p.color)
        .filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
        .sort((a, b) => a - b);
      if (cVals.length >= 2) {
        const p2 = cVals[Math.floor((cVals.length - 1) * 0.02)];
        const p98 = cVals[Math.floor((cVals.length - 1) * 0.98)];
        this.suppColorRange = p98 > p2 + 1e-12 ? [p2, p98] : [cVals[0], cVals[cVals.length - 1] + 1e-6];
      } else {
        this.suppColorRange = [0, 1];
      }

      if (this.suppOverview) {
        this.renderSuppQuickPresets(this.suppOverview);
      }
      this.syncSuppActionBar();
      this.drawPlot();
    } catch (err) {
      if (this.destroyed || reqId !== this.suppQueryReqId) return;
      this.actionSummaryEl.textContent = `Query error: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  private syncSuppActionBar(): void {
    const q = this.suppQuery;
    if (!q) {
      this.actionSummaryEl.textContent = 'Select X and Y columns to plot joined supplementary catalogs';
      this.statsReadoutEl.textContent = '0 plotted';
      return;
    }

    if (this.suppHoveredPoint) {
      const p = this.suppHoveredPoint.raw;
      const cStr =
        q.color_meta && typeof p.color === 'number' && Number.isFinite(p.color)
          ? `, ${q.color_meta.label}: ${formatAxisNumber(p.color)}`
          : '';
      this.actionSummaryEl.textContent = `SubfindID ${p.id}, ${q.x_meta.label}: ${formatAxisNumber(p.x)}, ${q.y_meta.label}: ${formatAxisNumber(p.y)}${cStr}`;
    } else if (this.suppSelectedId !== null) {
      this.actionSummaryEl.textContent = `Selected SubfindID ${this.suppSelectedId}, Inspecting Supplementary Dossier`;
    } else {
      const families = (this.suppOverview?.catalogs ?? [])
        .filter(isValidJoinedCatalog)
        .map((c) => c.family_label)
        .slice(0, 3)
        .join(' + ');
      this.actionSummaryEl.textContent = `Joined: ${families}${(this.suppOverview?.loaded_count ?? 0) > 3 ? ` +${(this.suppOverview?.loaded_count ?? 0) - 3} more` : ''}`;
    }

    const totalMatched = Number.isFinite(q.total_matched) ? q.total_matched : q.points.length;
    const parts = [
      q.subsampled
        ? `${q.points.length.toLocaleString('en-US')} / ${totalMatched.toLocaleString('en-US')} subsampled`
        : `${totalMatched.toLocaleString('en-US')} matched`,
    ];
    if (q.pearson_r !== null && Number.isFinite(q.pearson_r)) {
      parts.push(`r = ${q.pearson_r.toFixed(2)}`);
    }
    if (q.spearman_rho !== null && Number.isFinite(q.spearman_rho)) {
      parts.push(`rho = ${q.spearman_rho.toFixed(2)}`);
    }
    if (q.slope !== null && Number.isFinite(q.slope)) {
      parts.push(`m = ${q.slope.toFixed(2)}`);
    }
    this.statsReadoutEl.textContent = parts.join(', ');
  }

  private async openSubhaloDossier(subhaloId: number): Promise<void> {
    if (this.destroyed || !Number.isFinite(subhaloId)) return;
    this.suppDossierAbortCtrl?.abort();
    const ctrl = new AbortController();
    this.suppDossierAbortCtrl = ctrl;
    const reqId = ++this.suppDossierReqId;
    const isCurrent = () =>
      !this.destroyed &&
      reqId === this.suppDossierReqId &&
      !ctrl.signal.aborted &&
      this.suppSelectedId === subhaloId;

    this.suppSelectedId = subhaloId;
    this.dossierDrawerEl.hidden = false;
    this.dossierHeadTitleEl.textContent = `SubfindID ${subhaloId}`;
    this.dossierHeadSubEl.textContent = 'Joining supplementary tables';
    this.dossierBodyEl.innerHTML = renderSkeletonCardStack({
      label: `Loading supplementary dossier for SubfindID ${subhaloId}`,
      cards: [
        { titleWidth: 52, lineWidths: [84, 68, 76], compact: true },
        { titleWidth: 44, lineWidths: [78, 62], compact: true },
      ],
    });
    this.syncSuppActionBar();
    this.drawPlot();

    try {
      const dossier = await fetchSubhaloDossier(subhaloId, ctrl.signal);
      if (!isCurrent()) return;
      if (!dossier || !Array.isArray(dossier.groups)) {
        this.dossierHeadSubEl.textContent = 'Dossier unavailable';
        this.dossierBodyEl.innerHTML = '<div class="hdf5-fs-empty" role="alert">Malformed subhalo dossier payload</div>';
        return;
      }
      this.suppDossier = dossier;
      this.renderSubhaloDossier(dossier);
      if (typeof requestAnimationFrame === 'function') {
        if (this.dossierRafId !== null && typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(this.dossierRafId);
        }
        this.dossierRafId = requestAnimationFrame(() => {
          this.dossierRafId = null;
          if (!this.destroyed) this.drawPlot();
        });
      } else {
        this.drawPlot();
      }
    } catch (err) {
      if (!isCurrent()) return;
      this.dossierHeadSubEl.textContent = 'Dossier unavailable';
      this.dossierBodyEl.innerHTML = `<div class="hdf5-fs-empty" role="alert">${escapeHtml(err instanceof Error ? err.message : String(err))}</div>`;
    } finally {
      if (this.suppDossierAbortCtrl === ctrl) this.suppDossierAbortCtrl = null;
    }
  }

  private findAtlasObjectForSubhalo(subhaloId: number): CosmicObject | undefined {
    const idStr = String(subhaloId);
    return this.getAllObjects().find(
      (o) => o.rawId === idStr || o.id === `cgm-${idStr}` || o.id === `icm-${idStr}`,
    );
  }

  private renderSubhaloDossier(dossier: SubhaloDossier): void {
    const groups = Array.isArray(dossier.groups) ? dossier.groups.filter(isValidDossierGroup) : [];
    this.dossierHeadTitleEl.textContent = `SubfindID ${dossier.subhalo_id}`;
    this.dossierHeadSubEl.textContent = `${groups.length} joined ${groups.length === 1 ? 'catalog' : 'catalogs'}`;

    const atlasMatch = this.findAtlasObjectForSubhalo(dossier.subhalo_id);
    const load3dHtml = atlasMatch
      ? `
        <button
          type="button"
          class="se-dossier-load3d"
          data-se-dossier-load3d="${escapeHtml(atlasMatch.id)}"
          data-cursor="pointer"
          data-tooltip="Load ${escapeHtml(atlasMatch.name)} (${escapeHtml(atlasMatch.suite)}) in the 3D Viewport & Spectra Engine"
        >
          ${iconSvg('hex', 13)}
          <span>Load Subhalo in 3D (${escapeHtml(atlasMatch.suite)})</span>
        </button>
      `
      : '';

    const groupsHtml = groups
      .map((g) => {
        const snapStr =
          typeof g.snapshot_num === 'number' && Number.isFinite(g.snapshot_num) ? `Snap ${g.snapshot_num}` : '';
        const fields = Array.isArray(g.fields) ? g.fields.filter(isValidDossierField) : [];
        const rowsHtml = fields
          .map((f) => {
            const valText =
              typeof f.str_value === 'string'
                ? f.str_value
                : typeof f.value === 'number' && Number.isFinite(f.value)
                  ? formatAxisNumber(f.value)
                  : 'N/A';
            const unitHtml =
              typeof f.unit === 'string' && f.unit ? `<span class="se-dossier-unit">${escapeHtml(f.unit)}</span>` : '';
            const tooltipText =
              typeof f.description === 'string' && f.description ? f.description : f.key;
            return `
              <div class="se-dossier-row" data-tooltip="${escapeHtml(tooltipText)}">
                <span class="se-dossier-k">${escapeHtml(f.label)}</span>
                <span class="se-dossier-v mono">${escapeHtml(valText)}${unitHtml}</span>
              </div>
            `;
          })
          .join('');
        return `
          <div class="se-dossier-group">
            <div class="se-dossier-group-head">
              <span>${escapeHtml(g.family_label)}</span>
              <span class="mono">${escapeHtml(snapStr)}</span>
            </div>
            <div class="se-dossier-rows">${rowsHtml}</div>
          </div>
        `;
      })
      .join('');

    this.dossierBodyEl.innerHTML = `${load3dHtml}${groupsHtml}`;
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
        `<button type="button" class="se-suite-chip se-suite-reset" data-se-suite-reset data-tooltip="Show all simulation suites">All Suites</button>`,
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
          data-tooltip="Click to ${isolated ? 'remove' : hasFilter ? 'toggle' : 'isolate'} ${escapeHtml(grp)} (${n} objects)"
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
    this.refreshObsCrossmatch();
    this.drawPlot();
  }

  private refreshObsCrossmatch(): void {
    const survey = this.activeObsSurvey;
    if (!survey || !this.openState || this.destroyed) {
      renderScorecardIntoElement(this.obsScorecardEl, null);
      return;
    }
    const simX: number[] = [];
    const simY: number[] = [];
    if (this.mode === 'supplementary') {
      for (const p of this.suppPlottedPoints) {
        if (Number.isFinite(p.raw.x) && Number.isFinite(p.raw.y)) {
          simX.push(p.raw.x);
          simY.push(p.raw.y);
        }
      }
    } else {
      for (const p of this.plottedPoints) {
        if (Number.isFinite(p.xVal) && Number.isFinite(p.yVal)) {
          simX.push(p.xVal);
          simY.push(p.yVal);
        }
      }
    }

    if (simX.length < 2 || !Array.isArray(survey.points) || survey.points.length === 0) {
      renderScorecardIntoElement(this.obsScorecardEl, null);
      return;
    }

    const key = `${survey.id}|${this.activeObsSubSample ?? ''}|${this.mode}|${this.presetId}|${simX.length}`;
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
        sub_sample: this.activeObsSubSample,
        use_log_y: false,
        sim_x: simX,
        sim_y: simY,
      },
      ctrl.signal,
    )
      .then((res) => {
        if (this.destroyed || ctrl.signal.aborted || this.obsCrossmatchKey !== key) return;
        this.obsCrossmatch = res;
        renderScorecardIntoElement(this.obsScorecardEl, res, 'dex');
      })
      .catch(() => {
        if (this.destroyed || ctrl.signal.aborted) return;
        renderScorecardIntoElement(this.obsScorecardEl, null);
      })
      .finally(() => {
        if (this.obsCrossmatchAbort === ctrl) this.obsCrossmatchAbort = null;
      });
  }

  private syncQuickActionBar(): void {
    const activeObj = store.get().activeObject;
    const focusObj = this.hoveredPoint?.obj ?? activeObj;
    if (!focusObj) {
      this.actionSummaryEl.textContent = 'No active catalog object';
      this.statsReadoutEl.textContent = `${this.plottedPoints.length} plotted`;
      return;
    }
    const isActive = Boolean(activeObj && focusObj.id === activeObj.id);
    const logMstar = toLogMass(focusObj.mstar);
    const logM200 = toLogMass(focusObj.m200c);

    this.actionSummaryEl.textContent = `${isActive ? 'Active' : 'Focus'}: ${focusObj.name}, ${focusObj.suite}, log M★ ${logMstar !== null ? logMstar.toFixed(1) : 'N/A'}, log M₂₀₀c ${logM200 !== null ? logM200.toFixed(1) : 'N/A'}`;

    const ref = this.pinnedRef;
    if (ref) {
      const shortLbl = formatShortCompareLabel(ref.label, undefined, 20);
      this.clearRefChipEl.hidden = false;
      this.clearRefChipEl.innerHTML = `
        <span class="se-ref-dot" aria-hidden="true"></span>
        <span class="mono">Ref: ${escapeHtml(shortLbl)}</span>
        <button type="button" class="se-ref-clear" data-se-clear-ref data-tooltip="Clear pinned comparison reference" aria-label="Clear pinned reference">${iconSvg('close', 10)}</button>
      `;
    } else {
      this.clearRefChipEl.hidden = true;
      this.clearRefChipEl.innerHTML = '';
    }

    const r = computePearsonR(this.plottedPoints);
    const rText = r !== null ? `, r = ${r.toFixed(2)}` : '';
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
    const activeId = st.activeObject?.id ?? '';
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
    if (!isExport) {
      this.lastPlotBounds = bounds;
    }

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
      ctx.fillText(`HaloSight   ${preset.title}`, bounds.left, 22);
      ctx.fillStyle = tickColor;
      ctx.font = '500 11.5px -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif';
      ctx.textAlign = 'right';
      const scaleTag = this.scaleFilter === 'ALL' ? 'All Scales' : this.scaleFilter;
      ctx.fillText(`${this.plottedPoints.length} objects   ${scaleTag}`, bounds.right, 22);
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
          if (!Number.isFinite(ly)) continue;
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

    const selSt = selectionStore.get();
    const catBrush = !isExport && selSt.catalogBrush?.mode === 'atlas' ? selSt.catalogBrush : null;
    const catBrushIds = catBrush ? new Set(catBrush.matchedIds) : null;
    const enabledPhaseSubs = !isExport ? selSt.subsets.filter((s) => s.enabled) : [];
    const linkedPhaseSub = !catBrush && enabledPhaseSubs.length > 0 ? enabledPhaseSubs[enabledPhaseSubs.length - 1] : null;
    const activeScaleForLink = st.activeObject?.scale ?? 'CGM';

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

      const isCatMatched = catBrushIds ? catBrushIds.has(pt.obj.id) : true;
      const isPhaseLinked = linkedPhaseSub ? pt.obj.scale === activeScaleForLink : false;

      const color = this.getSuiteColor(pt.suiteGroup);
      const shape = this.getSuiteShape(pt.suiteGroup);
      ctx.globalAlpha = catBrushIds
        ? isCatMatched
          ? 0.96
          : 0.14
        : linkedPhaseSub
          ? isPhaseLinked
            ? 0.92
            : 0.24
          : isLight
            ? 0.76
            : 0.78;
      ctx.fillStyle = color;
      drawMarkerPath(ctx, shape, px, py, catBrushIds && isCatMatched ? baseRadius + 0.9 : baseRadius);
      ctx.fill();

      if (catBrushIds && isCatMatched && catBrush) {
        ctx.globalAlpha = 0.95;
        ctx.strokeStyle = catBrush.color;
        ctx.lineWidth = 1.3;
        ctx.stroke();
      } else if (linkedPhaseSub && isPhaseLinked) {
        ctx.globalAlpha = 0.72;
        ctx.strokeStyle = linkedPhaseSub.color;
        ctx.lineWidth = 1.05;
        ctx.stroke();
      } else if (isCvd) {
        ctx.globalAlpha = 0.85;
        ctx.strokeStyle = isLight ? 'rgba(255,255,255,0.75)' : 'rgba(9,11,16,0.75)';
        ctx.lineWidth = 0.75;
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;

    // Active Observational Anchor overlay (Planck+13 Y500-M500 / COS-Halos / Custom CSV)
    if (this.activeObsSurvey) {
      const survey = this.activeObsSurvey;
      const obsPal = getObsDrawPalette(isLight, isCvd);
      const subFilter = this.activeObsSubSample?.toLowerCase() ?? null;
      for (const band of survey.bands) {
        if (subFilter && band.sub_sample.toLowerCase() !== subFilter) continue;
        drawObsEnvelopeBand(ctx, band, toPx, toPy, obsPal);
      }
      const pts = survey.points.filter((p) => {
        const sub = (p.sub_sample ?? '').toLowerCase();
        if (sub === 'fc' || sub === 'azimuthal') return false;
        if (subFilter && sub !== subFilter) return false;
        return true;
      });
      drawObsPoints(ctx, pts, survey, toPx, toPy, obsPal, { markerRadius: 4.5 });
    }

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

    this.lastAtlasBaseRadius = baseRadius;
    // Hover highlight is drawn in the dynamic overlay pass (drawHoverOverlay) so static scatter plots stay cached.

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
    drawMathText(ctx, preset.xLabel, bounds.left + bounds.width * 0.5, bounds.bottom + 36, {
      align: 'center',
      baseline: 'bottom',
    });

    ctx.save();
    ctx.translate(18, bounds.top + bounds.height * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, preset.yLabel, 0, 0, { align: 'center', baseline: 'top' });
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

  private drawHoverOverlay(ctx: CanvasRenderingContext2D): void {
    const isLight = store.get().theme === 'light';
    const inkColor = isLight ? '#111318' : '#f4f5f7';

    if (this.mode === 'supplementary') {
      const hp = this.suppHoveredPoint;
      const g = this.lastSuppGeom;
      if (!hp || !g) return;
      ctx.save();
      ctx.beginPath();
      ctx.rect(g.left, g.top, g.right - g.left, g.bottom - g.top);
      ctx.clip();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = isLight ? 'rgba(17, 19, 24, 0.25)' : 'rgba(244, 245, 247, 0.25)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(hp.px, g.top);
      ctx.lineTo(hp.px, g.bottom);
      ctx.moveTo(g.left, hp.py);
      ctx.lineTo(g.right, hp.py);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(hp.px, hp.py, g.radius + 4.5, 0, Math.PI * 2);
      ctx.strokeStyle = inkColor;
      ctx.lineWidth = 1.8;
      ctx.stroke();
      ctx.restore();
      return;
    }

    const hp = this.hoveredPoint;
    if (!hp) return;
    const baseRadius = this.lastAtlasBaseRadius;
    const color = this.getSuiteColor(hp.suiteGroup);
    ctx.save();
    if (this.lastPlotBounds) {
      ctx.beginPath();
      ctx.rect(
        this.lastPlotBounds.left,
        this.lastPlotBounds.top,
        this.lastPlotBounds.width,
        this.lastPlotBounds.height,
      );
      ctx.clip();
    }
    ctx.beginPath();
    ctx.arc(hp.px, hp.py, baseRadius + 4.5, 0, Math.PI * 2);
    ctx.strokeStyle = inkColor;
    ctx.lineWidth = 1.8;
    ctx.stroke();
    ctx.fillStyle = color;
    drawMarkerPath(ctx, this.getSuiteShape(hp.suiteGroup), hp.px, hp.py, baseRadius + 1.5);
    ctx.fill();
    ctx.restore();
  }

  private drawPlot(hoverOnly = false): void {
    if (this.destroyed || !this.canvasEl || !this.plotWrapEl) return;
    if (this.plotWrapCssW <= 0 || this.plotWrapCssH <= 0) {
      const rect = this.plotWrapEl.getBoundingClientRect();
      if (
        Number.isFinite(rect?.width) &&
        Number.isFinite(rect?.height) &&
        rect.width > 0 &&
        rect.height > 0
      ) {
        this.plotWrapCssW = Math.max(320, Math.floor(rect.width));
        this.plotWrapCssH = Math.max(240, Math.floor(rect.height));
      }
    }
    const cssW = this.plotWrapCssW > 0 ? this.plotWrapCssW : 320;
    const cssH = this.plotWrapCssH > 0 ? this.plotWrapCssH : 240;
    const rawDpr = typeof window !== 'undefined' ? window.devicePixelRatio : 1;
    const dpr = Number.isFinite(rawDpr) && rawDpr > 0 ? Math.min(rawDpr, 2.5) : 1;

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

    if (!hoverOnly) {
      this.staticSceneVersion++;
    }
    const st = store.get();
    const staticKey = `${this.staticSceneVersion}|${this.mode}|${cssW}x${cssH}@${dpr}|${st.theme}|${st.colorblindSafe ? 1 : 0}`;

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    if (hoverOnly && this.staticLayer && this.staticLayer.key === staticKey) {
      ctx.clearRect(0, 0, cssW, cssH);
      ctx.drawImage(this.staticLayer.canvas, 0, 0, cssW, cssH);
      this.drawHoverOverlay(ctx);
      ctx.restore();
      return;
    }

    const layer = ensureStaticLayer(this.staticLayer, cssW, cssH, dpr);
    this.staticLayer = layer;
    if (layer) {
      layer.ctx.save();
      layer.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (this.mode === 'supplementary') {
        this.renderSuppScene(layer.ctx, cssW, cssH, false);
      } else {
        this.renderScene(layer.ctx, cssW, cssH, false);
      }
      layer.ctx.restore();
      layer.key = staticKey;
      ctx.clearRect(0, 0, cssW, cssH);
      ctx.drawImage(layer.canvas, 0, 0, cssW, cssH);
    } else if (this.mode === 'supplementary') {
      this.renderSuppScene(ctx, cssW, cssH, false);
    } else {
      this.renderScene(ctx, cssW, cssH, false);
    }

    this.drawHoverOverlay(ctx);
    ctx.restore();
  }

  private renderSuppScene(
    ctx: CanvasRenderingContext2D,
    cssW: number,
    cssH: number,
    isExport: boolean,
  ): void {
    const st = store.get();
    const isLight = st.theme === 'light';
    const isCvd = st.colorblindSafe;
    const q = this.suppQuery;

    const bgColor = isLight ? '#f7f7f2' : '#090b10';
    const plotBgColor = isLight ? '#ffffff' : '#0c0f16';
    const gridColor = isLight ? 'rgba(17, 19, 24, 0.08)' : 'rgba(255, 255, 255, 0.065)';
    const axisColor = isLight ? 'rgba(17, 19, 24, 0.34)' : 'rgba(255, 255, 255, 0.24)';
    const labelColor = isLight ? '#2c313c' : '#c0c6d2';
    const tickColor = isLight ? '#4b515e' : '#9299a8';
    const goldColor = isLight ? '#b87600' : '#f5c451';
    const inkColor = isLight ? '#111318' : '#f4f5f7';

    ctx.fillStyle = bgColor;
    ctx.fillRect(0, 0, cssW, cssH);

    const drawEmptySuppMessage = (msg: string): void => {
      if (!isExport) {
        this.lastPlotBounds = null;
        this.lastSuppGeom = null;
      }
      ctx.fillStyle = tickColor;
      ctx.font = '500 13px -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(msg, cssW * 0.5, cssH * 0.5);
    };

    if (!q || this.suppPlottedPoints.length === 0) {
      drawEmptySuppMessage(
        q
          ? 'No finite rows matched the selected X / Y axes (try toggling log scale).'
          : 'Select supplementary catalog columns to plot.',
      );
      return;
    }

    const hasColorbar = Boolean(q.color_meta);
    const topOffset = isExport ? 46 : 0;
    const left = 68;
    const right = Math.max(left + 100, cssW - (hasColorbar ? 92 : 24));
    const top = 22 + topOffset;
    const bottom = Math.max(top + 80, cssH - 46 - (isExport ? 26 : 0));
    const width = right - left;
    const height = bottom - top;

    let xMin = Infinity;
    let xMax = -Infinity;
    let yMin = Infinity;
    let yMax = -Infinity;
    for (const pt of this.suppPlottedPoints) {
      if (!Number.isFinite(pt.raw.x) || !Number.isFinite(pt.raw.y)) continue;
      if (pt.raw.x < xMin) xMin = pt.raw.x;
      if (pt.raw.x > xMax) xMax = pt.raw.x;
      if (pt.raw.y < yMin) yMin = pt.raw.y;
      if (pt.raw.y > yMax) yMax = pt.raw.y;
    }
    if (!Number.isFinite(xMin) || !Number.isFinite(xMax) || !Number.isFinite(yMin) || !Number.isFinite(yMax)) {
      drawEmptySuppMessage('No finite rows matched the selected X / Y axes (try toggling log scale).');
      return;
    }
    const rawXSpan = xMax - xMin;
    const rawYSpan = yMax - yMin;
    const xPad = rawXSpan > 1e-9 ? rawXSpan * 0.065 : 0.5;
    const yPad = rawYSpan > 1e-9 ? rawYSpan * 0.08 : 0.5;
    const paddedXMin = xMin - xPad;
    const paddedXMax = xMax + xPad;
    const paddedYMin = yMin - yPad;
    const paddedYMax = yMax + yPad;
    if (
      !Number.isFinite(paddedXMin) ||
      !Number.isFinite(paddedXMax) ||
      !Number.isFinite(paddedYMin) ||
      !Number.isFinite(paddedYMax) ||
      !Number.isFinite(paddedXMax - paddedXMin) ||
      !Number.isFinite(paddedYMax - paddedYMin)
    ) {
      drawEmptySuppMessage('No finite rows matched the selected X / Y axes (try toggling log scale).');
      return;
    }
    xMin = paddedXMin;
    xMax = paddedXMax;
    yMin = paddedYMin;
    yMax = paddedYMax;
    if (!isExport) {
      this.lastPlotBounds = {
        left,
        top,
        right,
        bottom,
        width,
        height,
        xMin,
        xMax,
        yMin,
        yMax,
      };
    }

    const toPx = (x: number) => left + ((x - xMin) / Math.max(1e-12, xMax - xMin)) * width;
    const toPy = (y: number) => bottom - ((y - yMin) / Math.max(1e-12, yMax - yMin)) * height;

    if (isExport) {
      ctx.fillStyle = inkColor;
      ctx.font = '600 15px -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(`HaloSight   ${q.y_meta.label} vs. ${q.x_meta.label}`, left, 22);
      ctx.fillStyle = tickColor;
      ctx.font = '500 11.5px -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif';
      ctx.textAlign = 'right';
      const rTxt =
        q.pearson_r !== null && Number.isFinite(q.pearson_r) ? `   r = ${q.pearson_r.toFixed(2)}` : '';
      const rhoTxt =
        q.spearman_rho !== null && Number.isFinite(q.spearman_rho)
          ? `   rho = ${q.spearman_rho.toFixed(2)}`
          : '';
      const totalMatched = Number.isFinite(q.total_matched) ? q.total_matched : q.points.length;
      ctx.fillText(`N = ${totalMatched.toLocaleString('en-US')}${rTxt}${rhoTxt}`, right, 22);
    }

    // Plot interior
    ctx.fillStyle = plotBgColor;
    ctx.fillRect(left, top, width, height);

    const xTicks = niceTicks(xMin, xMax, Math.max(5, Math.floor(width / 100)));
    const yTicks = niceTicks(yMin, yMax, Math.max(4, Math.floor(height / 64)));
    ctx.lineWidth = 1;
    ctx.font = '500 11px -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif';

    for (const xt of xTicks) {
      if (xt < xMin - 1e-9 || xt > xMax + 1e-9) continue;
      const px = Math.round(toPx(xt)) + 0.5;
      ctx.strokeStyle = gridColor;
      ctx.beginPath();
      ctx.moveTo(px, top);
      ctx.lineTo(px, bottom);
      ctx.stroke();
      ctx.strokeStyle = axisColor;
      ctx.beginPath();
      ctx.moveTo(px, bottom);
      ctx.lineTo(px, bottom - 5);
      ctx.stroke();
      ctx.fillStyle = tickColor;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(formatTickCompact(xt), px, bottom + 7);
    }

    for (const yt of yTicks) {
      if (yt < yMin - 1e-9 || yt > yMax + 1e-9) continue;
      const py = Math.round(toPy(yt)) + 0.5;
      ctx.strokeStyle = gridColor;
      ctx.beginPath();
      ctx.moveTo(left, py);
      ctx.lineTo(right, py);
      ctx.stroke();
      ctx.strokeStyle = axisColor;
      ctx.beginPath();
      ctx.moveTo(left, py);
      ctx.lineTo(left + 5, py);
      ctx.stroke();
      ctx.fillStyle = tickColor;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(formatTickCompact(yt), left - 8, py);
    }

    // Clipped points + binned median band
    ctx.save();
    ctx.beginPath();
    ctx.rect(left, top, width, height);
    ctx.clip();

    const [cMin, cMax] = this.suppColorRange;
    const cSpan = Math.max(1e-12, cMax - cMin);
    const radius =
      this.suppPlottedPoints.length > 3000 ? 2.2 : this.suppPlottedPoints.length > 800 ? 3.0 : 3.8;
    const defaultDotColor = isLight ? '#1d6ec2' : '#60a5fa';
    let selectedPt: SuppPlottedPoint | null = null;

    const selStSupp = selectionStore.get();
    const suppBrush = !isExport && selStSupp.catalogBrush?.mode === 'supplementary' ? selStSupp.catalogBrush : null;
    const suppBrushIds = suppBrush ? new Set(suppBrush.matchedIds) : null;

    for (const pt of this.suppPlottedPoints) {
      const px = toPx(pt.raw.x);
      const py = toPy(pt.raw.y);
      if (!isExport) {
        pt.px = px;
        pt.py = py;
      }
      if (this.suppSelectedId !== null && pt.raw.id === this.suppSelectedId) {
        selectedPt = pt;
      }
      let fill = defaultDotColor;
      if (hasColorbar && typeof pt.raw.color === 'number' && Number.isFinite(pt.raw.color)) {
        fill = sampleContinuousColor((pt.raw.color - cMin) / cSpan, isLight, isCvd);
      }
      const isMatch = suppBrushIds ? suppBrushIds.has(String(pt.raw.id)) : true;
      ctx.globalAlpha = suppBrushIds
        ? isMatch
          ? 0.96
          : 0.14
        : this.suppPlottedPoints.length > 2500
          ? 0.62
          : 0.8;
      ctx.fillStyle = fill;
      ctx.beginPath();
      ctx.arc(px, py, suppBrushIds && isMatch ? radius + 0.8 : radius, 0, Math.PI * 2);
      ctx.fill();
      if (suppBrushIds && isMatch && suppBrush) {
        ctx.strokeStyle = suppBrush.color;
        ctx.lineWidth = 1.25;
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;

    // Binned median + 16th-84th percentile scatter band
    const validBins = Array.isArray(q.median_y_binned)
      ? q.median_y_binned.filter(isValidBinnedMedian)
      : [];
    if (this.suppShowMedian && validBins.length >= 2) {
      const bins = validBins;
      ctx.beginPath();
      for (let i = 0; i < bins.length; i++) {
        const px = toPx(bins[i].x_center);
        const py = toPy(bins[i].y_p84);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      for (let i = bins.length - 1; i >= 0; i--) {
        ctx.lineTo(toPx(bins[i].x_center), toPy(bins[i].y_p16));
      }
      ctx.closePath();
      ctx.fillStyle = isLight ? 'rgba(17, 19, 24, 0.11)' : 'rgba(245, 196, 81, 0.14)';
      ctx.fill();

      // Bold median curve with halo stroke for contrast
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (let i = 0; i < bins.length; i++) {
        const px = toPx(bins[i].x_center);
        const py = toPy(bins[i].y_median);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.strokeStyle = plotBgColor;
      ctx.lineWidth = 4.4;
      ctx.stroke();

      ctx.strokeStyle = isLight ? '#111318' : '#f8fafc';
      ctx.lineWidth = 2.2;
      ctx.stroke();

      for (const b of bins) {
        const px = toPx(b.x_center);
        const py = toPy(b.y_median);
        ctx.beginPath();
        ctx.arc(px, py, 3.3, 0, Math.PI * 2);
        ctx.fillStyle = isLight ? '#111318' : '#f8fafc';
        ctx.fill();
        ctx.strokeStyle = plotBgColor;
        ctx.lineWidth = 1.2;
        ctx.stroke();
      }
    }

    // Active Observational Anchor overlay in Supplementary mode
    if (this.activeObsSurvey) {
      const survey = this.activeObsSurvey;
      const obsPal = getObsDrawPalette(isLight, isCvd);
      if (Array.isArray(survey.bands)) {
        for (const band of survey.bands) {
          drawObsEnvelopeBand(ctx, band, toPx, toPy, obsPal);
        }
      }
      if (Array.isArray(survey.points)) {
        drawObsPoints(ctx, survey.points, survey, toPx, toPy, obsPal, { markerRadius: 4.4 });
      }
    }

    // Highlight selected subhalo (gold halo)
    if (selectedPt) {
      const spx = toPx(selectedPt.raw.x);
      const spy = toPy(selectedPt.raw.y);
      ctx.beginPath();
      ctx.arc(spx, spy, radius + 7.5, 0, Math.PI * 2);
      ctx.fillStyle = isLight ? 'rgba(184, 118, 0, 0.16)' : 'rgba(245, 196, 81, 0.2)';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(spx, spy, radius + 4.8, 0, Math.PI * 2);
      ctx.strokeStyle = goldColor;
      ctx.lineWidth = 2.2;
      ctx.stroke();
    }

    if (!isExport) {
      this.lastSuppGeom = { left, right, top, bottom, radius };
    }
    // Hover crosshair/ring is drawn in the dynamic overlay pass (drawHoverOverlay).

    // Top-left correlation summary pill inside plot
    if (
      (q.pearson_r !== null && Number.isFinite(q.pearson_r)) ||
      (q.spearman_rho !== null && Number.isFinite(q.spearman_rho))
    ) {
      const statLine = [
        q.pearson_r !== null && Number.isFinite(q.pearson_r) ? `r = ${q.pearson_r.toFixed(2)}` : null,
        q.spearman_rho !== null && Number.isFinite(q.spearman_rho)
          ? `rho = ${q.spearman_rho.toFixed(2)}`
          : null,
      ]
        .filter(Boolean)
        .join('   ');
      ctx.font = '600 11px ui-monospace, SFMono-Regular, Menlo, monospace';
      const tw = ctx.measureText(statLine).width;
      ctx.fillStyle = isLight ? 'rgba(255, 255, 255, 0.88)' : 'rgba(12, 15, 22, 0.86)';
      ctx.fillRect(left + 10, top + 9, tw + 16, 22);
      ctx.strokeStyle = axisColor;
      ctx.lineWidth = 1;
      ctx.strokeRect(left + 10.5, top + 9.5, tw + 15, 21);
      ctx.fillStyle = inkColor;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(statLine, left + 18, top + 20);
    }

    ctx.restore();

    // Plot border
    ctx.strokeStyle = axisColor;
    ctx.lineWidth = 1;
    ctx.strokeRect(left + 0.5, top + 0.5, width, height);

    // Axis titles
    ctx.fillStyle = labelColor;
    ctx.font = '600 12px -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif';
    drawMathText(ctx, formatSuppAxisTitle(q.x_meta, q.x_log), left + width * 0.5, bottom + 36, {
      align: 'center',
      baseline: 'bottom',
    });

    ctx.save();
    ctx.translate(16, top + height * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, formatSuppAxisTitle(q.y_meta, q.y_log), 0, 0, { align: 'center', baseline: 'top' });
    ctx.restore();

    // Vertical colorbar on right
    if (hasColorbar && q.color_meta) {
      const cbX = right + 14;
      const cbW = 12;
      const cbSteps = 64;
      for (let i = 0; i < cbSteps; i++) {
        const frac = i / (cbSteps - 1);
        const y0 = bottom - ((i + 1) / cbSteps) * height;
        const h0 = height / cbSteps + 0.8;
        ctx.fillStyle = sampleContinuousColor(frac, isLight, isCvd);
        ctx.fillRect(cbX, y0, cbW, h0);
      }
      ctx.strokeStyle = axisColor;
      ctx.strokeRect(cbX + 0.5, top + 0.5, cbW, height);

      ctx.fillStyle = tickColor;
      ctx.font = '500 10.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      const cMid = 0.5 * (cMin + cMax);
      ctx.fillText(formatTickCompact(cMax), cbX + cbW + 5, top + 5);
      ctx.fillText(formatTickCompact(cMid), cbX + cbW + 5, top + height * 0.5);
      ctx.fillText(formatTickCompact(cMin), cbX + cbW + 5, bottom - 5);

      ctx.save();
      ctx.translate(cssW - 10, top + height * 0.5);
      ctx.rotate(-Math.PI / 2);
      ctx.fillStyle = labelColor;
      ctx.font = '600 11px -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif';
      drawMathText(ctx, formatSuppAxisTitle(q.color_meta, q.color_log), 0, 0, {
        align: 'center',
        baseline: 'bottom',
      });
      ctx.restore();
    }
  }

  private findNearestPoint(mouseX: number, mouseY: number): PlottedPoint | null {
    if (!Number.isFinite(mouseX) || !Number.isFinite(mouseY)) return null;
    const hitRadius = 11;
    let best: PlottedPoint | null = null;
    let bestD2 = hitRadius * hitRadius;
    const activeId = store.get().activeObject?.id ?? '';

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

  private findNearestSuppPoint(mouseX: number, mouseY: number): SuppPlottedPoint | null {
    if (!Number.isFinite(mouseX) || !Number.isFinite(mouseY)) return null;
    const hitRadius = 11;
    let best: SuppPlottedPoint | null = null;
    let bestD2 = hitRadius * hitRadius;
    for (const pt of this.suppPlottedPoints) {
      const dx = pt.px - mouseX;
      const dy = pt.py - mouseY;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestD2) {
        bestD2 = d2;
        best = pt;
      }
    }
    return best;
  }

  private flushCanvasMove(): void {
    const e = this.pendingMoveEv;
    this.pendingMoveEv = null;
    if (e && !this.destroyed && this.openState) this.handleCanvasMove(e);
  }

  private handleCanvasMove(e: MouseEvent): void {
    if (this.destroyed || !this.openState || !this.canvasEl) return;
    if (!Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return;
    const rect = this.canvasEl.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;

    if (this.mode === 'supplementary') {
      const hit = this.findNearestSuppPoint(mx, my);
      if (hit === this.suppHoveredPoint) {
        return;
      }
      this.suppHoveredPoint = hit;
      setElementCursor(this.canvasEl, hit ? 'pointer' : 'crosshair');
      this.syncSuppActionBar();
      this.drawPlot(true);
      if (hit) {
        this.showSuppHoverCard(hit, rect.width, rect.height);
      } else {
        this.hideHoverCard();
      }
      return;
    }

    const hit = this.findNearestPoint(mx, my);
    if (hit === this.hoveredPoint) {
      return;
    }

    this.hoveredPoint = hit;
    setElementCursor(this.canvasEl, hit ? 'pointer' : 'crosshair');
    this.syncQuickActionBar();
    this.drawPlot(true);

    if (hit) {
      this.showHoverCard(hit, rect.width, rect.height);
    } else {
      this.hideHoverCard();
    }
  }

  private handleCanvasClick(e: MouseEvent): void {
    if (this.destroyed || !this.openState || !this.canvasEl) return;
    if (!Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return;
    const rect = this.canvasEl.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;

    if (this.mode === 'supplementary') {
      const hit = this.findNearestSuppPoint(mx, my) ?? this.suppHoveredPoint;
      if (!hit) return;
      uisfx.play('select');
      void this.openSubhaloDossier(hit.raw.id);
      return;
    }

    const hit = this.findNearestPoint(mx, my) ?? this.hoveredPoint;
    if (!hit) return;

    if (e.shiftKey) {
      e.preventDefault();
      this.pinObjectAsRef(hit.obj);
      return;
    }

    uisfx.play('select');
    if (typeof this.opts?.onSelectObject === 'function') {
      this.opts.onSelectObject(hit.obj);
    } else {
      store.selectObject(hit.obj);
    }
    this.close({ silent: true });
    this.opts?.onNotify?.(`Loaded ${hit.obj.name}`, `${hit.obj.suite}, ${hit.obj.scale}`);
  }

  private showSuppHoverCard(pt: SuppPlottedPoint, wrapW: number, wrapH: number): void {
    const q = this.suppQuery;
    if (!q || !this.hoverCardEl) return;
    const cardKey = `supp:${pt.raw.id}:${q.x_meta.key}:${q.y_meta.key}:${q.color_meta?.key ?? ''}`;
    if (this.lastHoverCardKey === cardKey && !this.hoverCardEl.hidden) return;
    this.lastHoverCardKey = cardKey;
    const atlasMatch = this.findAtlasObjectForSubhalo(pt.raw.id);
    const badgeHtml = atlasMatch
      ? `<span class="se-hc-badge is-active">3D Atlas (${escapeHtml(atlasMatch.suite)})</span>`
      : '';
    const metricsParts = [
      `${escapeHtml(formatSuppAxisTitle(q.x_meta, q.x_log))}: ${escapeHtml(formatAxisNumber(pt.raw.x))}`,
      `${escapeHtml(formatSuppAxisTitle(q.y_meta, q.y_log))}: ${escapeHtml(formatAxisNumber(pt.raw.y))}`,
    ];
    if (q.color_meta && typeof pt.raw.color === 'number' && Number.isFinite(pt.raw.color)) {
      metricsParts.push(
        `${escapeHtml(formatSuppAxisTitle(q.color_meta, q.color_log))}: ${escapeHtml(formatAxisNumber(pt.raw.color))}`,
      );
    }

    this.hoverCardEl.innerHTML = `
      <div class="se-hc-head">
        <span class="se-hc-title mono">SubfindID ${escapeHtml(String(pt.raw.id))}</span>
        <span class="se-hc-badges">${badgeHtml}</span>
      </div>
      <div class="se-hc-metrics mono">${metricsParts.join(', ')}</div>
      <div class="se-hc-hint">Click to inspect full Supplementary Dossier</div>
    `;
    this.hoverCardEl.hidden = false;

    const safeWrapW = Number.isFinite(wrapW) && wrapW > 0 ? wrapW : 360;
    const safeWrapH = Number.isFinite(wrapH) && wrapH > 0 ? wrapH : 240;
    const cardRect = this.hoverCardEl.getBoundingClientRect();
    const cardW = Math.min(Math.max(120, safeWrapW - 20), Math.max(240, cardRect.width || 320));
    const cardH = Math.max(64, cardRect.height || 74);
    const pad = 14;
    let left = pt.px + 14;
    if (left + cardW > safeWrapW - pad) left = pt.px - cardW - 14;
    left = Math.max(pad, Math.min(Math.max(pad, safeWrapW - cardW - pad), left));
    let top = pt.py - cardH - 12;
    if (top < pad) top = pt.py + 14;
    top = Math.max(pad, Math.min(Math.max(pad, safeWrapH - cardH - pad), top));
    this.hoverCardEl.style.left = `${Math.round(left)}px`;
    this.hoverCardEl.style.top = `${Math.round(top)}px`;
  }

  private pinObjectAsRef(obj: CosmicObject): void {
    uisfx.play('toggle-on');
    if (typeof this.opts?.onPinRef === 'function') {
      this.opts.onPinRef(obj);
    } else {
      this.opts?.onNotify?.('Pinned comparison reference', `${obj.name} (${obj.suite})`);
    }
    this.pinnedRef = getPinnedRef();
    this.syncQuickActionBar();
    this.drawPlot();
  }

  private showHoverCard(pt: PlottedPoint, wrapW: number, wrapH: number): void {
    if (!this.hoverCardEl) return;
    const obj = pt.obj;
    const activeId = store.get().activeObject?.id ?? '';
    const isActive = obj.id === activeId;
    const isPinned = this.pinnedRef?.id === obj.id;
    const cardKey = `atlas:${obj.id}:${isActive ? 1 : 0}:${isPinned ? 1 : 0}`;
    if (this.lastHoverCardKey === cardKey && !this.hoverCardEl.hidden) return;
    this.lastHoverCardKey = cardKey;
    const logMstar = toLogMass(obj.mstar);
    const logM200 = toLogMass(obj.m200c);
    const color = this.getSuiteColor(pt.suiteGroup);

    const badges: string[] = [`<span class="se-hc-scale">${escapeHtml(obj.scale)}</span>`];
    if (isActive) badges.push(`<span class="se-hc-badge is-active">Active</span>`);
    if (isPinned) badges.push(`<span class="se-hc-badge is-ref">Pinned Ref</span>`);

    const zStr = Number.isFinite(obj.redshift) ? obj.redshift.toFixed(2) : 'N/A';
    const raysCount = typeof obj.nRays === 'number' && Number.isFinite(obj.nRays) ? obj.nRays : 0;
    const metricsParts = [
      escapeHtml(obj.suite),
      `z = ${zStr}`,
      `log M★ ${logMstar !== null ? logMstar.toFixed(2) : 'N/A'}`,
      `log M₂₀₀c ${logM200 !== null ? logM200.toFixed(2) : 'N/A'}`,
      `R₂₀₀c ${escapeHtml(formatR200Readable(obj.r200c))}`,
      `SFR ${escapeHtml(formatSfrReadable(obj.sfr))}`,
      `${raysCount} rays`,
    ];

    this.hoverCardEl.innerHTML = `
      <div class="se-hc-head">
        <span class="se-hc-swatch" style="background:${escapeHtml(color)}" aria-hidden="true"></span>
        <span class="se-hc-title">${escapeHtml(obj.name)}</span>
        <span class="se-hc-badges">${badges.join('')}</span>
      </div>
      <div class="se-hc-metrics mono">${metricsParts.join(', ')}</div>
      <div class="se-hc-hint">Click to load in 3D + Spectra, Shift+Click to pin as Ref</div>
    `;

    this.hoverCardEl.hidden = false;

    const safeWrapW = Number.isFinite(wrapW) && wrapW > 0 ? wrapW : 360;
    const safeWrapH = Number.isFinite(wrapH) && wrapH > 0 ? wrapH : 240;
    const cardRect = this.hoverCardEl.getBoundingClientRect();
    const cardW = Math.min(Math.max(120, safeWrapW - 20), Math.max(240, cardRect.width || 340));
    const cardH = Math.max(68, cardRect.height || 78);

    const pad = 14;
    let left = pt.px + 14;
    if (left + cardW > safeWrapW - pad) {
      left = pt.px - cardW - 14;
    }
    left = Math.max(pad, Math.min(Math.max(pad, safeWrapW - cardW - pad), left));

    let top = pt.py - cardH - 12;
    if (top < pad) {
      top = pt.py + 14;
    }
    top = Math.max(pad, Math.min(Math.max(pad, safeWrapH - cardH - pad), top));

    this.hoverCardEl.style.left = `${Math.round(left)}px`;
    this.hoverCardEl.style.top = `${Math.round(top)}px`;
  }

  private hideHoverCard(): void {
    this.lastHoverCardKey = '';
    if (this.hoverCardEl) this.hoverCardEl.hidden = true;
  }

  private triggerTrackedBlobDownload(blob: Blob, filename: string): void {
    if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function' || typeof document === 'undefined' || !document.body) {
      return;
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = sanitizeExportFilename(filename, 'halosight_export.csv');
    document.body.appendChild(a);
    a.click();
    a.remove();
    const timer = setTimeout(() => {
      this.revokeTimers.delete(timer);
      this.pendingBlobUrls.delete(timer);
      URL.revokeObjectURL(url);
    }, 1000);
    this.revokeTimers.add(timer);
    this.pendingBlobUrls.set(timer, url);
  }

  private exportCsv(): void {
    if (this.destroyed) return;
    if (this.mode === 'supplementary' && this.suppQuery) {
      const q = this.suppQuery;
      const header = ['subhalo_id', q.x_meta.key, q.y_meta.key];
      if (q.color_meta) header.push(q.color_meta.key);
      const rows = [header.map(escapeCsvCell).join(',')];
      for (const p of q.points) {
        const vals: Array<string | number> = [
          Number.isFinite(p.id) ? p.id : '',
          Number.isFinite(p.x) ? p.x : '',
          Number.isFinite(p.y) ? p.y : '',
        ];
        if (q.color_meta) vals.push(typeof p.color === 'number' && Number.isFinite(p.color) ? p.color : '');
        rows.push(vals.map(escapeCsvCell).join(','));
      }
      const csv = `${rows.join('\n')}\n`;
      if (typeof Blob !== 'undefined') {
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
        this.triggerTrackedBlobDownload(
          blob,
          `halosight_catalog_${q.x_meta.key}_vs_${q.y_meta.key}.csv`,
        );
      }
      uisfx.play('click');
      this.opts?.onNotify?.('Exported supplementary catalog CSV', `${q.points.length} rows`);
      return;
    }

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
          Number.isFinite(o.redshift) ? o.redshift.toFixed(3) : '',
          lm200 !== null ? lm200.toFixed(4) : '',
          lmstar !== null ? lmstar.toFixed(4) : '',
          typeof o.r200c === 'number' && Number.isFinite(o.r200c) ? o.r200c.toFixed(3) : '',
          typeof o.sfr === 'number' && Number.isFinite(o.sfr) ? o.sfr.toFixed(4) : '',
          typeof o.nRays === 'number' && Number.isFinite(o.nRays) ? o.nRays : '',
        ].join(','),
      );
    }

    const csv = `${rows.join('\n')}\n`;
    if (typeof Blob !== 'undefined') {
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
      this.triggerTrackedBlobDownload(
        blob,
        `halosight_scaling_${this.presetId}_${this.scaleFilter.toLowerCase()}.csv`,
      );
    }
    uisfx.play('click');
    this.opts?.onNotify?.('Exported scaling sample CSV', `${this.plottedPoints.length} objects`);
  }

  private async copyApjLatex(): Promise<void> {
    if (this.destroyed) return;
    if (this.mode === 'supplementary' && this.suppQuery) {
      const q = this.suppQuery;
      const bins = Array.isArray(q.median_y_binned)
        ? q.median_y_binned.filter(isValidBinnedMedian)
        : [];
      const lines: string[] = [
        '\\begin{deluxetable*}{rrrrr}',
        `\\tablecaption{Binned Median Relation: ${escapeLatex(formatSuppAxisTitle(q.y_meta, q.y_log))} vs. ${escapeLatex(formatSuppAxisTitle(q.x_meta, q.x_log))}}`,
        '\\tablehead{',
        `  \\colhead{$X_{\\mathrm{med}}$} & \\colhead{$Y_{\\mathrm{med}}$} & \\colhead{$Y_{16}$} & \\colhead{$Y_{84}$} & \\colhead{$N$} \\\\`,
        '}',
        '\\startdata',
      ];
      for (const b of bins) {
        const cnt = Number.isFinite(b.count) ? Math.max(0, Math.trunc(b.count)) : 0;
        lines.push(
          `  ${b.x_center.toFixed(3)} & ${b.y_median.toFixed(3)} & ${b.y_p16.toFixed(3)} & ${b.y_p84.toFixed(3)} & ${cnt} \\\\`,
        );
      }
      lines.push('\\enddata');
      const rTxt =
        q.pearson_r !== null && Number.isFinite(q.pearson_r)
          ? `, Pearson $r = ${q.pearson_r.toFixed(3)}$`
          : '';
      const rhoTxt =
        q.spearman_rho !== null && Number.isFinite(q.spearman_rho)
          ? `, Spearman $\\rho = ${q.spearman_rho.toFixed(3)}$`
          : '';
      const totalMatched = Number.isFinite(q.total_matched) ? q.total_matched : q.points.length;
      lines.push(
        `\\tablecomments{HaloSight Supplementary Catalog Auto-Joiner ($N = ${totalMatched}$${rTxt}${rhoTxt}).}`,
      );
      lines.push('\\end{deluxetable*}');
      const ok = await copyTextSafe(`${lines.join('\n')}\n`);
      if (this.destroyed) return;
      uisfx.play(ok ? 'select' : 'click');
      this.opts?.onNotify?.(
        ok ? 'Copied ApJ LaTeX binned median table' : 'ApJ LaTeX table generated',
        `${bins.length} bins, ${totalMatched} rows`,
      );
      return;
    }

    const preset = PRESET_MAP[this.presetId];
    const bySuite = new Map<string, CosmicObject[]>();
    for (const pt of this.plottedPoints) {
      const list = bySuite.get(pt.suiteGroup) ?? [];
      list.push(pt.obj);
      bySuite.set(pt.suiteGroup, list);
    }

    const lines: string[] = [
      '\\begin{deluxetable*}{lrrrrrr}',
      '\\tablecaption{HaloSight Cross-Suite Sample Summary (' +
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
      const totalRays = objs.reduce(
        (acc, o) => acc + (typeof o.nRays === 'number' && Number.isFinite(o.nRays) ? o.nRays : 0),
        0,
      );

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
      `\\tablecomments{Exported from HaloSight Catalog Scaling Explorer ($N = ${this.plottedPoints.length}$ plotted / ${this.filteredCount} filtered).}`,
    );
    lines.push('\\end{deluxetable*}');

    const ok = await copyTextSafe(`${lines.join('\n')}\n`);
    if (this.destroyed) return;
    uisfx.play(ok ? 'select' : 'click');
    this.opts?.onNotify?.(
      ok ? 'Copied ApJ LaTeX table' : 'ApJ LaTeX table generated',
      `${entries.length} suites, ${this.plottedPoints.length} objects`,
    );
  }

  private exportPng(): void {
    if (this.destroyed || typeof document === 'undefined' || !document.body) return;
    const outW = 1120;
    const outH = 680;
    const scale = 2;
    const canvas = document.createElement('canvas');
    canvas.width = outW * scale;
    canvas.height = outH * scale;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.scale(scale, scale);
    if (this.mode === 'supplementary') {
      this.renderSuppScene(ctx, outW, outH, true);
    } else {
      this.renderScene(ctx, outW, outH, true);
    }

    let dataUrl = '';
    try {
      dataUrl = canvas.toDataURL('image/png');
    } catch (err) {
      this.opts?.onNotify?.(
        'Failed to export scaling plot PNG',
        err instanceof Error ? err.message : String(err),
      );
      return;
    }
    const rawFilename =
      this.mode === 'supplementary' && this.suppQuery
        ? `halosight_catalog_${this.suppQuery.x_meta.key}_vs_${this.suppQuery.y_meta.key}.png`
        : `halosight_scaling_${this.presetId}_${this.scaleFilter.toLowerCase()}.png`;
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = sanitizeExportFilename(rawFilename, 'halosight_scaling.png');
    document.body.appendChild(a);
    a.click();
    a.remove();
    uisfx.play('click');
    this.opts?.onNotify?.('Saved scaling plot PNG', `${outW * scale}x${outH * scale}px`);
  }

  private commitCatalogBrush(
    kind: 'box' | 'lasso',
    geom: { xMin?: number; xMax?: number; yMin?: number; yMax?: number; vertices?: Array<[number, number]> },
  ): void {
    if (this.destroyed) return;
    const rawXMin = typeof geom.xMin === 'number' && Number.isFinite(geom.xMin) ? geom.xMin : -Infinity;
    const rawXMax = typeof geom.xMax === 'number' && Number.isFinite(geom.xMax) ? geom.xMax : Infinity;
    const rawYMin = typeof geom.yMin === 'number' && Number.isFinite(geom.yMin) ? geom.yMin : -Infinity;
    const rawYMax = typeof geom.yMax === 'number' && Number.isFinite(geom.yMax) ? geom.yMax : Infinity;
    const xLo = Math.min(rawXMin, rawXMax);
    const xHi = Math.max(rawXMin, rawXMax);
    const yLo = Math.min(rawYMin, rawYMax);
    const yHi = Math.max(rawYMin, rawYMax);
    const inside = (x: number, y: number): boolean => {
      if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
      if (kind === 'box') {
        return x >= xLo && x <= xHi && y >= yLo && y <= yHi;
      }
      return Boolean(Array.isArray(geom.vertices) && geom.vertices.length >= 3 && pointInPolygon2D(x, y, geom.vertices));
    };

    if (this.mode === 'supplementary') {
      const matchedIds = this.suppPlottedPoints
        .filter((p) => inside(p.raw.x, p.raw.y))
        .map((p) => String(p.raw.id));
      selectionStore.setCatalogBrush({
        kind,
        mode: 'supplementary',
        xKey: this.suppXCol,
        yKey: this.suppYCol,
        ...geom,
        matchedIds,
        totalCount: this.suppPlottedPoints.length,
        color: '#38bdf8',
        label: `Catalog Brush (${matchedIds.length} / ${this.suppPlottedPoints.length})`,
      });
    } else {
      const matchedIds = this.plottedPoints
        .filter((p) => inside(p.xVal, p.yVal))
        .map((p) => p.obj.id);
      selectionStore.setCatalogBrush({
        kind,
        mode: 'atlas',
        xKey: this.presetId,
        yKey: this.presetId,
        ...geom,
        matchedIds,
        totalCount: this.plottedPoints.length,
        color: '#38bdf8',
        label: `Catalog Brush (${matchedIds.length} / ${this.plottedPoints.length})`,
      });
    }
  }

  private syncLinkedSubsetUi(selSt: SelectionState): void {
    if (!this.linkedSubsetEl) return;
    const catBrush = selSt.catalogBrush;
    const enabledSubs = selSt.subsets.filter((s) => s.enabled);

    if (catBrush) {
      this.linkedSubsetEl.hidden = false;
      this.linkedSubsetEl.innerHTML = `
        <span class="cgs-subset-chip-swatch" style="background:${escapeHtml(catBrush.color)};"></span>
        <span class="cgs-subset-chip-name">${escapeHtml(catBrush.label)}</span>
        <button type="button" class="cgs-subset-chip-del" data-se-clear-brush aria-label="Clear catalog brush" data-tooltip="Clear brush">×</button>
      `;
      return;
    }

    if (enabledSubs.length > 0) {
      const sub = enabledSubs[enabledSubs.length - 1];
      const comb = selSt.evaluation?.combined;
      const kpiParts: string[] = [];
      if (comb && Number.isFinite(comb.mass_fraction)) {
        kpiParts.push(`f_M ${(comb.mass_fraction * 100).toFixed(1)}%`);
      }
      if (comb && Number.isFinite(comb.volume_fraction)) {
        kpiParts.push(`f_V ${(comb.volume_fraction * 100).toFixed(1)}%`);
      }
      const kpi = kpiParts.join(', ');
      this.linkedSubsetEl.hidden = false;
      this.linkedSubsetEl.innerHTML = `
        <span class="cgs-subset-chip-swatch" style="background:${escapeHtml(sub.color)};"></span>
        <span class="cgs-subset-chip-name">Linked: ${escapeHtml(sub.name)}</span>
        ${kpi ? `<span class="cgs-subset-chip-kpi mono">${escapeHtml(kpi)}</span>` : ''}
        <button type="button" class="cgs-subset-chip-del" data-se-clear-brush aria-label="Clear linked phase subset" data-tooltip="Clear linked phase subset">×</button>
      `;
      return;
    }

    this.linkedSubsetEl.hidden = true;
    this.linkedSubsetEl.innerHTML = '';
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.listenerAbort?.abort();
    this.listenerAbort = null;
    this._unbindRovingTablists();
    this.close({ silent: true });
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.moveScheduler.cancel();
    this.pendingMoveEv = null;
    this.ro?.disconnect();
    this.ro = null;
    this.obsCrossmatchAbort?.abort();
    this.obsCrossmatchAbort = null;
    this.suppDossierAbortCtrl?.abort();
    this.suppDossierAbortCtrl = null;
    this.suppDossierReqId++;
    this.suppQueryReqId++;
    this.suppOverviewReqId++;
    this.suppDemoReqId++;
    this.suppOverviewLoading = false;
    this.suppDemoLoading = false;
    for (const timer of this.revokeTimers) {
      clearTimeout(timer);
      const url = this.pendingBlobUrls.get(timer);
      if (url && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(url);
      }
    }
    this.revokeTimers.clear();
    this.pendingBlobUrls.clear();
    this.obsPicker?.dispose();
    this.brushOverlay?.dispose();
    this.brushOverlay = null;
    this.unsubStore?.();
    this.unsubStore = null;
    this.unsubPinned?.();
    this.unsubPinned = null;
    this.unsubCatalog?.();
    this.unsubCatalog = null;
    this.unsubSelection?.();
    this.unsubSelection = null;
    this.staticLayer = null;
    this.plottedPoints = [];
    this.suppPlottedPoints = [];
    this.hoveredPoint = null;
    this.suppHoveredPoint = null;
    this.el.remove();
  }
}
