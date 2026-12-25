import { API_BASE } from '../api/client';
import { readApiErrorMessage } from '../api/coreClient';
import { store } from '../state/store';
import { uisfx } from '../utils/uisfx';
import { drawMathText, formatMathHtml, formatSciUnicode, measureMathText, escapeHtml } from '../utils/mathFormat';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { bindBackdropClickGuard } from '../lib/modalOverlayGuard';
import { sampleRgb, type RgbStop } from '../utils/colorScale';
import { downloadTextFile } from '../lib/exportUtils';
import { safeFixed, safeRoundLocale } from '../utils/safeFormat';
import { UI_SANS, UI_MONO } from '../utils/typography';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { renderSkeletonCardStack } from '../lib/skeletonMarkup';
export type ShocksModalTab = 'shocks' | 'rps' | 'cavities';
export type ShocksPresetId = 'active' | 'demo_icm_merger' | 'demo_cgm_outflow';
export type RpsPresetId = 'active' | 'demo_jellyfish';
export type CavityPresetId = 'active' | 'demo_cluster_cavities';

interface ShockSpectrumBin {
  log_mach_min: number;
  log_mach_max: number;
  log_mach_center: number;
  mach_center: number;
  de_dlogm_erg_s: number;
  e_diss_bin_erg_s: number;
  cell_count: number;
  area_kpc2: number;
  regime: string;
}

interface ShockAnalysisResult {
  snapshot_name: string;
  source_label: string;
  num_cells_total: number;
  num_shock_cells: number;
  num_internal_cells: number;
  num_accretion_cells: number;
  shock_volume_fraction: number;
  e_diss_total_erg_s: number;
  e_diss_internal_erg_s: number;
  e_diss_accretion_erg_s: number;
  f_internal: number;
  f_accretion: number;
  mach_peak: number;
  mach_weighted_mean: number;
  mach_max: number;
  v_shock_mean_kms: number;
  mean_cr_efficiency: number;
  spectrum: ShockSpectrumBin[];
  map_size: number;
  half_extent_kpc: number;
  mach_map: number[];
  ediss_map: number[];
  csv: string;
  latex: string;
  elapsed_ms: number;
}

interface RpsRadialBin {
  r_in_kpc: number;
  r_out_kpc: number;
  r_mid_kpc: number;
  sigma_star_msun_kpc2: number;
  sigma_gas_msun_kpc2: number;
  p_rest_dyn_cm2: number;
  p_ram_dyn_cm2: number;
  p_ram_over_p_rest: number;
  gas_mass_msun: number;
  star_mass_msun: number;
}

interface RpsAnalysisResult {
  snapshot_name: string;
  source_label: string;
  n_env_cm3: number;
  n_env_auto_cm3: number;
  rho_env_g_cm3: number;
  v_rel_kms: number;
  v_rel_auto_kms: number;
  p_ram_dyn_cm2: number;
  r_strip_kpc: number;
  r90_gas_kpc: number;
  f_strip: number;
  tail_dipole_hat: [number, number, number];
  downwind_hat: [number, number, number];
  tail_offset_kpc: number;
  tail_alignment_cos: number;
  tail_alignment_deg: number;
  jellyfish_score: number;
  jellyfish_class: string;
  total_star_mass_msun: number;
  total_disk_gas_mass_msun: number;
  stars_synthesized: boolean;
  radial_profile: RpsRadialBin[];
  csv: string;
  latex: string;
  elapsed_ms: number;
}

interface BetaModelFit {
  s0_sb: number;
  rc_kpc: number;
  beta: number;
  r2_log: number;
}

interface DetectedXrayCavity {
  id: string;
  x_c_kpc: number;
  y_c_kpc: number;
  r_cav_kpc: number;
  a_kpc: number;
  b_kpc: number;
  angle_deg: number;
  volume_kpc3: number;
  p_th_erg_cm3: number;
  enthalpy_4pv_erg: number;
  t_cs_myr: number;
  t_buoy_myr: number;
  t_age_myr: number;
  jet_power_erg_s: number;
  sigma_peak: number;
  mean_decrement: number;
  pixel_count: number;
}

interface XrayCavityResult {
  snapshot_name: string;
  source_label: string;
  map_size: number;
  half_extent_kpc: number;
  pixel_scale_kpc: number;
  sigma_thresh: number;
  beta_fit: BetaModelFit;
  total_enthalpy_erg: number;
  total_jet_power_erg_s: number;
  cavities: DetectedXrayCavity[];
  sb_map: number[];
  beta_model_map: number[];
  residual_sigma_map: number[];
  unsharp_map: number[];
  csv: string;
  latex: string;
  elapsed_ms: number;
}

export interface ShocksCavitiesModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}


const CMAP_MAGMA: readonly RgbStop[] = [
  [8, 6, 20],
  [54, 20, 108],
  [124, 34, 130],
  [192, 58, 118],
  [244, 104, 88],
  [254, 182, 120],
  [253, 253, 196],
];

const CMAP_PLASMA: readonly RgbStop[] = [
  [13, 8, 135],
  [84, 2, 163],
  [156, 23, 158],
  [204, 71, 120],
  [237, 121, 83],
  [251, 180, 56],
  [240, 249, 33],
];

// Colorblind-safe blue -> ivory -> vermilion diverging ramp for residual sigma maps
const CMAP_DIVERGING: readonly RgbStop[] = [
  [14, 58, 146],
  [52, 124, 206],
  [162, 204, 240],
  [246, 244, 236],
  [244, 174, 126],
  [216, 86, 48],
  [142, 24, 18],
];

const VALID_SC_TABS: ReadonlySet<ShocksModalTab> = new Set(['shocks', 'rps', 'cavities']);
const VALID_SHOCKS_PRESETS: ReadonlySet<ShocksPresetId> = new Set([
  'active',
  'demo_icm_merger',
  'demo_cgm_outflow',
]);
const VALID_RPS_PRESETS: ReadonlySet<RpsPresetId> = new Set(['active', 'demo_jellyfish']);
const VALID_CAVITY_PRESETS: ReadonlySet<CavityPresetId> = new Set([
  'active',
  'demo_cluster_cavities',
]);
const MAX_MAP_DIM = 1024;
const MAX_AXIS_TICKS = 40;

function clampFinite(raw: unknown, min: number, max: number): number | null {
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n)) return null;
  return Math.max(min, Math.min(max, n));
}

function isSafeMapDim(dim: unknown): dim is number {
  return typeof dim === 'number' && Number.isInteger(dim) && dim >= 1 && dim <= MAX_MAP_DIM;
}

function isValidShockResult(val: unknown): val is ShockAnalysisResult {
  if (!val || typeof val !== 'object') return false;
  const obj = val as Record<string, unknown>;
  return Array.isArray(obj.spectrum);
}

function isValidRpsResult(val: unknown): val is RpsAnalysisResult {
  if (!val || typeof val !== 'object') return false;
  const obj = val as Record<string, unknown>;
  return Array.isArray(obj.radial_profile);
}

function isValidCavityResult(val: unknown): val is XrayCavityResult {
  if (!val || typeof val !== 'object') return false;
  const obj = val as Record<string, unknown>;
  const betaFit = obj.beta_fit as Record<string, unknown> | undefined;
  return Boolean(
    Array.isArray(obj.cavities) && betaFit && typeof betaFit === 'object',
  );
}

function safePct(v: unknown, digits = 1): string {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '—';
  return `${(v * 100).toFixed(digits)}%`;
}

function safeScheduleTimeout(fn: () => void, ms: number): number {
  if (typeof window !== 'undefined' && typeof window.setTimeout === 'function') {
    return window.setTimeout(fn, ms);
  }
  return setTimeout(fn, ms) as unknown as number;
}

function safeClearTimeout(id: number): void {
  if (typeof window !== 'undefined' && typeof window.clearTimeout === 'function') {
    window.clearTimeout(id);
    return;
  }
  clearTimeout(id as unknown as ReturnType<typeof setTimeout>);
}

function fmtSci(val: number, digits = 2): string {
  if (typeof val !== 'number' || !Number.isFinite(val)) return 'N/A';
  if (val === 0) return '0';
  const abs = Math.abs(val);
  if (abs >= 1e4 || abs < 1e-2) return val.toExponential(digits);
  if (abs >= 100) return val.toFixed(1);
  if (abs >= 10) return val.toFixed(2);
  return val.toFixed(digits);
}

