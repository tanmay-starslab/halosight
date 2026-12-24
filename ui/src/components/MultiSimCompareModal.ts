import '../styles/multi-sim-compare-modal.css';
import { sanitizeExportFilename, triggerBlobDownload } from '../lib/exportUtils';
import { API_BASE } from '../api/client';
import {
  downloadLine,
  errorCodeOf,
  HOSTED_CONFIRM_BYTES,
  hostedErrorInfo,
  megabytes,
  parsePreflight,
} from '../lib/hostedCells';
import { CATALOG_OBJECTS, ensureFullCatalogLoaded, isFullCatalogLoaded } from '../data/catalog';
import { store } from '../state/store';
import type { CosmicObject } from '../types';
import { drawMathText, escapeMathHtml, formatMathHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { bindBackdropClickGuard } from '../lib/modalOverlayGuard';
import { sampleRgb, type RgbStop } from '../utils/colorScale';
import { UI_SANS, UI_MONO } from '../utils/typography';
export type CompareFieldId = 'nH' | 'T' | 'Z' | 'OVI' | 'HI' | 'MgII' | 'CIV' | 'K' | 'Pth';
export type CompareScaleModeId = 'virial' | 'physical';
export type CompareViewId = 'face_on' | 'edge_on' | 'iso';
export type ViewportDisplayMode = 'side_by_side' | 'split_curtain' | 'blink' | 'residual';
export type RadialMetricId = 'ne' | 'T' | 'K' | 'Z';
export type BottomDiagTabId = 'phase' | 'covering';

export interface SimTargetPayload {
  id: string;
  name?: string;
  suite?: string;
  scale?: string;
  m200c_msun?: number;
  mstar_msun?: number;
  r200c_kpc?: number;
  sfr_msun_yr?: number;
  redshift?: number;
  cool_core?: boolean;
  use_active_snapshot?: boolean;
}

interface ResolvedSimMeta {
  id: string;
  name: string;
  suite: string;
  scale: string;
  m200c_msun: number;
  mstar_msun: number;
  r200c_kpc: number;
  sfr_msun_yr: number;
  redshift: number;
  num_cells: number;
  is_active_snapshot: boolean;
  physics_summary: string;
}

interface MultiSimScorecard {
  pearson_r: number;
  ssim: number;
  rmse_dex: number;
  mae_dex: number;
  median_delta_dex: number;
  emd_phase_w1: number;
  w1_log_nh: number;
  w1_log_t: number;
  ks_stat_field: number;
  ks_p_field: number;
  ks_stat_nh: number;
  ks_p_nh: number;
  ks_stat_temp: number;
  ks_p_temp: number;
  delta_fc_ovi: number;
  delta_fc_hi: number;
  delta_fc_mgii: number;
  delta_fc_civ: number;
  m_cgm_a_msun: number;
  m_cgm_b_msun: number;
  delta_log_m_cgm_dex: number;
  k0_a_kev_cm2: number;
  k0_b_kev_cm2: number;
  f_cool_a: number;
  f_cool_b: number;
  f_warm_a: number;
  f_warm_b: number;
  f_hot_a: number;
  f_hot_b: number;
}

interface MatchedRadialBin {
  r_over_r200: number;
  r_kpc_a: number;
  r_kpc_b: number;
  log_ne_a: number;
  log_ne_b: number;
  log_ne_a_p16: number;
  log_ne_a_p84: number;
  log_ne_b_p16: number;
  log_ne_b_p84: number;
  delta_log_ne: number;
  log_t_a: number;
  log_t_b: number;
  delta_log_t: number;
  log_k_a: number;
  log_k_b: number;
  log_k_a_p16: number;
  log_k_a_p84: number;
  log_k_b_p16: number;
  log_k_b_p84: number;
  delta_log_k: number;
  log_z_a: number;
  log_z_b: number;
  delta_log_z: number;
  log_pth_a: number;
  log_pth_b: number;
  delta_log_pth: number;
  tcool_over_tff_a: number;
  tcool_over_tff_b: number;
}

interface CoveringFractionBin {
  b_over_r200: number;
  fc_a: number;
  fc_a_lo: number;
  fc_a_hi: number;
  fc_b: number;
  fc_b_lo: number;
  fc_b_hi: number;
  delta_fc: number;
  n_pix_a: number;
  n_pix_b: number;
}

interface IonCoveringComparison {
  ion: string;
  threshold_log_n: number;
  fc_inner_a: number;
  fc_inner_b: number;
  delta_fc_inner: number;
  fc_virial_a: number;
  fc_virial_b: number;
  delta_fc_virial: number;
  bins: CoveringFractionBin[];
}

interface PhaseSpaceDiff {
  n_bins: number;
  log_nh_min: number;
  log_nh_max: number;
  log_t_min: number;
  log_t_max: number;
  phase_a: number[];
  phase_b: number[];
  phase_diff: number[];
  phase_max: number;
  phase_diff_abs_max: number;
}

interface MultiSimCompareResponse {
  sim_a: ResolvedSimMeta;
  sim_b: ResolvedSimMeta;
  field: string;
  field_label: string;
  field_unit: string;
  scale_mode: string;
  axis_unit: string;
  view: string;
  yaw_deg: number;
  pitch_deg: number;
  grid_size: number;
  half_extent: number;
  shared_min: number;
  shared_max: number;
  a_min: number;
  a_max: number;
  b_min: number;
  b_max: number;
  residual_abs_max: number;
  map_a: number[];
  map_b: number[];
  residual_map: number[];
  frac_residual_map: number[];
  scorecard: MultiSimScorecard;
  radial_profiles: MatchedRadialBin[];
  covering_fractions: IonCoveringComparison[];
  phase_diff: PhaseSpaceDiff;
  provenance: string;
  csv_summary: string;
  apj_latex: string;
  elapsed_ms: number;
}

export interface MultiSimCompareModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}

interface ComparePresetSpec {
  id: string;
  label: string;
  simA: SimTargetPayload;
  simB: SimTargetPayload;
  defaultField: CompareFieldId;
  defaultScaleMode: CompareScaleModeId;
  defaultView: CompareViewId;
}

const TNG50_MW: SimTargetPayload = {
  id: 'cgm-488530',
  name: 'TNG50-1 Subhalo 488530',
  suite: 'TNG50-1',
  scale: 'CGM',
  m200c_msun: 1.595e12,
  mstar_msun: 1.114e11,
  r200c_kpc: 246.4,
  sfr_msun_yr: 7.08,
  redshift: 0.0,
};

const TNG100_GALAXY: SimTargetPayload = {
  id: 'cgm-tng100_sub433936',
  name: 'TNG100-1 Subhalo 433936',
  suite: 'TNG100-1',
  scale: 'CGM',
  m200c_msun: 2.458e12,
  mstar_msun: 8.488e10,
  r200c_kpc: 284.5,
  sfr_msun_yr: 0.8,
  redshift: 0.0,
};

/** Both sides of every preset have hosted cells the server can hold in memory (checked with `/api/maps/hosted/preflight`). */
const MASS_MATCHED_PRESETS: readonly ComparePresetSpec[] = [
  {
    id: 'feedback_tng100_illustris',
    label: 'Feedback: TNG100-1 vs Illustris-1',
    simA: TNG100_GALAXY,
    simB: {
      id: 'cgm-illustris1_sub360380',
      name: 'Illustris-1 Subhalo 360380',
      suite: 'Illustris-1',
      scale: 'CGM',
      m200c_msun: 2.345e12,
      mstar_msun: 8.473e10,
      r200c_kpc: 273.0,
      sfr_msun_yr: 19.24,
      redshift: 0.0,
    },
    defaultField: 'nH',
    defaultScaleMode: 'virial',
    defaultView: 'face_on',
  },
  {
    id: 'feedback_tng100_simba100',
    label: 'Feedback: TNG100-1 vs SIMBA-100',
    simA: TNG100_GALAXY,
    simB: {
      id: 'cgm-simba100_g723',
      name: 'SIMBA-100 Galaxy #723',
      suite: 'SIMBA-100',
      scale: 'CGM',
      m200c_msun: 2.655e12,
      mstar_msun: 1.009e11,
      r200c_kpc: 291.2,
      sfr_msun_yr: 6.18,
      redshift: 0.0,
    },
    defaultField: 'K',
    defaultScaleMode: 'virial',
    defaultView: 'edge_on',
  },
  {
    id: 'mw_tng50_agora',
    label: 'MW Mass: TNG50-1 488530 vs AGORA',
    simA: TNG50_MW,
    simB: {
      id: 'cgm-agora_arepo_mw',
      name: 'AGORA CosmoRun AREPO-T MW',
      suite: 'AGORA-AREPO',
      scale: 'CGM',
      m200c_msun: 1.346e12,
      mstar_msun: 9.521e10,
      r200c_kpc: 227.3,
      sfr_msun_yr: 1.11,
      redshift: 0.0,
    },
    defaultField: 'T',
    defaultScaleMode: 'virial',
    defaultView: 'face_on',
  },
  {
    id: 'mw_tng50_eagle',
    label: 'MW Mass: TNG50-1 488530 vs EAGLE MW56',
    simA: TNG50_MW,
    simB: {
      id: 'cgm-camels_eagle_mw56',
      name: 'CAMELS-Swift-EAGLE MW56',
      suite: 'CAMELS-Swift-EAGLE',
      scale: 'CGM',
      m200c_msun: 1.569e12,
      mstar_msun: 3.321e10,
      r200c_kpc: 246.5,
      sfr_msun_yr: 0.0,
      redshift: 0.0,
    },
    defaultField: 'OVI',
    defaultScaleMode: 'virial',
    defaultView: 'face_on',
  },
  {
    id: 'self_check_zero',
    label: 'Null Test: TNG100-1 vs itself',
    simA: TNG100_GALAXY,
    simB: TNG100_GALAXY,
    defaultField: 'nH',
    defaultScaleMode: 'virial',
    defaultView: 'face_on',
  },
];

const FIELD_OPTIONS: ReadonlyArray<{ id: CompareFieldId; label: string; math: string }> = [
  { id: 'nH', label: 'nH Density', math: 'n_H' },
  { id: 'T', label: 'Temperature T', math: 'T' },
  { id: 'Z', label: 'Metallicity Z', math: 'Z' },
  { id: 'OVI', label: 'O VI Column', math: 'N_OVI' },
  { id: 'HI', label: 'H I Column', math: 'N_HI' },
  { id: 'MgII', label: 'Mg II Column', math: 'N_MgII' },
  { id: 'CIV', label: 'C IV Column', math: 'N_CIV' },
  { id: 'K', label: 'Entropy K', math: 'K' },
  { id: 'Pth', label: 'Pressure P_th', math: 'P_th' },
];


const CMAP_INFERNO: readonly RgbStop[] = [
  [5, 4, 18],
  [44, 13, 88],
  [104, 22, 110],
  [162, 43, 98],
  [214, 75, 64],
  [245, 130, 24],
  [251, 198, 44],
  [252, 255, 164],
];

const CMAP_VIRIDIS: readonly RgbStop[] = [
  [18, 12, 46],
  [59, 82, 139],
  [33, 145, 140],
  [94, 201, 98],
  [253, 231, 37],
];

const CMAP_CIVIDIS: readonly RgbStop[] = [
  [0, 34, 78],
  [56, 78, 110],
  [122, 122, 120],
  [189, 173, 102],
  [253, 231, 55],
];

const CMAP_PLASMA: readonly RgbStop[] = [
  [13, 8, 135],
  [92, 1, 166],
  [156, 23, 158],
  [204, 71, 120],
  [237, 121, 83],
  [253, 180, 47],
  [240, 249, 33],
];

/** Diverging Blue (Sim B excess) -> Neutral -> Amber/Red (Sim A excess), CVD-safe */
const CMAP_DIVERGING: readonly RgbStop[] = [
  [18, 66, 152],
  [54, 126, 204],
  [148, 196, 232],
  [236, 238, 240],
  [244, 182, 118],
  [218, 96, 44],
  [142, 24, 18],
];

const CMAP_DIVERGING_DARK: readonly RgbStop[] = [
  [36, 132, 244],
  [44, 96, 172],
  [34, 52, 78],
  [24, 28, 36],
  [82, 48, 30],
  [188, 92, 36],
  [248, 174, 56],
];

