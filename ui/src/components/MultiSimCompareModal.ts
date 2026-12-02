import { triggerBlobDownload } from '../lib/exportUtils';
import { API_BASE } from '../api/client';
import { CATALOG_OBJECTS, ensureFullCatalogLoaded, isFullCatalogLoaded } from '../data/catalog';
import { store } from '../state/store';
import type { CosmicObject } from '../types';
import { drawMathText, escapeMathHtml, formatMathHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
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

const MASS_MATCHED_PRESETS: readonly ComparePresetSpec[] = [
  {
    id: 'mw_tng50_fire2',
    label: 'MW-Mass: TNG50-1 488530 vs FIRE-2 m12i',
    simA: {
      id: 'cgm-488530',
      name: 'TNG50-1 Subhalo 488530',
      suite: 'TNG50-1',
      scale: 'CGM',
      m200c_msun: 1.595e12,
      mstar_msun: 1.114e11,
      r200c_kpc: 246.4,
      sfr_msun_yr: 7.08,
      redshift: 0.0,
    },
    simB: {
      id: 'cgm-m12i',
      name: 'FIRE-2 Halo m12i',
      suite: 'FIRE-2',
      scale: 'CGM',
      m200c_msun: 7.83e11,
      mstar_msun: 7.085e10,
      r200c_kpc: 189.8,
      sfr_msun_yr: 9.24,
      redshift: 0.0,
    },
    defaultField: 'nH',
    defaultScaleMode: 'virial',
    defaultView: 'face_on',
  },
  {
    id: 'agn_tng100_simba100',
    label: 'AGN Feedback: TNG100-1 vs SIMBA-100',
    simA: {
      id: 'cgm-tng100_sub363736',
      name: 'TNG100-1 Subhalo 363736',
      suite: 'TNG100-1',
      scale: 'CGM',
      m200c_msun: 5.75e12,
      mstar_msun: 8.74e10,
      r200c_kpc: 377.7,
      sfr_msun_yr: 0.15,
      redshift: 0.0,
    },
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
    id: 'mw_tng50_eagle',
    label: 'MW Halo: TNG50-1 488530 vs EAGLE MW56',
    simA: {
      id: 'cgm-488530',
      name: 'TNG50-1 Subhalo 488530',
      suite: 'TNG50-1',
      scale: 'CGM',
      m200c_msun: 1.595e12,
      mstar_msun: 1.114e11,
      r200c_kpc: 246.4,
      sfr_msun_yr: 7.08,
      redshift: 0.0,
    },
    simB: {
      id: 'cgm-camels_eagle_mw56',
      name: 'CAMELS-Swift-EAGLE MW56',
      suite: 'CAMELS-Swift-EAGLE',
      scale: 'CGM',
      m200c_msun: 1.569e12,
      mstar_msun: 3.321e10,
      r200c_kpc: 246.5,
      sfr_msun_yr: 1.49,
      redshift: 0.0,
    },
    defaultField: 'OVI',
    defaultScaleMode: 'virial',
    defaultView: 'face_on',
  },
  {
    id: 'cluster_cc_vs_ncc',
    label: 'Cluster: Cool-Core vs Non-Cool-Core',
    simA: {
      id: 'icm-tngc_h252455',
      name: 'TNG-Cluster FoF 252455 (CC)',
      suite: 'TNG-Cluster',
      scale: 'ICM',
      m200c_msun: 2.523e15,
      mstar_msun: 1.133e13,
      r200c_kpc: 2870.5,
      sfr_msun_yr: 12.4,
      redshift: 0.0,
      cool_core: true,
    },
    simB: {
      id: 'icm-tngc_h692426',
      name: 'TNG-Cluster FoF 692426 (NCC)',
      suite: 'TNG-Cluster',
      scale: 'ICM',
      m200c_msun: 2.297e15,
      mstar_msun: 1.187e13,
      r200c_kpc: 2782.2,
      sfr_msun_yr: 0.08,
      redshift: 0.0,
      cool_core: false,
    },
    defaultField: 'K',
    defaultScaleMode: 'virial',
    defaultView: 'face_on',
  },
  {
    id: 'self_check_zero',
    label: 'Null Test: TNG50-1 vs TNG50-1 (Delta = 0)',
    simA: {
      id: 'cgm-488530',
      name: 'TNG50-1 Subhalo 488530',
      suite: 'TNG50-1',
      scale: 'CGM',
      m200c_msun: 1.595e12,
      mstar_msun: 1.114e11,
      r200c_kpc: 246.4,
      sfr_msun_yr: 7.08,
      redshift: 0.0,
    },
    simB: {
      id: 'cgm-488530',
      name: 'TNG50-1 Subhalo 488530',
      suite: 'TNG50-1',
      scale: 'CGM',
      m200c_msun: 1.595e12,
      mstar_msun: 1.114e11,
      r200c_kpc: 246.4,
      sfr_msun_yr: 7.08,
      redshift: 0.0,
    },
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

const UI_SANS =
  "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', 'Helvetica Neue', system-ui, sans-serif";
const UI_MONO = "ui-monospace, 'SF Mono', Menlo, Consolas, monospace";

type RgbStop = readonly [number, number, number];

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

function sampleRgb(stops: readonly RgbStop[], tRaw: number): [number, number, number] {
  const t = Math.max(0, Math.min(1, Number.isFinite(tRaw) ? tRaw : 0));
  const scaled = t * (stops.length - 1);
  const idx = Math.min(stops.length - 2, Math.floor(scaled));
  const frac = scaled - idx;
  const a = stops[idx];
  const b = stops[idx + 1];
  return [
    Math.round(a[0] + (b[0] - a[0]) * frac),
    Math.round(a[1] + (b[1] - a[1]) * frac),
    Math.round(a[2] + (b[2] - a[2]) * frac),
  ];
}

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

function buildCuratedPickerObjects(): SimTargetPayload[] {
  const seen = new Set<string>();
  const list: SimTargetPayload[] = [];

  const pushSpec = (s: SimTargetPayload) => {
    if (seen.has(s.id)) return;
    seen.add(s.id);
    list.push(s);
  };

  // Active local snapshot option
  pushSpec({
    id: 'active',
    name: 'Active Local Snapshot (Loaded)',
    suite: 'Local Snapshot',
    scale: 'CGM',
    use_active_snapshot: true,
  });

  // Featured preset objects first
  for (const preset of MASS_MATCHED_PRESETS) {
    pushSpec(preset.simA);
    pushSpec(preset.simB);
  }

  // Representative cross-suite objects from the 901-object catalog (guaranteed diverse suites)
  const suiteQuota: Record<string, number> = {};
  for (const obj of CATALOG_OBJECTS) {
    const suite = obj.suite || 'Other';
    const count = suiteQuota[suite] ?? 0;
    const cap =
      suite === 'TNG50-1' || suite === 'FIRE-2' || suite === 'SIMBA-100' || suite === 'TNG-Cluster'
        ? 10
        : 4;
    if (count >= cap) continue;
    suiteQuota[suite] = count + 1;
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

function fmtSigned(val: number, digits = 2): string {
  if (!Number.isFinite(val)) return 'N/A';
  if (Math.abs(val) < 0.5 * Math.pow(10, -digits)) {
    return (0).toFixed(digits);
  }
  return val > 0 ? `+${val.toFixed(digits)}` : `−${Math.abs(val).toFixed(digits)}`;
}

function fmtFixed(val: number, digits = 2): string {
  if (!Number.isFinite(val)) return 'N/A';
  return val < 0 ? `−${Math.abs(val).toFixed(digits)}` : val.toFixed(digits);
}

function fmtLogMass(msun: number): string {
  if (!Number.isFinite(msun) || msun <= 0) return 'N/A';
  return Math.log10(msun).toFixed(2);
}

function renderFloatMapToOffscreen(
  data: number[],
  size: number,
  lo: number,
  hi: number,
  stops: readonly RgbStop[],
): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (!ctx) return c;
  const img = ctx.createImageData(size, size);
  const px = img.data;
  const span = Math.max(1e-6, hi - lo);
  for (let i = 0; i < size * size; i++) {
    const v = data[i] ?? lo;
    const t = Math.max(0, Math.min(1, (v - lo) / span));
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

export class MultiSimCompareModal {
  private _focusTrap: ModalFocusTrap | null = null;
  readonly el: HTMLElement;
  private readonly opts: MultiSimCompareModalOptions;

  private openState = false;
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
  private scorecardEl!: HTMLElement;
  private radialCanvasEl!: HTMLCanvasElement;
  private bottomCanvasEl!: HTMLCanvasElement;
  private bottomTitleEl!: HTMLElement;
  private blinkControlsEl!: HTMLElement;
  private zoomReadoutEl!: HTMLElement;

  private ro: ResizeObserver | null = null;
  private unsubStore: (() => void) | null = null;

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
        `<option value="${p.id}"${p.id === this.selectedPresetId ? ' selected' : ''}>${escapeMathHtml(p.label)}</option>`,
    ).join('');

    const fieldOptionsHtml = FIELD_OPTIONS.map(
      (f) => `<option value="${f.id}"${f.id === this.field ? ' selected' : ''}>${escapeMathHtml(f.label)}</option>`,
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
            <span class="ms-header-icon">${iconSvg('compare', 15)}</span>
            <h2 id="cgs-multisim-title" class="ms-title">Multi-Sim Comparison Studio</h2>
            <span class="ms-status mono" data-slot="ms-status">Ready</span>
          </div>

          <div class="ms-header-controls">
            <select class="ms-select ms-preset-select" data-slot="ms-preset" aria-label="Mass-matched comparison preset">
              ${presetOptionsHtml}
            </select>

            <select class="ms-select ms-field-select" data-slot="ms-field" aria-label="Synchronized physical field">
              ${fieldOptionsHtml}
            </select>

            <div class="ms-seg" role="group" aria-label="Spatial alignment scale">
              <button type="button" class="ms-seg-btn active" data-scale-mode="virial">${formatMathHtml('r/R_200c')}</button>
              <button type="button" class="ms-seg-btn" data-scale-mode="physical">kpc</button>
            </div>

            <div class="ms-seg" role="group" aria-label="Synchronized projection view">
              <button type="button" class="ms-seg-btn active" data-view-mode="face_on">Face-on</button>
              <button type="button" class="ms-seg-btn" data-view-mode="edge_on">Edge-on</button>
              <button type="button" class="ms-seg-btn" data-view-mode="iso">Iso</button>
            </div>

            <button type="button" class="ms-action-btn" data-action="export-csv" title="Download Comparison CSV">CSV</button>
            <button type="button" class="ms-action-btn" data-action="copy-latex" title="Copy ApJ Deluxetable LaTeX">LaTeX</button>
            <button type="button" class="ms-action-btn" data-action="export-png" title="Export Comparison Studio PNG">PNG</button>
            <button type="button" class="ms-close-btn" data-action="close" aria-label="Close Multi-Sim Comparison Studio" title="Close (Esc)">
              ${iconSvg('close', 14)}
            </button>
          </div>
        </div>

        <div class="ms-subbar">
          <div class="ms-picker-group">
            <span class="ms-sim-badge ms-badge-a">A</span>
            <select class="ms-select ms-sim-select" data-slot="ms-sim-a" aria-label="Simulation A target">
              ${this.buildObjectOptionsHtml(this.simA.id)}
            </select>
            <button type="button" class="ms-swap-btn" data-action="swap-sims" title="Swap Simulation A and B" aria-label="Swap A and B">⇄</button>
            <span class="ms-sim-badge ms-badge-b">B</span>
            <select class="ms-select ms-sim-select" data-slot="ms-sim-b" aria-label="Simulation B target">
              ${this.buildObjectOptionsHtml(this.simB.id)}
            </select>
          </div>

          <div class="ms-mode-group">
            <div class="ms-seg" role="group" aria-label="Viewport comparison mode">
              <button type="button" class="ms-seg-btn active" data-display-mode="side_by_side">A | B | ${formatMathHtml('Δ')}</button>
              <button type="button" class="ms-seg-btn" data-display-mode="split_curtain">Swipe</button>
              <button type="button" class="ms-seg-btn" data-display-mode="blink">Blink</button>
              <button type="button" class="ms-seg-btn" data-display-mode="residual">${formatMathHtml('Δ(A−B)')}</button>
            </div>

            <div class="ms-blink-controls" data-slot="ms-blink-controls" style="display:none;">
              <button type="button" class="ms-chip-btn active" data-action="blink-toggle">Pause</button>
              <button type="button" class="ms-chip-btn" data-action="blink-flip">Flip A/B</button>
            </div>

            <button type="button" class="ms-chip-btn active" data-action="toggle-lock-cam" title="Synchronize zoom and pan across both viewports">Lock Cam</button>
            <button type="button" class="ms-chip-btn active" data-action="toggle-lock-bounds" title="Lock identical colormap limits across A and B">Lock Scale</button>
            <button type="button" class="ms-chip-btn mono" data-action="reset-zoom" data-slot="ms-zoom-readout" title="Reset synchronized zoom and pan">1.0x</button>
          </div>
        </div>

        <div class="ms-body">
          <div class="ms-stage-col">
            <div class="ms-canvas-card">
              <canvas class="ms-stage-canvas" data-slot="ms-stage-canvas"></canvas>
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
                  <button type="button" class="ms-seg-btn active" data-radial-metric="ne">${formatMathHtml('n_e')}</button>
                  <button type="button" class="ms-seg-btn" data-radial-metric="T">${formatMathHtml('T')}</button>
                  <button type="button" class="ms-seg-btn" data-radial-metric="K">${formatMathHtml('K')}</button>
                  <button type="button" class="ms-seg-btn" data-radial-metric="Z">${formatMathHtml('Z')}</button>
                </div>
              </div>
              <div class="ms-diag-canvas-wrap">
                <canvas class="ms-diag-canvas" data-slot="ms-radial-canvas"></canvas>
              </div>
            </div>

            <div class="ms-diag-card">
              <div class="ms-diag-head">
                <span class="ms-diag-title" data-slot="ms-bottom-title">${formatMathHtml('n_H–T Phase-Space Δ (A − B)')}</span>
                <div class="ms-seg" role="group" aria-label="Secondary discrepancy view">
                  <button type="button" class="ms-seg-btn active" data-bottom-tab="phase">${formatMathHtml('n_H–T Δ')}</button>
                  <button type="button" class="ms-seg-btn" data-bottom-tab="covering">${formatMathHtml('f_c(b)')}</button>
                </div>
              </div>
              <div class="ms-diag-canvas-wrap">
                <canvas class="ms-diag-canvas" data-slot="ms-bottom-canvas"></canvas>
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
    this.scorecardEl = this.el.querySelector('[data-slot="ms-scorecard"]')!;
    this.radialCanvasEl = this.el.querySelector('[data-slot="ms-radial-canvas"]')!;
    this.bottomCanvasEl = this.el.querySelector('[data-slot="ms-bottom-canvas"]')!;
    this.bottomTitleEl = this.el.querySelector('[data-slot="ms-bottom-title"]')!;
    this.blinkControlsEl = this.el.querySelector('[data-slot="ms-blink-controls"]')!;
    this.zoomReadoutEl = this.el.querySelector('[data-slot="ms-zoom-readout"]')!;
  }

  private bindEvents(): void {
    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) {
        this.close();
      }
    });

    this.el.querySelector('[data-action="close"]')?.addEventListener('click', () => this.close());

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
    });

    this.fieldSelectEl.addEventListener('change', () => {
      uisfx.play('select');
      this.field = this.fieldSelectEl.value as CompareFieldId;
      void this.fetchComparison();
    });

    this.simASelectEl.addEventListener('change', () => {
      const found = this.pickerObjects.find((o) => o.id === this.simASelectEl.value);
      if (!found) return;
      uisfx.play('select');
      this.simA = { ...found };
      void this.fetchComparison();
    });

    this.simBSelectEl.addEventListener('change', () => {
      const found = this.pickerObjects.find((o) => o.id === this.simBSelectEl.value);
      if (!found) return;
      uisfx.play('select');
      this.simB = { ...found };
      void this.fetchComparison();
    });

    this.el.querySelector('[data-action="swap-sims"]')?.addEventListener('click', () => {
      uisfx.play('click');
      const tmp = this.simA;
      this.simA = this.simB;
      this.simB = tmp;
      this.simASelectEl.value = this.simA.id;
      this.simBSelectEl.value = this.simB.id;
      void this.fetchComparison();
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-scale-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.scaleMode as CompareScaleModeId;
        if (this.scaleMode === mode) return;
        uisfx.play('select');
        this.scaleMode = mode;
        this.syncControlSelections();
        void this.fetchComparison();
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-view-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const v = btn.dataset.viewMode as CompareViewId;
        if (this.view === v) return;
        uisfx.play('select');
        this.view = v;
        this.syncControlSelections();
        void this.fetchComparison();
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-display-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const m = btn.dataset.displayMode as ViewportDisplayMode;
        if (this.displayMode === m) return;
        uisfx.play('select');
        this.displayMode = m;
        this.syncControlSelections();
        this.syncBlinkTimer();
        this.drawStage();
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-radial-metric]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const r = btn.dataset.radialMetric as RadialMetricId;
        if (this.radialMetric === r) return;
        uisfx.play('select');
        this.radialMetric = r;
        this.syncControlSelections();
        this.drawRadialProfiles();
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-bottom-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const t = btn.dataset.bottomTab as BottomDiagTabId;
        if (this.bottomTab === t) return;
        uisfx.play('select');
        this.bottomTab = t;
        this.syncControlSelections();
        this.drawBottomDiagnostic();
      });
    });

    this.el.querySelector('[data-action="toggle-lock-cam"]')?.addEventListener('click', (e) => {
      uisfx.play('click');
      this.lockCamera = !this.lockCamera;
      (e.currentTarget as HTMLElement).classList.toggle('active', this.lockCamera);
    });

    this.el.querySelector('[data-action="toggle-lock-bounds"]')?.addEventListener('click', (e) => {
      uisfx.play('click');
      this.lockBounds = !this.lockBounds;
      (e.currentTarget as HTMLElement).classList.toggle('active', this.lockBounds);
      this.offscreenKey = '';
      this.drawStage();
    });

    this.el.querySelector('[data-action="reset-zoom"]')?.addEventListener('click', () => {
      uisfx.play('click');
      this.zoom = 1.0;
      this.panX = 0.0;
      this.panY = 0.0;
      this.curtainFrac = 0.5;
      this.zoomReadoutEl.textContent = '1.0x';
      this.drawStage();
    });

    this.el.querySelector('[data-action="blink-toggle"]')?.addEventListener('click', (e) => {
      uisfx.play('click');
      this.blinkPlaying = !this.blinkPlaying;
      const btn = e.currentTarget as HTMLButtonElement;
      btn.textContent = this.blinkPlaying ? 'Pause' : 'Play';
      btn.classList.toggle('active', this.blinkPlaying);
      this.syncBlinkTimer();
    });

    this.el.querySelector('[data-action="blink-flip"]')?.addEventListener('click', () => {
      uisfx.play('click');
      this.blinkShowB = !this.blinkShowB;
      this.drawStage();
    });

    this.el.querySelector('[data-action="export-csv"]')?.addEventListener('click', () => this.exportCsv());
    this.el.querySelector('[data-action="copy-latex"]')?.addEventListener('click', () => void this.copyLatex());
    this.el.querySelector('[data-action="export-png"]')?.addEventListener('click', () => this.exportPng());

    // Synchronized interactive zoom/pan/curtain/hover on the stage canvas
    this.stageCanvasEl.addEventListener('wheel', (e) => {
      if (!this.data) return;
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      this.zoom = Math.max(1.0, Math.min(4.5, this.zoom * factor));
      if (this.zoom <= 1.01) {
        this.zoom = 1.0;
        this.panX = 0;
        this.panY = 0;
      } else {
        const maxPan = 0.5 * (1 - 1 / this.zoom);
        this.panX = Math.max(-maxPan, Math.min(maxPan, this.panX));
        this.panY = Math.max(-maxPan, Math.min(maxPan, this.panY));
      }
      this.zoomReadoutEl.textContent = `${this.zoom.toFixed(1)}x`;
      this.drawStage();
    }, { passive: false });

    this.stageCanvasEl.addEventListener('pointerdown', (e) => {
      if (!this.data) return;
      const rect = this.stageCanvasEl.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const boxes = this.computeViewportBoxes(rect.width, rect.height);
      if (this.displayMode === 'split_curtain' && boxes.length >= 1) {
        const mainBox = boxes[0];
        const curtainX = mainBox.x + mainBox.size * this.curtainFrac;
        if (Math.abs(mx - curtainX) <= 18 && my >= mainBox.y && my <= mainBox.y + mainBox.size) {
          this.draggingCurtain = true;
          this.stageCanvasEl.setPointerCapture(e.pointerId);
          return;
        }
      }
      this.draggingViewport = true;
      this.dragStart = { x: mx, y: my, panX: this.panX, panY: this.panY };
      this.stageCanvasEl.setPointerCapture(e.pointerId);
    });

    this.stageCanvasEl.addEventListener('pointermove', (e) => {
      if (!this.data) return;
      const rect = this.stageCanvasEl.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const boxes = this.computeViewportBoxes(rect.width, rect.height);

      if (this.draggingCurtain && boxes.length >= 1) {
        const b = boxes[0];
        this.curtainFrac = Math.max(0.05, Math.min(0.95, (mx - b.x) / b.size));
        this.drawStage();
        return;
      }

      if (this.draggingViewport && boxes.length >= 1) {
        const refSize = boxes[0].size;
        if (this.zoom > 1.01) {
          const dxNorm = (mx - this.dragStart.x) / (refSize * this.zoom);
          const dyNorm = (my - this.dragStart.y) / (refSize * this.zoom);
          const maxPan = 0.5 * (1 - 1 / this.zoom);
          this.panX = Math.max(-maxPan, Math.min(maxPan, this.dragStart.panX - dxNorm));
          this.panY = Math.max(-maxPan, Math.min(maxPan, this.dragStart.panY - dyNorm));
          this.drawStage();
        }
        return;
      }

      // Synchronized crosshair hover across any panel
      let hit: { nx: number; ny: number } | null = null;
      for (const box of boxes) {
        if (mx >= box.x && mx <= box.x + box.size && my >= box.y && my <= box.y + box.size) {
          const uBox = (mx - box.x) / box.size;
          const vBox = (my - box.y) / box.size;
          const nx = 0.5 + this.panX + (uBox - 0.5) / this.zoom;
          const ny = 0.5 + this.panY + (vBox - 0.5) / this.zoom;
          if (nx >= 0 && nx <= 1 && ny >= 0 && ny <= 1) {
            hit = { nx, ny };
          }
          break;
        }
      }
      this.hoverNorm = hit;
      this.updateHoverReadout();
      this.drawStage();
    });

    const endDrag = () => {
      this.draggingViewport = false;
      this.draggingCurtain = false;
    };
    this.stageCanvasEl.addEventListener('pointerup', endDrag);
    this.stageCanvasEl.addEventListener('pointercancel', endDrag);
    this.stageCanvasEl.addEventListener('pointerleave', () => {
      this.hoverNorm = null;
      this.updateHoverReadout();
      this.drawStage();
    });
  }

  private syncControlSelections(): void {
    this.presetSelectEl.value = this.selectedPresetId;
    this.fieldSelectEl.value = this.field;
    this.simASelectEl.value = this.simA.id;
    this.simBSelectEl.value = this.simB.id;

    this.el.querySelectorAll<HTMLButtonElement>('[data-scale-mode]').forEach((b) => {
      b.classList.toggle('active', b.dataset.scaleMode === this.scaleMode);
    });
    this.el.querySelectorAll<HTMLButtonElement>('[data-view-mode]').forEach((b) => {
      b.classList.toggle('active', b.dataset.viewMode === this.view);
    });
    this.el.querySelectorAll<HTMLButtonElement>('[data-display-mode]').forEach((b) => {
      b.classList.toggle('active', b.dataset.displayMode === this.displayMode);
    });
    this.el.querySelectorAll<HTMLButtonElement>('[data-radial-metric]').forEach((b) => {
      b.classList.toggle('active', b.dataset.radialMetric === this.radialMetric);
    });
    this.el.querySelectorAll<HTMLButtonElement>('[data-bottom-tab]').forEach((b) => {
      b.classList.toggle('active', b.dataset.bottomTab === this.bottomTab);
    });

    this.blinkControlsEl.style.display = this.displayMode === 'blink' ? 'inline-flex' : 'none';
    this.bottomTitleEl.innerHTML =
      this.bottomTab === 'phase'
        ? formatMathHtml('n_H–T Phase-Space Δ (A − B)')
        : formatMathHtml('Ion Covering Fraction f_c(b/R_200c)');
  }

  private syncBlinkTimer(): void {
    if (this.blinkTimer !== null) {
      window.clearInterval(this.blinkTimer);
      this.blinkTimer = null;
    }
    if (this.openState && this.displayMode === 'blink' && this.blinkPlaying) {
      this.blinkTimer = window.setInterval(() => {
        this.blinkShowB = !this.blinkShowB;
        this.drawStage();
      }, 900);
    }
  }

  isOpen(): boolean {
    return this.openState;
  }

  open(initialPresetId?: string): void {
    (this._focusTrap ??= new ModalFocusTrap(this.el)).activate();
    if (initialPresetId) {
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
    this.openState = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    uisfx.play('popover-open');
    if (!isFullCatalogLoaded()) {
      void ensureFullCatalogLoaded().then(() => {
        if (this.openState) {
          this.syncControlSelections();
          this.drawAllCanvases();
        }
      });
    }
    this.syncControlSelections();
    this.syncBlinkTimer();

    if (!this.ro && typeof ResizeObserver !== 'undefined') {
      this.ro = new ResizeObserver(() => {
        if (this.openState) this.drawAllCanvases();
      });
      this.ro.observe(this.el);
    }

    if (!this.data) {
      void this.fetchComparison();
    } else {
      requestAnimationFrame(() => this.drawAllCanvases());
    }
    requestAnimationFrame(() => {
      this.el.querySelector<HTMLElement>('[data-multisim-compare-dialog]')?.focus();
    });
  }

  close(opts?: { silent?: boolean }): void {
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!this.openState) return;
    this.openState = false;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    if (this.blinkTimer !== null) {
      window.clearInterval(this.blinkTimer);
      this.blinkTimer = null;
    }
    if (!opts?.silent) {
      uisfx.play('popover-close');
    }
    this.opts.onClose?.();
  }

  destroy(): void {
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.abortCtrl?.abort();
    if (this.blinkTimer !== null) window.clearInterval(this.blinkTimer);
    this.ro?.disconnect();
    this.unsubStore?.();
  }

  private async fetchComparison(): Promise<void> {
    this.abortCtrl?.abort();
    const ctrl = new AbortController();
    this.abortCtrl = ctrl;
    const seq = ++this.reqSeq;

    this.statusEl.textContent = 'Computing 128x128…';
    try {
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
      if (!resp.ok) {
        const text = await resp.text();
        throw new Error(`HTTP ${resp.status}: ${text.slice(0, 140)}`);
      }
      const payload = (await resp.json()) as MultiSimCompareResponse;
      if (seq !== this.reqSeq) return;
      this.data = payload;
      this.offscreenKey = '';
      this.statusEl.textContent = `${payload.grid_size}x${payload.grid_size} | ${payload.elapsed_ms.toFixed(0)} ms`;
      this.renderScorecard();
      this.updateHoverReadout();
      this.drawAllCanvases();
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return;
      this.statusEl.textContent = 'Error';
      this.opts.onNotify?.('Multi-Sim Comparison failed', String(err));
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
    const stops = colormapForField(this.field, cvd);
    const loA = this.lockBounds ? d.shared_min : d.a_min;
    const hiA = this.lockBounds ? d.shared_max : d.a_max;
    const loB = this.lockBounds ? d.shared_min : d.b_min;
    const hiB = this.lockBounds ? d.shared_max : d.b_max;
    this.offscreenA = renderFloatMapToOffscreen(d.map_a, d.grid_size, loA, hiA, stops);
    this.offscreenB = renderFloatMapToOffscreen(d.map_b, d.grid_size, loB, hiB, stops);
    const divStops = isLight ? CMAP_DIVERGING : CMAP_DIVERGING_DARK;
    this.offscreenDelta = renderFloatMapToOffscreen(
      d.residual_map,
      d.grid_size,
      -d.residual_abs_max,
      d.residual_abs_max,
      divStops,
    );
  }

  private renderScorecard(): void {
    const d = this.data;
    if (!d) return;
    const sc = d.scorecard;
    const simALabel = escapeMathHtml(d.sim_a.suite);
    const simBLabel = escapeMathHtml(d.sim_b.suite);

    const kpiHtml = [
      {
        label: 'Pearson <em>r</em> | SSIM',
        val: `${fmtFixed(sc.pearson_r, 3)} | ${fmtFixed(sc.ssim, 3)}`,
        sub: `KS <em>D</em> = ${fmtFixed(sc.ks_stat_field, 2)}`,
      },
      {
        label: 'RMSE | Med Δ',
        val: `${fmtFixed(sc.rmse_dex, 2)} dex`,
        sub: `Δ<sub>med</sub> = ${fmtSigned(sc.median_delta_dex, 2)} dex`,
      },
      {
        label: 'Phase EMD (<em>W</em><sub>1</sub>)',
        val: `${fmtFixed(sc.emd_phase_w1, 2)} dex`,
        sub: `<em>W</em><sub>1</sub>(${formatMathHtml('n_H')}) ${fmtFixed(sc.w1_log_nh, 2)} | <em>W</em><sub>1</sub>(<em>T</em>) ${fmtFixed(sc.w1_log_t, 2)}`,
      },
      {
        label: `${formatMathHtml('Δf_c(O VI)')} &lt; 0.5 ${formatMathHtml('R_200c')}`,
        val: `${fmtSigned(sc.delta_fc_ovi, 2)}`,
        sub: `${formatMathHtml('Δf_c(H I)')} ${fmtSigned(sc.delta_fc_hi, 2)} | Mg II ${fmtSigned(sc.delta_fc_mgii, 2)}`,
      },
      {
        label: 'Δlog <em>M</em><sub>CGM</sub>',
        val: `${fmtSigned(sc.delta_log_m_cgm_dex, 2)} dex`,
        sub: `A: ${fmtLogMass(sc.m_cgm_a_msun)} | B: ${fmtLogMass(sc.m_cgm_b_msun)}`,
      },
      {
        label: '<em>f</em><sub>cool</sub> (A vs B)',
        val: `${(sc.f_cool_a * 100).toFixed(0)}% vs ${(sc.f_cool_b * 100).toFixed(0)}%`,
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
    if (!d) return;
    if (!this.hoverNorm) {
      const aM = fmtLogMass(d.sim_a.m200c_msun);
      const bM = fmtLogMass(d.sim_b.m200c_msun);
      this.readoutEl.innerHTML =
        `<span class="ms-dot-a"></span> ${escapeMathHtml(d.sim_a.name)} (${formatMathHtml(`log M_200c=${aM}`)}, ${d.sim_a.r200c_kpc.toFixed(0)} kpc)` +
        ` <span class="ms-readout-sep">|</span> ` +
        `<span class="ms-dot-b"></span> ${escapeMathHtml(d.sim_b.name)} (${formatMathHtml(`log M_200c=${bM}`)}, ${d.sim_b.r200c_kpc.toFixed(0)} kpc)`;
      return;
    }

    const px = Math.min(d.grid_size - 1, Math.max(0, Math.floor(this.hoverNorm.nx * d.grid_size)));
    const py = Math.min(d.grid_size - 1, Math.max(0, Math.floor(this.hoverNorm.ny * d.grid_size)));
    const idx = py * d.grid_size + px;
    const u = -d.half_extent + (this.hoverNorm.nx) * 2 * d.half_extent;
    const v = d.half_extent - (this.hoverNorm.ny) * 2 * d.half_extent;
    const valA = d.map_a[idx] ?? 0;
    const valB = d.map_b[idx] ?? 0;
    const res = d.residual_map[idx] ?? 0;
    const unit = d.scale_mode === 'virial' ? 'R_200c' : 'kpc';
    this.readoutEl.innerHTML =
      `(${fmtFixed(u, 2)}, ${fmtFixed(v, 2)}) ${formatMathHtml(unit)} ` +
      `<span class="ms-readout-sep">|</span> ` +
      `<strong class="ms-txt-a">A:</strong> ${fmtFixed(valA, 2)} ` +
      `<span class="ms-readout-sep">|</span> ` +
      `<strong class="ms-txt-b">B:</strong> ${fmtFixed(valB, 2)} ` +
      `<span class="ms-readout-sep">|</span> ` +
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
      ctx.fillStyle = muted;
      ctx.font = `12px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.fillText('Loading synchronized multi-simulation comparison…', w / 2, h / 2);
      return;
    }

    this.ensureOffscreens();
    const boxes = this.computeViewportBoxes(w, h);
    const gs = d.grid_size;
    const srcW = gs / this.zoom;
    const srcH = gs / this.zoom;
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
            ? d.sim_b.r200c_kpc
            : d.sim_a.r200c_kpc;
      const ringRadiusFrac = (r200RingUnits / (2 * d.half_extent)) * this.zoom;
      const cxNorm = 0.5 - this.panX * this.zoom;
      const cyNorm = 0.5 - this.panY * this.zoom;
      const cxPx = box.x + cxNorm * box.size;
      const cyPx = box.y + cyNorm * box.size;
      const rPx = ringRadiusFrac * box.size;
      if (rPx > 12 && rPx < box.size * 1.4) {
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
        const hx = box.x + (0.5 + (this.hoverNorm.nx - 0.5 - this.panX) * this.zoom) * box.size;
        const hy = box.y + (0.5 + (this.hoverNorm.ny - 0.5 - this.panY) * this.zoom) * box.size;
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
                ? `A (${d.sim_a.suite}) | B (${d.sim_b.suite})`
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
      const barUnits = d.scale_mode === 'virial' ? 0.5 : Math.round((d.half_extent * 0.5) / 10) * 10 || 50;
      const barPx = Math.max(20, (barUnits / (2 * d.half_extent)) * this.zoom * box.size);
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
      if (width < 60) return;
      const grad = ctx.createLinearGradient(x, 0, x + width, 0);
      stops.forEach((s, idx) => {
        grad.addColorStop(idx / (stops.length - 1), `rgb(${s[0]},${s[1]},${s[2]})`);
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

    const stopsField = colormapForField(this.field, cvd);
    const divStops = isLight ? CMAP_DIVERGING : CMAP_DIVERGING_DARK;
    const barGap = 24;
    const halfW = Math.min(250, Math.floor((w - 28 - barGap) * 0.48));
    const totalBarsW = halfW * 2 + barGap;
    const startX = Math.floor((w - totalBarsW) * 0.5);

    drawColorbar(
      startX,
      halfW,
      stopsField,
      fmtFixed(d.shared_min, 1),
      fmtFixed(0.5 * (d.shared_min + d.shared_max), 1),
      fmtFixed(d.shared_max, 1),
      `${d.field_label} ${this.lockBounds ? '(Locked)' : '(Auto)'}`,
    );
    drawColorbar(
      startX + halfW + barGap,
      halfW,
      divStops,
      `−${d.residual_abs_max.toFixed(1)} (B > A)`,
      '0.0',
      `+${d.residual_abs_max.toFixed(1)} (A > B)`,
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
    if (!d || d.radial_profiles.length === 0) return;

    const pad = { l: 46, r: 14, t: 14, b: 34 };
    const pw = Math.max(40, w - pad.l - pad.r);
    const ph = Math.max(40, h - pad.t - pad.b);

    const bins = d.radial_profiles;
    const xs = bins.map((b) => Math.log10(Math.max(0.02, b.r_over_r200)));
    const xMin = Math.min(...xs);
    const xMax = Math.max(...xs);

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
    let yMin = Math.min(...ya, ...yb);
    let yMax = Math.max(...ya, ...yb);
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

    // Shaded delta band between A and B
    ctx.save();
    ctx.beginPath();
    for (let i = 0; i < bins.length; i++) {
      const px = toX(xs[i]);
      const py = toY(ya[i]);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    for (let i = bins.length - 1; i >= 0; i--) {
      ctx.lineTo(toX(xs[i]), toY(yb[i]));
    }
    ctx.closePath();
    ctx.fillStyle = isLight ? 'rgba(217, 119, 6, 0.14)' : 'rgba(245, 158, 11, 0.14)';
    ctx.fill();
    ctx.restore();

    // Curve A (solid amber)
    ctx.strokeStyle = colA;
    ctx.lineWidth = 2.2;
    ctx.setLineDash([]);
    ctx.beginPath();
    for (let i = 0; i < bins.length; i++) {
      const px = toX(xs[i]);
      const py = toY(ya[i]);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();

    // Curve B (dashed cyan)
    ctx.strokeStyle = colB;
    ctx.lineWidth = 2.2;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    for (let i = 0; i < bins.length; i++) {
      const px = toX(xs[i]);
      const py = toY(yb[i]);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();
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
    if (!d) return;
    const pd = d.phase_diff;
    const nb = pd.n_bins;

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
      const scale = Math.max(1e-5, pd.phase_diff_abs_max * 0.65);
      for (let by = 0; by < nb; by++) {
        const flippedY = nb - 1 - by;
        for (let bx = 0; bx < nb; bx++) {
          const val = pd.phase_diff[by * nb + bx] ?? 0;
          // Signed sqrt compression so faint CGM phase differences remain vivid
          const norm = Math.sign(val) * Math.sqrt(Math.min(1, Math.abs(val) / scale));
          const t = 0.5 + 0.5 * norm;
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
      pad.t + ph - ((lt - pd.log_t_min) / (pd.log_t_max - pd.log_t_min)) * ph;
    const toX = (ln: number) =>
      pad.l + ((ln - pd.log_nh_min) / (pd.log_nh_max - pd.log_nh_min)) * pw;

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
    ctx.fillText(`W1 = ${d.scorecard.emd_phase_w1.toFixed(2)}`, pad.l + pw - 7, pad.t + 13.5);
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
    if (!d || d.covering_fractions.length === 0) return;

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
      const hA = Math.max(1, ion.fc_inner_a * ph);
      const hB = Math.max(1, ion.fc_inner_b * ph);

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

    drawMathText(ctx, 'f_c (< 0.5 R_200c)   A: Amber  |  B: Cyan', pad.l + pw * 0.5, pad.t - 5, {
      size: 9.5,
      color: muted,
      align: 'center',
    });
  }

  private exportCsv(): void {
    if (!this.data) return;
    uisfx.play('click');
    const blob = new Blob([this.data.csv_summary], { type: 'text/csv;charset=utf-8' });
    triggerBlobDownload(blob, `halosight_compare_${this.data.sim_a.id}_vs_${this.data.sim_b.id}.csv`);
    this.opts.onNotify?.('Exported Multi-Sim CSV', `${this.data.sim_a.suite} vs ${this.data.sim_b.suite}`);
  }

  private async copyLatex(): Promise<void> {
    if (!this.data) return;
    uisfx.play('click');
    try {
      await navigator.clipboard.writeText(this.data.apj_latex);
      this.opts.onNotify?.('Copied ApJ LaTeX Table', 'Deluxetable discrepancy scorecard ready to paste');
    } catch {
      const blob = new Blob([this.data.apj_latex], { type: 'text/plain;charset=utf-8' });
      triggerBlobDownload(blob, `halosight_compare_${this.data.sim_a.id}_vs_${this.data.sim_b.id}.tex`);
      this.opts.onNotify?.('Downloaded ApJ LaTeX Table', 'Saved .tex scorecard');
    }
  }

  private exportPng(): void {
    if (!this.stageCanvasEl || !this.data) return;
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
      const dw = src.width * ratio;
      const dh = src.height * ratio;
      octx.imageSmoothingEnabled = true;
      octx.drawImage(src, (baseW - dw) * 0.5, (baseH - dh) * 0.5, dw, dh);
    }
    const url = off.toDataURL('image/png');
    const a = document.createElement('a');
    a.href = url;
    a.download = `halosight_compare_${this.data.sim_a.id}_vs_${this.data.sim_b.id}_${this.field}_2x.png`;
    a.click();
    this.opts.onNotify?.('Exported 2x HiDPI Comparison PNG', `${this.data.field_label} synchronized viewports`);
  }
}