export function ensureShocksCavitiesStyles(): void {
  if (
    typeof document === 'undefined' ||
    !document.head ||
    document.getElementById('cgs-shocks-cavities-styles')
  ) {
    return;
  }
  const style = document.createElement('style');
  style.id = 'cgs-shocks-cavities-styles';
  style.textContent = `
    .sc-backdrop {
      align-items: center;
      padding: 12px;
      z-index: var(--z-modal, 200);
    }
    .sc-card {
      width: min(1320px, calc(100vw - 24px));
      height: min(810px, calc(var(--vh, 100vh) - 24px));
      max-height: calc(var(--vh, 100vh) - 24px);
      background: rgba(13, 17, 25, 0.985);
      border: 1px solid var(--border-strong);
      border-radius: 14px;
      box-shadow: 0 24px 68px rgba(0, 0, 0, 0.58);
      display: flex;
      flex-direction: column;
      overflow: hidden;
      color: var(--text-primary);
      font-family: ${UI_SANS};
    }
    [data-theme='light'] .sc-card {
      background: #faf9f5;
      border-color: rgba(17, 19, 24, 0.18);
      box-shadow: 0 20px 56px rgba(17, 19, 24, 0.22);
      color: #111318;
    }
    .sc-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 8px 12px;
      border-bottom: 1px solid var(--border-hairline);
      flex-shrink: 0;
      flex-wrap: nowrap;
    }
    .sc-title-group {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
      flex: 1 1 auto;
    }
    .sc-icon-badge {
      width: 24px;
      height: 24px;
      border-radius: 6px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      background: color-mix(in srgb, var(--gold) 16%, transparent);
      color: var(--gold);
      flex-shrink: 0;
    }
    .sc-title {
      font-size: 13.5px;
      font-weight: 650;
      letter-spacing: -0.015em;
      margin: 0;
      white-space: nowrap;
    }
    .sc-source-pill {
      font-size: 10.5px;
      color: var(--text-muted);
      padding: 2px 7px;
      border-radius: 999px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-elevated);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      max-width: 240px;
    }
    [data-theme='light'] .sc-source-pill {
      background: #efede6;
      color: #4b5263;
      border-color: rgba(17, 19, 24, 0.12);
    }
    .sc-header-right {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
    }
    .sc-seg {
      display: inline-flex;
      align-items: center;
      gap: 2px;
      padding: 2px;
      border-radius: 7px;
      background: var(--bg-elevated);
      border: 1px solid var(--border-hairline);
    }
    [data-theme='light'] .sc-seg {
      background: #efede6;
      border-color: rgba(17, 19, 24, 0.13);
    }
    .sc-seg-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 24px;
      min-height: 24px;
      font-size: 11px;
      font-weight: 500;
      padding: 3px 9px;
      border-radius: 5px;
      color: var(--text-secondary);
      white-space: nowrap;
      cursor: pointer;
      border: 1px solid transparent;
      background: transparent;
      transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease;
    }
    .sc-seg-btn:hover {
      color: var(--text-primary);
      background: var(--bg-hover);
    }
    .sc-seg-btn.active {
      background: color-mix(in srgb, var(--gold) 22%, var(--bg-panel));
      border-color: color-mix(in srgb, var(--gold) 50%, transparent);
      color: var(--text-primary);
      font-weight: 650;
    }
    [data-theme='light'] .sc-seg-btn.active {
      background: #ffffff;
      border-color: rgba(17, 19, 24, 0.16);
      color: #111318;
      box-shadow: 0 1px 2px rgba(17, 19, 24, 0.14);
    }
    .sc-btn {
      font-size: 11px;
      font-weight: 500;
      padding: 4px 8px;
      border-radius: 6px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-elevated);
      color: var(--text-secondary);
      display: inline-flex;
      align-items: center;
      gap: 4px;
      white-space: nowrap;
      cursor: pointer;
    }
    .sc-btn:hover {
      color: var(--text-primary);
      border-color: var(--border-strong);
      background: var(--bg-hover);
    }
    [data-theme='light'] .sc-btn {
      background: #f2f0ea;
      color: #2f3545;
      border-color: rgba(17, 19, 24, 0.15);
    }
    [data-theme='light'] .sc-btn:hover {
      background: #e7e4dc;
      color: #111318;
    }
    .sc-subbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 6px 12px;
      border-bottom: 1px solid var(--border-hairline);
      background: color-mix(in srgb, var(--bg-panel) 72%, transparent);
      flex-shrink: 0;
      flex-wrap: wrap;
    }
    [data-theme='light'] .sc-subbar {
      background: #f4f2ec;
      border-color: rgba(17, 19, 24, 0.1);
    }
    .sc-controls-row {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
      min-width: 0;
    }
    .sc-slider-group {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 11px;
      color: var(--text-secondary);
      white-space: nowrap;
    }
    .sc-slider-group input[type='range'] {
      width: 118px;
      accent-color: var(--gold);
      cursor: pointer;
    }
    .sc-mono-val {
      font-family: ${UI_MONO};
      font-size: 11px;
      font-weight: 600;
      color: var(--text-primary);
      font-variant-numeric: tabular-nums;
    }
    .sc-check-lbl {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      font-size: 11px;
      color: var(--text-secondary);
      cursor: pointer;
      white-space: nowrap;
    }
    .sc-body {
      flex: 1 1 auto;
      min-height: 0;
      display: flex;
      flex-direction: column;
      padding: 9px 12px 10px;
      gap: 8px;
      overflow: hidden;
    }
    .sc-kpi-row {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 8px;
      flex-shrink: 0;
    }
    .sc-kpi-card {
      padding: 6px 9px;
      border-radius: 8px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-panel);
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
    }
    [data-theme='light'] .sc-kpi-card {
      background: #ffffff;
      border-color: rgba(17, 19, 24, 0.12);
    }
    .sc-kpi-k {
      font-size: 9.5px;
      font-weight: 650;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--text-muted);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .sc-kpi-v-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      min-width: 0;
    }
    .sc-kpi-v {
      font-size: 14px;
      font-weight: 700;
      font-family: ${UI_MONO};
      color: var(--text-primary);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .sc-kpi-sub {
      font-size: 10px;
      color: var(--text-muted);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .sc-pill {
      font-size: 10px;
      font-weight: 700;
      padding: 1px 7px;
      border-radius: 999px;
      white-space: nowrap;
      letter-spacing: 0.02em;
    }
    .sc-pill.is-jellyfish {
      background: rgba(239, 68, 68, 0.22);
      color: #fca5a5;
      border: 1px solid rgba(239, 68, 68, 0.45);
    }
    [data-theme='light'] .sc-pill.is-jellyfish {
      background: #fee2e2;
      color: #991b1b;
      border-color: #fca5a5;
    }
    .sc-pill.is-mild {
      background: rgba(245, 158, 11, 0.22);
      color: #fcd34d;
      border: 1px solid rgba(245, 158, 11, 0.45);
    }
    [data-theme='light'] .sc-pill.is-mild {
      background: #fef3c7;
      color: #92400e;
      border-color: #f59e0b;
    }
    .sc-pill.is-unstripped {
      background: rgba(16, 185, 129, 0.2);
      color: #6ee7b7;
      border: 1px solid rgba(16, 185, 129, 0.42);
    }
    [data-theme='light'] .sc-pill.is-unstripped {
      background: #d1fae5;
      color: #065f46;
      border-color: #6ee7b7;
    }
    .sc-split-main {
      flex: 1 1 auto;
      min-height: 0;
      display: grid;
      grid-template-columns: minmax(0, 1.12fr) minmax(0, 0.94fr);
      gap: 9px;
      overflow: hidden;
    }
    .sc-split-equal {
      flex: 1 1 auto;
      min-height: 0;
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 9px;
      overflow: hidden;
    }
    .sc-cav-layout {
      flex: 1 1 auto;
      min-height: 0;
      display: flex;
      flex-direction: column;
      gap: 8px;
      overflow: hidden;
    }
    .sc-cav-maps {
      flex: 1.45 1 0;
      min-height: 220px;
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 9px;
      overflow: hidden;
    }
    .sc-panel {
      display: flex;
      flex-direction: column;
      min-width: 0;
      min-height: 0;
      border-radius: 10px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-panel);
      padding: 7px 9px 8px;
      gap: 6px;
      overflow: hidden;
    }
    [data-theme='light'] .sc-panel {
      background: #ffffff;
      border-color: rgba(17, 19, 24, 0.13);
    }
    .sc-panel-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-shrink: 0;
    }
    .sc-panel-title {
      font-size: 10.5px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--text-secondary);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .sc-panel-meta {
      font-size: 10.5px;
      color: var(--text-muted);
      font-family: ${UI_MONO};
      white-space: nowrap;
    }
    .sc-canvas-wrap {
      flex: 1 1 auto;
      min-height: 0;
      min-width: 0;
      position: relative;
      border-radius: 7px;
      border: 1px solid var(--border-hairline);
      background: #090c13;
      overflow: hidden;
    }
    [data-theme='light'] .sc-canvas-wrap {
      background: #fcfbf7;
      border-color: rgba(17, 19, 24, 0.12);
    }
    .sc-canvas {
      display: block;
      width: 100%;
      height: 100%;
    }
    .sc-right-col {
      display: flex;
      flex-direction: column;
      gap: 8px;
      min-width: 0;
      min-height: 0;
      overflow: hidden;
    }
    .sc-table-wrap {
      flex: 0.85 1 0;
      min-height: 118px;
      overflow: auto;
      border-radius: 7px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-elevated);
    }
    [data-theme='light'] .sc-table-wrap {
      background: #faf9f5;
      border-color: rgba(17, 19, 24, 0.12);
    }
    .sc-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 10.8px;
      font-variant-numeric: tabular-nums;
    }
    .sc-table th {
      position: sticky;
      top: 0;
      background: var(--bg-panel);
      color: var(--text-muted);
      font-size: 9.8px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.03em;
      text-align: right;
      padding: 5px 8px;
      border-bottom: 1px solid var(--border-hairline);
      white-space: nowrap;
    }
    .sc-table th:first-child,
    .sc-table td:first-child {
      text-align: left;
    }
    [data-theme='light'] .sc-table th {
      background: #efede6;
      color: #464e62;
    }
    .sc-table td {
      padding: 4.5px 8px;
      text-align: right;
      border-bottom: 1px solid color-mix(in srgb, var(--border-hairline) 65%, transparent);
      font-family: ${UI_MONO};
      color: var(--text-primary);
      white-space: nowrap;
    }
    .sc-cav-id {
      display: inline-block;
      padding: 1px 6px;
      border-radius: 4px;
      font-weight: 700;
      background: rgba(56, 189, 248, 0.18);
      color: #7dd3fc;
      border: 1px solid rgba(56, 189, 248, 0.4);
    }
    [data-theme='light'] .sc-cav-id {
      background: #e0f2fe;
      color: #0369a1;
      border-color: #7dd3fc;
    }
    .sc-status-banner {
      font-size: 11px;
      color: var(--text-muted);
      padding: 18px;
      text-align: center;
    }
    @media (max-width: 1100px) {
      .sc-kpi-row {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
      .sc-source-pill {
        max-width: 150px;
      }
    }
  
    @media (prefers-reduced-motion: reduce) {
      .sc-seg-btn {
        animation: none !important;
        transition: none !important;
      }
    }
`;
  document.head.appendChild(style);
}

export class ShocksCavitiesModal {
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
  private readonly opts: ShocksCavitiesModalOptions;
  private openState = false;
  private unsubStore: (() => void) | null = null;
  private backdropClickCleanup: (() => void) | null = null;
  private drawRafId: number | null = null;
  private readonly onWindowResize = (): void => {
    if (!this.destroyed && this.openState) {
      this.scheduleDraw();
    }
  };
  private activeTab: ShocksModalTab = 'shocks';

  // Tab 1 state
  private shocksPreset: ShocksPresetId = 'demo_icm_merger';
  private excludeColdIsm = true;
  private shockMapMode: 'mach' | 'ediss' = 'mach';
  private shocksData: ShockAnalysisResult | null = null;

  // Tab 2 state
  private rpsPreset: RpsPresetId = 'demo_jellyfish';
  private rpsLogNEnv: number | null = null;
  private rpsVRelKms: number | null = null;
  private rpsData: RpsAnalysisResult | null = null;
  private rpsDebounceTimer: number | null = null;

  // Tab 3 state
  private cavityPreset: CavityPresetId = 'demo_cluster_cavities';
  private sigmaThresh = 2.5;
  private cavityResMode: 'sigma' | 'unsharp' = 'sigma';
  private cavitiesData: XrayCavityResult | null = null;
  private cavDebounceTimer: number | null = null;
  private pendingShocksRefresh = false;
  private pendingCavRefresh = false;
  private pendingRpsRefresh = false;

  private errorMsg: string | null = null;
  private reqSeq = 0;

  private sourcePillEl!: HTMLElement;
  private subbarEl!: HTMLElement;
  private bodyEl!: HTMLElement;