function colormapForField(field: CompareFieldId, cvdSafe: boolean): readonly RgbStop[] {
  if (cvdSafe) return CMAP_CIVIDIS;
  switch (field) {
    case 'nH':
    case 'HI':
      return CMAP_VIRIDIS;
    case 'Z':
    case 'CIV':
      return CMAP_PLASMA;
    case 'K':
    case 'MgII':
      return CMAP_CIVIDIS;
    default:
      return CMAP_INFERNO;
  }
}

/** Profiles run to 1.25 R200c and the hosted cells end 400 kpc from the centre. */
const MAX_COMPARE_R200C_KPC = 320;

/**
 * Whether the server can compare this object from its real cells: a galaxy inside the 400 kpc cutout whose
 * cells are hosted as one file that fits in memory.
 * shortcut: the ids without such a file are listed here, as preflight reported them on 2026-12-24; the server
 * refuses any other. Read a catalogue flag instead once there is one.
 */
export function hasComparableCells(obj: Pick<CosmicObject, 'id' | 'scale' | 'suite' | 'r200c'>): boolean {
  if (obj.scale !== 'CGM' || !obj.r200c || obj.r200c > MAX_COMPARE_R200C_KPC) return false;
  if (obj.suite === 'FIRE-2') return /^cgm-m11[bdehi]$/.test(obj.id);
  return !/^cgm-(dreams_|Au\d+_L3$)/.test(obj.id);
}

function buildCuratedPickerObjects(): SimTargetPayload[] {
  const seen = new Set<string>();
  const list: SimTargetPayload[] = [];

  const pushSpec = (s: SimTargetPayload) => {
    if (seen.has(s.id)) return;
    seen.add(s.id);
    list.push(s);
  };

  const opened = store.get().activeObject;
  if (opened.hdf5Path) {
    pushSpec({
      id: 'active',
      name: opened.name,
      suite: 'Opened File',
      scale: opened.scale,
      use_active_snapshot: true,
    });
  }

  // Featured preset objects first
  for (const preset of MASS_MATCHED_PRESETS) {
    pushSpec(preset.simA);
    pushSpec(preset.simB);
  }

  // Representative cross-suite objects from the 945-object catalog (guaranteed diverse suites)
  const suiteQuota: Record<string, number> = {};
  for (const obj of CATALOG_OBJECTS) {
    if (!hasComparableCells(obj)) continue;
    const suite = obj.suite || 'Other';
    // FIRE-2 exists at two scales (CGM halos, ISM disc patches): the quota is per scale and suite.
    const quotaKey = `${obj.scale}/${suite}`;
    const count = suiteQuota[quotaKey] ?? 0;
    const cap =
      suite === 'TNG50-1' || suite === 'FIRE-2' || suite === 'SIMBA-100' || suite === 'TNG-Cluster'
        ? 10
        : 4;
    if (count >= cap) continue;
    suiteQuota[quotaKey] = count + 1;
    pushSpec(cosmicObjectToSpec(obj));
  }
  return list;
}

function cosmicObjectToSpec(obj: CosmicObject): SimTargetPayload {
  const raw = obj as CosmicObject & {
    m200c?: number;
    mstar?: number;
    r200c?: number;
    sfr?: number;
  };
  return {
    id: obj.id,
    name: `${obj.suite} ${obj.name}`,
    suite: obj.suite,
    scale: obj.scale,
    m200c_msun: raw.m200c,
    mstar_msun: raw.mstar,
    r200c_kpc: raw.r200c,
    sfr_msun_yr: raw.sfr,
    redshift: obj.redshift ?? 0.0,
  };
}

function clampDigits(digits: number): number {
  if (!Number.isFinite(digits)) return 2;
  return Math.max(0, Math.min(6, Math.trunc(digits)));
}

function fmtSigned(val: number, digits = 2): string {
  if (!Number.isFinite(val)) return 'N/A';
  const d = clampDigits(digits);
  if (Math.abs(val) < 0.5 * Math.pow(10, -d)) {
    return (0).toFixed(d);
  }
  return val > 0 ? `+${val.toFixed(d)}` : `−${Math.abs(val).toFixed(d)}`;
}

function fmtFixed(val: number, digits = 2): string {
  if (!Number.isFinite(val)) return 'N/A';
  const d = clampDigits(digits);
  return val < 0 ? `−${Math.abs(val).toFixed(d)}` : val.toFixed(d);
}

function fmtPct(frac: number): string {
  if (!Number.isFinite(frac)) return 'N/A';
  const clamped = Math.max(0, Math.min(1, frac));
  return `${(clamped * 100).toFixed(0)}%`;
}

function fmtLogMass(msun: number): string {
  if (!Number.isFinite(msun) || msun <= 0) return 'N/A';
  return Math.log10(msun).toFixed(2);
}

function finiteOr(val: unknown, fallback: number): number {
  return typeof val === 'number' && Number.isFinite(val) ? val : fallback;
}

function finitePositiveOr(val: unknown, fallback: number): number {
  return typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : fallback;
}

function clampUnit(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.max(0, Math.min(1, val));
}

function safeFocusEl(el: HTMLElement | null): void {
  if (!el || !el.isConnected) return;
  try {
    el.focus({ preventScroll: true });
  } catch {
    try {
      el.focus();
    } catch {
      // Ignore focus errors in headless or detached environments
    }
  }
}

function sanitizeNotifyError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err ?? 'Unknown error');
  return msg.replace(/\s+/g, ' ').trim().slice(0, 180) || 'Request failed';
}

function isValidCompareResponse(raw: unknown): raw is MultiSimCompareResponse {
  if (!raw || typeof raw !== 'object') return false;
  const r = raw as Record<string, unknown>;
  const simA = r.sim_a as Record<string, unknown> | null | undefined;
  const simB = r.sim_b as Record<string, unknown> | null | undefined;
  if (!simA || typeof simA !== 'object' || typeof simA.id !== 'string') return false;
  if (!simB || typeof simB !== 'object' || typeof simB.id !== 'string') return false;
  if (
    typeof r.grid_size !== 'number' ||
    !Number.isInteger(r.grid_size) ||
    r.grid_size < 1 ||
    r.grid_size > 1024
  ) {
    return false;
  }
  if (!Array.isArray(r.map_a) || !Array.isArray(r.map_b) || !Array.isArray(r.residual_map)) {
    return false;
  }
  if (!r.scorecard || typeof r.scorecard !== 'object') return false;
  if (r.radial_profiles !== undefined && !Array.isArray(r.radial_profiles)) return false;
  if (r.covering_fractions !== undefined && !Array.isArray(r.covering_fractions)) return false;
  if (r.phase_diff !== undefined && (r.phase_diff === null || typeof r.phase_diff !== 'object')) {
    return false;
  }
  return true;
}

const MAX_OFFSCREEN_GRID = 1024;
const MAX_PHASE_BINS = 512;

