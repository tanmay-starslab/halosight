import { API_BASE } from '../api/client';
import { copyTextToClipboard } from '../lib/kinematics';
import { store } from '../state/store';
import { uisfx } from '../utils/uisfx';
import { drawMathText, formatMathHtml, measureMathText, escapeHtml } from '../utils/mathFormat';
import { safeFixed, safeLog10Fixed, safeRoundLocale, safeScaledFixed } from '../utils/safeFormat';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { bindBackdropClickGuard } from '../lib/modalOverlayGuard';
import { sampleRgb, type RgbStop } from '../utils/colorScale';
import { downloadTextFile } from '../lib/exportUtils';
import { UI_SANS, UI_MONO } from '../utils/typography';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { lockGlobalCursor, setElementCursor } from '../lib/cursorState';
import { renderSkeletonCardStack } from '../lib/skeletonMarkup';
export type LensingPhaseModalTab = 'lensing' | 'phase-space';
export type LensingPresetId = 'cluster_macs_nfw' | 'galaxy_sie_lens' | 'active';
export type LensingLayerId = 'lensed_arc' | 'kappa' | 'gamma' | 'mu';
export type PhaseSpacePresetId = 'tng_cluster' | 'virgo_group' | 'session_catalog';

interface LensingCosmology {
  z_l: number;
  z_s: number;
  d_l_mpc: number;
  d_s_mpc: number;
  d_ls_mpc: number;
  kpc_per_arcsec: number;
  sigma_crit_msun_kpc2: number;
  sigma_crit_msun_pc2: number;
}

interface LensedArcResult {
  grid_n: number;
  half_extent_arcsec: number;
  beta_x_arcsec: number;
  beta_y_arcsec: number;
  source_re_arcsec: number;
  source_ellip: number;
  source_color: string;
  total_magnification: number;
  peak_flux: number;
  lensed_flux: number[];
  lensed_core_flux: number[];
  elapsed_ms: number;
}

interface DeltaSigmaBin {
  r_in_kpc: number;
  r_mid_kpc: number;
  r_out_kpc: number;
  theta_mid_arcsec: number;
  sigma_msun_pc2: number;
  sigma_mean_enclosed_msun_pc2: number;
  delta_sigma_msun_pc2: number;
  nfw_delta_sigma_msun_pc2: number;
  tng_cat_o_delta_sigma_msun_pc2: number;
  kappa_mean_enclosed: number;
}

interface LensingMapsResult {
  cache_key: string;
  preset: string;
  source_label: string;
  cosmology: LensingCosmology;
  grid_n: number;
  half_extent_kpc: number;
  half_extent_arcsec: number;
  pixel_scale_kpc: number;
  pixel_scale_arcsec: number;
  m200c_msun: number;
  c200c: number;
  r200c_kpc: number;
  theta_e_arcsec: number;
  r_e_kpc: number;
  theta_e_area_arcsec: number;
  kappa_max: number;
  gamma_max: number;
  abs_mu_max: number;
  is_supercritical: boolean;
  sigma_msun_pc2: number[];
  kappa_map: number[];
  gamma_map: number[];
  mu_map: number[];
  alpha_x_arcsec: number[];
  alpha_y_arcsec: number[];
  tangential_critical_arcsec: [number, number][];
  radial_critical_arcsec: [number, number][];
  tangential_caustic_arcsec: [number, number][];
  radial_caustic_arcsec: [number, number][];
  delta_sigma_profile: DeltaSigmaBin[];
  mock_arcs: LensedArcResult;
  csv: string;
  latex: string;
  elapsed_ms: number;
}

interface PhaseSpaceSatellite {
  id: number;
  r_proj_kpc: number;
  r_over_r200: number;
  v_los_kms: number;
  abs_v_over_sigma: number;
  log_mstar: number;
  log_ssfr_yr: number;
  f_hi: number;
  t_infall_gyr: number;
  is_quenched: boolean;
  is_hi_poor: boolean;
  zone: string;
  zone_code: string;
}

interface RheeZoneStats {
  zone: string;
  code: string;
  label: string;
  short_label: string;
  count: number;
  fraction_of_total: number;
  f_quenched: number;
  f_quenched_lo: number;
  f_quenched_hi: number;
  f_hi_poor: number;
  f_hi_poor_lo: number;
  f_hi_poor_hi: number;
  median_t_infall_gyr: number;
  median_log_mstar: number;
}

interface RheeZonePolygon {
  zone: string;
  code: string;
  label: string;
  vertices: [number, number][];
  label_pos: [number, number];
}

interface CausticPoint {
  r_over_r200: number;
  r_kpc: number;
  v_esc_kms: number;
  v_esc_over_sigma: number;
  v_esc_los_over_sigma: number;
}

interface PhaseSpaceResult {
  preset: string;
  source_label: string;
  from_catalog: boolean;
  m200c_msun: number;
  r200c_kpc: number;
  c200c: number;
  sigma_v_kms: number;
  redshift: number;
  n_satellites: number;
  global_f_quenched: number;
  global_f_hi_poor: number;
  quench_log_ssfr: number;
  hi_poor_threshold: number;
  satellites: PhaseSpaceSatellite[];
  zone_stats: RheeZoneStats[];
  zone_polygons: RheeZonePolygon[];
  caustic_curve: CausticPoint[];
  csv: string;
  latex: string;
  elapsed_ms: number;
}

export interface LensingPhaseSpaceModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}


const CMAP_INFERNO: readonly RgbStop[] = [
  [5, 4, 18],
  [44, 14, 92],
  [114, 28, 126],
  [184, 54, 102],
  [238, 108, 48],
  [252, 184, 52],
  [252, 250, 186],
];

const CMAP_VIRIDIS: readonly RgbStop[] = [
  [14, 12, 46],
  [54, 48, 124],
  [42, 104, 142],
  [32, 152, 138],
  [94, 198, 104],
  [188, 224, 62],
  [252, 242, 92],
];

const CMAP_MU_SIGNED: readonly RgbStop[] = [
  [18, 62, 168],
  [56, 138, 224],
  [168, 212, 244],
  [22, 26, 38],
  [244, 178, 92],
  [236, 98, 42],
  [255, 236, 154],
];

export const LENS_Z_MIN = 0.05;
export const LENS_Z_MAX = 1.2;
export const SOURCE_Z_MIN = 0.4;
export const SOURCE_Z_MAX = 4.0;
export const MIN_LENSING_Z_GAP = 0.15;

export function clampLensingRedshifts(
  rawLens: unknown,
  rawSource: unknown,
  fallback: { zLens: number; zSource: number } = { zLens: 0.3, zSource: 1.5 },
  opts?: { autoBumpSource?: boolean },
): { zLens: number; zSource: number } {
  const safeFallbackLens =
    typeof fallback.zLens === 'number' && Number.isFinite(fallback.zLens)
      ? Math.max(LENS_Z_MIN, Math.min(LENS_Z_MAX, fallback.zLens))
      : 0.3;
  const safeFallbackSource =
    typeof fallback.zSource === 'number' && Number.isFinite(fallback.zSource)
      ? Math.max(SOURCE_Z_MIN, Math.min(SOURCE_Z_MAX, fallback.zSource))
      : 1.5;
  const parsedLens = typeof rawLens === 'number' ? rawLens : Number(rawLens);
  const zLens = Number.isFinite(parsedLens)
    ? Math.max(LENS_Z_MIN, Math.min(LENS_Z_MAX, parsedLens))
    : safeFallbackLens;

  const parsedSource = typeof rawSource === 'number' ? rawSource : Number(rawSource);
  let zSource = Number.isFinite(parsedSource) ? parsedSource : safeFallbackSource;
  const minSource = Math.max(SOURCE_Z_MIN, zLens + MIN_LENSING_Z_GAP);
  if (opts?.autoBumpSource && zSource <= zLens + MIN_LENSING_Z_GAP) {
    zSource = Math.min(SOURCE_Z_MAX, Number((zLens + 0.2).toFixed(2)));
  }
  zSource = Math.max(minSource, Math.min(SOURCE_Z_MAX, zSource));
  return { zLens, zSource };
}

function clampUnitFinite(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function sanitizeFilenamePart(raw: unknown): string {
  const cleaned = String(raw ?? 'export')
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '_');
  return cleaned.length > 0 ? cleaned : 'export';
}

function readHttpErrorMessage(errBody: unknown, statusText: string, status: number): string {
  if (errBody && typeof errBody === 'object' && !Array.isArray(errBody)) {
    const msg = (errBody as { error?: unknown }).error;
    if (typeof msg === 'string' && msg.trim().length > 0) return msg.trim();
  }
  return statusText.trim().length > 0 ? statusText.trim() : `HTTP ${status}`;
}

function downloadBlobFile(filename: string, blob: Blob): void {
  if (
    typeof document === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    return;
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => {
    if (typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(url);
    }
  }, 1000);
}