  constructor(opts: ShocksCavitiesModalOptions = {}) {
    ensureShocksCavitiesStyles();
    this.opts = opts;
    this.el = document.createElement('div');
    this.el.setAttribute('aria-hidden', 'true');
    this.el.className = 'modal-backdrop sc-backdrop';
    this.el.dataset.modal = 'shocks-cavities';
    this.renderShell();

    // Redraw canvases cleanly when theme changes
    this.unsubStore = store.subscribe((_state, changed) => {
      if (!this.destroyed && this.openState && changed.has('theme')) {
        this.scheduleDraw();
      }
    });
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('resize', this.onWindowResize);
    }
  }

  private cancelScheduledDraw(): void {
    if (this.drawRafId === null) return;
    if (typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.drawRafId);
    }
    this.drawRafId = null;
  }

  private scheduleDraw(): void {
    if (this.destroyed || !this.openState) return;
    if (typeof requestAnimationFrame !== 'function') {
      this.drawActiveCanvases();
      return;
    }
    this.cancelScheduledDraw();
    this.drawRafId = requestAnimationFrame(() => {
      this.drawRafId = null;
      if (this.destroyed || !this.openState) return;
      this.drawActiveCanvases();
    });
  }

  private clearDebounceTimers(markPending: boolean): void {
    if (this.cavDebounceTimer !== null) {
      safeClearTimeout(this.cavDebounceTimer);
      this.cavDebounceTimer = null;
      if (markPending) this.pendingCavRefresh = true;
    }
    if (this.rpsDebounceTimer !== null) {
      safeClearTimeout(this.rpsDebounceTimer);
      this.rpsDebounceTimer = null;
      if (markPending) this.pendingRpsRefresh = true;
    }
  }

  private setBusy(busy: boolean): void {
    this.bodyEl?.setAttribute('aria-busy', busy ? 'true' : 'false');
  }

  isOpen(): boolean {
    return this.openState;
  }

  open(initialTab?: ShocksModalTab): void {
    if (this.destroyed) return;
    this.el.setAttribute('aria-hidden', 'false');
    (this._focusTrap ??= new ModalFocusTrap(this.el, {
      onEscape: () => this.close(),
    })).activate();
    if (initialTab && VALID_SC_TABS.has(initialTab)) {
      this.activeTab = initialTab;
    }
    this.openState = true;
    this.el.classList.add('open');
    uisfx.play('popover-open');
    this.syncTabButtons();
    this.renderSubbar();
    void this.ensureActiveTabData();
    this._bindRovingTablists();
  }

  private destroyed = false;
  private fetchAbortController: AbortController | null = null;
  private inflightTab: ShocksModalTab | null = null;

  private abortPendingRequests(markPending = false): void {
    const activeTab = this.fetchAbortController ? this.inflightTab : null;
    if (markPending && activeTab) {
      if (activeTab === 'shocks') this.pendingShocksRefresh = true;
      else if (activeTab === 'rps') this.pendingRpsRefresh = true;
      else this.pendingCavRefresh = true;
    }
    this.reqSeq += 1;
    this.fetchAbortController?.abort();
    this.fetchAbortController = null;
    this.inflightTab = null;
    this.setBusy(false);
  }

  close(options: { silent?: boolean } = {}): void {
    this._unbindRovingTablists();
    this.abortPendingRequests(true);
    this.clearDebounceTimers(true);
    this.cancelScheduledDraw();
    this.setBusy(false);
    this.el.setAttribute('aria-hidden', 'true');
    this._focusTrap?.deactivate({ restoreFocus: !options?.silent });
    if (!this.openState) return;
    this.openState = false;
    this.el.classList.remove('open');
    if (!options.silent) {
      uisfx.play('popover-close');
      this.opts.onClose?.();
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this._unbindRovingTablists();
    this.abortPendingRequests();
    this.clearDebounceTimers(false);
    this.cancelScheduledDraw();
    this.setBusy(false);
    this.backdropClickCleanup?.();
    this.backdropClickCleanup = null;
    this._focusTrap?.destroy();
    this._focusTrap = null;
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('resize', this.onWindowResize);
    }
    this.unsubStore?.();
    this.unsubStore = null;
    this.openState = false;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    this.el.remove();
  }

  private isLightTheme(): boolean {
    return typeof document !== 'undefined' && document.documentElement?.dataset?.theme === 'light';
  }

  private renderShell(): void {
    this.el.innerHTML = `
      <div class="sc-card" role="dialog" aria-modal="true" aria-label="Shocks, Jellyfish and X-Ray Cavities Lab" tabindex="-1">
        <div class="sc-header">
          <div class="sc-title-group">
            <span class="sc-icon-badge">${iconSvg('shockwave', 14)}</span>
            <h2 class="sc-title">Shocks, Jellyfish &amp; X-Ray Cavities</h2>
            <span class="sc-source-pill" data-slot="source-pill">Ready</span>
          </div>
          <div class="sc-header-right">
            <div class="sc-seg" role="tablist" aria-label="Analysis tabs">
              <button type="button" class="sc-seg-btn active" role="tab" tabindex="0" data-sc-tab="shocks" data-cursor="pointer">3D Shocks</button>
              <button type="button" class="sc-seg-btn" role="tab" tabindex="-1" data-sc-tab="rps" data-cursor="pointer">Jellyfish / RPS</button>
              <button type="button" class="sc-seg-btn" role="tab" tabindex="-1" data-sc-tab="cavities" data-cursor="pointer">X-Ray Cavities</button>
            </div>
            <button type="button" class="sc-btn" data-action="export-csv" data-cursor="pointer" data-tooltip="Download active tab table as CSV">
              ${iconSvg('download', 12)}<span>CSV</span>
            </button>
            <button type="button" class="sc-btn" data-action="export-latex" data-cursor="pointer" data-tooltip="Copy ApJ LaTeX deluxetable to clipboard">
              <span>LaTeX</span>
            </button>
            <button type="button" class="icon-btn-flat" data-action="close" data-cursor="pointer" aria-label="Close" data-tooltip="Close (Esc)">
              ${iconSvg('close', 14)}
            </button>
          </div>
        </div>
        <div class="sc-subbar" data-slot="subbar"></div>
        <div class="sc-body" data-slot="body"></div>
      </div>
    `;

    this.sourcePillEl = this.el.querySelector('[data-slot="source-pill"]')!;
    this.subbarEl = this.el.querySelector('[data-slot="subbar"]')!;
    this.bodyEl = this.el.querySelector('[data-slot="body"]')!;

    this.backdropClickCleanup?.();
    this.backdropClickCleanup = bindBackdropClickGuard(this.el, () => {
      this.close();
    });

    this.el.querySelector('[data-action="close"]')?.addEventListener('click', () => {
      this.close();
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-sc-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (this.destroyed) return;
        const next = btn.dataset.scTab as ShocksModalTab | undefined;
        if (!next || !VALID_SC_TABS.has(next) || next === this.activeTab) return;
        this.abortPendingRequests(true);
        this.clearDebounceTimers(true);
        this.errorMsg = null;
        this.activeTab = next;
        uisfx.play('select');
        this.syncTabButtons();
        this.renderSubbar();
        void this.ensureActiveTabData();
      });
    });

    this.el.querySelector('[data-action="export-csv"]')?.addEventListener('click', () => {
      if (this.destroyed) return;
      this.exportActiveCsv();
    });

    this.el.querySelector('[data-action="export-latex"]')?.addEventListener('click', () => {
      if (this.destroyed) return;
      void this.exportActiveLatex();
    });
  }

  private syncTabButtons(): void {
    syncRovingTablistState(Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-sc-tab]')), (btn) => btn.dataset.scTab === this.activeTab);
  }

  private renderSubbar(): void {
    if (this.activeTab === 'shocks') {
      this.subbarEl.innerHTML = `
        <div class="sc-controls-row">
          <div class="sc-seg" role="group" aria-label="Shock preset">
            <button type="button" class="sc-seg-btn ${this.shocksPreset === 'active' ? 'active' : ''}" aria-pressed="${this.shocksPreset === 'active' ? 'true' : 'false'}" data-shocks-preset="active" data-cursor="pointer">Active Snapshot</button>
            <button type="button" class="sc-seg-btn ${this.shocksPreset === 'demo_icm_merger' ? 'active' : ''}" aria-pressed="${this.shocksPreset === 'demo_icm_merger' ? 'true' : 'false'}" data-shocks-preset="demo_icm_merger" data-cursor="pointer">Demo ICM Merger</button>
            <button type="button" class="sc-seg-btn ${this.shocksPreset === 'demo_cgm_outflow' ? 'active' : ''}" aria-pressed="${this.shocksPreset === 'demo_cgm_outflow' ? 'true' : 'false'}" data-shocks-preset="demo_cgm_outflow" data-cursor="pointer">Demo CGM Outflow</button>
          </div>
          <label class="sc-check-lbl">
            <input type="checkbox" data-shocks-cold ${this.excludeColdIsm ? 'checked' : ''} />
            <span>Exclude cold eEOS ISM (&lt; 1.5e4 K)</span>
          </label>
        </div>
        <div class="sc-controls-row">
          <div class="sc-seg" role="group" aria-label="2D Shock map mode">
            <button type="button" class="sc-seg-btn ${this.shockMapMode === 'mach' ? 'active' : ''}" aria-pressed="${this.shockMapMode === 'mach' ? 'true' : 'false'}" data-shock-map="mach" data-cursor="pointer">Mach Map</button>
            <button type="button" class="sc-seg-btn ${this.shockMapMode === 'ediss' ? 'active' : ''}" aria-pressed="${this.shockMapMode === 'ediss' ? 'true' : 'false'}" data-shock-map="ediss" data-cursor="pointer">log10 E_diss</button>
          </div>
        </div>
      `;
      this.subbarEl.querySelectorAll<HTMLButtonElement>('[data-shocks-preset]').forEach((b) => {
        b.addEventListener('click', () => {
          if (this.destroyed) return;
          const next = b.dataset.shocksPreset as ShocksPresetId | undefined;
          if (!next || !VALID_SHOCKS_PRESETS.has(next)) return;
          this.shocksPreset = next;
          uisfx.play('select');
          this.renderSubbar();
          void this.fetchShocks();
        });
      });
      this.subbarEl.querySelector<HTMLInputElement>('[data-shocks-cold]')?.addEventListener('change', (e) => {
        if (this.destroyed) return;
        this.excludeColdIsm = (e.currentTarget as HTMLInputElement).checked;
        void this.fetchShocks();
      });
      this.subbarEl.querySelectorAll<HTMLButtonElement>('[data-shock-map]').forEach((b) => {
        b.addEventListener('click', () => {
          if (this.destroyed) return;
          const next = b.dataset.shockMap;
          if (next !== 'mach' && next !== 'ediss') return;
          this.shockMapMode = next;
          uisfx.play('select');
          this.renderSubbar();
          this.drawActiveCanvases();
        });
      });
    } else if (this.activeTab === 'rps') {
      const rawNEnv = this.rpsData?.n_env_cm3;
      const derivedLogN =
        typeof rawNEnv === 'number' && Number.isFinite(rawNEnv) && rawNEnv > 0
          ? Math.log10(Math.max(1e-6, rawNEnv))
          : Math.log10(2.4e-3);
      const logN = clampFinite(this.rpsLogNEnv ?? derivedLogN, -5.0, -1.5) ?? Math.log10(2.4e-3);
      const rawVRel = this.rpsVRelKms ?? this.rpsData?.v_rel_kms ?? 1150;
      const vRel = clampFinite(rawVRel, 100, 2500) ?? 1150;
      const nVal = Math.pow(10, logN);
      this.subbarEl.innerHTML = `
        <div class="sc-controls-row">
          <div class="sc-seg" role="group" aria-label="RPS preset">
            <button type="button" class="sc-seg-btn ${this.rpsPreset === 'active' ? 'active' : ''}" aria-pressed="${this.rpsPreset === 'active' ? 'true' : 'false'}" data-rps-preset="active" data-cursor="pointer">Active Snapshot</button>
            <button type="button" class="sc-seg-btn ${this.rpsPreset === 'demo_jellyfish' ? 'active' : ''}" aria-pressed="${this.rpsPreset === 'demo_jellyfish' ? 'true' : 'false'}" data-rps-preset="demo_jellyfish" data-cursor="pointer">Demo Jellyfish</button>
          </div>
          <label class="sc-slider-group">
            <span><i>n</i><sub>env</sub></span>
            <input type="range" min="-5.0" max="-1.5" step="0.05" value="${logN.toFixed(2)}" aria-label="Ambient gas density log10 n_env in per cubic cm" data-rps-nenv />
            <span class="sc-mono-val" data-slot="rps-nenv-val">${fmtSci(nVal, 2)} cm<sup>−3</sup></span>
          </label>
          <label class="sc-slider-group">
            <span><i>v</i><sub>rel</sub></span>
            <input type="range" min="100" max="2500" step="25" value="${Math.round(vRel)}" aria-label="Relative galaxy velocity in km/s" data-rps-vrel />
            <span class="sc-mono-val" data-slot="rps-vrel-val">${Math.round(vRel)} km/s</span>
          </label>
        </div>
        <div class="sc-controls-row">
          <button type="button" class="sc-btn" data-rps-reset data-cursor="pointer">Reset Auto Wind</button>
        </div>
      `;
      this.subbarEl.querySelectorAll<HTMLButtonElement>('[data-rps-preset]').forEach((b) => {
        b.addEventListener('click', () => {
          if (this.destroyed) return;
          const next = b.dataset.rpsPreset as RpsPresetId | undefined;
          if (!next || !VALID_RPS_PRESETS.has(next)) return;
          this.rpsPreset = next;
          this.rpsLogNEnv = null;
          this.rpsVRelKms = null;
          uisfx.play('select');
          this.renderSubbar();
          void this.fetchRps();
        });
      });
      const nSlider = this.subbarEl.querySelector<HTMLInputElement>('[data-rps-nenv]');
      const nValEl = this.subbarEl.querySelector<HTMLElement>('[data-slot="rps-nenv-val"]');
      nSlider?.addEventListener('input', () => {
        if (this.destroyed) return;
        const lv = clampFinite(nSlider.value, -5.0, -1.5);
        if (lv === null) return;
        this.rpsLogNEnv = lv;
        nSlider.value = lv.toFixed(2);
        if (nValEl) nValEl.innerHTML = `${escapeHtml(fmtSci(Math.pow(10, lv), 2))} cm<sup>−3</sup>`;
        this.scheduleRpsFetch();
      });
      const vSlider = this.subbarEl.querySelector<HTMLInputElement>('[data-rps-vrel]');
      const vValEl = this.subbarEl.querySelector<HTMLElement>('[data-slot="rps-vrel-val"]');
      vSlider?.addEventListener('input', () => {
        if (this.destroyed) return;
        const vv = clampFinite(vSlider.value, 100, 2500);
        if (vv === null) return;
        this.rpsVRelKms = vv;
        vSlider.value = String(Math.round(vv));
        if (vValEl) vValEl.textContent = `${Math.round(vv)} km/s`;
        this.scheduleRpsFetch();
      });
      this.subbarEl.querySelector('[data-rps-reset]')?.addEventListener('click', () => {
        if (this.destroyed) return;
        this.rpsLogNEnv = null;
        this.rpsVRelKms = null;
        uisfx.play('click');
        void this.fetchRps();
      });
    } else {
      const bf = this.cavitiesData?.beta_fit;
      const betaSummary = bf
        ? `r_c = ${safeFixed(bf.rc_kpc, 1)} kpc, beta = ${safeFixed(bf.beta, 2)}, R^2 = ${safeFixed(bf.r2_log, 3)}`
        : 'Isothermal beta-model fit';
      const safeSigma = clampFinite(this.sigmaThresh, 2.0, 5.0) ?? 2.5;
      this.sigmaThresh = safeSigma;
      this.subbarEl.innerHTML = `
        <div class="sc-controls-row">
          <div class="sc-seg" role="group" aria-label="Cavity preset">
            <button type="button" class="sc-seg-btn ${this.cavityPreset === 'active' ? 'active' : ''}" aria-pressed="${this.cavityPreset === 'active' ? 'true' : 'false'}" data-cav-preset="active" data-cursor="pointer">Active Snapshot</button>
            <button type="button" class="sc-seg-btn ${this.cavityPreset === 'demo_cluster_cavities' ? 'active' : ''}" aria-pressed="${this.cavityPreset === 'demo_cluster_cavities' ? 'true' : 'false'}" data-cav-preset="demo_cluster_cavities" data-cursor="pointer">Demo Cavities</button>
          </div>
          <label class="sc-slider-group">
            <span>Threshold</span>
            <input type="range" min="2.0" max="5.0" step="0.1" value="${safeSigma.toFixed(1)}" aria-label="Cavity detection significance threshold in sigma" data-cav-sigma />
            <span class="sc-mono-val" data-slot="cav-sigma-val">${safeSigma.toFixed(1)} sigma</span>
          </label>
          <div class="sc-seg" role="group" aria-label="Residual mode">
            <button type="button" class="sc-seg-btn ${this.cavityResMode === 'sigma' ? 'active' : ''}" aria-pressed="${this.cavityResMode === 'sigma' ? 'true' : 'false'}" data-cav-res="sigma" data-cursor="pointer">Beta Sigma Map</button>
            <button type="button" class="sc-seg-btn ${this.cavityResMode === 'unsharp' ? 'active' : ''}" aria-pressed="${this.cavityResMode === 'unsharp' ? 'true' : 'false'}" data-cav-res="unsharp" data-cursor="pointer">Unsharp Mask</button>
          </div>
        </div>
        <div class="sc-controls-row">
          <span class="sc-panel-meta" data-slot="beta-fit-meta">${escapeHtml(betaSummary)}</span>
        </div>
      `;
      this.subbarEl.querySelectorAll<HTMLButtonElement>('[data-cav-preset]').forEach((b) => {
        b.addEventListener('click', () => {
          if (this.destroyed) return;
          const next = b.dataset.cavPreset as CavityPresetId | undefined;
          if (!next || !VALID_CAVITY_PRESETS.has(next)) return;
          this.cavityPreset = next;
          uisfx.play('select');
          this.renderSubbar();
          void this.fetchCavities();
        });
      });
      const sigSlider = this.subbarEl.querySelector<HTMLInputElement>('[data-cav-sigma]');
      const sigValEl = this.subbarEl.querySelector<HTMLElement>('[data-slot="cav-sigma-val"]');
      sigSlider?.addEventListener('input', () => {
        if (this.destroyed) return;
        const sv = clampFinite(sigSlider.value, 2.0, 5.0);
        if (sv === null) return;
        this.sigmaThresh = sv;
        sigSlider.value = sv.toFixed(1);
        if (sigValEl) sigValEl.textContent = `${this.sigmaThresh.toFixed(1)} sigma`;
        if (this.cavDebounceTimer !== null) safeClearTimeout(this.cavDebounceTimer);
        this.cavDebounceTimer = safeScheduleTimeout(() => {
          this.cavDebounceTimer = null;
          if (this.destroyed || !this.openState) return;
          void this.fetchCavities();
        }, 70);
      });
      this.subbarEl.querySelectorAll<HTMLButtonElement>('[data-cav-res]').forEach((b) => {
        b.addEventListener('click', () => {
          if (this.destroyed) return;
          const next = b.dataset.cavRes;
          if (next !== 'sigma' && next !== 'unsharp') return;
          this.cavityResMode = next;
          uisfx.play('select');
          this.renderSubbar();
          this.drawActiveCanvases();
        });
      });
    }
  }

  private scheduleRpsFetch(): void {
    if (this.rpsDebounceTimer !== null) {
      safeClearTimeout(this.rpsDebounceTimer);
    }
    this.rpsDebounceTimer = safeScheduleTimeout(() => {
      this.rpsDebounceTimer = null;
      if (this.destroyed || !this.openState) return;
      void this.fetchRps();
    }, 75);
  }

  private async ensureActiveTabData(): Promise<void> {
    if (this.destroyed) return;
    this.errorMsg = null;
    if (this.activeTab === 'shocks') {
      if (this.shocksData && !this.pendingShocksRefresh) {
        this.renderBody();
      } else {
        this.pendingShocksRefresh = false;
        await this.fetchShocks();
      }
    } else if (this.activeTab === 'rps') {
      if (this.rpsData && !this.pendingRpsRefresh) {
        this.renderBody();
      } else {
        this.pendingRpsRefresh = false;
        await this.fetchRps();
      }
    } else {
      if (this.cavitiesData && !this.pendingCavRefresh) {
        this.renderBody();
      } else {
        this.pendingCavRefresh = false;
        await this.fetchCavities();
      }
    }
  }

  private async fetchShocks(): Promise<void> {
    if (this.destroyed) return;
    this.pendingShocksRefresh = false;
    this.abortPendingRequests();
    const controller = new AbortController();
    this.fetchAbortController = controller;
    this.inflightTab = 'shocks';
    const seq = this.reqSeq;
    this.errorMsg = null;
    this.setBusy(true);
    if (!this.shocksData) this.renderBody();
    try {
      const res = await fetch(`${API_BASE}/api/shocks/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          preset: this.shocksPreset,
          exclude_cold_ism: this.excludeColdIsm,
          map_size: 96,
        }),
        signal: controller.signal,
      });
      if (this.destroyed || controller.signal.aborted || seq !== this.reqSeq) return;
      if (!res.ok) throw new Error(await readApiErrorMessage(res));
      const data: unknown = await res.json();
      if (this.destroyed || controller.signal.aborted || seq !== this.reqSeq) return;
      if (!isValidShockResult(data)) {
        throw new Error('Invalid shock analysis response');
      }
      this.shocksData = data;
      if (this.sourcePillEl) this.sourcePillEl.textContent = String(data.source_label ?? '');
      this.renderBody();
    } catch (err) {
      if (this.destroyed || controller.signal.aborted || seq !== this.reqSeq) return;
      this.pendingShocksRefresh = true;
      this.errorMsg = err instanceof Error ? err.message : String(err);
      this.renderBody();
    } finally {
      if (this.fetchAbortController === controller) {
        this.fetchAbortController = null;
        this.inflightTab = null;
        this.setBusy(false);
      }
    }
  }

  private async fetchRps(): Promise<void> {
    if (this.destroyed) return;
    if (this.rpsDebounceTimer !== null) {
      safeClearTimeout(this.rpsDebounceTimer);
      this.rpsDebounceTimer = null;
    }
    this.pendingRpsRefresh = false;
    this.abortPendingRequests();
    const controller = new AbortController();
    this.fetchAbortController = controller;
    this.inflightTab = 'rps';
    const seq = this.reqSeq;
    this.errorMsg = null;
    this.setBusy(true);
    if (!this.rpsData) this.renderBody();
    try {
      const payload: Record<string, unknown> = {
        preset: this.rpsPreset,
        radial_bins: 24,
      };
      if (this.rpsLogNEnv !== null && Number.isFinite(this.rpsLogNEnv)) {
        payload.n_env_cm3 = Math.pow(10, clampFinite(this.rpsLogNEnv, -5.0, -1.5) ?? -2.6);
      }
      if (this.rpsVRelKms !== null && Number.isFinite(this.rpsVRelKms)) {
        payload.v_rel_kms = clampFinite(this.rpsVRelKms, 100, 2500) ?? 1150;
      }
      const res = await fetch(`${API_BASE}/api/rps/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (this.destroyed || controller.signal.aborted || seq !== this.reqSeq) return;
      if (!res.ok) throw new Error(await readApiErrorMessage(res));
      const data: unknown = await res.json();
      if (this.destroyed || controller.signal.aborted || seq !== this.reqSeq) return;
      if (!isValidRpsResult(data)) {
        throw new Error('Invalid RPS analysis response');
      }
      this.rpsData = data;
      if (this.sourcePillEl) this.sourcePillEl.textContent = String(data.source_label ?? '');
      if (this.rpsLogNEnv === null || this.rpsVRelKms === null) {
        this.renderSubbar();
      }
      this.renderBody();
    } catch (err) {
      if (this.destroyed || controller.signal.aborted || seq !== this.reqSeq) return;
      this.pendingRpsRefresh = true;
      this.errorMsg = err instanceof Error ? err.message : String(err);
      this.renderBody();
    } finally {
      if (this.fetchAbortController === controller) {
        this.fetchAbortController = null;
        this.inflightTab = null;
        this.setBusy(false);
      }
    }
  }

  private async fetchCavities(): Promise<void> {
    if (this.destroyed) return;
    if (this.cavDebounceTimer !== null) {
      safeClearTimeout(this.cavDebounceTimer);
      this.cavDebounceTimer = null;
    }
    this.pendingCavRefresh = false;
    this.abortPendingRequests();
    const controller = new AbortController();
    this.fetchAbortController = controller;
    this.inflightTab = 'cavities';
    const seq = this.reqSeq;
    this.errorMsg = null;
    this.setBusy(true);
    if (!this.cavitiesData) this.renderBody();
    try {
      const res = await fetch(`${API_BASE}/api/xray/cavities`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          preset: this.cavityPreset,
          sigma_thresh: clampFinite(this.sigmaThresh, 2.0, 5.0) ?? 2.5,
          map_size: 128,
        }),
        signal: controller.signal,
      });
      if (this.destroyed || controller.signal.aborted || seq !== this.reqSeq) return;
      if (!res.ok) throw new Error(await readApiErrorMessage(res));
      const data: unknown = await res.json();
      if (this.destroyed || controller.signal.aborted || seq !== this.reqSeq) return;
      if (!isValidCavityResult(data)) {
        throw new Error('Invalid X-ray cavity response');
      }
      this.cavitiesData = data;
      if (this.sourcePillEl) this.sourcePillEl.textContent = String(data.source_label ?? '');
      const metaEl = this.subbarEl?.querySelector('[data-slot="beta-fit-meta"]');
      if (metaEl) {
        metaEl.textContent = `r_c = ${safeFixed(data.beta_fit.rc_kpc, 1)} kpc, beta = ${safeFixed(data.beta_fit.beta, 2)}, R^2 = ${safeFixed(data.beta_fit.r2_log, 3)}`;
      }
      this.renderBody();
    } catch (err) {
      if (this.destroyed || controller.signal.aborted || seq !== this.reqSeq) return;
      this.pendingCavRefresh = true;
      this.errorMsg = err instanceof Error ? err.message : String(err);
      this.renderBody();
    } finally {
      if (this.fetchAbortController === controller) {
        this.fetchAbortController = null;
        this.inflightTab = null;
        this.setBusy(false);
      }
    }
  }

  private renderBody(): void {
    if (this.errorMsg) {
      this.bodyEl.innerHTML = `<div class="sc-status-banner" role="alert" aria-live="polite">Analysis error: ${escapeHtml(this.errorMsg)}</div>`;
      return;
    }

    if (this.activeTab === 'shocks') {
      const d = this.shocksData;
      if (!d) {
        this.bodyEl.innerHTML = renderSkeletonCardStack({
          label: 'Computing 3D Rankine-Hugoniot shock surfaces and Kang+07 dissipation',
          cards: [
            { titleWidth: 46, lineWidths: [82, 66] },
            { titleWidth: 54, lineWidths: [76, 62] },
            { titleWidth: 42, lineWidths: [88, 70] },
          ],
        });
        return;
      }
      if (this.sourcePillEl) this.sourcePillEl.textContent = String(d.source_label ?? '');
      this.bodyEl.innerHTML = `
        <div class="sc-kpi-row">
          <div class="sc-kpi-card">
            <span class="sc-kpi-k">${formatMathHtml('Total Dissipation E_diss')}</span>
            <div class="sc-kpi-v-row"><span class="sc-kpi-v">${formatMathHtml(`${fmtSci(d.e_diss_total_erg_s)} erg/s`)}</span></div>
            <span class="sc-kpi-sub">${safeRoundLocale(d.num_shock_cells, '0')} shock cells (${safePct(d.shock_volume_fraction, 2)} vol)</span>
          </div>
          <div class="sc-kpi-card">
            <span class="sc-kpi-k">${formatMathHtml('Internal Shocks (1.3 ≤ M < 5)')}</span>
            <div class="sc-kpi-v-row"><span class="sc-kpi-v">${safePct(d.f_internal, 1)}</span></div>
            <span class="sc-kpi-sub">${formatMathHtml(`${fmtSci(d.e_diss_internal_erg_s)} erg/s`)} (${safeRoundLocale(d.num_internal_cells, '0')} cells)</span>
          </div>
          <div class="sc-kpi-card">
            <span class="sc-kpi-k">${formatMathHtml('Virial Accretion (M ≥ 5)')}</span>
            <div class="sc-kpi-v-row"><span class="sc-kpi-v">${safePct(d.f_accretion, 1)}</span></div>
            <span class="sc-kpi-sub">${formatMathHtml(`${fmtSci(d.e_diss_accretion_erg_s)} erg/s`)} (${safeRoundLocale(d.num_accretion_cells, '0')} cells)</span>
          </div>
          <div class="sc-kpi-card">
            <span class="sc-kpi-k">${formatMathHtml('Peak Mach / Mean v_s')}</span>
            <div class="sc-kpi-v-row"><span class="sc-kpi-v">${formatMathHtml(`M = ${safeFixed(d.mach_peak, 2)}`)}</span></div>
            <span class="sc-kpi-sub">${formatMathHtml(`Mean v_s ${safeRoundLocale(d.v_shock_mean_kms, '—')} km/s`)}, CR eff ${safePct(d.mean_cr_efficiency, 1)}</span>
          </div>
        </div>
        <div class="sc-split-main">
          <div class="sc-panel">
            <div class="sc-panel-head">
              <span class="sc-panel-title">${formatMathHtml('Kang+07 Shock Dissipation Spectrum dE_diss / d log10 M_s')}</span>
              <span class="sc-panel-meta">${safeFixed(d.elapsed_ms, 1, '0.0')} ms</span>
            </div>
            <div class="sc-canvas-wrap">
              <canvas role="img" class="sc-canvas" data-canvas="shock-spectrum" data-cursor="crosshair" aria-label="Shocks Cavities shock spectrum plot"></canvas>
            </div>
          </div>
          <div class="sc-panel">
            <div class="sc-panel-head">
              <span class="sc-panel-title">2D Projected Shock-Surface ${this.shockMapMode === 'mach' ? 'Mach Number' : 'Dissipation Flux'}</span>
              <span class="sc-panel-meta">&plusmn;${safeFixed(d.half_extent_kpc, 0)} kpc</span>
            </div>
            <div class="sc-canvas-wrap">
              <canvas role="img" class="sc-canvas" data-canvas="shock-map" data-cursor="crosshair" aria-label="Shocks Cavities shock 2D spatial map plot"></canvas>
            </div>
          </div>
        </div>
      `;
    } else if (this.activeTab === 'rps') {
      const d = this.rpsData;
      if (!d) {
        this.bodyEl.innerHTML = renderSkeletonCardStack({
          label: 'Computing Gunn and Gott (1972) ram-pressure stripping profile',
          cards: [
            { titleWidth: 48, lineWidths: [80, 64] },
            { titleWidth: 56, lineWidths: [74, 60] },
            { titleWidth: 40, lineWidths: [84, 68] },
          ],
        });
        return;
      }
      if (this.sourcePillEl) this.sourcePillEl.textContent = String(d.source_label ?? '');
      const pillClass =
        Number.isFinite(d.jellyfish_score) && d.jellyfish_score >= 55
          ? 'is-jellyfish'
          : Number.isFinite(d.jellyfish_score) && d.jellyfish_score >= 25
            ? 'is-mild'
            : 'is-unstripped';
      const safeProfile = Array.isArray(d.radial_profile) ? d.radial_profile : [];
      const rowsHtml = safeProfile
        .filter((_, idx) => idx % 2 === 0)
        .map((b) => {
          const ratioStr =
            typeof b.p_ram_over_p_rest === 'number' && Number.isFinite(b.p_ram_over_p_rest)
              ? b.p_ram_over_p_rest >= 100
                ? '>100'
                : b.p_ram_over_p_rest.toFixed(2)
              : '—';
          return `
          <tr>
            <td>${safeFixed(b.r_mid_kpc, 1)}</td>
            <td>${fmtSci(b.sigma_star_msun_kpc2, 1)}</td>
            <td>${fmtSci(b.sigma_gas_msun_kpc2, 1)}</td>
            <td>${fmtSci(b.p_rest_dyn_cm2, 1)}</td>
            <td>${ratioStr}</td>
          </tr>
        `;
        })
        .join('');
      this.bodyEl.innerHTML = `
        <div class="sc-kpi-row">
          <div class="sc-kpi-card">
            <span class="sc-kpi-k">${formatMathHtml('Stripping Radius R_strip')}</span>
            <div class="sc-kpi-v-row"><span class="sc-kpi-v">${safeFixed(d.r_strip_kpc, 2)} kpc</span></div>
            <span class="sc-kpi-sub">${formatMathHtml(`Disk gas R_90 = ${safeFixed(d.r90_gas_kpc, 1)} kpc`)}</span>
          </div>
          <div class="sc-kpi-card">
            <span class="sc-kpi-k">${formatMathHtml('Stripped Gas Fraction f_strip')}</span>
            <div class="sc-kpi-v-row"><span class="sc-kpi-v">${safePct(d.f_strip, 1)}</span></div>
            <span class="sc-kpi-sub">${formatMathHtml(`M_disk,gas ${fmtSci(d.total_disk_gas_mass_msun, 2)} Msun`)}</span>
          </div>
          <div class="sc-kpi-card">
            <span class="sc-kpi-k">${formatMathHtml('Ambient Ram Pressure P_ram')}</span>
            <div class="sc-kpi-v-row"><span class="sc-kpi-v">${fmtSci(d.p_ram_dyn_cm2, 2)}</span></div>
            <span class="sc-kpi-sub">${formatMathHtml(`dyn cm^-2 (n=${fmtSci(d.n_env_cm3, 1)}, v=${safeRoundLocale(d.v_rel_kms, '—')} km/s)`)}</span>
          </div>
          <div class="sc-kpi-card">
            <span class="sc-kpi-k">Jellyfish RPS Score</span>
            <div class="sc-kpi-v-row">
              <span class="sc-kpi-v">${safeFixed(d.jellyfish_score, 0)} / 100</span>
              <span class="sc-pill ${pillClass}">${escapeHtml(String(d.jellyfish_class ?? ''))}</span>
            </div>
            <span class="sc-kpi-sub">Tail align cos = ${safeFixed(d.tail_alignment_cos, 2)} (${safeFixed(d.tail_alignment_deg, 0)}°)</span>
          </div>
        </div>
        <div class="sc-split-main">
          <div class="sc-panel">
            <div class="sc-panel-head">
              <span class="sc-panel-title">Gunn &amp; Gott (1972) Restoring Pressure vs Ram Pressure</span>
              <span class="sc-panel-meta">${formatMathHtml(`R_strip = ${safeFixed(d.r_strip_kpc, 2)} kpc`)}</span>
            </div>
            <div class="sc-canvas-wrap">
              <canvas role="img" class="sc-canvas" data-canvas="rps-profile" data-cursor="crosshair" aria-label="Shocks Cavities rps profile plot"></canvas>
            </div>
          </div>
          <div class="sc-right-col">
            <div class="sc-panel" style="flex: 1.15 1 0;">
              <div class="sc-panel-head">
                <span class="sc-panel-title">${formatMathHtml('Gas-Tail Dipole vs Downwind (−v_rel) Compass')}</span>
                <span class="sc-panel-meta">offset ${safeFixed(d.tail_offset_kpc, 1)} kpc</span>
              </div>
              <div class="sc-canvas-wrap">
                <canvas role="img" class="sc-canvas" data-canvas="rps-compass" data-cursor="crosshair" aria-label="Shocks Cavities rps compass plot"></canvas>
              </div>
            </div>
            <div class="sc-table-wrap" style="flex: 0.9 1 0;">
              <table class="sc-table">
                <thead>
                  <tr>
                    <th>${formatMathHtml('R (kpc)')}</th>
                    <th>${formatMathHtml('Sigma_*')}</th>
                    <th>${formatMathHtml('Sigma_gas')}</th>
                    <th>${formatMathHtml('P_rest')}</th>
                    <th>${formatMathHtml('P_ram/P_rest')}</th>
                  </tr>
                </thead>
                <tbody>${rowsHtml}</tbody>
              </table>
            </div>
          </div>
        </div>
      `;
    } else {
      const d = this.cavitiesData;
      if (!d) {
        this.bodyEl.innerHTML = renderSkeletonCardStack({
          label: 'Fitting azimuthal beta-model and detecting AGN X-ray cavities',
          cards: [
            { titleWidth: 50, lineWidths: [84, 66] },
            { titleWidth: 44, lineWidths: [76, 58] },
            { titleWidth: 58, lineWidths: [80, 68] },
          ],
        });
        return;
      }
      if (this.sourcePillEl) this.sourcePillEl.textContent = String(d.source_label ?? '');
      const safeCavities = Array.isArray(d.cavities) ? d.cavities : [];
      const cavRows =
        safeCavities.length > 0
          ? safeCavities
              .map(
                (c) => `
                <tr>
                  <td><span class="sc-cav-id">${escapeHtml(String(c.id ?? ''))}</span></td>
                  <td>(${typeof c.x_c_kpc === 'number' && Number.isFinite(c.x_c_kpc) && c.x_c_kpc >= 0 ? '+' : ''}${safeFixed(c.x_c_kpc, 1)}, ${typeof c.y_c_kpc === 'number' && Number.isFinite(c.y_c_kpc) && c.y_c_kpc >= 0 ? '+' : ''}${safeFixed(c.y_c_kpc, 1)})</td>
                  <td>${safeFixed(c.r_cav_kpc, 1)}</td>
                  <td>(${safeFixed(c.a_kpc, 1)}, ${safeFixed(c.b_kpc, 1)})</td>
                  <td>${fmtSci(c.volume_kpc3, 2)}</td>
                  <td>${fmtSci(c.p_th_erg_cm3, 2)}</td>
                  <td>${fmtSci(c.enthalpy_4pv_erg, 2)}</td>
                  <td>${safeFixed(c.t_age_myr, 1)}</td>
                  <td>${fmtSci(c.jet_power_erg_s, 2)}</td>
                  <td>-${safeFixed(c.sigma_peak, 1)}&sigma;</td>
                </tr>
              `,
              )
              .join('')
          : `<tr><td colspan="10" style="text-align:center;color:var(--text-muted);padding:12px;">No cavities detected below -${safeFixed(d.sigma_thresh, 1)} sigma threshold. Try lowering threshold.</td></tr>`;

      this.bodyEl.innerHTML = `
        <div class="sc-kpi-row">
          <div class="sc-kpi-card">
            <span class="sc-kpi-k">Detected AGN Cavities</span>
            <div class="sc-kpi-v-row"><span class="sc-kpi-v">${safeCavities.length} bubbles</span></div>
            <span class="sc-kpi-sub">${formatMathHtml(`Threshold < −${safeFixed(d.sigma_thresh, 1)} sigma (${safeFixed(d.map_size, 0)}×${safeFixed(d.map_size, 0)} map)`)}</span>
          </div>
          <div class="sc-kpi-card">
            <span class="sc-kpi-k">${formatMathHtml('Total Enthalpy E_cav = 4PV')}</span>
            <div class="sc-kpi-v-row"><span class="sc-kpi-v">${fmtSci(d.total_enthalpy_erg, 2)} erg</span></div>
            <span class="sc-kpi-sub">${formatMathHtml('Relativistic plasma gamma = 4/3')}</span>
          </div>
          <div class="sc-kpi-card">
            <span class="sc-kpi-k">Total Mechanical Jet Power</span>
            <div class="sc-kpi-v-row"><span class="sc-kpi-v">${formatMathHtml(`${fmtSci(d.total_jet_power_erg_s, 2)} erg/s`)}</span></div>
            <span class="sc-kpi-sub">${formatMathHtml('Sound-crossing age t_cs = R / c_s')}</span>
          </div>
          <div class="sc-kpi-card">
            <span class="sc-kpi-k">Azimuthal Beta-Model Fit</span>
            <div class="sc-kpi-v-row"><span class="sc-kpi-v">${formatMathHtml(`r_c=${safeFixed(d.beta_fit?.rc_kpc, 1)} kpc`)}</span></div>
            <span class="sc-kpi-sub">${formatMathHtml(`beta = ${safeFixed(d.beta_fit?.beta, 2)}, R^2 = ${safeFixed(d.beta_fit?.r2_log, 3)}`)}</span>
          </div>
        </div>
        <div class="sc-cav-layout">
          <div class="sc-cav-maps">
            <div class="sc-panel">
              <div class="sc-panel-head">
                <span class="sc-panel-title">${formatMathHtml('Soft X-Ray Surface Brightness S_X (0.5-2 keV)')}</span>
                <span class="sc-panel-meta">&plusmn;${safeFixed(d.half_extent_kpc, 0)} kpc</span>
              </div>
              <div class="sc-canvas-wrap">
                <canvas role="img" class="sc-canvas" data-canvas="cav-raw" data-cursor="crosshair" aria-label="Shocks Cavities cav raw plot"></canvas>
              </div>
            </div>
            <div class="sc-panel">
              <div class="sc-panel-head">
                <span class="sc-panel-title">${this.cavityResMode === 'sigma' ? formatMathHtml('Beta-Model Residual Significance (S_X − S_beta) / sigma') : 'Unsharp-Masked Residual Map'}</span>
                <span class="sc-panel-meta">Cavity contours &lt; &minus;${safeFixed(d.sigma_thresh, 1)}&sigma;</span>
              </div>
              <div class="sc-canvas-wrap">
                <canvas role="img" class="sc-canvas" data-canvas="cav-residual" data-cursor="crosshair" aria-label="Shocks Cavities cav residual plot"></canvas>
              </div>
            </div>
          </div>
          <div class="sc-table-wrap">
            <table class="sc-table">
              <thead>
                <tr>
                  <th>ID</th>
                  <th>Centroid (x, y) kpc</th>
                  <th>${formatMathHtml('R_cav (kpc)')}</th>
                  <th>(a, b) kpc</th>
                  <th>${formatMathHtml('Vol (kpc^3)')}</th>
                  <th>${formatMathHtml('P_th (erg/cm^3)')}</th>
                  <th>${formatMathHtml('E_cav = 4PV (erg)')}</th>
                  <th>${formatMathHtml('t_age (Myr)')}</th>
                  <th>${formatMathHtml('P_cav (erg/s)')}</th>
                  <th>Peak Sig</th>
                </tr>
              </thead>
              <tbody>${cavRows}</tbody>
            </table>
          </div>
        </div>
      `;
    }

    this.scheduleDraw();
  }

  private drawActiveCanvases(): void {
    if (!this.openState) return;
    if (this.activeTab === 'shocks' && this.shocksData) {
      const specCanvas = this.bodyEl.querySelector<HTMLCanvasElement>('[data-canvas="shock-spectrum"]');
      const mapCanvas = this.bodyEl.querySelector<HTMLCanvasElement>('[data-canvas="shock-map"]');
      if (specCanvas) this.drawShockSpectrum(specCanvas, this.shocksData);
      if (mapCanvas) this.drawShockMap(mapCanvas, this.shocksData);
    } else if (this.activeTab === 'rps' && this.rpsData) {
      const profCanvas = this.bodyEl.querySelector<HTMLCanvasElement>('[data-canvas="rps-profile"]');
      const compCanvas = this.bodyEl.querySelector<HTMLCanvasElement>('[data-canvas="rps-compass"]');
      if (profCanvas) this.drawRpsProfile(profCanvas, this.rpsData);
      if (compCanvas) this.drawRpsCompass(compCanvas, this.rpsData);
    } else if (this.activeTab === 'cavities' && this.cavitiesData) {
      const rawCanvas = this.bodyEl.querySelector<HTMLCanvasElement>('[data-canvas="cav-raw"]');
      const resCanvas = this.bodyEl.querySelector<HTMLCanvasElement>('[data-canvas="cav-residual"]');
      if (rawCanvas) this.drawCavityRawMap(rawCanvas, this.cavitiesData);
      if (resCanvas) this.drawCavityResidualMap(resCanvas, this.cavitiesData);
    }
  }

  private setupCanvas(canvas: HTMLCanvasElement): { ctx: CanvasRenderingContext2D; w: number; h: number } | null {
    if (!canvas || typeof canvas.getBoundingClientRect !== 'function') return null;
    const rect = canvas.getBoundingClientRect();
    const rawW = Number.isFinite(rect.width) ? rect.width : 0;
    const rawH = Number.isFinite(rect.height) ? rect.height : 0;
    const w = Math.max(120, Math.floor(rawW));
    const h = Math.max(100, Math.floor(rawH));
    const rawDpr = typeof window !== 'undefined' ? window.devicePixelRatio : 1;
    const dpr = Number.isFinite(rawDpr) && rawDpr > 0 ? Math.min(2, rawDpr) : 1;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w, h };
  }

  private drawShockSpectrum(canvas: HTMLCanvasElement, data: ShockAnalysisResult): void {
    const sc = this.setupCanvas(canvas);
    if (!sc) return;
    const { ctx, w, h } = sc;
    const light = this.isLightTheme();
    const bg = light ? '#fcfbf7' : '#090c13';
    const gridCol = light ? 'rgba(17,19,24,0.09)' : 'rgba(255,255,255,0.08)';
    const axisCol = light ? 'rgba(17,19,24,0.45)' : 'rgba(255,255,255,0.35)';
    const textCol = light ? '#1f2430' : '#d6deec';
    const mutedCol = light ? '#555d72' : '#8b97ae';

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    const padL = 56;
    const padR = 18;
    const padT = 22;
    const padB = 38;
    const pw = Math.max(40, w - padL - padR);
    const ph = Math.max(40, h - padT - padB);

    const bins = Array.isArray(data.spectrum) ? data.spectrum : [];
    if (bins.length === 0) return;

    const xMin = 0.1;
    const xMax = 1.9;
    const xOf = (lm: number) => padL + ((lm - xMin) / (xMax - xMin)) * pw;

    let minLogDe = Infinity;
    let maxLogDe = -Infinity;
    for (const b of bins) {
      if (b && typeof b.de_dlogm_erg_s === 'number' && Number.isFinite(b.de_dlogm_erg_s) && b.de_dlogm_erg_s > 0) {
        const ly = Math.log10(b.de_dlogm_erg_s);
        if (Number.isFinite(ly)) {
          if (ly < minLogDe) minLogDe = ly;
          if (ly > maxLogDe) maxLogDe = ly;
        }
      }
    }
    const hasPositiveDe = Number.isFinite(minLogDe) && Number.isFinite(maxLogDe);
    const yMax = hasPositiveDe ? Math.ceil(maxLogDe + 0.5) : 45;
    const yMin = hasPositiveDe ? Math.max(yMax - 5.5, Math.floor(minLogDe - 0.5)) : 38;
    const ySpan = Math.max(0.5, yMax - yMin);
    const yOf = (ly: number) => padT + (1 - (ly - yMin) / ySpan) * ph;

    // Shaded regimes: Internal (M < 5) vs External Accretion (M >= 5)
    const xSplit = xOf(Math.log10(5.0));
    ctx.fillStyle = light ? 'rgba(245, 158, 11, 0.08)' : 'rgba(245, 158, 11, 0.09)';
    ctx.fillRect(padL, padT, Math.max(0, xSplit - padL), ph);
    ctx.fillStyle = light ? 'rgba(168, 85, 247, 0.08)' : 'rgba(168, 85, 247, 0.11)';
    ctx.fillRect(xSplit, padT, Math.max(0, padL + pw - xSplit), ph);

    // Grid lines
    ctx.strokeStyle = gridCol;
    ctx.lineWidth = 1;
    const yStep = Math.max(1, Math.ceil(ySpan / MAX_AXIS_TICKS));
    let yTicks = 0;
    for (let yt = Math.ceil(yMin); yt <= Math.floor(yMax) && yTicks < MAX_AXIS_TICKS; yt += yStep) {
      yTicks += 1;
      const py = yOf(yt);
      ctx.beginPath();
      ctx.moveTo(padL, py);
      ctx.lineTo(padL + pw, py);
      ctx.stroke();
      ctx.fillStyle = mutedCol;
      ctx.font = `10px ${UI_MONO}`;
      drawMathText(ctx, `10^{${yt}}`, padL - 6, py, { align: 'right', baseline: 'middle' });
    }

    const machTicks = [1.5, 2, 3, 5, 10, 20, 50];
    for (const mt of machTicks) {
      const lm = Math.log10(mt);
      if (lm < xMin || lm > xMax) continue;
      const px = xOf(lm);
      ctx.beginPath();
      ctx.moveTo(px, padT);
      ctx.lineTo(px, padT + ph);
      ctx.stroke();
      ctx.fillStyle = mutedCol;
      ctx.font = `10px ${UI_MONO}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(String(mt), px, padT + ph + 5);
    }

    // M = 5 split divider
    ctx.save();
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = light ? '#7c3aed' : '#c084fc';
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.moveTo(xSplit, padT);
    ctx.lineTo(xSplit, padT + ph);
    ctx.stroke();
    ctx.restore();

    // Background Mach cell-count histogram bars (subtle)
    let maxCnt = 1;
    for (const b of bins) {
      if (b && Number.isFinite(b.cell_count) && b.cell_count > maxCnt) {
        maxCnt = b.cell_count;
      }
    }
    for (const b of bins) {
      if (!b || !Number.isFinite(b.cell_count) || b.cell_count <= 0) continue;
      if (!Number.isFinite(b.log_mach_min) || !Number.isFinite(b.log_mach_max)) continue;
      const bx0 = xOf(b.log_mach_min) + 1;
      const bx1 = xOf(b.log_mach_max) - 1;
      const bh = (b.cell_count / maxCnt) * (ph * 0.42);
      ctx.fillStyle =
        b.regime === 'internal'
          ? light
            ? 'rgba(217, 119, 6, 0.22)'
            : 'rgba(251, 191, 36, 0.24)'
          : light
            ? 'rgba(124, 58, 237, 0.22)'
            : 'rgba(192, 132, 252, 0.26)';
      ctx.fillRect(bx0, padT + ph - bh, Math.max(2, bx1 - bx0), bh);
    }

    // Differential dissipation curve dE_diss / dlog10(M_s)
    ctx.beginPath();
    let started = false;
    for (const b of bins) {
      if (!b || !Number.isFinite(b.de_dlogm_erg_s) || b.de_dlogm_erg_s <= 0 || !Number.isFinite(b.log_mach_center)) continue;
      const px = xOf(b.log_mach_center);
      const py = yOf(Math.log10(b.de_dlogm_erg_s));
      if (!started) {
        ctx.moveTo(px, py);
        started = true;
      } else {
        ctx.lineTo(px, py);
      }
    }
    ctx.strokeStyle = light ? '#c2410c' : '#fb923c';
    ctx.lineWidth = 2.4;
    ctx.stroke();

    // Points colored by regime
    for (const b of bins) {
      if (!b || !Number.isFinite(b.de_dlogm_erg_s) || b.de_dlogm_erg_s <= 0 || !Number.isFinite(b.log_mach_center)) continue;
      const px = xOf(b.log_mach_center);
      const py = yOf(Math.log10(b.de_dlogm_erg_s));
      ctx.beginPath();
      ctx.arc(px, py, 3.6, 0, Math.PI * 2);
      ctx.fillStyle = b.regime === 'internal' ? (light ? '#d97706' : '#fbbf24') : light ? '#7c3aed' : '#c084fc';
      ctx.fill();
      ctx.strokeStyle = bg;
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }

    // Axes frame
    ctx.strokeStyle = axisCol;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, pw, ph);

    // Regime labels
    ctx.font = `600 10px ${UI_SANS}`;
    ctx.fillStyle = light ? '#b45309' : '#fcd34d';
    drawMathText(ctx, 'Internal Feedback / Merger (M < 5)', padL + 7, padT + 6, { align: 'left', baseline: 'top' });

    ctx.fillStyle = light ? '#6d28d9' : '#d8b4fe';
    drawMathText(ctx, 'Virial Accretion (M ≥ 5)', padL + pw - 7, padT + 6, { align: 'right', baseline: 'top' });

    // Axis titles
    ctx.fillStyle = textCol;
    ctx.font = `600 10.5px ${UI_SANS}`;
    drawMathText(ctx, 'Rankine-Hugoniot Shock Mach Number M_s', padL + pw * 0.5, h - 4, {
      align: 'center',
      baseline: 'bottom',
    });

    ctx.save();
    ctx.translate(13, padT + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'dE_diss / d log_10 M_s [erg s^-1]', 0, 0, { align: 'center', baseline: 'top' });
    ctx.restore();
  }

  private drawShockMap(canvas: HTMLCanvasElement, data: ShockAnalysisResult): void {
    const sc = this.setupCanvas(canvas);
    if (!sc) return;
    const { ctx, w, h } = sc;
    const light = this.isLightTheme();
    const bg = light ? '#fcfbf7' : '#090c13';
    const textCol = light ? '#1f2430' : '#d6deec';
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    const n = data.map_size;
    const vals = this.shockMapMode === 'mach' ? data.mach_map : data.ediss_map;
    if (!isSafeMapDim(n) || !Array.isArray(vals) || vals.length < n * n) return;

    const pad = 12;
    const cbarW = 14;
    const cbarGap = 44;
    const side = Math.max(80, Math.min(w - pad * 2 - cbarGap, h - pad * 2));
    const ox = Math.floor((w - side - cbarGap) * 0.5);
    const oy = Math.floor((h - side) * 0.5);

    let vmin = Infinity;
    let vmax = -Infinity;
    for (let i = 0; i < vals.length; i++) {
      const v = vals[i];
      if (v > 0 && Number.isFinite(v)) {
        if (v < vmin) vmin = v;
        if (v > vmax) vmax = v;
      }
    }
    if (!Number.isFinite(vmin)) {
      vmin = 1;
      vmax = 10;
    }
    if (this.shockMapMode === 'mach') {
      vmin = 1.0;
      vmax = Math.max(6.0, Math.min(20.0, vmax));
    } else if (vmax <= vmin) {
      vmax = vmin + 2;
    }

    const off = document.createElement('canvas');
    off.width = n;
    off.height = n;
    const octx = off.getContext('2d');
    if (!octx) return;
    const img = octx.createImageData(n, n);
    const cmap = this.shockMapMode === 'mach' ? CMAP_PLASMA : CMAP_MAGMA;

    for (let y = 0; y < n; y++) {
      const srcY = n - 1 - y;
      for (let x = 0; x < n; x++) {
        const v = vals[srcY * n + x];
        const idx = (y * n + x) * 4;
        if (!Number.isFinite(v) || v <= 0) {
          img.data[idx] = light ? 242 : 10;
          img.data[idx + 1] = light ? 240 : 14;
          img.data[idx + 2] = light ? 234 : 24;
          img.data[idx + 3] = 255;
        } else {
          const t =
            this.shockMapMode === 'mach'
              ? Math.log10(Math.max(1, v)) / Math.log10(Math.max(2, vmax))
              : (v - vmin) / Math.max(1e-6, vmax - vmin);
          const [r, g, b] = sampleRgb(cmap, t);
          img.data[idx] = r;
          img.data[idx + 1] = g;
          img.data[idx + 2] = b;
          img.data[idx + 3] = 255;
        }
      }
    }
    octx.putImageData(img, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(off, ox, oy, side, side);

    ctx.strokeStyle = light ? 'rgba(17,19,24,0.28)' : 'rgba(255,255,255,0.22)';
    ctx.lineWidth = 1;
    ctx.strokeRect(ox, oy, side, side);

    // Colorbar
    const cx = ox + side + 10;
    for (let py = 0; py < side; py++) {
      const t = 1 - py / Math.max(1, side - 1);
      const [r, g, b] = sampleRgb(cmap, t);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(cx, oy + py, cbarW, 1.5);
    }
    ctx.strokeRect(cx, oy, cbarW, side);

    ctx.fillStyle = textCol;
    ctx.font = `10px ${UI_MONO}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(this.shockMapMode === 'mach' ? `M=${vmax.toFixed(0)}` : vmax.toFixed(1), cx + cbarW + 4, oy);
    ctx.textBaseline = 'bottom';
    ctx.fillText(this.shockMapMode === 'mach' ? 'M=1' : vmin.toFixed(1), cx + cbarW + 4, oy + side);

    // Scale bar
    const ext = Number.isFinite(data.half_extent_kpc) && data.half_extent_kpc > 0 ? data.half_extent_kpc : 100;
    const barKpc = ext >= 400 ? 300 : 100;
    const barPx = (barKpc / (2 * ext)) * side;
    ctx.fillStyle = 'rgba(0,0,0,0.58)';
    ctx.fillRect(ox + 8, oy + side - 22, barPx + 14, 16);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(ox + 14, oy + side - 11);
    ctx.lineTo(ox + 14 + barPx, oy + side - 11);
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.font = `600 9.5px ${UI_MONO}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    ctx.fillText(`${barKpc} kpc`, ox + 14, oy + side - 13);
  }

  private drawRpsProfile(canvas: HTMLCanvasElement, data: RpsAnalysisResult): void {
    const sc = this.setupCanvas(canvas);
    if (!sc) return;
    const { ctx, w, h } = sc;
    const light = this.isLightTheme();
    const bg = light ? '#fcfbf7' : '#090c13';
    const gridCol = light ? 'rgba(17,19,24,0.09)' : 'rgba(255,255,255,0.08)';
    const axisCol = light ? 'rgba(17,19,24,0.45)' : 'rgba(255,255,255,0.35)';
    const textCol = light ? '#1f2430' : '#d6deec';
    const mutedCol = light ? '#555d72' : '#8b97ae';

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    const padL = 56;
    const padR = 18;
    const padT = 22;
    const padB = 38;
    const pw = Math.max(40, w - padL - padR);
    const ph = Math.max(40, h - padT - padB);

    const rawProfile = Array.isArray(data.radial_profile) ? data.radial_profile : [];
    const bins = rawProfile.filter(
      (b) =>
        b &&
        Number.isFinite(b.r_mid_kpc) &&
        Number.isFinite(b.p_rest_dyn_cm2) &&
        b.p_rest_dyn_cm2 > 0,
    );
    if (bins.length === 0) return;

    const lastOut = rawProfile[rawProfile.length - 1]?.r_out_kpc;
    const rMax = Number.isFinite(lastOut) && lastOut > 10 ? lastOut : 25;
    const xOf = (r: number) => padL + (r / rMax) * pw;

    let minLogP = Infinity;
    let maxLogP = -Infinity;
    for (const b of bins) {
      const lp = Math.log10(b.p_rest_dyn_cm2);
      if (Number.isFinite(lp)) {
        if (lp < minLogP) minLogP = lp;
        if (lp > maxLogP) maxLogP = lp;
      }
    }
    const hasRam = Number.isFinite(data.p_ram_dyn_cm2) && data.p_ram_dyn_cm2 > 0;
    if (hasRam) {
      const lpRam = Math.log10(data.p_ram_dyn_cm2);
      if (Number.isFinite(lpRam)) {
        if (lpRam < minLogP) minLogP = lpRam;
        if (lpRam > maxLogP) maxLogP = lpRam;
      }
    }
    if (!Number.isFinite(minLogP) || !Number.isFinite(maxLogP)) return;
    const yMax = Math.ceil(maxLogP + 0.6);
    const yMin = Math.floor(minLogP - 0.6);
    const ySpan = Math.max(1, yMax - yMin);
    const yOf = (lp: number) => padT + (1 - (lp - yMin) / ySpan) * ph;

    // Shaded stripped zone R > R_strip
    const safeRStrip = Number.isFinite(data.r_strip_kpc) ? Math.max(0, Math.min(rMax, data.r_strip_kpc)) : 0;
    const xStrip = xOf(safeRStrip);
    ctx.fillStyle = light ? 'rgba(239, 68, 68, 0.09)' : 'rgba(239, 68, 68, 0.13)';
    ctx.fillRect(xStrip, padT, Math.max(0, padL + pw - xStrip), ph);

    // Grid (bounded tick count)
    ctx.strokeStyle = gridCol;
    ctx.lineWidth = 1;
    const yStep = Math.max(1, Math.ceil(ySpan / MAX_AXIS_TICKS));
    let yTicks = 0;
    for (let yt = yMin; yt <= yMax && yTicks < MAX_AXIS_TICKS; yt += yStep) {
      yTicks += 1;
      const py = yOf(yt);
      ctx.beginPath();
      ctx.moveTo(padL, py);
      ctx.lineTo(padL + pw, py);
      ctx.stroke();
      ctx.fillStyle = mutedCol;
      ctx.font = `10px ${UI_MONO}`;
      drawMathText(ctx, `10^{${yt}}`, padL - 6, py, { align: 'right', baseline: 'middle' });
    }

    const rStep = Math.max(rMax > 25 ? 5 : 4, Math.ceil(rMax / 10));
    let rTicks = 0;
    for (let rt = 0; rt <= rMax && rTicks < MAX_AXIS_TICKS; rt += rStep) {
      rTicks += 1;
      const px = xOf(rt);
      ctx.beginPath();
      ctx.moveTo(px, padT);
      ctx.lineTo(px, padT + ph);
      ctx.stroke();
      ctx.fillStyle = mutedCol;
      ctx.font = `10px ${UI_MONO}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(String(rt), px, padT + ph + 5);
    }

    // Restoring pressure curve P_rest(R) = 2 pi G Sigma_* Sigma_gas
    ctx.beginPath();
    bins.forEach((b, idx) => {
      const px = xOf(b.r_mid_kpc);
      const py = yOf(Math.log10(b.p_rest_dyn_cm2));
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.strokeStyle = light ? '#0369a1' : '#38bdf8';
    ctx.lineWidth = 2.6;
    ctx.stroke();

    for (const b of bins) {
      const px = xOf(b.r_mid_kpc);
      const py = yOf(Math.log10(b.p_rest_dyn_cm2));
      ctx.beginPath();
      ctx.arc(px, py, 3, 0, Math.PI * 2);
      ctx.fillStyle = light ? '#0369a1' : '#38bdf8';
      ctx.fill();
    }

    // Horizontal P_ram line
    if (hasRam) {
      const yRam = yOf(Math.log10(data.p_ram_dyn_cm2));
      ctx.save();
      ctx.setLineDash([6, 4]);
      ctx.strokeStyle = light ? '#b91c1c' : '#f87171';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(padL, yRam);
      ctx.lineTo(padL + pw, yRam);
      ctx.stroke();
      ctx.restore();

      const ramRight = xStrip < padL + pw * 0.58;
      ctx.fillStyle = light ? '#b91c1c' : '#fca5a5';
      ctx.font = `600 10px ${UI_SANS}`;
      drawMathText(
        ctx,
        `P_ram = ${fmtSci(data.p_ram_dyn_cm2, 2)} dyn cm^-2`,
        ramRight ? padL + pw - 7 : padL + 7,
        Math.max(padT + 14, yRam - 5),
        { align: ramRight ? 'right' : 'left', baseline: 'bottom' },
      );
    }

    // Bold vertical R_strip marker + intersection dot
    ctx.strokeStyle = light ? '#b45309' : '#fbbf24';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(xStrip, padT);
    ctx.lineTo(xStrip, padT + ph);
    ctx.stroke();

    if (hasRam) {
      const yRam = yOf(Math.log10(data.p_ram_dyn_cm2));
      ctx.beginPath();
      ctx.arc(xStrip, yRam, 5.5, 0, Math.PI * 2);
      ctx.fillStyle = light ? '#d97706' : '#fbbf24';
      ctx.fill();
      ctx.strokeStyle = bg;
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }

    // R_strip badge placed cleanly beside the vertical line (zero overlap)
    const badgeTxt = `R_strip = ${safeFixed(data.r_strip_kpc, 2)} kpc`;
    ctx.font = `700 10.5px ${UI_SANS}`;
    const bw = measureMathText(ctx, badgeTxt).width + 14;
    const placeRight = xStrip + 7 + bw <= padL + pw - 4;
    const bx = placeRight
      ? Math.max(padL + 4, xStrip + 7)
      : Math.max(padL + 4, xStrip - bw - 7);
    ctx.fillStyle = light ? '#fef3c7' : 'rgba(245, 158, 11, 0.24)';
    ctx.fillRect(bx, padT + 5, bw, 18);
    ctx.strokeStyle = light ? '#d97706' : '#fbbf24';
    ctx.lineWidth = 1;
    ctx.strokeRect(bx, padT + 5, bw, 18);
    ctx.fillStyle = light ? '#92400e' : '#fde68a';
    drawMathText(ctx, badgeTxt, bx + bw * 0.5, padT + 14, { align: 'center', baseline: 'middle' });

    // Stripped zone label
    if (padL + pw - xStrip > 72) {
      ctx.fillStyle = light ? '#991b1b' : '#fca5a5';
      ctx.font = `600 10px ${UI_SANS}`;
      drawMathText(ctx, 'Stripped Zone (P_ram > P_rest)', padL + pw - 7, padT + ph - 6, {
        align: 'right',
        baseline: 'bottom',
      });
    }

    // Legend for restoring pressure
    ctx.fillStyle = light ? '#0369a1' : '#7dd3fc';
    ctx.font = `600 10px ${UI_SANS}`;
    drawMathText(ctx, 'P_rest(R) = 2 pi G Sigma_* Sigma_gas', padL + 7, padT + ph - 6, {
      align: 'left',
      baseline: 'bottom',
    });

    ctx.strokeStyle = axisCol;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, pw, ph);

    ctx.fillStyle = textCol;
    ctx.font = `600 10.5px ${UI_SANS}`;
    drawMathText(ctx, 'Disk Galactocentric Radius R [kpc]', padL + pw * 0.5, h - 4, {
      align: 'center',
      baseline: 'bottom',
    });

    ctx.save();
    ctx.translate(13, padT + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'Pressure [dyn cm^-2]', 0, 0, { align: 'center', baseline: 'top' });
    ctx.restore();
  }

  private drawRpsCompass(canvas: HTMLCanvasElement, data: RpsAnalysisResult): void {
    const sc = this.setupCanvas(canvas);
    if (!sc) return;
    const { ctx, w, h } = sc;
    const light = this.isLightTheme();
    const bg = light ? '#fcfbf7' : '#090c13';
    const ringCol = light ? 'rgba(17,19,24,0.16)' : 'rgba(255,255,255,0.14)';
    const textCol = light ? '#1f2430' : '#d6deec';
    const mutedCol = light ? '#555d72' : '#8b97ae';

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    const cx = w * 0.42;
    const cy = h * 0.5;
    const rad = Math.max(36, Math.min(cx - 18, cy - 16));

    // Concentric compass circles + crosshairs
    ctx.strokeStyle = ringCol;
    ctx.lineWidth = 1;
    for (const f of [0.35, 0.7, 1.0]) {
      ctx.beginPath();
      ctx.arc(cx, cy, rad * f, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.moveTo(cx - rad, cy);
    ctx.lineTo(cx + rad, cy);
    ctx.moveTo(cx, cy - rad);
    ctx.lineTo(cx, cy + rad);
    ctx.stroke();

    const drawArrow = (dx: number, dy: number, color: string, dashed: boolean) => {
      if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
      const mag = Math.hypot(dx, dy);
      if (!Number.isFinite(mag) || mag < 1e-4) return;
      const ux = dx / mag;
      const uy = -dy / mag; // canvas y points down
      const len = rad * 0.88;
      const ex = cx + ux * len;
      const ey = cy + uy * len;
      ctx.save();
      if (dashed) ctx.setLineDash([5, 4]);
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(ex, ey);
      ctx.stroke();
      ctx.setLineDash([]);
      const ang = Math.atan2(ey - cy, ex - cx);
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(ex, ey);
      ctx.lineTo(ex - 9 * Math.cos(ang - 0.35), ey - 9 * Math.sin(ang - 0.35));
      ctx.lineTo(ex - 9 * Math.cos(ang + 0.35), ey - 9 * Math.sin(ang + 0.35));
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    };

    if (Array.isArray(data.downwind_hat) && data.downwind_hat.length >= 2) {
      drawArrow(data.downwind_hat[0], data.downwind_hat[1], light ? '#d97706' : '#fbbf24', true);
    }
    if (Array.isArray(data.tail_dipole_hat) && data.tail_dipole_hat.length >= 2) {
      drawArrow(data.tail_dipole_hat[0], data.tail_dipole_hat[1], light ? '#0284c7' : '#38bdf8', false);
    }

    // Legend on right side of compass
    const lx = cx + rad + 14;
    ctx.font = `700 10.5px ${UI_SANS}`;
    ctx.fillStyle = light ? '#0284c7' : '#38bdf8';
    drawMathText(ctx, 'Tail Dipole u_tail', lx, cy - 36, { align: 'left', baseline: 'top' });
    ctx.fillStyle = light ? '#b45309' : '#fbbf24';
    drawMathText(ctx, 'Downwind −v_rel', lx, cy - 18, { align: 'left', baseline: 'top' });

    ctx.font = `600 11px ${UI_SANS}`;
    ctx.fillStyle = textCol;
    drawMathText(ctx, `cos(theta) = ${safeFixed(data.tail_alignment_cos, 2)}`, lx, cy + 6, {
      align: 'left',
      baseline: 'top',
    });
    ctx.fillStyle = mutedCol;
    ctx.font = `10px ${UI_MONO}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(`angle = ${safeFixed(data.tail_alignment_deg, 1)}°`, lx, cy + 24);
  }

  private drawCavityRawMap(canvas: HTMLCanvasElement, data: XrayCavityResult): void {
    const sc = this.setupCanvas(canvas);
    if (!sc) return;
    const { ctx, w, h } = sc;
    const light = this.isLightTheme();
    const bg = light ? '#fcfbf7' : '#090c13';
    const textCol = light ? '#1f2430' : '#d6deec';
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    const n = data.map_size;
    const sb = data.sb_map;
    if (!isSafeMapDim(n) || !Array.isArray(sb) || sb.length < n * n) return;

    const pad = 10;
    const cbarW = 12;
    const cbarGap = 54;
    const side = Math.max(80, Math.min(w - pad * 2 - cbarGap, h - pad * 2));
    const ox = Math.floor((w - side - cbarGap) * 0.5);
    const oy = Math.floor((h - side) * 0.5);

    let vmax = 0;
    for (let i = 0; i < sb.length; i++) {
      if (sb[i] > vmax && Number.isFinite(sb[i])) vmax = sb[i];
    }
    vmax = Math.max(vmax, 1e-20);
    const vmin = vmax * 1e-3;
    const lmin = Math.log10(vmin);
    const lmax = Math.log10(vmax);

    const off = document.createElement('canvas');
    off.width = n;
    off.height = n;
    const octx = off.getContext('2d');
    if (!octx) return;
    const img = octx.createImageData(n, n);
    for (let y = 0; y < n; y++) {
      const sy = n - 1 - y;
      for (let x = 0; x < n; x++) {
        const raw = sb[sy * n + x];
        const v = Number.isFinite(raw) ? Math.max(vmin, raw) : vmin;
        const t = (Math.log10(v) - lmin) / Math.max(1e-6, lmax - lmin);
        const [r, g, b] = sampleRgb(CMAP_MAGMA, t);
        const idx = (y * n + x) * 4;
        img.data[idx] = r;
        img.data[idx + 1] = g;
        img.data[idx + 2] = b;
        img.data[idx + 3] = 255;
      }
    }
    octx.putImageData(img, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(off, ox, oy, side, side);

    this.drawCavityOverlays(ctx, data, ox, oy, side, '#38bdf8', true);

    ctx.strokeStyle = light ? 'rgba(17,19,24,0.28)' : 'rgba(255,255,255,0.24)';
    ctx.lineWidth = 1;
    ctx.strokeRect(ox, oy, side, side);

    // Colorbar
    const cx = ox + side + 9;
    for (let py = 0; py < side; py++) {
      const t = 1 - py / Math.max(1, side - 1);
      const [r, g, b] = sampleRgb(CMAP_MAGMA, t);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(cx, oy + py, cbarW, 1.5);
    }
    ctx.strokeRect(cx, oy, cbarW, side);
    ctx.fillStyle = textCol;
    ctx.font = `9.5px ${UI_MONO}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(formatSciUnicode(vmax, 1), cx + cbarW + 4, oy);
    ctx.textBaseline = 'bottom';
    ctx.fillText(formatSciUnicode(vmin, 1), cx + cbarW + 4, oy + side);
  }

  private drawCavityResidualMap(canvas: HTMLCanvasElement, data: XrayCavityResult): void {
    const sc = this.setupCanvas(canvas);
    if (!sc) return;
    const { ctx, w, h } = sc;
    const light = this.isLightTheme();
    const bg = light ? '#fcfbf7' : '#090c13';
    const textCol = light ? '#1f2430' : '#d6deec';
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    const n = data.map_size;
    const vals = this.cavityResMode === 'sigma' ? data.residual_sigma_map : data.unsharp_map;
    if (!isSafeMapDim(n) || !Array.isArray(vals) || vals.length < n * n) return;

    const pad = 10;
    const cbarW = 12;
    const cbarGap = 54;
    const side = Math.max(80, Math.min(w - pad * 2 - cbarGap, h - pad * 2));
    const ox = Math.floor((w - side - cbarGap) * 0.5);
    const oy = Math.floor((h - side) * 0.5);

    const vabs = this.cavityResMode === 'sigma' ? 8.0 : 0.45;
    const off = document.createElement('canvas');
    off.width = n;
    off.height = n;
    const octx = off.getContext('2d');
    if (!octx) return;
    const img = octx.createImageData(n, n);
    for (let y = 0; y < n; y++) {
      const sy = n - 1 - y;
      for (let x = 0; x < n; x++) {
        const raw = vals[sy * n + x];
        const v = Number.isFinite(raw) ? raw : 0;
        const t = 0.5 + 0.5 * Math.max(-1, Math.min(1, v / vabs));
        const [r, g, b] = sampleRgb(CMAP_DIVERGING, t);
        const idx = (y * n + x) * 4;
        img.data[idx] = r;
        img.data[idx + 1] = g;
        img.data[idx + 2] = b;
        img.data[idx + 3] = 255;
      }
    }
    octx.putImageData(img, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(off, ox, oy, side, side);

    this.drawCavityOverlays(ctx, data, ox, oy, side, '#fbbf24', false);

    ctx.strokeStyle = light ? 'rgba(17,19,24,0.28)' : 'rgba(255,255,255,0.24)';
    ctx.lineWidth = 1;
    ctx.strokeRect(ox, oy, side, side);

    // Colorbar
    const cx = ox + side + 9;
    for (let py = 0; py < side; py++) {
      const t = 1 - py / Math.max(1, side - 1);
      const [r, g, b] = sampleRgb(CMAP_DIVERGING, t);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(cx, oy + py, cbarW, 1.5);
    }
    ctx.strokeRect(cx, oy, cbarW, side);
    ctx.fillStyle = textCol;
    ctx.font = `9.5px ${UI_MONO}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(this.cavityResMode === 'sigma' ? `+${vabs.toFixed(0)}s` : `+${vabs.toFixed(2)}`, cx + cbarW + 4, oy);
    ctx.textBaseline = 'middle';
    ctx.fillText('0', cx + cbarW + 4, oy + side * 0.5);
    ctx.textBaseline = 'bottom';
    ctx.fillText(this.cavityResMode === 'sigma' ? `-${vabs.toFixed(0)}s` : `-${vabs.toFixed(2)}`, cx + cbarW + 4, oy + side);
  }

  private drawCavityOverlays(
    ctx: CanvasRenderingContext2D,
    data: XrayCavityResult,
    ox: number,
    oy: number,
    side: number,
    strokeColor: string,
    dashed: boolean,
  ): void {
    const ext = Number.isFinite(data.half_extent_kpc) && data.half_extent_kpc > 0 ? data.half_extent_kpc : 100;
    const toX = (xkpc: number) => ox + ((xkpc + ext) / (2 * ext)) * side;
    const toY = (ykpc: number) => oy + ((ext - ykpc) / (2 * ext)) * side;
    const scale = side / (2 * ext);

    // Cluster center cross (+)
    const cx0 = toX(0);
    const cy0 = toY(0);
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,0.75)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(cx0 - 5, cy0);
    ctx.lineTo(cx0 + 5, cy0);
    ctx.moveTo(cx0, cy0 - 5);
    ctx.lineTo(cx0, cy0 + 5);
    ctx.stroke();

    const cavities = Array.isArray(data.cavities) ? data.cavities : [];
    for (const c of cavities) {
      if (
        !c ||
        !Number.isFinite(c.x_c_kpc) ||
        !Number.isFinite(c.y_c_kpc) ||
        !Number.isFinite(c.a_kpc) ||
        !Number.isFinite(c.b_kpc) ||
        !Number.isFinite(c.angle_deg)
      ) {
        continue;
      }
      const px = toX(c.x_c_kpc);
      const py = toY(c.y_c_kpc);
      const rx = Math.max(4, Math.abs(c.a_kpc) * scale);
      const ry = Math.max(4, Math.abs(c.b_kpc) * scale);

      ctx.save();
      ctx.translate(px, py);
      ctx.rotate((-c.angle_deg * Math.PI) / 180);
      if (dashed) ctx.setLineDash([4, 3]);
      ctx.shadowColor = strokeColor;
      ctx.shadowBlur = 7;
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();

      // Label pill (e.g. C1 -8.4s)
      const label = dashed ? String(c.id ?? '') : `${String(c.id ?? '')} -${safeFixed(c.sigma_peak, 1)}s`;
      ctx.font = `700 10px ${UI_MONO}`;
      const lw = ctx.measureText(label).width + 8;
      const lx = px - lw * 0.5;
      const ly = py - ry - 18;
      ctx.fillStyle = 'rgba(8, 12, 20, 0.82)';
      ctx.fillRect(lx, ly, lw, 15);
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = 1;
      ctx.strokeRect(lx, ly, lw, 15);
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, px, ly + 7.5);
    }

    // Scale bar bottom-left
    const barKpc = ext >= 150 ? 100 : 50;
    const barPx = barKpc * scale;
    ctx.fillStyle = 'rgba(0,0,0,0.58)';
    ctx.fillRect(ox + 7, oy + side - 21, barPx + 14, 15);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(ox + 13, oy + side - 10);
    ctx.lineTo(ox + 13 + barPx, oy + side - 10);
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.font = `600 9.5px ${UI_MONO}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    ctx.fillText(`${barKpc} kpc`, ox + 13, oy + side - 12);
    ctx.restore();
  }

  private exportActiveCsv(): void {
    let csv = '';
    let filename = 'halosight_shocks.csv';
    if (this.activeTab === 'shocks' && this.shocksData) {
      csv = this.shocksData.csv;
      filename = 'halosight_3d_shocks_spectrum.csv';
    } else if (this.activeTab === 'rps' && this.rpsData) {
      csv = this.rpsData.csv;
      filename = 'halosight_gunn_gott_rps.csv';
    } else if (this.activeTab === 'cavities' && this.cavitiesData) {
      csv = this.cavitiesData.csv;
      filename = 'halosight_xray_cavities.csv';
    }
    if (typeof csv !== 'string' || csv.length === 0) return;
    downloadTextFile(csv, filename, 'text/csv;charset=utf-8');
    uisfx.play('select');
    this.opts.onNotify?.('Exported CSV', filename);
  }

  private async exportActiveLatex(): Promise<void> {
    let latex = '';
    let label = 'ApJ deluxetable';
    if (this.activeTab === 'shocks' && this.shocksData) {
      latex = this.shocksData.latex;
      label = '3D Shocks ApJ LaTeX table';
    } else if (this.activeTab === 'rps' && this.rpsData) {
      latex = this.rpsData.latex;
      label = 'Gunn & Gott RPS ApJ LaTeX table';
    } else if (this.activeTab === 'cavities' && this.cavitiesData) {
      latex = this.cavitiesData.latex;
      label = 'X-Ray Cavities ApJ LaTeX table';
    }
    if (typeof latex !== 'string' || latex.length === 0) return;
    try {
      if (
        typeof navigator === 'undefined' ||
        !navigator.clipboard ||
        typeof navigator.clipboard.writeText !== 'function'
      ) {
        throw new Error('Clipboard unavailable');
      }
      await navigator.clipboard.writeText(latex);
      if (this.destroyed) return;
      uisfx.play('select');
      this.opts.onNotify?.('Copied LaTeX table', label);
    } catch {
      if (this.destroyed) return;
      downloadTextFile(latex, 'halosight_apj_table.tex', 'application/x-tex;charset=utf-8');
      uisfx.play('select');
      this.opts.onNotify?.('Downloaded LaTeX table', label);
    }
  }
}