function renderFloatMapToOffscreen(
  data: number[],
  size: number,
  lo: number,
  hi: number,
  stops: readonly RgbStop[],
): HTMLCanvasElement {
  const c = document.createElement('canvas');
  const safeSize =
    Number.isFinite(size) && size >= 1
      ? Math.min(MAX_OFFSCREEN_GRID, Math.floor(size))
      : 1;
  c.width = safeSize;
  c.height = safeSize;
  const ctx = c.getContext('2d');
  if (!ctx || stops.length === 0) return c;
  const img = ctx.createImageData(safeSize, safeSize);
  const px = img.data;
  const safeLo = Number.isFinite(lo) ? lo : 0;
  const safeHi = Number.isFinite(hi) ? hi : safeLo + 1;
  const rawSpan = safeHi - safeLo;
  const span = Number.isFinite(rawSpan) && rawSpan > 0 ? rawSpan : 1e-6;
  const total = safeSize * safeSize;
  for (let i = 0; i < total; i++) {
    const v = data[i];
    // null: no gas cell reaches this pixel, leave it transparent
    if (typeof v !== 'number' || !Number.isFinite(v)) continue;
    const t = clampUnit((v - safeLo) / span);
    const [r, g, b] = sampleRgb(stops, t);
    const o = i * 4;
    px[o] = r;
    px[o + 1] = g;
    px[o + 2] = b;
    px[o + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

function arrayFiniteMinMax(values: readonly number[]): { min: number; max: number } | null {
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (!Number.isFinite(v)) continue;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return min <= max ? { min, max } : null;
}

/** The server's reason for not comparing, in the words the 2D maps use for the same codes. */
class CompareRefusal extends Error {
  readonly retry: boolean;
  constructor(body: unknown, status: number, who = '') {
    const coded = errorCodeOf(body);
    const info = coded ? hostedErrorInfo(coded.code, coded.detail) : null;
    const raw = body && typeof body === 'object' ? (body as { error?: unknown }).error : body;
    const text = info?.text ?? (typeof raw === 'string' && raw ? raw : `HTTP ${status}`);
    super(who ? `${who}: ${text}` : text);
    this.retry = info ? info.action === 'retry' : status >= 500 || status === 408;
  }
}

export class MultiSimCompareModal {
  private _focusTrap: ModalFocusTrap | null = null;
  readonly el: HTMLElement;
  private readonly opts: MultiSimCompareModalOptions;

  private openState = false;
  private disposed = false;
  private pickerObjects: SimTargetPayload[] = buildCuratedPickerObjects();
  private selectedPresetId = MASS_MATCHED_PRESETS[0].id;
  private simA: SimTargetPayload = { ...MASS_MATCHED_PRESETS[0].simA };
  private simB: SimTargetPayload = { ...MASS_MATCHED_PRESETS[0].simB };
  private field: CompareFieldId = 'nH';
  private scaleMode: CompareScaleModeId = 'virial';
  private view: CompareViewId = 'face_on';
  private displayMode: ViewportDisplayMode = 'side_by_side';
  private radialMetric: RadialMetricId = 'ne';
  private bottomTab: BottomDiagTabId = 'phase';

  private lockCamera = true;
  private lockBounds = true;
  private zoom = 1.0;
  private panX = 0.0;
  private panY = 0.0;
  private curtainFrac = 0.5;
  private blinkShowB = false;
  private blinkPlaying = true;
  private blinkTimer: number | null = null;
  private hoverNorm: { nx: number; ny: number } | null = null;
  private draggingViewport = false;
  private draggingCurtain = false;
  private dragStart = { x: 0, y: 0, panX: 0, panY: 0 };

  private data: MultiSimCompareResponse | null = null;
  private reqSeq = 0;
  private abortCtrl: AbortController | null = null;
  private offscreenKey = '';
  private offscreenA: HTMLCanvasElement | null = null;
  private offscreenB: HTMLCanvasElement | null = null;
  private offscreenDelta: HTMLCanvasElement | null = null;

  // DOM refs
  private statusEl!: HTMLElement;
  private presetSelectEl!: HTMLSelectElement;
  private fieldSelectEl!: HTMLSelectElement;
  private simASelectEl!: HTMLSelectElement;
  private simBSelectEl!: HTMLSelectElement;
  private stageCanvasEl!: HTMLCanvasElement;
  private readoutEl!: HTMLElement;
  private emptyEl!: HTMLElement;
  private scorecardEl!: HTMLElement;
  private radialCanvasEl!: HTMLCanvasElement;
  private bottomCanvasEl!: HTMLCanvasElement;
  private bottomTitleEl!: HTMLElement;
  private blinkControlsEl!: HTMLElement;
  private zoomReadoutEl!: HTMLElement;

  private ro: ResizeObserver | null = null;
  private unsubStore: (() => void) | null = null;
  private elEventsAbort: AbortController | null = null;
  private unbindBackdropClick: (() => void) | null = null;
  private drawRafId: number | null = null;
  private focusRafId: number | null = null;

  constructor(opts: MultiSimCompareModalOptions = {}) {
    this.opts = opts;
    this.el = document.createElement('div');
    this.el.id = 'multisim-compare-modal';
    this.el.className = 'modal-backdrop ms-backdrop';
    this.el.setAttribute('data-multisim-compare-modal', '');
    this.el.setAttribute('aria-hidden', 'true');

    this.render();
    this.bindEvents();

    this.unsubStore = store.subscribe((_state, changed) => {
      if (!this.openState) return;
      if (changed.has('theme') || changed.has('colorblindSafe')) {
        this.offscreenKey = '';
        this.drawAllCanvases();
      }
    });
  }

  private buildObjectOptionsHtml(selectedId: string): string {
    const groups = new Map<string, SimTargetPayload[]>();
    for (const item of this.pickerObjects) {
      const grp = item.suite || 'Other';
      const arr = groups.get(grp) ?? [];
      arr.push(item);
      groups.set(grp, arr);
    }
    let html = '';
    for (const [grp, items] of groups) {
      html += `<optgroup label="${escapeMathHtml(grp)}">`;
      for (const item of items) {
        const sel = item.id === selectedId ? ' selected' : '';
        const label = item.name || item.id;
        html += `<option value="${escapeMathHtml(item.id)}"${sel}>${escapeMathHtml(label)}</option>`;
      }
      html += '</optgroup>';
    }
    return html;
  }

  private render(): void {
    const presetOptionsHtml = MASS_MATCHED_PRESETS.map(
      (p) =>
        `<option value="${escapeMathHtml(p.id)}"${p.id === this.selectedPresetId ? ' selected' : ''}>${escapeMathHtml(p.label)}</option>`,
    ).join('');

    const fieldOptionsHtml = FIELD_OPTIONS.map(
      (f) => `<option value="${escapeMathHtml(f.id)}"${f.id === this.field ? ' selected' : ''}>${escapeMathHtml(f.label)}</option>`,
    ).join('');

    this.el.innerHTML = `
      <div
        class="ms-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cgs-multisim-title"
        tabindex="-1"
        data-multisim-compare-dialog
      >
        <div class="ms-header">
          <div class="ms-header-left">
            <span class="ms-header-icon" aria-hidden="true">${iconSvg('compare', 15)}</span>
            <h2 id="cgs-multisim-title" class="ms-title">Multi-Sim Comparison</h2>
            <span class="ms-status mono" data-slot="ms-status" role="status" aria-live="polite">Ready</span>
          </div>

          <div class="ms-header-controls">
            <select class="ms-select ms-preset-select" data-slot="ms-preset" aria-label="Mass-matched comparison preset">
              ${presetOptionsHtml}
            </select>

            <select class="ms-select ms-field-select" data-slot="ms-field" aria-label="Synchronized physical field">
              ${fieldOptionsHtml}
            </select>

            <div class="ms-seg" role="group" aria-label="Spatial alignment scale">
              <button type="button" class="ms-seg-btn active" aria-pressed="true" data-scale-mode="virial">${formatMathHtml('r/R_200c')}</button>
              <button type="button" class="ms-seg-btn" aria-pressed="false" data-scale-mode="physical">kpc</button>
            </div>

            <div class="ms-seg" role="group" aria-label="Synchronized projection view">
              <button type="button" class="ms-seg-btn active" aria-pressed="true" data-view-mode="face_on">Face-on</button>
              <button type="button" class="ms-seg-btn" aria-pressed="false" data-view-mode="edge_on">Edge-on</button>
              <button type="button" class="ms-seg-btn" aria-pressed="false" data-view-mode="iso">Iso</button>
            </div>

            <button type="button" class="ms-action-btn" data-action="export-csv" data-tooltip="Download Comparison CSV">CSV</button>
            <button type="button" class="ms-action-btn" data-action="copy-latex" data-tooltip="Copy ApJ Deluxetable LaTeX">LaTeX</button>
            <button type="button" class="ms-action-btn" data-action="export-png" data-tooltip="Export Comparison Studio PNG">PNG</button>
            <button type="button" class="ms-close-btn" data-action="close" aria-label="Close Multi-Sim Comparison" data-tooltip="Close (Esc)">
              ${iconSvg('close', 14)}
            </button>
          </div>
        </div>

        <div class="ms-subbar">
          <div class="ms-picker-group">
            <span class="ms-sim-badge ms-badge-a" aria-hidden="true">A</span>
            <select class="ms-select ms-sim-select" data-slot="ms-sim-a" aria-label="Simulation A target">
              ${this.buildObjectOptionsHtml(this.simA.id)}
            </select>
            <button type="button" class="ms-swap-btn" data-action="swap-sims" data-tooltip="Swap Simulation A and B" aria-label="Swap A and B">⇄</button>
            <span class="ms-sim-badge ms-badge-b" aria-hidden="true">B</span>
            <select class="ms-select ms-sim-select" data-slot="ms-sim-b" aria-label="Simulation B target">
              ${this.buildObjectOptionsHtml(this.simB.id)}
            </select>
          </div>

          <div class="ms-mode-group">
            <div class="ms-seg" role="group" aria-label="Viewport comparison mode">
              <button type="button" class="ms-seg-btn active" aria-pressed="true" data-display-mode="side_by_side">A, B, ${formatMathHtml('Δ')}</button>
              <button type="button" class="ms-seg-btn" aria-pressed="false" data-display-mode="split_curtain">Swipe</button>
              <button type="button" class="ms-seg-btn" aria-pressed="false" data-display-mode="blink">Blink</button>
              <button type="button" class="ms-seg-btn" aria-pressed="false" data-display-mode="residual">${formatMathHtml('Δ(A−B)')}</button>
            </div>

            <div class="ms-blink-controls" data-slot="ms-blink-controls" style="display:none;">
              <button type="button" class="ms-chip-btn active" aria-pressed="true" data-action="blink-toggle">Pause</button>
              <button type="button" class="ms-chip-btn" data-action="blink-flip">Flip A/B</button>
            </div>

            <button type="button" class="ms-chip-btn active" aria-pressed="true" data-action="toggle-lock-cam" data-tooltip="Synchronize zoom and pan across both viewports">Lock Cam</button>
            <button type="button" class="ms-chip-btn active" aria-pressed="true" data-action="toggle-lock-bounds" data-tooltip="Lock identical colormap limits across A and B">Lock Scale</button>
            <button type="button" class="ms-chip-btn mono" data-action="reset-zoom" data-slot="ms-zoom-readout" data-tooltip="Reset synchronized zoom and pan">1.0x</button>
          </div>
        </div>

        <div class="ms-body">
          <div class="ms-stage-col">
            <div class="ms-canvas-card">
              <canvas role="img" class="ms-stage-canvas" data-slot="ms-stage-canvas" aria-label="Multi Sim Compare ms stage plot"></canvas>
              <div class="ms-empty" data-slot="ms-empty" role="status" hidden>
                <span data-slot="ms-empty-text"></span>
                <button type="button" class="ms-action-btn" data-action="load-cells" hidden></button>
              </div>
              <div class="ms-readout-bar mono" data-slot="ms-readout">
                Hover synchronized viewports to inspect matched coordinates and ${formatMathHtml('Δ(A − B)')} residual (wheel = zoom, drag = pan)
              </div>
            </div>
          </div>

          <div class="ms-diag-col">
            <div class="ms-scorecard" data-slot="ms-scorecard"></div>

            <div class="ms-diag-card">
              <div class="ms-diag-head">
                <span class="ms-diag-title">Radial Profiles (${formatMathHtml('A solid vs B dashed')})</span>
                <div class="ms-seg" role="group" aria-label="Radial profile quantity">
                  <button type="button" class="ms-seg-btn active" aria-pressed="true" data-radial-metric="ne">${formatMathHtml('n_e')}</button>
                  <button type="button" class="ms-seg-btn" aria-pressed="false" data-radial-metric="T">${formatMathHtml('T')}</button>
                  <button type="button" class="ms-seg-btn" aria-pressed="false" data-radial-metric="K">${formatMathHtml('K')}</button>
                  <button type="button" class="ms-seg-btn" aria-pressed="false" data-radial-metric="Z">${formatMathHtml('Z')}</button>
                </div>
              </div>
              <div class="ms-diag-canvas-wrap">
                <canvas role="img" class="ms-diag-canvas" data-slot="ms-radial-canvas" aria-label="Multi Sim Compare ms radial profile plot"></canvas>
              </div>
            </div>

            <div class="ms-diag-card">
              <div class="ms-diag-head">
                <span class="ms-diag-title" data-slot="ms-bottom-title">${formatMathHtml('n_H–T Phase-Space Δ (A − B)')}</span>
                <div class="ms-seg" role="group" aria-label="Secondary discrepancy view">
                  <button type="button" class="ms-seg-btn active" aria-pressed="true" data-bottom-tab="phase">${formatMathHtml('n_H–T Δ')}</button>
                  <button type="button" class="ms-seg-btn" aria-pressed="false" data-bottom-tab="covering">${formatMathHtml('f_c(b)')}</button>
                </div>
              </div>
              <div class="ms-diag-canvas-wrap">
                <canvas role="img" class="ms-diag-canvas" data-slot="ms-bottom-canvas" aria-label="Multi Sim Compare ms bottom plot"></canvas>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;

    this.statusEl = this.el.querySelector('[data-slot="ms-status"]')!;
    this.presetSelectEl = this.el.querySelector('[data-slot="ms-preset"]')!;
    this.fieldSelectEl = this.el.querySelector('[data-slot="ms-field"]')!;
    this.simASelectEl = this.el.querySelector('[data-slot="ms-sim-a"]')!;
    this.simBSelectEl = this.el.querySelector('[data-slot="ms-sim-b"]')!;
    this.stageCanvasEl = this.el.querySelector('[data-slot="ms-stage-canvas"]')!;
    this.readoutEl = this.el.querySelector('[data-slot="ms-readout"]')!;
    this.emptyEl = this.el.querySelector('[data-slot="ms-empty"]')!;
    this.scorecardEl = this.el.querySelector('[data-slot="ms-scorecard"]')!;
    this.radialCanvasEl = this.el.querySelector('[data-slot="ms-radial-canvas"]')!;
    this.bottomCanvasEl = this.el.querySelector('[data-slot="ms-bottom-canvas"]')!;
    this.bottomTitleEl = this.el.querySelector('[data-slot="ms-bottom-title"]')!;
    this.blinkControlsEl = this.el.querySelector('[data-slot="ms-blink-controls"]')!;
    this.zoomReadoutEl = this.el.querySelector('[data-slot="ms-zoom-readout"]')!;
  }

  private bindEvents(): void {
    this.elEventsAbort?.abort();
    const ac = new AbortController();
    this.elEventsAbort = ac;
    const listenerOpts = { signal: ac.signal };

    this.unbindBackdropClick?.();
    this.unbindBackdropClick = bindBackdropClickGuard(this.el, () => {
      if (!this.disposed) {
        this.close();
      }
    });

    this.el.querySelector('[data-action="close"]')?.addEventListener('click', () => this.close(), listenerOpts);
    this.el
      .querySelector('[data-action="load-cells"]')
      ?.addEventListener('click', (e) => void this.fetchComparison((e.currentTarget as HTMLElement).textContent === 'Download'), listenerOpts);

    this.presetSelectEl.addEventListener('change', () => {
      const preset = MASS_MATCHED_PRESETS.find((p) => p.id === this.presetSelectEl.value);
      if (!preset) return;
      uisfx.play('select');
      this.selectedPresetId = preset.id;
      this.simA = { ...preset.simA };
      this.simB = { ...preset.simB };
      this.field = preset.defaultField;
      this.scaleMode = preset.defaultScaleMode;
      this.view = preset.defaultView;
      this.syncControlSelections();
      void this.fetchComparison();
    }, listenerOpts);

    this.fieldSelectEl.addEventListener('change', () => {
      const candidate = this.fieldSelectEl.value;
      if (!FIELD_OPTIONS.some((f) => f.id === candidate)) return;
      uisfx.play('select');
      this.field = candidate as CompareFieldId;
      void this.fetchComparison();
    }, listenerOpts);

    this.simASelectEl.addEventListener('change', () => {
      const found = this.pickerObjects.find((o) => o.id === this.simASelectEl.value);
      if (!found) return;
      uisfx.play('select');
      this.simA = { ...found };
      void this.fetchComparison();
    }, listenerOpts);

    this.simBSelectEl.addEventListener('change', () => {
      const found = this.pickerObjects.find((o) => o.id === this.simBSelectEl.value);
      if (!found) return;
      uisfx.play('select');
      this.simB = { ...found };
      void this.fetchComparison();
    }, listenerOpts);

    this.el.querySelector('[data-action="swap-sims"]')?.addEventListener('click', () => {
      uisfx.play('click');
      const tmp = this.simA;
      this.simA = this.simB;
      this.simB = tmp;
      this.syncControlSelections();
      void this.fetchComparison();
    }, listenerOpts);

    this.el.querySelectorAll<HTMLButtonElement>('[data-scale-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.scaleMode as CompareScaleModeId;
        if ((mode !== 'virial' && mode !== 'physical') || this.scaleMode === mode) return;
        uisfx.play('select');
        this.scaleMode = mode;
        this.syncControlSelections();
        void this.fetchComparison();
      }, listenerOpts);
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-view-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const v = btn.dataset.viewMode as CompareViewId;
        if ((v !== 'face_on' && v !== 'edge_on' && v !== 'iso') || this.view === v) return;
        uisfx.play('select');
        this.view = v;
        this.syncControlSelections();
        void this.fetchComparison();
      }, listenerOpts);
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-display-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const m = btn.dataset.displayMode as ViewportDisplayMode;
        if (
          (m !== 'side_by_side' && m !== 'split_curtain' && m !== 'blink' && m !== 'residual') ||
          this.displayMode === m
        ) {
          return;
        }
        uisfx.play('select');
        this.displayMode = m;
        this.syncControlSelections();
        this.syncBlinkTimer();
        this.drawStage();
      }, listenerOpts);
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-radial-metric]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const r = btn.dataset.radialMetric as RadialMetricId;
        if ((r !== 'ne' && r !== 'T' && r !== 'K' && r !== 'Z') || this.radialMetric === r) return;
        uisfx.play('select');
        this.radialMetric = r;
        this.syncControlSelections();
        this.drawRadialProfiles();
      }, listenerOpts);
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-bottom-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const t = btn.dataset.bottomTab as BottomDiagTabId;
        if ((t !== 'phase' && t !== 'covering') || this.bottomTab === t) return;
        uisfx.play('select');
        this.bottomTab = t;
        this.syncControlSelections();
        this.drawBottomDiagnostic();
      }, listenerOpts);
    });

    this.el.querySelector('[data-action="toggle-lock-cam"]')?.addEventListener('click', (e) => {
      uisfx.play('click');
      this.lockCamera = !this.lockCamera;
      const btn = e.currentTarget as HTMLElement;
      btn.classList.toggle('active', this.lockCamera);
      btn.setAttribute('aria-pressed', String(this.lockCamera));
    }, listenerOpts);

    this.el.querySelector('[data-action="toggle-lock-bounds"]')?.addEventListener('click', (e) => {
      uisfx.play('click');
      this.lockBounds = !this.lockBounds;
      const btn = e.currentTarget as HTMLElement;
      btn.classList.toggle('active', this.lockBounds);
      btn.setAttribute('aria-pressed', String(this.lockBounds));
      this.offscreenKey = '';
      this.drawStage();
    }, listenerOpts);

    this.el.querySelector('[data-action="reset-zoom"]')?.addEventListener('click', () => {
      uisfx.play('click');
      this.zoom = 1.0;
      this.panX = 0.0;
      this.panY = 0.0;
      this.curtainFrac = 0.5;
      if (this.zoomReadoutEl) this.zoomReadoutEl.textContent = '1.0x';
      this.drawStage();
    }, listenerOpts);

    this.el.querySelector('[data-action="blink-toggle"]')?.addEventListener('click', (e) => {
      uisfx.play('click');
      this.blinkPlaying = !this.blinkPlaying;
      const btn = e.currentTarget as HTMLButtonElement;
      btn.textContent = this.blinkPlaying ? 'Pause' : 'Play';
      btn.classList.toggle('active', this.blinkPlaying);
      btn.setAttribute('aria-pressed', String(this.blinkPlaying));
      this.syncBlinkTimer();
    }, listenerOpts);

    this.el.querySelector('[data-action="blink-flip"]')?.addEventListener('click', () => {
      uisfx.play('click');
      this.blinkShowB = !this.blinkShowB;
      this.drawStage();
    }, listenerOpts);

    this.el.querySelector('[data-action="export-csv"]')?.addEventListener('click', () => this.exportCsv(), listenerOpts);
    this.el.querySelector('[data-action="copy-latex"]')?.addEventListener('click', () => void this.copyLatex(), listenerOpts);
    this.el.querySelector('[data-action="export-png"]')?.addEventListener('click', () => this.exportPng(), listenerOpts);

    // Synchronized interactive zoom/pan/curtain/hover on the stage canvas
    this.stageCanvasEl.addEventListener('wheel', (e) => {
      if (!this.data || this.disposed || !Number.isFinite(e.deltaY)) return;
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      this.zoom = Math.max(1.0, Math.min(4.5, (Number.isFinite(this.zoom) ? this.zoom : 1.0) * factor));
      if (this.zoom <= 1.01) {
        this.zoom = 1.0;
        this.panX = 0;
        this.panY = 0;
      } else {
        const maxPan = 0.5 * (1 - 1 / this.zoom);
        this.panX = Math.max(-maxPan, Math.min(maxPan, Number.isFinite(this.panX) ? this.panX : 0));
        this.panY = Math.max(-maxPan, Math.min(maxPan, Number.isFinite(this.panY) ? this.panY : 0));
      }
      if (this.zoomReadoutEl) this.zoomReadoutEl.textContent = `${this.zoom.toFixed(1)}x`;
      this.drawStage();
    }, { passive: false, signal: ac.signal });

    this.stageCanvasEl.addEventListener('pointerdown', (e) => {
      if (!this.data || this.disposed || (typeof e.button === 'number' && e.button !== 0)) return;
      const rect = this.stageCanvasEl.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const boxes = this.computeViewportBoxes(rect.width, rect.height);
      const capturePointer = () => {
        try {
          if (typeof this.stageCanvasEl.setPointerCapture === 'function') {
            this.stageCanvasEl.setPointerCapture(e.pointerId);
          }
        } catch {
          // Synthetic/headless pointer events may not support pointer capture
        }
      };
      if (this.displayMode === 'split_curtain' && boxes.length >= 1) {
        const mainBox = boxes[0];
        const curtainX = mainBox.x + mainBox.size * this.curtainFrac;
        if (Math.abs(mx - curtainX) <= 18 && my >= mainBox.y && my <= mainBox.y + mainBox.size) {
          this.draggingCurtain = true;
          capturePointer();
          return;
        }
      }
      this.draggingViewport = true;
      this.dragStart = { x: mx, y: my, panX: this.panX, panY: this.panY };
      capturePointer();
    }, listenerOpts);

    this.stageCanvasEl.addEventListener('pointermove', (e) => {
      if (!this.data || this.disposed) return;
      const rect = this.stageCanvasEl.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const boxes = this.computeViewportBoxes(rect.width, rect.height);

      if (this.draggingCurtain && boxes.length >= 1) {
        const b = boxes[0];
        if (b.size > 0) {
          const frac = (mx - b.x) / b.size;
          if (Number.isFinite(frac)) {
            this.curtainFrac = Math.max(0.05, Math.min(0.95, frac));
          }
        }
        this.drawStage();
        return;
      }

      if (this.draggingViewport && boxes.length >= 1) {
        const refSize = boxes[0].size;
        if (this.zoom > 1.01 && refSize > 0) {
          const dxNorm = (mx - this.dragStart.x) / (refSize * this.zoom);
          const dyNorm = (my - this.dragStart.y) / (refSize * this.zoom);
          if (Number.isFinite(dxNorm) && Number.isFinite(dyNorm)) {
            const maxPan = 0.5 * (1 - 1 / this.zoom);
            this.panX = Math.max(-maxPan, Math.min(maxPan, this.dragStart.panX - dxNorm));
            this.panY = Math.max(-maxPan, Math.min(maxPan, this.dragStart.panY - dyNorm));
          }
          this.drawStage();
        }
        return;
      }

      // Synchronized crosshair hover across any panel
      let hit: { nx: number; ny: number } | null = null;
      for (const box of boxes) {
        if (box.size <= 0) continue;
        if (mx >= box.x && mx <= box.x + box.size && my >= box.y && my <= box.y + box.size) {
          const uBox = (mx - box.x) / box.size;
          const vBox = (my - box.y) / box.size;
          const nx = 0.5 + this.panX + (uBox - 0.5) / this.zoom;
          const ny = 0.5 + this.panY + (vBox - 0.5) / this.zoom;
          if (Number.isFinite(nx) && Number.isFinite(ny) && nx >= 0 && nx <= 1 && ny >= 0 && ny <= 1) {
            hit = { nx, ny };
          }
          break;
        }
      }
      this.hoverNorm = hit;
      this.updateHoverReadout();
      this.drawStage();
    }, listenerOpts);

    const endDrag = () => {
      this.draggingViewport = false;
      this.draggingCurtain = false;
    };
    this.stageCanvasEl.addEventListener('pointerup', endDrag, listenerOpts);
    this.stageCanvasEl.addEventListener('pointercancel', endDrag, listenerOpts);
    this.stageCanvasEl.addEventListener('pointerleave', () => {
      this.hoverNorm = null;
      this.updateHoverReadout();
      this.drawStage();
    }, listenerOpts);
  }

  private refreshPickerOptions(): void {
    const next = buildCuratedPickerObjects();
    const have = new Set(next.map((o) => o.id));
    for (const sim of [this.simA, this.simB]) if (!sim.use_active_snapshot && !have.has(sim.id)) next.push(sim);
    this.pickerObjects = next;
    // another file may be open by now, or none
    const opened = next.find((o) => o.use_active_snapshot);
    if (this.simA.use_active_snapshot) this.simA = { ...(opened ?? MASS_MATCHED_PRESETS[0].simA) };
    if (this.simB.use_active_snapshot) this.simB = { ...(opened ?? MASS_MATCHED_PRESETS[0].simB) };
    if (this.simASelectEl) this.simASelectEl.innerHTML = this.buildObjectOptionsHtml(this.simA.id);
    if (this.simBSelectEl) this.simBSelectEl.innerHTML = this.buildObjectOptionsHtml(this.simB.id);
  }

  private syncControlSelections(): void {
    if (this.presetSelectEl) this.presetSelectEl.value = this.selectedPresetId;
    if (this.fieldSelectEl) this.fieldSelectEl.value = this.field;
    if (this.simASelectEl) {
      if (this.pickerObjects.some((o) => o.id === this.simA.id)) {
        this.simASelectEl.value = this.simA.id;
      }
    }
    if (this.simBSelectEl) {
      if (this.pickerObjects.some((o) => o.id === this.simB.id)) {
        this.simBSelectEl.value = this.simB.id;
      }
    }

    this.el.querySelectorAll<HTMLButtonElement>('[data-scale-mode]').forEach((b) => {
      const active = b.dataset.scaleMode === this.scaleMode;
      b.classList.toggle('active', active);
      b.setAttribute('aria-pressed', String(active));
    });
    this.el.querySelectorAll<HTMLButtonElement>('[data-view-mode]').forEach((b) => {
      const active = b.dataset.viewMode === this.view;
      b.classList.toggle('active', active);
      b.setAttribute('aria-pressed', String(active));
    });
    this.el.querySelectorAll<HTMLButtonElement>('[data-display-mode]').forEach((b) => {
      const active = b.dataset.displayMode === this.displayMode;
      b.classList.toggle('active', active);
      b.setAttribute('aria-pressed', String(active));
    });
    this.el.querySelectorAll<HTMLButtonElement>('[data-radial-metric]').forEach((b) => {
      const active = b.dataset.radialMetric === this.radialMetric;
      b.classList.toggle('active', active);
      b.setAttribute('aria-pressed', String(active));
    });
    this.el.querySelectorAll<HTMLButtonElement>('[data-bottom-tab]').forEach((b) => {
      const active = b.dataset.bottomTab === this.bottomTab;
      b.classList.toggle('active', active);
      b.setAttribute('aria-pressed', String(active));
    });

    if (this.blinkControlsEl) {
      this.blinkControlsEl.style.display = this.displayMode === 'blink' ? 'inline-flex' : 'none';
    }
    if (this.bottomTitleEl) {
      this.bottomTitleEl.innerHTML =
        this.bottomTab === 'phase'
          ? formatMathHtml('n_H–T Phase-Space Δ (A − B)')
          : formatMathHtml('Ion Covering Fraction f_c(b/R_200c)');
    }
  }

  private clearBlinkTimer(): void {
    if (this.blinkTimer !== null) {
      if (typeof window !== 'undefined' && typeof window.clearInterval === 'function') {
        window.clearInterval(this.blinkTimer);
      } else {
        clearInterval(this.blinkTimer);
      }
      this.blinkTimer = null;
    }
  }

  private syncBlinkTimer(): void {
    this.clearBlinkTimer();
    if (!this.disposed && this.openState && this.displayMode === 'blink' && this.blinkPlaying) {
      if (typeof window !== 'undefined' && typeof window.setInterval === 'function') {
        this.blinkTimer = window.setInterval(() => {
          if (this.disposed || !this.openState) {
            this.clearBlinkTimer();
            return;
          }
          this.blinkShowB = !this.blinkShowB;
          this.drawStage();
        }, 900);
      }
    }
  }

  private cancelScheduledFrames(): void {
    if (this.drawRafId !== null) {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.drawRafId);
      this.drawRafId = null;
    }
    if (this.focusRafId !== null) {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.focusRafId);
      this.focusRafId = null;
    }
  }

  isOpen(): boolean {
    return this.openState;
  }

  open(initialPresetId?: string): void {
    if (this.disposed) return;
    if (typeof initialPresetId === 'string' && initialPresetId.length > 0) {
      const p = MASS_MATCHED_PRESETS.find((x) => x.id === initialPresetId);
      if (p) {
        this.selectedPresetId = p.id;
        this.simA = { ...p.simA };
        this.simB = { ...p.simB };
        this.field = p.defaultField;
        this.scaleMode = p.defaultScaleMode;
        this.view = p.defaultView;
      }
    }
    this.cancelScheduledFrames();
    this.openState = true;
    const d = this.data;
    // a choice made just before closing never got its answer: do not show the older one under it
    const answered = d && d.field === this.field && d.scale_mode === this.scaleMode && d.view === this.view;
    if (!answered || [this.simA, this.simB].some((sim) => sim.use_active_snapshot)) this.data = null;
    this.refreshPickerOptions();
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    (this._focusTrap ??= new ModalFocusTrap(this.el, { onEscape: () => this.close() })).activate({
      focusFirst: false,
    });
    uisfx.play('popover-open');
    if (!isFullCatalogLoaded()) {
      void ensureFullCatalogLoaded()
        .then(() => {
          if (this.disposed || !this.openState) return;
          this.refreshPickerOptions();
          this.syncControlSelections();
          this.drawAllCanvases();
        })
        .catch(() => {
          // Offline / chunk load failure keeps curated seed picker intact
        });
    }
    this.syncControlSelections();
    this.syncBlinkTimer();

    if (!this.ro && typeof ResizeObserver !== 'undefined') {
      this.ro = new ResizeObserver(() => {
        if (!this.disposed && this.openState) this.drawAllCanvases();
      });
      this.ro.observe(this.el);
    }

    if (!this.data) {
      void this.fetchComparison();
    } else if (typeof requestAnimationFrame === 'function') {
      this.drawRafId = requestAnimationFrame(() => {
        this.drawRafId = null;
        if (!this.disposed && this.openState) this.drawAllCanvases();
      });
    } else {
      this.drawAllCanvases();
    }

    const focusDialog = () => {
      this.focusRafId = null;
      if (this.disposed || !this.openState) return;
      safeFocusEl(this.el.querySelector<HTMLElement>('[data-multisim-compare-dialog]'));
    };
    if (typeof requestAnimationFrame === 'function') {
      this.focusRafId = requestAnimationFrame(focusDialog);
    } else {
      focusDialog();
    }
  }

  close(opts?: { silent?: boolean }): void {
    this.cancelScheduledFrames();
    this.draggingViewport = false;
    this.draggingCurtain = false;
    this.hoverNorm = null;
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    this.reqSeq += 1;
    this.abortCtrl?.abort();
    this.abortCtrl = null;
    this.clearBlinkTimer();
    if (!this.openState) return;
    this.openState = false;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    if (!opts?.silent) {
      uisfx.play('popover-close');
    }
    this.opts.onClose?.();
  }

  destroy(): void {
    this.close({ silent: true });
    this.disposed = true;
    this.cancelScheduledFrames();
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.abortCtrl?.abort();
    this.abortCtrl = null;
    this.clearBlinkTimer();
    this.elEventsAbort?.abort();
    this.elEventsAbort = null;
    this.unbindBackdropClick?.();
    this.unbindBackdropClick = null;
    this.ro?.disconnect();
    this.ro = null;
    this.unsubStore?.();
    this.unsubStore = null;
    this.offscreenA = null;
    this.offscreenB = null;
    this.offscreenDelta = null;
    this.offscreenKey = '';
    this.el.remove();
  }

  /** No comparison to show: say why in place of the picture, with at most one button. */
  private showEmpty(text: string, button = ''): void {
    this.data = null;
    this.emptyEl.hidden = false;
    this.emptyEl.querySelector('[data-slot="ms-empty-text"]')!.textContent = text;
    const btn = this.emptyEl.querySelector<HTMLButtonElement>('[data-action="load-cells"]')!;
    btn.textContent = button;
    btn.hidden = !button;
    this.renderScorecard();
    this.readoutEl.textContent = '';
    this.drawAllCanvases();
  }

  /** The hosted sides that are not on this server yet, in bytes; throws the reason when one has no real cells. */
  private async bytesToDownload(signal: AbortSignal): Promise<number> {
    const hosted = new Map([this.simA, this.simB].filter((sim) => !sim.use_active_snapshot).map((sim) => [sim.id, sim]));
    const sizes = await Promise.all(
      [...hosted].map(async ([id, sim]) => {
        const resp = await fetch(`${API_BASE}/api/maps/hosted/preflight?object_id=${encodeURIComponent(id)}`, { signal });
        const raw: unknown = await resp.json();
        const pf = parsePreflight(raw);
        if (!resp.ok || !pf) throw new CompareRefusal(raw, resp.status, sim.name ?? id);
        if (!pf.fitsInMemory) throw new CompareRefusal({ error: 'Too many cells to compare' }, resp.status, sim.name ?? id);
        return pf.cached ? 0 : pf.bytes;
      }),
    );
    return sizes.reduce((sum, bytes) => sum + bytes, 0);
  }

  private async fetchComparison(confirmed = false): Promise<void> {
    if (this.disposed || !this.openState) return;
    this.abortCtrl?.abort();
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;
    const seq = ++this.reqSeq;
    const stale = () => seq !== this.reqSeq || this.disposed || !this.openState || ctrl.signal.aborted;

    this.statusEl.textContent = 'Loading';
    try {
      const shown = this.data;
      if (!shown || shown.sim_a.id !== this.simA.id || shown.sim_b.id !== this.simB.id) {
        this.showEmpty('Loading real gas cells');
        const bytes = await this.bytesToDownload(ctrl.signal);
        if (stale()) return;
        if (bytes > HOSTED_CONFIRM_BYTES && !confirmed) {
          this.statusEl.textContent = 'Ready';
          this.showEmpty(downloadLine(bytes), 'Download');
          return;
        }
        if (bytes > 0) this.showEmpty(`Downloading ${megabytes(bytes)} MB of real gas cells`);
      }
      const resp = await fetch(`${API_BASE}/api/compare/multisim`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({
          sim_a: this.simA,
          sim_b: this.simB,
          field: this.field,
          scale_mode: this.scaleMode,
          view: this.view,
          grid_size: 128,
          half_extent_r200: 1.15,
          n_radial_bins: 20,
          phase_bins: 48,
        }),
      });
      if (stale()) return;
      const payload: unknown = await resp.json();
      if (stale()) return;
      if (!resp.ok) throw new CompareRefusal(payload, resp.status);
      if (!isValidCompareResponse(payload)) throw new Error('Malformed comparison response');
      this.data = payload;
      this.emptyEl.hidden = true;
      this.offscreenKey = '';
      const elapsedMs = finiteOr(payload.elapsed_ms, 0);
      this.statusEl.textContent = `${payload.grid_size}x${payload.grid_size}, ${Math.max(0, elapsedMs).toFixed(0)} ms`;
      this.renderScorecard();
      this.updateHoverReadout();
      this.drawAllCanvases();
    } catch (err) {
      if (stale() || (err as Error)?.name === 'AbortError') return;
      this.statusEl.textContent = 'Error';
      // TypeError is what fetch throws when there is no server
      const text = err instanceof TypeError ? 'The HaloSight server did not answer' : sanitizeNotifyError(err);
      const canRetry = !(err instanceof CompareRefusal) || err.retry;
      this.showEmpty(text, canRetry ? 'Try Again' : '');
      this.opts.onNotify?.('Multi-Sim Comparison failed', text);
    }
  }

  private ensureOffscreens(): void {
    const d = this.data;
    if (!d) return;
    const st = store.get();
    const isLight = st.theme === 'light';
    const cvd = Boolean(st.colorblindSafe);
    const key = `${d.sim_a.id}|${d.sim_b.id}|${d.field}|${d.scale_mode}|${d.view}|${this.lockBounds}|${isLight}|${cvd}|${d.elapsed_ms}`;
    if (key === this.offscreenKey && this.offscreenA && this.offscreenB && this.offscreenDelta) {
      return;
    }
    this.offscreenKey = key;
    const stops = colormapForField(d.field as CompareFieldId, cvd);
    const sharedMin = finiteOr(d.shared_min, 0);
    const sharedMax = finiteOr(d.shared_max, sharedMin + 1);
    const loA = this.lockBounds ? sharedMin : finiteOr(d.a_min, sharedMin);
    const hiA = this.lockBounds ? sharedMax : finiteOr(d.a_max, sharedMax);
    const loB = this.lockBounds ? sharedMin : finiteOr(d.b_min, sharedMin);
    const hiB = this.lockBounds ? sharedMax : finiteOr(d.b_max, sharedMax);
    this.offscreenA = renderFloatMapToOffscreen(d.map_a, d.grid_size, loA, hiA, stops);
    this.offscreenB = renderFloatMapToOffscreen(d.map_b, d.grid_size, loB, hiB, stops);
    const divStops = isLight ? CMAP_DIVERGING : CMAP_DIVERGING_DARK;
    // Use symmetric positive range so Delta = 0 (null test) maps to neutral midpoint 0.5
    const resAbs = finitePositiveOr(d.residual_abs_max, 1.0);
    this.offscreenDelta = renderFloatMapToOffscreen(
      d.residual_map,
      d.grid_size,
      -resAbs,
      resAbs,
      divStops,
    );
  }

  private renderScorecard(): void {
    const d = this.data;
    // without a comparison the tiles are empty and hidden, so the plots below keep their place
    this.scorecardEl.style.visibility = d ? '' : 'hidden';
    const sc = d?.scorecard ?? ({} as Partial<MultiSimScorecard> as MultiSimScorecard);
    const simALabel = escapeMathHtml(d?.sim_a.suite ?? this.simA.suite ?? '');
    const simBLabel = escapeMathHtml(d?.sim_b.suite ?? this.simB.suite ?? '');

    const kpiHtml = [
      {
        label: 'Pearson <em>r</em>, SSIM',
        val: `${fmtFixed(sc.pearson_r, 3)}, ${fmtFixed(sc.ssim, 3)}`,
        sub: `KS <em>D</em> = ${fmtFixed(sc.ks_stat_field, 2)}`,
      },
      {
        label: 'RMSE, Med Δ',
        val: `${fmtFixed(sc.rmse_dex, 2)} dex`,
        sub: `Δ<sub>med</sub> = ${fmtSigned(sc.median_delta_dex, 2)} dex`,
      },
      {
        label: 'Phase EMD (<em>W</em><sub>1</sub>)',
        val: `${fmtFixed(sc.emd_phase_w1, 2)} dex`,
        sub: `<em>W</em><sub>1</sub>(${formatMathHtml('n_H')}) ${fmtFixed(sc.w1_log_nh, 2)}, <em>W</em><sub>1</sub>(<em>T</em>) ${fmtFixed(sc.w1_log_t, 2)}`,
      },
      {
        label: `${formatMathHtml('Δf_c(O VI)')} &lt; 0.5 ${formatMathHtml('R_200c')}`,
        val: `${fmtSigned(sc.delta_fc_ovi, 2)}`,
        sub: `${formatMathHtml('Δf_c(H I)')} ${fmtSigned(sc.delta_fc_hi, 2)}, Mg II ${fmtSigned(sc.delta_fc_mgii, 2)}`,
      },
      {
        label: 'Δlog <em>M</em><sub>CGM</sub>',
        val: `${fmtSigned(sc.delta_log_m_cgm_dex, 2)} dex`,
        sub: `A: ${fmtLogMass(sc.m_cgm_a_msun)}, B: ${fmtLogMass(sc.m_cgm_b_msun)}`,
      },
      {
        label: '<em>f</em><sub>cool</sub> (A vs B)',
        val: `${fmtPct(sc.f_cool_a)} vs ${fmtPct(sc.f_cool_b)}`,
        sub: `${simALabel} vs ${simBLabel}`,
      },
    ]
      .map(
        (k) => `
        <div class="ms-kpi">
          <div class="ms-kpi-label">${k.label}</div>
          <div class="ms-kpi-val mono">${k.val}</div>
          <div class="ms-kpi-sub">${k.sub}</div>
        </div>
      `,
      )
      .join('');

    this.scorecardEl.innerHTML = kpiHtml;
  }

  private updateHoverReadout(): void {
    const d = this.data;
    if (!d || !this.readoutEl) return;
    if (!this.hoverNorm) {
      const aM = fmtLogMass(d.sim_a.m200c_msun);
      const bM = fmtLogMass(d.sim_b.m200c_msun);
      const aR = fmtFixed(d.sim_a.r200c_kpc, 0);
      const bR = fmtFixed(d.sim_b.r200c_kpc, 0);
      this.readoutEl.innerHTML =
        `<span class="ms-dot-a" aria-hidden="true"></span> ${escapeMathHtml(d.sim_a.name ?? d.sim_a.id)} (${formatMathHtml(`log M_200c=${aM}`)}, ${aR} kpc)` +
        ` <span class="ms-readout-sep" aria-hidden="true"></span> ` +
        `<span class="ms-dot-b" aria-hidden="true"></span> ${escapeMathHtml(d.sim_b.name ?? d.sim_b.id)} (${formatMathHtml(`log M_200c=${bM}`)}, ${bR} kpc)`;
      return;
    }

    const gs = Math.max(1, Math.min(MAX_OFFSCREEN_GRID, Math.floor(finitePositiveOr(d.grid_size, 1))));
    const halfExtent = finitePositiveOr(d.half_extent, 1.0);
    const px = Math.min(gs - 1, Math.max(0, Math.floor(this.hoverNorm.nx * gs)));
    const py = Math.min(gs - 1, Math.max(0, Math.floor(this.hoverNorm.ny * gs)));
    const idx = py * gs + px;
    const u = -halfExtent + this.hoverNorm.nx * 2 * halfExtent;
    const v = halfExtent - this.hoverNorm.ny * 2 * halfExtent;
    const valA = d.map_a[idx] ?? Number.NaN;
    const valB = d.map_b[idx] ?? Number.NaN;
    const res = d.residual_map[idx] ?? Number.NaN;
    const unit = d.scale_mode === 'virial' ? 'R_200c' : 'kpc';
    this.readoutEl.innerHTML =
      `(${fmtFixed(u, 2)}, ${fmtFixed(v, 2)}) ${formatMathHtml(unit)} ` +
      `<span class="ms-readout-sep" aria-hidden="true"></span> ` +
      `<strong class="ms-txt-a">A:</strong> ${fmtFixed(valA, 2)} ` +
      `<span class="ms-readout-sep" aria-hidden="true"></span> ` +
      `<strong class="ms-txt-b">B:</strong> ${fmtFixed(valB, 2)} ` +
      `<span class="ms-readout-sep" aria-hidden="true"></span> ` +
      `<strong>${formatMathHtml('Δ(A−B)')}:</strong> ${fmtSigned(res, 2)} dex`;
  }

  private computeViewportBoxes(
    w: number,
    h: number,
  ): Array<{ x: number; y: number; size: number; kind: 'A' | 'B' | 'DELTA' | 'CURTAIN' | 'BLINK' }> {
    const padX = 14;
    const padTop = 26;
    const padBottom = 56;
    const availW = Math.max(120, w - padX * 2);
    const availH = Math.max(120, h - padTop - padBottom);

    if (this.displayMode === 'side_by_side') {
      // Three synchronized viewports: A | B | Delta(A - B)
      const gap = 12;
      const cellW = (availW - gap * 2) / 3;
      const size = Math.max(90, Math.floor(Math.min(cellW, availH)));
      const totalW = size * 3 + gap * 2;
      const x0 = Math.floor((w - totalW) * 0.5);
      const y0 = Math.floor(padTop + (availH - size) * 0.5);
      return [
        { x: x0, y: y0, size, kind: 'A' },
        { x: x0 + size + gap, y: y0, size, kind: 'B' },
        { x: x0 + (size + gap) * 2, y: y0, size, kind: 'DELTA' },
      ];
    }

    if (this.displayMode === 'split_curtain' || this.displayMode === 'blink') {
      // Large primary interactive panel + companion Delta panel
      const gap = 14;
      const cellW = (availW - gap) / 2;
      const size = Math.max(110, Math.floor(Math.min(cellW, availH)));
      const totalW = size * 2 + gap;
      const x0 = Math.floor((w - totalW) * 0.5);
      const y0 = Math.floor(padTop + (availH - size) * 0.5);
      return [
        { x: x0, y: y0, size, kind: this.displayMode === 'split_curtain' ? 'CURTAIN' : 'BLINK' },
        { x: x0 + size + gap, y: y0, size, kind: 'DELTA' },
      ];
    }

    // Residual mode: big centered signed Delta(A - B) map
    const size = Math.max(130, Math.floor(Math.min(availW, availH)));
    const x0 = Math.floor((w - size) * 0.5);
    const y0 = Math.floor(padTop + (availH - size) * 0.5);
    return [{ x: x0, y: y0, size, kind: 'DELTA' }];
  }

  private drawAllCanvases(): void {
    this.drawStage();
    this.drawRadialProfiles();
    this.drawBottomDiagnostic();
  }

  private drawStage(): void {
    const canvas = this.stageCanvasEl;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 40 || rect.height < 40) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.floor(rect.width);
    const h = Math.floor(rect.height);
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const isLight = store.get().theme === 'light';
    const cvd = Boolean(store.get().colorblindSafe);
    const bg = isLight ? '#f7f7f2' : '#0b0e14';
    const ink = isLight ? '#181c24' : '#e8ecf4';
    const muted = isLight ? '#555d6e' : '#94a0b8';
    const border = isLight ? 'rgba(20, 24, 34, 0.22)' : 'rgba(255, 255, 255, 0.16)';

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    const d = this.data;
    if (!d) {
      return;
    }

    this.ensureOffscreens();
    const boxes = this.computeViewportBoxes(w, h);
    if (boxes.length === 0) return;
    const gs = Math.max(1, Math.min(MAX_OFFSCREEN_GRID, Math.floor(finitePositiveOr(d.grid_size, 1))));
    const halfExtent = finitePositiveOr(d.half_extent, 1.0);
    const safeZoom = Math.max(1.0, Math.min(4.5, finitePositiveOr(this.zoom, 1.0)));
    const srcW = gs / safeZoom;
    const srcH = gs / safeZoom;
    const srcX = Math.max(0, Math.min(gs - srcW, (0.5 + this.panX) * gs - srcW * 0.5));
    const srcY = Math.max(0, Math.min(gs - srcH, (0.5 + this.panY) * gs - srcH * 0.5));

    const drawSinglePanel = (
      box: { x: number; y: number; size: number; kind: 'A' | 'B' | 'DELTA' | 'CURTAIN' | 'BLINK' },
    ) => {
      ctx.save();
      ctx.beginPath();
      ctx.rect(box.x, box.y, box.size, box.size);
      ctx.clip();
      ctx.imageSmoothingEnabled = true;

      if (box.kind === 'A' && this.offscreenA) {
        ctx.drawImage(this.offscreenA, srcX, srcY, srcW, srcH, box.x, box.y, box.size, box.size);
      } else if (box.kind === 'B' && this.offscreenB) {
        ctx.drawImage(this.offscreenB, srcX, srcY, srcW, srcH, box.x, box.y, box.size, box.size);
      } else if (box.kind === 'DELTA' && this.offscreenDelta) {
        ctx.drawImage(this.offscreenDelta, srcX, srcY, srcW, srcH, box.x, box.y, box.size, box.size);
      } else if (box.kind === 'BLINK') {
        const activeImg = this.blinkShowB ? this.offscreenB : this.offscreenA;
        if (activeImg) {
          ctx.drawImage(activeImg, srcX, srcY, srcW, srcH, box.x, box.y, box.size, box.size);
        }
      } else if (box.kind === 'CURTAIN' && this.offscreenA && this.offscreenB) {
        const splitX = box.x + box.size * this.curtainFrac;
        ctx.save();
        ctx.beginPath();
        ctx.rect(box.x, box.y, splitX - box.x, box.size);
        ctx.clip();
        ctx.drawImage(this.offscreenA, srcX, srcY, srcW, srcH, box.x, box.y, box.size, box.size);
        ctx.restore();

        ctx.save();
        ctx.beginPath();
        ctx.rect(splitX, box.y, box.x + box.size - splitX, box.size);
        ctx.clip();
        ctx.drawImage(this.offscreenB, srcX, srcY, srcW, srcH, box.x, box.y, box.size, box.size);
        ctx.restore();

        // Glowing golden swipe curtain line + handle
        ctx.strokeStyle = '#f5b841';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(splitX, box.y);
        ctx.lineTo(splitX, box.y + box.size);
        ctx.stroke();

        const cy = box.y + box.size * 0.5;
        ctx.fillStyle = '#f5b841';
        ctx.beginPath();
        ctx.arc(splitX, cy, 9, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#0e1116';
        ctx.font = `700 10px ${UI_SANS}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('⇄', splitX, cy + 0.5);
      }

      // Virial radius R_200c reference ring (r = 1.0 R_200c in virial mode, or R_200c_A/B in physical mode)
      const r200RingUnits =
        d.scale_mode === 'virial'
          ? 1.0
          : box.kind === 'B'
            ? finiteOr(d.sim_b.r200c_kpc, 0)
            : finiteOr(d.sim_a.r200c_kpc, 0);
      const ringRadiusFrac = r200RingUnits > 0 ? (r200RingUnits / (2 * halfExtent)) * safeZoom : 0;
      const cxNorm = 0.5 - this.panX * safeZoom;
      const cyNorm = 0.5 - this.panY * safeZoom;
      const cxPx = box.x + cxNorm * box.size;
      const cyPx = box.y + cyNorm * box.size;
      const rPx = ringRadiusFrac * box.size;
      if (Number.isFinite(rPx) && rPx > 12 && rPx < box.size * 1.4) {
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.arc(cxPx, cyPx, rPx, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // Synchronized crosshair
      if (this.hoverNorm) {
        const hx = box.x + (0.5 + (this.hoverNorm.nx - 0.5 - this.panX) * safeZoom) * box.size;
        const hy = box.y + (0.5 + (this.hoverNorm.ny - 0.5 - this.panY) * safeZoom) * box.size;
        if (hx >= box.x && hx <= box.x + box.size && hy >= box.y && hy <= box.y + box.size) {
          ctx.strokeStyle = 'rgba(250, 204, 21, 0.85)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(hx - 8, hy);
          ctx.lineTo(hx + 8, hy);
          ctx.moveTo(hx, hy - 8);
          ctx.lineTo(hx, hy + 8);
          ctx.stroke();
        }
      }

      // Corner badge inside viewport
      const pillText =
        box.kind === 'A'
          ? `A: ${d.sim_a.suite}`
          : box.kind === 'B'
            ? `B: ${d.sim_b.suite}`
            : box.kind === 'DELTA'
              ? 'Δ = log(A) − log(B)'
              : box.kind === 'CURTAIN'
                ? `A (${d.sim_a.suite}), B (${d.sim_b.suite})`
                : this.blinkShowB
                  ? `BLINK B: ${d.sim_b.suite}`
                  : `BLINK A: ${d.sim_a.suite}`;
      const badgeAccent =
        box.kind === 'A' || (box.kind === 'BLINK' && !this.blinkShowB)
          ? '#f59e0b'
          : box.kind === 'B' || (box.kind === 'BLINK' && this.blinkShowB)
            ? '#38bdf8'
            : '#e2e8f0';

      ctx.font = `600 10.5px ${UI_SANS}`;
      const tw = ctx.measureText(pillText).width + 12;
      ctx.fillStyle = 'rgba(10, 14, 22, 0.78)';
      ctx.fillRect(box.x + 6, box.y + 6, Math.min(box.size - 12, tw), 19);
      ctx.fillStyle = badgeAccent;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(pillText, box.x + 12, box.y + 15.5, box.size - 22);

      // Scalebar bottom-left
      const barUnits = d.scale_mode === 'virial' ? 0.5 : Math.round((halfExtent * 0.5) / 10) * 10 || 50;
      const barPx = Math.max(20, (barUnits / (2 * halfExtent)) * safeZoom * box.size);
      if (barPx < box.size * 0.55) {
        const bx = box.x + 10;
        const by = box.y + box.size - 12;
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.88)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(bx, by);
        ctx.lineTo(bx + barPx, by);
        ctx.stroke();
        const barLabel = d.scale_mode === 'virial' ? '0.5 R_200c' : `${barUnits} kpc`;
        drawMathText(ctx, barLabel, bx, by - 9, {
          size: 9.5,
          color: 'rgba(255, 255, 255, 0.92)',
          align: 'left',
        });
      }

      ctx.restore();

      // Panel border + title header above panel
      ctx.strokeStyle = border;
      ctx.lineWidth = 1;
      ctx.strokeRect(box.x + 0.5, box.y + 0.5, box.size - 1, box.size - 1);

      const headerTitle =
        box.kind === 'A'
          ? d.sim_a.name
          : box.kind === 'B'
            ? d.sim_b.name
            : box.kind === 'DELTA'
              ? 'Signed Residual Δ(A − B)'
              : box.kind === 'CURTAIN'
                ? 'Interactive Split-Curtain Swipe'
                : 'Locked-Scale Blink Comparator';
      ctx.fillStyle = ink;
      ctx.font = `600 11px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'alphabetic';
      ctx.fillText(headerTitle, box.x + box.size * 0.5, box.y - 7, box.size);
    };

    for (const box of boxes) {
      drawSinglePanel(box);
    }

    // Bottom dual colorbars (locked field scale + symmetric diverging residual scale)
    const cbY = boxes[0].y + boxes[0].size + 26;
    const cbH = 10;
    const drawColorbar = (
      x: number,
      width: number,
      stops: readonly RgbStop[],
      loTxt: string,
      midTxt: string,
      hiTxt: string,
      title: string,
    ) => {
      if (width < 60 || stops.length === 0) return;
      const grad = ctx.createLinearGradient(x, 0, x + width, 0);
      const denom = Math.max(1, stops.length - 1);
      stops.forEach((s, idx) => {
        grad.addColorStop(stops.length === 1 ? 0 : idx / denom, `rgb(${s[0]},${s[1]},${s[2]})`);
      });
      ctx.fillStyle = grad;
      ctx.fillRect(x, cbY, width, cbH);
      ctx.strokeStyle = border;
      ctx.lineWidth = 1;
      ctx.strokeRect(x + 0.5, cbY + 0.5, width - 1, cbH - 1);

      ctx.fillStyle = muted;
      ctx.font = `10px ${UI_MONO}`;
      ctx.textBaseline = 'top';
      ctx.textAlign = 'left';
      ctx.fillText(loTxt, x, cbY + cbH + 4);
      ctx.textAlign = 'center';
      ctx.fillText(midTxt, x + width * 0.5, cbY + cbH + 4);
      ctx.textAlign = 'right';
      ctx.fillText(hiTxt, x + width, cbY + cbH + 4);

      drawMathText(ctx, title, x + width * 0.5, cbY - 5, {
        size: 10,
        color: ink,
        align: 'center',
        baseline: 'bottom',
      });
    };

    const stopsField = colormapForField(d.field as CompareFieldId, cvd);
    const divStops = isLight ? CMAP_DIVERGING : CMAP_DIVERGING_DARK;
    const barGap = 24;
    const halfW = Math.min(250, Math.floor((w - 28 - barGap) * 0.48));
    const totalBarsW = halfW * 2 + barGap;
    const startX = Math.floor((w - totalBarsW) * 0.5);

    const sharedMin = finiteOr(d.shared_min, 0);
    const sharedMax = finiteOr(d.shared_max, sharedMin + 1);
    const resAbs = finitePositiveOr(d.residual_abs_max, 0);
    const resAbsLabel = fmtFixed(resAbs, 1);

    drawColorbar(
      startX,
      halfW,
      stopsField,
      fmtFixed(sharedMin, 1),
      fmtFixed(0.5 * (sharedMin + sharedMax), 1),
      fmtFixed(sharedMax, 1),
      `${d.field_label} ${this.lockBounds ? '(Locked)' : '(Auto)'}`,
    );
    drawColorbar(
      startX + halfW + barGap,
      halfW,
      divStops,
      `−${resAbsLabel} (B > A)`,
      '0.0',
      `+${resAbsLabel} (A > B)`,
      'Signed Residual Δ = log₁₀(A) − log₁₀(B) [dex]',
    );

    // Suite physics context footer when vertical headroom exists
    const footerY = cbY + cbH + 26;
    if (footerY + 24 < h) {
      ctx.font = `500 10px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillStyle = isLight ? '#92400e' : '#fbbf24';
      ctx.fillText(`A (${d.sim_a.suite}): ${d.sim_a.physics_summary}`, w * 0.5, footerY, w - 28);
      ctx.fillStyle = isLight ? '#0369a1' : '#38bdf8';
      ctx.fillText(`B (${d.sim_b.suite}): ${d.sim_b.physics_summary}`, w * 0.5, footerY + 14, w - 28);
    }
  }

  private drawRadialProfiles(): void {
    const canvas = this.radialCanvasEl;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 40 || rect.height < 40) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.floor(rect.width);
    const h = Math.floor(rect.height);
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const isLight = store.get().theme === 'light';
    const bg = isLight ? '#ffffff' : '#0f131b';
    const ink = isLight ? '#181c24' : '#e8ecf4';
    const muted = isLight ? '#555d6e' : '#8d99b0';
    const grid = isLight ? 'rgba(20, 24, 34, 0.10)' : 'rgba(255, 255, 255, 0.08)';
    const colA = isLight ? '#c26a00' : '#f59e0b';
    const colB = isLight ? '#0369a1' : '#38bdf8';

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    const d = this.data;
    if (!d || !Array.isArray(d.radial_profiles) || d.radial_profiles.length === 0) return;

    const pad = { l: 46, r: 14, t: 14, b: 34 };
    const pw = Math.max(40, w - pad.l - pad.r);
    const ph = Math.max(40, h - pad.t - pad.b);

    const bins = d.radial_profiles;
    const xs = bins.map((b) => Math.log10(Math.max(0.02, finitePositiveOr(b.r_over_r200, 0.02))));
    const xBounds = arrayFiniteMinMax(xs);
    if (!xBounds) return;
    let xMin = xBounds.min;
    let xMax = xBounds.max;
    if (xMax <= xMin) {
      xMin -= 0.1;
      xMax += 0.1;
    }

    const getSeries = (b: MatchedRadialBin): [number, number] => {
      switch (this.radialMetric) {
        case 'T':
          return [b.log_t_a, b.log_t_b];
        case 'K':
          return [b.log_k_a, b.log_k_b];
        case 'Z':
          return [b.log_z_a, b.log_z_b];
        default:
          return [b.log_ne_a, b.log_ne_b];
      }
    };

    const ya = bins.map((b) => getSeries(b)[0]);
    const yb = bins.map((b) => getSeries(b)[1]);
    const yBoundsA = arrayFiniteMinMax(ya);
    const yBoundsB = arrayFiniteMinMax(yb);
    if (!yBoundsA && !yBoundsB) return;
    let yMin = Math.min(yBoundsA ? yBoundsA.min : Infinity, yBoundsB ? yBoundsB.min : Infinity);
    let yMax = Math.max(yBoundsA ? yBoundsA.max : -Infinity, yBoundsB ? yBoundsB.max : -Infinity);
    const yPad = Math.max(0.25, (yMax - yMin) * 0.14);
    yMin -= yPad;
    yMax += yPad;

    const toX = (lx: number) => pad.l + ((lx - xMin) / Math.max(1e-6, xMax - xMin)) * pw;
    const toY = (vy: number) => pad.t + ph - ((vy - yMin) / Math.max(1e-6, yMax - yMin)) * ph;

    // Gridlines
    ctx.strokeStyle = grid;
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const yv = yMin + (i / 4) * (yMax - yMin);
      const py = toY(yv);
      ctx.beginPath();
      ctx.moveTo(pad.l, py);
      ctx.lineTo(pad.l + pw, py);
      ctx.stroke();
      ctx.fillStyle = muted;
      ctx.font = `9.5px ${UI_MONO}`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(fmtFixed(yv, 1), pad.l - 5, py);
    }

    const rTicks = [0.05, 0.1, 0.3, 0.5, 1.0];
    for (const rt of rTicks) {
      const lr = Math.log10(rt);
      if (lr < xMin - 0.05 || lr > xMax + 0.05) continue;
      const px = toX(lr);
      ctx.beginPath();
      ctx.moveTo(px, pad.t);
      ctx.lineTo(px, pad.t + ph);
      ctx.stroke();
      ctx.fillStyle = muted;
      ctx.font = `9.5px ${UI_MONO}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(rt >= 1 ? '1.0' : rt.toString(), px, pad.t + ph + 4);
    }

    // Shaded delta band between A and B (only across mutually finite bins)
    const pairedIndices: number[] = [];
    for (let i = 0; i < bins.length; i++) {
      if (Number.isFinite(xs[i]) && Number.isFinite(ya[i]) && Number.isFinite(yb[i])) {
        pairedIndices.push(i);
      }
    }
    if (pairedIndices.length >= 2) {
      ctx.save();
      ctx.beginPath();
      pairedIndices.forEach((idx, k) => {
        const px = toX(xs[idx]);
        const py = toY(ya[idx]);
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      for (let k = pairedIndices.length - 1; k >= 0; k--) {
        const idx = pairedIndices[k];
        ctx.lineTo(toX(xs[idx]), toY(yb[idx]));
      }
      ctx.closePath();
      ctx.fillStyle = isLight ? 'rgba(217, 119, 6, 0.14)' : 'rgba(245, 158, 11, 0.14)';
      ctx.fill();
      ctx.restore();
    }

    const strokeSeries = (vals: readonly number[], color: string, dash: number[]) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.2;
      ctx.setLineDash(dash);
      ctx.beginPath();
      let penDown = false;
      for (let i = 0; i < bins.length; i++) {
        if (!Number.isFinite(xs[i]) || !Number.isFinite(vals[i])) {
          penDown = false;
          continue;
        }
        const px = toX(xs[i]);
        const py = toY(vals[i]);
        if (!penDown) {
          ctx.moveTo(px, py);
          penDown = true;
        } else {
          ctx.lineTo(px, py);
        }
      }
      ctx.stroke();
    };

    // Curve A (solid amber) and Curve B (dashed cyan)
    strokeSeries(ya, colA, []);
    strokeSeries(yb, colB, [6, 4]);
    ctx.setLineDash([]);

    // Axes frame
    ctx.strokeStyle = isLight ? 'rgba(20, 24, 34, 0.24)' : 'rgba(255, 255, 255, 0.18)';
    ctx.lineWidth = 1;
    ctx.strokeRect(pad.l + 0.5, pad.t + 0.5, pw - 1, ph - 1);

    // Axis labels
    const yTitle =
      this.radialMetric === 'T'
        ? 'log₁₀(T / K)'
        : this.radialMetric === 'K'
          ? 'log₁₀(K / keV cm²)'
          : this.radialMetric === 'Z'
            ? 'log₁₀(Z / Z☉)'
            : 'log₁₀(nₑ / cm⁻³)';
    drawMathText(ctx, 'r / R_200c', pad.l + pw * 0.5, h - 3, {
      size: 10,
      color: ink,
      align: 'center',
      baseline: 'bottom',
    });

    ctx.save();
    ctx.translate(12, pad.t + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, yTitle, 0, 0, {
      size: 9.5,
      color: ink,
      align: 'center',
    });
    ctx.restore();

    // Compact legend top-right
    const legX = pad.l + pw - 8;
    const legY = pad.t + 10;
    ctx.font = `600 9.5px ${UI_SANS}`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = colA;
    ctx.fillText(`— A: ${d.sim_a.suite}`, legX, legY);
    ctx.fillStyle = colB;
    ctx.fillText(`-- B: ${d.sim_b.suite}`, legX, legY + 13);
  }

  private drawBottomDiagnostic(): void {
    if (this.bottomTab === 'phase') {
      this.drawPhaseSpaceDiff();
    } else {
      this.drawCoveringFractions();
    }
  }

  private drawPhaseSpaceDiff(): void {
    const canvas = this.bottomCanvasEl;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 40 || rect.height < 40) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.floor(rect.width);
    const h = Math.floor(rect.height);
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const isLight = store.get().theme === 'light';
    const bg = isLight ? '#ffffff' : '#0f131b';
    const ink = isLight ? '#181c24' : '#e8ecf4';
    const muted = isLight ? '#555d6e' : '#8d99b0';
    const border = isLight ? 'rgba(20, 24, 34, 0.24)' : 'rgba(255, 255, 255, 0.18)';

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    const d = this.data;
    if (!d || !d.phase_diff || !Array.isArray(d.phase_diff.phase_diff)) return;
    const pd = d.phase_diff;
    const nb =
      Number.isInteger(pd.n_bins) && pd.n_bins >= 1
        ? Math.min(MAX_PHASE_BINS, pd.n_bins)
        : 0;
    if (nb === 0) return;

    const logNhMin = finiteOr(pd.log_nh_min, -6);
    const logNhMax = finiteOr(pd.log_nh_max, logNhMin + 1);
    const logTMin = finiteOr(pd.log_t_min, 3.5);
    const logTMax = finiteOr(pd.log_t_max, logTMin + 1);
    const nhSpan = logNhMax > logNhMin ? logNhMax - logNhMin : 1;
    const tSpan = logTMax > logTMin ? logTMax - logTMin : 1;

    const pad = { l: 44, r: 14, t: 14, b: 34 };
    const pw = Math.max(40, w - pad.l - pad.r);
    const ph = Math.max(40, h - pad.t - pad.b);

    // Render phase difference heatmap (note: y=0 in canvas is top = high T!)
    const tmp = document.createElement('canvas');
    tmp.width = nb;
    tmp.height = nb;
    const tctx = tmp.getContext('2d');
    if (tctx) {
      const img = tctx.createImageData(nb, nb);
      const px = img.data;
      const divStops = isLight ? CMAP_DIVERGING : CMAP_DIVERGING_DARK;
      const diffAbsMax = finitePositiveOr(pd.phase_diff_abs_max, 0);
      const scale = Math.max(1e-5, diffAbsMax * 0.65);
      for (let by = 0; by < nb; by++) {
        const flippedY = nb - 1 - by;
        for (let bx = 0; bx < nb; bx++) {
          const rawVal = pd.phase_diff[by * nb + bx];
          const val = typeof rawVal === 'number' && Number.isFinite(rawVal) ? rawVal : 0;
          // Signed sqrt compression so faint CGM phase differences remain vivid
          const norm = Math.sign(val) * Math.sqrt(Math.min(1, Math.abs(val) / scale));
          const t = clampUnit(0.5 + 0.5 * norm);
          const [r, g, b] = sampleRgb(divStops, t);
          const o = (flippedY * nb + bx) * 4;
          px[o] = r;
          px[o + 1] = g;
          px[o + 2] = b;
          px[o + 3] = 255;
        }
      }
      tctx.putImageData(img, 0, 0);
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(tmp, pad.l, pad.t, pw, ph);
    }

    // Subtle cool/warm/hot temperature reference lines at log T = 4.5, 5.5
    const toY = (lt: number) =>
      pad.t + ph - ((lt - logTMin) / tSpan) * ph;
    const toX = (ln: number) =>
      pad.l + ((ln - logNhMin) / nhSpan) * pw;

    ctx.strokeStyle = isLight ? 'rgba(18, 22, 32, 0.30)' : 'rgba(255, 255, 255, 0.28)';
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    for (const lt of [4.5, 5.5, 6.5]) {
      const py = toY(lt);
      ctx.beginPath();
      ctx.moveTo(pad.l, py);
      ctx.lineTo(pad.l + pw, py);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    // Ticks
    ctx.fillStyle = muted;
    ctx.font = `9.5px ${UI_MONO}`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const lt of [4, 5, 6, 7, 8]) {
      ctx.fillText(lt.toFixed(0), pad.l - 5, toY(lt));
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const ln of [-6, -4, -2, 0]) {
      ctx.fillText(fmtFixed(ln, 0), toX(ln), pad.t + ph + 4);
    }

    ctx.strokeStyle = border;
    ctx.lineWidth = 1;
    ctx.strokeRect(pad.l + 0.5, pad.t + 0.5, pw - 1, ph - 1);

    drawMathText(ctx, 'log_10(n_H / cm^-3)', pad.l + pw * 0.5, h - 3, {
      size: 10,
      color: ink,
      align: 'center',
      baseline: 'bottom',
    });
    ctx.save();
    ctx.translate(12, pad.t + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'log_10(T / K)', 0, 0, {
      size: 9.5,
      color: ink,
      align: 'center',
    });
    ctx.restore();

    // Corner legend for blue/amber phase excess + EMD W_1
    ctx.fillStyle = isLight ? 'rgba(255,255,255,0.90)' : 'rgba(12,16,24,0.84)';
    ctx.fillRect(pad.l + 5, pad.t + 5, Math.min(pw - 10, 224), 17);
    ctx.font = `600 9.5px ${UI_SANS}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = isLight ? '#b45309' : '#fbbf24';
    ctx.fillText('Warm: A excess', pad.l + 10, pad.t + 13.5);
    ctx.fillStyle = isLight ? '#0369a1' : '#38bdf8';
    ctx.fillText('Blue: B excess', pad.l + 112, pad.t + 13.5);
    ctx.fillStyle = ink;
    ctx.textAlign = 'right';
    ctx.fillText(`W1 = ${fmtFixed(d.scorecard.emd_phase_w1, 2)}`, pad.l + pw - 7, pad.t + 13.5);
  }

  private drawCoveringFractions(): void {
    const canvas = this.bottomCanvasEl;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 40 || rect.height < 40) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.floor(rect.width);
    const h = Math.floor(rect.height);
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const isLight = store.get().theme === 'light';
    const bg = isLight ? '#ffffff' : '#0f131b';
    const ink = isLight ? '#181c24' : '#e8ecf4';
    const muted = isLight ? '#555d6e' : '#8d99b0';
    const grid = isLight ? 'rgba(20, 24, 34, 0.10)' : 'rgba(255, 255, 255, 0.08)';
    const colA = isLight ? '#c26a00' : '#f59e0b';
    const colB = isLight ? '#0369a1' : '#38bdf8';

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    const d = this.data;
    if (!d || !Array.isArray(d.covering_fractions) || d.covering_fractions.length === 0) return;

    const pad = { l: 40, r: 12, t: 18, b: 30 };
    const pw = Math.max(40, w - pad.l - pad.r);
    const ph = Math.max(40, h - pad.t - pad.b);

    // Gridlines 0.0..1.0
    ctx.strokeStyle = grid;
    ctx.lineWidth = 1;
    for (const v of [0, 0.25, 0.5, 0.75, 1.0]) {
      const py = pad.t + ph - v * ph;
      ctx.beginPath();
      ctx.moveTo(pad.l, py);
      ctx.lineTo(pad.l + pw, py);
      ctx.stroke();
      ctx.fillStyle = muted;
      ctx.font = `9.5px ${UI_MONO}`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(v.toFixed(2), pad.l - 5, py);
    }

    // Grouped bars for H I, Mg II, C IV, O VI (< 0.5 R_200c) + virial diamond markers
    const ions = d.covering_fractions;
    const grpW = pw / ions.length;
    const barW = Math.min(26, grpW * 0.28);

    ions.forEach((ion, idx) => {
      const cx = pad.l + (idx + 0.5) * grpW;
      const hA = Math.max(1, clampUnit(ion.fc_inner_a) * ph);
      const hB = Math.max(1, clampUnit(ion.fc_inner_b) * ph);

      ctx.fillStyle = colA;
      ctx.fillRect(cx - barW - 2, pad.t + ph - hA, barW, hA);

      ctx.fillStyle = colB;
      ctx.fillRect(cx + 2, pad.t + ph - hB, barW, hB);

      // Delta readout above pair
      ctx.fillStyle = ink;
      ctx.font = `600 9px ${UI_MONO}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.fillText(fmtSigned(ion.delta_fc_inner, 2), cx, pad.t + ph - Math.max(hA, hB) - 3);

      // Ion label below x-axis
      const label =
        ion.ion === 'HI'
          ? 'H I'
          : ion.ion === 'MgII'
            ? 'Mg II'
            : ion.ion === 'CIV'
              ? 'C IV'
              : 'O VI';
      drawMathText(ctx, label, cx, pad.t + ph + 14, {
        size: 10,
        color: ink,
        align: 'center',
      });
    });

    ctx.strokeStyle = isLight ? 'rgba(20, 24, 34, 0.24)' : 'rgba(255, 255, 255, 0.18)';
    ctx.strokeRect(pad.l + 0.5, pad.t + 0.5, pw - 1, ph - 1);

    drawMathText(ctx, 'f_c (< 0.5 R_200c)   A: Amber ,  B: Cyan', pad.l + pw * 0.5, pad.t - 5, {
      size: 9.5,
      color: muted,
      align: 'center',
    });
  }

  private exportCsv(): void {
    if (this.disposed || !this.data) return;
    if (typeof this.data.csv_summary !== 'string' || this.data.csv_summary.length === 0) {
      this.opts.onNotify?.('CSV export unavailable', 'No CSV summary returned for this comparison');
      return;
    }
    uisfx.play('click');
    const blob = new Blob([this.data.csv_summary], { type: 'text/csv;charset=utf-8' });
    triggerBlobDownload(blob, `halosight_compare_${this.data.sim_a.id}_vs_${this.data.sim_b.id}.csv`);
    this.opts.onNotify?.('Exported Multi-Sim CSV', `${this.data.sim_a.suite} vs ${this.data.sim_b.suite}`);
  }

  private async copyLatex(): Promise<void> {
    if (this.disposed || !this.data) return;
    if (typeof this.data.apj_latex !== 'string' || this.data.apj_latex.length === 0) {
      this.opts.onNotify?.('LaTeX export unavailable', 'No LaTeX table returned for this comparison');
      return;
    }
    uisfx.play('click');
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function') {
        await navigator.clipboard.writeText(this.data.apj_latex);
        this.opts.onNotify?.('Copied ApJ LaTeX Table', 'Deluxetable discrepancy scorecard ready to paste');
        return;
      }
      throw new Error('Clipboard unavailable');
    } catch {
      const blob = new Blob([this.data.apj_latex], { type: 'text/plain;charset=utf-8' });
      triggerBlobDownload(blob, `halosight_compare_${this.data.sim_a.id}_vs_${this.data.sim_b.id}.tex`);
      this.opts.onNotify?.('Downloaded ApJ LaTeX Table', 'Saved .tex scorecard');
    }
  }

  private exportPng(): void {
    if (this.disposed || !this.stageCanvasEl || !this.data) return;
    uisfx.play('click');
    const src = this.stageCanvasEl;
    const scale = 2;
    const baseW = Math.max(820, src.clientWidth || Math.round(src.width) || 820);
    const baseH = Math.max(500, src.clientHeight || Math.round(src.height) || 500);
    const off = document.createElement('canvas');
    off.width = Math.round(baseW * scale);
    off.height = Math.round(baseH * scale);
    const octx = off.getContext('2d');
    if (octx && src.width > 0 && src.height > 0) {
      octx.setTransform(scale, 0, 0, scale, 0, 0);
      const isLight = store.get().theme === 'light';
      octx.fillStyle = isLight ? '#ffffff' : '#090b10';
      octx.fillRect(0, 0, baseW, baseH);
      const ratio = Math.min(baseW / src.width, baseH / src.height);
      if (Number.isFinite(ratio) && ratio > 0) {
        const dw = src.width * ratio;
        const dh = src.height * ratio;
        octx.imageSmoothingEnabled = true;
        octx.drawImage(src, (baseW - dw) * 0.5, (baseH - dh) * 0.5, dw, dh);
      }
    }
    let url = '';
    try {
      url = off.toDataURL('image/png');
    } catch {
      this.opts.onNotify?.('PNG export unavailable', 'Unable to encode canvas image');
      return;
    }
    if (!url || typeof document === 'undefined' || !document.body) return;
    const safeFilename = sanitizeExportFilename(
      `halosight_compare_${this.data.sim_a.id}_vs_${this.data.sim_b.id}_${this.data.field}_2x.png`,
      'halosight_compare_2x.png',
    );
    const a = document.createElement('a');
    try {
      a.href = url;
      a.download = safeFilename;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
    } finally {
      a.remove();
    }
    this.opts.onNotify?.('Exported 2x HiDPI Comparison PNG', `${this.data.field_label} synchronized viewports`);
  }
}