function ensureStyles(): void {
  if (typeof document === 'undefined' || !document.head) return;
  if (document.getElementById('cgs-lensing-phase-styles')) return;
  const style = document.createElement('style');
  style.id = 'cgs-lensing-phase-styles';
  style.textContent = `
    .lp-backdrop {
      align-items: center;
      padding: 12px;
      z-index: var(--z-modal, 200);
    }
    .lp-card {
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
    [data-theme='light'] .lp-card {
      background: #faf9f5;
      border-color: rgba(17, 19, 24, 0.18);
      box-shadow: 0 20px 56px rgba(17, 19, 24, 0.22);
      color: #111318;
    }
    .lp-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 8px 12px;
      border-bottom: 1px solid var(--border-hairline);
      flex-shrink: 0;
      flex-wrap: nowrap;
    }
    .lp-title-group {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
      flex: 1 1 auto;
    }
    .lp-icon-badge {
      width: 24px;
      height: 24px;
      border-radius: 6px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      background: color-mix(in srgb, var(--gold) 18%, transparent);
      color: var(--gold);
      flex-shrink: 0;
    }
    .lp-title {
      font-size: 13.5px;
      font-weight: 650;
      letter-spacing: -0.015em;
      margin: 0;
      white-space: nowrap;
    }
    .lp-source-pill {
      font-size: 10.5px;
      color: var(--text-muted);
      padding: 2px 7px;
      border-radius: 999px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-elevated);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      max-width: 260px;
    }
    [data-theme='light'] .lp-source-pill {
      background: #efede6;
      color: #464e62;
      border-color: rgba(17, 19, 24, 0.12);
    }
    .lp-header-right {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
    }
    .lp-seg {
      display: inline-flex;
      align-items: center;
      gap: 2px;
      padding: 2px;
      border-radius: 7px;
      background: var(--bg-elevated);
      border: 1px solid var(--border-hairline);
    }
    [data-theme='light'] .lp-seg {
      background: #efede6;
      border-color: rgba(17, 19, 24, 0.13);
    }
    .lp-seg-btn {
      font-size: 11px;
      font-weight: 500;
      min-height: 24px;
      min-width: 24px;
      padding: 3px 9px;
      border-radius: 5px;
      color: var(--text-secondary);
      white-space: nowrap;
      cursor: pointer;
      border: 1px solid transparent;
      background: transparent;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease;
    }
    .lp-seg-btn:hover {
      color: var(--text-primary);
      background: var(--bg-hover);
    }
    .lp-seg-btn.active {
      background: color-mix(in srgb, var(--gold) 22%, var(--bg-panel));
      border-color: color-mix(in srgb, var(--gold) 50%, transparent);
      color: var(--text-primary);
      font-weight: 650;
    }
    [data-theme='light'] .lp-seg-btn.active {
      background: #ffffff;
      border-color: rgba(17, 19, 24, 0.16);
      color: #111318;
      box-shadow: 0 1px 2px rgba(17, 19, 24, 0.14);
    }
    .lp-btn {
      font-size: 11px;
      font-weight: 500;
      min-height: 24px;
      min-width: 24px;
      padding: 4px 8px;
      border-radius: 6px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-elevated);
      color: var(--text-secondary);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 4px;
      white-space: nowrap;
      cursor: pointer;
    }
    .lp-btn:hover {
      color: var(--text-primary);
      border-color: var(--border-strong);
      background: var(--bg-hover);
    }
    [data-theme='light'] .lp-btn {
      background: #f2f0ea;
      color: #2f3545;
      border-color: rgba(17, 19, 24, 0.15);
    }
    [data-theme='light'] .lp-btn:hover {
      background: #e7e4dc;
      color: #111318;
    }
    .lp-btn-xs {
      font-size: 10px;
      min-height: 24px;
      min-width: 24px;
      padding: 2px 7px;
      border-radius: 5px;
    }
    .lp-subbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 6px 12px;
      border-bottom: 1px solid var(--border-hairline);
      background: color-mix(in srgb, var(--bg-panel) 72%, transparent);
      flex-shrink: 0;
      flex-wrap: wrap;
    }
    [data-theme='light'] .lp-subbar {
      background: #f4f2ec;
      border-color: rgba(17, 19, 24, 0.1);
    }
    .lp-controls-row {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
      min-width: 0;
    }
    .lp-slider-group {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      font-size: 11px;
      color: var(--text-secondary);
      white-space: nowrap;
    }
    .lp-slider-group input[type='range'] {
      width: 78px;
      accent-color: var(--gold);
      cursor: pointer;
    }
    .lp-mono-val {
      font-family: ${UI_MONO};
      font-size: 10.8px;
      font-weight: 600;
      color: var(--text-primary);
      font-variant-numeric: tabular-nums;
    }
    .lp-check-lbl {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      font-size: 11px;
      color: var(--text-secondary);
      cursor: pointer;
      white-space: nowrap;
    }
    .lp-body {
      flex: 1 1 auto;
      min-height: 0;
      display: flex;
      flex-direction: column;
      padding: 9px 12px 10px;
      gap: 8px;
      overflow: hidden;
    }
    .lp-kpi-row-5 {
      display: grid;
      grid-template-columns: repeat(5, minmax(0, 1fr));
      gap: 7px;
      flex-shrink: 0;
    }
    .lp-kpi-row-4 {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 8px;
      flex-shrink: 0;
    }
    .lp-kpi-card {
      padding: 6px 9px;
      border-radius: 8px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-panel);
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
    }
    [data-theme='light'] .lp-kpi-card {
      background: #ffffff;
      border-color: rgba(17, 19, 24, 0.12);
    }
    .lp-kpi-k {
      font-size: 9.5px;
      font-weight: 650;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--text-muted);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .lp-kpi-v-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 5px;
      min-width: 0;
    }
    .lp-kpi-v {
      font-size: 13.5px;
      font-weight: 700;
      font-family: ${UI_MONO};
      color: var(--text-primary);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .lp-kpi-sub {
      font-size: 10px;
      color: var(--text-muted);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .lp-pill {
      font-size: 9.5px;
      font-weight: 700;
      padding: 1px 6px;
      border-radius: 999px;
      white-space: nowrap;
      letter-spacing: 0.02em;
    }
    .lp-pill.is-strong {
      background: rgba(56, 189, 248, 0.2);
      color: #7dd3fc;
      border: 1px solid rgba(56, 189, 248, 0.45);
    }
    [data-theme='light'] .lp-pill.is-strong {
      background: #e0f2fe;
      color: #0369a1;
      border-color: #7dd3fc;
    }
    .lp-pill.is-weak {
      background: rgba(245, 158, 11, 0.2);
      color: #fcd34d;
      border: 1px solid rgba(245, 158, 11, 0.45);
    }
    [data-theme='light'] .lp-pill.is-weak {
      background: #fef3c7;
      color: #92400e;
      border-color: #f59e0b;
    }
    .lp-split-main {
      flex: 1 1 auto;
      min-height: 0;
      display: grid;
      grid-template-columns: minmax(0, 1.08fr) minmax(0, 0.96fr);
      gap: 9px;
      overflow: hidden;
    }
    .lp-right-col {
      display: flex;
      flex-direction: column;
      gap: 8px;
      min-width: 0;
      min-height: 0;
      overflow: hidden;
    }
    .lp-panel {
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
    [data-theme='light'] .lp-panel {
      background: #ffffff;
      border-color: rgba(17, 19, 24, 0.13);
    }
    .lp-panel-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      flex-shrink: 0;
      flex-wrap: wrap;
    }
    .lp-panel-title {
      font-size: 10.5px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--text-secondary);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .lp-panel-meta {
      font-size: 10.2px;
      color: var(--text-muted);
      font-family: ${UI_MONO};
      white-space: nowrap;
    }
    .lp-canvas-wrap {
      flex: 1 1 auto;
      min-height: 0;
      min-width: 0;
      position: relative;
      border-radius: 7px;
      border: 1px solid var(--border-hairline);
      background: #080c14;
      overflow: hidden;
    }
    [data-theme='light'] .lp-canvas-wrap {
      background: #fcfbf7;
      border-color: rgba(17, 19, 24, 0.12);
    }
    .lp-canvas {
      display: block;
      width: 100%;
      height: 100%;
    }
    .lp-kpi-k .cgs-math,
    .lp-panel-title .cgs-math,
    .lp-table th .cgs-math {
      text-transform: none;
      letter-spacing: 0;
    }
    .lp-drag-hint {
      position: absolute;
      right: 8px;
      top: 7px;
      font-size: 9.8px;
      padding: 2px 7px;
      border-radius: 999px;
      background: rgba(8, 12, 20, 0.8);
      color: #e2e8f0;
      border: 1px solid rgba(148, 163, 184, 0.3);
      pointer-events: none;
    }
    [data-theme='light'] .lp-drag-hint {
      background: rgba(250, 249, 245, 0.92);
      color: #1f2937;
      border-color: rgba(17, 19, 24, 0.18);
    }
    .lp-hover-badge {
      position: absolute;
      right: 8px;
      top: 7px;
      font-size: 10px;
      font-family: ${UI_MONO};
      padding: 3px 7px;
      border-radius: 6px;
      background: rgba(8, 12, 20, 0.86);
      color: #f8fafc;
      border: 1px solid rgba(148, 163, 184, 0.35);
      pointer-events: none;
      display: none;
    }
    [data-theme='light'] .lp-hover-badge {
      background: rgba(255, 255, 255, 0.95);
      color: #111827;
      border-color: rgba(17, 19, 24, 0.18);
    }
    .lp-table-wrap {
      flex: 0.85 1 0;
      min-height: 112px;
      overflow: auto;
      border-radius: 7px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-elevated);
    }
    [data-theme='light'] .lp-table-wrap {
      background: #faf9f5;
      border-color: rgba(17, 19, 24, 0.12);
    }
    .lp-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 10.6px;
      font-variant-numeric: tabular-nums;
    }
    .lp-table th {
      position: sticky;
      top: 0;
      background: var(--bg-panel);
      color: var(--text-muted);
      font-size: 9.6px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.03em;
      text-align: right;
      padding: 4.5px 7px;
      border-bottom: 1px solid var(--border-hairline);
      white-space: nowrap;
    }
    .lp-table th:first-child,
    .lp-table td:first-child {
      text-align: left;
    }
    [data-theme='light'] .lp-table th {
      background: #efede6;
      color: #464e62;
    }
    .lp-table td {
      padding: 4px 7px;
      text-align: right;
      border-bottom: 1px solid color-mix(in srgb, var(--border-hairline) 65%, transparent);
      font-family: ${UI_MONO};
      color: var(--text-primary);
      white-space: nowrap;
    }
    .lp-zone-tag {
      display: inline-block;
      min-width: 18px;
      text-align: center;
      padding: 1px 5px;
      border-radius: 4px;
      font-weight: 700;
      margin-right: 5px;
      font-size: 10px;
    }
    .lp-status-banner {
      font-size: 11.5px;
      color: var(--text-muted);
      padding: 20px;
      text-align: center;
    }
    @media (max-width: 1120px) {
      .lp-kpi-row-5 {
        grid-template-columns: repeat(3, minmax(0, 1fr));
      }
      .lp-kpi-row-4 {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
      .lp-source-pill {
        max-width: 155px;
      }
    }
  
    @media (prefers-reduced-motion: reduce) {
      .lp-seg-btn {
        animation: none !important;
        transition: none !important;
      }
    }
`;
  document.head.appendChild(style);
}

interface MapViewportRect {
  x0: number;
  y0: number;
  size: number;
  halfArcsec: number;
}

export class LensingPhaseSpaceModal {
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
  private _unsubBackdropGuard: (() => void) | null = null;
  private _boundWindow: (Window & typeof globalThis) | null = null;
  private drawRafId: number | null = null;
  readonly el: HTMLElement;
  private readonly opts: LensingPhaseSpaceModalOptions;
  private openState = false;
  private unsubStore: (() => void) | null = null;
  private readonly onWindowResize = (): void => {
    if (!this.destroyed && this.openState) {
      this.scheduleDrawActiveCanvases();
    }
  };
  private activeTab: LensingPhaseModalTab = 'lensing';

  // Tab 1 (Gravitational Lensing) state
  private lensingPreset: LensingPresetId = 'cluster_macs_nfw';
  private zLens = 0.3;
  private zSource = 1.5;
  private mapLayer: LensingLayerId = 'lensed_arc';
  private showCriticalCurves = true;
  private lensingData: LensingMapsResult | null = null;
  private lensDebounceTimer: number | null = null;
  private pendingLensRefresh = false;
  private lastMapRect: MapViewportRect | null = null;
  private draggingSource = false;
  private raytraceInFlight = false;
  private pendingBeta: [number, number] | null = null;

  // Tab 2 (Cluster Phase-Space Infall Lab) state
  private phasePreset: PhaseSpacePresetId = 'tng_cluster';
  private showRheeZones = true;
  private showCaustic = true;
  private phaseData: PhaseSpaceResult | null = null;
  private hoveredSat: PhaseSpaceSatellite | null = null;

  private errorMsg: string | null = null;
  private reqSeq = 0;

  private sourcePillEl!: HTMLElement;
  private subbarEl!: HTMLElement;
  private bodyEl!: HTMLElement;

  constructor(opts: LensingPhaseSpaceModalOptions = {}) {
    ensureStyles();
    this.opts = opts;
    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop lp-backdrop';
    this.el.dataset.modal = 'lensing-phase-space';
    this.el.setAttribute('aria-hidden', 'true');
    this.renderShell();

    this.unsubStore = store.subscribe((_state, changed) => {
      if (!this.destroyed && this.openState && changed.has('theme')) {
        this.scheduleDrawActiveCanvases();
      }
    });
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      this._boundWindow = window;
      window.addEventListener('resize', this.onWindowResize);
    }
  }

  private scheduleDrawActiveCanvases(): void {
    if (this.destroyed || !this.openState) return;
    if (this.drawRafId != null) {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this.drawRafId);
      }
      this.drawRafId = null;
    }
    if (typeof requestAnimationFrame === 'function') {
      this.drawRafId = requestAnimationFrame(() => {
        this.drawRafId = null;
        if (this.destroyed || !this.openState) return;
        this.drawActiveCanvases();
      });
    } else {
      this.drawActiveCanvases();
    }
  }

  private clearLensDebounceTimer(markPending: boolean): void {
    if (this.lensDebounceTimer != null) {
      if (typeof window !== 'undefined' && typeof window.clearTimeout === 'function') {
        window.clearTimeout(this.lensDebounceTimer);
      } else {
        clearTimeout(this.lensDebounceTimer);
      }
      this.lensDebounceTimer = null;
      if (markPending) {
        this.pendingLensRefresh = true;
      }
    }
  }

  isOpen(): boolean {
    return this.openState;
  }

  open(initialTab?: LensingPhaseModalTab): void {
    if (this.destroyed) return;
    const validTab =
      initialTab === 'lensing' || initialTab === 'phase-space' ? initialTab : undefined;
    if (this.openState) {
      if (validTab && validTab !== this.activeTab) {
        this.clearLensDebounceTimer(false);
        this.activeTab = validTab;
        this.errorMsg = null;
        this.syncTabButtons();
        this.renderSubbar();
        void this.ensureActiveTabData();
      }
      return;
    }
    if (validTab) {
      this.activeTab = validTab;
    }
    this.openState = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    (this._focusTrap ??= new ModalFocusTrap(this.el, {
      onEscape: () => {
        if (!this.destroyed && this.openState) {
          this.close();
        }
      },
    })).activate();
    uisfx.play('popover-open');
    this.syncTabButtons();
    this.renderSubbar();
    void this.ensureActiveTabData();
    this._bindRovingTablists();
  }

  private destroyed = false;
  private analyzeAbortController: AbortController | null = null;
  private fitsAbortController: AbortController | null = null;
  private raytraceAbortController: AbortController | null = null;

  private abortPendingRequests(): void {
    this.reqSeq += 1;
    this.analyzeAbortController?.abort();
    this.analyzeAbortController = null;
    this.fitsAbortController?.abort();
    this.fitsAbortController = null;
    this.raytraceAbortController?.abort();
    this.raytraceAbortController = null;
    this.raytraceInFlight = false;
    this.pendingBeta = null;
  }

  private releaseSourceDragLock(): void {
    if (this.draggingSource) {
      this.draggingSource = false;
      lockGlobalCursor(null);
    }
  }

  close(options: { silent?: boolean } = {}): void {
    this._unbindRovingTablists();
    this.abortPendingRequests();
    this.clearLensDebounceTimer(this.openState && !this.destroyed);
    if (this.drawRafId != null) {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this.drawRafId);
      }
      this.drawRafId = null;
    }
    this.hoveredSat = null;
    this.releaseSourceDragLock();
    this._focusTrap?.deactivate({ restoreFocus: !options?.silent });
    if (!this.openState) return;
    this.openState = false;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    if (!options.silent) {
      uisfx.play('popover-close');
      this.opts.onClose?.();
    }
  }

  destroy(): void {
    this.destroyed = true;
    this.openState = false;
    this.pendingLensRefresh = false;
    this.hoveredSat = null;
    this.lastMapRect = null;
    this.releaseSourceDragLock();
    this._unbindRovingTablists();
    this._unsubBackdropGuard?.();
    this._unsubBackdropGuard = null;
    this.abortPendingRequests();
    this.clearLensDebounceTimer(false);
    if (this.drawRafId != null) {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this.drawRafId);
      }
      this.drawRafId = null;
    }
    this._focusTrap?.destroy();
    this._focusTrap = null;
    const win = this._boundWindow ?? (typeof window !== 'undefined' ? window : null);
    win?.removeEventListener?.('resize', this.onWindowResize);
    this._boundWindow = null;
    this.unsubStore?.();
    this.unsubStore = null;
    this.el.remove();
  }

  private isLightTheme(): boolean {
    if (typeof document === 'undefined' || !document.documentElement) return false;
    return document.documentElement.dataset.theme === 'light';
  }

  private renderShell(): void {
    this.el.innerHTML = `
      <div class="lp-card" role="dialog" aria-modal="true" aria-label="Gravitational Lensing and Cluster Phase-Space Lab" tabindex="-1">
        <div class="lp-header">
          <div class="lp-title-group">
            <span class="lp-icon-badge" aria-hidden="true">${iconSvg('morph-web', 14)}</span>
            <h2 class="lp-title">Lensing &amp; Phase-Space Lab</h2>
            <span class="lp-source-pill" data-slot="source-pill">Ready</span>
          </div>
          <div class="lp-header-right">
            <div class="lp-seg" role="tablist" aria-label="Lab Tabs">
              <button type="button" id="lp-tab-lensing" class="lp-seg-btn active" role="tab" aria-selected="true" aria-controls="lp-tabpanel" tabindex="0" data-tab="lensing" data-cursor="pointer">Gravitational Lensing</button>
              <button type="button" id="lp-tab-phase-space" class="lp-seg-btn" role="tab" aria-selected="false" aria-controls="lp-tabpanel" tabindex="-1" data-tab="phase-space" data-cursor="pointer">Cluster Phase-Space (Rhee+17)</button>
            </div>
            <button type="button" class="lp-btn" data-action="close" data-cursor="pointer" data-tooltip="Close (Esc)" aria-label="Close modal">
              ${iconSvg('close', 13)}
            </button>
          </div>
        </div>
        <div class="lp-subbar" data-slot="subbar"></div>
        <div id="lp-tabpanel" class="lp-body" role="tabpanel" aria-labelledby="lp-tab-lensing" data-slot="body">
          ${renderSkeletonCardStack({
            label: 'Computing gravitational lensing maps',
            cards: [
              { titleWidth: 46, lineWidths: [82, 60] },
              { titleWidth: 54, lineWidths: [78, 66] },
              { titleWidth: 40, lineWidths: [72, 52] },
            ],
          })}
        </div>
      </div>
    `;

    this.sourcePillEl = this.el.querySelector('[data-slot="source-pill"]')!;
    this.subbarEl = this.el.querySelector('[data-slot="subbar"]')!;
    this.bodyEl = this.el.querySelector('[data-slot="body"]')!;

    this._unsubBackdropGuard = bindBackdropClickGuard(this.el, () => {
      if (!this.destroyed) {
        this.close();
      }
    });
    this.el.querySelector('[data-action="close"]')?.addEventListener('click', () => {
      if (this.destroyed) return;
      this.close();
    });
    this.el.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (this.destroyed) return;
        const tab = btn.dataset.tab as LensingPhaseModalTab;
        if ((tab === 'lensing' || tab === 'phase-space') && tab !== this.activeTab) {
          uisfx.play('click');
          this.clearLensDebounceTimer(false);
          this.activeTab = tab;
          this.errorMsg = null;
          this.syncTabButtons();
          this.renderSubbar();
          void this.ensureActiveTabData();
        }
      });
    });
  }

  private syncTabButtons(): void {
    syncRovingTablistState(
      Array.from(this.el.querySelectorAll<HTMLButtonElement>('[data-tab]')),
      (btn) => btn.dataset.tab === this.activeTab,
    );
    if (this.bodyEl) {
      this.bodyEl.setAttribute(
        'aria-labelledby',
        this.activeTab === 'phase-space' ? 'lp-tab-phase-space' : 'lp-tab-lensing',
      );
    }
  }

  private renderSubbar(): void {
    if (this.destroyed || !this.subbarEl) return;
    if (this.activeTab === 'lensing') {
      const clamped = clampLensingRedshifts(this.zLens, this.zSource);
      this.zLens = clamped.zLens;
      this.zSource = clamped.zSource;
      this.subbarEl.innerHTML = `
        <div class="lp-controls-row">
          <div class="lp-seg" role="group" aria-label="Lens preset">
            <button type="button" class="lp-seg-btn ${this.lensingPreset === 'cluster_macs_nfw' ? 'active' : ''}" aria-pressed="${this.lensingPreset === 'cluster_macs_nfw' ? 'true' : 'false'}" data-lens-preset="cluster_macs_nfw" data-cursor="pointer">TNG-Cluster Strong Lens</button>
            <button type="button" class="lp-seg-btn ${this.lensingPreset === 'galaxy_sie_lens' ? 'active' : ''}" aria-pressed="${this.lensingPreset === 'galaxy_sie_lens' ? 'true' : 'false'}" data-lens-preset="galaxy_sie_lens" data-cursor="pointer">SIE Galaxy Lens</button>
            <button type="button" class="lp-seg-btn ${this.lensingPreset === 'active' ? 'active' : ''}" aria-pressed="${this.lensingPreset === 'active' ? 'true' : 'false'}" data-lens-preset="active" data-cursor="pointer">Active Snapshot</button>
          </div>
          <label class="lp-slider-group">
            <span>${formatMathHtml('$z_l$')}</span>
            <input type="range" min="0.05" max="1.20" step="0.05" value="${this.zLens.toFixed(2)}" data-slider="zl" aria-label="Lens redshift" />
            <span class="lp-mono-val" data-val="zl">${this.zLens.toFixed(2)}</span>
          </label>
          <label class="lp-slider-group">
            <span>${formatMathHtml('$z_s$')}</span>
            <input type="range" min="0.40" max="4.00" step="0.10" value="${this.zSource.toFixed(2)}" data-slider="zs" aria-label="Source redshift" />
            <span class="lp-mono-val" data-val="zs">${this.zSource.toFixed(2)}</span>
          </label>
          <div class="lp-seg" role="group" aria-label="Lensing map layer">
            <button type="button" class="lp-seg-btn ${this.mapLayer === 'lensed_arc' ? 'active' : ''}" aria-pressed="${this.mapLayer === 'lensed_arc' ? 'true' : 'false'}" data-layer="lensed_arc" data-cursor="pointer">Mock JWST Arcs</button>
            <button type="button" class="lp-seg-btn ${this.mapLayer === 'kappa' ? 'active' : ''}" aria-pressed="${this.mapLayer === 'kappa' ? 'true' : 'false'}" data-layer="kappa" data-cursor="pointer">${formatMathHtml('Convergence $\\kappa$')}</button>
            <button type="button" class="lp-seg-btn ${this.mapLayer === 'gamma' ? 'active' : ''}" aria-pressed="${this.mapLayer === 'gamma' ? 'true' : 'false'}" data-layer="gamma" data-cursor="pointer">${formatMathHtml('Shear $|\\gamma|$')}</button>
            <button type="button" class="lp-seg-btn ${this.mapLayer === 'mu' ? 'active' : ''}" aria-pressed="${this.mapLayer === 'mu' ? 'true' : 'false'}" data-layer="mu" data-cursor="pointer">${formatMathHtml('Mag $|\\mu|$')}</button>
          </div>
          <label class="lp-check-lbl" data-cursor="pointer">
            <input type="checkbox" data-toggle="crit" ${this.showCriticalCurves ? 'checked' : ''} />
            <span>Critical Curves</span>
          </label>
        </div>
        <div class="lp-controls-row">
          <button type="button" class="lp-btn" data-export="lensing-fits" data-cursor="pointer">${iconSvg('download', 12)}<span>FITS</span></button>
          <button type="button" class="lp-btn" data-export="lensing-csv" data-cursor="pointer">${iconSvg('download', 12)}<span>CSV</span></button>
          <button type="button" class="lp-btn" data-export="lensing-latex" data-cursor="pointer"><span>ApJ LaTeX</span></button>
        </div>
      `;

      this.subbarEl.querySelectorAll<HTMLButtonElement>('[data-lens-preset]').forEach((btn) => {
        btn.addEventListener('click', () => {
          if (this.destroyed) return;
          const p = btn.dataset.lensPreset as LensingPresetId;
          if (
            (p === 'cluster_macs_nfw' || p === 'galaxy_sie_lens' || p === 'active') &&
            p !== this.lensingPreset
          ) {
            uisfx.play('click');
            this.clearLensDebounceTimer(false);
            this.lensingPreset = p;
            this.renderSubbar();
            void this.fetchLensingAnalysis();
          }
        });
      });

      this.subbarEl.querySelectorAll<HTMLButtonElement>('[data-layer]').forEach((btn) => {
        btn.addEventListener('click', () => {
          if (this.destroyed) return;
          const layer = btn.dataset.layer as LensingLayerId;
          if (
            (layer === 'lensed_arc' || layer === 'kappa' || layer === 'gamma' || layer === 'mu') &&
            layer !== this.mapLayer
          ) {
            uisfx.play('click');
            this.mapLayer = layer;
            this.renderSubbar();
            this.drawActiveCanvases();
          }
        });
      });

      const zlInput = this.subbarEl.querySelector<HTMLInputElement>('[data-slider="zl"]');
      const zsInput = this.subbarEl.querySelector<HTMLInputElement>('[data-slider="zs"]');
      const zlVal = this.subbarEl.querySelector<HTMLElement>('[data-val="zl"]');
      const zsVal = this.subbarEl.querySelector<HTMLElement>('[data-val="zs"]');

      const scheduleLensRefetch = () => {
        this.clearLensDebounceTimer(false);
        const timerFn =
          typeof window !== 'undefined' && typeof window.setTimeout === 'function'
            ? window.setTimeout.bind(window)
            : setTimeout;
        this.lensDebounceTimer = timerFn(() => {
          this.lensDebounceTimer = null;
          if (this.destroyed || !this.openState || this.activeTab !== 'lensing') return;
          void this.fetchLensingAnalysis();
        }, 120) as unknown as number;
      };

      zlInput?.addEventListener('input', () => {
        if (this.destroyed) return;
        const next = clampLensingRedshifts(
          zlInput.value,
          this.zSource,
          { zLens: this.zLens, zSource: this.zSource },
          { autoBumpSource: true },
        );
        this.zLens = next.zLens;
        this.zSource = next.zSource;
        zlInput.value = this.zLens.toFixed(2);
        if (zsInput) zsInput.value = this.zSource.toFixed(2);
        if (zlVal) zlVal.textContent = this.zLens.toFixed(2);
        if (zsVal) zsVal.textContent = this.zSource.toFixed(2);
        scheduleLensRefetch();
      });

      zsInput?.addEventListener('input', () => {
        if (this.destroyed) return;
        const next = clampLensingRedshifts(this.zLens, zsInput.value, {
          zLens: this.zLens,
          zSource: this.zSource,
        });
        this.zSource = next.zSource;
        zsInput.value = this.zSource.toFixed(2);
        if (zsVal) zsVal.textContent = this.zSource.toFixed(2);
        scheduleLensRefetch();
      });

      this.subbarEl
        .querySelector<HTMLInputElement>('[data-toggle="crit"]')
        ?.addEventListener('change', (e) => {
          if (this.destroyed) return;
          this.showCriticalCurves = Boolean((e.target as HTMLInputElement | null)?.checked);
          this.drawActiveCanvases();
        });

      this.subbarEl
        .querySelector('[data-export="lensing-fits"]')
        ?.addEventListener('click', () => {
          if (this.destroyed) return;
          void this.downloadLensingFits();
        });
      this.subbarEl
        .querySelector('[data-export="lensing-csv"]')
        ?.addEventListener('click', () => {
          if (this.destroyed || !this.lensingData || typeof this.lensingData.csv !== 'string') return;
          downloadTextFile(
            this.lensingData.csv,
            `halosight_lensing_${sanitizeFilenamePart(this.lensingData.preset)}_deltasigma.csv`,
            'text/csv;charset=utf-8',
          );
          this.opts.onNotify?.('Exported Weak-Lensing CSV', 'DeltaSigma(R) radial profile');
        });
      this.subbarEl
        .querySelector('[data-export="lensing-latex"]')
        ?.addEventListener('click', () => {
          if (this.destroyed || !this.lensingData || typeof this.lensingData.latex !== 'string') return;
          void copyTextToClipboard(this.lensingData.latex)
            .then((ok) => {
              if (this.destroyed) return;
              this.opts.onNotify?.(
                ok ? 'Copied ApJ LaTeX Table' : 'Copy unavailable',
                ok ? 'Gravitational lensing deluxetable' : 'Clipboard access denied',
              );
            })
            .catch(() => {
              if (this.destroyed) return;
              this.opts.onNotify?.('Copy unavailable', 'Clipboard access denied');
            });
        });
    } else {
      this.subbarEl.innerHTML = `
        <div class="lp-controls-row">
          <div class="lp-seg" role="group" aria-label="Cluster dataset">
            <button type="button" class="lp-seg-btn ${this.phasePreset === 'tng_cluster' ? 'active' : ''}" aria-pressed="${this.phasePreset === 'tng_cluster' ? 'true' : 'false'}" data-ps-preset="tng_cluster" data-cursor="pointer">TNG-Cluster Halo</button>
            <button type="button" class="lp-seg-btn ${this.phasePreset === 'virgo_group' ? 'active' : ''}" aria-pressed="${this.phasePreset === 'virgo_group' ? 'true' : 'false'}" data-ps-preset="virgo_group" data-cursor="pointer">Virgo-like Group</button>
            <button type="button" class="lp-seg-btn ${this.phasePreset === 'session_catalog' ? 'active' : ''}" aria-pressed="${this.phasePreset === 'session_catalog' ? 'true' : 'false'}" data-ps-preset="session_catalog" data-cursor="pointer">Session Catalog</button>
          </div>
          <label class="lp-check-lbl" data-cursor="pointer">
            <input type="checkbox" data-toggle="zones" ${this.showRheeZones ? 'checked' : ''} />
            <span>Rhee+17 Zones A-E</span>
          </label>
          <label class="lp-check-lbl" data-cursor="pointer">
            <input type="checkbox" data-toggle="caustic" ${this.showCaustic ? 'checked' : ''} />
            <span>Escape Caustic</span>
          </label>
        </div>
        <div class="lp-controls-row">
          <button type="button" class="lp-btn" data-export="ps-csv" data-cursor="pointer">${iconSvg('download', 12)}<span>CSV</span></button>
          <button type="button" class="lp-btn" data-export="ps-latex" data-cursor="pointer"><span>ApJ LaTeX</span></button>
        </div>
      `;

      this.subbarEl.querySelectorAll<HTMLButtonElement>('[data-ps-preset]').forEach((btn) => {
        btn.addEventListener('click', () => {
          if (this.destroyed) return;
          const p = btn.dataset.psPreset as PhaseSpacePresetId;
          if (
            (p === 'tng_cluster' || p === 'virgo_group' || p === 'session_catalog') &&
            p !== this.phasePreset
          ) {
            uisfx.play('click');
            this.phasePreset = p;
            this.renderSubbar();
            void this.fetchPhaseSpaceAnalysis();
          }
        });
      });

      this.subbarEl
        .querySelector<HTMLInputElement>('[data-toggle="zones"]')
        ?.addEventListener('change', (e) => {
          if (this.destroyed) return;
          this.showRheeZones = Boolean((e.target as HTMLInputElement | null)?.checked);
          this.drawActiveCanvases();
        });
      this.subbarEl
        .querySelector<HTMLInputElement>('[data-toggle="caustic"]')
        ?.addEventListener('change', (e) => {
          if (this.destroyed) return;
          this.showCaustic = Boolean((e.target as HTMLInputElement | null)?.checked);
          this.drawActiveCanvases();
        });

      this.subbarEl.querySelector('[data-export="ps-csv"]')?.addEventListener('click', () => {
        if (this.destroyed || !this.phaseData || typeof this.phaseData.csv !== 'string') return;
        downloadTextFile(
          this.phaseData.csv,
          `halosight_phase_space_${sanitizeFilenamePart(this.phaseData.preset)}_rhee17.csv`,
          'text/csv;charset=utf-8',
        );
        this.opts.onNotify?.('Exported Phase-Space CSV', 'Rhee+17 satellite table');
      });
      this.subbarEl.querySelector('[data-export="ps-latex"]')?.addEventListener('click', () => {
        if (this.destroyed || !this.phaseData || typeof this.phaseData.latex !== 'string') return;
        void copyTextToClipboard(this.phaseData.latex)
          .then((ok) => {
            if (this.destroyed) return;
            this.opts.onNotify?.(
              ok ? 'Copied ApJ LaTeX Table' : 'Copy unavailable',
              ok ? 'Rhee+17 infall zone summary' : 'Clipboard access denied',
            );
          })
          .catch(() => {
            if (this.destroyed) return;
            this.opts.onNotify?.('Copy unavailable', 'Clipboard access denied');
          });
      });
    }
  }

  private async ensureActiveTabData(): Promise<void> {
    if (this.activeTab === 'lensing') {
      if (this.lensingData && !this.pendingLensRefresh) {
        this.renderLensingBody();
      } else {
        this.pendingLensRefresh = false;
        await this.fetchLensingAnalysis();
      }
    } else if (this.phaseData) {
      this.renderPhaseSpaceBody();
    } else {
      await this.fetchPhaseSpaceAnalysis();
    }
  }

  private async fetchLensingAnalysis(): Promise<void> {
    if (this.destroyed) return;
    this.clearLensDebounceTimer?.(false);
    this.pendingLensRefresh = false;
    this.analyzeAbortController?.abort();
    const controller = new AbortController();
    this.analyzeAbortController = controller;
    const seq = ++this.reqSeq;
    this.errorMsg = null;
    const { zLens, zSource } = clampLensingRedshifts(this.zLens, this.zSource);
    this.zLens = zLens;
    this.zSource = zSource;
    if (!this.lensingData) {
      this.releaseSourceDragLock();
      this.lastMapRect = null;
      this.bodyEl.innerHTML = renderSkeletonCardStack({
        label: 'Solving 2D FFT gravitational lensing potential and ray-tracing arcs',
        cards: [
          { titleWidth: 48, lineWidths: [84, 62] },
          { titleWidth: 54, lineWidths: [76, 64] },
          { titleWidth: 42, lineWidths: [70, 50] },
        ],
      });
    }
    try {
      const resp = await fetch(`${API_BASE}/api/lensing/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          preset: this.lensingPreset,
          z_l: zLens,
          z_s: zSource,
          grid_n: 128,
        }),
        signal: controller.signal,
      });
      if (this.destroyed || controller.signal.aborted || seq !== this.reqSeq) return;
      if (!resp.ok) {
        const err = await resp.json().catch(() => null);
        throw new Error(readHttpErrorMessage(err, resp.statusText, resp.status));
      }
      const data = await resp.json();
      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        throw new Error('Invalid lensing analysis payload');
      }
      if (this.destroyed || controller.signal.aborted || seq !== this.reqSeq || this.activeTab !== 'lensing') return;
      this.lensingData = data as LensingMapsResult;
      this.renderLensingBody();
    } catch (e) {
      if (this.destroyed || controller.signal.aborted || seq !== this.reqSeq) return;
      this.releaseSourceDragLock();
      this.lastMapRect = null;
      this.errorMsg = e instanceof Error ? e.message : String(e);
      this.bodyEl.innerHTML = `<div class="lp-status-banner" role="alert" aria-live="polite">Lensing computation failed: ${escapeHtml(this.errorMsg)}</div>`;
    } finally {
      if (this.analyzeAbortController === controller) {
        this.analyzeAbortController = null;
      }
    }
  }

  private async downloadLensingFits(): Promise<void> {
    if (this.destroyed || !this.openState || !this.lensingData) return;
    this.fitsAbortController?.abort();
    const controller = new AbortController();
    this.fitsAbortController = controller;
    const { zLens, zSource } = clampLensingRedshifts(this.zLens, this.zSource);
    const betaX =
      typeof this.lensingData.mock_arcs?.beta_x_arcsec === 'number' &&
      Number.isFinite(this.lensingData.mock_arcs.beta_x_arcsec)
        ? this.lensingData.mock_arcs.beta_x_arcsec
        : 0;
    const betaY =
      typeof this.lensingData.mock_arcs?.beta_y_arcsec === 'number' &&
      Number.isFinite(this.lensingData.mock_arcs.beta_y_arcsec)
        ? this.lensingData.mock_arcs.beta_y_arcsec
        : 0;
    try {
      const resp = await fetch(`${API_BASE}/api/lensing/fits`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cache_key: this.lensingData.cache_key,
          preset: this.lensingPreset,
          z_l: zLens,
          z_s: zSource,
          grid_n: this.lensingData.grid_n,
          layer: this.mapLayer,
          beta_x_arcsec: betaX,
          beta_y_arcsec: betaY,
        }),
        signal: controller.signal,
      });
      if (this.destroyed || controller.signal.aborted) return;
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
      const blob = await resp.blob();
      if (this.destroyed || controller.signal.aborted || !this.lensingData) return;
      const fname = `halosight_lensing_${sanitizeFilenamePart(this.lensingData.preset)}_${sanitizeFilenamePart(this.mapLayer)}.fits`;
      downloadBlobFile(fname, blob);
      this.opts.onNotify?.('Downloaded 2D FITS/WCS Map', fname);
    } catch (e) {
      if (this.destroyed || controller.signal.aborted) return;
      this.opts.onNotify?.('FITS Export Failed', e instanceof Error ? e.message : String(e));
    } finally {
      if (this.fitsAbortController === controller) {
        this.fitsAbortController = null;
      }
    }
  }

  private async fetchPhaseSpaceAnalysis(): Promise<void> {
    if (this.destroyed) return;
    this.clearLensDebounceTimer?.(false);
    this.analyzeAbortController?.abort();
    const controller = new AbortController();
    this.analyzeAbortController = controller;
    const seq = ++this.reqSeq;
    this.errorMsg = null;
    if (!this.phaseData) {
      this.releaseSourceDragLock();
      this.bodyEl.innerHTML = renderSkeletonCardStack({
        label: 'Projecting cluster satellites into Rhee+17 phase space',
        cards: [
          { titleWidth: 50, lineWidths: [82, 60] },
          { titleWidth: 44, lineWidths: [76, 58] },
          { titleWidth: 56, lineWidths: [72, 48] },
        ],
      });
    }
    try {
      const resp = await fetch(`${API_BASE}/api/phase-space/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          preset: this.phasePreset,
        }),
        signal: controller.signal,
      });
      if (this.destroyed || controller.signal.aborted || seq !== this.reqSeq) return;
      if (!resp.ok) {
        const err = await resp.json().catch(() => null);
        throw new Error(readHttpErrorMessage(err, resp.statusText, resp.status));
      }
      const data = await resp.json();
      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        throw new Error('Invalid phase-space analysis payload');
      }
      if (this.destroyed || controller.signal.aborted || seq !== this.reqSeq || this.activeTab !== 'phase-space') return;
      this.phaseData = data as PhaseSpaceResult;
      this.hoveredSat = null;
      this.renderPhaseSpaceBody();
    } catch (e) {
      if (this.destroyed || controller.signal.aborted || seq !== this.reqSeq) return;
      this.releaseSourceDragLock();
      this.errorMsg = e instanceof Error ? e.message : String(e);
      this.bodyEl.innerHTML = `<div class="lp-status-banner" role="alert" aria-live="polite">Phase-space analysis failed: ${escapeHtml(this.errorMsg)}</div>`;
    } finally {
      if (this.analyzeAbortController === controller) {
        this.analyzeAbortController = null;
      }
    }
  }

  private renderLensingBody(): void {
    const d = this.lensingData;
    if (!d || this.destroyed) return;
    this.releaseSourceDragLock();
    this.lastMapRect = null;
    this.sourcePillEl.textContent =
      typeof d.source_label === 'string' && d.source_label.trim().length > 0 ? d.source_label : 'Ready';

    const regimeClass = d.is_supercritical ? 'is-strong' : 'is-weak';
    const regimeText = d.is_supercritical ? 'Supercritical' : 'Subcritical';

    this.bodyEl.innerHTML = `
      <div class="lp-kpi-row-5">
        <div class="lp-kpi-card">
          <div class="lp-kpi-k">${formatMathHtml('$\\Sigma_{\\rm crit}(z_l, z_s)$')}</div>
          <div class="lp-kpi-v">${safeRoundLocale(d.cosmology?.sigma_crit_msun_pc2)} ${formatMathHtml('$M_\\odot\\,\\mathrm{pc}^{-2}$')}</div>
          <div class="lp-kpi-sub">${formatMathHtml(`$D_l=${safeFixed(d.cosmology?.d_l_mpc, 0)}$ Mpc, $D_s=${safeFixed(d.cosmology?.d_s_mpc, 0)}$ Mpc`)}</div>
        </div>
        <div class="lp-kpi-card">
          <div class="lp-kpi-k">${formatMathHtml('Einstein Radius $\\theta_E$')}</div>
          <div class="lp-kpi-v">${safeFixed(d.theta_e_arcsec, 2)}''</div>
          <div class="lp-kpi-sub">${formatMathHtml(`$R_E = ${safeFixed(d.r_e_kpc, 1)}$ kpc, ${safeFixed(d.cosmology?.kpc_per_arcsec, 2)} kpc/''`)}</div>
        </div>
        <div class="lp-kpi-card">
          <div class="lp-kpi-k">${formatMathHtml('Peak Convergence $\\kappa_{\\max}$')}</div>
          <div class="lp-kpi-v-row">
            <span class="lp-kpi-v">${safeFixed(d.kappa_max, 2)}</span>
            <span class="lp-pill ${regimeClass}">${regimeText}</span>
          </div>
          <div class="lp-kpi-sub">${formatMathHtml(`Peak $|\\gamma| = ${safeFixed(d.gamma_max, 2)}$`)}</div>
        </div>
        <div class="lp-kpi-card">
          <div class="lp-kpi-k">${formatMathHtml('Max Magnification $|\\mu|_{\\max}$')}</div>
          <div class="lp-kpi-v" data-slot="mu-kpi">${safeFixed(d.abs_mu_max, 1)}x</div>
          <div class="lp-kpi-sub" data-slot="src-mu-sub">${formatMathHtml(`Source flux $\\mu_{\\rm tot} = ${safeFixed(d.mock_arcs?.total_magnification, 1)}\\times$`)}</div>
        </div>
        <div class="lp-kpi-card">
          <div class="lp-kpi-k">${formatMathHtml('Background Source $(\\beta_x, \\beta_y)$')}</div>
          <div class="lp-kpi-v" data-slot="beta-kpi">(${safeFixed(d.mock_arcs?.beta_x_arcsec, 2)}'', ${safeFixed(d.mock_arcs?.beta_y_arcsec, 2)}'')</div>
          <div class="lp-kpi-sub" data-slot="rt-ms-sub">Ray-trace ${safeFixed(d.mock_arcs?.elapsed_ms, 2)} ms, Drag on map</div>
        </div>
      </div>
      <div class="lp-split-main">
        <div class="lp-panel">
          <div class="lp-panel-head">
            <span class="lp-panel-title">${formatMathHtml('2D Lensing Sky Plane ($\\kappa, |\\gamma|, |\\mu|$ & Mock JWST Arcs)')}</span>
            <div class="lp-controls-row">
              <button type="button" class="lp-btn lp-btn-xs" data-src-jump="ring" data-cursor="pointer" data-tooltip="Center source for Einstein ring">Ring (0,0)</button>
              <button type="button" class="lp-btn lp-btn-xs" data-src-jump="arc" data-cursor="pointer" data-tooltip="Place near tangential caustic for giant arc">Giant Arc</button>
              <button type="button" class="lp-btn lp-btn-xs" data-src-jump="quad" data-cursor="pointer" data-tooltip="Place inside diamond caustic for quad image">Quad</button>
            </div>
          </div>
          <div class="lp-canvas-wrap">
            <canvas role="img" class="lp-canvas is-draggable" data-canvas="lensing-map" data-cursor="crosshair" aria-label="Lensing Phase Space lensing 2D spatial map plot"></canvas>
            <div class="lp-drag-hint">Click &amp; drag gold crosshair to move background source across caustic</div>
          </div>
        </div>
        <div class="lp-panel">
          <div class="lp-panel-head">
            <span class="lp-panel-title">${formatMathHtml('Weak-Lensing Excess Surface Density $\\Delta\\Sigma(R)$')}</span>
            <span class="lp-panel-meta">${formatMathHtml(`$\\log_{10} M_{200c} = ${safeLog10Fixed(d.m200c_msun, 2)}$, $c_{200c} = ${safeFixed(d.c200c, 1)}$`)}</span>
          </div>
          <div class="lp-canvas-wrap">
            <canvas role="img" class="lp-canvas" data-canvas="delta-sigma" data-cursor="crosshair" aria-label="Lensing Phase Space delta sigma plot"></canvas>
          </div>
        </div>
      </div>
    `;

    this.bindLensingCanvasInteractions();
    this.scheduleDrawActiveCanvases();
  }

  private bindLensingCanvasInteractions(): void {
    const d = this.lensingData;
    if (!d) return;

    this.bodyEl.querySelectorAll<HTMLButtonElement>('[data-src-jump]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (this.destroyed || !this.lensingData) return;
        const mode = btn.dataset.srcJump;
        const rawScale =
          typeof d.theta_e_arcsec === 'number' && Number.isFinite(d.theta_e_arcsec) && d.theta_e_arcsec > 0.2
            ? d.theta_e_arcsec
            : typeof d.half_extent_arcsec === 'number' && Number.isFinite(d.half_extent_arcsec)
              ? d.half_extent_arcsec * 0.25
              : 0;
        if (!Number.isFinite(rawScale) || rawScale <= 0) return;
        let bx = 0.0;
        let by = 0.0;
        if (mode === 'arc') {
          bx = 0.16 * rawScale;
          by = -0.09 * rawScale;
        } else if (mode === 'quad') {
          bx = 0.055 * rawScale;
          by = 0.045 * rawScale;
        }
        this.mapLayer = 'lensed_arc';
        this.renderSubbar();
        this.triggerRaytrace(bx, by);
      });
    });

    const canvas = this.bodyEl.querySelector<HTMLCanvasElement>('[data-canvas="lensing-map"]');
    if (!canvas) return;

    const pointerToArcsec = (ev: PointerEvent): [number, number] | null => {
      if (!Number.isFinite(ev.clientX) || !Number.isFinite(ev.clientY)) return null;
      const rect = canvas.getBoundingClientRect();
      const mapRect = this.lastMapRect;
      if (
        !mapRect ||
        !Number.isFinite(rect.width) ||
        !Number.isFinite(rect.height) ||
        rect.width <= 0 ||
        rect.height <= 0 ||
        !Number.isFinite(mapRect.size) ||
        mapRect.size <= 0 ||
        !Number.isFinite(mapRect.halfArcsec) ||
        mapRect.halfArcsec <= 0
      ) {
        return null;
      }
      const px = ev.clientX - rect.left;
      const py = ev.clientY - rect.top;
      const u = (px - mapRect.x0) / mapRect.size;
      const v = (py - mapRect.y0) / mapRect.size;
      const clampedU = Math.max(0.02, Math.min(0.98, u));
      const clampedV = Math.max(0.02, Math.min(0.98, v));
      const bx = (clampedU * 2 - 1) * mapRect.halfArcsec;
      const by = (1 - clampedV * 2) * mapRect.halfArcsec;
      return Number.isFinite(bx) && Number.isFinite(by) ? [bx, by] : null;
    };

    canvas.addEventListener('pointerdown', (ev) => {
      if (this.destroyed || (typeof ev.button === 'number' && ev.button !== 0)) return;
      const pt = pointerToArcsec(ev);
      if (!pt) return;
      this.draggingSource = true;
      setElementCursor(canvas, 'grabbing');
      lockGlobalCursor('grabbing');
      try {
        if (typeof canvas.setPointerCapture === 'function') {
          canvas.setPointerCapture(ev.pointerId);
        }
      } catch {
        // Ignore synthetic/headless pointer capture errors
      }
      this.triggerRaytrace(pt[0], pt[1]);
    });

    canvas.addEventListener('pointermove', (ev) => {
      if (this.destroyed || !this.draggingSource) return;
      const pt = pointerToArcsec(ev);
      if (!pt) return;
      this.triggerRaytrace(pt[0], pt[1]);
    });

    const stopDrag = (ev?: PointerEvent) => {
      if (!this.draggingSource) return;
      this.releaseSourceDragLock();
      setElementCursor(canvas, 'crosshair');
      try {
        if (
          ev &&
          typeof canvas.hasPointerCapture === 'function' &&
          typeof canvas.releasePointerCapture === 'function' &&
          canvas.hasPointerCapture(ev.pointerId)
        ) {
          canvas.releasePointerCapture(ev.pointerId);
        }
      } catch {
        // Ignore synthetic/headless pointer release errors
      }
    };
    canvas.addEventListener('pointerup', stopDrag);
    canvas.addEventListener('pointercancel', stopDrag);
    canvas.addEventListener('lostpointercapture', () => stopDrag());
  }

  private triggerRaytrace(bx: number, by: number): void {
    if (this.destroyed || !this.openState || !this.lensingData) return;
    if (!Number.isFinite(bx) || !Number.isFinite(by)) return;
    const half = this.lensingData.half_extent_arcsec;
    const clampedBx = Number.isFinite(half) && half > 0 ? Math.max(-half, Math.min(half, bx)) : bx;
    const clampedBy = Number.isFinite(half) && half > 0 ? Math.max(-half, Math.min(half, by)) : by;
    if (this.raytraceInFlight) {
      this.pendingBeta = [clampedBx, clampedBy];
      return;
    }
    this.raytraceInFlight = true;
    const cacheKey = this.lensingData.cache_key;
    const preset = this.lensingPreset;
    const { zLens, zSource } = clampLensingRedshifts(this.zLens, this.zSource);
    const gridN = this.lensingData.grid_n;

    void (async () => {
      if (this.destroyed) {
        this.raytraceInFlight = false;
        this.pendingBeta = null;
        return;
      }
      this.raytraceAbortController?.abort();
      const controller = new AbortController();
      this.raytraceAbortController = controller;
      try {
        const resp = await fetch(`${API_BASE}/api/lensing/raytrace`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            cache_key: cacheKey,
            preset,
            z_l: zLens,
            z_s: zSource,
            grid_n: gridN,
            beta_x_arcsec: clampedBx,
            beta_y_arcsec: clampedBy,
          }),
          signal: controller.signal,
        });
        if (
          !this.destroyed &&
          !controller.signal.aborted &&
          this.activeTab === 'lensing' &&
          resp.ok &&
          this.lensingData &&
          this.lensingData.cache_key === cacheKey
        ) {
          const arc = await resp.json();
          if (
            this.destroyed ||
            controller.signal.aborted ||
            this.activeTab !== 'lensing' ||
            !this.lensingData ||
            this.lensingData.cache_key !== cacheKey ||
            !arc ||
            typeof arc !== 'object' ||
            Array.isArray(arc)
          ) {
            return;
          }
          const parsedArc = arc as LensedArcResult;
          this.lensingData.mock_arcs = {
            ...parsedArc,
            lensed_flux: Array.isArray(parsedArc.lensed_flux) ? parsedArc.lensed_flux : [],
            lensed_core_flux: Array.isArray(parsedArc.lensed_core_flux) ? parsedArc.lensed_core_flux : [],
          };
          const betaKpi = this.bodyEl.querySelector('[data-slot="beta-kpi"]');
          if (betaKpi) {
            betaKpi.textContent = `(${safeFixed(parsedArc.beta_x_arcsec, 2)}'', ${safeFixed(parsedArc.beta_y_arcsec, 2)}'')`;
          }
          const srcMuSub = this.bodyEl.querySelector('[data-slot="src-mu-sub"]');
          if (srcMuSub) {
            srcMuSub.innerHTML = formatMathHtml(
              `Source flux $\\mu_{\\rm tot} = ${safeFixed(parsedArc.total_magnification, 1)}\\times$`,
            );
          }
          const rtMsSub = this.bodyEl.querySelector('[data-slot="rt-ms-sub"]');
          if (rtMsSub) {
            rtMsSub.textContent = `Ray-trace ${safeFixed(parsedArc.elapsed_ms, 2)} ms, Drag on map`;
          }
          this.drawLensingMapCanvas();
        }
      } catch {
        // Ignore transient aborted/network errors during rapid drag
      } finally {
        if (this.raytraceAbortController === controller) {
          this.raytraceAbortController = null;
        }
        this.raytraceInFlight = false;
        if (!this.destroyed && !controller.signal.aborted && this.openState && this.pendingBeta) {
          const next = this.pendingBeta;
          this.pendingBeta = null;
          this.triggerRaytrace(next[0], next[1]);
        } else if (this.destroyed || !this.openState) {
          this.pendingBeta = null;
        }
      }
    })();
  }

  private renderPhaseSpaceBody(): void {
    const d = this.phaseData;
    if (!d || this.destroyed) return;
    this.releaseSourceDragLock();
    this.sourcePillEl.textContent =
      typeof d.source_label === 'string' && d.source_label.trim().length > 0 ? d.source_label : 'Ready';

    const zoneStats = Array.isArray(d.zone_stats) ? d.zone_stats : [];
    const zA = zoneStats[0];
    const zE = zoneStats[zoneStats.length - 1];
    const zoneColors: Record<string, string> = {
      A: 'rgba(56, 189, 248, 0.22); color: #38bdf8',
      B: 'rgba(52, 211, 153, 0.22); color: #34d399',
      C: 'rgba(250, 204, 21, 0.22); color: #eab308',
      D: 'rgba(251, 146, 60, 0.22); color: #f97316',
      E: 'rgba(248, 113, 113, 0.22); color: #ef4444',
    };

    const rowsHtml = zoneStats
      .map((z) => {
        const code = String(z?.code ?? '');
        const styleBg = Object.prototype.hasOwnProperty.call(zoneColors, code) ? zoneColors[code] : '';
        return `
          <tr>
            <td><span class="lp-zone-tag" style="background: ${styleBg}">${escapeHtml(code)}</span>${escapeHtml(String(z?.short_label ?? ''))}</td>
            <td>${typeof z?.count === 'number' && Number.isFinite(z.count) ? z.count : '—'}</td>
            <td>${safeScaledFixed(z?.f_quenched, 100, 0)}%</td>
            <td>${safeScaledFixed(z?.f_hi_poor, 100, 0)}%</td>
            <td>${safeFixed(z?.median_t_infall_gyr, 2)} Gyr</td>
            <td>${safeFixed(z?.median_log_mstar, 2)}</td>
          </tr>
        `;
      })
      .join('');

    const nSatStr = typeof d.n_satellites === 'number' && Number.isFinite(d.n_satellites) ? String(d.n_satellites) : '—';
    this.bodyEl.innerHTML = `
      <div class="lp-kpi-row-4">
        <div class="lp-kpi-card">
          <div class="lp-kpi-k">${formatMathHtml('Host Halo $M_{200c}$ & $R_{200c}$')}</div>
          <div class="lp-kpi-v">${formatMathHtml(`$10^{${safeLog10Fixed(d.m200c_msun, 2)}}\\,M_\\odot$`)}</div>
          <div class="lp-kpi-sub">${formatMathHtml(`$R_{200c} = ${safeFixed(d.r200c_kpc, 0)}$ kpc, $c_{200c} = ${safeFixed(d.c200c, 1)}$`)}</div>
        </div>
        <div class="lp-kpi-card">
          <div class="lp-kpi-k">${formatMathHtml('Velocity Dispersion $\\sigma_v$')}</div>
          <div class="lp-kpi-v">${safeFixed(d.sigma_v_kms, 0)} ${formatMathHtml('km/s')}</div>
          <div class="lp-kpi-sub">${formatMathHtml(`$N_{\\rm sat} = ${nSatStr}$ satellites, $z = ${safeFixed(d.redshift, 2)}$`)}</div>
        </div>
        <div class="lp-kpi-card">
          <div class="lp-kpi-k">${formatMathHtml('Quenched Fraction $f_{\\rm quenched}$')}</div>
          <div class="lp-kpi-v">${safeScaledFixed(d.global_f_quenched, 100, 1)}%</div>
          <div class="lp-kpi-sub">Zone A ${safeScaledFixed(zA?.f_quenched, 100, 0)}% to Zone E ${safeScaledFixed(zE?.f_quenched, 100, 0)}%</div>
        </div>
        <div class="lp-kpi-card">
          <div class="lp-kpi-k">${formatMathHtml('HI-Poor Fraction $f_{\\rm HI-poor}$')}</div>
          <div class="lp-kpi-v">${safeScaledFixed(d.global_f_hi_poor, 100, 1)}%</div>
          <div class="lp-kpi-sub">Zone A ${safeScaledFixed(zA?.f_hi_poor, 100, 0)}% to Zone E ${safeScaledFixed(zE?.f_hi_poor, 100, 0)}%</div>
        </div>
      </div>
      <div class="lp-split-main">
        <div class="lp-panel">
          <div class="lp-panel-head">
            <span class="lp-panel-title">${formatMathHtml('Projected Phase-Space ($r_{\\rm proj}/R_{200c}$ vs. $|v_{\\rm los}|/\\sigma_v$)')}</span>
            <span class="lp-panel-meta">Rhee+17 Zones A-E, Oman+13 Caustic</span>
          </div>
          <div class="lp-canvas-wrap">
            <canvas role="img" class="lp-canvas" data-canvas="phase-space" data-cursor="crosshair" aria-label="Lensing Phase Space phase diagram space plot"></canvas>
            <div class="lp-hover-badge" data-slot="ps-hover"></div>
          </div>
        </div>
        <div class="lp-right-col">
          <div class="lp-panel" style="flex: 1.15 1 0;">
            <div class="lp-panel-head">
              <span class="lp-panel-title">${formatMathHtml('Environmental Quenching & HI Depletion by Zone')}</span>
              <span class="lp-panel-meta">68% Wilson CI</span>
            </div>
            <div class="lp-canvas-wrap">
              <canvas role="img" class="lp-canvas" data-canvas="zone-bars" data-cursor="crosshair" aria-label="Lensing Phase Space zone bars plot"></canvas>
            </div>
          </div>
          <div class="lp-table-wrap">
            <table class="lp-table">
              <thead>
                <tr>
                  <th>Rhee+17 Zone</th>
                  <th>${formatMathHtml('$N_{\\rm sat}$')}</th>
                  <th>${formatMathHtml('$f_{\\rm quenched}$')}</th>
                  <th>${formatMathHtml('$f_{\\rm HI-poor}$')}</th>
                  <th>${formatMathHtml('Med $t_{\\rm infall}$')}</th>
                  <th>${formatMathHtml('Med $\\log M_\\star$')}</th>
                </tr>
              </thead>
              <tbody>${rowsHtml}</tbody>
            </table>
          </div>
        </div>
      </div>
    `;

    this.bindPhaseSpaceHover();
    this.scheduleDrawActiveCanvases();
  }

  private bindPhaseSpaceHover(): void {
    const canvas = this.bodyEl.querySelector<HTMLCanvasElement>('[data-canvas="phase-space"]');
    const badge = this.bodyEl.querySelector<HTMLElement>('[data-slot="ps-hover"]');
    if (!canvas || !badge || !this.phaseData) return;

    canvas.addEventListener('pointermove', (ev) => {
      if (this.destroyed) return;
      const d = this.phaseData;
      if (!d || !Array.isArray(d.satellites)) return;
      if (!Number.isFinite(ev.clientX) || !Number.isFinite(ev.clientY)) return;
      const rect = canvas.getBoundingClientRect();
      if (!Number.isFinite(rect.width) || !Number.isFinite(rect.height)) return;
      const px = ev.clientX - rect.left;
      const py = ev.clientY - rect.top;
      const padL = 52;
      const padR = 16;
      const padT = 18;
      const padB = 42;
      const pw = rect.width - padL - padR;
      const ph = rect.height - padT - padB;
      if (pw <= 10 || ph <= 10) return;

      let best: PhaseSpaceSatellite | null = null;
      let bestDist2 = 16 * 16;
      for (const s of d.satellites) {
        if (!s || !Number.isFinite(s.r_over_r200) || !Number.isFinite(s.abs_v_over_sigma)) continue;
        const sx = padL + (s.r_over_r200 / 3.0) * pw;
        const sy = padT + (1 - s.abs_v_over_sigma / 3.5) * ph;
        const d2 = (sx - px) ** 2 + (sy - py) ** 2;
        if (d2 < bestDist2) {
          bestDist2 = d2;
          best = s;
        }
      }
      if (best !== this.hoveredSat) {
        this.hoveredSat = best;
        setElementCursor(canvas, best ? 'pointer' : 'crosshair');
        if (best) {
          badge.style.display = 'block';
          badge.textContent = `Subhalo #${best.id}, Zone ${String(best.zone_code ?? '')}, r/R200=${safeFixed(best.r_over_r200, 2)}, |v|/sv=${safeFixed(best.abs_v_over_sigma, 2)}, t_infall=${safeFixed(best.t_infall_gyr, 1)} Gyr, ${best.is_quenched ? 'Quenched' : 'Star-Forming'}`;
        } else {
          badge.style.display = 'none';
        }
        this.drawPhaseSpaceCanvas();
      }
    });

    canvas.addEventListener('pointerleave', () => {
      if (this.destroyed) return;
      setElementCursor(canvas, 'crosshair');
      if (this.hoveredSat) {
        this.hoveredSat = null;
        badge.style.display = 'none';
        this.drawPhaseSpaceCanvas();
      }
    });
  }

  private drawActiveCanvases(): void {
    if (this.destroyed || !this.openState) return;
    if (this.activeTab === 'lensing') {
      this.drawLensingMapCanvas();
      this.drawDeltaSigmaCanvas();
    } else {
      this.drawPhaseSpaceCanvas();
      this.drawZoneBarsCanvas();
    }
  }

  private setupCanvas(canvas: HTMLCanvasElement): { ctx: CanvasRenderingContext2D; w: number; h: number } | null {
    const rect = canvas.getBoundingClientRect();
    const rawW = Number.isFinite(rect.width) ? rect.width : 0;
    const rawH = Number.isFinite(rect.height) ? rect.height : 0;
    const w = Math.max(100, Math.floor(rawW));
    const h = Math.max(100, Math.floor(rawH));
    const rawDpr = typeof window !== 'undefined' ? window.devicePixelRatio : 1;
    const dpr = Number.isFinite(rawDpr) && rawDpr > 0 ? Math.min(rawDpr, 2) : 1;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w, h };
  }

  private drawLensingMapCanvas(): void {
    const d = this.lensingData;
    const canvas = this.bodyEl.querySelector<HTMLCanvasElement>('[data-canvas="lensing-map"]');
    if (!d || !canvas) return;
    if (!Number.isFinite(d.grid_n) || d.grid_n < 1 || d.grid_n > 2048) return;
    if (!Number.isFinite(d.half_extent_arcsec) || d.half_extent_arcsec <= 0) return;
    const setup = this.setupCanvas(canvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const light = this.isLightTheme();

    ctx.fillStyle = light ? '#fcfbf7' : '#080c14';
    ctx.fillRect(0, 0, w, h);

    const padL = 52;
    const padR = 54;
    const padT = 16;
    const padB = 42;
    const size = Math.max(80, Math.min(w - padL - padR, h - padT - padB));
    const x0 = Math.floor(padL + (w - padL - padR - size) * 0.5);
    const y0 = Math.floor(padT + (h - padT - padB - size) * 0.5);
    this.lastMapRect = { x0, y0, size, halfArcsec: d.half_extent_arcsec };

    // Render 2D grid into offscreen ImageData
    const n = Math.floor(d.grid_n);
    const off = document.createElement('canvas');
    off.width = n;
    off.height = n;
    const octx = off.getContext('2d');
    if (!octx || typeof octx.createImageData !== 'function') return;
    const img = octx.createImageData(n, n);
    const buf = img.data;

    const kMax = Number.isFinite(d.kappa_max) && d.kappa_max > 0 ? Math.max(d.kappa_max, 0.25) : 0.25;
    const gMax = Number.isFinite(d.gamma_max) && d.gamma_max > 0 ? Math.max(d.gamma_max, 0.25) : 0.25;
    const arcFlux = Array.isArray(d.mock_arcs?.lensed_flux) ? d.mock_arcs.lensed_flux : [];
    const arcCore = Array.isArray(d.mock_arcs?.lensed_core_flux) ? d.mock_arcs.lensed_core_flux : [];
    const kappaMap = Array.isArray(d.kappa_map) ? d.kappa_map : [];
    const gammaMap = Array.isArray(d.gamma_map) ? d.gamma_map : [];
    const muMap = Array.isArray(d.mu_map) ? d.mu_map : [];

    for (let iy = 0; iy < n; iy++) {
      // Flip Y so +y is upward in sky coordinates
      const srcY = n - 1 - iy;
      const srcRow = srcY * n;
      const dstRow = iy * n;
      for (let ix = 0; ix < n; ix++) {
        const si = srcRow + ix;
        const di = (dstRow + ix) * 4;
        let r = 0;
        let g = 0;
        let b = 0;

        if (this.mapLayer === 'lensed_arc') {
          const rawArc = arcFlux[si];
          const rawCore = arcCore[si];
          const rawK = kappaMap[si];
          const fTot = typeof rawArc === 'number' && Number.isFinite(rawArc) ? Math.max(0, rawArc) : 0;
          const fCore = typeof rawCore === 'number' && Number.isFinite(rawCore) ? Math.max(0, rawCore) : 0;
          const kVal = typeof rawK === 'number' && Number.isFinite(rawK) ? Math.max(0, rawK) : 0;

          // Asinh stretch for JWST NIRCam-like dynamic range
          const sArc = Math.asinh(fTot * 7.5) / Math.asinh(7.5);
          const sCore = Math.asinh(fCore * 6.5) / Math.asinh(6.5);
          // Warm golden foreground lens BCG/elliptical glow proportional to kappa^1.8
          const fgNorm = Math.min(1, kVal / Math.max(1.2, kMax));
          const fgGlow = Math.pow(fgNorm, 1.75) * 0.62;

          // Deep-space JWST backdrop + golden foreground lens + electric sapphire/cyan lensed arcs
          r = Math.min(255, Math.round(6 + 245 * fgGlow + 78 * sArc + 215 * sCore));
          g = Math.min(255, Math.round(8 + 188 * fgGlow + 182 * sArc + 175 * sCore));
          b = Math.min(255, Math.round(16 + 102 * fgGlow + 255 * sArc + 115 * sCore));
        } else if (this.mapLayer === 'kappa') {
          const rawVal = kappaMap[si];
          const val = typeof rawVal === 'number' && Number.isFinite(rawVal) ? Math.max(0, rawVal) : 0;
          const t = Math.asinh((val / kMax) * 5.0) / Math.asinh(5.0);
          [r, g, b] = sampleRgb(CMAP_INFERNO, t);
        } else if (this.mapLayer === 'gamma') {
          const rawVal = gammaMap[si];
          const val = typeof rawVal === 'number' && Number.isFinite(rawVal) ? Math.max(0, rawVal) : 0;
          const t = Math.asinh((val / gMax) * 4.5) / Math.asinh(4.5);
          [r, g, b] = sampleRgb(CMAP_VIRIDIS, t);
        } else {
          // Signed magnification |mu| with parity tinting
          const rawMu = muMap[si];
          const mu = typeof rawMu === 'number' && Number.isFinite(rawMu) ? rawMu : 1.0;
          const sgn = mu < 0 ? -1 : 1;
          const mag = Math.log10(1 + Math.abs(mu)) / Math.log10(1 + 45.0);
          const t = 0.5 + 0.5 * sgn * Math.min(1, mag);
          [r, g, b] = sampleRgb(CMAP_MU_SIGNED, t);
        }

        buf[di] = r;
        buf[di + 1] = g;
        buf[di + 2] = b;
        buf[di + 3] = 255;
      }
    }
    octx.putImageData(img, 0, 0);

    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(off, x0, y0, size, size);

    // Clip overlays to map square
    ctx.beginPath();
    ctx.rect(x0, y0, size, size);
    ctx.clip();

    const toScreenX = (tx: number) => x0 + ((tx / d.half_extent_arcsec) * 0.5 + 0.5) * size;
    const toScreenY = (ty: number) => y0 + (0.5 - (ty / d.half_extent_arcsec) * 0.5) * size;

    if (this.showCriticalCurves) {
      // Tangential critical curve (glowing cyan dots)
      ctx.fillStyle = '#38bdf8';
      for (const pt of Array.isArray(d.tangential_critical_arcsec) ? d.tangential_critical_arcsec : []) {
        if (!Array.isArray(pt) || !Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) continue;
        const sx = toScreenX(pt[0]);
        const sy = toScreenY(pt[1]);
        ctx.fillRect(sx - 1.1, sy - 1.1, 2.2, 2.2);
      }
      // Radial critical curve (warm amber dots)
      ctx.fillStyle = '#f59e0b';
      for (const pt of Array.isArray(d.radial_critical_arcsec) ? d.radial_critical_arcsec : []) {
        if (!Array.isArray(pt) || !Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) continue;
        const sx = toScreenX(pt[0]);
        const sy = toScreenY(pt[1]);
        ctx.fillRect(sx - 1.0, sy - 1.0, 2.0, 2.0);
      }
      // Tangential caustic in source plane (subtle dashed lavender dots)
      ctx.fillStyle = 'rgba(216, 180, 254, 0.65)';
      for (const pt of Array.isArray(d.tangential_caustic_arcsec) ? d.tangential_caustic_arcsec : []) {
        if (!Array.isArray(pt) || !Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) continue;
        const sx = toScreenX(pt[0]);
        const sy = toScreenY(pt[1]);
        ctx.fillRect(sx - 0.85, sy - 0.85, 1.7, 1.7);
      }
    }

    // Draggable background source marker (gold reticle)
    if (
      typeof d.mock_arcs?.beta_x_arcsec === 'number' &&
      Number.isFinite(d.mock_arcs.beta_x_arcsec) &&
      typeof d.mock_arcs?.beta_y_arcsec === 'number' &&
      Number.isFinite(d.mock_arcs.beta_y_arcsec)
    ) {
      const srcX = toScreenX(d.mock_arcs.beta_x_arcsec);
      const srcY = toScreenY(d.mock_arcs.beta_y_arcsec);
      ctx.strokeStyle = '#facc15';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(srcX, srcY, 6.5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(srcX - 11, srcY);
      ctx.lineTo(srcX - 3.5, srcY);
      ctx.moveTo(srcX + 3.5, srcY);
      ctx.lineTo(srcX + 11, srcY);
      ctx.moveTo(srcX, srcY - 11);
      ctx.lineTo(srcX, srcY - 3.5);
      ctx.moveTo(srcX, srcY + 3.5);
      ctx.lineTo(srcX, srcY + 11);
      ctx.stroke();
    }

    // Physical scalebar inside bottom-right of map
    const kpcPerArcsec = d.cosmology?.kpc_per_arcsec;
    if (
      typeof d.half_extent_kpc === 'number' &&
      Number.isFinite(d.half_extent_kpc) &&
      typeof kpcPerArcsec === 'number' &&
      Number.isFinite(kpcPerArcsec) &&
      kpcPerArcsec > 0
    ) {
      const barKpc = d.half_extent_kpc > 100 ? 100 : 10;
      const barArcsec = barKpc / kpcPerArcsec;
      const barPx = (barArcsec / (2 * d.half_extent_arcsec)) * size;
      if (Number.isFinite(barPx) && barPx > 22 && barPx < size * 0.45) {
        const bx2 = x0 + size - 10;
        const bx1 = bx2 - barPx;
        const by = y0 + size - 12;
        ctx.strokeStyle = '#f8fafc';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(bx1, by);
        ctx.lineTo(bx2, by);
        ctx.stroke();
        ctx.fillStyle = '#f8fafc';
        ctx.font = `600 10px ${UI_MONO}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.fillText(`${barKpc} kpc`, 0.5 * (bx1 + bx2), by - 3);
      }
    }

    // Top-left map legend pill for critical curves
    if (this.showCriticalCurves) {
      ctx.fillStyle = 'rgba(8, 12, 20, 0.72)';
      ctx.fillRect(x0 + 7, y0 + 7, 168, 20);
      ctx.font = `500 9.5px ${UI_SANS}`;
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      ctx.fillStyle = '#38bdf8';
      ctx.fillRect(x0 + 13, y0 + 15, 7, 3);
      ctx.fillStyle = '#e2e8f0';
      ctx.fillText('Tan Crit', x0 + 24, y0 + 17);
      ctx.fillStyle = '#f59e0b';
      ctx.fillRect(x0 + 68, y0 + 15, 7, 3);
      ctx.fillStyle = '#e2e8f0';
      ctx.fillText('Rad', x0 + 79, y0 + 17);
      ctx.fillStyle = '#d8b4fe';
      ctx.fillRect(x0 + 104, y0 + 15, 7, 3);
      ctx.fillStyle = '#e2e8f0';
      ctx.fillText('Caustic', x0 + 115, y0 + 17);
    }

    ctx.restore();

    // Frame border
    ctx.strokeStyle = light ? 'rgba(17, 24, 39, 0.35)' : 'rgba(148, 163, 184, 0.35)';
    ctx.lineWidth = 1;
    ctx.strokeRect(x0 + 0.5, y0 + 0.5, size - 1, size - 1);

    // Axis ticks (arcsec)
    const ink = light ? '#1f2937' : '#cbd5e1';
    const ticks = [-1, -0.5, 0, 0.5, 1];
    ctx.fillStyle = ink;
    ctx.font = `500 10px ${UI_MONO}`;
    for (const f of ticks) {
      const val = f * d.half_extent_arcsec;
      const lbl = Math.abs(val) >= 10 ? val.toFixed(0) : val.toFixed(1);
      const sx = x0 + (f * 0.5 + 0.5) * size;
      const sy = y0 + (0.5 - f * 0.5) * size;

      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(`${lbl}''`, sx, y0 + size + 5);

      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${lbl}''`, x0 - 6, sy);
    }

    drawMathText(ctx, 'θ_{x} [arcsec]', x0 + size * 0.5, y0 + size + 27, {
      align: 'center',
      baseline: 'middle',
      color: ink,
      size: 11,
    });
    ctx.save();
    ctx.translate(14, y0 + size * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'θ_{y} [arcsec]', 0, 0, {
      align: 'center',
      baseline: 'middle',
      color: ink,
      size: 11,
    });
    ctx.restore();

    // Compact vertical colorbar on right
    const cbX = x0 + size + 12;
    const cbW = 10;
    const cbStops =
      this.mapLayer === 'kappa'
        ? CMAP_INFERNO
        : this.mapLayer === 'gamma'
          ? CMAP_VIRIDIS
          : this.mapLayer === 'mu'
            ? CMAP_MU_SIGNED
            : null;
    if (cbStops) {
      for (let py = 0; py < size; py++) {
        const t = 1 - py / Math.max(1, size - 1);
        const [cr, cg, cb] = sampleRgb(cbStops, t);
        ctx.fillStyle = `rgb(${cr},${cg},${cb})`;
        ctx.fillRect(cbX, y0 + py, cbW, 1.5);
      }
      ctx.strokeStyle = light ? 'rgba(17,24,39,0.28)' : 'rgba(148,163,184,0.35)';
      ctx.strokeRect(cbX + 0.5, y0 + 0.5, cbW - 1, size - 1);
      ctx.fillStyle = ink;
      ctx.font = `500 9.5px ${UI_MONO}`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      const topLbl =
        this.mapLayer === 'kappa'
          ? kMax.toFixed(1)
          : this.mapLayer === 'gamma'
            ? gMax.toFixed(1)
            : '+45';
      const botLbl = this.mapLayer === 'mu' ? '-45' : '0.0';
      ctx.fillText(topLbl, cbX + cbW + 4, y0);
      ctx.textBaseline = 'bottom';
      ctx.fillText(botLbl, cbX + cbW + 4, y0 + size);
    }
  }

  private drawDeltaSigmaCanvas(): void {
    const d = this.lensingData;
    const canvas = this.bodyEl.querySelector<HTMLCanvasElement>('[data-canvas="delta-sigma"]');
    if (!d || !canvas) return;
    const setup = this.setupCanvas(canvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const light = this.isLightTheme();

    ctx.fillStyle = light ? '#fcfbf7' : '#080c14';
    ctx.fillRect(0, 0, w, h);

    const bins = Array.isArray(d.delta_sigma_profile)
      ? d.delta_sigma_profile.filter(
          (b) =>
            b &&
            typeof b.r_mid_kpc === 'number' &&
            Number.isFinite(b.r_mid_kpc) &&
            b.r_mid_kpc > 0 &&
            typeof b.delta_sigma_msun_pc2 === 'number' &&
            Number.isFinite(b.delta_sigma_msun_pc2) &&
            b.delta_sigma_msun_pc2 > 0,
        )
      : [];
    if (bins.length < 2) return;

    const padL = 62;
    const padR = 18;
    const padT = 24;
    const padB = 46;
    const pw = Math.max(60, w - padL - padR);
    const ph = Math.max(60, h - padT - padB);

    const allR = bins.map((b) => b.r_mid_kpc);
    const allY = bins
      .flatMap((b) => [
        b.delta_sigma_msun_pc2,
        b.nfw_delta_sigma_msun_pc2,
        b.tng_cat_o_delta_sigma_msun_pc2,
      ])
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0);
    if (allY.length === 0) return;

    const minLogR = Math.floor(Math.log10(Math.min(...allR)) * 4) / 4;
    const maxLogR = Math.ceil(Math.log10(Math.max(...allR)) * 4) / 4;
    const minLogY = Math.floor(Math.log10(Math.max(1, Math.min(...allY))) * 2) / 2;
    const maxLogY = Math.ceil(Math.log10(Math.max(10, Math.max(...allY))) * 2) / 2;
    if (
      !Number.isFinite(minLogR) ||
      !Number.isFinite(maxLogR) ||
      !Number.isFinite(minLogY) ||
      !Number.isFinite(maxLogY)
    ) {
      return;
    }

    const mapX = (r: number) =>
      padL + ((Math.log10(Math.max(r, 1e-3)) - minLogR) / Math.max(0.25, maxLogR - minLogR)) * pw;
    const mapY = (v: number) =>
      padT + (1 - (Math.log10(Math.max(v, 1e-3)) - minLogY) / Math.max(0.5, maxLogY - minLogY)) * ph;

    // Gridlines
    const gridColor = light ? 'rgba(17, 24, 39, 0.1)' : 'rgba(148, 163, 184, 0.14)';
    const ink = light ? '#1f2937' : '#cbd5e1';
    ctx.strokeStyle = gridColor;
    ctx.lineWidth = 1;

    for (let lx = Math.ceil(minLogR); lx <= Math.floor(maxLogR); lx++) {
      const sx = mapX(10 ** lx);
      ctx.beginPath();
      ctx.moveTo(sx, padT);
      ctx.lineTo(sx, padT + ph);
      ctx.stroke();
      ctx.fillStyle = ink;
      ctx.font = `500 10px ${UI_MONO}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(lx >= 0 ? String(10 ** lx) : (10 ** lx).toFixed(1), sx, padT + ph + 6);
    }
    // Y ticks: include clean 1-2-5 decade ticks so sub-decade profiles have 4-6 readable ticks
    const yTickCandidates: number[] = [];
    for (let dec = Math.floor(minLogY); dec <= Math.ceil(maxLogY); dec++) {
      for (const mult of [1, 2, 5]) {
        const val = mult * 10 ** dec;
        const lv = Math.log10(val);
        if (lv >= minLogY - 1e-6 && lv <= maxLogY + 1e-6) {
          yTickCandidates.push(val);
        }
      }
    }
    const ySpanDecades = maxLogY - minLogY;
    for (const val of yTickCandidates) {
      const lv = Math.log10(val);
      const isPower10 = Math.abs(lv - Math.round(lv)) < 1e-6;
      if (ySpanDecades > 1.8 && !isPower10) continue;
      const sy = mapY(val);
      ctx.beginPath();
      ctx.moveTo(padL, sy);
      ctx.lineTo(padL + pw, sy);
      ctx.stroke();
      if (isPower10) {
        drawMathText(ctx, `10^{${Math.round(lv)}}`, padL - 7, sy, {
          align: 'right',
          baseline: 'middle',
          color: ink,
          size: 10,
        });
      } else {
        ctx.fillStyle = ink;
        ctx.font = `500 9.5px ${UI_MONO}`;
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        ctx.fillText(val >= 1000 ? `${(val / 1000).toFixed(0)}k` : String(Math.round(val)), padL - 7, sy);
      }
    }

    // Plot border
    ctx.strokeStyle = light ? 'rgba(17, 24, 39, 0.35)' : 'rgba(148, 163, 184, 0.35)';
    ctx.strokeRect(padL + 0.5, padT + 0.5, pw - 1, ph - 1);

    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, pw, ph);
    ctx.clip();

    // Vertical marker at Einstein radius R_E
    if (
      typeof d.r_e_kpc === 'number' &&
      Number.isFinite(d.r_e_kpc) &&
      d.r_e_kpc > 0 &&
      Math.log10(d.r_e_kpc) >= minLogR &&
      Math.log10(d.r_e_kpc) <= maxLogR
    ) {
      const rx = mapX(d.r_e_kpc);
      ctx.strokeStyle = light ? '#b45309' : '#facc15';
      ctx.setLineDash([4, 4]);
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(rx, padT);
      ctx.lineTo(rx, padT + ph);
      ctx.stroke();
      ctx.setLineDash([]);
      const placeLeft = rx > padL + pw * 0.62;
      drawMathText(ctx, `R_{E} = ${d.r_e_kpc.toFixed(1)} kpc`, placeLeft ? rx - 7 : rx + 7, padT + 14, {
        align: placeLeft ? 'right' : 'left',
        baseline: 'middle',
        color: light ? '#92400e' : '#fde047',
        size: 10.5,
      });
    }

    // TNG Catalog (o) stacked comparison curve
    ctx.strokeStyle = light ? '#7c3aed' : '#c084fc';
    ctx.setLineDash([2, 3]);
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    let started = false;
    bins.forEach((b) => {
      if (typeof b.tng_cat_o_delta_sigma_msun_pc2 !== 'number' || !Number.isFinite(b.tng_cat_o_delta_sigma_msun_pc2) || b.tng_cat_o_delta_sigma_msun_pc2 <= 0) return;
      const sx = mapX(b.r_mid_kpc);
      const sy = mapY(b.tng_cat_o_delta_sigma_msun_pc2);
      if (!started) {
        ctx.moveTo(sx, sy);
        started = true;
      } else {
        ctx.lineTo(sx, sy);
      }
    });
    ctx.stroke();

    // Wright+00 NFW analytical fit curve
    ctx.strokeStyle = light ? '#059669' : '#34d399';
    ctx.setLineDash([6, 4]);
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    started = false;
    bins.forEach((b) => {
      if (typeof b.nfw_delta_sigma_msun_pc2 !== 'number' || !Number.isFinite(b.nfw_delta_sigma_msun_pc2) || b.nfw_delta_sigma_msun_pc2 <= 0) return;
      const sx = mapX(b.r_mid_kpc);
      const sy = mapY(b.nfw_delta_sigma_msun_pc2);
      if (!started) {
        ctx.moveTo(sx, sy);
        started = true;
      } else {
        ctx.lineTo(sx, sy);
      }
    });
    ctx.stroke();
    ctx.setLineDash([]);

    // Measured DeltaSigma(R) solid curve + points
    const mainStroke = light ? '#0284c7' : '#38bdf8';
    ctx.strokeStyle = mainStroke;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    bins.forEach((b, i) => {
      const sx = mapX(b.r_mid_kpc);
      const sy = mapY(b.delta_sigma_msun_pc2);
      if (i === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    });
    ctx.stroke();

    for (const b of bins) {
      const sx = mapX(b.r_mid_kpc);
      const sy = mapY(b.delta_sigma_msun_pc2);
      ctx.fillStyle = mainStroke;
      ctx.beginPath();
      ctx.arc(sx, sy, 3.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = light ? '#ffffff' : '#080c14';
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    ctx.restore();

    // Axis titles
    drawMathText(ctx, 'Projected Radius R [kpc]', padL + pw * 0.5, padT + ph + 30, {
      align: 'center',
      baseline: 'middle',
      color: ink,
      size: 11,
    });
    ctx.save();
    ctx.translate(15, padT + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'ΔΣ(R) [M_⊙ pc^{-2}]', 0, 0, {
      align: 'center',
      baseline: 'middle',
      color: ink,
      size: 11,
    });
    ctx.restore();

    // Legend box (bottom-left inside plot)
    const lx0 = padL + 10;
    const ly0 = padT + ph - 58;
    ctx.fillStyle = light ? 'rgba(255, 255, 255, 0.92)' : 'rgba(13, 17, 25, 0.86)';
    ctx.fillRect(lx0, ly0, 176, 50);
    ctx.strokeStyle = light ? 'rgba(17, 24, 39, 0.16)' : 'rgba(148, 163, 184, 0.28)';
    ctx.strokeRect(lx0 + 0.5, ly0 + 0.5, 175, 49);

    const legendItems: Array<[string, string, number[]]> = [
      ['Measured ΔΣ(R)', mainStroke, []],
      ['Wright+00 NFW Fit', light ? '#059669' : '#34d399', [5, 3]],
      ['TNG Catalog (o) Ref', light ? '#7c3aed' : '#c084fc', [2, 3]],
    ];
    legendItems.forEach(([txt, col, dash], idx) => {
      const y = ly0 + 11 + idx * 14;
      ctx.strokeStyle = col;
      ctx.lineWidth = 2;
      ctx.setLineDash(dash);
      ctx.beginPath();
      ctx.moveTo(lx0 + 8, y);
      ctx.lineTo(lx0 + 26, y);
      ctx.stroke();
      ctx.setLineDash([]);
      drawMathText(ctx, txt, lx0 + 32, y, {
        align: 'left',
        baseline: 'middle',
        color: ink,
        size: 10,
      });
    });
  }

  private drawPhaseSpaceCanvas(): void {
    const d = this.phaseData;
    const canvas = this.bodyEl.querySelector<HTMLCanvasElement>('[data-canvas="phase-space"]');
    if (!d || !canvas) return;
    const setup = this.setupCanvas(canvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const light = this.isLightTheme();

    ctx.fillStyle = light ? '#fcfbf7' : '#080c14';
    ctx.fillRect(0, 0, w, h);

    const padL = 52;
    const padR = 16;
    const padT = 18;
    const padB = 42;
    const pw = Math.max(60, w - padL - padR);
    const ph = Math.max(60, h - padT - padB);

    const mapX = (x: number) => padL + (x / 3.0) * pw;
    const mapY = (y: number) => padT + (1 - y / 3.5) * ph;

    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, pw, ph);
    ctx.clip();

    // 1. Shaded Rhee+17 Zones A-E
    if (this.showRheeZones) {
      const fillsDark: Record<string, string> = {
        E: 'rgba(239, 68, 68, 0.18)',
        D: 'rgba(249, 115, 22, 0.14)',
        C: 'rgba(234, 179, 8, 0.11)',
        B: 'rgba(16, 185, 129, 0.10)',
        A: 'rgba(56, 189, 248, 0.06)',
      };
      const fillsLight: Record<string, string> = {
        E: 'rgba(220, 38, 38, 0.14)',
        D: 'rgba(234, 88, 12, 0.11)',
        C: 'rgba(202, 138, 4, 0.09)',
        B: 'rgba(5, 150, 105, 0.08)',
        A: 'rgba(2, 132, 199, 0.05)',
      };
      const strokes: Record<string, string> = {
        E: light ? 'rgba(185, 28, 28, 0.45)' : 'rgba(248, 113, 113, 0.5)',
        D: light ? 'rgba(194, 65, 12, 0.4)' : 'rgba(251, 146, 60, 0.45)',
        C: light ? 'rgba(161, 98, 7, 0.35)' : 'rgba(250, 204, 21, 0.4)',
        B: light ? 'rgba(4, 120, 87, 0.35)' : 'rgba(52, 211, 153, 0.38)',
        A: light ? 'rgba(3, 105, 161, 0.25)' : 'rgba(56, 189, 248, 0.28)',
      };

      const fillPalette = light ? fillsLight : fillsDark;
      for (const poly of Array.isArray(d.zone_polygons) ? d.zone_polygons : []) {
        if (!poly || !Array.isArray(poly.vertices) || poly.vertices.length < 3) continue;
        const code = String(poly.code ?? '');
        ctx.fillStyle = Object.prototype.hasOwnProperty.call(fillPalette, code) ? fillPalette[code] : 'transparent';
        ctx.strokeStyle = Object.prototype.hasOwnProperty.call(strokes, code) ? strokes[code] : 'transparent';
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        let started = false;
        poly.vertices.forEach((v) => {
          if (!Array.isArray(v) || !Number.isFinite(v[0]) || !Number.isFinite(v[1])) return;
          const sx = mapX(v[0]);
          const sy = mapY(v[1]);
          if (!started) {
            ctx.moveTo(sx, sy);
            started = true;
          } else {
            ctx.lineTo(sx, sy);
          }
        });
        if (!started) continue;
        ctx.closePath();
        ctx.fill();
        ctx.stroke();

        // Zone badge letter
        if (
          Array.isArray(poly.label_pos) &&
          Number.isFinite(poly.label_pos[0]) &&
          Number.isFinite(poly.label_pos[1])
        ) {
          const lx = mapX(poly.label_pos[0]);
          const ly = mapY(poly.label_pos[1]);
          ctx.fillStyle = light ? 'rgba(17, 24, 39, 0.48)' : 'rgba(248, 250, 252, 0.45)';
          ctx.font = `700 13px ${UI_SANS}`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(code, lx, ly);
        }
      }
    }

    // 2. Gridlines
    ctx.strokeStyle = light ? 'rgba(17, 24, 39, 0.08)' : 'rgba(148, 163, 184, 0.12)';
    ctx.lineWidth = 1;
    for (const gx of [0.5, 1.0, 1.5, 2.0, 2.5]) {
      const sx = mapX(gx);
      ctx.beginPath();
      ctx.moveTo(sx, padT);
      ctx.lineTo(sx, padT + ph);
      ctx.stroke();
    }
    for (const gy of [0.5, 1.0, 1.5, 2.0, 2.5, 3.0]) {
      const sy = mapY(gy);
      ctx.beginPath();
      ctx.moveTo(padL, sy);
      ctx.lineTo(padL + pw, sy);
      ctx.stroke();
    }

    // 3. Oman+13 / NFW Escape-Velocity Caustic Envelope (projected LOS primary + 3D upper bound)
    const caustic = Array.isArray(d.caustic_curve) ? d.caustic_curve : [];
    if (this.showCaustic && caustic.length >= 2) {
      // Subtle dotted 3D escape-velocity ceiling
      ctx.strokeStyle = light ? 'rgba(17, 24, 39, 0.42)' : 'rgba(250, 204, 21, 0.42)';
      ctx.lineWidth = 1.25;
      ctx.setLineDash([2, 4]);
      ctx.beginPath();
      let started = false;
      caustic.forEach((pt) => {
        if (!pt || !Number.isFinite(pt.r_over_r200) || !Number.isFinite(pt.v_esc_over_sigma)) return;
        const sx = mapX(pt.r_over_r200);
        const sy = mapY(pt.v_esc_over_sigma);
        if (!started) {
          ctx.moveTo(sx, sy);
          started = true;
        } else {
          ctx.lineTo(sx, sy);
        }
      });
      ctx.stroke();

      // Primary dashed projected LOS NFW escape caustic v_esc,los(r) / sigma_v
      ctx.strokeStyle = light ? '#111827' : '#facc15';
      ctx.lineWidth = 2.0;
      ctx.setLineDash([7, 4]);
      ctx.beginPath();
      started = false;
      caustic.forEach((pt) => {
        if (!pt || !Number.isFinite(pt.r_over_r200) || !Number.isFinite(pt.v_esc_los_over_sigma)) return;
        const sx = mapX(pt.r_over_r200);
        const sy = mapY(pt.v_esc_los_over_sigma);
        if (!started) {
          ctx.moveTo(sx, sy);
          started = true;
        } else {
          ctx.lineTo(sx, sy);
        }
      });
      ctx.stroke();
      ctx.setLineDash([]);

      const labelPt = caustic[Math.floor(caustic.length * 0.66)];
      if (labelPt && Number.isFinite(labelPt.r_over_r200) && Number.isFinite(labelPt.v_esc_los_over_sigma)) {
        drawMathText(
          ctx,
          'v_{esc,los}(r) / σ_v (NFW Caustic)',
          mapX(labelPt.r_over_r200),
          mapY(labelPt.v_esc_los_over_sigma) - 18,
          {
            align: 'center',
            baseline: 'bottom',
            color: light ? '#111827' : '#fde047',
            size: 10,
          },
        );
      }
    }

    // 4. Satellites: Star-Forming (cerulean circle) vs Quenched (crimson/gold diamond)
    const sfFill = light ? '#0284c7' : '#38bdf8';
    const qFill = light ? '#dc2626' : '#f87171';
    const pointEdge = light ? '#ffffff' : '#0b0f19';

    for (const s of Array.isArray(d.satellites) ? d.satellites : []) {
      if (!s || !Number.isFinite(s.r_over_r200) || !Number.isFinite(s.abs_v_over_sigma)) continue;
      const sx = mapX(s.r_over_r200);
      const sy = mapY(s.abs_v_over_sigma);
      const logM = typeof s.log_mstar === 'number' && Number.isFinite(s.log_mstar) ? s.log_mstar : 9.2;
      const rad = 3.2 + Math.max(0, logM - 9.2) * 1.15;
      const isHov = this.hoveredSat?.id === s.id;

      ctx.fillStyle = s.is_quenched ? qFill : sfFill;
      ctx.strokeStyle = isHov ? '#facc15' : pointEdge;
      ctx.lineWidth = isHov ? 2.2 : 1.0;

      if (s.is_quenched) {
        const r = isHov ? rad + 2 : rad;
        ctx.beginPath();
        ctx.moveTo(sx, sy - r);
        ctx.lineTo(sx + r, sy);
        ctx.lineTo(sx, sy + r);
        ctx.lineTo(sx - r, sy);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.arc(sx, sy, isHov ? rad + 1.8 : rad * 0.92, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }

    ctx.restore();

    // Frame border & axes ticks
    const ink = light ? '#1f2937' : '#cbd5e1';
    ctx.strokeStyle = light ? 'rgba(17, 24, 39, 0.35)' : 'rgba(148, 163, 184, 0.35)';
    ctx.strokeRect(padL + 0.5, padT + 0.5, pw - 1, ph - 1);

    ctx.fillStyle = ink;
    ctx.font = `500 10px ${UI_MONO}`;
    for (const tx of [0, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0]) {
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(tx.toFixed(1), mapX(tx), padT + ph + 5);
    }
    for (const ty of [0, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5]) {
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(ty.toFixed(1), padL - 6, mapY(ty));
    }

    drawMathText(ctx, 'r_{proj} / R_{200c}', padL + pw * 0.5, padT + ph + 28, {
      align: 'center',
      baseline: 'middle',
      color: ink,
      size: 11,
    });
    ctx.save();
    ctx.translate(15, padT + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, '|v_los| / σ_v', 0, 0, {
      align: 'center',
      baseline: 'middle',
      color: ink,
      size: 11,
    });
    ctx.restore();

    // Legend in top-right
    const legW = 136;
    const legX = padL + pw - legW - 8;
    const legY = padT + 8;
    ctx.fillStyle = light ? 'rgba(255, 255, 255, 0.92)' : 'rgba(13, 17, 25, 0.85)';
    ctx.fillRect(legX, legY, legW, 38);
    ctx.strokeStyle = light ? 'rgba(17, 24, 39, 0.16)' : 'rgba(148, 163, 184, 0.28)';
    ctx.strokeRect(legX + 0.5, legY + 0.5, legW - 1, 37);

    // Star-forming dot
    ctx.fillStyle = sfFill;
    ctx.beginPath();
    ctx.arc(legX + 12, legY + 12, 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = ink;
    ctx.font = `500 10px ${UI_SANS}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText('Star-Forming', legX + 22, legY + 12);

    // Quenched diamond
    ctx.fillStyle = qFill;
    ctx.beginPath();
    ctx.moveTo(legX + 12, legY + 23);
    ctx.lineTo(legX + 16.5, legY + 27.5);
    ctx.lineTo(legX + 12, legY + 32);
    ctx.lineTo(legX + 7.5, legY + 27.5);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = ink;
    ctx.fillText('Quenched', legX + 22, legY + 27.5);
  }

  private drawZoneBarsCanvas(): void {
    const d = this.phaseData;
    const canvas = this.bodyEl.querySelector<HTMLCanvasElement>('[data-canvas="zone-bars"]');
    if (!d || !canvas) return;
    const setup = this.setupCanvas(canvas);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const light = this.isLightTheme();

    ctx.fillStyle = light ? '#fcfbf7' : '#080c14';
    ctx.fillRect(0, 0, w, h);

    const padL = 44;
    const padR = 14;
    const padT = 26;
    const padB = 34;
    const pw = Math.max(60, w - padL - padR);
    const ph = Math.max(50, h - padT - padB);

    const ink = light ? '#1f2937' : '#cbd5e1';
    ctx.strokeStyle = light ? 'rgba(17, 24, 39, 0.1)' : 'rgba(148, 163, 184, 0.14)';
    ctx.lineWidth = 1;
    for (const frac of [0, 0.25, 0.5, 0.75, 1.0]) {
      const sy = padT + (1 - frac) * ph;
      ctx.beginPath();
      ctx.moveTo(padL, sy);
      ctx.lineTo(padL + pw, sy);
      ctx.stroke();
      ctx.fillStyle = ink;
      ctx.font = `500 9.5px ${UI_MONO}`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${Math.round(frac * 100)}%`, padL - 5, sy);
    }

    const qCol = light ? '#dc2626' : '#f87171';
    const hiCol = light ? '#0284c7' : '#38bdf8';
    const errCol = light ? '#111827' : '#e2e8f0';

    const zoneStats = Array.isArray(d.zone_stats) ? d.zone_stats : [];
    const nZones = zoneStats.length;
    if (nZones === 0) return;
    const slotW = pw / nZones;
    const barW = Math.min(24, slotW * 0.32);

    zoneStats.forEach((z, idx) => {
      if (!z) return;
      const cx = padL + (idx + 0.5) * slotW;
      const xQ = cx - barW - 2;
      const xHi = cx + 2;

      const drawBar = (x: number, rawVal: number, rawLo: number, rawHi: number, col: string) => {
        const val = clampUnitFinite(rawVal);
        const lo = clampUnitFinite(rawLo);
        const hi = clampUnitFinite(rawHi);
        const bh = Math.max(1, val * ph);
        const by = padT + ph - bh;
        ctx.fillStyle = col;
        ctx.fillRect(x, by, barW, bh);

        // 68% Wilson CI whisker
        const yLo = padT + (1 - lo) * ph;
        const yHi = padT + (1 - hi) * ph;
        ctx.strokeStyle = errCol;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(x + barW * 0.5, yLo);
        ctx.lineTo(x + barW * 0.5, yHi);
        ctx.moveTo(x + barW * 0.5 - 3, yLo);
        ctx.lineTo(x + barW * 0.5 + 3, yLo);
        ctx.moveTo(x + barW * 0.5 - 3, yHi);
        ctx.lineTo(x + barW * 0.5 + 3, yHi);
        ctx.stroke();
      };

      drawBar(xQ, z.f_quenched, z.f_quenched_lo, z.f_quenched_hi, qCol);
      drawBar(xHi, z.f_hi_poor, z.f_hi_poor_lo, z.f_hi_poor_hi, hiCol);

      // Zone label on X axis
      ctx.fillStyle = ink;
      ctx.font = `600 10.5px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(`Zone ${String(z.code ?? '')}`, cx, padT + ph + 5);
      ctx.font = `400 9px ${UI_SANS}`;
      ctx.fillStyle = light ? '#4b5563' : '#94a3b8';
      ctx.fillText(String(z.short_label ?? '').split(' ')[0], cx, padT + ph + 18);
    });

    // Top-left legend
    ctx.fillStyle = qCol;
    ctx.fillRect(padL + 4, 8, 9, 9);
    drawMathText(ctx, 'f_{quenched}', padL + 17, 12.5, {
      align: 'left',
      baseline: 'middle',
      color: ink,
      size: 10,
    });
    const w1 = measureMathText(ctx, 'f_{quenched}', { size: 10 }).width;
    const hiLegX = padL + 28 + w1;
    ctx.fillStyle = hiCol;
    ctx.fillRect(hiLegX, 8, 9, 9);
    drawMathText(ctx, 'f_{HI-poor}', hiLegX + 13, 12.5, {
      align: 'left',
      baseline: 'middle',
      color: ink,
      size: 10,
    });

    ctx.strokeStyle = light ? 'rgba(17, 24, 39, 0.35)' : 'rgba(148, 163, 184, 0.35)';
    ctx.strokeRect(padL + 0.5, padT + 0.5, pw - 1, ph - 1);
  }
}
